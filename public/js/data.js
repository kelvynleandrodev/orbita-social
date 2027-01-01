// Camada de dados da Órbita — Arquitetura por Grupos de Amigos (Abertos & Privados).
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
  arrayUnion,
  arrayRemove,
} = fs;

const snapDocs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
const one = (snap) => (snap.exists() ? { id: snap.id, ...snap.data() } : null);
const byNewest = (a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0);

export const HANDLE_RE = /^[a-z0-9_.]{3,20}$/;
export const INVITE_CODE_RE = /^[a-z0-9]{12,24}$/;
export const EMAIL_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export const LIMITS = {
  caption: 2200,
  comment: 500,
  bio: 160,
  name: 40,
  ecoText: 120,
  image: 700000,
  groupName: 40,
  groupDesc: 200,
};

export const GROUP_COLORS = [
  { hex: '#d95d39', label: 'Terracota' },
  { hex: '#2a6a8c', label: 'Atlântico' },
  { hex: '#2d7a4f', label: 'Sálvia' },
  { hex: '#b67d22', label: 'Âmbar' },
  { hex: '#9e3f5b', label: 'Vinho' },
  { hex: '#525b88', label: 'Índigo' },
  { hex: '#6c584c', label: 'Café' },
  { hex: '#3d6b66', label: 'Pinho' },
];

export function generateInviteCode(length = 16) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

// ---------- Perfis ----------

export function getProfile(uid) {
  const path = `users/${uid}`;
  return traced(
    { kind: 'read', op: OperationType.GET, label: 'Abrir perfil', path, countDocs: (r) => (r ? 1 : 0) },
    async () => one(await getDoc(doc(db, 'users', uid)))
  );
}

