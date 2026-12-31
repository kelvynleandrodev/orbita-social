// Camada de dados da Órbita.
// Cada função aqui representa uma operação "de produto" (publicar, seguir,
// soltar faísca...) traduzida em leituras e escritas no Firestore.
import { db, fs, OperationType } from './firebase.js';
import { traced, logOp } from './trace.js';

const {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  writeBatch,
  getCountFromServer,
  onSnapshot,
  Timestamp,
} = fs;

const snapDocs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
const one = (snap) => (snap.exists() ? { id: snap.id, ...snap.data() } : null);

export const HANDLE_RE = /^[a-z0-9_.]{3,20}$/;
export const LIMITS = { caption: 2200, comment: 500, bio: 160, name: 40, ecoText: 120, image: 700000 };

// ---------- Perfis ----------

export function getProfile(uid) {
  const path = `users/${uid}`;
  return traced(
    { kind: 'read', op: OperationType.GET, label: 'Abrir perfil', path, countDocs: (r) => (r ? 1 : 0) },
    async () => one(await getDoc(doc(db, 'users', uid)))
  );
}

export async function getProfileByHandle(handle) {
  const h = handle.toLowerCase();
  const claim = await traced(
    {
      kind: 'read',
      op: OperationType.GET,
      label: 'Resolver @apelido → id',
      path: `handles/${h}`,
      detail: 'busca direta pela chave (índice único de apelidos)',
      countDocs: (r) => (r ? 1 : 0),
    },
    async () => one(await getDoc(doc(db, 'handles', h)))
  );
  if (!claim) return null;
  return getProfile(claim.uid);
}

export async function isHandleTaken(handle) {
  const h = handle.toLowerCase();
  const snap = await traced(
    { kind: 'read', op: OperationType.GET, label: 'Checar apelido disponível', path: `handles/${h}`, countDocs: () => 1 },
    () => getDoc(doc(db, 'handles', h))
  );
  return snap.exists();
}

export function createProfile(uid, { handle, displayName, photoURL, bio }) {
  const h = handle.toLowerCase();
  return traced(
    {
      kind: 'write',
      op: OperationType.WRITE,
      label: 'Criar perfil',
      path: `users/${uid} + handles/${h}`,
      detail: 'escrita em lote (atômica): reserva o apelido e cria o perfil juntos',
    },
    async () => {
      const batch = writeBatch(db);
      batch.set(doc(db, 'handles', h), { uid });
      batch.set(doc(db, 'users', uid), {
        uid,
        handle: h,
        displayName,
        photoURL: photoURL || '',
        bio: bio || '',
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    }
  );
}

export function updateProfile(uid, { displayName, bio }) {
  return traced(
    { kind: 'write', op: OperationType.UPDATE, label: 'Editar perfil', path: `users/${uid}` },
    () => updateDoc(doc(db, 'users', uid), { displayName, bio })
  );
}

export function listNewUsers(n = 8) {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Pessoas novas',
      path: 'users',
      detail: `ordenar por data de entrada, limite ${n}`,
      countDocs: (r) => r.length,
    },
    async () => snapDocs(await getDocs(query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(n))))
  );
}

// ---------- Momentos (posts) ----------

function authorFields(profile) {
  return {
    authorId: profile.uid,
    authorHandle: profile.handle,
    authorName: profile.displayName,
    authorPhoto: profile.photoURL || '',
  };
}

export function createPost(profile, { image, caption, aura, filter }) {
  const ref = doc(collection(db, 'posts'));
  return traced(
    {
      kind: 'write',
      op: OperationType.CREATE,
      label: 'Publicar momento',
      path: `posts/${ref.id}`,
      detail: `imagem ${(image.length / 1024).toFixed(0)} KB + dados do autor copiados (desnormalização)`,
    },
    async () => {
      await setDoc(ref, {
        ...authorFields(profile),
        image,
        caption,
        aura,
        filter,
        createdAt: serverTimestamp(),
      });
      return ref.id;
    }
  );
}

