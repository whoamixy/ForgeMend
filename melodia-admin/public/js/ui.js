/** DOM builder. Strings become text nodes, so data can never inject markup. */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v; // only for previewHtml() output and static icons
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const P = {
  home: '<path d="M4 11l8-7 8 7v8a1 1 0 01-1 1h-5v-6h-4v6H5a1 1 0 01-1-1z"/>', users: '<circle cx="12" cy="8" r="4"/><path d="M5 20c1-4 4-5 7-5s6 1 7 5"/>',
  content: '<path d="M4 20l4-1L19 8l-3-3L5 16z"/>', updates: '<path d="M12 16V5M7 10l5-5 5 5M5 20h14"/>', more: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/>',
  back: '<path d="M15 5l-7 7 7 7"/>', bell: '<path d="M6 16v-5a6 6 0 0112 0v5l2 2H4zM10 21h4"/>', search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  plans: '<path d="M4 8l4 4 4-7 4 7 4-4-2 11H6z"/>', payments: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18"/>', broadcast: '<path d="M4 10v4h3l8 5V5l-8 5zM19 9v6"/>',
  texts: '<path d="M6 3h9l4 4v14H6zM9 12h7M9 16h7"/>', emoji: '<circle cx="12" cy="12" r="9"/><path d="M8 14c2 3 6 3 8 0M9 9h.01M15 9h.01"/>', quality: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  workers: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>', logs: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  admins: '<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/>', flags: '<path d="M5 21V4M5 4h12l-2 4 2 4H5"/>', settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
};
export const icon = (name) => h('span', { 'aria-hidden': 'true', html: `<svg viewBox="0 0 24 24">${P[name]}</svg>`, style: 'display:inline-flex' });

let toastEl, toastTimer;
export function toast(message, warn = false) {
  toastEl?.remove(); clearTimeout(toastTimer);
  toastEl = h('div', { class: `toast${warn ? ' warn' : ''}`, role: warn ? 'alert' : 'status' }, message);
  document.body.append(toastEl);
  toastTimer = setTimeout(() => toastEl.remove(), 4000);
}
/** A button that cannot be double-submitted and reports errors. */
export function btn(label, onclick, kind = '', props = {}) {
  const el = h('button', { type: 'button', class: `btn ${kind}`, ...props }, label);
  if (onclick) el.addEventListener('click', async () => {
    el.disabled = true;
    try { await onclick(); } catch (e) { if (e.name !== 'AbortError') toast(e.message, true); } finally { el.disabled = Boolean(props.disabled); }
  });
  return el;
}
export const field = (label, control) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), control);
export const card = (title, ...kids) => h('section', { class: 'card' }, title && h('h2', { class: 'label' }, title), ...kids);
export const pill = (text, tone = '') => h('span', { class: `pill ${tone}` }, text);
export const empty = (text) => h('div', { class: 'card empty' }, text);
export const select = (value, options, props = {}) => {
  const el = h('select', props, options.map((o) => h('option', { value: o }, o)));
  el.value = value; return el;
};
export const toggle = (checked, label, onchange) => {
  const el = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(checked), 'aria-label': label });
  el.addEventListener('click', async () => {
    const next = el.getAttribute('aria-checked') !== 'true';
    el.setAttribute('aria-checked', String(next)); el.disabled = true; // optimistic, rolled back on failure
    try { await onchange(next); } catch (e) { el.setAttribute('aria-checked', String(!next)); toast(e.message, true); } finally { el.disabled = false; }
  });
  return el;
};
/** Modal form. Resolves with the form values, or null if cancelled. "expect" makes it type-to-confirm. */
export function ask(title, { fields = [], confirm = 'Confirm', danger = false, note, expect } = {}) {
  return new Promise((resolve) => {
    const inputs = fields.map((f) => {
      const el = f.options ? select(f.value ?? f.options[0], f.options) : f.type === 'area' ? h('textarea', {}) : h('input', { type: f.type || 'text', required: f.required !== false });
      if (!f.options && f.value !== undefined) el.value = f.value;
      return [f.name, el, field(f.label, el)];
    });
    if (expect) { const el = h('input', { required: true, pattern: expect, autocomplete: 'off' }); inputs.push(['_', el, field(`Type ${expect} to confirm`, el)]); }
    let result = null;
    const dlg = h('dialog', { 'aria-label': title });
    dlg.append(h('form', { onsubmit: (e) => { e.preventDefault(); result = Object.fromEntries(inputs.map(([n, el]) => [n, el.value])); dlg.close(); } },
      h('h2', {}, title), note && h('p', { class: 'muted' }, note), inputs.map((i) => i[2]),
      h('div', { class: 'grid2' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: `btn ${danger ? 'warn' : 'primary'}` }, confirm))));
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    document.body.append(dlg); dlg.showModal();
  });
}
export const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
