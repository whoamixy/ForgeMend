import { h, icon, btn, field, card, pill, empty, select, ask, toast, when } from '../ui.js';
import { api } from '../api.js';
import { parseTelegramHtml, previewHtml, unknownVariables, VARIABLES } from '/core/validate.js';

const SAMPLE = { name: 'Sam', brand: 'Melodia', tagline: 'Open-licensed music' };
const bubble = (text) => h('div', { class: 'bubble', html: previewHtml(text, SAMPLE) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function diff(before, after) {
  const lines = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 1)).split('\n');
  const a = lines(before), b = lines(after), t = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (a[i] === b[j] && i < a.length && j < b.length) { out.push(h('div', {}, `  ${a[i]}`)); i++; j++; }
    else if (j >= b.length || (i < a.length && t[i + 1][j] >= t[i][j + 1])) out.push(h('div', { class: 'del' }, `- ${a[i++]}`));
    else out.push(h('div', { class: 'add' }, `+ ${b[j++]}`));
  }
  return h('pre', { class: 'diff' }, out);
}

/** Draft / publish / history controls shared by every kind of content. */
function publisher(ctx, doc, getValue, isValid) {
  if (!ctx.can('content.write')) return card(null, h('span', { class: 'muted' }, 'Your role can view but not edit.'));
  const dirty = () => !same(getValue(), doc.draft);
  ctx.guard(dirty);
  const saveDraft = async () => {
    if (!isValid()) throw new Error('Fix the errors shown before saving');
    Object.assign(doc, await api('PUT', `content/${doc.id}`, { value: getValue(), version: doc.version }));
  };
  const history = card('Version history', doc.history.length ? doc.history.map((v) => h('details', {},
    h('summary', { class: 'row' }, `Version ${v.rev} · ${when(v.at)} · ${v.who}`), diff(v.value, doc.published),
    btn('Restore as draft', async () => { await api('POST', `content/${doc.id}/restore`, { rev: v.rev, version: doc.version }); ctx.guard(null); toast('Restored as draft. Publish to make it live.'); await ctx.reload(); }))) : h('span', { class: 'muted' }, 'No published changes yet.'));
  return [
    h('div', { class: 'wrap' }, same(doc.draft, doc.published) ? pill('Live', 'ok') : pill('Unpublished draft', 'warn')),
    h('div', { class: 'grid2' },
      btn('Save draft', async () => { await saveDraft(); toast('Draft saved'); await ctx.reload(); }),
      btn('Publish', async () => {
        if (dirty()) await saveDraft();
        await api('POST', `content/${doc.id}/publish`, { version: doc.version });
        ctx.guard(null); toast('Published'); await ctx.reload();
      }, 'primary')),
    btn('Discard changes', async () => { ctx.guard(null); await ctx.reload(); }),
    history];
}

function textEditor(ctx, doc) {
  const area = h('textarea', { class: 'code', rows: 8, 'aria-label': `${doc.label} text`, spellcheck: 'false' });
  area.value = doc.draft;
  const out = h('div'), errors = h('div', { class: 'errors', role: 'status' });
  const update = () => {
    const found = parseTelegramHtml(area.value);
    const unknown = unknownVariables(area.value);
    errors.replaceChildren(...[...found.errors, ...unknown.map((v) => `{${v}} is not a known variable`)].map((e) => h('div', {}, e)));
    out.replaceChildren(bubble(area.value));
  };
  const insert = (open, close = '') => {
    const { selectionStart: s, selectionEnd: e, value } = area;
    area.value = value.slice(0, s) + open + value.slice(s, e) + close + value.slice(e);
    area.focus(); area.setSelectionRange(s + open.length, e + open.length); update();
  };
  const tool = (label, open, close) => h('button', { type: 'button', class: 'chip var', 'aria-label': label, onclick: () => insert(open, close) }, label);
  area.addEventListener('input', update); update();
  return h('div', { class: 'cols' },
    h('div', { class: 'stack' },
      card(`Edit · ${doc.label}`, h('div', { class: 'chips' }, [['Bold', 'b'], ['Italic', 'i'], ['Underline', 'u'], ['Strike', 's'], ['Code', 'code'], ['Quote', 'blockquote'], ['Spoiler', 'tg-spoiler']].map(([l, t]) => tool(l, `<${t}>`, `</${t}>`)),
        h('button', { type: 'button', class: 'chip var', onclick: async () => { const v = await ask('Add link', { fields: [{ name: 'url', label: 'URL', value: 'https://' }] }); if (v) insert(`<a href="${v.url.replace(/"/g, '%22')}">`, '</a>'); } }, 'Link')),
        area, h('div', { class: 'chips' }, VARIABLES.map((v) => tool(`{${v}}`, `{${v}}`))), errors)),
    h('div', { class: 'stack' }, card('Live preview', out), publisher(ctx, doc, () => area.value, () => !parseTelegramHtml(area.value).errors.length)));
}

