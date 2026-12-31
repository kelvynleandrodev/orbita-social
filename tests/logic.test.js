import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { esc, avatar, timeAgo, fmtCount, friendlyError } from '../public/js/ui.js';
import { LIGHTS, lightCss, processImage } from '../public/js/image.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const readText = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const appSrc = readText('public/js/app.js');
const dataSrc = readText('public/js/data.js');
const rulesSrc = readText('firestore.rules');
const blueprint = JSON.parse(readText('firebase-blueprint.json'));
const stylesSrc = readText('public/styles.css');
const htmlSrc = readText('public/index.html');

/**
 * Loads the real public/js/data.js source into an executable module wrapper
 * with mocked Firestore SDK + trace dependencies so we execute the actual
 * production functions without browser-only https://www.gstatic.com imports.
 */
function loadDataModuleWithMocks(mockFs) {
  const ops = [];
  const traced = async (meta, fn) => {
    const result = await fn();
    ops.push({ ...meta, ok: true });
    return result;
  };
  const logOp = (entry) => ops.push(entry);
  const OperationType = {
    CREATE: 'create',
    UPDATE: 'update',
    DELETE: 'delete',
    LIST: 'list',
    GET: 'get',
    WRITE: 'write',
  };

  // Strip the two ESM import lines and rewrite export declarations to local bindings.
  const exportedNames = [];
  const body = dataSrc
    .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
    .replace(/^export\s+const\s+(\w+)/gm, (_, name) => {
      exportedNames.push(name);
      return `const ${name}`;
    })
    .replace(/^export\s+(async\s+)?function\s+(\w+)/gm, (_, asyncKw = '', name) => {
      exportedNames.push(name);
      return `${asyncKw}function ${name}`;
    });

  const factory = new Function(
    'db',
    'fs',
    'OperationType',
    'traced',
    'logOp',
    `${body}\nreturn { ${exportedNames.join(', ')} };`
  );
  const mod = factory({ __mockDb: true }, mockFs, OperationType, traced, logOp);
  return { mod, ops };
}

function createMockFirestore(handlers = {}) {
  const calls = { queries: [], sets: [], updates: [], deletes: [], batches: [] };
  let autoIdSeq = 0;

  const mockFs = {
    collection: (_db, name) => ({ __type: 'collection', name }),
    doc: (parent, ...segments) => {
      if (parent && parent.__type === 'collection') {
        const id = `auto_${++autoIdSeq}`;
        return { __type: 'doc', col: parent.name, id, path: `${parent.name}/${id}` };
      }
      const [col, id] = segments;
      return { __type: 'doc', col, id, path: `${col}/${id}` };
    },
    where: (field, op, value) => ({ __type: 'where', field, op, value }),
    orderBy: (field, dir = 'asc') => ({ __type: 'orderBy', field, dir }),
    limit: (n) => ({ __type: 'limit', n }),
    query: (col, ...clauses) => {
      const q = { __type: 'query', col, clauses };
      calls.queries.push(q);
      return q;
    },
    serverTimestamp: () => ({ __serverTimestamp: true }),
    Timestamp: {
      fromMillis: (ms) => ({ toMillis: () => ms, __ms: ms }),
    },
    getDoc: async (ref) => handlers.getDoc?.(ref) ?? { id: ref.id, exists: () => false, data: () => undefined },
    getDocs: async (q) => handlers.getDocs?.(q) ?? { docs: [] },
    setDoc: async (ref, payload) => {
      calls.sets.push({ ref, payload });
      return handlers.setDoc?.(ref, payload);
    },
    updateDoc: async (ref, payload) => {
      calls.updates.push({ ref, payload });
      return handlers.updateDoc?.(ref, payload);
    },
    deleteDoc: async (ref) => {
      calls.deletes.push({ ref });
      return handlers.deleteDoc?.(ref);
    },
    writeBatch: () => {
      const batchOps = [];
      const batch = {
        set: (ref, payload) => batchOps.push({ op: 'set', ref, payload }),
        update: (ref, payload) => batchOps.push({ op: 'update', ref, payload }),
        delete: (ref) => batchOps.push({ op: 'delete', ref }),
        commit: async () => {
          calls.batches.push(batchOps);
          return handlers.commit?.(batchOps);
        },
      };
      return batch;
    },
    getCountFromServer: async (q) => ({ data: () => ({ count: handlers.count?.(q) ?? 0 }) }),
    onSnapshot: (q, onNext, onErr) => handlers.onSnapshot?.(q, onNext, onErr) ?? (() => {}),
  };

  return { mockFs, calls };
}

