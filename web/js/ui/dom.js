/** Lightweight UI primitives: toast, bottom sheet, confirm/prompt dialogs. */
import { icon } from './icons.js';
import { t } from '../core/i18n.js';
import { escapeHtml } from '../core/util.js';

let toastTimer = null;
export function toast(msg, { duration = 2400 } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  root.innerHTML = `<div class="toast">${escapeHtml(msg)}</div>`;
  root.classList.add('show');
  root.classList.remove('actionable');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => root.classList.remove('show'), duration);
}

/**
 * Toast with a tappable action button (e.g. "Undo"). Hides any previous toast,
 * but `onAction` lifetime is managed by the caller. Returns a dismiss fn.
 */
export function toastAction(msg, actionLabel, onAction, { duration = 6500 } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return () => {};
  clearTimeout(toastTimer);
  root.innerHTML = `<div class="toast toast-with-act"><span class="toast-msg">${escapeHtml(msg)}</span><button type="button" class="toast-act-btn">${escapeHtml(actionLabel)}</button></div>`;
  root.classList.add('show', 'actionable');
  let closed = false;
  const dismiss = () => {
    if (closed) return;
    closed = true;
    root.classList.remove('show', 'actionable');
  };
  toastTimer = setTimeout(dismiss, duration);
  root.querySelector('.toast-act-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    clearTimeout(toastTimer);
    dismiss();
    try { onAction && onAction(); } catch (err) { console.warn('[toastAction]', err); }
  });
  return dismiss;
}

/** Bottom sheet. Returns { el, close }. */
export function openSheet({ title = '', html = '', className = '', dismissible = true, onClose = null, mount = null }) {
  const root = document.getElementById('modal-root');
  const wrap = document.createElement('div');
  wrap.className = 'sheet-backdrop';
  wrap.innerHTML = `
    <div class="sheet ${className}" role="dialog" aria-modal="true">
      <div class="sheet-grip"></div>
      ${title ? `<div class="sheet-head"><h2 class="sheet-title">${escapeHtml(title)}</h2>
        <button class="icon-btn sheet-close" aria-label="${escapeHtml(t('close'))}">${icon('x', 22)}</button></div>` : ''}
      <div class="sheet-body">${html}</div>
    </div>`;
  root.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  let closed = false;
  const close = (result) => {
    if (closed) return;
    closed = true;
    wrap.classList.remove('open');
    setTimeout(() => wrap.remove(), 240);
    if (onClose) onClose(result);
  };
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap && dismissible) close();
  });
  wrap.querySelector('.sheet-close')?.addEventListener('click', () => close());
  const sheetEl = wrap.querySelector('.sheet');
  if (mount) mount(sheetEl, close);
  return { el: sheetEl, backdrop: wrap, close };
}

export function confirmDialog({ title, body = '', confirmLabel = null, cancelLabel = null, danger = false }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const wrap = document.createElement('div');
    wrap.className = 'dialog-backdrop';
    wrap.innerHTML = `
      <div class="dialog" role="alertdialog" aria-modal="true">
        <h3 class="dialog-title">${escapeHtml(title)}</h3>
        ${body ? `<p class="dialog-body">${escapeHtml(body)}</p>` : ''}
        <div class="dialog-actions">
          <button class="btn btn-ghost" data-act="cancel">${escapeHtml(cancelLabel || t('cancel'))}</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${escapeHtml(confirmLabel || t('ok'))}</button>
        </div>
      </div>`;
    root.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('open'));
    const done = (v) => {
      wrap.classList.remove('open');
      setTimeout(() => wrap.remove(), 200);
      resolve(v);
    };
    wrap.querySelector('[data-act=cancel]').addEventListener('click', () => done(false));
    wrap.querySelector('[data-act=ok]').addEventListener('click', () => done(true));
    wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
  });
}

export function promptDialog({ title, value = '', placeholder = '', confirmLabel = null }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const wrap = document.createElement('div');
    wrap.className = 'dialog-backdrop';
    wrap.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true">
        <h3 class="dialog-title">${escapeHtml(title)}</h3>
        <input class="input dialog-input" type="text" maxlength="80" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}">
        <div class="dialog-actions">
          <button class="btn btn-ghost" data-act="cancel">${escapeHtml(t('cancel'))}</button>
          <button class="btn btn-primary" data-act="ok">${escapeHtml(confirmLabel || t('ok'))}</button>
        </div>
      </div>`;
    root.appendChild(wrap);
    requestAnimationFrame(() => { wrap.classList.add('open'); wrap.querySelector('input').focus(); wrap.querySelector('input').select(); });
    const input = wrap.querySelector('input');
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      wrap.classList.remove('open');
      setTimeout(() => wrap.remove(), 200);
      resolve(v);
    };
    wrap.querySelector('[data-act=cancel]').addEventListener('click', () => finish(null));
    wrap.querySelector('[data-act=ok]').addEventListener('click', () => finish(input.value.trim() || null));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(input.value.trim() || null); });
    wrap.addEventListener('click', (e) => { if (e.target === wrap) finish(null); });
  });
}