import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SCOPES,
  setGoogleClientId,
  isDriveConfigured,
  setAccessToken,
  hasValidAccessToken,
  clearAccessToken,
  getAccessToken,
} from '../public/js/googleAuth.js';
import { detectMediaType, isHeicFile } from '../public/js/image.js';
import { safeAura } from '../public/js/ui.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const storageSrc = fs.readFileSync(path.resolve(__dirname, '../public/js/storage.js'), 'utf8');

// Load storage.js helpers without browser-only firebase.js dependency
function loadStorageWithMocks({ fetchImpl, token = 'mock_token' } = {}) {
  const ops = [];
  const logOp = (e) => ops.push(e);
  const fetchWorkspaceApi = async (url, init = {}) => {
    const res = await fetchImpl(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) },
    });
    return res.json();
  };
  const getAccessTokenMock = async () => token;
  const clearAccessTokenMock = () => {};

  const exported = [];
  const body = storageSrc
    .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
    .replace(/^export\s+const\s+(\w+)/gm, (_, n) => (exported.push(n), `const ${n}`))
    .replace(/^export\s+(async\s+)?function\s+(\w+)/gm, (_, a = '', n) => (exported.push(n), `${a}function ${n}`));

  const factory = new Function(
    'fetchWorkspaceApi',
    'getAccessToken',
    'clearAccessToken',
    'logOp',
    'fetch',
    `${body}\nreturn { ${exported.join(', ')} };`
  );
  return { mod: factory(fetchWorkspaceApi, getAccessTokenMock, clearAccessTokenMock, logOp, fetchImpl), ops };
}

describe('googleAuth.js OAuth least-privilege & in-memory token safety', () => {
  it('requests strictly least-privilege drive.file scope only', () => {
    assert.deepEqual(SCOPES, ['https://www.googleapis.com/auth/drive.file']);
  });

  it('rejects placeholder client IDs and validates real *.apps.googleusercontent.com IDs', () => {
    setGoogleClientId('YOUR_CLIENT_ID.apps.googleusercontent.com');
    assert.equal(isDriveConfigured(), false);
    setGoogleClientId('123456-abc.apps.googleusercontent.com');
    assert.equal(isDriveConfigured(), true);
  });

  it('stores access token strictly in memory with expiry buffer and wipes on clearAccessToken()', async () => {
    clearAccessToken();
    assert.equal(hasValidAccessToken(), false);
    await assert.rejects(() => getAccessToken({ interactive: false }), /Not authenticated/);

    setAccessToken('ya29.test_token', 3600);
    assert.equal(hasValidAccessToken(), true);
    assert.equal(await getAccessToken({ interactive: false }), 'ya29.test_token');

    clearAccessToken();
    assert.equal(hasValidAccessToken(), false);
  });
});

describe('image.js media detection & ui.js safeAura hardening', () => {
  it('detectMediaType handles image, video, HEIC, and empty-MIME files by extension', () => {
    assert.equal(detectMediaType({ type: 'image/jpeg', name: 'foto.jpg' }), 'image');
    assert.equal(detectMediaType({ type: '', name: 'IMG_1998.JPG' }), 'image');
    assert.equal(detectMediaType({ type: '', name: 'IMG_2019.HEIC' }), 'image');
    assert.equal(isHeicFile({ type: '', name: 'IMG_2019.HEIC' }), true);
    assert.equal(detectMediaType({ type: 'video/mp4', name: 'festa_2010.mp4' }), 'video');
    assert.equal(detectMediaType({ type: '', name: 'viagem_1gb.mov' }), 'video');
    assert.equal(detectMediaType({ type: 'application/pdf', name: 'doc.pdf' }), null);
  });

  it('safeAura blocks CSS injection and falls back cleanly', () => {
    assert.equal(safeAura('#d95d39'), '#d95d39');
    assert.equal(safeAura('#ABCDEF'), '#ABCDEF');
    assert.equal(safeAura('red; background:url(evil)', '#c9b8a6'), '#c9b8a6');
    assert.equal(safeAura('', '#d9774f'), '#d9774f');
  });
});

