"""Handler-level tests for the premium welcome flow (fake Bot/Message, fully offline)."""
import asyncio

import pytest

from app.bot.ui import CAPTION_LIMIT, TEXT_LIMIT
from handlers import commands
from bot import inbox, menus, strings
from services import admin_config
from utils.session import SessionStore


class FakeBot:
    def __init__(self):
        self.animations = []
        self.reactions = []
        self.typing = False
        self.animations_fail = False
        self.reactions_fail = False

    async def send_chat_action(self, chat_id, action):
        self.typing = True
        return True

    async def send_animation(self, chat_id, animation, caption=None, reply_markup=None, **kw):
        self.animations.append({"caption": caption, "reply_markup": reply_markup})
        if self.animations_fail:
            raise RuntimeError("network")
        return "ANIMATED"

    async def set_message_reaction(self, chat_id, message_id, reaction):
        self.reactions.append({"chat_id": chat_id, "message_id": message_id, "reaction": reaction})
        if self.reactions_fail:
            raise RuntimeError("no reactions")


class FakeUser:
    def __init__(self, id=42, first_name="Ada"):
        self.id = id
        self.first_name = first_name


class FakeChat:
    def __init__(self, id=7):
        self.id = id


class FakeMessage:
    def __init__(self, bot, message_id=10, answer_fail=False):
        self.bot = bot
        self.message_id = message_id
        self.chat = FakeChat()
        self.from_user = FakeUser()
        self.answers = []
        self.answer_fail = answer_fail

    async def answer(self, text, reply_markup=None, **kw):
        if self.answer_fail:
            raise RuntimeError("network")
        self.answers.append({"text": text, "reply_markup": reply_markup})
        return object()


def _mk(answer_fail=False, reactions_fail=False):
    bot = FakeBot()
    bot.reactions_fail = reactions_fail
    message = FakeMessage(bot, answer_fail=answer_fail)
    return bot, message


def test_welcome_caption_uses_bot_name_not_other_brand():
    caption = commands.welcome_text("Ada")
    assert "ForgeMend" in caption
    assert "Melodia" not in caption
    assert "Open-licensed" not in caption
    assert "<script>" not in caption
    assert caption.count("<b>") == caption.count("</b>")
    assert len(caption) <= CAPTION_LIMIT
    assert strings.TAGLINE in caption


def test_welcome_caption_panel_override_kept(monkeypatch):
    monkeypatch.setattr(admin_config, "get_text",
                        lambda key, default=None: "Welcome {name} — {brand} — {tagline}")
    text = commands.welcome_text("<script>alert(1)</script>")
    assert "<script>" not in text
    assert "&lt;script&gt;" in text
    assert "Welcome" in text
    # empty panel override falls back to the built-in premium caption
    monkeypatch.setattr(admin_config, "get_text", lambda key, default=None: "")
    assert "ForgeMend" in commands.welcome_text("Ada")


def test_start_sends_styled_message_without_animation():
    bot, message = _mk()
    asyncio.run(commands.cmd_start(message, SessionStore()))
    assert len(bot.animations) == 0  # no animation asset ships in the repo
    assert len(message.answers) == 1
    assert message.answers[0]["text"].startswith("🚀 <b>ForgeMend</b>")
    markup = message.answers[0]["reply_markup"]
    callbacks = {b.callback_data for row in markup.inline_keyboard for b in row}
    assert "menu:codegen" in callbacks and "menu:apk" in callbacks and "menu:status" in callbacks
    # 👀 reaction attempted on the user's message
    assert len(bot.reactions) == 1
    assert bot.reactions[0]["message_id"] == message.message_id
    assert bot.reactions[0]["reaction"][0].emoji == "👀"


def test_start_never_fails_when_reaction_fails():
    bot, message = _mk(reactions_fail=True)
    # must not raise
    asyncio.run(commands.cmd_start(message, SessionStore()))
    assert len(message.answers) == 1


def test_start_never_fails_when_send_fails():
    bot, message = _mk(answer_fail=True)
    # must not raise — /start must never fail
    asyncio.run(commands.cmd_start(message, SessionStore()))
    assert len(message.answers) == 0


def test_menu_sends_styled_message_without_reaction_crash():
    bot, message = _mk(reactions_fail=True)
    asyncio.run(commands.cmd_menu(message, SessionStore()))
    assert len(message.answers) == 1


def test_animation_path_when_asset_present(tmp_path, monkeypatch):
    asset = tmp_path / "brand.mp4"
    asset.write_bytes(b"")  # presence is all the flow checks
    monkeypatch.setattr(inbox, "WELCOME_ASSET_PATHS", (str(asset),))
    bot = FakeBot()
    message = FakeMessage(bot)
    asyncio.run(commands.cmd_start(message, SessionStore()))
    assert len(bot.animations) == 1
    assert bot.animations[0]["caption"].startswith("🚀 <b>ForgeMend</b>")
    assert len(message.answers) == 0  # animation path answered, not the styled fallback


def test_animation_falls_back_to_styled_message_on_error(tmp_path, monkeypatch):
    asset = tmp_path / "brand.mp4"
    asset.write_bytes(b"")
    monkeypatch.setattr(inbox, "WELCOME_ASSET_PATHS", (str(asset),))
    bot = FakeBot()
    bot.animations_fail = True
    message = FakeMessage(bot)
    asyncio.run(commands.cmd_start(message, SessionStore()))
    assert len(bot.animations) == 1  # attempted
    assert len(message.answers) == 1  # fell back to the styled message
    assert message.answers[0]["text"].startswith("🚀 <b>ForgeMend</b>")


def test_welcome_caption_is_bounded_for_hostile_input():
    hostile = "<script>alert(1)</script> & \"q\" " + "A" * 5000
    caption = inbox.welcome_caption(brand=hostile, tagline=hostile)
    assert len(caption) <= CAPTION_LIMIT
    assert "<script>" not in caption
    assert "A" * 5000 not in caption  # clamped
    assert "…" in caption
