// Boots the real integration server (persistent store + real-repo seed + adapters) and proves the public
// config endpoint — the exact endpoint the Python bot polls via services/admin_config.py — reflects the
// seeded ForgeMend values and updates when an admin toggles a flag. This is the end-to-end "publish changes
// the real app" check from the AGENT.md acceptance criteria, at the HTTP boundary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIntegrationServer } from '../server/integration.js';

const PASS = 'test-password-1';
let server, base;

test.before(async () => {
  process.env.MELODIA_ADMIN_DATA = mkdtempSync(join(tmpdir(), 'admin-')); // fresh dir => seeds real repo values
  process.env.ADMIN_PASSWORD = PASS;
  server = await createIntegrationServer({ password: PASS });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server?.closeAllConnections(); server?.close(); if (process.env.MELODIA_ADMIN_DATA) rmSync(process.env.MELODIA_ADMIN_DATA, { recursive: true, force: true }); delete process.env.MELODIA_ADMIN_DATA; });

const login = async () => {
  const r = await fetch(`${base}/api/admin/login`, { method: 'POST', body: JSON.stringify({ password: PASS }) });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const csrf = (await r.json()).csrf;
  return { cookie, csrf };
};

test('public config exposes the seeded ForgeMend values (no auth required)', async () => {
  const r = await fetch(`${base}/api/public/config?scope=app`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.flags['features.apk_build'], true);
  assert.match(body.content['text.welcome'], /\{brand\}/); // seeded template renders brand at send time
  assert.equal(body.brand, 'ForgeMend');
});

test('admin endpoints require a session, and writes require the CSRF token', async () => {
  assert.equal((await fetch(`${base}/api/admin/me`)).status, 401);
  const { cookie, csrf } = await login();
  const noCsrf = await fetch(`${base}/api/admin/config/features.apk_build`, { method: 'PUT', headers: { cookie }, body: JSON.stringify({ value: false, version: 1 }) });
  assert.equal(noCsrf.status, 403);
  const withCsrf = await fetch(`${base}/api/admin/config/features.apk_build`, { method: 'PUT', headers: { cookie, 'x-csrf-token': csrf }, body: JSON.stringify({ value: false, version: 1 }) });
  assert.equal(withCsrf.status, 200);
});

test('toggling a flag changes the public endpoint the bot reads', async () => {
  const before = await (await fetch(`${base}/api/public/config?scope=app`)).json();
  assert.equal(before.flags['features.apk_build'], false); // flipped by the previous test
  // flip it back via the API
  const { cookie, csrf } = await login();
  await fetch(`${base}/api/admin/config/features.apk_build`, { method: 'PUT', headers: { cookie, 'x-csrf-token': csrf }, body: JSON.stringify({ value: true, version: 2 }) });
  const after = await (await fetch(`${base}/api/public/config?scope=app`)).json();
  assert.equal(after.flags['features.apk_build'], true);
});
