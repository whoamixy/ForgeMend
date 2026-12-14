import { h, btn, field, card, pill, select, toggle, ask, toast, when } from '../ui.js';
import { api } from '../api.js';

export async function config(ctx) {
  const { items } = await ctx.get('config');
  const write = ctx.can('config.write');
  const save = async (f, value) => { Object.assign(f, await api('PUT', `config/${f.key}`, { value, version: f.version })); toast('Saved. Apps pick it up within seconds.'); };

  function sections(f) {
    const rows = structuredClone(f.value), box = h('div');
    const draw = () => box.replaceChildren(...rows.map((s, i) => h('div', { class: 'row' }, h('span', { class: 'grow' }, s.title),
      btn('Up', () => { [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; draw(); }, '', { disabled: i === 0 || !write }),
      toggle(s.visible, `Show ${s.title}`, async (v) => { s.visible = v; }))));
    draw();
    return [box, write && btn('Save order', () => save(f, rows), 'primary')];
  }
  function control(f) {
    if (f.key === 'home.sections') return sections(f);
    if (f.type === 'boolean') return h('div', { class: 'row' }, h('span', { class: 'grow' }, f.value ? 'On' : 'Off'), write ? toggle(f.value, f.key, async (v) => { await save(f, v); await ctx.reload(); }) : '');
    const el = f.type === 'json' ? h('textarea', { class: 'code', rows: 4, 'aria-label': f.key }) : h('input', { type: f.type === 'number' ? 'number' : 'text', 'aria-label': f.key });
    el.value = f.type === 'json' ? JSON.stringify(f.value, null, 2) : f.value;
    el.disabled = !write;
    return [el, write && btn('Save', () => {
      if (f.type === 'number') { if (el.value === '') throw new Error('Enter a number'); return save(f, Number(el.value)); }
      if (f.type === 'json') { let v; try { v = JSON.parse(el.value); } catch { throw new Error('That is not valid JSON'); } return save(f, v); }
      return save(f, el.value);
    })];
  }
  const add = btn('Add', async () => {
    const v = await ask('New setting', { confirm: 'Create', fields: [{ name: 'key', label: 'Key, e.g. features.lyrics' }, { name: 'type', label: 'Type', options: ['boolean', 'string', 'number', 'json'] }, { name: 'def', label: 'Default (true, 5, text or JSON)', required: false }, { name: 'scope', label: 'Used by', options: ['both', 'app', 'bot'] }, { name: 'description', label: 'Description', required: false }] });
    if (!v) return;
    let value = v.def;
    if (v.type !== 'string') { try { value = JSON.parse(v.def); } catch { throw new Error('The default does not match the type'); } }
    await api('POST', 'config', { key: v.key, type: v.type, default: value, scope: v.scope, description: v.description });
    await ctx.reload();
  }, 'primary');
  const groups = [...new Set(items.map((f) => f.key.split('.')[0]))];
  return [ctx.head('Remote config', 'Controls the music app and the bot', write && add), h('div', { class: 'cols' }, groups.map((g) => card(g, items.filter((f) => f.key.startsWith(`${g}.`)).map((f) =>
    h('div', { class: 'stack' }, h('div', { class: 'wrap' }, h('b', { class: 'grow' }, f.key), pill(f.scope)), h('div', { class: 'muted' }, f.description), control(f))))))];
}

export async function admins(ctx) {
  if (!ctx.can('admins.read')) return [ctx.head('Admins and roles', 'Access and audit'), card(null, 'Only the Owner can manage admins.')];
  const d = await ctx.get('admins');
  const write = ctx.can('admins.write');
  const invite = btn('Invite', async () => {
    const v = await ask('Invite admin', { confirm: 'Add', fields: [{ name: 'id', label: 'Telegram ID', type: 'number' }, { name: 'name', label: 'Name' }, { name: 'role', label: 'Role', options: ['Admin', 'Support', 'Viewer', 'Owner'] }] });
    if (v) { await api('POST', 'admins', v); await ctx.reload(); }
  }, 'primary');
  const roles = Object.keys(d.roles), perms = d.roles.Owner;
  return [ctx.head('Admins and roles', 'Access and audit', write && invite),
    h('div', { class: 'cols' },
      card('Admins', d.items.map((a) => h('div', { class: 'row' }, h('span', { class: 'grow' }, a.name), pill(a.role, 'ok'), write && a.role !== 'Owner' && btn('Remove', async () => { if (await ask(`Remove ${a.name}?`, { expect: 'REMOVE', danger: true })) { await api('DELETE', `admins/${a.id}`); await ctx.reload(); } }, 'warn')))),
      card('Sessions', d.sessions.length ? d.sessions.map((s) => h('div', { class: 'row' }, h('span', { class: 'grow' }, `${s.name} · ${s.ip}`), s.current ? pill('This one', 'ok') : write && btn('Revoke', async () => { await api('DELETE', `sessions/${s.id}`); await ctx.reload(); }, 'warn'))) : h('span', { class: 'muted' }, 'No sessions listed.'))),
    card('Permissions', h('div', { class: 'scroll' }, h('table', {}, h('tr', {}, h('th', {}, 'Permission'), roles.map((r) => h('th', {}, r))), perms.map((p) => h('tr', {}, h('td', {}, p), roles.map((r) => h('td', {}, d.roles[r].includes(p) ? 'Yes' : '—')))))))];
}

export async function settings(ctx) {
  const s = await ctx.get('settings');
  const make = (key, label, type = 'text') => { const el = h('input', { type }); el.value = s[key]; return [key, el, field(label, el)]; };
  const fields = [make('brand', 'Brand name'), make('tagline', 'Tagline'), make('support', 'Support username'), make('privacyUpdated', 'Privacy "last updated"', 'date'), make('language', 'Default language code')];
  ctx.guard(() => fields.some(([k, el]) => el.value !== s[k]));
  return [ctx.head('Settings', 'Branding and defaults'), card(null, fields.map((f) => f[2]), ctx.can('settings.write') && btn('Save', async () => {
    Object.assign(s, await api('PUT', 'settings', { ...Object.fromEntries(fields.map(([k, el]) => [k, el.value])), version: s.version }));
    toast('Saved');
  }, 'primary'))];
}
