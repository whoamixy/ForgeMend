# Melodia Admin: integration brief for the coding agent

You are wiring this finished admin panel into the owner's existing Telegram bot and music app.

## Rules from the owner
- Work on a NEW branch from the current working branch. Open a SEPARATE PR. Do NOT merge.
- Zero fabrication: read the repo before naming any file, column, env var or behaviour. Mark unknowns [UNVERIFIED].
- Preserve existing ZyrnSync / SonixFetch code; extend it. Minimal diffs in the repo's style.
- Migrations additive and reversible. Report "passed" only for checks you ran, with real output.

## What this package is
| Part | State |
|---|---|
| `public/` panel UI (vanilla ES modules, no build step) | Built, browser-tested |
| `core/api.js`, `validate.js`, `roles.js`, `broadcast.js` | Built, tested with an in-memory store |
| `core/store.js` (`MemoryStore`) | REFERENCE ONLY. Data is lost on restart. Replace. |
| `core/seed.js`, `core/demo.js` | DEMO ONLY. Never load in production. |
| `server/server.js` | Reference server with password login. Prefer the repo's existing admin auth. |
| `db/001_admin.*.sql` | Up/down/up checked on PostgreSQL 16. Not checked against the repo's schema. |
| Bot, app, GitHub, Railway connections | NOT DONE. Your job, through adapters. |

This was written without access to the repo. The owner reports (all [UNVERIFIED]): raw-fetch Telegram transport in `src/bot/telegram.ts`, screens in `src/bot/handlers.ts`, `getSetting()` in `src/lib/settings.ts` (keys like `bot.texts`, `bot.branding`, `bot.buttons`, `bot.menu`), schema in `src/db/schema.ts`, emoji list in `src/bot/emoji-registry.json`, a Next.js-style app on Railway.

## Steps
0. Inventory the repo first (area | file+symbol | what it does | status), including existing admin routes and auth.
1. Run this package as is: `npm test`, then `ADMIN_PASSWORD=... npm start`.
2. Serve `public/` plus `core/validate.js` at `/core/validate.js`. Asset and API paths assume the panel is at the site root. Under a sub-path such as `/admin/`, change `/core/validate.js` in `views/content.js` and `views/ops.js` and `/api/admin/` in `js/api.js`.
3. Call one function from the repo's own authenticated route:
```js
const api = createApi({ store, adapters });
const { status, body } = await api.handle({
  method, path,                 // path without "/api/admin/"
  query, body,
  session,                      // { id, adminId, name, role, telegramId } from YOUR auth, or null
  ip, idempotencyKey,           // Idempotency-Key header
});
```
   The host must also provide: `GET /api/admin/csrf` -> `{csrf}`, CSRF checking on every non-GET, `GET /api/public/config?scope=app|bot` -> `api.publicConfig(scope)` with ETag, a 15 MB body limit for `releases`, `api.resume()` at startup and `api.tick()` every few seconds.
4. Write a database store with the same async methods as `MemoryStore`:
   - `get`, `all`, `patch`, `increment`, `remove`
   - `page(coll, {where,q,fields,cursor,limit})` -> `{items,next,total}`, keyset on `seq`, in SQL, with an index for every filter
   - `insertIfAbsent` atomic (`ON CONFLICT DO NOTHING`)
   - `update(coll,id,version,changes)` atomic compare-and-swap (`... WHERE id=$1 AND version=$2`), `null` on conflict
   - `once(key, fingerprint, work)` backed by `admin_idempotency`, safe across instances
   Map `users`, `payments`, `jobs`, `workers`, `errors`, `stats` onto the repo's existing tables. The UI needs `users`: `id, seq, telegramId, name, plan, premiumUntil, restricted, customDailyLimit, languageCode, lastActive, history[], version`. Add missing columns with additive migrations. The SQL file has no table for plans: reuse the repo's, or add one.
5. Implement adapters (each optional; the panel says when one is missing):
   - `send(userId, {text,image,button})` using the existing Telegram transport. On 429 throw `{retryAfter: parameters.retry_after}`; on 403 throw `{blocked: true}`.
   - `onPublish(doc)`, `onSettings(settings)`: write to what `getSetting()` reads and invalidate its cache.
   - `homeStats()`, `audience(name)`: SQL versions. REQUIRED for large user counts; the fallbacks load every user.
   - `botStatus()`, `restartWorker(id)`, `enqueue(job)`, `onError(e)`
   - `supportsCode`, `createRelease(row, files)` -> `{status}`, `rollback(release)`: files arrive base64. Code goes ONLY through a GitHub branch and PR with a fine-scoped token from env. Never write to the running server. Recheck every ZIP entry and real size while extracting.
6. Seed `admin_content` from the repo's real texts, buttons and emoji registry, and `admin_config` with real defaults. Never invent emoji IDs. Seed the Owner admin.
7. Make the bot and music app actually READ the values, using `client/config-client.js`. The panel only stores them. This includes maintenance mode, limits, restricted users, quality options and feature flags.
   - Bot texts: fill variables with `renderTemplate()` from `core/validate.js` so user names are escaped.
   - Never put secrets in config or content: the public endpoint returns them.
8. Add a flag: panel > Remote config > Add. In code: `await config.get('features.lyrics', false)`.

## Known gaps (tell the owner, do not hide)
- Not built: TOTP 2FA, live SSE (Home polls every 5 s), auto-merge setting, image upload for broadcasts (https link only), light theme, Telegram theme sync (Back button only), pull to refresh.
- Releases record file names and sizes only; applying them is the adapter's job. ZIPs are listed and checked, not extracted.
- Lists paginate; they are not virtualised. Sorting orders only the loaded rows.
- Not run: 100k-user timing, Lighthouse, axe, a real Telegram test, a real GitHub or Railway release.
- Broadcast is at-most-once: a recipient claimed just before a crash is not retried.
- Audit and data writes are separate calls; wrap them in one transaction in the database store.
- The reference login limits by socket IP. Behind a proxy (Railway) everyone shares one address, so use the repo's auth or a trusted proxy header.
- Roles are checked on the server, but `server.js` signs every password login in as Owner.

## Acceptance
`npm test` and `npm run e2e` stay green; add tests for the database store and adapters; show that publishing a text changes the real bot message and toggling a flag changes the real app.