export function listenProfile(uid, onData, onError) {
  logOp({ kind: 'listen', label: 'Sincronizar meu perfil', path: `users/${uid}`, detail: 'mantém nome e bio atualizados entre abas', ok: true });
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => onData(one(snap)),
    (err) => onError?.(err)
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

export async function getProfilesByIds(uids) {
  const unique = [...new Set((uids || []).filter(Boolean))].slice(0, 40);
  const docs = await Promise.all(unique.map((uid) => getProfile(uid).catch(() => null)));
  return docs.filter(Boolean);
}

// ---------- Grupos de Amigos (Abertos & Privados) ----------

export function createGroup(profile, { name, description = '', color = '#d95d39', visibility = 'private' }) {
  const groupRef = doc(collection(db, 'groups'));
  const inviteCode = generateInviteCode(16);
  return traced(
    {
      kind: 'write',
      op: OperationType.WRITE,
      label: `Criar grupo (${visibility === 'open' ? 'aberto' : 'privado'})`,
      path: `groups/${groupRef.id} + groupInvites/${inviteCode}`,
      detail: 'lote atômico: cria o grupo e gera o link de convite juntos',
    },
    async () => {
      const batch = writeBatch(db);
      batch.set(groupRef, {
        name,
        description,
        color,
        visibility,
        ownerId: profile.uid,
        memberIds: [profile.uid],
        inviteCode,
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, 'groupInvites', inviteCode), {
        code: inviteCode,
        groupId: groupRef.id,
        groupName: name,
        groupColor: color,
        visibility,
        createdBy: profile.uid,
        active: true,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      return { id: groupRef.id, inviteCode };
    }
  );
}

export function getGroup(groupId) {
  return traced(
    { kind: 'read', op: OperationType.GET, label: 'Abrir grupo', path: `groups/${groupId}`, countDocs: (r) => (r ? 1 : 0) },
    async () => one(await getDoc(doc(db, 'groups', groupId)))
  );
}

export function listenMyGroups(uid, onData, onError) {
  logOp({ kind: 'listen', label: 'Ouvir meus grupos ao vivo', path: 'groups', detail: 'onde memberIds contém eu', ok: true });
  return onSnapshot(
    query(collection(db, 'groups'), where('memberIds', 'array-contains', uid), limit(60)),
    (snap) => {
      logOp({ kind: 'push', label: 'Meus grupos atualizados', path: 'groups', detail: `${snap.docs.length} grupo(s)`, docs: snap.docChanges().length, ok: true });
      onData(snapDocs(snap).sort(byNewest));
    },
    (err) => {
      logOp({ kind: 'listen', label: 'Erro ao ouvir grupos', path: 'groups', ok: false, error: err.message });
      onError?.(err);
    }
  );
}

export function listenEmailInvites(email, onData, onError) {
  const clean = (email || '').trim().toLowerCase();
  if (!clean) {
    onData([]);
    return () => {};
  }
  logOp({ kind: 'listen', label: 'Ouvir convites de grupos', path: 'groupEmailInvites', detail: 'onde email == meu e-mail verificado', ok: true });
  return onSnapshot(
    query(collection(db, 'groupEmailInvites'), where('email', '==', clean), limit(30)),
    (snap) => onData(snapDocs(snap).sort(byNewest)),
    (err) => onError?.(err)
  );
}

export function listGroupEmailInvites(ownerUid, groupId) {
  return traced(
    { kind: 'read', op: OperationType.LIST, label: 'Convites pendentes do grupo', path: 'groupEmailInvites', countDocs: (r) => r.length },
    async () =>
      snapDocs(await getDocs(query(collection(db, 'groupEmailInvites'), where('invitedBy', '==', ownerUid), limit(100)))).filter(
        (inv) => inv.groupId === groupId
      )
  );
}

export function listOpenGroups(n = 30) {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Listar grupos abertos',
      path: 'groups',
      detail: `onde visibility == 'open', mais recentes primeiro, limite ${n}`,
      countDocs: (r) => r.length,
    },
    async () =>
      snapDocs(await getDocs(query(collection(db, 'groups'), where('visibility', '==', 'open'), orderBy('createdAt', 'desc'), limit(n))))
  );
}

export function updateGroup(group, { name, description, color }) {
  return traced(
    {
      kind: 'write',
      op: OperationType.WRITE,
      label: 'Editar grupo',
      path: `groups/${group.id}`,
      detail: 'atualiza o grupo e a prévia do link de convite juntos',
    },
    async () => {
      const batch = writeBatch(db);
      batch.update(doc(db, 'groups', group.id), { name, description, color });
      if (group.inviteCode) {
        batch.update(doc(db, 'groupInvites', group.inviteCode), { groupName: name, groupColor: color });
      }
      await batch.commit();
    }
  );
}

export const emailInviteId = (groupId, email) => `${groupId}_${email.trim().toLowerCase()}`;

export function inviteEmailToGroup(group, ownerUid, email) {
  const clean = email.trim().toLowerCase();
  const id = emailInviteId(group.id, clean);
  return traced(
    { kind: 'write', op: OperationType.CREATE, label: 'Convidar por e-mail', path: `groupEmailInvites/${id}`, detail: clean },
    () =>
      setDoc(doc(db, 'groupEmailInvites', id), {
        groupId: group.id,
        groupName: group.name,
        groupColor: group.color,
        visibility: group.visibility,
        email: clean,
        invitedBy: ownerUid,
        createdAt: serverTimestamp(),
      })
  );
}

export function revokeEmailInvite(groupId, email) {
  const id = emailInviteId(groupId, email);
  return traced(
    { kind: 'write', op: OperationType.DELETE, label: 'Cancelar convite por e-mail', path: `groupEmailInvites/${id}` },
    () => deleteDoc(doc(db, 'groupEmailInvites', id))
  );
}

/** Aceita convite por e-mail em lote atômico: consome o convite e entra no grupo juntos. */
export async function acceptEmailInvite(profile, invite) {
  await traced(
    {
      kind: 'write',
      op: OperationType.WRITE,
      label: `Aceitar convite · ${invite.groupName}`,
      path: `groupEmailInvites/${invite.id} + groups/${invite.groupId}`,
      detail: 'lote atômico: consome o convite privado e entra no grupo',
    },
    async () => {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'groupEmailInvites', invite.id));
      batch.update(doc(db, 'groups', invite.groupId), { memberIds: arrayUnion(profile.uid) });
      await batch.commit();
    }
  );
  if (invite.invitedBy && invite.invitedBy !== profile.uid) {
    notifyOnce(`join_${invite.groupId}_${profile.uid}`, profile, {
      recipientId: invite.invitedBy,
      type: 'join',
      groupId: invite.groupId,
      groupName: invite.groupName,
    });
  }
}