export function updateCaption(postId, caption) {
  return traced(
    { kind: 'write', op: OperationType.UPDATE, label: 'Editar legenda', path: `posts/${postId}` },
    () => updateDoc(doc(db, 'posts', postId), { caption })
  );
}

export function deletePost(postId) {
  return traced(
    { kind: 'write', op: OperationType.DELETE, label: 'Apagar momento', path: `posts/${postId}` },
    () => deleteDoc(doc(db, 'posts', postId))
  );
}

export function getPost(postId) {
  return traced(
    { kind: 'read', op: OperationType.GET, label: 'Abrir momento', path: `posts/${postId}`, countDocs: (r) => (r ? 1 : 0) },
    async () => one(await getDoc(doc(db, 'posts', postId)))
  );
}

export function explorePosts(n = 60) {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Explorar',
      path: 'posts',
      detail: `todos os momentos, mais recentes primeiro, limite ${n}`,
      countDocs: (r) => r.length,
    },
    async () => snapDocs(await getDocs(query(collection(db, 'posts'), orderBy('createdAt', 'desc'), limit(n))))
  );
}

const byNewest = (a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0);
const byOldest = (a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0);

export function userPosts(uid, n = 60) {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Momentos do perfil',
      path: 'posts',
      detail: `onde autor == ${uid.slice(0, 6)}…`,
      countDocs: (r) => r.length,
    },
    async () =>
      snapDocs(await getDocs(query(collection(db, 'posts'), where('authorId', '==', uid), limit(n)))).sort(byNewest)
  );
}

const chunk = (arr, size) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

/**
 * Feed "Órbita": modelo fan-out na LEITURA.
 * Buscamos os posts de quem você segue no momento em que abre o feed,
 * em grupos de até 30 autores por consulta, e juntamos tudo ordenado.
 */
export async function feedPosts(authorIds, n = 40) {
  const groups = chunk(authorIds, 30);
  const results = await Promise.all(
    groups.map((ids, i) =>
      traced(
        {
          kind: 'read',
          op: OperationType.LIST,
          label: `Montar feed (consulta ${i + 1}/${groups.length})`,
          path: 'posts',
          detail: `onde autor ∈ [${ids.length} perfis]`,
          countDocs: (r) => r.length,
        },
        async () => snapDocs(await getDocs(query(collection(db, 'posts'), where('authorId', 'in', ids), limit(100))))
      )
    )
  );
  const t0 = performance.now();
  const merged = results.flat().sort(byNewest).slice(0, n);
  logOp({
    kind: 'compute',
    label: 'Mesclar e ordenar feed',
    path: 'no seu aparelho',
    detail: `${results.flat().length} momentos → ${merged.length} mais recentes`,
    ms: Math.round(performance.now() - t0),
    ok: true,
  });
  return merged;
}

// ---------- Faíscas (curtidas) ----------

export const sparkId = (postId, uid) => `${postId}_${uid}`;

export function countSparks(postId) {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Contar faíscas',
      path: 'sparks',
      detail: 'agregação count() no servidor — não baixa os documentos',
    },
    async () => (await getCountFromServer(query(collection(db, 'sparks'), where('postId', '==', postId)))).data().count
  );
}

export function hasSparked(postId, uid) {
  const id = sparkId(postId, uid);
  return traced(
    { kind: 'read', op: OperationType.GET, label: 'Eu já soltei faísca?', path: `sparks/${id}`, countDocs: () => 1 },
    async () => (await getDoc(doc(db, 'sparks', id))).exists()
  );
}

export async function setSpark(post, profile, on) {
  const id = sparkId(post.id, profile.uid);
  if (!on) {
    return traced(
      { kind: 'write', op: OperationType.DELETE, label: 'Recolher faísca', path: `sparks/${id}` },
      () => deleteDoc(doc(db, 'sparks', id))
    );
  }
  await traced(
    {
      kind: 'write',
      op: OperationType.CREATE,
      label: 'Soltar faísca',
      path: `sparks/${id}`,
      detail: 'id = post_usuário garante no máximo 1 faísca por pessoa',
    },
    () =>
      setDoc(doc(db, 'sparks', id), {
        postId: post.id,
        userId: profile.uid,
        postAuthorId: post.authorId,
        createdAt: serverTimestamp(),
      })
  );
  if (post.authorId !== profile.uid) {
    notify(`spark_${id}`, profile, { recipientId: post.authorId, type: 'spark', postId: post.id }).catch(() => {});
  }
}

