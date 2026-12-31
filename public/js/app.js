// Órbita — aplicativo (rotas, telas e interações).
import { auth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut } from './firebase.js';
import * as data from './data.js';
import { processImage, LIGHTS, lightCss } from './image.js';
import { esc, $, $$, icons, avatar, timeAgo, fmtCount, toast, openModal, confirmDialog, friendlyError } from './ui.js';
import { onTrace, getEntries, stats } from './trace.js';

// Firebase Auth autoriza "localhost", não "127.0.0.1".
const standaloneUrl = new URL(window.location.href);
const IN_FRAME = window.self !== window.top;
const GUIDE_URL = 'https://github.com/kelvynleandrodev/orbita-social/blob/main/ARQUITETURA.md';

const state = {
  user: null,
  profile: null,
  following: new Set(),
  notifs: [],
  unsubNotifs: null,
  session: Promise.resolve(null),
  sessionUid: undefined,
  authReady: false,
};
const sessionWaiters = [];

class Cancelled extends Error {}

// ============================================================
// Autenticação e sessão
// ============================================================

async function signIn() {
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
    return true;
  } catch (err) {
    const code = err?.code || '';
    const popupIssue = [
      'auth/popup-blocked',
      'auth/popup-closed-by-user',
      'auth/cancelled-popup-request',
      'auth/unauthorized-domain',
    ].includes(code);
    if (IN_FRAME || popupIssue) {
      toast(
        `Não foi possível abrir o login aqui. <a href="${esc(standaloneUrl.toString())}" target="_blank" rel="noopener noreferrer">Abrir no navegador para entrar</a>`,
        { html: true, timeout: 9000 }
      );
    } else {
      toast(friendlyError(err));
    }
    return false;
  }
}

function currentSession() {
  return new Promise((resolve) => {
    const uid = auth.currentUser?.uid;
    if (state.sessionUid === uid && state.sessionUid !== undefined) resolve(state.session);
    else sessionWaiters.push(resolve);
  });
}

async function requireProfile() {
  if (state.profile && auth.currentUser) return state.profile;
  if (!auth.currentUser) {
    const ok = await signIn();
    if (!ok) throw new Cancelled();
  }
  const profile = await currentSession();
  if (profile) return profile;
  const created = await runOnboarding(auth.currentUser);
  if (!created) throw new Cancelled();
  return created;
}

async function withProfile(fn) {
  try {
    const me = await requireProfile();
    return await fn(me);
  } catch (err) {
    if (!(err instanceof Cancelled)) toast(friendlyError(err));
  }
}

function runOnboarding(user) {
  return new Promise((resolve) => {
    const suggested =
      (user.email || '')
        .split('@')[0]
        .toLowerCase()
        .replace(/[^a-z0-9_.]/g, '')
        .slice(0, 20) || 'orbitante';
    const { el, close } = openModal(
      `<form class="onboard" id="onboard-form" novalidate>
        <div class="onboard__mark">${avatar({ photo: user.photoURL, name: user.displayName || '', seed: user.uid, size: 72 })}</div>
        <h2 class="onboard__title">Entre em órbita</h2>
        <p class="onboard__lead">Escolha como as pessoas vão te encontrar. O apelido é único e não muda depois.</p>
        <label class="field">
          <span class="field__label">Seu nome</span>
          <input class="input" id="onboard-name" maxlength="${data.LIMITS.name}" required value="${esc((user.displayName || '').slice(0, 40))}">
        </label>
        <label class="field">
          <span class="field__label">Apelido</span>
          <span class="input input--prefix"><span>@</span><input id="onboard-handle" maxlength="20" required value="${esc(suggested)}" autocomplete="off" autocapitalize="none" spellcheck="false"></span>
          <span class="field__hint" id="onboard-hint">3 a 20 caracteres: letras minúsculas, números, ponto ou _</span>
        </label>
        <label class="field">
          <span class="field__label">Bio <em>(opcional)</em></span>
          <textarea class="input" id="onboard-bio" maxlength="${data.LIMITS.bio}" rows="2" placeholder="Uma linha sobre você"></textarea>
        </label>
        <div class="onboard__actions">
          <button type="button" class="btn btn--ghost" id="onboard-skip">Agora não</button>
          <button type="submit" class="btn btn--primary" id="onboard-submit">Criar meu perfil</button>
        </div>
      </form>`,
      { className: 'modal--small', dismissable: false }
    );
    const form = el.querySelector('#onboard-form');
    const handleInput = el.querySelector('#onboard-handle');
    const hint = el.querySelector('#onboard-hint');
    let checkTimer;
    const check = () => {
      clearTimeout(checkTimer);
      const h = handleInput.value.trim().toLowerCase();
      hint.className = 'field__hint';
      if (!data.HANDLE_RE.test(h)) {
        hint.textContent = '3 a 20 caracteres: letras minúsculas, números, ponto ou _';
        return;
      }
      hint.textContent = 'Verificando…';
      checkTimer = setTimeout(async () => {
        try {
          const taken = await data.isHandleTaken(h);
          if (handleInput.value.trim().toLowerCase() !== h) return;
          hint.textContent = taken ? `@${h} já está em uso` : `@${h} está livre`;
          hint.classList.add(taken ? 'is-bad' : 'is-good');
        } catch {
          hint.textContent = '';
        }
      }, 400);
    };
    handleInput.addEventListener('input', () => {
      handleInput.value = handleInput.value.toLowerCase().replace(/[^a-z0-9_.]/g, '');
      check();
    });
    check();

    el.querySelector('#onboard-skip').addEventListener('click', () => {
      resolve(null);
      close();
      signOut(auth);
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const displayName = el.querySelector('#onboard-name').value.trim();
      const handle = handleInput.value.trim().toLowerCase();
      const bio = el.querySelector('#onboard-bio').value.trim();
      if (!displayName) return toast('Diga seu nome.');
      if (!data.HANDLE_RE.test(handle)) return toast('Esse apelido não é válido.');
      const btn = el.querySelector('#onboard-submit');
      btn.disabled = true;
      btn.textContent = 'Criando…';
      try {
        if (await data.isHandleTaken(handle)) {
          toast(`@${handle} já está em uso. Tente outro.`);
          btn.disabled = false;
          btn.textContent = 'Criar meu perfil';
          return;
        }
        const photoURL = (user.photoURL || '').slice(0, 500);
        await data.createProfile(user.uid, { handle, displayName, photoURL, bio });
        const profile = { uid: user.uid, handle, displayName, photoURL, bio, createdAt: new Date() };
        resolve(profile);
        close();
        toast(`Bem-vindo(a) à Órbita, ${displayName.split(' ')[0]}!`);
      } catch (err) {
        toast(friendlyError(err));
        btn.disabled = false;
        btn.textContent = 'Criar meu perfil';
      }
    });
  });
}

function subscribeNotifications(uid) {
  state.unsubNotifs?.();
  state.unsubNotifs = data.listenNotifications(
    uid,
    (list) => {
      state.notifs = list;
      renderChrome();
      if (currentPath()[0] === 'sinais') renderSignalsList();
    },
    () => {}
  );
}

