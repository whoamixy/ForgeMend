"""Premium inbox welcome flow for ForgeMend.

Design language from the Melodia inbox spec (the provided `app/bot/ui.py` — emoji-first, blockquote,
blank-line dividers, HTML escaped and clamped before it is placed in a template, best-effort side
effects) applied to the APK builder this repository actually is: ForgeMend, not a music downloader.

The provided pure module is used here only for its design-language primitives (`short`, `clamp`,
`CAPTION_LIMIT`). No music/search/album/premium features are invented here.

Welcome send path:
  1. typing indicator (best-effort)
  2. if an animation asset exists on disk, send it (best-effort, 1024-caption limit)
  3. otherwise / if that fails: a clean styled message — /start must never fail
  4. a best-effort 👀 reaction on the user's message
"""
import contextlib
import logging
from pathlib import Path

from app.bot.ui import CAPTION_LIMIT, clamp, short

from bot import strings
from bot.ui import I_FAST, I_KEY, I_PKG, I_STAT

log = logging.getLogger(__name__)

REACT_SEEN = "👀"

# Optional brand animation asset. The repo does not ship one (the spec's melodia_welcome.mp4 is not
# present), so /start goes straight to the styled welcome message. Drop a silent loop in at one of
# these paths and the animation is used automatically.
WELCOME_ASSET_PATHS = (
    "assets/forgemend_welcome.mp4",
    "assets/melodia_welcome.mp4",
    "assets/welcome.mp4",
)


def welcome_caption(brand: str | None = None, tagline: str | None = None) -> str:
    """Premium styled welcome caption. `brand`/`tagline` default to ForgeMend's own strings.

    Everything dynamic is escaped and clamped before it enters the template — the design's core rule.
    """
    brand = brand or strings.APP_NAME
    tagline = tagline or strings.TAGLINE
    lines = [
        f"🚀 <b>{short(brand, 40)}</b>",
        short(tagline, 80),
        "",
        "<blockquote>",
        f"{I_FAST} Generate code from a prompt or an error",
        f"{I_PKG} Build a real Android APK — ZIP with index.html or an HTML snippet",
        f"{I_STAT} Provider, GitHub and config-store diagnostics",
        f"{I_KEY} Admin: keys &amp; GitHub access",
        "</blockquote>",
        "",
        "<i>Type <code>/ai</code> with a prompt — or tap a button below.</i>",
    ]
    return clamp("\n".join(lines), CAPTION_LIMIT)


async def set_reaction(bot, message, emoji: str = REACT_SEEN) -> None:
    """Best-effort reaction on the user's message. Never raises."""
    try:
        from aiogram.types import ReactionTypeEmoji

        await bot.set_message_reaction(
            chat_id=message.chat.id,
            message_id=message.message_id,
            reaction=[ReactionTypeEmoji(emoji=emoji)],
        )
    except Exception:
        pass


async def _try_animation(bot, message, caption: str, markup) -> bool:
    """Send the brand animation if an asset exists on disk. Never raises. Returns True if sent."""
    from aiogram.types import FSInputFile

    for rel in WELCOME_ASSET_PATHS:
        path = Path(rel)
        try:
            if not path.is_file():
                continue
            await bot.send_animation(
                chat_id=message.chat.id,
                animation=FSInputFile(str(path)),
                caption=caption,
                reply_markup=markup,
            )
            return True
        except Exception as exc:
            log.warning("welcome animation send failed: %s", exc)
            return False
    return False


async def send_welcome(bot, message, text: str, markup):
    """The premium welcome flow. /start must never fail: every best-effort step is wrapped.

    1. typing indicator (best-effort)
    2. brand animation if an asset exists (best-effort)
    3. styled message (never raises — failure is logged, not propagated)
    4. 👀 reaction on the user's message (best-effort)
    """
    with contextlib.suppress(Exception):
        await bot.send_chat_action(chat_id=message.chat.id, action="typing")
    try:
        if await _try_animation(bot, message, text, markup):
            await set_reaction(bot, message, REACT_SEEN)
            return
    except Exception:
        pass
    try:
        await message.answer(text, reply_markup=markup)
    except Exception as exc:
        log.warning("welcome send failed: %s", exc)
    await set_reaction(bot, message, REACT_SEEN)
