# ForgeMend

Telegram bot that generates responsive web UIs with a multi-provider AI fallback chain and builds Android APKs
(Capacitor) through GitHub Actions. Runs as a single process: `web: python bot.py` (Railway).

## Layout

```text
bot.py                    entry point (shim for bot/app.py): logging, config check, health server (/health), polling or webhook
config.py                 settings from env (never crashes on missing optional keys)
handlers/                 commands.py, admin.py (keys), callbacks.py, documents.py, flows.py (AI + build flows)
services/                 ai_service.py, apk_builder.py, config_store.py, quality_validator.py, self_healer.py
middlewares/              throttling.py, logging.py
utils/                    env.py (sanitizing), validators.py, session.py, formatters.py, progress.py, ui.py
ci/                       build-apk.yml (source of truth), configure_android.py, safe_extract.py
.github/workflows/        main.yml (CI), build-apk.yml (must equal ci/build-apk.yml)
tests/                    pytest suite
```

## Configuration

Required: `BOT_TOKEN`. Recommended: `ADMIN_CHAT_ID`, `GITHUB_TOKEN`, `GITHUB_REPO` (owner/repo), and at least one AI key
(`GEMINI_API_KEY` primary, `GROQ_API_KEY` fallback).
Keys are sanitized: whitespace, newlines and a pasted `Bearer ` prefix are removed; placeholders such as `...` count as unset.

### Admin commands (private chat with `ADMIN_CHAT_ID` only)

| Command | Effect |
|---|---|
| `/keys` (`/config`) | list managed keys, masked, with buttons to set each |
| `/setkey NAME value` | validate, apply immediately and save; your message is deleted and only a masked value is echoed |
| `/delkey NAME` | remove a runtime override |
| `/status` | live provider checks, GitHub repo/workflow check, config store state |
| `/myid` | anyone: shows their Telegram id (to fill `ADMIN_CHAT_ID`) |

Runtime changes are saved to `$RAILWAY_VOLUME_MOUNT_PATH/forgemend_config.json` (or `CONFIG_STORE_PATH`, default `./data/`).
Without a volume Railway's disk is ephemeral and the change is lost on redeploy; set the variable in Railway as well.
`BOT_TOKEN` is not changeable from chat. Stored secrets are plaintext on the volume (file mode 600).

## Welcome flow

`/start` and `/menu` send a clean, premium-styled welcome (built in `bot/inbox.py`): ForgeMend branding,
blockquote list of actions, typing indicator, best-effort 👀 reaction on the user's message, and a styled
message as the fallback. If a silent H.264 loop is dropped at `assets/forgemend_welcome.mp4` (or `assets/melodia_welcome.mp4`),
`/start` sends it as an animation instead — Telegram plays the silent loop so the brand animates; otherwise it
sends the styled message. No animation currently ships in the repo, so every install gets the styled welcome.

Optionally the admin panel can override the welcome caption (`text.welcome` with `{name}`/`{brand}`/`{tagline}`);
it wins over the built-in caption when set.

The provided design-language pure module (`app/bot/ui.py`) is pinned by `tests/test_inbox_ui.py` (16 tests);
it is intentionally not wired into the APK/codegen flows, which keep their existing screens.

## Development

```bash
pip install -r requirements.txt -r requirements-dev.txt
pytest -q
```

## Admin panel

An optional web admin panel lives in [`melodia-admin/`](melodia-admin/): a vanilla-JS UI plus a Node.js API
core. It runs as a **separate Node service** that shares the filesystem with this bot. See
[`melodia-admin/INTEGRATION.md`](melodia-admin/INTEGRATION.md) for how it is wired, its environment variables,
and the (honest) gaps — notably that ForgeMend has no database or user table, so the panel's store is a JSON
file and the user/billing screens are empty until such data exists.
