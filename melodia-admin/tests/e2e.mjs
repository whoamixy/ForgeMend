import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createServer } from '../server/server.js';
import { MemoryStore } from '../core/store.js';
import { demoSeed } from '../core/seed.js';
import { demoAdapters } from '../core/demo.js';
const { chromium } = createRequire(import.meta.url)('playwright');

const store = new MemoryStore(demoSeed());
const server = createServer({ password: 'e2e-password', store, adapters: demoAdapters(store) });
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const shots = process.env.SHOTS; if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch();
const problems = [];
let passed = 0;
const check = async (name, fn) => { try { await fn(); passed++; console.log('ok  ', name); } catch (e) { problems.push(name); console.log('FAIL', name, e.message.split('\n')[0]); } };
const open = async (viewport, extra = {}) => {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce', ...extra });
  await ctx.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(base);
  await page.fill('input[type=password]', 'e2e-password'); await page.click('text=Sign in >> nth=-1');
  await page.waitForSelector('h1:has-text("Control room")');
  return page;
};
const go = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForFunction(() => document.querySelector('.view h1') && !document.querySelector('.skeleton')); };
const ROUTES = ['home', 'users', 'content/texts', 'content/buttons', 'content/emoji', 'content/quality', 'updates', 'more', 'broadcast', 'plans', 'payments', 'payments/subscriptions', 'workers', 'logs', 'logs/audit', 'config', 'admins', 'settings'];

for (const [label, viewport, extra] of [['360', { width: 360, height: 780 }], ['390', { width: 390, height: 844 }], ['768', { width: 768, height: 1000 }], ['phone-desktop-site-980', { width: 980, height: 1900 }], ['1024', { width: 1024, height: 800 }], ['1280', { width: 1280, height: 850 }], ['1440', { width: 1440, height: 900 }]]) {
  const page = await open(viewport, extra);
  await check(`${label}px: ${ROUTES.length} screens render, no sideways scroll, nav reachable`, async () => {
    for (const r of ROUTES) {
      await go(page, `#/${r}`);
      const info = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, error: document.querySelector('.view [role=alert].empty')?.textContent,
        nav: [...document.querySelectorAll(innerWidth < 768 ? '.tabs a' : '.side a')].filter((a) => { const b = a.getBoundingClientRect(); return b.width >= 44 && b.height >= 44 && b.right <= innerWidth; }).length }));
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('[hidden]')].filter((e) => e.getClientRects().length).length), 0, `${r}: a hidden element is visible`);
      if (r === 'home') assert.ok(await page.evaluate(() => document.querySelector('.hero b').getBoundingClientRect().left - document.querySelector('.hero').getBoundingClientRect().left < 40), 'hero number is not left aligned');
      assert.equal(info.error, undefined, `${r}: ${info.error}`);
      assert.ok(info.over <= 0, `${r} overflows by ${info.over}px`);
      assert.ok(info.nav >= (viewport.width < 768 ? 5 : 14), `${r}: only ${info.nav} nav items`);
      if (shots && (label === '390' || label === '1280')) await page.screenshot({ path: `${shots}/${label}-${r.replace('/', '-')}.png` });
    }
  });
  await page.context().close();
}

const page = await open({ width: 390, height: 844 });
const flags = async (scope) => (await page.request.get(`${base}/api/public/config?scope=${scope}`)).json();
await check('bottom tabs and More navigate', async () => {
  for (const [tab, title] of [['Users', 'Users'], ['Content', 'Bot content'], ['Updates', 'Updates'], ['More', 'All modules'], ['Home', 'Control room']]) { await page.click(`.tabs >> text=${tab}`); await page.waitForSelector(`h1:has-text("${title}")`); }
});
await check('edit text, preview, publish, bot endpoint shows it', async () => {
  await go(page, '#/content/texts/welcome');
  await page.fill('textarea', '<b>Hello {name}</b> from e2e');
  assert.equal(await page.textContent('.bubble'), 'Hello Sam from e2e');
  await page.click('button:has-text("Publish")'); await page.waitForSelector('.toast:has-text("Published")');
  assert.equal((await flags('bot')).content['text.welcome'], '<b>Hello {name}</b> from e2e');
});
await check('unsaved edit asks before leaving', async () => {
  await go(page, '#/content/texts/help'); await page.fill('textarea', 'unsaved');
  await page.click('.tabs >> text=Home'); await page.click('dialog button:has-text("Cancel")');
  assert.equal(await page.inputValue('textarea'), 'unsaved');
  await page.click('.tabs >> text=Home'); await page.click('dialog button:has-text("Leave")'); await page.waitForSelector('h1:has-text("Control room")');
});
await check('toggle a flag, app endpoint reads it', async () => {
  await go(page, '#/config'); await page.click('[role=switch][aria-label="features.search"]'); await page.waitForSelector('.toast:has-text("Saved")');
  assert.equal((await flags('app')).flags['features.search'], false);
});
await check('double-tapping send creates one broadcast', async () => {
  await go(page, '#/broadcast'); await page.fill('textarea', 'Hi all'); await page.click('button:has-text("Send to 3 users")');
  await page.locator('dialog button:has-text("Send")').dblclick();
  await page.waitForSelector('.toast:has-text("Sending")');
  assert.equal((await store.all('broadcasts')).length, 1);
});
await check('upload, create release, roll back', async () => {
  await go(page, '#/updates');
  await page.setInputFiles('input[type=file]', { name: 'texts.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await page.click('button:has-text("Create release")'); await page.click('dialog >> button:has-text("Create")');
  await page.waitForSelector('text=Release 4');
  await page.click('button:has-text("Roll back") >> nth=0'); await page.fill('dialog input', 'ROLLBACK'); await page.click('dialog >> button:has-text("Confirm")');
  await page.waitForSelector('.toast:has-text("Rolled back")');
});
await check('grant premium from the user panel', async () => {
  await go(page, '#/users/100000001'); await page.click('button:has-text("Grant premium")'); await page.click('dialog >> button:has-text("Confirm")');
  await page.waitForSelector('.toast:has-text("Saved")');
  assert.equal((await store.get('users', '100000001')).plan, 'premium');
});
await check('a second admin edit is rejected, not overwritten', async () => {
  await go(page, '#/settings'); const s = await store.get('settings', 'main'); await store.update('settings', 'main', s.version, { brand: 'Other' });
  await page.fill('.view input >> nth=0', 'Mine'); await page.click('button:has-text("Save")'); await page.waitForSelector('.toast:has-text("Someone else")');
  assert.equal((await store.get('settings', 'main')).brand, 'Other');
});
await browser.close(); server.closeAllConnections(); server.close();
console.log(`\n${passed} passed, ${problems.length} problems`); if (problems.length) { console.log(problems); process.exit(1); }