function initAuth() {
  onAuthStateChanged(auth, async (user) => {
    state.unsubNotifs?.();
    state.unsubNotifs = null;
    state.user = user;
    state.profile = null;
    state.following = new Set();
    state.notifs = [];
    if (user) {
      state.session = (async () => {
        let profile = null;
        try {
          profile = await data.getProfile(user.uid);
        } catch (err) {
          toast(friendlyError(err));
        }
        if (!profile) profile = await runOnboarding(user);
        if (profile && auth.currentUser?.uid === user.uid) {
          state.profile = profile;
          try {
            state.following = new Set(await data.getFollowingIds(user.uid));
          } catch {}
          subscribeNotifications(user.uid);
        }
        return profile;
      })();
    } else {
      state.session = Promise.resolve(null);
    }
    state.sessionUid = user?.uid ?? null;
    sessionWaiters.splice(0).forEach((r) => r(state.session));
    await state.session;
    state.authReady = true;
    renderChrome();
    renderSide();
    router();
  });
}

// ============================================================
// Estrutura (menu lateral, dock, coluna da direita)
// ============================================================

function navItem(id, href, icon, label, extra = '') {
  return `<a class="nav__item" id="${id}" href="${href}" data-nav="${href}">${icon}<span>${label}</span>${extra}</a>`;
}

function renderChrome() {
  const unread = state.notifs.filter((n) => !n.read).length;
  const badge = unread ? `<b class="badge">${unread > 9 ? '9+' : unread}</b>` : '';
  const me = state.profile;
  const profileHref = me ? `#/u/${me.handle}` : '#/entrar';

  $('#rail').innerHTML = `
    <a class="brand" href="#/" aria-label="Órbita — início">
      <span class="brand__mark"><i></i></span><span class="brand__word">órbita</span>
    </a>
    <nav class="nav" aria-label="Principal">
      ${navItem('nav-feed', '#/', icons.orbit, 'Sua órbita')}
      ${navItem('nav-explore', '#/explorar', icons.explore, 'Explorar')}
      ${navItem('nav-signals', '#/sinais', icons.signal, 'Sinais', badge)}
      ${navItem('nav-profile', profileHref, me ? avatar({ photo: me.photoURL, name: me.displayName, seed: me.uid, size: 24 }) : icons.user, 'Perfil')}
      <button class="nav__item" id="nav-backstage" data-backstage>${icons.backstage}<span>Bastidores</span></button>
    </nav>
    <button class="btn btn--primary btn--create" id="rail-create" data-create>${icons.plus}<span>Criar</span></button>
    <div class="rail__foot">
      ${
        me
          ? `<div class="me-chip">${avatar({ photo: me.photoURL, name: me.displayName, seed: me.uid, size: 34 })}
              <span class="me-chip__names"><strong>${esc(me.displayName)}</strong><span>@${esc(me.handle)}</span></span>
              <button class="icon-btn" id="rail-signout" aria-label="Sair" title="Sair">${icons.logout}</button></div>`
          : state.authReady
          ? `<button class="btn btn--google" id="rail-signin">${icons.google}<span>Entrar com Google</span></button>
             ${IN_FRAME ? `<a class="frame-link" href="${esc(standaloneUrl.toString())}" target="_blank" rel="noopener noreferrer">Abrir no navegador para entrar</a>` : ''}`
          : ''
      }
    </div>`;

  $('#dock').innerHTML = `
    ${navItem('dock-feed', '#/', icons.orbit, 'Órbita')}
    ${navItem('dock-explore', '#/explorar', icons.explore, 'Explorar')}
    <button class="dock__create" id="dock-create" data-create aria-label="Criar">${icons.plus}</button>
    ${navItem('dock-signals', '#/sinais', icons.signal, 'Sinais', badge)}
    ${navItem('dock-profile', profileHref, me ? avatar({ photo: me.photoURL, name: me.displayName, seed: me.uid, size: 24 }) : icons.user, 'Perfil')}`;

  $('#rail-signin')?.addEventListener('click', () => signIn());
  $('#rail-signout')?.addEventListener('click', async () => {
    await signOut(auth);
    toast('Você saiu. Até logo!');
    location.hash = '#/';
  });
  markActiveNav();
}

function markActiveNav() {
  const [a] = currentPath();
  const key = a === 'explorar' ? '#/explorar' : a === 'sinais' ? '#/sinais' : a === 'u' && state.profile && currentPath()[1] === state.profile.handle ? `#/u/${state.profile.handle}` : !a ? '#/' : '';
  $$('[data-nav]').forEach((n) => n.classList.toggle('is-active', n.dataset.nav === key));
}

async function renderSide() {
  const side = $('#side');
  side.innerHTML = `
    <section class="side-card" id="side-people">
      <h2 class="side-card__title">Gente nova por aqui</h2>
      <div class="people-list" id="people-list"><div class="shimmer shimmer--line"></div><div class="shimmer shimmer--line"></div></div>
    </section>
    <section class="side-card side-card--backstage">
      <h2 class="side-card__title">Bastidores</h2>
      <p class="side-card__text">Cada toque vira leituras e escritas no banco de dados. Abra o painel e veja a rede funcionando por dentro.</p>
      <div class="mini-stats" id="mini-stats"></div>
      <button class="btn btn--ink btn--block" data-backstage id="side-backstage">Abrir bastidores</button>
    </section>
    <p class="side-foot">Órbita · um projeto de estudo · <a href="${GUIDE_URL}" target="_blank" rel="noopener">guia de arquitetura</a></p>`;
  renderMiniStats();
  const box = $('#people-list');
  if (!state.user) {
    if (box) box.innerHTML = `<p class="side-card__text">Entre com Google para descobrir pessoas e acompanhar a rede.</p>`;
    return;
  }
  try {
    const users = await data.listNewUsers(14);
    const list = users.filter((u) => u.uid !== state.profile?.uid && !state.following.has(u.uid)).slice(0, 5);
    if (!box) return;
    box.innerHTML = list.length
      ? list.map((u) => personRow(u)).join('')
      : `<p class="side-card__text">Você já segue todo mundo que chegou. Convide amigos!</p>`;
    bindFollowButtons(box);
  } catch {
    if (box) box.innerHTML = '';
  }
}

function personRow(u) {
  const following = state.following.has(u.uid);
  return `<div class="person">
    <a class="person__link" href="#/u/${esc(u.handle)}">${avatar({ photo: u.photoURL, name: u.displayName, seed: u.uid, size: 38 })}
      <span class="person__names"><strong>${esc(u.displayName)}</strong><span>@${esc(u.handle)}</span></span></a>
    <button class="btn btn--small ${following ? 'btn--ghost' : 'btn--soft'}" data-follow="${esc(u.uid)}" data-handle="${esc(u.handle)}">${following ? 'Seguindo' : 'Seguir'}</button>
  </div>`;
}

function bindFollowButtons(root) {
  $$('[data-follow]', root).forEach((btn) =>
    btn.addEventListener('click', () =>
      withProfile(async (me) => {
        const uid = btn.dataset.follow;
        if (uid === me.uid) return;
        const on = !state.following.has(uid);
        btn.disabled = true;
        await data.setFollow(me, uid, on);
        on ? state.following.add(uid) : state.following.delete(uid);
        btn.textContent = on ? 'Seguindo' : 'Seguir';
        btn.classList.toggle('btn--ghost', on);
        btn.classList.toggle('btn--soft', !on);
        btn.disabled = false;
        if (on) toast(`Agora @${btn.dataset.handle} está na sua órbita.`);
      })
    )
  );
}