const COLUMNS = {
  buttons: [['label', 'Label'], ['type', 'Type', ['callback', 'url', 'web_app', 'inline_query']], ['value', 'Value'], ['row', 'Row', 'number'], ['style', 'Style', ['default', 'primary', 'success', 'danger']]],
  emoji: [['name', 'Name'], ['id', 'custom_emoji_id'], ['fallback', 'Unicode fallback']],
  quality: [['service', 'Service'], ['id', 'Option ID'], ['label', 'Label'], ['enabled', 'Enabled', 'check']],
};
const BLANK = { buttons: { label: 'New button', type: 'callback', value: '', row: 1, style: 'default' }, emoji: { name: '', id: '', fallback: '' }, quality: { service: 'default', id: '', label: '', enabled: true } };

function listEditor(ctx, doc) {
  const rows = structuredClone(doc.draft);
  const list = h('div', { class: 'stack' }), preview = h('div');
  const drawPreview = () => {
    if (doc.kind !== 'buttons') return;
    const nums = [...new Set(rows.map((r) => r.row))].sort((a, b) => a - b);
    preview.replaceChildren(card('Live preview', h('div', { class: 'keyboard' }, nums.map((n) => h('div', {}, rows.filter((r) => r.row === n).map((r) => h('span', { class: `kb ${r.style}` }, r.label)))))));
  };
  const draw = () => {
    list.replaceChildren(...rows.map((row, i) => {
      const inputs = COLUMNS[doc.kind].map(([key, label, type]) => {
        const set = (v) => { row[key] = v; drawPreview(); };
        if (Array.isArray(type)) return field(label, select(row[key], type, { onchange: (e) => set(e.target.value) }));
        const el = h('input', { type: type === 'check' ? 'checkbox' : type || 'text' });
        if (type === 'check') { el.checked = row[key]; el.addEventListener('change', () => set(el.checked)); }
        else { el.value = row[key]; el.addEventListener('input', () => set(type === 'number' ? Number(el.value) : el.value)); }
        return field(label, el);
      });
      const move = (d) => { [rows[i], rows[i + d]] = [rows[i + d], rows[i]]; draw(); };
      return card(null, h('div', { class: 'grid2' }, inputs), h('div', { class: 'wrap' },
        h('button', { type: 'button', class: 'btn', disabled: i === 0, onclick: () => move(-1) }, 'Up'),
        h('button', { type: 'button', class: 'btn', disabled: i === rows.length - 1, onclick: () => move(1) }, 'Down'),
        h('button', { type: 'button', class: 'btn warn', onclick: () => { rows.splice(i, 1); draw(); } }, 'Remove')));
    }));
    drawPreview();
  };
  draw();
  return h('div', { class: 'cols' }, h('div', { class: 'stack' }, list, btn('Add', () => { rows.push({ ...BLANK[doc.kind] }); draw(); })),
    h('div', { class: 'stack sticky' }, preview, publisher(ctx, doc, () => rows, () => true)));
}

export async function content(ctx) {
  const [tab = 'texts', key] = ctx.params;
  const { items } = await ctx.get('content');
  const kind = { texts: 'text', buttons: 'buttons', emoji: 'emoji', quality: 'quality' }[tab] || 'text';
  const docs = items.filter((d) => d.kind === kind);
  const doc = docs.find((d) => d.id === `text.${key}`) || docs[0];
  const seg = h('nav', { class: 'seg', 'aria-label': 'Content type' }, [['texts', 'Texts'], ['buttons', 'Buttons'], ['emoji', 'Emoji'], ['quality', 'Quality']].map(([p, l]) => h('a', { href: `#/content/${p}`, 'aria-current': p === tab && 'page' }, l)));
  const chips = kind === 'text' && h('nav', { class: 'chips', 'aria-label': 'Messages' }, docs.map((d) => h('a', { class: 'chip', href: `#/content/texts/${d.label}`, 'aria-current': d === doc && 'page' }, d.label)));
  return [ctx.head('Bot content', 'Texts, buttons, emoji'), seg, chips, doc ? (kind === 'text' ? textEditor(ctx, doc) : listEditor(ctx, doc)) : empty('Nothing here yet.')];
}

