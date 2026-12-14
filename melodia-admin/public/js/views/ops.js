import { h, icon, btn, field, card, pill, empty, ask, toast, when, debounce } from '../ui.js';
import { api } from '../api.js';
import { classifyPath, checkBytes, zipEntries } from '/core/validate.js';

export const MODULES = [
  ['Money', [['plans', 'Premium plans', 'plans', 'Prices and duration'], ['payments', 'Payments', 'payments', 'Stars and receipts']]],
  ['Content', [['broadcast', 'Broadcast', 'broadcast', 'Message users'], ['content/texts', 'Bot texts', 'texts', 'Edit with preview'], ['content/buttons', 'Buttons and menus', 'more', 'Layout and colors'], ['content/emoji', 'Emoji pack', 'emoji', 'Animated emoji IDs'], ['content/quality', 'Audio quality', 'quality', 'Per service']]],
  ['System', [['config', 'Remote config', 'flags', 'Flags and music app'], ['workers', 'Workers', 'workers', 'Health and restart'], ['logs', 'Logs', 'logs', 'Errors and activity'], ['admins', 'Admins and roles', 'admins', 'Access and audit'], ['settings', 'Settings', 'settings', 'Brand and support']]],
];
export async function more(ctx) {
  return [ctx.head('All modules', 'Everything in one place'), h('div', { class: 'tiles' }, MODULES.flatMap((g) => g[1]).map(([path, title, ic, sub]) =>
    h('a', { class: 'card tile', href: `#/${path}` }, icon(ic), h('div', {}, h('b', {}, title), h('div', { class: 'muted' }, sub)))))];
}

const base64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

export async function updates(ctx) {
  const { items, github } = await ctx.get('releases');
  const write = ctx.can('releases.write');
  const staged = new Map();
  let key = crypto.randomUUID();
  const list = h('div');
  const known = new Set(items.flatMap((r) => r.files.map((f) => f.path)));
  const create = btn('Create release', async () => {
    if (!(await ask(`Create a release with ${staged.size} file(s)?`, { confirm: 'Create' }))) return;
    const row = await api('POST', 'releases', { files: [...staged.values()].map((f) => ({ path: f.path, data: base64(f.bytes) })) }, { idempotencyKey: key });
    ctx.guard(null); toast(row.status === 'recorded' ? 'Recorded. Nothing was deployed: no release target is connected.' : `${row.name}: ${row.status}`); await ctx.reload();
  }, 'primary flex');
  const preview = btn('Preview', () => ask('Files in this release', { confirm: 'Close', note: [...staged.values()].map((f) => `${f.path} (${f.bytes.length} bytes, ${f.cls})${f.entries ? `: ${f.entries.map((e) => e.path).join(', ')}` : ''}`).join(' · ') }));
  const draw = () => {
    list.replaceChildren(staged.size ? card('Review', [...staged.values()].map((f) => h('div', { class: 'row' }, h('span', { class: 'grow' }, f.path),
      f.cls === 'code' && pill('GitHub PR only', 'warn'), known.has(f.path) ? pill('Modified', 'warn') : pill('New', 'ok'),
      btn('Remove', () => { staged.delete(f.path); key = crypto.randomUUID(); draw(); })))) : '');
    create.disabled = preview.disabled = !staged.size;
  };
  async function add(files) {
    for (const file of files) {
      const path = file.name, c = classifyPath(path);
      try {
        if (!c.ok) throw new Error(c.error);
        if (file.size > 10 * 1024 * 1024) throw new Error('File is larger than 10 MB');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const error = checkBytes(path, bytes); if (error) throw new Error(error);
        const entries = /\.zip$/i.test(path) ? zipEntries(bytes) : null;
        const cls = entries ? (entries.every((e) => classifyPath(e.path).cls === 'content') ? 'content' : 'code') : c.cls;
        staged.set(path, { path, bytes, cls, entries });
      } catch (e) { toast(`${path}: ${e.message}`, true); }
    }
    key = crypto.randomUUID(); draw();
  }
  ctx.guard(() => staged.size > 0);
  const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { add(e.target.files); e.target.value = ''; } });
  const drop = h('button', { type: 'button', class: 'drop card', onclick: () => input.click(),
    ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); add(e.dataTransfer.files); } },
  icon('updates'), h('b', {}, 'Drop a file or tap to upload'), h('span', { class: 'muted' }, 'ZIP, JSON or image'));
  draw();
  const history = card('Releases', items.length ? items.map((r) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', {}, r.name), h('div', { class: 'muted' }, `${when(r.at)} · ${r.author} · ${r.files.length} files`)),
    r.status === 'live' ? pill('Live', 'ok') : pill(r.status),
    write && r.status !== 'live' && r.status !== 'recorded' && btn('Roll back', async () => {
      if (await ask(`Roll back to ${r.name}?`, { expect: 'ROLLBACK', danger: true })) { await api('POST', `releases/${r.id}/rollback`, {}, { idempotencyKey: crypto.randomUUID() }); toast('Rolled back'); await ctx.reload(); }
    }))) : h('span', { class: 'muted' }, 'No releases yet.'));
  return [ctx.head('Updates', 'Upload, review, release'), h('div', { class: 'cols' }, h('div', { class: 'stack' }, write && [drop, input, list, h('div', { class: 'wrap' }, create, preview)],
    !github && !ctx.me.demo && h('div', { class: 'muted' }, 'No release target is connected yet, so releases are recorded but not deployed.')),
  h('div', { class: 'stack' }, history, h('div', { class: 'muted' }, 'Every release is saved in this history.')))];
}