// ============================================================
// Roteador
// ============================================================

let renderToken = 0;
let cleanups = [];

function currentPath() {
  return (location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean).map(decodeURIComponent);
}

async function router() {
  if (!state.authReady) return;
  const token = ++renderToken;
  cleanups.splice(0).forEach((fn) => fn());
  const [a, b] = currentPath();
  markActiveNav();
  window.scrollTo({ top: 0 });
  const view = $('#view');
  view.classList.remove('is-in');
  void view.offsetWidth;
  view.classList.add('is-in');
  const stale = () => token !== renderToken;
  try {
    if (!a) await feedView(stale);
    else if (a === 'explorar') await exploreView(stale);
    else if (a === 'sinais') await signalsView(stale);
    else if (a === 'm' && b) await postView(b, stale);
    else if (a === 'u' && b) await profileView(b, stale);
    else if (a === 'entrar') {
      location.hash = '#/';
      withProfile(async (me) => (location.hash = `#/u/${me.handle}`));
    } else notFound();
  } catch (err) {
    if (!stale()) {
      view.innerHTML = emptyState('Algo saiu de órbita', friendlyError(err), '<a class="btn btn--soft" href="#/">Voltar ao início</a>');
    }
  }
}

function notFound() {
  $('#view').innerHTML = emptyState('Página fora de órbita', 'Esse endereço não existe por aqui.', '<a class="btn btn--soft" href="#/">Voltar ao início</a>');
}

function emptyState(title, text, action = '') {
  return `<div class="empty"><div class="empty__orbit"><i></i><i></i></div><h2>${esc(title)}</h2><p>${esc(text)}</p>${action}</div>`;
}

function skeletonPosts(n = 2) {
  return Array.from({ length: n }, () => `<div class="post post--skeleton"><div class="shimmer shimmer--head"></div><div class="shimmer shimmer--media"></div><div class="shimmer shimmer--line"></div></div>`).join('');
}

// ============================================================
// Tela: Sua órbita (feed)
// ============================================================

async function feedView(stale) {
  const view = $('#view');
  const me = state.profile;
  if (!me) {
    view.innerHTML = `
      <section class="hero">
        <div class="hero__art" aria-hidden="true"><span class="hero__sun"></span><span class="hero__ring hero__ring--a"><i></i></span><span class="hero__ring hero__ring--b"><i></i></span></div>
        <h1 class="hero__title">Fotos que giram em torno de quem importa.</h1>
        <p class="hero__lead">Siga pessoas, solte faíscas nos momentos delas e deixe ecos que desaparecem em 24 horas — enquanto enxerga nos Bastidores como a rede funciona por dentro.</p>
        <div class="hero__actions">
          <button class="btn btn--google btn--lg" id="hero-signin">${icons.google}<span>Entrar com Google</span></button>
          <button class="btn btn--ghost btn--lg" data-backstage>Ver os bastidores</button>
        </div>
        ${IN_FRAME ? `<p style="margin:12px 0 0"><a class="frame-link" href="${esc(standaloneUrl.toString())}" target="_blank" rel="noopener noreferrer">Abrir no navegador para entrar</a></p>` : ''}
      </section>
      <section class="tour" aria-label="Como a Órbita funciona">
        <article class="tour-card">
          <span class="tour-card__tag">01 · Feed</span>
          <h2>Fan-out na leitura</h2>
          <p>Sua órbita consulta primeiro quem você segue e monta a linha do tempo na hora, mesclando os momentos mais recentes no seu aparelho.</p>
        </article>
        <article class="tour-card">
          <span class="tour-card__tag">02 · Aura & Luzes</span>
          <h2>Processamento no aparelho</h2>
          <p>Antes de subir, cada foto é redimensionada, recebe uma das 6 luzes e tem sua cor predominante extraída para tingir o cartão e o seu perfil.</p>
        </article>
        <article class="tour-card">
          <span class="tour-card__tag">03 · Tempo real</span>
          <h2>Conversas e sinais ao vivo</h2>
          <p>Comentários e notificações usam conexões vivas: quando alguém interage com você, o servidor empurra a novidade sem recarregar a tela.</p>
        </article>
      </section>`;
    $('#hero-signin').addEventListener('click', () => withProfile(() => {}));
    return;
  }

  const first = me.displayName.split(' ')[0];
  view.innerHTML = `
    <header class="page-head">
      <h1 class="page-head__title">Sua órbita</h1>
      <p class="page-head__sub">Oi, ${esc(first)}. Aqui giram os momentos de quem você segue.</p>
    </header>
    <div id="ecos"></div>
    <div class="feed" id="feed-list">${skeletonPosts(2)}</div>`;
  renderEcos($('#ecos'), stale);
  const ids = [me.uid, ...state.following];
  const posts = await data.feedPosts(ids);
  if (stale()) return;
  if (!posts.length) {
    $('#feed-list').innerHTML = emptyState(
      'Sua órbita está vazia',
      'Siga algumas pessoas no Explorar ou publique seu primeiro momento.',
      '<div class="empty__actions"><a class="btn btn--soft" href="#/explorar">Explorar a rede</a><button class="btn btn--primary" data-create>Publicar</button></div>'
    );
    return;
  }
  renderPostList($('#feed-list'), posts);
}

function renderPostList(container, posts, emptyText = 'Nada por aqui ainda.') {
  if (!posts.length) {
    container.innerHTML = emptyState('Silêncio no espaço', emptyText);
    return;
  }
  container.innerHTML = posts.map((p) => postCard(p)).join('');
  posts.forEach((p) => {
    const el = container.querySelector(`[data-post="${CSS.escape(p.id)}"]`);
    if (el) hydratePost(el, p);
  });
}

// ============================================================
// Cartão de momento
// ============================================================