export async function broadcast(ctx) {
  let data = await ctx.get('broadcasts');
  let audience = 'all', later = false, key = crypto.randomUUID();
  const write = ctx.can('broadcast.write');
  const text = h('textarea', { 'aria-label': 'Message', placeholder: 'Hi, a new update is live.' });
  const image = h('input', { type: 'url', placeholder: 'https://…/image.jpg' });
  const label = h('input', { placeholder: 'Button text', maxlength: 64 }), url = h('input', { type: 'url', placeholder: 'https://…' });
  const at = h('input', { type: 'datetime-local', 'aria-label': 'Send at' });
  const imageBox = h('div', { hidden: true }, field('Image link', image));
  const buttonBox = h('div', { class: 'grid2', hidden: true }, field('Button', label), field('Link', url));
  const atBox = h('div', { hidden: true }, at);
  const preview = h('div'), errors = h('div', { class: 'errors' }), history = h('div', { class: 'stack' });
  const send = btn('', async () => {
    if (!(await ask(`${later ? 'Schedule' : 'Send'} to ${data.counts[audience]} users?`, { confirm: later ? 'Schedule' : 'Send' }))) return;
    if (later && !at.value) throw new Error('Pick a date and time');
    await api('POST', 'broadcasts', { ...message(), audience, scheduleAt: later ? new Date(at.value).toISOString() : null }, { idempotencyKey: key });
    key = crypto.randomUUID(); ctx.guard(null); toast(later ? 'Scheduled' : 'Sending'); await ctx.reload();
  }, 'primary flex');
  const message = () => ({ text: text.value, image: imageBox.hidden ? null : image.value || null, button: buttonBox.hidden || !label.value ? null : { label: label.value, url: url.value } });
  const update = () => {
    const m = message();
    errors.replaceChildren(...(m.text ? parseTelegramHtml(m.text).errors : []).map((e) => h('div', {}, e)));
    preview.replaceChildren(m.image ? h('div', { class: 'muted' }, `Image: ${m.image}`) : '', bubble(m.text || 'Your message appears here'), m.button ? h('div', { class: 'keyboard' }, h('div', {}, h('span', { class: 'kb' }, m.button.label))) : '');
    send.textContent = `${later ? 'Schedule for' : 'Send to'} ${data.counts[audience]} users`;
  };
  for (const el of [text, image, label, url]) el.addEventListener('input', () => { key = crypto.randomUUID(); update(); });
  ctx.guard(() => text.value.trim() !== '');
  const pressed = (box, target) => { for (const b of box.children) b.setAttribute('aria-pressed', String(b === target)); };
  const who = h('div', { class: 'chips' }, [['all', 'All users'], ['premium', 'Premium'], ['free', 'Free']].map(([id, l]) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(id === 'all'), onclick: (e) => { audience = id; key = crypto.randomUUID(); pressed(who, e.currentTarget); update(); } }, `${l} ${data.counts[id]}`)));
  const whenSeg = h('div', { class: 'seg' }, [false, true].map((v) => h('button', { type: 'button', 'aria-pressed': String(!v), onclick: (e) => { later = v; atBox.hidden = !v; pressed(whenSeg, e.currentTarget); update(); } }, v ? 'Schedule' : 'Send now')));
  const drawHistory = () => history.replaceChildren(card('History', data.items.length ? data.items.map((j) => {
    const done = j.sent + j.failed + j.blocked;
    return h('div', { class: 'stack' }, h('div', { class: 'row' }, h('span', { class: 'grow' }, j.text.slice(0, 60)), pill(j.status, j.status === 'done' ? 'ok' : 'warn')),
      h('div', { class: 'meter' }, h('i', { style: `width:${(done / j.total) * 100}%` })),
      h('div', { class: 'muted' }, `${j.sent} sent · ${j.failed} failed · ${j.blocked} blocked · ${j.total} total${j.scheduleAt ? ` · ${when(j.scheduleAt)}` : ''}`),
      write && !['done', 'cancelled'].includes(j.status) && btn('Cancel', async () => { await api('POST', `broadcasts/${j.id}/cancel`, {}); await ctx.reload(); }, 'warn'));
  }) : h('span', { class: 'muted' }, 'No broadcasts yet.')));
  drawHistory(); update();
  const timer = setInterval(async () => {
    if (document.hidden || !data.items.some((j) => ['queued', 'sending'].includes(j.status))) return;
    try { data = await ctx.get('broadcasts'); drawHistory(); } catch { /* next tick retries */ }
  }, 2000);
  ctx.onCleanup(() => clearInterval(timer));
  return [ctx.head('Broadcast', 'Message your users', h('span', { class: 'btn icon', 'aria-hidden': 'true' }, icon('broadcast'))), who,
    h('div', { class: 'cols' },
      h('div', { class: 'stack' },
        card('Message', text, errors, h('div', { class: 'wrap' }, btn('Add image', () => { imageBox.hidden = !imageBox.hidden; update(); }), btn('Add button', () => { buttonBox.hidden = !buttonBox.hidden; update(); })), imageBox, buttonBox),
        card('Preview', preview), card('When', whenSeg, atBox),
        write && h('div', { class: 'wrap' }, send, btn('Test to me', async () => { await api('POST', 'broadcasts/test', message()); toast('Test sent to you'); }))),
      history)];
}
