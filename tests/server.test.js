import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function rawRequest(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: rawPath,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function waitForServer(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Server did not start on port ${port} within ${timeoutMs}ms`);
}

describe('server.js HTTP, SPA fallback, headers & traversal protection', () => {
  let port;
  let child;
  let baseUrl;

  before(async () => {
    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['server.js'], {
      cwd: REPO_ROOT,
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForServer(port);
  });

  after(async () => {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 2000);
    await exited;
    clearTimeout(timer);
  });

  it('GET /healthz returns 200 { ok: true } with security headers', async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  });

  it('GET /firebase-applet-config.json returns valid public config with no-cache', async () => {
    const res = await fetch(`${baseUrl}/firebase-applet-config.json`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const cfg = await res.json();
    assert.equal(typeof cfg.apiKey, 'string');
    assert.equal(typeof cfg.projectId, 'string');
    assert.equal(typeof cfg.authDomain, 'string');
    assert.equal(typeof cfg.firestoreDatabaseId, 'string');
    assert.ok(cfg.apiKey.length > 10);
  });

  it('GET / serves index.html with no-cache and required root elements', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const html = await res.text();
    assert.match(html, /<!doctype html>/i);
    assert.match(html, /id="view"/);
    assert.match(html, /id="modal-root"/);
    assert.match(html, /id="toast-root"/);
    assert.match(html, /\/js\/app\.js/);
  });

  it('GET /app-config.json returns public googleClientId and driveFolderId config with no-cache', async () => {
    const res = await fetch(`${baseUrl}/app-config.json`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const cfg = await res.json();
    assert.equal(typeof cfg.googleClientId, 'string');
    assert.equal(typeof cfg.driveFolderId, 'string');
    assert.ok(cfg.driveFolderId.length >= 10);
  });

  it('GET /styles.css serves CSS with no-cache ETag revalidation', async () => {
    const res = await fetch(`${baseUrl}/styles.css`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/css/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const css = await res.text();
    assert.match(css, /\.shell\s*\{/);
  });

  it('GET /js/app.js serves JS module with no-cache ETag revalidation', async () => {
    const res = await fetch(`${baseUrl}/js/app.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /javascript/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const js = await res.text();
    assert.match(js, /import \* as data from '\.\/data\.js'/);
  });

  it('GET /qualquer-rota falls back to SPA index.html with no-cache', async () => {
    const res = await fetch(`${baseUrl}/qualquer-rota`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const html = await res.text();
    assert.match(html, /<title>Órbita/);
  });

  it('sets security headers on static assets and SPA fallback routes', async () => {
    for (const p of ['/', '/styles.css', '/js/app.js', '/qualquer-rota']) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups', `COOP on ${p}`);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `nosniff on ${p}`);
      assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', `Referrer-Policy on ${p}`);
      assert.equal(res.headers.get('x-powered-by'), null, `no x-powered-by on ${p}`);
    }
  });

  it('rejects path traversal attempts and never leaks server/config files outside public/', async () => {
    const payloads = [
      '/../server.js',
      '/%2e%2e/server.js',
      '/..%2fserver.js',
      '/js/../../server.js',
      '/../package.json',
      '/%2e%2e/firestore.rules',
      '/../.firebaserc',
      '/public/../server.js',
    ];
    for (const rawPath of payloads) {
      const res = await rawRequest(port, rawPath);
      assert.ok(
        res.status === 400 || res.status === 403 || res.status === 404 || res.status === 200,
        `Unexpected status ${res.status} for ${rawPath}`
      );
      assert.doesNotMatch(res.body, /express\.static/, `Leaked server.js on ${rawPath}`);
      assert.doesNotMatch(res.body, /rules_version\s*=\s*'2'/, `Leaked firestore.rules on ${rawPath}`);
      assert.doesNotMatch(res.body, /"dependencies"\s*:/, `Leaked package.json on ${rawPath}`);
      assert.doesNotMatch(res.body, /"projects"\s*:/, `Leaked .firebaserc on ${rawPath}`);
      if (res.status === 200) {
        assert.match(res.headers['content-type'] || '', /text\/html/, `Expected HTML fallback on ${rawPath}`);
      }
    }
  });

  it('returns 404 (not 200 HTML) for missing /js/*.js and static asset files', async () => {
    for (const missing of ['/js/does-not-exist.js', '/missing.css', '/nope.png']) {
      const res = await fetch(`${baseUrl}${missing}`);
      assert.equal(res.status, 404, `Expected 404 for ${missing}`);
    }
  });
});
