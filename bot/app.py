import asyncio
import logging
import os
import sys

from aiohttp import web


def setup_logging() -> None:
    level = getattr(logging, (os.environ.get("LOG_LEVEL") or "INFO").strip().upper(), logging.INFO)
    logging.basicConfig(
        level=level, stream=sys.stdout, force=True,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )
    for noisy in ("httpx", "httpcore", "aiogram.event"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


setup_logging()
log = logging.getLogger("bot")

from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.exceptions import TelegramUnauthorizedError
from aiogram.types import BotCommand, ErrorEvent
from aiogram.webhook.aiohttp_server import SimpleRequestHandler, setup_application

from bot import strings, ui
from config import is_admin, settings
from services import admin_config
from handlers import admin, callbacks, commands, documents
from middlewares.logging import StructuredLoggingMiddleware
from middlewares.throttling import SlidingWindowRateLimitMiddleware
from services import config_store
from services.ai_service import configured_providers
from services.self_healer import SelfHealer
from utils.session import SessionStore


async def health_handler(request: web.Request) -> web.Response:
    return web.json_response({"status": "ok"})


class MaintenanceMiddleware:
    """When maintenance mode is on (Remote config > maintenance.enabled), non-admin users may only use a
    small allow-list of commands; everything else is stopped with the maintenance message. Admins are unaffected."""

    ALLOWED = {"/start", "/menu", "/help", "/myid", "/settings"}

    async def __call__(self, handler, message, data):
        if not admin_config.is_maintenance():
            return await handler(message, data)
        user = message.from_user
        if user and is_admin(user.id):
            return await handler(message, data)
        cmd = (message.text or "").strip().split()
        if cmd and cmd[0].lower() in self.ALLOWED:
            return await handler(message, data)
        try:
            await message.answer(admin_config.maintenance_message())
        except Exception:
            pass
        return  # stop propagation


async def _refresh_admin_config() -> None:
    """Periodically pull published config/flags from the admin panel so changes show up without a restart."""
    while True:
        await asyncio.sleep(10)
        try:
            await admin_config.refresh()
        except Exception:
            pass


# Bot command menu registered once at startup (default scope). Kept short and user-facing.
BOT_COMMANDS = [
    BotCommand(command="start", description="Start the main menu"),
    BotCommand(command="menu", description="Main menu"),
    BotCommand(command="ai", description="Generate code"),
    BotCommand(command="build", description="Build an APK"),
    BotCommand(command="settings", description="App settings"),
    BotCommand(command="status", description="Diagnostics (admin)"),
    BotCommand(command="help", description="Help"),
    BotCommand(command="myid", description="Your Telegram id"),
]


def log_startup_report() -> None:
    providers = [p["name"] for p in configured_providers()]
    log.info("AI providers: %s", ", ".join(providers) if providers else "NONE configured")
    log.info("GitHub builds: %s", f"repo={settings.github_repo} workflow={settings.github_workflow_file} "
             f"ref={settings.github_ref}" if settings.github_token and settings.github_repo else "disabled")
    for w in settings.warnings:
        log.warning(w)


def build_dispatcher(bot: Bot) -> Dispatcher:
    dp = Dispatcher()
    healer = SelfHealer(bot=bot, admin_chat_id=settings.admin_chat_id)
    dp["healer"] = healer
    dp["sessions"] = SessionStore()

    dp.update.middleware(StructuredLoggingMiddleware())
    dp.message.middleware(SlidingWindowRateLimitMiddleware(settings.rate_limit_requests, settings.rate_limit_window_seconds))
    dp.message.middleware(MaintenanceMiddleware())
    dp.callback_query.middleware(
        SlidingWindowRateLimitMiddleware(settings.rate_limit_requests * 2, settings.rate_limit_window_seconds))
    dp.include_router(commands.router)
    dp.include_router(admin.router)
    dp.include_router(callbacks.router)
    dp.include_router(documents.router)

    @dp.error()
    async def global_error_handler(event: ErrorEvent) -> bool:
        await healer.report_and_heal(event.exception, context=f"update_id={event.update.update_id}")
        try:
            msg = event.update.message or (event.update.callback_query.message if event.update.callback_query else None)
            if msg:
                await msg.answer(f"{ui.I_WARN} {strings.GENERIC_ERROR}")
        except Exception:
            pass
        return True

    return dp


async def start_health_server(app: web.Application) -> web.AppRunner:
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, host=settings.host, port=settings.port).start()
    log.info("HTTP server listening on %s:%s", settings.host, settings.port)
    return runner


async def main() -> int:
    log.info("Starting ForgeMend bot")
    applied = config_store.load_into_environ()
    if applied:
        log.info("Applied %d saved runtime override(s): %s", len(applied), ", ".join(applied))
    if settings.problems:
        for p in settings.problems:
            log.error("CONFIG ERROR: %s", p)
        log.error("Fix the variables above in Railway -> service -> Variables, then redeploy.")
        return 1
    log_startup_report()

    bot = Bot(token=settings.bot_token, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
    try:
        me = await bot.get_me()
    except TelegramUnauthorizedError:
        log.error("CONFIG ERROR: Telegram rejected BOT_TOKEN (revoked or wrong). Regenerate it in @BotFather.")
        await bot.session.close()
        return 1
    except Exception as exc:
        log.error("Could not reach Telegram: %s", exc)
        await bot.session.close()
        return 1
    log.info("Authorized as @%s", me.username)

    try:
        await bot.set_my_commands(BOT_COMMANDS)
        log.info("Registered %d bot commands", len(BOT_COMMANDS))
    except Exception as exc:
        log.warning("Could not register bot commands (non-fatal): %s", exc)

    # Pull published remote config/flags from the admin panel (no-op if ADMIN_PANEL_URL is unset).
    try:
        await admin_config.refresh()
    except Exception as exc:
        log.warning("Could not reach the admin panel config endpoint: %s", exc)
    asyncio.create_task(_refresh_admin_config())

    dp = build_dispatcher(bot)
    app = web.Application()
    app.router.add_get("/", health_handler)
    app.router.add_get("/health", health_handler)
    runner = None
    try:
        if settings.webhook_url:
            endpoint = f"{settings.webhook_url.rstrip('/')}{settings.webhook_path}"
            SimpleRequestHandler(dispatcher=dp, bot=bot, secret_token=settings.webhook_secret).register(
                app, path=settings.webhook_path)
            setup_application(app, dp, bot=bot)
            runner = await start_health_server(app)
            await bot.set_webhook(url=endpoint, secret_token=settings.webhook_secret, drop_pending_updates=True)
            log.info("Webhook mode: %s", endpoint)
            await notify_admin(bot)
            await asyncio.Event().wait()
        else:
            runner = await start_health_server(app)
            await bot.delete_webhook(drop_pending_updates=False)
            log.info("Long-polling mode")
            await notify_admin(bot)
            await dp.start_polling(bot, allowed_updates=dp.resolve_used_update_types())
    finally:
        if runner:
            await runner.cleanup()
        await bot.session.close()
    return 0


async def notify_admin(bot: Bot) -> None:
    if not settings.admin_chat_id:
        return
    try:
        await bot.send_message(settings.admin_chat_id, ui.screen(ui.I_OK, f"{strings.APP_NAME} is online", "Send /menu to open the menu."))
    except Exception as exc:
        log.warning("Could not message admin (have they pressed /start?): %s", exc)


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except KeyboardInterrupt:
        pass
