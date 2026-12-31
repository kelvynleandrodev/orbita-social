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
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
  logout: svg('<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 16l-4-4 4-4M6 12h10"/>'),
  back: svg('<path d="M15 5 8 12l7 7"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
  google:
    '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>',
};

function hueFrom(str = '') {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
  return h;
}

export function avatar({ photo, name = '', seed = '', size = 40 }) {
  const style = `width:${size}px;height:${size}px;`;
  if (photo) {
    return `<span class="avatar" style="${style}"><img src="${esc(photo)}" alt="" referrerpolicy="no-referrer" loading="lazy"></span>`;
  }
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('') || '·';
  const h = hueFrom(seed || name);
  return `<span class="avatar avatar--initials" style="${style}--h:${h};font-size:${Math.round(size * 0.38)}px">${esc(initials)}</span>`;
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

export function confirmDialog(title, body, confirmLabel = 'Confirmar') {
  return new Promise((resolve) => {
    let answered = false;
    const { el, close } = openModal(
      `<div class="dialog">
        <h2 class="dialog__title">${esc(title)}</h2>
        <p class="dialog__body">${esc(body)}</p>
        <div class="dialog__actions">
          <button class="btn btn--ghost" data-close id="confirm-cancel">Cancelar</button>
          <button class="btn btn--danger" id="confirm-ok">${esc(confirmLabel)}</button>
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
  return msg.length > 160 ? 'Algo deu errado. Tente de novo.' : msg;
}