// ---------- Comentários ----------

export function countComments(postId) {
  return traced(
    { kind: 'read', op: OperationType.LIST, label: 'Contar comentários', path: 'comments', detail: 'agregação count()' },
    async () => (await getCountFromServer(query(collection(db, 'comments'), where('postId', '==', postId)))).data().count
  );
}

export function listenComments(postId, onData, onError) {
  logOp({
    kind: 'listen',
    label: 'Ouvir comentários ao vivo',
    path: 'comments',
    detail: `onde post == ${postId.slice(0, 6)}… (o servidor empurra novidades)`,
    ok: true,
  });
  let first = true;
  return onSnapshot(
    query(collection(db, 'comments'), where('postId', '==', postId), limit(200)),
    (snap) => {
      const changes = snap.docChanges().length;
      logOp({
        kind: 'push',
        label: first ? 'Comentários carregados' : 'Novidade empurrada',
        path: 'comments',
        detail: `${changes} mudança(s)`,
        docs: changes,
        ok: true,
      });
      first = false;
      onData(snapDocs(snap).sort(byOldest));
    },
    (err) => {
      logOp({ kind: 'listen', label: 'Erro ao ouvir comentários', path: 'comments', ok: false, error: err.message });
      onError?.(err);
    }
  );
}

export function addComment(post, profile, text) {
  const ref = doc(collection(db, 'comments'));
  return traced(
    {
      kind: 'write',
      op: OperationType.WRITE,
      label: 'Comentar',
      path: `comments/${ref.id}${post.authorId !== profile.uid ? ' + notifications' : ''}`,
      detail: 'lote atômico: comentário + sinal para o autor',
    },
    async () => {
      const batch = writeBatch(db);
      batch.set(ref, {
        postId: post.id,
        authorId: profile.uid,
        authorHandle: profile.handle,
        authorName: profile.displayName,
        authorPhoto: profile.photoURL || '',
        text,
        createdAt: serverTimestamp(),
      });
      if (post.authorId !== profile.uid) {
        batch.set(doc(db, 'notifications', `comment_${ref.id}`), notificationData(profile, {
          recipientId: post.authorId,
          type: 'comment',
          postId: post.id,
          commentId: ref.id,
          preview: [...text].slice(0, 140).join(''),
        }));
      }
      await batch.commit();
    }
  );
}

export function deleteComment(commentId) {
  return traced(
    { kind: 'write', op: OperationType.DELETE, label: 'Apagar comentário', path: `comments/${commentId}` },
    () => deleteDoc(doc(db, 'comments', commentId))
  );
}

// ---------- Seguir ----------

export const followId = (a, b) => `${a}_${b}`;

export function getFollowingIds(uid) {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Quem eu sigo',
      path: 'follows',
      detail: 'onde seguidor == eu',
      countDocs: (r) => r.length,
    },
    async () =>
      (await getDocs(query(collection(db, 'follows'), where('followerId', '==', uid), limit(500)))).docs.map(
        (d) => d.data().followingId
      )
  );
}

export function countFollowers(uid) {
  return traced(
    { kind: 'read', op: OperationType.LIST, label: 'Contar seguidores', path: 'follows', detail: 'count() onde seguindo == perfil' },
    async () => (await getCountFromServer(query(collection(db, 'follows'), where('followingId', '==', uid)))).data().count
  );
}

export function countFollowing(uid) {
  return traced(
    { kind: 'read', op: OperationType.LIST, label: 'Contar seguindo', path: 'follows', detail: 'count() onde seguidor == perfil' },
    async () => (await getCountFromServer(query(collection(db, 'follows'), where('followerId', '==', uid)))).data().count
  );
}

