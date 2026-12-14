# Melodia Admin

A vanilla-JS admin panel (no build step) plus a Node.js API core. See **`AGENT.md`** for the original
integration brief and **`INTEGRATION.md`** for how it was wired into the ForgeMend (Python) repo.

## Servers

- `npm start` — production server: persistent JSON store (`db/store-json.js`), real ForgeMend adapters, and a
  seed built from the repo's actual bot strings/menus (`server/seed-repo.js`). Requires `ADMIN_PASSWORD`.
- `npm run start:demo` — the original reference server with in-memory demo data (resets on restart).

The panel is served at the site root, so `public/` and `core/validate.js` are available at `/` and
`/core/validate.js` respectively, and the API lives under `/api/admin/` and `/api/public/config`.

## Tests

- `npm test` — unit + API + store + adapter + integration tests (27 tests, no external services).
- `npm run e2e` — Playwright browser tests (needs Playwright installed).

## Environment

Required: `ADMIN_PASSWORD` (8+ chars).
Optional: `ADMIN_PORT` (default 3000), `MELODIA_ADMIN_DATA` (store directory), `ADMIN_PANEL_URL` (where the
bot fetches config), `BOT_TOKEN` / `BOT_HEALTH_URL` (Telegram send + status), `GITHUB_TOKEN` / `GITHUB_REPO`
(code releases via branch + PR). `NODE_ENV=production` enables the `Secure` cookie.

## Roles

Owner, Admin, Support, Viewer — see `core/roles.js`.
