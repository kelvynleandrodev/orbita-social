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
const htmlSrc = readText('public/index.html');

function loadDataModuleWithMocks(mockFs) {
  const ops = [];
  const traced = async (meta, fn) => {
    const result = await fn();
    ops.push({ ...meta, ok: true });
    return result;
  };
  const logOp = (entry) => ops.push(entry);
  const OperationType = { CREATE: 'create', UPDATE: 'update', DELETE: 'delete', LIST: 'list', GET: 'get', WRITE: 'write' };

  const exportedNames = [];
  const body = dataSrc
    .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
    .replace(/^export\s+const\s+(\w+)/gm, (_, name) => (exportedNames.push(name), `const ${name}`))
    .replace(/^export\s+(async\s+)?function\s+(\w+)/gm, (_, asyncKw = '', name) => (exportedNames.push(name), `${asyncKw}function ${name}`));

  const factory = new Function('db', 'fs', 'OperationType', 'traced', 'logOp', `${body}\nreturn { ${exportedNames.join(', ')} };`);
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
    arrayUnion: (...vals) => ({ __arrayUnion: vals }),
    arrayRemove: (...vals) => ({ __arrayRemove: vals }),
    query: (col, ...clauses) => {
      const q = { __type: 'query', col, clauses };
      calls.queries.push(q);
      return q;
    },
    serverTimestamp: () => ({ __serverTimestamp: true }),
    Timestamp: { fromMillis: (ms) => ({ toMillis: () => ms, __ms: ms }) },
    getDoc: async (ref) => handlers.getDoc?.(ref) ?? { id: ref.id, exists: () => false, data: () => undefined },
    getDocs: async (q) => handlers.getDocs?.(q) ?? { docs: [], empty: true },
    setDoc: async (ref, payload) => (calls.sets.push({ ref, payload }), handlers.setDoc?.(ref, payload)),
    updateDoc: async (ref, payload) => (calls.updates.push({ ref, payload }), handlers.updateDoc?.(ref, payload)),
    deleteDoc: async (ref) => (calls.deletes.push({ ref }), handlers.deleteDoc?.(ref)),
    writeBatch: () => {
      const batchOps = [];
      return {
        set: (ref, payload) => batchOps.push({ op: 'set', ref, payload }),
        update: (ref, payload) => batchOps.push({ op: 'update', ref, payload }),
        delete: (ref) => batchOps.push({ op: 'delete', ref }),
        commit: async () => (calls.batches.push(batchOps), handlers.commit?.(batchOps)),
      };
    },
    getCountFromServer: async (q) => ({ data: () => ({ count: handlers.count?.(q) ?? 0 }) }),
    onSnapshot: (q, onNext, onErr) => handlers.onSnapshot?.(q, onNext, onErr) ?? (() => {}),
  };

  return { mockFs, calls };
}

function extractRichText() {
  const match = appSrc.match(/function richText\(t = ''\)\s*\{[\s\S]*?\n\}/);
  assert.ok(match, 'Could not find richText() in public/js/app.js');
  return new Function('esc', `${match[0]}; return richText;`)(esc);
}