export function rotateGroupInvite(group, ownerUid) {
  const newCode = generateInviteCode(16);
  return traced(
    {
      kind: 'write',
      op: OperationType.WRITE,
      label: 'Gerar novo link de convite',
      path: `groups/${group.id} + groupInvites/${newCode}`,
      detail: 'revoga o link anterior e cria um novo código aleatório',
    },
    async () => {
      const batch = writeBatch(db);
      if (group.inviteCode) batch.delete(doc(db, 'groupInvites', group.inviteCode));
      batch.set(doc(db, 'groupInvites', newCode), {
        code: newCode,
        groupId: group.id,
        groupName: group.name,
        groupColor: group.color,
        visibility: group.visibility,
        createdBy: ownerUid,
        active: true,
        createdAt: serverTimestamp(),
      });
      batch.update(doc(db, 'groups', group.id), { inviteCode: newCode });
      await batch.commit();
      return newCode;
    }
  );
}

export function getGroupInvite(code) {
  const clean = (code || '').trim().toLowerCase();
  return traced(
    { kind: 'read', op: OperationType.GET, label: 'Validar link de convite', path: `groupInvites/${clean}`, countDocs: (r) => (r ? 1 : 0) },
    async () => one(await getDoc(doc(db, 'groupInvites', clean)))
  );
}

/** Entrar em grupo aberto ou por convite de e-mail direto. */
export async function joinGroupDirect(profile, group) {
  await traced(
    {
      kind: 'write',
      op: OperationType.UPDATE,
      label: `Entrar no grupo ${group.name}`,
      path: `groups/${group.id}`,
      detail: 'adiciona meu uid à lista memberIds (conjunto único)',
    },
    () => updateDoc(doc(db, 'groups', group.id), { memberIds: arrayUnion(profile.uid) })
  );
  if (group.ownerId !== profile.uid) {
    notifyOnce(`join_${group.id}_${profile.uid}`, profile, {
      recipientId: group.ownerId,
      type: 'join',
      groupId: group.id,
      groupName: group.name,
    });
  }
}

/** Entrar em grupo (aberto ou privado) usando o link de convite com prova atômica. */
export async function joinGroupWithInvite(profile, invite) {
  const joinId = `${invite.groupId}_${profile.uid}`;
  await traced(
    {
      kind: 'write',
      op: OperationType.WRITE,
      label: `Aceitar convite · ${invite.groupName}`,
      path: `groupJoins/${joinId} + groups/${invite.groupId}`,
      detail: 'lote atômico: prova o código de convite e adiciona você ao grupo',
    },
    async () => {
      const batch = writeBatch(db);
      batch.set(doc(db, 'groupJoins', joinId), {
        groupId: invite.groupId,
        uid: profile.uid,
        inviteCode: invite.code,
        createdAt: serverTimestamp(),
      });
      batch.update(doc(db, 'groups', invite.groupId), {
        memberIds: arrayUnion(profile.uid),
      });
      await batch.commit();
    }
  );
  if (invite.createdBy && invite.createdBy !== profile.uid) {
    notifyOnce(`join_${invite.groupId}_${profile.uid}`, profile, {
      recipientId: invite.createdBy,
      type: 'join',
      groupId: invite.groupId,
      groupName: invite.groupName,
    });
  }
}

export function leaveGroup(uid, groupId) {
  return traced(
    { kind: 'write', op: OperationType.UPDATE, label: 'Sair do grupo', path: `groups/${groupId}` },
    () => updateDoc(doc(db, 'groups', groupId), { memberIds: arrayRemove(uid) })
  );
}

export function removeMember(groupId, targetUid) {
  return traced(
    { kind: 'write', op: OperationType.UPDATE, label: 'Remover membro', path: `groups/${groupId}` },
    () => updateDoc(doc(db, 'groups', groupId), { memberIds: arrayRemove(targetUid) })
  );
}