/** Extract exact richText() function from public/js/app.js and bind it to real esc(). */
function extractRichText() {
  const match = appSrc.match(/function richText\(t = ''\)\s*\{[\s\S]*?\n\}/);
  assert.ok(match, 'Could not find richText() in public/js/app.js');
  return new Function('esc', `${match[0]}; return richText;`)(esc);
}

/** Extract exact currentPath() + safeDecode() to test malformed URI hashes. */
function runCurrentPath(hash) {
  const safeMatch = appSrc.match(/function safeDecode\(seg\)\s*\{[\s\S]*?\n\}/);
  const pathMatch = appSrc.match(/function currentPath\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(safeMatch && pathMatch, 'Could not find safeDecode()/currentPath() in public/js/app.js');
  return new Function('location', `${safeMatch[0]}\n${pathMatch[0]}\nreturn currentPath();`)({ hash });
}

// ============================================================================
// 1. ui.js: esc, avatar, fmtCount, timeAgo, friendlyError
// ============================================================================
describe('ui.js utilities & XSS escaping', () => {
  it('esc() escapes all five HTML-significant characters and neutralizes XSS payloads', () => {
    assert.equal(esc('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    assert.equal(esc(`" onclick='evil()' &`), '&quot; onclick=&#39;evil()&#39; &amp;');
    assert.equal(esc(''), '');
    assert.equal(esc(undefined), '');
    assert.equal(esc(42), '42');
    assert.equal(esc(null), 'null');
  });

  it('avatar() escapes photo URL, uses no-referrer + onerror fallback, and falls back to initials when empty', () => {
    const withPhoto = avatar({ photo: 'https://lh3.googleusercontent.com/a/123"onerror="alert(1)', name: 'Ana', size: 40 });
    assert.match(withPhoto, /referrerpolicy="no-referrer"/);
    assert.match(withPhoto, /onerror="this\.remove\(\)"/);
    assert.match(withPhoto, /&quot;onerror=&quot;/);

    const initials = avatar({ photo: '', name: 'Kelvyn Leandro', seed: 'u1', size: 40 });
    assert.match(initials, />KL<\/span>$/);

    const empty = avatar({ photo: '', name: '   ', seed: 'u1', size: 40 });
    assert.match(empty, />·<\/span>$/);
  });

  it('avatar() preserves astral emoji displayName intact without lone UTF-16 surrogates', () => {
    const html = avatar({ photo: '', name: '🌟 Ana', seed: 'u1', size: 40 });
    const inner = html.match(/>([^<]+)<\/span>$/)?.[1] || '';
    assert.equal(inner.isWellFormed(), true);
    assert.equal(inner, '🌟A');
  });

  it('fmtCount() formats counts in pt-BR', () => {
    assert.equal(fmtCount(null), '');
    assert.equal(fmtCount(undefined), '');
    assert.equal(fmtCount(0), '0');
    assert.equal(fmtCount(999), '999');
    assert.equal(fmtCount(1500), '1,5 mil');
    assert.equal(fmtCount(12000), '12 mil');
    assert.equal(fmtCount(2_300_000), '2,3 mi');
  });

  it('timeAgo() handles recent, minutes, hours, days, and Firestore-like timestamps', () => {
    const now = Date.now();
    assert.equal(timeAgo({ toMillis: () => now - 10_000 }), 'agora');
    assert.match(timeAgo(new Date(now - 5 * 60_000)), /5/);
    assert.match(timeAgo(new Date(now - 3 * 3600_000)), /3/);
    assert.match(timeAgo(new Date(now - 2 * 86400_000)), /2|anteontem/i);
    assert.ok(timeAgo(new Date(now - 30 * 86400_000)).length > 0);
  });

  it('friendlyError() maps Firestore errors cleanly and truncates long raw messages', () => {
    const permJson = JSON.stringify({ error: 'Missing or insufficient permissions.' });
    assert.equal(friendlyError(new Error(permJson)), 'Essa ação não é permitida pelas regras da rede.');
    assert.equal(friendlyError(new Error('RESOURCE_EXHAUSTED: quota')), 'A rede atingiu o limite gratuito de hoje. Tente novamente amanhã.');
    assert.equal(friendlyError(new Error('Client is offline')), 'Sem conexão no momento. Tente de novo.');
    assert.equal(friendlyError(new Error('x'.repeat(200))), 'Algo deu errado. Tente de novo.');
  });
});

// ============================================================================
// 2. richText() XSS, mentions & hashtags (from actual app.js)
// ============================================================================
describe('app.js richText() XSS, mentions & hashtags', () => {
  const richText = extractRichText();

  it('neutralizes HTML/JS injection even when mixed with @mentions and #hashtags', () => {
    const payload = '<img src=x onerror=alert(1)> @ana <script>x()</script> #saudade';
    const out = richText(payload);
    assert.doesNotMatch(out, /<img\b/i);
    assert.doesNotMatch(out, /<script\b/i);
    assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(out, /<a class="mention" href="#\/u\/ana">@ana<\/a>/);
    assert.match(out, /<span class="tag">#saudade<\/span>/);
  });

  it('links multiple mentions and Unicode Portuguese hashtags without breaking escaped apostrophes', () => {
    const out = richText(`Oi @ana_1 e @joao.silva\n@carol #férias_2012 #ação 'amigo`);
    assert.match(out, /<a class="mention" href="#\/u\/ana_1">@ana_1<\/a>/);
    assert.match(out, /<a class="mention" href="#\/u\/joao\.silva">@joao\.silva<\/a>/);
    assert.match(out, /<a class="mention" href="#\/u\/carol">@carol<\/a>/);
    assert.match(out, /<span class="tag">#férias_2012<\/span>/);
    assert.match(out, /<span class="tag">#ação<\/span>/);
    assert.match(out, /&#39;amigo/);
    assert.doesNotMatch(out, /<span class="tag">#39/);
  });

  it('does not link invalid/short handles or email addresses', () => {
    const out = richText('meu email é teste@gmail.com e @ab é curto');
    assert.doesNotMatch(out, /href="#\/u\/gmail/);
    assert.doesNotMatch(out, /href="#\/u\/ab"/);
  });

  it('richText() preserves trailing punctuation in "@maria." and lowercases capitalized "@Maria"', () => {
    const dotOut = richText('Saudades @maria.');
    assert.match(dotOut, /<a class="mention" href="#\/u\/maria">@maria<\/a>\./);

    const capOut = richText('Oi @Maria');
    assert.match(capOut, /<a class="mention" href="#\/u\/maria">@Maria<\/a>/);
  });
});

// ============================================================================
// 3. HANDLE_RE, LIMITS, UTF-16 vs UTF-8 / Unicode code points
// ============================================================================
describe('HANDLE_RE, LIMITS & Unicode emoji slicing vs firestore.rules', () => {
  const { mockFs } = createMockFirestore();
  const { mod: data } = loadDataModuleWithMocks(mockFs);

  it('HANDLE_RE validates allowed handles and rejects invalid ones', () => {
    for (const ok of ['ana', 'joao.silva', 'foto_2008', 'a.b_c012345678901234']) {
      assert.equal(data.HANDLE_RE.test(ok), true, `Expected ${ok} to be valid`);
    }
    for (const bad of ['', 'ab', 'a'.repeat(21), 'Ana', 'joão', 'ana-paula', 'ana silva', '@ana', 'ana!']) {
      assert.equal(data.HANDLE_RE.test(bad), false, `Expected ${bad} to be invalid`);
    }
  });

  it('data.js HANDLE_RE and LIMITS exactly match firestore.rules and firebase-blueprint.json', () => {
    const rulesHandleMatch = rulesSrc.match(/function isValidHandle\(h\)\s*\{\s*return h is string && h\.matches\('([^']+)'\)/);
    assert.ok(rulesHandleMatch);
    assert.equal(data.HANDLE_RE.source, rulesHandleMatch[1]);
    assert.equal(blueprint.entities.User.properties.handle.pattern, data.HANDLE_RE.source);

    assert.equal(data.LIMITS.name, blueprint.entities.User.properties.displayName.maxLength);
    assert.equal(data.LIMITS.bio, blueprint.entities.User.properties.bio.maxLength);
    assert.equal(data.LIMITS.caption, blueprint.entities.Post.properties.caption.maxLength);
    assert.equal(data.LIMITS.comment, blueprint.entities.Comment.properties.text.maxLength);
    assert.equal(data.LIMITS.ecoText, blueprint.entities.Eco.properties.text.maxLength);
    assert.equal(data.LIMITS.image, blueprint.entities.Post.properties.image.maxLength);

    // Check firestore.rules size bounds match LIMITS
    assert.match(rulesSrc, new RegExp(`data\\.displayName\\.size\\(\\) <= ${data.LIMITS.name}`));
    assert.match(rulesSrc, new RegExp(`data\\.bio\\.size\\(\\) <= ${data.LIMITS.bio}`));
    assert.match(rulesSrc, new RegExp(`data\\.caption\\.size\\(\\) <= ${data.LIMITS.caption}`));
    assert.match(rulesSrc, new RegExp(`data\\.text\\.size\\(\\) <= ${data.LIMITS.comment}`));
    assert.match(rulesSrc, new RegExp(`data\\.text\\.size\\(\\) <= ${data.LIMITS.ecoText}`));
    assert.match(rulesSrc, new RegExp(`img\\.size\\(\\) <= ${data.LIMITS.image}`));
  });

  it('addComment preview uses Unicode code-point slicing ([...text].slice(0,140)) matching firestore.rules text[0:140]', async () => {
    const { mockFs: mfs, calls } = createMockFirestore();
    const { mod } = loadDataModuleWithMocks(mfs);

    // 145 astral-plane emojis: UTF-16 length = 290, Unicode code-point length = 145
    const emojiComment = '📸'.repeat(145);
    assert.equal(emojiComment.length, 290);
    assert.equal([...emojiComment].length, 145);

    await mod.addComment(
      { id: 'post1', authorId: 'author_uid' },
      { uid: 'commenter_uid', handle: 'bia', displayName: 'Bia', photoURL: 'https://example.com/a.jpg' },
      emojiComment
    );

    assert.equal(calls.batches.length, 1);
    const batch = calls.batches[0];
    assert.equal(batch.length, 2);
    const notifOp = batch[1];
    assert.equal(notifOp.ref.path, `notifications/comment_${batch[0].ref.id}`);
    // Firestore rules text[0:140] slices 140 Unicode code points (= 280 UTF-16 units), with NO broken surrogates
    assert.equal([...notifOp.payload.preview].length, 140);
    assert.equal(notifOp.payload.preview, '📸'.repeat(140));
    assert.equal(notifOp.payload.preview.isWellFormed(), true);
  });

  it('app.js uses Unicode code-point slicing ([...text.value]) when switching Momento -> Eco', () => {
    assert.match(appSrc, /const chars = \[\.\.\.text\.value\];\s*if \(chars\.length > max\) text\.value = chars\.slice\(0, max\)\.join\(''\);/);
  });
});

// ============================================================================
// 4. sparkId, followId, chunk, feedPosts & recentEcos (real data.js logic)
// ============================================================================
describe('data.js deterministic IDs, chunking & feedPosts merging/sorting', () => {
  it('sparkId and followId are deterministic and match firestore.rules ID conventions', () => {
    const { mockFs } = createMockFirestore();
    const { mod } = loadDataModuleWithMocks(mockFs);

    assert.equal(mod.sparkId('p123', 'u456'), 'p123_u456');
    assert.equal(mod.sparkId('p123', 'u456'), mod.sparkId('p123', 'u456'));
    assert.equal(mod.followId('alice', 'bob'), 'alice_bob');
    assert.notEqual(mod.followId('alice', 'bob'), mod.followId('bob', 'alice'));

    assert.match(rulesSrc, /sparkId == request\.resource\.data\.postId \+ '_' \+ request\.auth\.uid/);
    assert.match(rulesSrc, /followId == request\.auth\.uid \+ '_' \+ request\.resource\.data\.followingId/);
  });

  it('feedPosts([]) returns empty array without querying Firestore', async () => {
    const { mockFs, calls } = createMockFirestore();
    const { mod } = loadDataModuleWithMocks(mockFs);

    const res = await mod.feedPosts([]);
    assert.deepEqual(res, []);
    assert.equal(calls.queries.length, 0);
  });

  it('feedPosts() chunks >30 authors into groups of 30, merges and sorts newest-first, and caps at n', async () => {
    const authorIds = Array.from({ length: 65 }, (_, i) => `u${i}`);
    const seenGroups = [];

    const { mockFs } = createMockFirestore({
      getDocs: (q) => {
        const inClause = q.clauses.find((c) => c.__type === 'where' && c.op === 'in');
        seenGroups.push(inClause.value);
        const docs = inClause.value.map((uid) => {
          const idx = Number(uid.slice(1));
          return {
            id: `post_${idx}`,
            data: () => ({
              authorId: uid,
              createdAt: { toMillis: () => 1_700_000_000_000 + idx * 1000 },
            }),
          };
        });
        return { docs };
      },
    });
    const { mod } = loadDataModuleWithMocks(mockFs);

    const posts = await mod.feedPosts(authorIds, 40);
    assert.deepEqual(
      seenGroups.map((g) => g.length),
      [30, 30, 5]
    );
    assert.equal(posts.length, 40);
    assert.equal(posts[0].id, 'post_64');
    assert.equal(posts[39].id, 'post_25');
    for (let i = 1; i < posts.length; i++) {
      assert.ok(posts[i - 1].createdAt.toMillis() >= posts[i].createdAt.toMillis());
    }
  });

  it('feedPosts() deduplicates authorIds across chunks and includes orderBy(createdAt, desc)', async () => {
    const authorIds = ['u_dup', ...Array.from({ length: 29 }, (_, i) => `u${i}`), 'u_dup'];
    const { mockFs, calls } = createMockFirestore({
      getDocs: (q) => {
        const inClause = q.clauses.find((c) => c.__type === 'where' && c.op === 'in');
        const docs = inClause.value.includes('u_dup')
          ? [{ id: 'dup_post', data: () => ({ authorId: 'u_dup', createdAt: { toMillis: () => 1000 } }) }]
          : [];
        return { docs };
      },
    });
    const { mod } = loadDataModuleWithMocks(mockFs);

    const posts = await mod.feedPosts(authorIds, 40);
    assert.equal(posts.length, 1);
    assert.equal(calls.queries.length, 1);
    for (const q of calls.queries) {
      const hasOrderBy = q.clauses.some((c) => c.__type === 'orderBy' && c.field === 'createdAt' && c.dir === 'desc');
      assert.equal(hasOrderBy, true, 'Expected feedPosts query to use orderBy(createdAt, desc)');
    }
  });

  it('addComment on own post skips notification creation (avoids recipientId == actorId rule failure)', async () => {
    const { mockFs, calls } = createMockFirestore();
    const { mod } = loadDataModuleWithMocks(mockFs);

    await mod.addComment(
      { id: 'p1', authorId: 'same_uid' },
      { uid: 'same_uid', handle: 'eu', displayName: 'Eu', photoURL: '' },
      'Foto antiga demais!'
    );
    assert.equal(calls.batches.length, 1);
    assert.equal(calls.batches[0].length, 1);
    assert.equal(calls.batches[0][0].ref.col, 'comments');
  });
});

// ============================================================================
// 5. image.js LIGHTS, lightCss & validation
// ============================================================================
describe('image.js LIGHTS, lightCss & input validation', () => {
  it('LIGHTS defines the 6 filters matching firestore.rules isValidFilter enum', () => {
    const rulesFilterMatch = rulesSrc.match(/function isValidFilter\(f\)\s*\{\s*return f is string && f in \[([^\]]+)\]/);
    assert.ok(rulesFilterMatch, 'Could not find isValidFilter in firestore.rules');
    const ruleFilters = rulesFilterMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));

    assert.deepEqual(
      LIGHTS.map((l) => l.id),
      ruleFilters
    );
    assert.equal(LIGHTS.length, 6);
    assert.equal(lightCss('original'), 'none');
    for (const l of LIGHTS) {
      assert.ok(l.name.length > 0);
      assert.equal(lightCss(l.id), l.css);
    }
    assert.equal(lightCss('nonexistent'), 'none');
    assert.equal(lightCss(undefined), 'none');
  });

  it('processImage() rejects non-image MIME types and gives clear HEIC guidance', async () => {
    await assert.rejects(
      () => processImage({ type: 'application/pdf', name: 'doc.pdf' }),
      /Escolha um arquivo de imagem\./
    );
    await assert.rejects(
      () => processImage({ type: 'image/heic', name: 'IMG_2015.HEIC' }),
      /HEIC/i
    );
  });
});

// ============================================================================
// 6. Full static & runtime contract checks: data.js <-> firestore.rules <-> blueprint
// ============================================================================
describe('Contract checks: data.js writes vs firestore.rules vs firebase-blueprint.json', () => {
  function extractRuleFields(fnName) {
    const re = new RegExp(`function ${fnName}\\(data\\)\\s*\\{[\\s\\S]*?hasRequiredFields\\(data,\\s*\\[([^\\]]+)\\]\\)[\\s\\S]*?hasOnlyAllowedFields\\(data,\\s*\\[([^\\]]+)\\]\\)`);
    const m = rulesSrc.match(re);
    assert.ok(m, `Could not parse ${fnName} in firestore.rules`);
    const parseList = (s) => s.split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean).sort();
    return { required: parseList(m[1]), allowed: parseList(m[2]) };
  }

  it('every collection in firebase-blueprint.json has a matching block in firestore.rules', () => {
    for (const colPath of Object.keys(blueprint.firestore)) {
      const colName = colPath.split('/')[1];
      assert.match(rulesSrc, new RegExp(`match /${colName}/\\{[^}]+\\}`), `Missing match block for /${colName}`);
    }
  });

  it('entity schemas in firebase-blueprint.json match hasRequiredFields/hasOnlyAllowedFields in firestore.rules', () => {
    const mapping = [
      ['User', 'isValidUser'],
      ['Post', 'isValidPost'],
      ['Spark', 'isValidSpark'],
      ['Comment', 'isValidComment'],
      ['Follow', 'isValidFollow'],
      ['Eco', 'isValidEco'],
      ['Notification', 'isValidNotification'],
    ];
    for (const [entityName, ruleFn] of mapping) {
      const bpFields = Object.keys(blueprint.entities[entityName].properties).sort();
      const bpRequired = [...blueprint.entities[entityName].required].sort();
      const ruleFields = extractRuleFields(ruleFn);
      assert.deepEqual(bpFields, bpRequired, `${entityName}: blueprint properties == required`);
      assert.deepEqual(ruleFields.required, bpRequired, `${entityName}: rules required == blueprint`);
      assert.deepEqual(ruleFields.allowed, bpFields, `${entityName}: rules allowed == blueprint`);
    }
  });

  it('every write operation in data.js emits the exact field set required by firestore.rules & blueprint', async () => {
    const { mockFs, calls } = createMockFirestore();
    const { mod } = loadDataModuleWithMocks(mockFs);
    const profile = {
      uid: 'uid_alice',
      handle: 'alice',
      displayName: 'Alice Silva',
      photoURL: 'https://example.com/alice.jpg',
    };
    const fakeImg = 'data:image/jpeg;base64,' + 'A'.repeat(100);

    await mod.createProfile('uid_alice', {
      handle: 'Alice',
      displayName: 'Alice Silva',
      photoURL: 'https://example.com/alice.jpg',
      bio: 'Fotos antigas',
    });
    const [handleWrite, userWrite] = calls.batches.at(-1);
    assert.equal(handleWrite.ref.path, 'handles/alice');
    assert.deepEqual(Object.keys(handleWrite.payload).sort(), ['uid']);
    assert.equal(userWrite.ref.path, 'users/uid_alice');
    assert.deepEqual(
      Object.keys(userWrite.payload).sort(),
      Object.keys(blueprint.entities.User.properties).sort()
    );

    await mod.updateProfile('uid_alice', { displayName: 'Alice S.', bio: 'Nova bio' });
    assert.deepEqual(Object.keys(calls.updates.at(-1).payload).sort(), ['bio', 'displayName']);

    await mod.createPost(profile, { image: fakeImg, caption: '2009!', aura: '#d95d39', filter: 'brasa' });
    assert.equal(calls.sets.at(-1).ref.col, 'posts');
    assert.deepEqual(
      Object.keys(calls.sets.at(-1).payload).sort(),
      Object.keys(blueprint.entities.Post.properties).sort()
    );

    await mod.createPost(profile, {
      image: fakeImg,
      caption: 'Vídeo antigo 2GB',
      aura: '#d95d39',
      filter: 'original',
      mediaType: 'video',
      mediaProvider: 'gdrive',
      mediaRef: '1AbCdEfGhIjKlMnOpQrStUvWx',
      mediaMime: 'video/mp4',
      mediaSize: 2_147_483_648,
      mediaDuration: 185,
    });
    assert.equal(calls.sets.at(-1).payload.mediaProvider, 'gdrive');
    assert.equal(calls.sets.at(-1).payload.mediaSize, 2_147_483_648);

    await mod.updateCaption('p1', 'Nova legenda');
    assert.deepEqual(Object.keys(calls.updates.at(-1).payload), ['caption']);

    await mod.setSpark({ id: 'p1', authorId: 'uid_bob' }, profile, true);
    const sparkSet = calls.sets.find((s) => s.ref.col === 'sparks');
    const sparkNotifSet = calls.sets.find((s) => s.ref.path === 'notifications/spark_p1_uid_alice');
    assert.equal(sparkSet.ref.path, 'sparks/p1_uid_alice');
    assert.deepEqual(Object.keys(sparkSet.payload).sort(), Object.keys(blueprint.entities.Spark.properties).sort());
    assert.ok(sparkNotifSet, 'Expected spark notification with deterministic ID');
    assert.deepEqual(
      Object.keys(sparkNotifSet.payload).sort(),
      Object.keys(blueprint.entities.Notification.properties).sort()
    );

    await mod.addComment({ id: 'p1', authorId: 'uid_bob' }, profile, 'Que nostalgia!');
    const [commentOp, commentNotifOp] = calls.batches.at(-1);
    assert.deepEqual(
      Object.keys(commentOp.payload).sort(),
      Object.keys(blueprint.entities.Comment.properties).sort()
    );
    assert.equal(commentNotifOp.ref.path, `notifications/comment_${commentOp.ref.id}`);

    await mod.setFollow(profile, 'uid_bob', true);
    const followSet = calls.sets.find((s) => s.ref.col === 'follows');
    const followNotifSet = calls.sets.find((s) => s.ref.path === 'notifications/follow_uid_alice_uid_bob');
    assert.equal(followSet.ref.path, 'follows/uid_alice_uid_bob');
    assert.ok(followNotifSet, 'Expected follow notification with deterministic ID');

    await mod.createEco(profile, { image: fakeImg, text: 'Agora!', aura: '#123456', filter: 'poente' });
    const ecoSet = calls.sets.find((s) => s.ref.col === 'ecos');
    assert.deepEqual(Object.keys(ecoSet.payload).sort(), Object.keys(blueprint.entities.Eco.properties).sort());

    await mod.markNotificationsRead(['n1', 'n2']);
    const readBatch = calls.batches.at(-1);
    assert.equal(readBatch.length, 2);
    for (const op of readBatch) {
      assert.equal(op.op, 'update');
      assert.deepEqual(op.payload, { read: true });
    }
  });
});

// ============================================================================
// 7. Structural & UX Regression Verifications (app.js / styles.css / index.html)
// ============================================================================
describe('Structural QA checks on app.js, styles.css & index.html', () => {
  it('currentPath() safely handles malformed percent-encoding without throwing URIError', () => {
    assert.deepEqual(runCurrentPath('#/u/%E0%A4%A'), ['u', '%E0%A4%A']);
    assert.deepEqual(runCurrentPath('#/u/joao%20silva'), ['u', 'joao silva']);
  });

  it('mobile layout provides sign-out controls in topbar and profileView', () => {
    assert.match(htmlSrc, /id="topbar-signout"/);
    assert.match(appSrc, /id="profile-signout"/);
    assert.match(htmlSrc, /https:\/\/accounts\.google\.com\/gsi\/client/);
  });

  it('postCard always includes .post__caption-author so adding a caption later shows the handle', () => {
    assert.match(appSrc, /<p class="post__caption" \$\{p\.caption \? '' : 'hidden'\}><a class="post__caption-author"/);
  });
});