function runCurrentPath(hash) {
  const safeMatch = appSrc.match(/function safeDecode\(seg\)\s*\{[\s\S]*?\n\}/);
  const pathMatch = appSrc.match(/function currentPath\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(safeMatch && pathMatch, 'Could not find safeDecode()/currentPath() in public/js/app.js');
  return new Function('location', `${safeMatch[0]}\n${pathMatch[0]}\nreturn currentPath();`)({ hash });
}

describe('ui.js utilities & XSS escaping', () => {
  it('esc() escapes HTML characters and neutralizes XSS payloads', () => {
    assert.equal(esc('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    assert.equal(esc(`" onclick='evil()' &`), '&quot; onclick=&#39;evil()&#39; &amp;');
    assert.equal(esc(undefined), '');
  });

  it('avatar() escapes photo URL, uses onerror fallback, and preserves astral emojis in initials', () => {
    const withPhoto = avatar({ photo: 'https://lh3.googleusercontent.com/a/123"onerror="alert(1)', name: 'Ana', size: 40 });
    assert.match(withPhoto, /referrerpolicy="no-referrer"/);
    assert.match(withPhoto, /onerror="this\.remove\(\)"/);
    assert.match(withPhoto, /&quot;onerror=&quot;/);

    const html = avatar({ photo: '', name: '🌟 Ana', seed: 'u1', size: 40 });
    const inner = html.match(/>([^<]+)<\/span>$/)?.[1] || '';
    assert.equal(inner.isWellFormed(), true);
    assert.equal(inner, '🌟A');
  });

  it('fmtCount(), timeAgo(), and friendlyError() behave as expected', () => {
    assert.equal(fmtCount(1500), '1,5 mil');
    assert.equal(timeAgo({ toMillis: () => Date.now() - 10_000 }), 'agora');
    assert.equal(friendlyError(new Error('RESOURCE_EXHAUSTED')), 'A rede atingiu o limite gratuito de hoje. Tente novamente amanhã.');
  });
});

describe('app.js richText() & safe routing', () => {
  const richText = extractRichText();

  it('neutralizes HTML injection and handles @mentions, @Maria, trailing punctuation, and Portuguese #tags', () => {
    const out = richText('<img src=x onerror=alert(1)> Oi @Maria e @ana. #férias_2012');
    assert.doesNotMatch(out, /<img\b/i);
    assert.match(out, /<a class="mention" href="#\/u\/maria">@Maria<\/a>/);
    assert.match(out, /<a class="mention" href="#\/u\/ana">@ana<\/a>\./);
    assert.match(out, /<span class="tag">#férias_2012<\/span>/);
  });

  it('currentPath() safely handles malformed percent-encoding without throwing URIError', () => {
    assert.deepEqual(runCurrentPath('#/u/%E0%A4%A'), ['u', '%E0%A4%A']);
    assert.deepEqual(runCurrentPath('#/convite/abc123def456'), ['convite', 'abc123def456']);
  });
});

describe('Group-first data.js: groups, invites, unified feed fan-out & visibility', () => {
  it('createGroup creates group + groupInvite atomically with a valid 16-char inviteCode', async () => {
    const { mockFs, calls } = createMockFirestore();
    const { mod } = loadDataModuleWithMocks(mockFs);
    const profile = { uid: 'u1', handle: 'kelvyn', displayName: 'Kelvyn', photoURL: '' };

    const created = await mod.createGroup(profile, {
      name: 'Turma 2012',
      description: 'Fotos antigas da escola',
      color: '#d95d39',
      visibility: 'private',
    });

    assert.equal(mod.INVITE_CODE_RE.test(created.inviteCode), true);
    assert.equal(calls.batches.length, 1);
    const [groupOp, inviteOp] = calls.batches[0];
    assert.equal(groupOp.ref.col, 'groups');
    assert.deepEqual(groupOp.payload.memberIds, ['u1']);
    assert.equal(groupOp.payload.visibility, 'private');
    assert.equal(inviteOp.ref.path, `groupInvites/${created.inviteCode}`);
    assert.equal(inviteOp.payload.groupId, created.id);
    assert.equal(inviteOp.payload.active, true);
  });

  it('joinGroupWithInvite creates atomic groupJoins proof + updates memberIds + notifies owner', async () => {
    const { mockFs, calls } = createMockFirestore();
    const { mod } = loadDataModuleWithMocks(mockFs);
    const profile = { uid: 'u2', handle: 'bia', displayName: 'Bia', photoURL: '' };
    const invite = { code: 'abcd1234efgh5678', groupId: 'g1', groupName: 'Turma 2012', createdBy: 'u1' };

    await mod.joinGroupWithInvite(profile, invite);
    assert.equal(calls.batches.length, 1);
    const [joinOp, groupUpdateOp] = calls.batches[0];
    assert.equal(joinOp.ref.path, 'groupJoins/g1_u2');
    assert.equal(joinOp.payload.inviteCode, 'abcd1234efgh5678');
    assert.equal(groupUpdateOp.ref.path, 'groups/g1');
    assert.deepEqual(groupUpdateOp.payload.memberIds, { __arrayUnion: ['u2'] });

    const joinNotif = calls.sets.find((s) => s.ref.path === 'notifications/join_g1_u2');
    assert.ok(joinNotif, 'Expected deterministic join notification for group owner');
    assert.equal(joinNotif.payload.type, 'join');
    assert.equal(joinNotif.payload.groupId, 'g1');
  });

  it('feedGroupsPosts queries 1 per group with orderBy(createdAt, desc), deduplicates, and merges newest-first', async () => {
    const { mockFs, calls } = createMockFirestore({
      getDocs: (q) => {
        const gid = q.clauses.find((c) => c.__type === 'where' && c.field === 'groupId')?.value;
        if (gid === 'g1') {
          return {
            docs: [
              { id: 'p_old', data: () => ({ groupId: 'g1', groupName: 'Escola', createdAt: { toMillis: () => 1000 } }) },
              { id: 'p_new', data: () => ({ groupId: 'g1', groupName: 'Escola', createdAt: { toMillis: () => 3000 } }) },
            ],
          };
        }
        return {
          docs: [{ id: 'p_mid', data: () => ({ groupId: 'g2', groupName: 'Família', createdAt: { toMillis: () => 2000 } }) }],
        };
      },
    });
    const { mod } = loadDataModuleWithMocks(mockFs);
    const posts = await mod.feedGroupsPosts([
      { id: 'g1', name: 'Escola' },
      { id: 'g2', name: 'Família' },
      { id: 'g1', name: 'Escola' }, // duplicate group entry must be deduped
    ]);

    assert.equal(calls.queries.length, 2);
    for (const q of calls.queries) {
      assert.ok(q.clauses.some((c) => c.__type === 'orderBy' && c.field === 'createdAt' && c.dir === 'desc'));
    }
    assert.deepEqual(
      posts.map((p) => p.id),
      ['p_new', 'p_mid', 'p_old']
    );
  });

  it('addComment slices emoji previews by Unicode code points matching firestore.rules', async () => {
    const { mockFs, calls } = createMockFirestore();
    const { mod } = loadDataModuleWithMocks(mockFs);
    const emojiComment = '📸'.repeat(145);
    await mod.addComment(
      { id: 'p1', groupId: 'g1', groupName: 'Escola', groupVisibility: 'private', authorId: 'u_owner' },
      { uid: 'u_friend', handle: 'bia', displayName: 'Bia', photoURL: '' },
      emojiComment
    );
    const [commentOp, notifOp] = calls.batches.at(-1);
    assert.equal(notifOp.ref.path, `notifications/comment_${commentOp.ref.id}`);
    assert.equal([...notifOp.payload.preview].length, 140);
    assert.equal(notifOp.payload.preview.isWellFormed(), true);
  });
});

describe('image.js filters & validation', () => {
  it('LIGHTS matches firestore.rules isValidFilter enum', () => {
    const m = rulesSrc.match(/function isValidFilter\(f\)\s*\{\s*return f is string && f in \[([^\]]+)\]/);
    assert.ok(m);
    const ruleFilters = m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));
    assert.deepEqual(LIGHTS.map((l) => l.id), ruleFilters);
    assert.equal(lightCss('original'), 'none');
  });

  it('processImage rejects non-images and explains HEIC clearly', async () => {
    await assert.rejects(() => processImage({ type: 'application/pdf', name: 'x.pdf' }), /Escolha um arquivo de imagem\./);
    await assert.rejects(() => processImage({ type: 'image/heic', name: 'IMG.HEIC' }), /HEIC/i);
  });
});

describe('Contract checks: data.js <-> firestore.rules <-> firebase-blueprint.json', () => {
  function extractRuleFields(fnName) {
    const re = new RegExp(`function ${fnName}\\(data\\)\\s*\\{[\\s\\S]*?hasRequiredFields\\(data,\\s*\\[([^\\]]+)\\]\\)[\\s\\S]*?hasOnlyAllowedFields\\(data,\\s*\\[([^\\]]+)\\]\\)`);
    const m = rulesSrc.match(re);
    assert.ok(m, `Could not parse ${fnName} in firestore.rules`);
    const parseList = (s) => s.split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean).sort();
    return { required: parseList(m[1]), allowed: parseList(m[2]) };
  }

  it('every collection in firebase-blueprint.json has a match block and matching validator in firestore.rules', () => {
    for (const colPath of Object.keys(blueprint.firestore)) {
      const colName = colPath.split('/')[1];
      assert.match(rulesSrc, new RegExp(`match /${colName}/\\{[^}]+\\}`), `Missing match block for /${colName}`);
    }
    const mapping = [
      ['User', 'isValidUser'],
      ['Group', 'isValidGroup'],
      ['GroupEmailInvite', 'isValidGroupEmailInvite'],
      ['GroupInvite', 'isValidGroupInvite'],
      ['GroupJoin', 'isValidGroupJoin'],
      ['Post', 'isValidPost'],
      ['Spark', 'isValidSpark'],
      ['Comment', 'isValidComment'],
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
    const profile = { uid: 'uid_alice', handle: 'alice', displayName: 'Alice Silva', photoURL: 'https://example.com/a.jpg' };
    const group = { id: 'g1', name: 'Turma 2012', color: '#d95d39', visibility: 'private', ownerId: 'uid_alice' };
    const fakeImg = 'data:image/jpeg;base64,' + 'A'.repeat(100);

    await mod.createProfile('uid_alice', { handle: 'alice', displayName: 'Alice Silva', photoURL: 'https://example.com/a.jpg', bio: 'Oi' });
    const [hOp, uOp] = calls.batches.at(-1);
    assert.deepEqual(Object.keys(hOp.payload).sort(), ['uid']);
    assert.deepEqual(Object.keys(uOp.payload).sort(), Object.keys(blueprint.entities.User.properties).sort());

    await mod.createGroup(profile, { name: 'Turma 2012', description: 'Memórias', color: '#d95d39', visibility: 'private' });
    const [gOp, giOp] = calls.batches.at(-1);
    assert.deepEqual(Object.keys(gOp.payload).sort(), Object.keys(blueprint.entities.Group.properties).sort());
    assert.deepEqual(Object.keys(giOp.payload).sort(), Object.keys(blueprint.entities.GroupInvite.properties).sort());

    await mod.inviteEmailToGroup(group, 'uid_alice', 'Amigo@Gmail.com');
    const emInvSet = calls.sets.find((s) => s.ref.path === 'groupEmailInvites/g1_amigo@gmail.com');
    assert.ok(emInvSet, 'Expected deterministic private email invite');
    assert.deepEqual(Object.keys(emInvSet.payload).sort(), Object.keys(blueprint.entities.GroupEmailInvite.properties).sort());

    await mod.acceptEmailInvite(profile, { id: 'g1_amigo@gmail.com', groupId: 'g1', groupName: 'Turma 2012', invitedBy: 'uid_bob' });
    const [delInv, addMem] = calls.batches.at(-1);
    assert.equal(delInv.op, 'delete');
    assert.equal(delInv.ref.path, 'groupEmailInvites/g1_amigo@gmail.com');
    assert.equal(addMem.op, 'update');
    assert.equal(addMem.ref.path, 'groups/g1');

    await mod.createPost(profile, group, { image: fakeImg, caption: '2012!', aura: '#d95d39', filter: 'brasa' });
    assert.deepEqual(Object.keys(calls.sets.at(-1).payload).sort(), Object.keys(blueprint.entities.Post.properties).sort());

    await mod.setSpark({ id: 'p1', groupId: 'g1', groupName: 'Turma 2012', groupVisibility: 'private', authorId: 'uid_bob' }, profile, true);
    const sparkSet = calls.sets.find((s) => s.ref.col === 'sparks');
    const sparkNotif = calls.sets.find((s) => s.ref.path === 'notifications/spark_p1_uid_alice');
    assert.deepEqual(Object.keys(sparkSet.payload).sort(), Object.keys(blueprint.entities.Spark.properties).sort());
    assert.deepEqual(Object.keys(sparkNotif.payload).sort(), Object.keys(blueprint.entities.Notification.properties).sort());

    await mod.addComment({ id: 'p1', groupId: 'g1', groupName: 'Turma 2012', groupVisibility: 'private', authorId: 'uid_bob' }, profile, 'Nostalgia!');
    const [cOp, cnOp] = calls.batches.at(-1);
    assert.deepEqual(Object.keys(cOp.payload).sort(), Object.keys(blueprint.entities.Comment.properties).sort());
    assert.deepEqual(Object.keys(cnOp.payload).sort(), Object.keys(blueprint.entities.Notification.properties).sort());

    await mod.createEco(profile, group, { image: fakeImg, text: 'Agora!', aura: '#123456', filter: 'poente' });
    const ecoSet = calls.sets.find((s) => s.ref.col === 'ecos');
    assert.deepEqual(Object.keys(ecoSet.payload).sort(), Object.keys(blueprint.entities.Eco.properties).sort());
  });

  it('UI highlights group banner on feed cards and retains mobile sign-out + GSI script', () => {
    assert.match(appSrc, /class="post__group"/);
    assert.match(htmlSrc, /id="topbar-signout"/);
    assert.match(htmlSrc, /https:\/\/accounts\.google\.com\/gsi\/client/);
  });
});
