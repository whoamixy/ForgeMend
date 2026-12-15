// Contract tests for the persistent JsonStore. Mirrors the in-memory MemoryStore behaviour the API relies on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '../db/store-json.js';

const tmp = () => join(mkdtempSync(join(tmpdir(), 'store-')), 'melodia_admin.json');

test('empty store initializes and persists a readable file', async () => {
  const file = tmp();
  const a = await new JsonStore(file).init();
  await a.insertIfAbsent('users', '1', { id: '1', seq: 1, version: 1 });
  const b = await new JsonStore(file).init(); // reopen from disk
  assert.equal((await b.get('users', '1')).id, '1');
  rmSync(file, { recursive: true, force: true });
});

test('page does keyset pagination newest-first on seq', async () => {
  const file = tmp();
  const s = await new JsonStore(file).init();
  for (let i = 1; i <= 5; i++) await s.insertIfAbsent('users', String(i), { id: String(i), seq: i, name: `u${i}`, version: 1 });
  const p1 = await s.page('users', { limit: 2 });
  assert.deepEqual(p1.items.map((r) => r.seq), [5, 4]);
  assert.equal(p1.next, 4); // keyset cursor = seq of the last returned item
  const p2 = await s.page('users', { limit: 2, cursor: p1.next });
  assert.deepEqual(p2.items.map((r) => r.seq), [3, 2]);
  assert.equal(p2.total, 5);
  rmSync(file, { recursive: true, force: true });
});

test('page filters by where and q over fields', async () => {
  const file = tmp();
  const s = await new JsonStore(file).init();
  await s.insertIfAbsent('users', '1', { id: '1', seq: 1, plan: 'premium', name: 'Ann', version: 1 });
  await s.insertIfAbsent('users', '2', { id: '2', seq: 2, plan: 'free', name: 'Bob', version: 1 });
  const prem = await s.page('users', { where: { plan: 'premium' } });
  assert.equal(prem.total, 1);
  const q = await s.page('users', { q: 'bob', fields: ['name'] });
  assert.equal(q.total, 1);
  rmSync(file, { recursive: true, force: true });
});

test('insertIfAbsent is atomic; update is a version CAS; patch/remove/increment work', async () => {
  const file = tmp();
  const s = await new JsonStore(file).init();
  assert.equal(await s.insertIfAbsent('content', 'x', { id: 'x', seq: 1, version: 1 }), true);
  assert.equal(await s.insertIfAbsent('content', 'x', { id: 'x', seq: 1, version: 1 }), false);
  const ok = await s.update('content', 'x', 1, { published: 'hi' }); // version 1 is current -> succeeds
  assert.equal(ok.published, 'hi');
  assert.equal(ok.version, 2);
  assert.equal(await s.update('content', 'x', 1, { published: 'again' }), null); // stale version -> conflict
  await s.patch('content', 'x', { seq: 9 });
  assert.equal((await s.get('content', 'x')).seq, 9);
  await s.increment('users', 'missing', 'hits'); // no-op, no throw
  assert.equal(await s.remove('content', 'x'), true);
  assert.equal(await s.get('content', 'x'), undefined);
  rmSync(file, { recursive: true, force: true });
});

test('once runs work once; a different fingerprint is rejected', async () => {
  const file = tmp();
  const s = await new JsonStore(file).init();
  let calls = 0;
  const work = async () => { calls++; return { status: 200, body: { ok: true } }; };
  const r1 = await s.once('k', 'fp1', work);
  const r2 = await s.once('k', 'fp1', work);
  assert.equal(calls, 1);
  assert.deepEqual(r1, r2);
  const bad = await s.once('k', 'fp2', work);
  assert.equal(bad.status, 422);
  // failures are not remembered
  const fail = await s.once('f', 'fp', async () => ({ status: 500, body: {} }));
  assert.equal(fail.status, 500);
  const retry = await s.once('f', 'fp', async () => ({ status: 200, body: { ok: 2 } }));
  assert.equal(retry.body.ok, 2);
  rmSync(file, { recursive: true, force: true });
});