export function deleteGroup(group) {
  return traced(
    { kind: 'write', op: OperationType.DELETE, label: 'Apagar grupo', path: `groups/${group.id}` },
    async () => {
      const batch = writeBatch(db);
      if (group.inviteCode) batch.delete(doc(db, 'groupInvites', group.inviteCode));
      batch.delete(doc(db, 'groups', group.id));
      await batch.commit();
    }
  );
}

// ---------- Momentos (posts dentro de grupos) ----------

function authorFields(profile) {
  return {
    authorId: profile.uid,
    authorHandle: profile.handle,
    authorName: profile.displayName,
    authorPhoto: profile.photoURL || '',
  };
}

function groupFields(group) {
  return {
    groupId: group.id,
    groupName: group.name,
    groupColor: group.color,
    groupVisibility: group.visibility,
  };
}

function mediaFields({
  mediaType = 'image',
  mediaProvider = 'inline',
  mediaRef = '',
  mediaMime = '',
  mediaSize = 0,
  mediaDuration = 0,
} = {}) {
  return {
    mediaType,
    mediaProvider,
    mediaRef,
    mediaMime: String(mediaMime || '').slice(0, 100),
    mediaSize: Math.max(0, Math.round(Number(mediaSize) || 0)),
    mediaDuration: Math.max(0, Math.round(Number(mediaDuration) || 0)),
  };
}

export function createPost(
  profile,
  group,
  { image, caption, aura, filter, mediaType = 'image', mediaProvider = 'inline', mediaRef = '', mediaMime = '', mediaSize = 0, mediaDuration = 0 }
) {
  const ref = doc(collection(db, 'posts'));
  const media = mediaFields({ mediaType, mediaProvider, mediaRef, mediaMime, mediaSize, mediaDuration });
  return traced(
    {
      kind: 'write',
      op: OperationType.CREATE,
      label: `Publicar em ${group.name}`,
      path: `posts/${ref.id}`,
      detail:
        media.mediaProvider === 'gdrive'
          ? `grupo ${group.visibility} · capa ${(image.length / 1024).toFixed(0)} KB + Drive (${media.mediaRef.slice(0, 10)}…)`
          : `grupo ${group.visibility} · imagem ${(image.length / 1024).toFixed(0)} KB`,
    },
    async () => {
      await setDoc(ref, {
        ...groupFields(group),
        ...authorFields(profile),
        ...media,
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

export function deletePost(post) {
  const postId = typeof post === 'string' ? post : post.id;
  const groupId = typeof post === 'string' ? '' : post.groupId;
  return traced(
    { kind: 'write', op: OperationType.DELETE, label: 'Apagar momento', path: `posts/${postId}` },
    async () => {
      if (groupId) {
        try {
          const snap = await getDocs(
            query(collection(db, 'comments'), where('groupId', '==', groupId), where('postId', '==', postId), limit(400))
          );
          if (!snap.empty) {
            const batch = writeBatch(db);
            snap.docs.forEach((d) => batch.delete(d.ref));
            await batch.commit();
          }
        } catch {}
      }
      await deleteDoc(doc(db, 'posts', postId));
    }
  );
}

export function getPost(postId) {
  return traced(
    { kind: 'read', op: OperationType.GET, label: 'Abrir momento', path: `posts/${postId}`, countDocs: (r) => (r ? 1 : 0) },
    async () => one(await getDoc(doc(db, 'posts', postId)))
  );
}

export function exploreOpenPosts(n = 60) {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Explorar grupos abertos',
      path: 'posts',
      detail: `onde groupVisibility == 'open', mais recentes primeiro, limite ${n}`,
      countDocs: (r) => r.length,
    },
    async () =>
      snapDocs(await getDocs(query(collection(db, 'posts'), where('groupVisibility', '==', 'open'), orderBy('createdAt', 'desc'), limit(n))))
  );
}

export function groupPosts(groupId, n = 60, groupLabel = '') {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: groupLabel ? `Momentos · ${groupLabel}` : 'Momentos do grupo',
      path: 'posts',
      detail: `onde groupId == ${groupId.slice(0, 6)}…, mais recentes primeiro`,
      countDocs: (r) => r.length,
    },
    async () =>
      snapDocs(await getDocs(query(collection(db, 'posts'), where('groupId', '==', groupId), orderBy('createdAt', 'desc'), limit(n))))
  );
}

/**
 * Feed Unificado "Sua órbita": fan-out por grupo na LEITURA.
 * Consulta cada grupo do qual você participa em paralelo (1 query segura por grupo,
 * validada pelas regras do grupo privado/aberto) e mescla tudo em ordem cronológica.
 */
export async function feedGroupsPosts(groups, n = 50) {
  const unique = [...new Map((groups || []).map((g) => [g.id, g])).values()];
  if (!unique.length) return [];
  const perGroup = Math.max(12, Math.min(30, Math.ceil((n * 1.5) / unique.length)));
  const results = await Promise.all(
    unique.map((g) => groupPosts(g.id, perGroup, g.name).catch(() => []))
  );
  const t0 = performance.now();
  const seen = new Set();
  const merged = results
    .flat()
    .filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)))
    .sort(byNewest)
    .slice(0, n);
  logOp({
    kind: 'compute',
    label: 'Mesclar feed dos seus grupos',
    path: 'no seu aparelho',
    detail: `${unique.length} grupo(s) → ${merged.length} momentos ordenados`,
    ms: Math.round(performance.now() - t0),
    ok: true,
  });
  return merged;
}