describe('storage.js pluggable adapter & >1 GB chunked Drive Resumable Upload', () => {
  it('CHUNK_SIZE is a multiple of 256 KiB (Google Drive resumable requirement) and formats sizes/durations', () => {
    const { mod } = loadStorageWithMocks({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
    assert.equal(mod.CHUNK_SIZE % (256 * 1024), 0);
    assert.equal(mod.CHUNK_SIZE, 8 * 1024 * 1024);
    assert.equal(mod.formatBytes(1_500_000_000), '1,40 GB');
    assert.equal(mod.formatBytes(512), '512 B');
    assert.equal(mod.formatDuration(65), '1:05');
    assert.equal(mod.formatDuration(3665), '1:01:05');
  });

  it('uploads a multi-chunk file via resumable PUTs (308 -> 200), creates public reader permission, and reports progress', async () => {
    const ranges = [];
    let createdPerm = null;
    const totalSize = 20 * 1024 * 1024; // 20 MiB -> 3 chunks (8 + 8 + 4 MiB)
    const fakeFile = {
      name: 'churrasco_2009.mp4',
      type: 'video/mp4',
      size: totalSize,
      slice: (start, end) => ({ byteLength: end - start }),
    };

    const fetchImpl = async (url, init = {}) => {
      if (url.includes('/drive/v3/files?q=')) {
        return { ok: true, status: 200, json: async () => ({ files: [{ id: 'folder_orbita_123' }] }) };
      }
      if (url.includes('uploadType=resumable')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ Location: 'https://upload.example/session-1' }),
        };
      }
      if (url === 'https://upload.example/session-1') {
        const range = init.headers['Content-Range'];
        ranges.push(range);
        const endByte = Number(range.match(/-(\d+)\//)[1]);
        if (endByte < totalSize - 1) {
          return { ok: false, status: 308, headers: new Headers({ Range: `bytes=0-${endByte}` }) };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ id: 'driveFileId_1234567890' }),
        };
      }
      if (url.includes('/permissions')) {
        createdPerm = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ id: 'anyoneWithLink' }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const { mod } = loadStorageWithMocks({ fetchImpl });
    const progressEvents = [];
    const result = await mod.uploadToDrive(fakeFile, { onProgress: (p) => progressEvents.push(p) });

    assert.equal(ranges.length, 3);
    assert.equal(ranges[0], `bytes 0-${8 * 1024 * 1024 - 1}/${totalSize}`);
    assert.equal(ranges[1], `bytes ${8 * 1024 * 1024}-${16 * 1024 * 1024 - 1}/${totalSize}`);
    assert.equal(ranges[2], `bytes ${16 * 1024 * 1024}-${totalSize - 1}/${totalSize}`);
    assert.deepEqual(createdPerm, { role: 'reader', type: 'anyone' });
    assert.equal(progressEvents.at(-1).percent, 100);
    assert.deepEqual(result, {
      provider: 'gdrive',
      mediaRef: 'driveFileId_1234567890',
      mediaMime: 'video/mp4',
      mediaSize: totalSize,
    });
  });

  it('uploads into centralized private shared folder WITHOUT creating public anyone permission, and explains 403 Editor requirement', async () => {
    let initBody = null;
    let permCalled = false;
    const totalSize = 4 * 1024 * 1024;
    const fakeFile = {
      name: 'viagem_2011.mp4',
      type: 'video/mp4',
      size: totalSize,
      slice: (start, end) => ({ byteLength: end - start }),
    };

    const fetchImpl = async (url, init = {}) => {
      if (url.includes('uploadType=resumable')) {
        initBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          headers: new Headers({ Location: 'https://upload.example/private-session' }),
        };
      }
      if (url === 'https://upload.example/private-session') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ id: 'privateDriveFile_999' }),
        };
      }
      if (url.includes('/permissions')) {
        permCalled = true;
        return { ok: true, status: 200, json: async () => ({}) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const { mod } = loadStorageWithMocks({ fetchImpl });
    mod.setSharedDriveFolderId('1RVxjkk201bormKhBtO2zgQfJ3OYNSApz');
    const res = await mod.uploadToDrive(fakeFile);

    assert.deepEqual(initBody.parents, ['1RVxjkk201bormKhBtO2zgQfJ3OYNSApz']);
    assert.equal(permCalled, false, 'Shared private folder uploads must NOT create public anyone permissions');
    assert.equal(res.mediaRef, 'privateDriveFile_999');

    // Verify clear error when friend lacks Editor permission on the shared folder
    const { mod: mod403 } = loadStorageWithMocks({
      fetchImpl: async () => ({ ok: false, status: 403, headers: new Headers(), text: async () => 'Forbidden' }),
    });
    mod403.setSharedDriveFolderId('1RVxjkk201bormKhBtO2zgQfJ3OYNSApz');
    await assert.rejects(() => mod403.uploadToDrive(fakeFile), /permissão de Editor na pasta privada/i);
  });

  it('resolveMediaUrls supports inline, gdrive, and future gcs adapters', () => {
    const { mod } = loadStorageWithMocks({ fetchImpl: async () => ({}) });
    assert.equal(mod.resolveMediaUrls({ mediaProvider: 'inline' }).previewEmbedUrl, '');
    const gd = mod.resolveMediaUrls({ mediaProvider: 'gdrive', mediaRef: '1AbCdEfGhIjKlMnOp' });
    assert.equal(gd.previewEmbedUrl, 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/preview');
    assert.equal(gd.originalUrl, 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view');
    const gcs = mod.resolveMediaUrls({ mediaProvider: 'gcs', mediaRef: 'https://cdn.example.com/v.mp4' });
    assert.equal(gcs.previewEmbedUrl, 'https://cdn.example.com/v.mp4');
  });
});
