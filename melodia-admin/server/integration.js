// Production admin server for ForgeMend.
//
// Reuses the exact host contract from server/server.js (CSRF, /api/public/config with ETag, resume/tick,
// 15 MB body for releases, static serving at the site root including /core/validate.js) but swaps the
// in-memory demo store for the persistent JsonStore and wires the real ForgeMend adapters. The reference
// server.js is left untouched because the package's own tests import it directly.
//
//   ADMIN_PASSWORD   required — password for the web panel (set 8+ chars; create one per deployment)
//   ADMIN_PORT       port to listen on (default: ADMIN_PORT || PORT || 3000)
//   MELODIA_ADMIN_DATA  directory for melodia_admin.json (default: repo/data or the Railway volume)
//   BOT_TOKEN, GITHUB_TOKEN, GITHUB_REPO, BOT_HEALTH_URL  control the adapters
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

import { createApi } from '../core/api.js';
import { JsonStore } from '../db/store-json.js';
import { createAdapters } from './adapters.js';
import { seedRepo } from './seed-repo.js';
import { storeFile } from './paths.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const hash = (s) => createHash('sha256').update(String(s)).digest();

export async function createIntegrationServer({ password, secure = false, fetchImpl = globalThis.fetch } = {}) {
  if (!password || password.length < 8) throw new Error('Set ADMIN_PASSWORD (at least 8 characters)');
  const store = await new JsonStore(storeFile(), seedRepo()).init();
  const adapters = createAdapters({ store, fetchImpl });
  const api = createApi({ store, adapters });

  const attempts = new Map();
  const headers = {
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'none'",
  };
  const send = (res, status, body, extra = {}) => {
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra });
    res.end(body === null ? '' : JSON.stringify(body));
  };
  async function readBody(req, max = 256 * 1024) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('Request too large'), { status: 413 }); chunks.push(c); }
    if (!size) return {};
    try { return JSON.parse(Buffer.concat(chunks)); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
  }
  const sessionOf = async (req) => {
    const token = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
    if (!token) return null;
    const s = await store.get('sessions', hash(token).toString('hex'));
    return s && s.expires > Date.now() ? s : null;
  };
  // Owner id matches the seeded admin (ADMIN_CHAT_ID or "owner").
  const ownerId = /^\d{5,20}$/.test((process.env.ADMIN_CHAT_ID || '').trim()) ? process.env.ADMIN_CHAT_ID.trim() : 'owner';

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const ip = req.socket.remoteAddress || '';
      if (url.pathname === '/api/public/config' && req.method === 'GET') {
        const r = await api.publicConfig(url.searchParams.get('scope'));
        const etag = `"${hash(JSON.stringify(r.body)).toString('hex').slice(0, 24)}"`;
        const extra = { ETag: etag, 'Cache-Control': 'public, max-age=5' };
        return req.headers['if-none-match'] === etag ? send(res, 304, null, extra) : send(res, r.status, r.body, extra);
      }
      if (url.pathname === '/api/admin/login' && req.method === 'POST') {
        const a = attempts.get(ip) || { n: 0, until: 0 };
        if (a.n >= 5 && a.until > Date.now()) return send(res, 429, { error: 'Too many attempts. Wait 15 minutes.' });
        const body = await readBody(req);
        if (!timingSafeEqual(hash(body.password), hash(password))) {
          attempts.set(ip, { n: (a.until > Date.now() ? a.n : 0) + 1, until: Date.now() + 900000 });
          return send(res, 401, { error: 'Wrong password' });
        }
        attempts.delete(ip);
        const token = randomBytes(32).toString('hex'), id = hash(token).toString('hex');
        const csrf = randomBytes(24).toString('hex');
        await store.insertIfAbsent('sessions', id, { id, csrf, adminId: ownerId, name: 'Owner', role: 'Owner', ip, expires: Date.now() + 8 * 3600000 });
        return send(res, 200, { csrf }, { 'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secure ? '; Secure' : ''}` });
      }
      if (url.pathname.startsWith('/api/admin/')) {
        const session = await sessionOf(req);
        if (!session) return send(res, 401, { error: 'Please sign in' });
        const route = url.pathname.slice('/api/admin/'.length);
        if (route === 'csrf') return send(res, 200, { csrf: session.csrf });
        if (req.method !== 'GET' && req.headers['x-csrf-token'] !== session.csrf) return send(res, 403, { error: 'Security token expired. Reload the page.' });
        if (route === 'logout') { await store.remove('sessions', session.id); return send(res, 200, {}); }
        const r = await api.handle({ method: req.method, path: route, query: Object.fromEntries(url.searchParams), body: req.method === 'GET' ? {} : await readBody(req, route === 'releases' ? 15 * 1024 * 1024 : undefined), session, ip, idempotencyKey: req.headers['idempotency-key'] });
        return send(res, r.status, r.body);
      }
      const name = url.pathname === '/' ? '/index.html' : url.pathname;
      const base = name === '/core/validate.js' ? root : path.join(root, 'public');
      const file = path.join(base, path.normalize(name));
      if (req.method !== 'GET' || !file.startsWith(base + path.sep) || !TYPES[path.extname(file)]) return send(res, 404, { error: 'Not found' });
      const data = await readFile(file).catch(() => null);
      if (!data) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch (e) {
      if (!e.status) console.error(e);
      if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Server error' });
    }
  });
  const timer = setInterval(() => api.tick().catch(console.error), 5000);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  api.resume().catch(console.error);
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.ADMIN_PORT || process.env.PORT || 3000);
  createIntegrationServer({ password: process.env.ADMIN_PASSWORD, secure: process.env.NODE_ENV === 'production' })
    .then((server) => server.listen(port, () => console.log(`ForgeMend admin panel on http://localhost:${port}`)))
    .catch((e) => { console.error('Admin server failed:', e.message); process.exit(1); });
}