/** Momentos visíveis de um usuário: posts dele em grupos abertos + grupos privados que vocês compartilham. */
export async function visibleUserPosts(targetUid, sharedPrivateGroups = []) {
  const queries = [
    traced(
      {
        kind: 'read',
        op: OperationType.LIST,
        label: 'Momentos públicos do perfil',
        path: 'posts',
        detail: `autor == ${targetUid.slice(0, 6)}… e grupo aberto`,
        countDocs: (r) => r.length,
      },
      async () =>
        snapDocs(
          await getDocs(
            query(collection(db, 'posts'), where('authorId', '==', targetUid), where('groupVisibility', '==', 'open'), limit(60))
          )
        )
    ),
    ...sharedPrivateGroups.map((g) =>
      traced(
        {
          kind: 'read',
          op: OperationType.LIST,
          label: `Momentos no grupo ${g.name}`,
          path: 'posts',
          detail: `autor == ${targetUid.slice(0, 6)}… em grupo privado em comum`,
          countDocs: (r) => r.length,
        },
        async () =>
          snapDocs(
            await getDocs(
              query(collection(db, 'posts'), where('authorId', '==', targetUid), where('groupId', '==', g.id), limit(40))
            )
          )
      ).catch(() => [])
    ),
  ];
  const results = await Promise.all(queries);
  const seen = new Set();
  return results
    .flat()
    .filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)))
    .sort(byNewest);
}

// ---------- Faíscas (curtidas) ----------

export const sparkId = (postId, uid) => `${postId}_${uid}`;

export function countSparks(post) {
  return traced(
    {
      kind: 'read',
      op: OperationType.LIST,
      label: 'Contar faíscas',
      path: 'sparks',
      detail: 'agregação count() no servidor',
    },
    async () =>
      (await getCountFromServer(query(collection(db, 'sparks'), where('groupId', '==', post.groupId), where('postId', '==', post.id)))).data().count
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
        groupId: post.groupId,
        groupVisibility: post.groupVisibility,
        userId: profile.uid,
        postAuthorId: post.authorId,
        createdAt: serverTimestamp(),
      })
  );
  if (post.authorId !== profile.uid) {
    notifyOnce(`spark_${id}`, profile, {
      recipientId: post.authorId,
      type: 'spark',
      groupId: post.groupId,
      groupName: post.groupName,
      postId: post.id,
    });
  }
}

// ---------- Comentários ----------

export function countComments(post) {
  return traced(
    { kind: 'read', op: OperationType.LIST, label: 'Contar comentários', path: 'comments', detail: 'agregação count()' },
    async () =>
      (await getCountFromServer(query(collection(db, 'comments'), where('groupId', '==', post.groupId), where('postId', '==', post.id)))).data().count
  );
}