function richText(t = '') {
  return esc(t)
    .replace(/(^|\s)@([a-z0-9_.]{3,20})/g, '$1<a class="mention" href="#/u/$2">@$2</a>')
    .replace(/(^|\s)#([\p{L}0-9_]{2,30})/gu, '$1<span class="tag">#$2</span>');
}

function postCard(p, { big = false } = {}) {
  const own = state.profile?.uid === p.authorId;
  const aura = esc(p.aura || '#c9b8a6');
  return `<article class="post ${big ? 'post--big' : ''}" data-post="${esc(p.id)}" style="--aura:${aura}">
    <header class="post__head">
      <a class="post__author" href="#/u/${esc(p.authorHandle)}">
        ${avatar({ photo: p.authorPhoto, name: p.authorName, seed: p.authorId, size: 40 })}
        <span class="post__names"><strong>${esc(p.authorName)}</strong><span>@${esc(p.authorHandle)} · ${timeAgo(p.createdAt)}</span></span>
      </a>
      ${own ? `<button class="icon-btn" data-act="menu" aria-label="Opções do momento">${icons.more}</button>` : ''}
    </header>
    <div class="post__media" data-act="media">
      <img src="${esc(p.image)}" alt="Momento de ${esc(p.authorName)}" loading="lazy" decoding="async">
      <span class="burst" aria-hidden="true">${icons.spark}<i></i><i></i><i></i><i></i><i></i><i></i></span>
    </div>
    <div class="post__body">
      <div class="post__actions">
        <button class="act act--spark" data-act="spark" aria-pressed="false" aria-label="Soltar faísca">${icons.spark}<span class="act__n" data-n="spark"></span></button>
        <a class="act" href="#/m/${esc(p.id)}" aria-label="Comentários">${icons.comment}<span class="act__n" data-n="comments"></span></a>
        <button class="act" data-act="share" aria-label="Copiar link">${icons.share}</button>
        <span class="post__aura" title="A aura é a cor extraída da foto"><i></i>aura</span>
      </div>
      ${p.caption ? `<p class="post__caption"><a class="post__caption-author" href="#/u/${esc(p.authorHandle)}">${esc(p.authorHandle)}</a> <span data-caption>${richText(p.caption)}</span></p>` : '<p class="post__caption" hidden><span data-caption></span></p>'}
    </div>
  </article>`;
}

async function hydratePost(el, p) {
  const sparkBtn = el.querySelector('[data-act="spark"]');
  const sparkN = el.querySelector('[data-n="spark"]');
  const commN = el.querySelector('[data-n="comments"]');
  const local = { sparked: false, count: 0, busy: false };

  const paint = () => {
    sparkBtn.classList.toggle('is-on', local.sparked);
    sparkBtn.setAttribute('aria-pressed', String(local.sparked));
    sparkN.textContent = local.count ? fmtCount(local.count) : '';
  };

  Promise.all([
    data.countSparks(p.id).catch(() => 0),
    data.countComments(p.id).catch(() => 0),
    state.profile ? data.hasSparked(p.id, state.profile.uid).catch(() => false) : false,
  ]).then(([s, c, mine]) => {
    local.count = s;
    local.sparked = mine;
    commN.textContent = c ? fmtCount(c) : '';
    paint();
  });

  const burst = () => {
    const b = el.querySelector('.burst');
    b.classList.remove('is-on');
    void b.offsetWidth;
    b.classList.add('is-on');
  };

  const toggle = (forceOn = false) =>
    withProfile(async (me) => {
      if (local.busy) return;
      const on = forceOn ? true : !local.sparked;
      if (on === local.sparked) return burst();
      local.busy = true;
      local.sparked = on;
      local.count += on ? 1 : -1;
      paint();
      if (on) {
        burst();
        sparkBtn.classList.add('pop');
        setTimeout(() => sparkBtn.classList.remove('pop'), 400);
      }
      try {
        await data.setSpark(p, me, on);
      } catch (err) {
        local.sparked = !on;
        local.count += on ? -1 : 1;
        paint();
        throw err;
      } finally {
        local.busy = false;
      }
    });

  sparkBtn.addEventListener('click', () => toggle());

  // Toque duplo na foto = faísca
  let lastTap = 0;
  el.querySelector('[data-act="media"]').addEventListener('click', () => {
    const now = Date.now();
    if (now - lastTap < 320) {
      lastTap = 0;
      toggle(true);
    } else lastTap = now;
  });

  el.querySelector('[data-act="share"]').addEventListener('click', async () => {
    const url = `${location.origin}/#/m/${p.id}`;
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Órbita', url });
      else {
        await navigator.clipboard.writeText(url);
        toast('Link do momento copiado.');
      }
    } catch {}
  });

  el.querySelector('[data-act="menu"]')?.addEventListener('click', () => openPostMenu(el, p));
}

function openPostMenu(el, p) {
  const { el: panel, close } = openModal(
    `<div class="sheet">
      <button class="sheet__item" id="menu-edit">${icons.edit}<span>Editar legenda</span></button>
      <button class="sheet__item sheet__item--danger" id="menu-delete">${icons.trash}<span>Apagar momento</span></button>
      <button class="sheet__item sheet__item--muted" data-close>Cancelar</button>
    </div>`,
    { className: 'modal--sheet' }
  );
  panel.querySelector('#menu-edit').addEventListener('click', () => {
    close();
    const { el: ed, close: closeEd } = openModal(
      `<form class="dialog" id="caption-form">
        <h2 class="dialog__title">Editar legenda</h2>
        <textarea class="input" id="caption-input" rows="5" maxlength="${data.LIMITS.caption}">${esc(p.caption || '')}</textarea>
        <div class="dialog__actions"><button type="button" class="btn btn--ghost" data-close>Cancelar</button><button class="btn btn--primary" id="caption-save">Salvar</button></div>
      </form>`,
      { className: 'modal--small' }
    );
    ed.querySelector('#caption-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const caption = ed.querySelector('#caption-input').value.trim();
      try {
        await data.updateCaption(p.id, caption);
        p.caption = caption;
        const c = el.querySelector('[data-caption]');
        c.innerHTML = richText(caption);
        c.parentElement.hidden = !caption;
        closeEd();
        toast('Legenda atualizada.');
      } catch (err) {
        toast(friendlyError(err));
      }
    });
  });
  panel.querySelector('#menu-delete').addEventListener('click', async () => {
    close();
    const ok = await confirmDialog('Apagar este momento?', 'Ele some do seu perfil e do feed de quem te segue. Não dá para desfazer.', 'Apagar');
    if (!ok) return;
    try {
      await data.deletePost(p.id);
      toast('Momento apagado.');
      if (currentPath()[0] === 'm') location.hash = `#/u/${p.authorHandle}`;
      else {
        el.classList.add('is-leaving');
        setTimeout(() => el.remove(), 300);
      }
    } catch (err) {
      toast(friendlyError(err));
    }
  });
}

// ============================================================
// Ecos (somem em 24h)
// ============================================================

async function renderEcos(container, stale) {
  const me = state.profile;
  container.innerHTML = `<div class="ecos" aria-label="Ecos das últimas 24 horas"><div class="ecos__track">${Array.from({ length: 5 }, () => '<span class="eco eco--ghost"><span class="eco__ring"></span><span class="shimmer shimmer--tiny"></span></span>').join('')}</div></div>`;
  let ecos = [];
  try {
    const ids = me && state.following.size ? [me.uid, ...state.following] : null;
    ecos = await data.recentEcos(ids);
  } catch {}
  if (stale()) return;
  const groupsMap = new Map();
  ecos
    .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0))
    .forEach((e) => {
      if (!groupsMap.has(e.authorId)) groupsMap.set(e.authorId, []);
      groupsMap.get(e.authorId).push(e);
    });
  let groups = [...groupsMap.values()].sort(
    (a, b) => (b.at(-1).createdAt?.toMillis?.() || 0) - (a.at(-1).createdAt?.toMillis?.() || 0)
  );
  const mineIdx = me ? groups.findIndex((g) => g[0].authorId === me.uid) : -1;
  let mine = null;
  if (mineIdx >= 0) mine = groups.splice(mineIdx, 1)[0];
  if (mine) groups.unshift(mine);

  if (!me && !groups.length) {
    container.innerHTML = '';
    return;
  }

  const bubbles = groups
    .map((g, i) => {
      const e = g.at(-1);
      const own = me && e.authorId === me.uid;
      return `<button class="eco" data-group="${i}" style="--aura:${esc(e.aura)}" aria-label="Ver ecos de ${esc(e.authorName)}">
        <span class="eco__ring">${avatar({ photo: e.authorPhoto, name: e.authorName, seed: e.authorId, size: 58 })}</span>
        <span class="eco__name">${own ? 'Seu eco' : esc(e.authorHandle)}</span>
      </button>`;
    })
    .join('');
  const add = me
    ? `<button class="eco eco--add" id="eco-add" aria-label="Soltar um eco">
        <span class="eco__ring">${avatar({ photo: me.photoURL, name: me.displayName, seed: me.uid, size: 58 })}<b>${icons.plus}</b></span>
        <span class="eco__name">Novo eco</span></button>`
    : '';
  container.innerHTML = `<div class="ecos" aria-label="Ecos das últimas 24 horas"><div class="ecos__track">${add}${bubbles}${
    !groups.length ? '<p class="ecos__hint">Ecos são fotos que somem em 24h. Solte o primeiro!</p>' : ''
  }</div></div>`;
  $('#eco-add', container)?.addEventListener('click', () => openComposer('eco'));
  $$('[data-group]', container).forEach((b) => b.addEventListener('click', () => openEcoViewer(groups, Number(b.dataset.group))));
}

