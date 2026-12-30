// Shared helpers. All server data is inserted as text nodes (never innerHTML), so it cannot inject script.
export function icon(name) {
  const i = document.createElement('i');
  i.className = 'ic';
  i.setAttribute('aria-hidden', 'true');
  i.style.setProperty('--i', `url(/vendor/icons/${name}.svg)`);
  return i;
}

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export const fmtDate = (s) => (s ? new Date(s).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '–');
export const fmtSize = (n) => (n == null ? '–' : n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
export const fmtTime = (s) => (s == null ? '–' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
export const pill = (s) => h('span', { class: `pill ${s}` }, String(s).replace('_', ' '));

export function toast(message, bad = false) {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts', role: 'status' }); document.body.append(box); }
  // an open dialog is in the top layer, so the toast has to live inside it to be seen
  (document.querySelector('dialog[open]') || document.body).append(box);
  const t = h('div', { class: `toast ${bad ? 'err' : ''}` }, message);
  box.append(t);
  setTimeout(() => t.remove(), 6000);
}

// Runs an action, blocks double clicks and shows any error to the user.
export const act = (fn) => async (event) => {
  const b = event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : event?.submitter;
  if (event?.type === 'submit') event.preventDefault();
  if (b) b.disabled = true;
  try { await fn(event); } catch (e) { toast(e.message, true); }
  if (b) b.disabled = false;
};

export function table(headings, rows, empty = 'Nothing here yet.') {
  if (!rows.length) return h('p', { class: 'muted' }, empty);
  return h('div', { class: 'table-wrap' }, h('table', { class: 'stack' },
    h('thead', {}, h('tr', {}, headings.map((t) => h('th', {}, t)))),
    h('tbody', {}, rows.map((r) => h('tr', { 'data-search': '' }, r.map((c, i) => h('td', { 'data-label': headings[i] }, h('span', {}, c))))))));
}

export function modal(title, ...content) {
  const d = h('dialog', { 'aria-label': title });
  d.append(h('div', { class: 'dialog-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => d.close() }, icon('x'))), h('div', { class: 'stack-v' }, content));
  d.addEventListener('close', () => { const t = d.querySelector('#toasts'); if (t) document.body.append(t); d.remove(); });
  document.body.append(d);
  d.showModal();
  return d;
}

export const card = (title, ...content) => h('div', { class: 'card' }, title && h('h2', {}, title), ...content);
export const field = (label, input) => h('label', { class: 'field' }, label, input);
