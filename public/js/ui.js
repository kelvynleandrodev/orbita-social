// Utilitários de interface: escape de HTML, ícones, avatar, tempo relativo,
// toasts e modais.

export const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const svg = (d, extra = '') =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;

export const icons = {
  orbit: svg('<circle cx="12" cy="12" r="3.2"/><ellipse cx="12" cy="12" rx="9.5" ry="4.2" transform="rotate(-28 12 12)"/>'),
  explore: svg('<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>'),
  signal: svg('<path d="M5 12a7 7 0 0 1 14 0"/><path d="M8.5 12a3.5 3.5 0 0 1 7 0"/><circle cx="12" cy="15.5" r="1.4"/><path d="M12 17v3"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  user: svg('<circle cx="12" cy="8.5" r="3.7"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>'),
  spark: svg('<path d="M12 2.8c.6 4.6 2.6 6.6 7.2 7.2-4.6.6-6.6 2.6-7.2 7.2-.6-4.6-2.6-6.6-7.2-7.2 4.6-.6 6.6-2.6 7.2-7.2z"/><path d="M19 16.5c.2 1.5.9 2.2 2.4 2.4-1.5.2-2.2.9-2.4 2.4-.2-1.5-.9-2.2-2.4-2.4 1.5-.2 2.2-.9 2.4-2.4z"/>'),
  comment: svg('<path d="M20 11.5a7.5 7.5 0 0 1-11.2 6.5L4 19.5l1.5-4.3A7.5 7.5 0 1 1 20 11.5z"/>'),
  share: svg('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>'),
  more: svg('<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  backstage: svg('<path d="M4 6h16M4 12h10M4 18h6"/><circle cx="18" cy="16" r="3"/>'),
  image: svg('<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="m20 16-4.5-4.5L7 19.5"/>'),
  video: svg('<rect x="3" y="5.5" width="13.5" height="13" rx="2.5"/><path d="m16.5 10.5 4.5-3v9l-4.5-3z"/>'),
  play: svg('<polygon points="7,5 19,12 7,19" fill="currentColor" stroke="none"/>'),
  zoom: svg('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2M11 8v6M8 11h6"/>'),
  cloud: svg('<path d="M7 18h10a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.2 9 3.8 3.8 0 0 0 7 18z"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
  logout: svg('<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 16l-4-4 4-4M6 12h10"/>'),
  back: svg('<path d="M15 5 8 12l7 7"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
  groups: svg('<circle cx="9" cy="8.5" r="3"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="17" cy="9.5" r="2.5"/><path d="M16 19h5a4.5 4.5 0 0 0-4.2-4.5"/>'),
  lock: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  globe: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18"/>'),
  link: svg('<path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.7 5.22"/><path d="M14 11a5 5 0 0 0-7.07 0l-2.12 2.12a5 5 0 0 0 7.07 7.07l1.4-1.4"/>'),
  check: svg('<path d="m5 12.5 4.2 4.2L19 7"/>'),
  google:
    '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
};

function hueFrom(str = '') {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
  return h;
}

export function safeAura(aura, fallback = '#c9b8a6') {
  return typeof aura === 'string' && /^#[0-9a-fA-F]{6}$/.test(aura) ? aura : fallback;
}

export function avatar({ photo, name = '', seed = '', size = 40 }) {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => ([...p][0] || '').toUpperCase())
      .join('') || '·';
  const h = hueFrom(seed || name);
  const baseStyle = `width:${size}px;height:${size}px;--h:${h};font-size:${Math.round(size * 0.38)}px`;
  if (photo) {
    return `<span class="avatar avatar--initials" style="${baseStyle}"><img src="${esc(photo)}" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.remove()"><span>${esc(initials)}</span></span>`;
  }
  return `<span class="avatar avatar--initials" style="${baseStyle}">${esc(initials)}</span>`;
}

const rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto', style: 'short' });
export function timeAgo(ts) {
  const ms = ts?.toMillis ? ts.toMillis() : ts instanceof Date ? ts.getTime() : Date.now();
  const diff = (ms - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'agora';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 604800) return rtf.format(Math.round(diff / 86400), 'day');
  return new Date(ms).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' });
}

export const fmtCount = (n) =>
  n == null ? '' : n < 1000 ? String(n) : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0).replace('.', ',')} mil` : `${(n / 1e6).toFixed(1).replace('.', ',')} mi`;

export function toast(message, { html = false, timeout = 3800 } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  if (html) el.innerHTML = message;
  else el.textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('is-in'));
  setTimeout(() => {
    el.classList.remove('is-in');
    setTimeout(() => el.remove(), 300);
  }, timeout);
}

/** Abre um modal. Retorna { el, close }. */
export function openModal(innerHtml, { className = '', onClose, dismissable = true } = {}) {
  const root = document.getElementById('modal-root');
  const wrap = document.createElement('div');
  wrap.className = `modal ${className}`;
  wrap.innerHTML = `<div class="modal__scrim"></div><div class="modal__panel" role="dialog" aria-modal="true">${innerHtml}</div>`;
  root.appendChild(wrap);
  document.body.classList.add('has-modal');
  requestAnimationFrame(() => wrap.classList.add('is-open'));
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    wrap.classList.remove('is-open');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => {
      wrap.remove();
      if (!root.children.length) document.body.classList.remove('has-modal');
    }, 220);
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && dismissable) close();
  };
  document.addEventListener('keydown', onKey);
  if (dismissable) {
    wrap.querySelector('.modal__scrim').addEventListener('click', close);
    wrap.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  }
  return { el: wrap.querySelector('.modal__panel'), close };
}

export function confirmDialog(title, body, confirmLabel = 'Confirmar', { danger = true, details = '' } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const { el, close } = openModal(
      `<div class="dialog">
        <h2 class="dialog__title">${esc(title)}</h2>
        <p class="dialog__body">${esc(body)}</p>
        ${details ? `<div class="dialog__details">${details}</div>` : ''}
        <div class="dialog__actions">
          <button class="btn btn--ghost" data-close id="confirm-cancel">Cancelar</button>
          <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" id="confirm-ok">${esc(confirmLabel)}</button>
        </div>
      </div>`,
      { className: 'modal--small', onClose: () => !answered && resolve(false) }
    );
    el.querySelector('#confirm-ok').addEventListener('click', () => {
      answered = true;
      resolve(true);
      close();
    });
  });
}

export function friendlyError(err) {
  const raw = err?.message || String(err);
  let msg = raw;
  try {
    msg = JSON.parse(raw).error || raw;
  } catch {}
  if (/insufficient permissions|PERMISSION_DENIED/i.test(msg)) return 'Essa ação não é permitida pelas regras da rede.';
  if (/quota|RESOURCE_EXHAUSTED/i.test(msg)) return 'A rede atingiu o limite gratuito de hoje. Tente novamente amanhã.';
  if (/offline|unavailable/i.test(msg)) return 'Sem conexão no momento. Tente de novo.';
  if (/401 Unauthorized/i.test(msg)) return 'Sua autorização do Google Drive expirou. Clique em Conectar Google Drive novamente.';
  return msg.length > 180 ? 'Algo deu errado. Tente de novo.' : msg;
}