function openEcoViewer(groups, startGroup) {
  let g = startGroup;
  let i = 0;
  let timer;
  const DURATION = 5200;
  const { el, close } = openModal('<div class="eco-viewer" id="eco-viewer"></div>', {
    className: 'modal--eco',
    onClose: () => clearTimeout(timer),
  });
  const stage = el.querySelector('#eco-viewer');

  const next = () => {
    if (i < groups[g].length - 1) i++;
    else if (g < groups.length - 1) {
      g++;
      i = 0;
    } else return close();
    show();
  };
  const prev = () => {
    if (i > 0) i--;
    else if (g > 0) {
      g--;
      i = groups[g].length - 1;
    }
    show();
  };

  function show() {
    clearTimeout(timer);
    const group = groups[g];
    const e = group[i];
    const own = state.profile?.uid === e.authorId;
    stage.style.setProperty('--aura', e.aura);
    stage.style.setProperty('--dur', `${DURATION}ms`);
    stage.innerHTML = `
      <div class="eco-viewer__bars">${group.map((_, k) => `<span class="${k < i ? 'is-done' : k === i ? 'is-active' : ''}"><i></i></span>`).join('')}</div>
      <header class="eco-viewer__head">
        <a href="#/u/${esc(e.authorHandle)}" class="eco-viewer__who" data-leave>${avatar({ photo: e.authorPhoto, name: e.authorName, seed: e.authorId, size: 34 })}
          <strong>${esc(e.authorName)}</strong><span>${timeAgo(e.createdAt)}</span></a>
        ${own ? `<button class="icon-btn icon-btn--light" id="eco-delete" aria-label="Apagar eco">${icons.trash}</button>` : ''}
        <button class="icon-btn icon-btn--light" data-close-eco aria-label="Fechar">${icons.close}</button>
      </header>
      <img class="eco-viewer__img" src="${esc(e.image)}" alt="Eco de ${esc(e.authorName)}">
      ${e.text ? `<p class="eco-viewer__text">${esc(e.text)}</p>` : ''}
      <button class="eco-viewer__nav eco-viewer__nav--prev" aria-label="Anterior"></button>
      <button class="eco-viewer__nav eco-viewer__nav--next" aria-label="Próximo"></button>`;
    stage.querySelector('[data-close-eco]').addEventListener('click', close);
    stage.querySelector('[data-leave]').addEventListener('click', close);
    stage.querySelector('.eco-viewer__nav--prev').addEventListener('click', prev);
    stage.querySelector('.eco-viewer__nav--next').addEventListener('click', next);
    stage.querySelector('#eco-delete')?.addEventListener('click', async () => {
      clearTimeout(timer);
      try {
        await data.deleteEco(e.id);
        toast('Eco apagado.');
        close();
        router();
      } catch (err) {
        toast(friendlyError(err));
      }
    });
    timer = setTimeout(next, DURATION);
  }
  show();
}

// ============================================================
// Criar: momento ou eco
// ============================================================

function openComposer(initialMode = 'moment') {
  withProfile(async (me) => {
    let mode = initialMode;
    let file = null;
    let light = 'original';
    let previewUrl = '';
    const { el, close } = openModal(
      `<form class="composer" id="composer" novalidate>
        <header class="composer__head">
          <div class="seg" role="tablist" aria-label="Tipo de publicação">
            <button type="button" role="tab" class="seg__btn" data-mode="moment" id="mode-moment">Momento</button>
            <button type="button" role="tab" class="seg__btn" data-mode="eco" id="mode-eco">Eco · 24h</button>
          </div>
          <button type="button" class="icon-btn" data-close aria-label="Fechar">${icons.close}</button>
        </header>
        <label class="drop" id="drop">
          <input type="file" accept="image/*" id="file-input" hidden>
          <span class="drop__icon">${icons.image}</span>
          <strong>Escolha uma foto</strong>
          <span>ou arraste para cá</span>
        </label>
        <div class="composer__stage" id="stage" hidden>
          <div class="composer__frame" id="frame"><img id="preview-img" alt="Pré-visualização"></div>
          <button type="button" class="link-btn" id="swap-photo">Trocar foto</button>
        </div>
        <div class="lights" id="lights" hidden role="radiogroup" aria-label="Luz">
          ${LIGHTS.map((l) => `<button type="button" class="light" role="radio" data-light="${l.id}" id="light-${l.id}"><span class="light__thumb"><img alt=""></span><span>${l.name}</span></button>`).join('')}
        </div>
        <label class="field">
          <span class="field__label" id="text-label">Legenda</span>
          <textarea class="input" id="composer-text" rows="3"></textarea>
          <span class="field__count" id="text-count"></span>
        </label>
        <footer class="composer__foot">
          <p class="composer__note" id="composer-note">Momentos ficam no seu perfil.</p>
          <button type="submit" class="btn btn--primary" id="publish" disabled>Publicar</button>
        </footer>
      </form>`,
      { className: 'modal--composer', onClose: () => previewUrl && URL.revokeObjectURL(previewUrl) }
    );

    const text = el.querySelector('#composer-text');
    const count = el.querySelector('#text-count');
    const fileInput = el.querySelector('#file-input');
    const publish = el.querySelector('#publish');

    const applyMode = () => {
      $$('[data-mode]', el).forEach((b) => {
        const on = b.dataset.mode === mode;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-selected', String(on));
      });
      const max = mode === 'eco' ? data.LIMITS.ecoText : data.LIMITS.caption;
      text.maxLength = max;
      if (text.value.length > max) text.value = text.value.slice(0, max);
      text.placeholder = mode === 'eco' ? 'Uma frase curta sobre a foto (opcional)' : 'Conte o que está acontecendo… use @ para marcar alguém';
      el.querySelector('#text-label').textContent = mode === 'eco' ? 'Texto do eco' : 'Legenda';
      el.querySelector('#composer-note').textContent = mode === 'eco' ? 'Ecos desaparecem 24 horas depois.' : 'Momentos ficam no seu perfil.';
      el.querySelector('#frame').classList.toggle('is-eco', mode === 'eco');
      publish.textContent = mode === 'eco' ? 'Soltar eco' : 'Publicar';
      updateCount();
    };
    const updateCount = () => (count.textContent = `${text.value.length}/${text.maxLength}`);
    const applyLight = () => {
      el.querySelector('#preview-img').style.filter = lightCss(light);
      $$('[data-light]', el).forEach((b) => {
        const on = b.dataset.light === light;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-checked', String(on));
      });
    };
    const setFile = (f) => {
      if (!f || !f.type.startsWith('image/')) return toast('Escolha um arquivo de imagem.');
      file = f;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(f);
      el.querySelector('#preview-img').src = previewUrl;
      $$('.light__thumb img', el).forEach((img, k) => {
        img.src = previewUrl;
        img.style.filter = LIGHTS[k].css;
      });
      el.querySelector('#drop').hidden = true;
      el.querySelector('#stage').hidden = false;
      el.querySelector('#lights').hidden = false;
      publish.disabled = false;
      applyLight();
    };

    $$('[data-mode]', el).forEach((b) => b.addEventListener('click', () => ((mode = b.dataset.mode), applyMode())));
    $$('[data-light]', el).forEach((b) => b.addEventListener('click', () => ((light = b.dataset.light), applyLight())));
    text.addEventListener('input', updateCount);
    fileInput.addEventListener('change', () => setFile(fileInput.files[0]));
    el.querySelector('#swap-photo').addEventListener('click', () => fileInput.click());
    const drop = el.querySelector('#drop');
    ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => (e.preventDefault(), drop.classList.add('is-over'))));
    ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('is-over')));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      setFile(e.dataTransfer.files[0]);
    });

    el.querySelector('#composer').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!file) return;
      publish.disabled = true;
      publish.classList.add('is-loading');
      publish.textContent = 'Preparando a foto…';
      try {
        const { image, aura } = await processImage(file, light, mode === 'eco' ? { ratio: 9 / 16 } : { clamp: [0.8, 1.91] });
        publish.textContent = 'Enviando…';
        const value = text.value.trim();
        if (mode === 'eco') await data.createEco(me, { image, text: value, aura, filter: light });
        else await data.createPost(me, { image, caption: value, aura, filter: light });
        close();
        toast(mode === 'eco' ? 'Eco solto! Ele some em 24h.' : 'Momento publicado.');
        if (location.hash === '#/' || location.hash === '') router();
        else location.hash = '#/';
      } catch (err) {
        toast(friendlyError(err));
        publish.disabled = false;
        publish.classList.remove('is-loading');
        applyMode();
      }
    });

    applyMode();
  });
}

