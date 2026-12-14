import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTelegramHtml, previewHtml, renderTemplate, classifyPath, checkBytes, zipEntries, validValue, resolveConfig } from '../core/validate.js';
import { can } from '../core/roles.js';
import { MemoryStore } from '../core/store.js';
import { runBroadcast } from '../core/broadcast.js';
import { createConfigClient } from '../client/config-client.js';

test('telegram html: accepts the allowed subset, rejects the rest', () => {
  assert.deepEqual(parseTelegramHtml('<b>Hi <i>{name}</i></b> <a href="https://t.me/x">go</a> a &lt; b').errors, []);
  for (const bad of ['<div>x</div>', '<b>x', '<b><i>x</b></i>', '<a href="javascript:alert(1)">x</a>', 'a < b', 'a & b', '<code><b>x</b></code>', '', 'x'.repeat(4097)])
    assert.ok(parseTelegramHtml(bad).errors.length, bad.slice(0, 40));
});
test('preview never emits raw input; template values are escaped', () => {
  const out = previewHtml('<img src=x onerror=alert(1)><b>{name}</b>', { name: '<script>' });
  assert.ok(!out.includes('<img') && !out.includes('<script'), out);
  assert.equal(renderTemplate('<b>{name}</b> {other}', { name: 'a<b' }), '<b>a&lt;b</b> {other}');
});
test('release path rule', () => {
  for (const p of ['../x', '/etc/passwd', 'a/../../b', '.env', 'content/.env', 'a\\b', 'C:/x']) assert.equal(classifyPath(p).ok, false, p);
  assert.equal(classifyPath('content/texts.json').cls, 'content');
  assert.equal(classifyPath('logo.png').cls, 'content');
  for (const p of ['src/bot/handlers.ts', 'package.json', 'content/x.js', 'assets/x.svg']) assert.equal(classifyPath(p).cls, 'code', p);
});
test('file bytes and zip-slip', () => {
  assert.ok(checkBytes('a.png', new Uint8Array([1, 2, 3, 4])));
  assert.ok(checkBytes('a.json', new TextEncoder().encode('{bad')));
  const zip = (name) => {
    const n = new TextEncoder().encode(name), cd = new Uint8Array(46 + n.length), end = new Uint8Array(22);
    new DataView(cd.buffer).setUint32(0, 0x02014b50, true); new DataView(cd.buffer).setUint16(28, n.length, true); cd.set(n, 46);
    const e = new DataView(end.buffer); e.setUint32(0, 0x06054b50, true); e.setUint16(10, 1, true); e.setUint32(16, 0, true);
    return new Uint8Array([...cd, ...end]);
  };
  assert.equal(zipEntries(zip('content/a.json'))[0].path, 'content/a.json');
  assert.throws(() => zipEntries(zip('../../evil.sh')), /Unsafe entry/);
});
test('permission matrix and config resolver', () => {
  assert.ok(can('Owner', 'admins.write')); assert.ok(!can('Admin', 'admins.write'));
  assert.ok(can('Support', 'users.write')); assert.ok(!can('Support', 'content.write'));
  assert.ok(!can('Viewer', 'users.write')); assert.ok(!can('Nobody', 'home.read'));
  assert.ok(!validValue('number', '1')); assert.ok(!validValue('boolean', 0));
  assert.deepEqual(resolveConfig([{ key: 'a', scope: 'bot', value: 1 }, { key: 'b', scope: 'both', value: null, default: 2 }], 'app'), { b: 2 });
});
test('broadcast: honours 429, counts blocked, resumes without double sending', async () => {
  const store = new MemoryStore({ broadcasts: [{ id: 'j', status: 'queued', recipients: ['1', '2', '3'], sent: 0, failed: 0, blocked: 0 }], deliveries: [{ id: 'j:1', state: 'sent' }] });
  const calls = [], sleeps = []; let limited = true;
  const job = await runBroadcast({ store, jobId: 'j', sleep: async (ms) => sleeps.push(ms), send: async (id) => {
    calls.push(id);
    if (id === '2' && limited) { limited = false; throw Object.assign(new Error('429'), { retryAfter: 3 }); }
    if (id === '3') throw Object.assign(new Error('403'), { blocked: true });
  } });
  assert.deepEqual(calls, ['2', '2', '3']); assert.ok(sleeps.includes(3000));
  assert.deepEqual([job.status, job.sent, job.blocked, job.failed], ['done', 1, 1, 0]);
});
test('config client keeps the last good value and uses ETag', async () => {
  let n = 0;
  const c = createConfigClient({ url: 'http://x', ttlMs: 0, fetchImpl: async (_u, o) => {
    n++;
    if (n === 1) return { status: 200, json: async () => ({ flags: { a: 1 } }), headers: { get: () => '"v1"' } };
    assert.equal(o.headers['If-None-Match'], '"v1"'); throw new Error('offline');
  } });
  assert.equal(await c.get('a', 0), 1); assert.equal(await c.get('a', 0), 1); assert.equal(await c.get('zz', 'd'), 'd');
});
