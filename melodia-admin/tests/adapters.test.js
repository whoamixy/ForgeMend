// Adapter tests. The adapters talk to external systems (Telegram, GitHub, the bot's /health), so we inject
// a fake fetchImpl and assert the requests/responses are shaped correctly. No network is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdapters } from '../server/adapters.js';

const jsonResp = (status, body) => ({ status, ok: status < 400, json: async () => body, headers: { get: () => null } });

test('send posts to Telegram with HTML parse_mode and maps 429/403', async () => {
  const saved = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = 'test-token';
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return jsonResp(200, { ok: true }); };
  const a = createAdapters({ fetchImpl });
  await a.send('123', { text: 'Hi <b>there</b>', button: { label: 'Open', url: 'https://x.test' } });
  const sent = JSON.parse(calls[0].opts.body);
  assert.match(calls[0].url, /\/bot\/.+\/sendMessage$/); assert.equal(sent.parse_mode, 'HTML');
  assert.equal(sent.reply_markup.inline_keyboard[0][0].url, 'https://x.test');

  const a429 = createAdapters({ fetchImpl: async () => jsonResp(429, { parameters: { retry_after: 7 } }) });
  await assert.rejects(() => a429.send('1', { text: 'x' }), (e) => e.retryAfter === 7);
  const a403 = createAdapters({ fetchImpl: async () => jsonResp(403, {}) });
  await assert.rejects(() => a403.send('1', { text: 'x' }), (e) => e.blocked === true);

  // missing token => blocked (token is read lazily at call time)
  delete process.env.BOT_TOKEN;
  const noToken = createAdapters({ fetchImpl });
  await assert.rejects(() => noToken.send('1', { text: 'x' }), (e) => e.blocked === true);
  if (saved) process.env.BOT_TOKEN = saved; else delete process.env.BOT_TOKEN;
});

test('createRelease: content-only is recorded; code goes through a GitHub branch + PR', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : undefined });
    // Match any /git/ref/heads/<branch> URL. In CI, GITHUB_REF is the full ref
    // (e.g. refs/heads/fix/ci-workflow-main-yml), so the branch segment is not "main".
    if (/\/git\/ref\/heads\//.test(url)) return jsonResp(200, { object: { sha: 'BASESHA' } });
    if (url.endsWith('/git/refs')) return jsonResp(201, {});
    if (url.endsWith('/contents/LICENSE')) return jsonResp(404, {});
    if (url.endsWith('/pulls') && opts.method === 'POST') return jsonResp(201, { html_url: 'https://github.com/pr/1', number: 7 });
    return jsonResp(200, {});
  };
  const content = createAdapters({ fetchImpl });
  const rec = await content.createRelease({ id: 'r1', name: 'Release 1' }, [{ path: 'texts.json', cls: 'content', data: 'e30=' }]);
  assert.equal(rec.status, 'recorded');

  process.env.GITHUB_TOKEN = 'ghp_test'; process.env.GITHUB_REPO = 'owner/repo';
  const code = createAdapters({ fetchImpl });
  assert.equal(code.supportsCode, true);
  const out = await code.createRelease({ id: 'r2', name: 'Release 2' }, [{ path: 'LICENSE', cls: 'code', data: 'b29r' }]);
  assert.equal(out.status, 'pending');
  assert.equal(out.pull_number, 7);
  const branchCalls = calls.filter((c) => c.url.endsWith('/git/refs') && c.method === 'POST');
  assert.ok(branchCalls.length >= 1);
  const prCall = calls.find((c) => c.url.endsWith('/pulls'));
  assert.equal(prCall.body.head, 'admin/release-r2');
  delete process.env.GITHUB_TOKEN; delete process.env.GITHUB_REPO;
});

test('onPublish/onSettings resolve; botStatus reflects /health', async () => {
  const a = createAdapters({ fetchImpl: async () => jsonResp(200, {}) });
  await a.onPublish({ id: 'text.welcome', published: 'x' });
  await a.onSettings({ brand: 'ForgeMend' });
  const up = createAdapters({ fetchImpl: async () => jsonResp(200, { status: 'ok' }) });
  assert.equal(await up.botStatus(), true);
  const down = createAdapters({ fetchImpl: async () => { throw new Error('conn'); } });
  assert.equal(await down.botStatus(), null);
});