// ============================================================
// Tela: Explorar
// ============================================================

function mosaic(posts) {
  return posts
    .map(
      (p) => `<a class="tile" href="#/m/${esc(p.id)}" style="--aura:${esc(p.aura || '#c9b8a6')}">
        <img src="${esc(p.image)}" alt="Momento de ${esc(p.authorName)}" loading="lazy" decoding="async">
        <span class="tile__veil"><span class="tile__who">@${esc(p.authorHandle)}</span>${p.caption ? `<span class="tile__cap">${esc(p.caption.slice(0, 90))}</span>` : ''}</span>
      </a>`
    )
    .join('');
}

async function exploreView(stale) {
  const view = $('#view');
  if (!state.user) {
    view.innerHTML = `
      <header class="page-head">
        <h1 class="page-head__title">Explorar</h1>
        <p class="page-head__sub">Tudo o que está orbitando a rede agora.</p>
      </header>
      ${emptyState('Entre para explorar a comunidade', 'Faça login com Google para ver momentos recentes e encontrar pessoas pelo @apelido.', `<button class="btn btn--google" id="explore-signin">${icons.google}<span>Entrar com Google</span></button>`)}`;
    $('#explore-signin').addEventListener('click', () => withProfile(() => {}));
    return;
  }
  view.innerHTML = `
    <header class="page-head">
      <h1 class="page-head__title">Explorar</h1>
      <p class="page-head__sub">Tudo o que está orbitando a rede agora.</p>
    </header>
    <form class="search" id="search-form" role="search">
      ${icons.search}<span class="search__at">@</span>
      <input id="search-input" placeholder="encontre alguém pelo apelido" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Apelido">
      <button class="btn btn--ink btn--small" id="search-go">Buscar</button>
    </form>
    <div class="people-strip" id="people-strip"></div>
    <div class="mosaic" id="mosaic">${Array.from({ length: 6 }, (_, k) => `<div class="tile tile--ghost" style="height:${[220, 300, 260, 340, 200, 280][k]}px"></div>`).join('')}</div>`;

  $('#search-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const h = $('#search-input').value.trim().replace(/^@/, '').toLowerCase();
    if (!data.HANDLE_RE.test(h)) return toast('Digite um apelido válido.');
    try {
      const u = await data.getProfileByHandle(h);
      if (u) location.hash = `#/u/${u.handle}`;
      else toast(`Ninguém com o apelido @${h} por aqui.`);
    } catch (err) {
      toast(friendlyError(err));
    }
  });

  data
    .listNewUsers(16)
    .then((users) => {
      if (stale()) return;
      const list = users.filter((u) => u.uid !== state.profile?.uid);
      $('#people-strip').innerHTML = list.length
        ? `<h2 class="section-title">Pessoas na rede</h2><div class="people-strip__track">${list
            .map(
              (u) => `<a class="person-card" href="#/u/${esc(u.handle)}">${avatar({ photo: u.photoURL, name: u.displayName, seed: u.uid, size: 52 })}
                <strong>${esc(u.displayName)}</strong><span>@${esc(u.handle)}</span></a>`
            )
            .join('')}</div>`
        : '';
    })
    .catch(() => {});

  const posts = await data.explorePosts(60);
  if (stale()) return;
  $('#mosaic').innerHTML = posts.length
    ? mosaic(posts)
    : emptyState('Nada orbitando ainda', 'Seja a primeira pessoa a publicar um momento.', '<button class="btn btn--primary" data-create>Publicar</button>');
}

// ============================================================
// Tela: Momento + comentários ao vivo
// ============================================================

