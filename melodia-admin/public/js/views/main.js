import { h, icon, btn, card, pill, empty, ask, toast, when, debounce } from '../ui.js';
import { api } from '../api.js';

const bars = (values, cls = '') => {
  const max = Math.max(1, ...values);
  return h('div', { class: `bars ${cls}`, role: 'img', 'aria-label': `Daily values: ${values.join(', ')}` }, values.map((v) => h('i', { style: `height:${Math.max(4, (v / max) * 100)}%` })));
};

export async function home(ctx) {
  const body = h('div', { class: 'stack' });
  const kpi = (label, value, sub, cls = '') => h('div', { class: 'card kpi' }, h('span', { class: 'label' }, label), h('b', { class: cls }, String(value)), h('span', { class: 'muted' }, sub));
  const line = (name, value) => h('div', { class: 'row' }, h('span', { class: 'grow' }, name), value);
  const draw = (d) => body.replaceChildren(
    h('div', { class: 'card hero' }, h('div', {}, h('span', { class: 'label' }, 'Active now'), h('b', {}, String(d.activeNow)), h('span', { class: 'muted' }, `${d.active24h} active in 24h · ${d.active7d} in 7 days`)), bars(d.downloads14.slice(-4))),
    h('div', { class: 'kpis' }, kpi('Users', d.users, 'total'), kpi('Premium', d.premium, `${d.restricted} restricted`, 'lime'), kpi('Downloads', d.done + d.failed, `${d.failed} failed · ${d.active} active`), kpi('Queue', d.queued, `active: ${d.active}`)),
    h('div', { class: 'cols' },
      card(null, line('Bot', d.botOnline === null ? pill('Not connected') : d.botOnline ? pill('Online', 'ok') : pill('Offline', 'warn')),
        line('Workers', h('a', { href: '#/workers' }, pill(`${d.workersAlive} / ${d.workersTotal} alive`, d.workersAlive < d.workersTotal ? 'warn' : 'ok'))),
        line('Stars paid', String(d.starsPaid)), line('Donation stars', String(d.starsDonated))),
      card('Downloads · 14 days', bars(d.downloads14), h('span', { class: 'label' }, 'Failed · 14 days'), bars(d.failed14, 'warn'))),
    d.failed ? h('div', { class: 'alert' }, `${d.failed} failed downloads`, h('a', { class: 'btn', href: '#/workers' }, 'Review')) : '');
  draw(await ctx.get('home'));
  let timer, delay = 5000;
  const poll = async () => {
    if (ctx.signal.aborted) return;
    if (!document.hidden) {
      try { draw(await ctx.get('home')); delay = 5000; } catch { delay = Math.min(delay * 2, 60000); }
    }
    timer = setTimeout(poll, delay);
  };
  timer = setTimeout(poll, delay);
  ctx.onCleanup(() => clearTimeout(timer));
  return [ctx.head('Control room', 'Melodia · live', h('a', { class: 'btn icon', href: '#/logs', 'aria-label': 'Alerts' }, icon('bell'))), body];
}