export function listenComments(post, onData, onError) {
  logOp({
    kind: 'listen',
    label: 'Ouvir comentários ao vivo',
    path: 'comments',
    detail: `grupo ${post.groupName} · post ${post.id.slice(0, 6)}…`,
    ok: true,
  });
  let first = true;
  return onSnapshot(
    query(collection(db, 'comments'), where('groupId', '==', post.groupId), where('postId', '==', post.id), orderBy('createdAt', 'asc'), limit(200)),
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
      onData(snapDocs(snap));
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
        groupId: post.groupId,
        groupVisibility: post.groupVisibility,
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
          groupId: post.groupId,
          groupName: post.groupName,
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

// ---------- Ecos (somem em 24h, por grupo) ----------

export function createEco(
  profile,
  group,
  { image, text, aura, filter, mediaType = 'image', mediaProvider = 'inline', mediaRef = '', mediaMime = '', mediaSize = 0, mediaDuration = 0 }
) {
  const ref = doc(collection(db, 'ecos'));
  const media = mediaFields({ mediaType, mediaProvider, mediaRef, mediaMime, mediaSize, mediaDuration });
  return traced(
    { kind: 'write', op: OperationType.CREATE, label: `Soltar eco · ${group.name}`, path: `ecos/${ref.id}` },
    () => setDoc(ref, { ...groupFields(group), ...authorFields(profile), ...media, image, text, aura, filter, createdAt: serverTimestamp() })
  );
}

export function deleteEco(ecoId) {
  return traced(
    { kind: 'write', op: OperationType.DELETE, label: 'Apagar eco', path: `ecos/${ecoId}` },
    () => deleteDoc(doc(db, 'ecos', ecoId))
  );
}

export async function recentGroupsEcos(groups) {
  const unique = [...new Map((groups || []).map((g) => [g.id, g])).values()];
  if (!unique.length) return [];
  const cutoff = Timestamp.fromMillis(Date.now() - (23 * 60 + 45) * 60 * 1000);
  const results = await Promise.all(
    unique.map((g) =>
      traced(
        {
          kind: 'read',
          op: OperationType.LIST,
          label: `Ecos 24h · ${g.name}`,
          path: 'ecos',
          detail: 'criado > agora − 24h',
          countDocs: (r) => r.length,
        },
        async () =>
          snapDocs(
            await getDocs(
              query(collection(db, 'ecos'), where('groupId', '==', g.id), where('createdAt', '>', cutoff), orderBy('createdAt', 'desc'), limit(40))
            )
          )
      ).catch(() => [])
    )
  );
  return results.flat();
}

// ---------- Sinais (notificações) ----------

function notificationData(profile, { recipientId, type, groupId = '', groupName = '', postId = '', commentId = '', preview = '' }) {
  return {
    recipientId,
    actorId: profile.uid,
    actorHandle: profile.handle,
    actorName: profile.displayName,
    actorPhoto: profile.photoURL || '',
    type,
    groupId,
    groupName,
    postId,
    commentId,
    preview,
    read: false,
    createdAt: serverTimestamp(),
  };
}

async function notifyOnce(id, profile, data) {
  const t0 = performance.now();
  try {
    await setDoc(doc(db, 'notifications', id), notificationData(profile, data));
    logOp({
      kind: 'write',
      label: 'Enviar sinal',
      path: `notifications/${id}`,
      detail: 'id fixo evita sinais repetidos',
      ms: Math.round(performance.now() - t0),
      ok: true,
    });
  } catch (err) {
    const msg = err?.message || '';
    if (/permission|PERMISSION_DENIED/i.test(msg)) {
      logOp({
        kind: 'compute',
        label: 'Sinal já enviado antes',
        path: `notifications/${id}`,
        detail: 'id determinístico evitou duplicar a notificação',
        ms: Math.round(performance.now() - t0),
        ok: true,
      });
    }
  }
}

export function listenNotifications(uid, onData, onError) {
  logOp({ kind: 'listen', label: 'Ouvir meus sinais ao vivo', path: 'notifications', detail: 'onde destinatário == eu', ok: true });
  return onSnapshot(
    query(collection(db, 'notifications'), where('recipientId', '==', uid), orderBy('createdAt', 'desc'), limit(60)),
    (snap) => {
      logOp({ kind: 'push', label: 'Sinais atualizados', path: 'notifications', detail: `${snap.docChanges().length} mudança(s)`, docs: snap.docChanges().length, ok: true });
      onData(snapDocs(snap));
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