async function postView(id, stale) {
  const view = $('#view');
  if (!state.user) {
    view.innerHTML = emptyState('Entre para ver este momento', 'Faça login com Google para ver a foto e participar da conversa ao vivo.', `<button class="btn btn--google" id="post-signin">${icons.google}<span>Entrar com Google</span></button>`);
    $('#post-signin').addEventListener('click', () => withProfile(() => {}));
    return;
  }
  view.innerHTML = `<button class="back" id="back-btn">${icons.back}<span>Voltar</span></button><div class="feed">${skeletonPosts(1)}</div>`;
  $('#back-btn').addEventListener('click', () => (history.length > 1 ? history.back() : (location.hash = '#/')));
  const p = await data.getPost(id);
  if (stale()) return;
  if (!p) {
    view.innerHTML = emptyState('Esse momento saiu de órbita', 'Ele pode ter sido apagado pelo autor.', '<a class="btn btn--soft" href="#/explorar">Explorar</a>');
    return;
  }
  view.innerHTML = `
    <button class="back" id="back-btn">${icons.back}<span>Voltar</span></button>
    <div class="post-page">
      ${postCard(p, { big: true })}
      <section class="comments" style="--aura:${esc(p.aura)}" aria-label="Comentários">
        <h2 class="comments__title">Conversa</h2>
        <ol class="comments__list" id="comments-list"><li class="comments__loading">Carregando…</li></ol>
        <form class="comment-form" id="comment-form">
          ${state.profile ? avatar({ photo: state.profile.photoURL, name: state.profile.displayName, seed: state.profile.uid, size: 32 }) : `<span class="comment-form__icon">${icons.comment}</span>`}
          <input class="input" id="comment-input" maxlength="${data.LIMITS.comment}" placeholder="${state.profile ? 'Escreva um comentário…' : 'Entre para comentar…'}" autocomplete="off">
          <button class="btn btn--primary btn--small" id="comment-send">Enviar</button>
        </form>
      </section>
    </div>`;
  $('#back-btn').addEventListener('click', () => (history.length > 1 ? history.back() : (location.hash = '#/')));
  const card = view.querySelector('[data-post]');
  hydratePost(card, p);

  const list = $('#comments-list');
  const unsub = data.listenComments(
    p.id,
    (comments) => {
      if (stale()) return;
      const n = card.querySelector('[data-n="comments"]');
      if (n) n.textContent = comments.length ? fmtCount(comments.length) : '';
      list.innerHTML = comments.length
        ? comments
            .map((c) => {
              const canDelete = state.profile && (state.profile.uid === c.authorId || state.profile.uid === p.authorId);
              return `<li class="comment" data-comment="${esc(c.id)}">
                <a href="#/u/${esc(c.authorHandle)}">${avatar({ photo: c.authorPhoto, name: c.authorName, seed: c.authorId, size: 32 })}</a>
                <div class="comment__body">
                  <p><a class="comment__who" href="#/u/${esc(c.authorHandle)}">${esc(c.authorHandle)}</a> ${richText(c.text)}</p>
                  <span class="comment__meta">${c.createdAt ? timeAgo(c.createdAt) : 'enviando…'}${canDelete ? ` · <button class="link-btn" data-del-comment="${esc(c.id)}">apagar</button>` : ''}</span>
                </div>
              </li>`;
            })
            .join('')
        : '<li class="comments__empty">Ninguém comentou ainda. Comece a conversa.</li>';
      $$('[data-del-comment]', list).forEach((b) =>
        b.addEventListener('click', async () => {
          try {
            await data.deleteComment(b.dataset.delComment);
          } catch (err) {
            toast(friendlyError(err));
          }
        })
      );
    },
    (err) => toast(friendlyError(err))
  );
  cleanups.push(unsub);

  $('#comment-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#comment-input');
    const textValue = input.value.trim();
    if (!textValue) return;
    withProfile(async (me) => {
      const btn = $('#comment-send');
      btn.disabled = true;
      try {
        await data.addComment(p, me, textValue);
        input.value = '';
      } finally {
        btn.disabled = false;
      }
    });
  });
}

// ============================================================
// Tela: Perfil
// ============================================================

async function profileView(handle, stale) {
  const view = $('#view');
  if (!state.user) {
    view.innerHTML = emptyState(`Entre para ver @${handle}`, 'Faça login com Google para ver perfis, seguidores e momentos.', `<button class="btn btn--google" id="profile-signin">${icons.google}<span>Entrar com Google</span></button>`);
    $('#profile-signin').addEventListener('click', () => withProfile(() => {}));
    return;
  }
  view.innerHTML = `<div class="profile profile--loading"><div class="shimmer shimmer--avatar"></div><div class="shimmer shimmer--line"></div></div>`;
  const isMe = state.profile && state.profile.handle === handle.toLowerCase();
  const u = isMe ? state.profile : await data.getProfileByHandle(handle);
  if (stale()) return;
  if (!u) {
    view.innerHTML = emptyState('Perfil não encontrado', `Ninguém usa o apelido @${handle}.`, '<a class="btn btn--soft" href="#/explorar">Explorar</a>');
    return;
  }
  const [posts, followers, following] = await Promise.all([
    data.userPosts(u.uid),
    data.countFollowers(u.uid).catch(() => 0),
    data.countFollowing(u.uid).catch(() => 0),
  ]);
  if (stale()) return;
  const aura = posts[0]?.aura || '#d9774f';
  let followerCount = followers;
  const iFollow = state.following.has(u.uid);

  view.innerHTML = `
    <section class="profile" style="--aura:${esc(aura)}">
      <div class="profile__glow" aria-hidden="true"></div>
      <div class="profile__top">
        <span class="profile__avatar">${avatar({ photo: u.photoURL, name: u.displayName, seed: u.uid, size: 112 })}</span>
        <div class="profile__id">
          <h1 class="profile__name">${esc(u.displayName)}</h1>
          <p class="profile__handle">@${esc(u.handle)}</p>
        </div>
      </div>
      ${u.bio ? `<p class="profile__bio">${richText(u.bio)}</p>` : ''}
      <dl class="profile__stats">
        <div><dt>momentos</dt><dd>${fmtCount(posts.length)}</dd></div>
        <div><dt>seguidores</dt><dd id="followers-n">${fmtCount(followerCount)}</dd></div>
        <div><dt>seguindo</dt><dd>${fmtCount(following)}</dd></div>
      </dl>
      <div class="profile__actions">
        ${
          isMe
            ? `<button class="btn btn--soft" id="edit-profile">${icons.edit}<span>Editar perfil</span></button><button class="btn btn--primary" data-create>${icons.plus}<span>Novo momento</span></button>`
            : `<button class="btn ${iFollow ? 'btn--ghost' : 'btn--primary'}" id="follow-btn">${iFollow ? 'Seguindo' : 'Seguir'}</button>`
        }
      </div>
    </section>
    <div class="mosaic mosaic--profile" id="profile-mosaic">${
      posts.length
        ? mosaic(posts)
        : emptyState(isMe ? 'Seu perfil está esperando' : 'Nenhum momento ainda', isMe ? 'Publique sua primeira foto.' : `@${u.handle} ainda não publicou.`)
    }</div>`;

  $('#follow-btn')?.addEventListener('click', () =>
    withProfile(async (me) => {
      if (me.uid === u.uid) return;
      const btn = $('#follow-btn');
      const on = !state.following.has(u.uid);
      btn.disabled = true;
      try {
        await data.setFollow(me, u.uid, on);
        on ? state.following.add(u.uid) : state.following.delete(u.uid);
        followerCount += on ? 1 : -1;
        $('#followers-n').textContent = fmtCount(followerCount);
        btn.textContent = on ? 'Seguindo' : 'Seguir';
        btn.classList.toggle('btn--ghost', on);
        btn.classList.toggle('btn--primary', !on);
      } finally {
        btn.disabled = false;
      }
    })
  );

  $('#edit-profile')?.addEventListener('click', () => {
    const { el, close } = openModal(
      `<form class="dialog" id="profile-form">
        <h2 class="dialog__title">Editar perfil</h2>
        <label class="field"><span class="field__label">Nome</span><input class="input" id="pf-name" maxlength="${data.LIMITS.name}" value="${esc(u.displayName)}" required></label>
        <label class="field"><span class="field__label">Bio</span><textarea class="input" id="pf-bio" rows="3" maxlength="${data.LIMITS.bio}">${esc(u.bio || '')}</textarea></label>
        <p class="field__hint">Momentos antigos continuam mostrando o nome da época em que foram publicados — veja por que no guia de arquitetura.</p>
        <div class="dialog__actions"><button type="button" class="btn btn--ghost" data-close>Cancelar</button><button class="btn btn--primary" id="pf-save">Salvar</button></div>
      </form>`,
      { className: 'modal--small' }
    );
    el.querySelector('#profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const displayName = el.querySelector('#pf-name').value.trim();
      const bio = el.querySelector('#pf-bio').value.trim();
      if (!displayName) return toast('O nome não pode ficar vazio.');
      try {
        await data.updateProfile(u.uid, { displayName, bio });
        Object.assign(state.profile, { displayName, bio });
        close();
        toast('Perfil atualizado.');
        renderChrome();
        router();
      } catch (err) {
        toast(friendlyError(err));
      }
    });
  });
}

