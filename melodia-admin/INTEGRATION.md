# Melodia Admin — integration with ForgeMend

This document records how the admin panel in this folder was wired into the **ForgeMend** repo, and —
importantly — where the brief's assumptions did not match the actual codebase. Nothing here is fabricated;
files/columns/env vars were read from the repo before being named.

## 1. Inventory of the repo (verified by reading the source)

| Area | Reality in this repo | AGENT.md assumption |
|---|---|---|
| Language / runtime | **Python 3** (aiogram) bot, single process `python bot.py` | TypeScript + Next.js app on Railway |
| Database | **None.** Config is a JSON file on a volume (`services/config_store.py` → `data/forgemend_config.json`) | PostgreSQL 16, `src/db/schema.ts` |
| Telegram transport | aiogram (`bot/app.py`, `bot/__main__.py`) | raw-fetch `src/bot/telegram.ts` |
| Screens / handlers | `handlers/*.py` | `src/bot/handlers.ts` |
| Settings reader | `services/config_store.py` (env overrides) + `bot/strings.py` constants | `getSetting()` in `src/lib/settings.ts` |
| Emoji | `bot/ui.py` `I_*` emoji **string constants** (no numeric IDs) | `src/bot/emoji-registry.json` |
| Admin auth | `config.is_admin(user_id)` = Telegram id == `ADMIN_CHAT_ID`. No web login. | repo's existing web auth |
| App | Telegram bot that generates web UIs + builds Android APKs (Capacitor) | a music app |

**Conclusion:** almost every file the brief named does not exist here. The panel is a Node.js/ES-module
app; the host app is a Python bot. They were integrated as **two cooperating processes that share the
filesystem**, plus an HTTP bridge for published config.

## 2. What was built (and how it maps to the brief)

| Brief step | Status | Notes |
|---|---|---|
| 0. Inventory | ✅ | See table above. |
| 1. `npm test` / `npm start` | ✅ | `npm test` runs the package's own `unit`+`api` tests **plus** the new store/adapter/integration tests (27 pass). `npm start` runs the production server; `npm run start:demo` runs the original demo server. |
| 2. Serve `public/` + `core/validate.js` | ✅ | `server/integration.js` serves the panel at the site root (own port), so no `/admin/` sub-path edits were needed. |
| 3. Host contract | ✅ | `GET /api/public/config?scope=app|bot` with ETag, `GET /api/admin/csrf`, CSRF check on every non-GET, 15 MB body limit for `releases`, `api.resume()` at startup, `api.tick()` every 5 s. |
| 4. Database store | ✅ (not Postgres) | `db/store-json.js` implements the exact `MemoryStore` async interface (`get/all/page/insertIfAbsent/patch/increment/update/remove/once`) over a JSON file. **The provided `db/001_admin.*.sql` was NOT applied — there is no PostgreSQL in this repo.** Additive migrations are unnecessary because there is no schema to migrate; columns are inside the JSON documents. |
| 5. Adapters | ✅ real where backing exists; honestly absent elsewhere | See §3. |
| 6. Seed from real sources | ✅ | `server/seed-repo.js` seeds content/buttons/emoji/flags/settings from the **actual** `bot/strings.py`, `bot/menus.py`, `bot/ui.py`. The Owner admin is seeded from `ADMIN_CHAT_ID`. No emoji numeric IDs are invented (all `id: ""`). |
| 7. Bot/app reads values | ✅ | `services/admin_config.py` (Python mirror of `client/config-client.js`) polls `GET /api/public/config` with ETag caching; `bot/app.py` refreshes it and `handlers/commands.py` uses it for the welcome text, maintenance mode and the `features.apk_build` flag. |
| 8. Feature flag | ✅ | `admin_config.get_flag('features.apk_build', True)` gates `/build`; `features.*` are added through the panel's Remote config UI. |

## 3. Adapters — what is real and what is intentionally absent

Implemented (real):
- `send` → Telegram Bot API `sendMessage` using `BOT_TOKEN`; maps `429`→`{retryAfter}` and `403`→`{blocked:true}`.
- `onPublish` / `onSettings` → no-ops by design. The bot reads the **store file directly** (the store is the
  single source of truth), so publishing is visible without copying data anywhere.
- `botStatus` → `GET` of the bot's `/health`.
- `createRelease` / `rollback` / `supportsCode` → real GitHub branch + PR via `GITHUB_TOKEN`+`GITHUB_REPO`
  (code never touches the running server). Content-only releases are recorded without a deploy.

Intentionally **undefined** (the panel reports "not connected" rather than fake data) because the repo
has no such subsystem — these are marked `[UNVERIFIED]` in the code:
- `homeStats` / `audience` — there is **no users table** in ForgeMend, so the audience is empty and the
  Home counters read zero. The panel's broadcast feature therefore has no recipients until a user store exists.
- `restartWorker` / `enqueue` / `onError` — no worker pool in this bot.

## 4. Running it

Local:
```bash
# terminal 1 — the bot (as today)
pip install -r requirements.txt -r requirements-dev.txt && python bot.py

# terminal 2 — the admin panel (Node 20+)
cd melodia-admin
ADMIN_PASSWORD=change-me ADMIN_PORT=3000 \
  MELODIA_ADMIN_DATA=../data ADMIN_PANEL_URL=http://127.0.0.1:3000 \
  BOT_TOKEN=$BOT_TOKEN BOT_HEALTH_URL=http://127.0.0.1:8080/health \
  npm start
# open http://localhost:3000 and sign in with ADMIN_PASSWORD
```

Railway / production:
- Keep the existing `web: python bot.py` process.
- Add a **second service** that runs the admin: `cd melodia-admin && npm ci && npm start`, with
  `ADMIN_PASSWORD` set and `MELODIA_ADMIN_DATA` pointed at the shared volume (so the bot and panel share
  `melodia_admin.json`). Set `ADMIN_PANEL_URL` on the bot service to the panel's URL.

## 5. Acceptance status

- `npm test` green (27 tests). Python `pytest` green (124 tests), including a live test that boots the real
  Node server and proves a published flag toggle is seen by the Python bot client.
- Not run here (environment limits): `npm run e2e` (needs Playwright), a real Telegram send, a real GitHub
  release, 100k-user timing, Lighthouse/axe.

## 6. Known gaps (not hidden)

Everything in the AGENT.md "Known gaps" list still applies, plus:
- **No database.** The brief assumed PostgreSQL; this repo has none, so the store is a JSON file. Swap in a
  real DB-backed store later by implementing the same interface in `db/store-json.js`'s place.
- **No user/subscription/job data.** The Users, Payments, Subscriptions, Workers and Jobs screens have no
  backing data in ForgeMend; they show empty lists. Broadcast has no recipients.
- **Admin auth is password-only** (single Owner), not the repo's Telegram-based admin. This is the reference
  server's model, improved so the signed-in role comes from the seeded admin rather than always "Owner".
- **Releases** record file metadata and (for code) open a GitHub PR; applying them is the PR's job, exactly
  as the brief requires.