export async function plans(ctx) {
  const { items } = await ctx.get('plans');
  const write = ctx.can('plans.write');
  const form = async (p) => {
    const v = await ask(p ? 'Edit plan' : 'New plan', { confirm: 'Save', fields: [{ name: 'name', label: 'Name', value: p?.name }, { name: 'stars', label: 'Price in Stars', type: 'number', value: p?.stars }, { name: 'days', label: 'Duration (days)', type: 'number', value: p?.days ?? 30 }, { name: 'perks', label: 'Perks', value: p?.perks, required: false }, { name: 'active', label: 'On sale', options: ['yes', 'no'], value: p?.active === false ? 'no' : 'yes' }] });
    if (!v) return;
    await api(p ? 'PUT' : 'POST', p ? `plans/${p.id}` : 'plans', { name: v.name, stars: Number(v.stars), days: Number(v.days), perks: v.perks, active: v.active === 'yes', version: p?.version });
    toast('Saved'); await ctx.reload();
  };
  return [ctx.head('Premium plans', 'Prices and duration', write && btn('New', () => form(null), 'primary')), items.length ? h('div', { class: 'cols' }, items.map((p) => card(null,
    h('div', { class: 'row' }, h('b', { class: 'grow' }, p.name), pill(p.active ? 'On sale' : 'Hidden', p.active ? 'ok' : '')), h('div', {}, `${p.stars} Stars · ${p.days} days`), h('div', { class: 'muted' }, p.perks),
    write && h('div', { class: 'grid2' }, btn('Edit', () => form(p)), btn('Delete', async () => { if (await ask(`Delete "${p.name}"?`, { expect: 'DELETE', danger: true })) { await api('DELETE', `plans/${p.id}`); await ctx.reload(); } }, 'warn'))))) : empty('No plans yet.')];
}

/** Cursor-paginated list with optional search. */
function paged(ctx, path, row, { search = true, blank = 'Nothing here yet.' } = {}) {
  const list = h('div', { class: 'card list' });
  const input = h('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search' });
  let next = null, run = 0;
  const load = async (reset) => {
    const mine = ++run;
    const page = await ctx.get(`${path}${path.includes('?') ? '&' : '?'}q=${encodeURIComponent(input.value)}${!reset && next ? `&cursor=${next}` : ''}`);
    if (mine !== run) return;
    if (reset) list.replaceChildren();
    list.querySelector('.empty')?.remove();
    list.append(...page.items.map(row)); next = page.next; more.hidden = !next;
    if (!list.children.length) list.append(h('div', { class: 'empty' }, blank));
  };
  const more = btn('Load more', () => load(false));
  input.addEventListener('input', debounce(() => load(true).catch((e) => e.name !== 'AbortError' && toast(e.message, true))));
  return load(true).then(() => [search && input, list, more]);
}

