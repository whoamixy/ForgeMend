import { can, ROLES } from './roles.js';
import { parseTelegramHtml, classifyPath, checkBytes, zipEntries, validValue, resolveConfig, CONFIG_TYPES } from './validate.js';
import { runBroadcast } from './broadcast.js';

const ok = (body, status = 200) => ({ status, body });
const fail = (status, error) => ({ status, body: { error } });
const conflict = () => fail(409, 'Someone else changed this. Reload and try again.');
const str = (v, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function contentError(kind, v) {
  if (kind === 'text') return typeof v === 'string' ? parseTelegramHtml(v).errors[0] : 'Text expected';
  if (!Array.isArray(v) || v.length > 100) return 'A list is expected';
  if (kind === 'buttons') return v.every((b) => str(b.label, 64) && int(b.row, 1, 20) && ['callback', 'url', 'web_app', 'inline_query'].includes(b.type) && ['default', 'primary', 'success', 'danger'].includes(b.style)
    && (b.type === 'url' || b.type === 'web_app' ? /^https:\/\//.test(b.value) : typeof b.value === 'string' && new TextEncoder().encode(b.value).length <= 64)) ? null : 'Each button needs a label, a row, and a valid value (links must start with https://)';
  if (kind === 'emoji') return v.every((e) => str(e.name, 64) && /^\d*$/.test(e.id) && str(e.fallback, 16)) && new Set(v.map((e) => e.name)).size === v.length ? null : 'Each emoji needs a unique name, a numeric ID (or empty) and a fallback';
  if (kind === 'quality') return v.every((q) => str(q.service, 64) && str(q.id, 32) && str(q.label, 64) && typeof q.enabled === 'boolean') ? null : 'Each quality option needs a service, ID and label';
  return 'Unknown content kind';
}

/** adapters connect real systems. Each is optional; a missing one is reported honestly to the caller. */
export function createApi({ store, adapters = {}, now = () => Date.now() }) {
  const routes = [];
  const on = (method, path, perm, fn) => routes.push({ method, parts: path.split('/'), perm, fn });
  const uid = () => globalThis.crypto.randomUUID();
  let lastSeq = 0;
  const seq = () => (lastSeq = Math.max(now(), lastSeq + 1));
  const audit = (ctx, action, target, before = null, after = null) => {
    const id = uid();
    return store.insertIfAbsent('audit', id, { id, seq: seq(), at: new Date(now()).toISOString(), who: ctx.session.name, ip: ctx.ip, action, target, before, after });
  };
  const paging = (ctx) => ({ cursor: ctx.query.cursor ? Number(ctx.query.cursor) : null, limit: Math.min(Math.max(Number(ctx.query.limit) || 25, 1), 100), q: ctx.query.q || '' });
  /** Shared versioned write: CAS + audit. */
  async function save(ctx, coll, id, changes, action) {
    const before = await store.get(coll, id);
    if (!before) return fail(404, 'Not found');
    const after = await store.update(coll, id, ctx.body.version, changes);
    if (!after) return conflict();
    await audit(ctx, action, `${coll}/${id}`, before, after);
    return ok(after);
  }

  on('GET', 'me', 'home.read', async (c) => ok({ name: c.session.name, role: c.session.role, permissions: ROLES[c.session.role], demo: Boolean(adapters.demo) }));
  on('GET', 'home', 'home.read', async () => {
    if (adapters.homeStats) return ok(await adapters.homeStats()); // use SQL COUNTs in production
    const [users, jobs, workers, [stats]] = await Promise.all([store.all('users'), store.all('jobs'), store.all('workers'), store.all('stats')]);
    const since = (days) => users.filter((u) => now() - Date.parse(u.lastActive) < days * 86400000).length;
    const count = (s) => jobs.filter((j) => j.status === s).length;
    return ok({ ...stats, users: users.length, activeNow: since(5 / 1440), active24h: since(1), active7d: since(7),
      premium: users.filter((u) => u.plan === 'premium').length, restricted: users.filter((u) => u.restricted).length,
      done: count('done'), failed: count('failed'), active: count('active'), queued: count('queued'),
      workersAlive: workers.filter((w) => w.alive).length, workersTotal: workers.length, botOnline: adapters.botStatus ? await adapters.botStatus() : null });
  });

  on('GET', 'users', 'users.read', async (c) => {
    const where = { premium: { plan: 'premium' }, free: { plan: 'free' }, restricted: { restricted: true } }[c.query.filter] || {};
    return ok(await store.page('users', { ...paging(c), where, fields: ['name', 'telegramId'] }));
  });
  on('GET', 'users/:id', 'users.read', async (c) => { const u = await store.get('users', c.params.id); return u ? ok(u) : fail(404, 'User not found'); });
  on('PATCH', 'users/:id', 'users.write', async (c) => {
    const { restricted, customDailyLimit } = c.body, changes = {};
    if (restricted !== undefined) { if (typeof restricted !== 'boolean') return fail(400, 'restricted must be true or false'); changes.restricted = restricted; }
    if (customDailyLimit !== undefined) { if (customDailyLimit !== null && !int(customDailyLimit, 0, 100000)) return fail(400, 'Limit must be 0 to 100000'); changes.customDailyLimit = customDailyLimit; }
    return save(c, 'users', c.params.id, changes, 'user.update');
  });
  on('POST', 'users/:id/premium', 'users.write', async (c) => {
    if (!int(c.body.days, 0, 3650)) return fail(400, 'Days must be 0 (revoke) to 3650');
    const u = await store.get('users', c.params.id);
    if (!u) return fail(404, 'User not found');
    const from = Math.max(now(), Date.parse(u.premiumUntil) || 0);
    return save(c, 'users', u.id, c.body.days ? { plan: 'premium', premiumUntil: new Date(from + c.body.days * 86400000).toISOString() } : { plan: 'free', premiumUntil: null }, c.body.days ? 'premium.grant' : 'premium.revoke');
  });
  on('POST', 'users/:id/message', 'users.write', async (c) => {
    if (!str(c.body.text, 4096) || parseTelegramHtml(c.body.text).errors.length) return fail(400, 'Write a valid message');
    if (!adapters.send) return fail(501, 'Bot sending is not connected yet');
    await adapters.send(c.params.id, { text: c.body.text });
    await audit(c, 'user.message', `users/${c.params.id}`, null, { text: c.body.text });
    return ok({ sent: true });
  });

  on('GET', 'content', 'content.read', async () => ok({ items: await store.all('content') }));
  on('PUT', 'content/:id', 'content.write', async (c) => {
    const d = await store.get('content', c.params.id);
    if (!d) return fail(404, 'Not found');
    const error = contentError(d.kind, c.body.value);
    return error ? fail(400, error) : save(c, 'content', d.id, { draft: c.body.value }, 'content.draft');
  });
  on('POST', 'content/:id/publish', 'content.write', async (c) => {
    const d = await store.get('content', c.params.id);
    if (!d) return fail(404, 'Not found');
    if (d.version !== c.body.version) return conflict();
    const error = contentError(d.kind, d.draft);
    if (error) return fail(400, error);
    const history = [{ rev: d.version, value: d.published, at: new Date(now()).toISOString(), who: c.session.name }, ...d.history].slice(0, 20);
    const res = await save(c, 'content', d.id, { published: d.draft, history }, 'content.publish');
    if (res.status === 200) await adapters.onPublish?.(res.body);
    return res;
  });
  on('POST', 'content/:id/restore', 'content.write', async (c) => {
    const d = await store.get('content', c.params.id);
    const h = d?.history.find((x) => x.rev === c.body.rev);
    return h ? save(c, 'content', d.id, { draft: h.value }, 'content.restore') : fail(404, 'That version is gone');
  });

  on('GET', 'config', 'config.read', async () => ok({ items: await store.all('config') }));
  on('POST', 'config', 'config.write', async (c) => {
    const { key, type, description = '', scope } = c.body, value = c.body.default;
    if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(key || '') || key.length > 80) return fail(400, 'Key must look like "features.lyrics"');
    if (!CONFIG_TYPES.includes(type) || !validValue(type, value) || !['bot', 'app', 'both'].includes(scope) || String(description).length > 200) return fail(400, 'Check the type, default value and scope');
    const row = { id: key, key, type, default: value, value, description, scope, version: 1 };
    if (!(await store.insertIfAbsent('config', key, row))) return fail(409, 'That key already exists');
    await audit(c, 'config.create', `config/${key}`, null, row);
    return ok(row, 201);
  });
  on('PUT', 'config/:id', 'config.write', async (c) => {
    const f = await store.get('config', c.params.id);
    if (!f) return fail(404, 'Not found');
    return validValue(f.type, c.body.value) ? save(c, 'config', f.id, { value: c.body.value }, 'config.update') : fail(400, `Value must be a ${f.type}`);
  });

  const planFields = (b) => str(b.name, 80) && int(b.stars, 1, 100000) && int(b.days, 1, 3650) && typeof b.perks === 'string' && b.perks.length <= 500 && typeof b.active === 'boolean'
    ? { name: b.name, stars: b.stars, days: b.days, perks: b.perks, active: b.active } : null;
  on('GET', 'plans', 'plans.read', async () => ok({ items: await store.all('plans') }));
  on('POST', 'plans', 'plans.write', async (c) => {
    const f = planFields(c.body); if (!f) return fail(400, 'Name, price in Stars and days are required');
    const row = { id: uid(), ...f, version: 1 };
    await store.insertIfAbsent('plans', row.id, row); await audit(c, 'plan.create', `plans/${row.id}`, null, row);
    return ok(row, 201);
  });
  on('PUT', 'plans/:id', 'plans.write', async (c) => { const f = planFields(c.body); return f ? save(c, 'plans', c.params.id, f, 'plan.update') : fail(400, 'Name, price in Stars and days are required'); });
  on('DELETE', 'plans/:id', 'plans.write', async (c) => {
    const before = await store.get('plans', c.params.id);
    if (!before) return fail(404, 'Not found');
    await store.remove('plans', before.id); await audit(c, 'plan.delete', `plans/${before.id}`, before);
    return ok({ deleted: true });
  });
  on('GET', 'payments', 'payments.read', async (c) => ok(await store.page('payments', { ...paging(c), where: c.query.status ? { status: c.query.status } : {}, fields: ['userId', 'chargeId'] })));
  on('GET', 'subscriptions', 'payments.read', async () => ok({ items: (await store.page('users', { where: { plan: 'premium' }, limit: 100 })).items }));

  const audience = async (name) => adapters.audience ? adapters.audience(name) : (await store.all('users')).filter((u) => !u.restricted && (name === 'all' || u.plan === name)).map((u) => u.id);
  const message = (b) => {
    if (!str(b.text, 4096) || parseTelegramHtml(b.text).errors.length) return null;
    if (b.image && !/^https:\/\/\S+$/.test(b.image)) return null;
    if (b.image && parseTelegramHtml(b.text).length > 1024) return null;
    if (b.button && !(str(b.button.label, 64) && /^https:\/\//.test(b.button.url))) return null;
    return { text: b.text, image: b.image || null, button: b.button || null };
  };
  const start = (id) => adapters.send && runBroadcast({ store, jobId: id, send: adapters.send, sleep: adapters.sleep }).catch((e) => adapters.onError?.(e));
  on('GET', 'broadcasts', 'broadcast.read', async () => {
    const counts = Object.fromEntries(await Promise.all(['all', 'premium', 'free'].map(async (a) => [a, (await audience(a)).length])));
    const items = (await store.all('broadcasts')).sort((a, b) => b.seq - a.seq).slice(0, 20).map(({ recipients, ...j }) => ({ ...j, total: recipients.length }));
    return ok({ items, counts });
  });
  on('POST', 'broadcasts/test', 'broadcast.write', async (c) => {
    const m = message(c.body); if (!m) return fail(400, 'Check the message, image link (https) and button. Captions allow 1024 characters.');
    if (!adapters.send) return fail(501, 'Bot sending is not connected yet');
    await adapters.send(c.session.telegramId || c.session.adminId, m);
    return ok({ sent: true });
  });
  on('POST', 'broadcasts', 'broadcast.write', async (c) => {
    const m = message(c.body); if (!m) return fail(400, 'Check the message, image link (https) and button. Captions allow 1024 characters.');
    if (!['all', 'premium', 'free'].includes(c.body.audience)) return fail(400, 'Choose an audience');
    const at = c.body.scheduleAt ? Date.parse(c.body.scheduleAt) : null;
    if (at !== null && !(at > now())) return fail(400, 'Schedule a time in the future');
    const recipients = await audience(c.body.audience);
    if (!recipients.length) return fail(400, 'Nobody is in this audience');
    const job = { id: uid(), seq: seq(), ...m, audience: c.body.audience, recipients, status: at ? 'scheduled' : 'queued', scheduleAt: at && new Date(at).toISOString(), sent: 0, failed: 0, blocked: 0 };
    await store.insertIfAbsent('broadcasts', job.id, job);
    await audit(c, 'broadcast.create', `broadcasts/${job.id}`, null, { ...m, audience: job.audience, count: recipients.length });
    if (!at) start(job.id);
    return ok({ id: job.id, total: recipients.length }, 202);
  });
  on('POST', 'broadcasts/:id/cancel', 'broadcast.write', async (c) => {
    const j = await store.get('broadcasts', c.params.id);
    if (!j || ['done', 'cancelled'].includes(j.status)) return fail(409, 'This broadcast can no longer be cancelled');
    await store.patch('broadcasts', j.id, { status: 'cancelled' }); await audit(c, 'broadcast.cancel', `broadcasts/${j.id}`);
    return ok({ cancelled: true });
  });

  on('GET', 'releases', 'releases.read', async () => ok({ items: (await store.all('releases')).sort((a, b) => b.seq - a.seq), github: Boolean(adapters.createRelease) }));
  on('POST', 'releases', 'releases.write', async (c) => {
    const files = c.body.files;
    if (!Array.isArray(files) || !files.length || files.length > 100) return fail(400, 'Add 1 to 100 files');
    const meta = [];
    for (const f of files) {
      const r = classifyPath(f?.path); if (!r.ok) return fail(400, `${String(f?.path)}: ${r.error}`);
      let bytes;
      try { bytes = Uint8Array.from(atob(f.data), (ch) => ch.charCodeAt(0)); } catch { return fail(400, `${f.path}: file content is missing`); }
      const error = checkBytes(f.path, bytes); if (error) return fail(400, `${f.path}: ${error}`);
      let cls = r.cls;
      if (/\.zip$/i.test(f.path)) {
        try { cls = zipEntries(bytes).every((e) => classifyPath(e.path).cls === 'content') ? 'content' : 'code'; }
        catch (e) { return fail(400, `${f.path}: ${e.message}`); }
      }
      meta.push({ path: f.path, size: bytes.length, cls });
    }
    if (meta.some((f) => f.cls === 'code') && !adapters.supportsCode) return fail(501, 'Code files need the GitHub connection, which is not set up yet');
    const all = await store.all('releases');
    const row = { id: uid(), seq: seq(), name: `Release ${all.length + 1}`, author: c.session.name, at: new Date(now()).toISOString(), files: meta, status: 'recorded' };
    if (adapters.createRelease) Object.assign(row, await adapters.createRelease(row, files));
    if (row.status === 'live') for (const r of all) if (r.status === 'live') await store.patch('releases', r.id, { status: 'superseded' });
    await store.insertIfAbsent('releases', row.id, row); await audit(c, 'release.create', `releases/${row.id}`, null, row);
    return ok(row, 201);
  });
  on('POST', 'releases/:id/rollback', 'releases.write', async (c) => {
    const target = await store.get('releases', c.params.id);
    if (!target) return fail(404, 'Not found');
    if (target.status === 'live') return fail(409, 'That release is already live');
    if (!adapters.rollback) return fail(501, 'Roll back is not connected yet');
    await adapters.rollback(target);
    for (const r of await store.all('releases')) if (r.status === 'live') await store.patch('releases', r.id, { status: 'rolled back' });
    await store.patch('releases', target.id, { status: 'live' }); await audit(c, 'release.rollback', `releases/${target.id}`);
    return ok({ live: target.id });
  });

  on('GET', 'workers', 'workers.read', async () => ok({ workers: await store.all('workers'), jobs: (await store.page('jobs', { limit: 50 })).items }));
  on('POST', 'workers/:id/restart', 'workers.write', async (c) => {
    if (!adapters.restartWorker) return fail(501, 'Worker restart is not connected yet');
    await adapters.restartWorker(c.params.id); await audit(c, 'worker.restart', `workers/${c.params.id}`);
    return ok({ restarting: true });
  });
  on('POST', 'jobs/:id/retry', 'workers.write', async (c) => {
    const j = await store.get('jobs', c.params.id);
    if (j?.status !== 'failed') return fail(409, 'Only failed jobs can be retried');
    await store.patch('jobs', j.id, { status: 'queued', error: null }); await adapters.enqueue?.(j); await audit(c, 'job.retry', `jobs/${j.id}`);
    return ok({ queued: true });
  });
  on('POST', 'jobs/clear-stuck', 'workers.write', async (c) => {
    if (c.body.confirm !== 'CLEAR') return fail(400, 'Type CLEAR to confirm');
    const stuck = (await store.all('jobs')).filter((j) => j.status === 'active' && now() - Date.parse(j.at) > 15 * 60000);
    for (const j of stuck) await store.patch('jobs', j.id, { status: 'failed', error: 'Cleared as stuck' });
    await audit(c, 'job.clear_stuck', 'jobs', null, { count: stuck.length });
    return ok({ cleared: stuck.length });
  });

  on('GET', 'logs/errors', 'logs.read', async (c) => ok(await store.page('errors', { ...paging(c), fields: ['source', 'message'] })));
  on('GET', 'logs/audit', 'logs.read', async (c) => ok(await store.page('audit', { ...paging(c), fields: ['who', 'action', 'target'] })));

  on('GET', 'admins', 'admins.read', async (c) => ok({ items: await store.all('admins'), sessions: (await store.all('sessions')).map(({ token, csrf, ...s }) => ({ ...s, current: s.id === c.session.id })), roles: ROLES }));
  on('POST', 'admins', 'admins.write', async (c) => {
    if (!/^\d{5,20}$/.test(c.body.id || '') || !str(c.body.name, 80) || !ROLES[c.body.role]) return fail(400, 'Telegram ID, name and role are required');
    const row = { id: c.body.id, name: c.body.name, role: c.body.role, version: 1 };
    if (!(await store.insertIfAbsent('admins', row.id, row))) return fail(409, 'Already an admin');
    await audit(c, 'admin.invite', `admins/${row.id}`, null, row);
    return ok(row, 201);
  });
  on('DELETE', 'admins/:id', 'admins.write', async (c) => {
    const a = await store.get('admins', c.params.id);
    if (!a) return fail(404, 'Not found');
    if (a.id === c.session.adminId || (a.role === 'Owner' && (await store.all('admins')).filter((x) => x.role === 'Owner').length < 2)) return fail(409, 'You cannot remove yourself or the last Owner');
    await store.remove('admins', a.id);
    for (const s of await store.all('sessions')) if (s.adminId === a.id) await store.remove('sessions', s.id);
    await audit(c, 'admin.remove', `admins/${a.id}`, a);
    return ok({ removed: true });
  });
  on('DELETE', 'sessions/:id', 'admins.write', async (c) => { await store.remove('sessions', c.params.id); await audit(c, 'session.revoke', 'session'); return ok({ revoked: true }); });

  on('GET', 'settings', 'settings.read', async () => ok(await store.get('settings', 'main')));
  on('PUT', 'settings', 'settings.write', async (c) => {
    const { brand, tagline, support, privacyUpdated, language } = c.body;
    if (!str(brand, 40) || typeof tagline !== 'string' || tagline.length > 120 || !/^(@?[A-Za-z0-9_]{5,32})?$/.test(support) || !/^\d{4}-\d{2}-\d{2}$/.test(privacyUpdated) || !/^[a-z]{2}$/.test(language)) return fail(400, 'Check the brand, username, date and language code');
    const res = await save(c, 'settings', 'main', { brand, tagline, support, privacyUpdated, language }, 'settings.update');
    if (res.status === 200) await adapters.onSettings?.(res.body);
    return res;
  });

  /** The single entry point. The host authenticates and passes the session. */
  async function handle({ method, path, query = {}, body = {}, session, ip = '', idempotencyKey }) {
    const parts = path.split('/');
    for (const r of routes) {
      if (r.method !== method || r.parts.length !== parts.length) continue;
      const params = {};
      if (!r.parts.every((p, i) => (p[0] === ':' ? (params[p.slice(1)] = parts[i]) : p === parts[i]))) continue;
      if (!session) return fail(401, 'Please sign in');
      if (!can(session.role, r.perm)) return fail(403, 'Your role cannot do this');
      const ctx = { params, query, body: body && typeof body === 'object' ? body : {}, session, ip };
      const run = () => r.fn(ctx);
      return idempotencyKey && method === 'POST' ? store.once(`${session.adminId}:${path}:${idempotencyKey}`, JSON.stringify(ctx.body), run) : run();
    }
    return fail(404, 'Not found');
  }
  async function publicConfig(scope) {
    const [rows, content, [settings]] = await Promise.all([store.all('config'), store.all('content'), store.all('settings')]);
    if (!['app', 'bot'].includes(scope)) return fail(400, 'scope must be app or bot');
    return ok({ flags: resolveConfig(rows, scope), content: Object.fromEntries(content.map((d) => [d.id, d.published])), brand: settings.brand });
  }
  /** Call on an interval and once at startup: fires due broadcasts and resumes interrupted ones. */
  async function tick() {
    for (const j of await store.all('broadcasts')) {
      if (j.status === 'scheduled' && Date.parse(j.scheduleAt) <= now()) { await store.patch('broadcasts', j.id, { status: 'queued' }); await start(j.id); }
    }
  }
  async function resume() { for (const j of await store.all('broadcasts')) if (['queued', 'sending'].includes(j.status)) await start(j.id); }
  return { handle, publicConfig, tick, resume };
}