export async function users(ctx) {
  let filter = ctx.query.get('filter') || 'all', q = ctx.query.get('q') || '', items = [], next = null, selected = null, run = 0;
  let sort = null;
  const marked = new Set();
  const [stats, flags] = await Promise.all([ctx.get('home'), ctx.get('config')]);
  const write = ctx.can('users.write');
  const list = h('div', { class: 'card list', role: 'listbox', 'aria-label': 'Users' });
  const panel = h('div', { class: 'stack sticky' });
  const more = btn('Load more', () => load(false));
  const patch = async (u, changes) => { await api('PATCH', `users/${u.id}`, { ...changes, version: u.version }); toast('Saved'); await ctx.reload(); };

  function drawPanel(u) {
    if (!u) return panel.replaceChildren();
    const info = [['Plan', u.plan], ['Premium until', u.premiumUntil ? when(u.premiumUntil) : '—'], ['Daily limit', u.customDailyLimit ?? 'default'], ['Language', u.languageCode], ['Last active', when(u.lastActive)], ['Telegram ID', u.telegramId]];
    panel.replaceChildren(
      card(`Selected user · ${u.name}`, write && h('div', { class: 'grid2' },
        btn('Grant premium', async () => {
          const v = await ask(`Premium for ${u.name}`, { fields: [{ name: 'days', label: 'Days (0 removes premium)', type: 'number', value: 30 }] });
          if (!v) return;
          await api('POST', `users/${u.id}/premium`, { days: Number(v.days), version: u.version }, { idempotencyKey: crypto.randomUUID() });
          toast('Saved'); await ctx.reload();
        }, 'primary'),
        btn('Message', async () => {
          const v = await ask(`Message ${u.name}`, { fields: [{ name: 'text', label: 'Text', type: 'area' }], confirm: 'Send' });
          if (v) { await api('POST', `users/${u.id}/message`, v); toast('Sent'); }
        }),
        btn('Set limit', async () => {
          const v = await ask('Daily limit', { fields: [{ name: 'n', label: 'Empty = default', type: 'number', value: u.customDailyLimit ?? '', required: false }] });
          if (v) await patch(u, { customDailyLimit: v.n === '' ? null : Number(v.n) });
        }),
        btn(u.restricted ? 'Unrestrict' : 'Restrict', async () => {
          if (await ask(`${u.restricted ? 'Unrestrict' : 'Restrict'} ${u.name}?`, { danger: !u.restricted })) await patch(u, { restricted: !u.restricted });
        }, 'warn'))),
      card('Details', info.map(([k, v]) => h('div', { class: 'row' }, h('span', { class: 'muted grow' }, k), String(v))), u.history.map((e) => h('div', { class: 'muted' }, `${when(e.at)} · ${e.text}`))),
      card('Free daily limit', h('div', { class: 'row' }, h('span', { class: 'grow' }, `${freeFlag.value} a day for every free user`), ctx.can('config.write') && btn('Edit', async () => {
        const v = await ask('Free daily limit', { fields: [{ name: 'n', label: 'Downloads per day', type: 'number', value: freeFlag.value }] });
        if (v) { await api('PUT', `config/${freeFlag.key}`, { value: Number(v.n), version: freeFlag.version }); toast('Saved'); await ctx.reload(); }
      }))));
  }
  const freeFlag = flags.items.find((f) => f.key === 'limits.free.daily');

  function select(u, scroll) {
    selected = u; history.replaceState(null, '', `#/users/${u.id}`);
    for (const r of list.querySelectorAll('[role=option]')) r.setAttribute('aria-selected', String(r.dataset.id === u.id));
    drawPanel(u);
    if (scroll && innerWidth < 768) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function drawList() {
    const rows = sort ? [...items].sort((a, b) => String(a[sort]).localeCompare(String(b[sort]))) : items;
    list.replaceChildren(...(rows.length ? rows.map((u) => {
      const pick = h('button', { type: 'button', class: 'pick grow', onclick: () => select(u, true) },
        h('span', { class: 'avatar' }, u.name[0]), h('span', { class: 'grow' }, h('div', {}, u.name),
          h('div', { class: 'muted' }, u.plan === 'premium' ? `Premium until ${new Date(u.premiumUntil).toLocaleDateString()}` : 'Free · daily limit applies')),
        pill(u.restricted ? 'Blocked' : u.plan === 'premium' ? 'Premium' : 'Free', u.restricted ? 'warn' : u.plan === 'premium' ? 'ok' : ''));
      const check = write && h('input', { type: 'checkbox', class: 'desk', 'aria-label': `Select ${u.name}`, checked: marked.has(u.id), onchange: (e) => { e.target.checked ? marked.add(u.id) : marked.delete(u.id); bulk.hidden = !marked.size; } });
      return h('div', { class: 'row', role: 'option', 'data-id': u.id, 'aria-selected': String(selected?.id === u.id) }, check, pick);
    }) : [h('div', { class: 'empty' }, 'No users match.')]));
    more.hidden = next === null;
  }
  async function load(reset) {
    const mine = ++run;
    const page = await ctx.get(`users?filter=${filter}&limit=25&q=${encodeURIComponent(q)}${!reset && next !== null ? `&cursor=${next}` : ''}`);
    if (mine !== run) return; // a newer search finished first
    items = reset ? page.items : [...items, ...page.items]; next = page.next;
    drawList();
  }
  list.addEventListener('keydown', (e) => {
    const picks = [...list.querySelectorAll('.pick')], i = picks.indexOf(document.activeElement);
    if (i < 0 || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault(); picks[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
  });
  const bulk = h('div', { class: 'grid2 desk', hidden: true }, [[true, 'Restrict selected'], [false, 'Unrestrict selected']].map(([restricted, label]) => btn(label, async () => {
    if (!(await ask(`${label} (${marked.size})?`, { danger: restricted }))) return;
    const results = await Promise.allSettled(items.filter((u) => marked.has(u.id)).map((u) => api('PATCH', `users/${u.id}`, { restricted, version: u.version })));
    const failed = results.filter((r) => r.status === 'rejected').length;
    toast(failed ? `${failed} could not be changed` : 'Saved', failed > 0); await ctx.reload();
  }, restricted ? 'warn' : '')));
  const seg = h('div', { class: 'seg' }, [['all', 'All', stats.users], ['premium', 'Premium', stats.premium], ['free', 'Free', stats.users - stats.premium], ['restricted', 'Blocked', stats.restricted]].map(([id, label, n]) =>
    h('button', { type: 'button', 'aria-pressed': String(id === filter), onclick: (e) => {
      filter = id; marked.clear(); bulk.hidden = true;
      for (const b of seg.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      load(true).catch((err) => toast(err.message, true));
    } }, label, h('span', {}, String(n)))));
  const search = h('input', { type: 'search', placeholder: 'Search by name or Telegram ID', 'aria-label': 'Search users', value: q });
  search.value = q;
  search.addEventListener('input', debounce(() => { q = search.value; load(true).catch((e) => e.name !== 'AbortError' && toast(e.message, true)); }));
  const sorter = h('div', { class: 'chips desk' }, [['name', 'Sort by name'], ['plan', 'Sort by plan']].map(([k, label]) =>
    h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: (e) => { sort = sort === k ? null : k; for (const c of sorter.children) c.setAttribute('aria-pressed', String(c === e.currentTarget && sort !== null)); drawList(); } }, label)));

  await load(true);
  const wanted = ctx.params[0];
  const first = wanted ? items.find((u) => u.id === wanted) || await ctx.get(`users/${wanted}`) : items[0];
  if (first) { selected = first; drawList(); drawPanel(first); }
  return [ctx.head('Users', `${stats.users} total`), h('div', { class: 'cols wide-left' }, h('div', { class: 'stack' }, seg, search, sorter, bulk, list, more), panel)];
}