// ============================================================
// Tela: Sinais (notificações)
// ============================================================

async function signalsView() {
  const view = $('#view');
  view.innerHTML = `
    <header class="page-head">
      <h1 class="page-head__title">Sinais</h1>
      <p class="page-head__sub">Quem soltou faíscas, comentou ou começou a te seguir.</p>
    </header>
    <ol class="signals" id="signals"></ol>`;
  if (!state.profile) {
    $('#signals').outerHTML = emptyState('Entre para receber sinais', 'Seus sinais chegam ao vivo quando alguém interage com você.', `<button class="btn btn--google" id="signals-signin">${icons.google}<span>Entrar com Google</span></button>`);
    $('#signals-signin').addEventListener('click', () => withProfile(() => {}));
    return;
  }
  renderSignalsList();
}

function renderSignalsList() {
  const list = $('#signals');
  if (!list) return;
  const items = state.notifs;
  if (!items.length) {
    list.innerHTML = `<li class="signals__empty">${emptyState('Tudo calmo por aqui', 'Quando alguém interagir com você, o sinal aparece na hora.')}</li>`;
    return;
  }
  list.innerHTML = items
    .map((n) => {
      const href = n.type === 'follow' ? `#/u/${esc(n.actorHandle)}` : `#/m/${esc(n.postId)}`;
      const text =
        n.type === 'spark'
          ? 'soltou uma faísca no seu momento'
          : n.type === 'comment'
          ? `comentou: “${esc(n.preview)}”`
          : 'começou a te seguir';
      const icon = n.type === 'spark' ? icons.spark : n.type === 'comment' ? icons.comment : icons.user;
      return `<li class="signal ${n.read ? '' : 'is-new'} signal--${esc(n.type)}">
        <a class="signal__link" href="${href}">
          <span class="signal__avatar">${avatar({ photo: n.actorPhoto, name: n.actorName, seed: n.actorId, size: 44 })}<b>${icon}</b></span>
          <span class="signal__text"><strong>${esc(n.actorName)}</strong> ${text}<span class="signal__time">${timeAgo(n.createdAt)}</span></span>
        </a>
      </li>`;
    })
    .join('');
  const unread = items.filter((n) => !n.read).map((n) => n.id);
  if (unread.length) setTimeout(() => data.markNotificationsRead(unread).catch(() => {}), 1200);
}

// ============================================================
// Bastidores
// ============================================================

const KIND_LABEL = { read: 'LEITURA', write: 'ESCRITA', listen: 'AO VIVO', push: 'EMPURRADO', compute: 'CÁLCULO' };

function renderMiniStats() {
  const box = $('#mini-stats');
  if (!box) return;
  box.innerHTML = `<span><b>${stats.reads}</b> leituras</span><span><b>${stats.writes}</b> escritas</span><span><b>${stats.docs}</b> docs</span>`;
}

function entryHtml(e) {
  return `<li class="bs-entry bs-entry--${e.kind} ${e.ok ? '' : 'is-error'}">
    <div class="bs-entry__top"><span class="bs-kind">${KIND_LABEL[e.kind] || e.kind}</span><strong>${esc(e.label)}</strong>${e.ms != null ? `<span class="bs-ms">${e.ms} ms</span>` : ''}</div>
    <code class="bs-path">${esc(e.path || '')}</code>
    ${e.detail ? `<p class="bs-detail">${esc(e.detail)}</p>` : ''}
    ${typeof e.docs === 'number' ? `<p class="bs-detail">${e.docs} documento(s)</p>` : ''}
    ${e.ok ? '' : `<p class="bs-err">${esc(friendlyError({ message: e.error }))}</p>`}
  </li>`;
}

function renderBackstage() {
  const bs = $('#backstage');
  bs.innerHTML = `
    <header class="bs__head">
      <h2>Bastidores</h2>
      <button class="icon-btn" id="bs-close" aria-label="Fechar bastidores">${icons.close}</button>
    </header>
    <p class="bs__intro">Cada toque na Órbita vira leituras e escritas no banco de dados. Use a rede e acompanhe aqui, em tempo real, o que acontece por trás.</p>
    <div class="bs__stats" id="bs-stats"></div>
    <div class="bs__legend">
      <span class="bs-kind bs-kind--read">LEITURA</span> buscar dados
      <span class="bs-kind bs-kind--write">ESCRITA</span> gravar dados
      <span class="bs-kind bs-kind--listen">AO VIVO</span> conexão aberta
    </div>
    <ol class="bs__list" id="bs-list">${getEntries().map(entryHtml).join('') || '<li class="bs__empty">Navegue pela rede para ver as operações.</li>'}</ol>
    <a class="bs__guide" href="${GUIDE_URL}" target="_blank" rel="noopener">Ler o guia de arquitetura →</a>`;
  $('#bs-close').addEventListener('click', toggleBackstage);
  renderBsStats();
}

function renderBsStats() {
  const s = $('#bs-stats');
  if (!s) return;
  s.innerHTML = `<div><b>${stats.reads}</b><span>leituras</span></div><div><b>${stats.writes}</b><span>escritas</span></div><div><b>${stats.listens}</b><span>ao vivo</span></div><div><b>${stats.docs}</b><span>docs lidos</span></div>`;
}

function toggleBackstage() {
  const bs = $('#backstage');
  const open = !document.body.classList.contains('bs-open');
  document.body.classList.toggle('bs-open', open);
  bs.setAttribute('aria-hidden', String(!open));
  if (open) renderBackstage();
}

// ============================================================
// Inicialização
// ============================================================

function boot() {
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-create]')) {
      e.preventDefault();
      openComposer('moment');
    } else if (e.target.closest('[data-backstage]')) {
      e.preventDefault();
      toggleBackstage();
    }
  });

  onTrace((e) => {
    renderMiniStats();
    if (document.body.classList.contains('bs-open')) {
      const list = $('#bs-list');
      if (list) {
        list.querySelector('.bs__empty')?.remove();
        list.insertAdjacentHTML('afterbegin', entryHtml(e));
        list.firstElementChild.classList.add('is-fresh');
        while (list.children.length > 120) list.lastElementChild.remove();
      }
      renderBsStats();
    }
  });

  window.addEventListener('hashchange', router);
  renderChrome();
  renderSide();
  initAuth();
}

if (standaloneUrl.hostname === '127.0.0.1') {
  standaloneUrl.hostname = 'localhost';
  window.location.replace(standaloneUrl.toString());
} else {
  boot();
}
