import { icon } from './icons.js';

export { icon };

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'dataset') {
      Object.assign(node.dataset, value);
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function h(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html).trim();
  return tpl.content.firstElementChild;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s} 秒`;
}

export function formatBytes(bytes) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatClock(date = new Date()) {
  return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/* ------------------------------------------------------------------ */
/* Toast                                                               */
/* ------------------------------------------------------------------ */

const TOAST_ICONS = { info: 'info', success: 'check', warn: 'alert', error: 'alert' };

export function toast(message, { kind = 'info', ms = 3000, title = '' } = {}) {
  const root = document.getElementById('toasts');
  if (!root) return;
  const node = h(`
    <div class="toast toast--${kind}">
      <span class="toast-icon">${icon(TOAST_ICONS[kind] || 'info')}</span>
      <div class="toast-copy">
        ${title ? `<b>${esc(title)}</b>` : ''}
        <span>${esc(message)}</span>
      </div>
      <button class="toast-x" type="button" aria-label="关闭">${icon('close')}</button>
    </div>
  `);
  root.append(node);
  requestAnimationFrame(() => node.classList.add('is-in'));
  const kill = () => {
    node.classList.remove('is-in');
    setTimeout(() => node.remove(), 220);
  };
  node.querySelector('.toast-x').addEventListener('click', kill);
  setTimeout(kill, ms);
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

const modalStack = [];

export function openModal({
  title = '',
  subtitle = '',
  content = '',
  actions = [],
  size = 'm',
  dismissible = true,
  onClose = null,
  className = '',
  headerActions = null,
} = {}) {
  const root = document.getElementById('modalRoot');
  const backdrop = h(`
    <div class="modal-backdrop">
      <section class="modal modal--${size} ${className}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <header class="modal-head">
          <div>
            ${subtitle ? `<span class="modal-sub">${esc(subtitle)}</span>` : ''}
            <h2>${esc(title)}</h2>
          </div>
          <div class="modal-head-actions">
            ${dismissible ? `<button class="modal-x" type="button" aria-label="关闭">${icon('close')}</button>` : ''}
          </div>
        </header>
        <div class="modal-body"></div>
        ${actions.length ? '<footer class="modal-foot"></footer>' : ''}
      </section>
    </div>
  `);
  if (headerActions) {
    const box = backdrop.querySelector('.modal-head-actions');
    box.prepend(headerActions instanceof Node ? headerActions : h(String(headerActions)));
  }
  const body = backdrop.querySelector('.modal-body');
  if (content instanceof Node) body.append(content);
  else body.innerHTML = content;

  const foot = backdrop.querySelector('.modal-foot');
  let closed = false;
  const close = (value) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    backdrop.classList.remove('is-in');
    setTimeout(() => {
      backdrop.remove();
      const idx = modalStack.indexOf(close);
      if (idx >= 0) modalStack.splice(idx, 1);
      if (typeof onClose === 'function') onClose(value);
    }, 180);
  };

  for (const action of actions) {
    const btn = h(`<button type="button" class="btn ${action.kind ? `btn--${action.kind}` : 'btn--ghost'}">${action.icon ? icon(action.icon) : ''}<span>${esc(action.label)}</span></button>`);
    btn.addEventListener('click', () => {
      if (action.onClick) action.onClick(close, btn);
      else close(action.value);
    });
    foot.append(btn);
  }

  const onKey = (event) => {
    if (event.key === 'Escape' && dismissible) {
      event.preventDefault();
      close('cancel');
    }
  };
  document.addEventListener('keydown', onKey);
  backdrop.querySelector('.modal-x')?.addEventListener('click', () => close('cancel'));
  if (dismissible) {
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close('cancel');
    });
  }

  root.append(backdrop);
  modalStack.push(close);
  requestAnimationFrame(() => {
    backdrop.classList.add('is-in');
    const focusTarget = body.querySelector('input, button, select, textarea') || backdrop.querySelector('.modal-x');
    focusTarget?.focus?.({ preventScroll: true });
  });
  return { close, body, backdrop };
}

export function confirmDialog({
  title = '确认操作',
  message = '',
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title,
      size: 's',
      content: `<p class="confirm-copy">${esc(message)}</p>`,
      actions: [
        { label: cancelLabel, kind: 'ghost', onClick: (close) => { close(); done(false); } },
        { label: confirmLabel, kind: danger ? 'danger' : 'primary', onClick: (close) => { close(); done(true); } },
      ],
      onClose: () => done(false),
    });
  });
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

export function emptyState({ title, text, action = '' }) {
  return `
    <div class="empty">
      <div class="empty-mark" aria-hidden="true"><span></span><span></span><span></span></div>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      ${action}
    </div>
  `;
}

export function typeBadge(label, tone = 'ink') {
  return `<span class="type-badge type-badge--${tone}">${esc(label)}</span>`;
}

export function splitSeconds(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return { m, s, text: `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` };
}