export async function setFollow(profile, targetUid, on) {
  const id = followId(profile.uid, targetUid);
  if (!on) {
    return traced(
      { kind: 'write', op: OperationType.DELETE, label: 'Deixar de seguir', path: `follows/${id}` },
      () => deleteDoc(doc(db, 'follows', id))
    );
  }
  await traced(
    { kind: 'write', op: OperationType.CREATE, label: 'Seguir', path: `follows/${id}`, detail: 'aresta do grafo social: eu → perfil' },
    () => setDoc(doc(db, 'follows', id), { followerId: profile.uid, followingId: targetUid, createdAt: serverTimestamp() })
  );
  notify(`follow_${id}`, profile, { recipientId: targetUid, type: 'follow' }).catch(() => {});
}

// ---------- Ecos (somem em 24h) ----------

export function createEco(profile, { image, text, aura, filter }) {
  const ref = doc(collection(db, 'ecos'));
  return traced(
    { kind: 'write', op: OperationType.CREATE, label: 'Soltar eco (24h)', path: `ecos/${ref.id}` },
    () => setDoc(ref, { ...authorFields(profile), image, text, aura, filter, createdAt: serverTimestamp() })
  );
}

export function deleteEco(ecoId) {
  return traced(
    { kind: 'write', op: OperationType.DELETE, label: 'Apagar eco', path: `ecos/${ecoId}` },
    () => deleteDoc(doc(db, 'ecos', ecoId))
  );
}

export async function recentEcos(authorIds) {
  const cutoff = Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000);
  const all = await traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Ecos das últimas 24h',
      path: 'ecos',
      detail: 'criado > agora − 24h',
      countDocs: (r) => r.length,
    },
    async () =>
      snapDocs(await getDocs(query(collection(db, 'ecos'), where('createdAt', '>', cutoff), orderBy('createdAt', 'desc'), limit(100))))
  );
  if (!authorIds) return all;
  const set = new Set(authorIds);
  return all.filter((e) => set.has(e.authorId));
}

// ---------- Sinais (notificações) ----------

function notificationData(profile, { recipientId, type, postId = '', commentId = '', preview = '' }) {
  return {
    recipientId,
    actorId: profile.uid,
    actorHandle: profile.handle,
    actorName: profile.displayName,
    actorPhoto: profile.photoURL || '',
    type,
    postId,
    commentId,
    preview,
    read: false,
    createdAt: serverTimestamp(),
  };
}

function notify(id, profile, data) {
  return traced(
    {
      kind: 'write',
      op: OperationType.CREATE,
      label: 'Enviar sinal',
      path: `notifications/${id}`,
      detail: 'id fixo evita sinais repetidos',
    },
    () => setDoc(doc(db, 'notifications', id), notificationData(profile, data))
  );
}

export function listenNotifications(uid, onData, onError) {
  logOp({ kind: 'listen', label: 'Ouvir meus sinais ao vivo', path: 'notifications', detail: 'onde destinatário == eu', ok: true });
  return onSnapshot(
    query(collection(db, 'notifications'), where('recipientId', '==', uid), limit(60)),
    (snap) => {
      logOp({ kind: 'push', label: 'Sinais atualizados', path: 'notifications', detail: `${snap.docChanges().length} mudança(s)`, docs: snap.docChanges().length, ok: true });
      onData(snapDocs(snap).sort(byNewest));
    },
    (err) => {
      logOp({ kind: 'listen', label: 'Erro ao ouvir sinais', path: 'notifications', ok: false, error: err.message });
      onError?.(err);
    }
  );
}

export function markNotificationsRead(ids) {
  if (!ids.length) return Promise.resolve();
  return traced(
    { kind: 'write', op: OperationType.UPDATE, label: 'Marcar sinais como vistos', path: 'notifications', detail: `${ids.length} documento(s) em lote` },
    async () => {
      const batch = writeBatch(db);
      ids.slice(0, 400).forEach((id) => batch.update(doc(db, 'notifications', id), { read: true }));
      await batch.commit();
    }
  );
}
