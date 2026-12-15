import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/server.js';
import { MemoryStore } from '../core/store.js';
import { demoSeed } from '../core/seed.js';

const sent = [];
const store = new MemoryStore(demoSeed());
const server = createServer({ password: 'test-password-1', store, adapters: { send: async (id, m) => sent.push([id, m.text]), sleep: async () => {}, rollback: async () => {} } });
let base, cookie, csrf;
const call = async (method, path, body, extra = {}) => {
  const r = await fetch(base + path, { method, headers: { cookie, 'x-csrf-token': csrf, ...extra }, body: body && JSON.stringify(body) });
  return { status: r.status, body: r.status === 304 ? null : await r.json(), headers: r.headers };
};
test.before(async () => {
  await new Promise((r) => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/admin/login`, { method: 'POST', body: JSON.stringify({ password: 'test-password-1' }) });
  cookie = r.headers.get('set-cookie').split(';')[0]; csrf = (await r.json()).csrf;
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
});
test.after(() => { server.closeAllConnections(); server.close(); });

test('every admin endpoint needs a session', async () => {
  for (const p of ['me', 'home', 'users', 'content', 'config', 'plans', 'payments', 'subscriptions', 'broadcasts', 'releases', 'workers', 'logs/errors', 'logs/audit', 'admins', 'settings']) {
    assert.equal((await fetch(`${base}/api/admin/${p}`)).status, 401, p);
    assert.equal((await call('GET', `/api/admin/${p}`)).status, 200, p);
  }
});
test('writes need the CSRF token', async () => {
  assert.equal((await call('PUT', '/api/admin/config/features.search', { value: false, version: 1 }, { 'x-csrf-token': 'no' })).status, 403);
});
test('a Viewer is denied writes on the server', async () => {
  const s = (await store.all('sessions'))[0];
  await store.patch('sessions', s.id, { role: 'Viewer' });
  for (const [m, p] of [['PATCH', 'users/100000001'], ['POST', 'config'], ['POST', 'broadcasts'], ['POST', 'releases'], ['PUT', 'settings'], ['GET', 'admins']])
    assert.equal((await call(m, `/api/admin/${p}`, m === 'GET' ? undefined : {})).status, 403, p);
  await store.patch('sessions', s.id, { role: 'Owner' });
});
test('two editors: the second save is a conflict', async () => {
  const body = { value: 'New <b>welcome</b>', version: 1 };
  assert.equal((await call('PUT', '/api/admin/content/text.welcome', body)).status, 200);
  assert.equal((await call('PUT', '/api/admin/content/text.welcome', body)).status, 409);
});
test('draft is private until published; publish and restore keep history', async () => {
  const pub = async () => (await call('GET', '/api/public/config?scope=bot')).body.content['text.welcome'];
  assert.match(await pub(), /Hi \{name\}/);
  assert.equal((await call('POST', '/api/admin/content/text.welcome/publish', { version: 2 })).status, 200);
  assert.equal(await pub(), 'New <b>welcome</b>');
  const r = await call('POST', '/api/admin/content/text.welcome/restore', { rev: 2, version: 3 });
  assert.match(r.body.draft, /Hi \{name\}/);
  assert.equal((await call('PUT', '/api/admin/content/text.help', { value: '<div>', version: 1 })).status, 400);
});
test('flags: toggle reaches the public endpoint, ETag gives 304, new flags need no code', async () => {
  const first = await call('GET', '/api/public/config?scope=app');
  assert.equal((await call('GET', '/api/public/config?scope=app', undefined, { 'if-none-match': first.headers.get('etag') })).status, 304);
  assert.equal((await call('PUT', '/api/admin/config/features.search', { value: false, version: 1 })).status, 200);
  assert.equal((await call('POST', '/api/admin/config', { key: 'features.lyrics', type: 'boolean', default: true, scope: 'app' })).status, 201);
  const f = (await call('GET', '/api/public/config?scope=app')).body.flags;
  assert.equal(f['features.search'], false); assert.equal(f['features.lyrics'], true);
});
test('broadcast and release are idempotent', async () => {
  const msg = { text: 'Hi', audience: 'all' }, key = { 'idempotency-key': 'k1' };
  const [a, b] = await Promise.all([call('POST', '/api/admin/broadcasts', msg, key), call('POST', '/api/admin/broadcasts', msg, key)]);
  assert.equal(a.body.id, b.body.id);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sent.filter((s) => s[1] === 'Hi').length, 3);
  const rel = { files: [{ path: 'texts.json', data: btoa('{}') }] };
  const [c, d] = await Promise.all([call('POST', '/api/admin/releases', rel, { 'idempotency-key': 'k2' }), call('POST', '/api/admin/releases', rel, { 'idempotency-key': 'k2' })]);
  assert.equal(c.body.id, d.body.id);
  assert.equal((await call('POST', '/api/admin/releases/r2/rollback', {})).status, 200);
  assert.equal((await call('POST', '/api/admin/releases', { files: [{ path: 'src/a.ts', data: btoa('x') }] })).status, 501);
  assert.equal((await call('POST', '/api/admin/releases', { files: [{ path: 'logo.png', data: btoa('not a png') }] })).status, 400);
});
test('users, plans, jobs, settings: happy path and validation', async () => {
  const u = '/api/admin/users/100000001';
  assert.equal((await call('POST', `${u}/premium`, { days: 30, version: 1 })).body.plan, 'premium');
  assert.equal((await call('PATCH', u, { restricted: true, version: 2 })).body.restricted, true);
  assert.equal((await call('PATCH', u, { customDailyLimit: -1, version: 3 })).status, 400);
  assert.equal((await call('GET', '/api/admin/users?filter=restricted')).body.total, 1);
  const page = (await call('GET', '/api/admin/users?limit=2')).body;
  assert.equal((await call('GET', `/api/admin/users?limit=2&cursor=${page.next}`)).body.items.length, 1);
  assert.equal((await call('POST', '/api/admin/plans', { name: 'Y', stars: 0 })).status, 400);
  assert.equal((await call('POST', '/api/admin/jobs/j2/retry', {})).status, 200);
  assert.equal((await call('POST', '/api/admin/jobs/clear-stuck', {})).status, 400);
  assert.equal((await call('POST', '/api/admin/workers/w2/restart', {})).status, 501);
  assert.equal((await call('DELETE', '/api/admin/admins/owner', {})).status, 409);
  assert.ok((await call('GET', '/api/admin/logs/audit')).body.total > 5);
});
test('static files cannot be escaped; login locks after 5 failures', async () => {
  for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/core/api.js', '/core/api.js']) assert.equal((await fetch(base + p)).status, 404, p);
  const bad = () => fetch(`${base}/api/admin/login`, { method: 'POST', body: '{"password":"x"}' }).then((r) => r.status);
  for (let i = 0; i < 5; i++) assert.equal(await bad(), 401);
  assert.equal(await bad(), 429);
});