export async function payments(ctx) {
  const tab = ctx.params[0] || 'all';
  const seg = h('nav', { class: 'seg' }, [['all', 'All'], ['paid', 'Paid'], ['failed', 'Failed'], ['subscriptions', 'Subscriptions']].map(([p, l]) => h('a', { href: `#/payments/${p}`, 'aria-current': p === tab && 'page' }, l)));
  let body;
  if (tab === 'subscriptions') {
    const { items } = await ctx.get('subscriptions');
    body = items.length ? card(null, items.map((u) => h('a', { class: 'row', href: `#/users/${u.id}` }, h('span', { class: 'grow' }, u.name), h('span', { class: 'muted' }, `until ${when(u.premiumUntil)}`)))) : empty('No active subscriptions.');
  } else {
    body = await paged(ctx, `payments${tab === 'all' ? '' : `?status=${tab}`}`, (p) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', {}, `${p.stars} Stars · ${p.userId}`), h('div', { class: 'muted' }, `${when(p.at)} · ${p.chargeId}`)), pill(p.status, p.status === 'paid' ? 'ok' : 'warn')), { blank: 'No payments yet.' });
  }
  return [ctx.head('Payments', 'Stars and receipts'), seg, body];
}

export async function workers(ctx) {
  const d = await ctx.get('workers');
  const write = ctx.can('workers.write');
  const act = (path, body, done) => async () => { await api('POST', path, body); toast(done); await ctx.reload(); };
  return [ctx.head('Workers', `${d.workers.filter((w) => w.alive).length} / ${d.workers.length} alive`),
    h('div', { class: 'cols' },
      card('Workers', d.workers.map((w) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', {}, w.name), h('div', { class: 'muted' }, `seen ${when(w.lastSeen)}`)), pill(w.alive ? 'Alive' : 'Down', w.alive ? 'ok' : 'warn'),
        write && btn('Restart', async () => { if (await ask(`Restart ${w.name}?`)) await act(`workers/${w.id}/restart`, {}, 'Restart requested')(); })))),
      h('div', { class: 'stack' }, card('Jobs', d.jobs.length ? d.jobs.map((j) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', {}, j.track), h('div', { class: 'muted' }, j.error || when(j.at))), pill(j.status, j.status === 'failed' ? 'warn' : 'ok'),
        write && j.status === 'failed' && btn('Retry', act(`jobs/${j.id}/retry`, {}, 'Queued again')))) : h('span', { class: 'muted' }, 'The queue is empty.')),
      write && btn('Clear stuck jobs', async () => { if (await ask('Clear stuck jobs?', { expect: 'CLEAR', danger: true, note: 'Marks jobs active for over 15 minutes as failed.' })) await act('jobs/clear-stuck', { confirm: 'CLEAR' }, 'Cleared')(); }, 'warn')))];
}

export async function logs(ctx) {
  const tab = ctx.params[0] || 'errors';
  const seg = h('nav', { class: 'seg' }, [['errors', 'Errors'], ['audit', 'Audit log']].map(([p, l]) => h('a', { href: `#/logs/${p}`, 'aria-current': p === tab && 'page' }, l)));
  const row = tab === 'audit'
    ? (a) => h('details', {}, h('summary', { class: 'row' }, h('span', { class: 'grow' }, `${a.who} · ${a.action} · ${a.target}`), h('span', { class: 'muted' }, when(a.at))), h('pre', { class: 'diff' }, `IP: ${a.ip}\nbefore: ${JSON.stringify(a.before, null, 1)}\nafter: ${JSON.stringify(a.after, null, 1)}`))
    : (e) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', {}, e.message), h('div', { class: 'muted' }, e.source)), h('span', { class: 'muted' }, when(e.at)));
  return [ctx.head('Logs', 'Errors and activity'), seg, await paged(ctx, `logs/${tab}`, row)];
}
