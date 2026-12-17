"""Offline tests for app/bot/ui.py. No network, no Telegram, no database."""
import re
from html.parser import HTMLParser

import pytest

from app.bot import ui
from app.bot.ui import Btn, TrackView

ALLOWED_TAGS = {"b", "i", "blockquote", "code", "a", "u", "s"}
CALLBACK_RE = re.compile(
    r"^(t:[\w-]+:\d+|s:[\w-]+:\d+:\d+|p:[\w-]+:\d+|sa:[\w-]+:\d+|sc:[\w-]+:\d+|d:[\w-]+|da:[\w-]+|x|"
    r"q:(low|high|lossless|hifi)|qm|pm|nw|c:[\w-]+|inv:(30|90))$")


class _Check(HTMLParser):
    def __init__(self):
        super().__init__()
        self.stack, self.bad = [], []

    def handle_starttag(self, tag, attrs):
        if tag not in ALLOWED_TAGS:
            self.bad.append(f"tag <{tag}> not allowed")
        self.stack.append(tag)

    def handle_endtag(self, tag):
        if not self.stack or self.stack.pop() != tag:
            self.bad.append(f"unbalanced </{tag}>")


def assert_valid_html(text: str, limit: int):
    assert len(text) <= limit, f"{len(text)} > {limit}"
    p = _Check()
    p.feed(text)
    p.close()
    assert not p.bad, p.bad
    assert not p.stack, f"unclosed {p.stack}"


def all_rows(rows):
    return [b for r in rows for b in r]


def check_kb(rows):
    for b in all_rows(rows):
        if b.webapp:
            assert b.data is None
        else:
            assert b.data and len(b.data.encode()) <= 64, b
            assert CALLBACK_RE.match(b.data), f"unexpected callback {b.data!r}"


HOSTILE = '<script>alert(1)</script> & "q" ' + "A" * 5000
TRACKS = [TrackView(f"Song {i}", "Aria Vale", 200 + i, "Jamendo", "CC BY") for i in range(12)]
KEY = "k1b2c3d4"


def test_welcome():
    cap = ui.welcome_caption(ui.plan_line(False, 3, 10, 5, quality_short="High"))
    assert_valid_html(cap, ui.CAPTION_LIMIT)
    assert "Free · 3/10 today" in cap
    check_kb(ui.welcome_kb())
    assert ui.welcome_kb()[0][0].webapp


def test_plan_line_premium():
    assert "Premium · until 2027-01-10" in ui.plan_line(True, 3, 100, 50, until="2027-01-10")


def test_search_text_and_pager():
    t = ui.search_text("moonlight sonata", TRACKS[:5], 0, 12)
    assert_valid_html(t, ui.TEXT_LIMIT)
    assert "1–5 of 12" in t and "1️⃣" in t and "5️⃣" in t
    kb = ui.search_kb(KEY, 0, 5, 12)
    check_kb(kb)
    assert [b.data for b in kb[0]] == [f"t:{KEY}:{i}" for i in range(5)]
    assert kb[1][0].data == "x" and kb[1][2].data == f"p:{KEY}:1"  # no previous page on page 0
    assert kb[1][1].text == "1 / 3"
    last = ui.search_kb(KEY, 2, 2, 12)
    assert [b.data for b in last[0]] == [f"t:{KEY}:10", f"t:{KEY}:11"]
    assert last[1][2].data == "x" and last[1][0].data == f"p:{KEY}:1"


def test_search_hostile_input_is_escaped_and_bounded():
    hostile = [TrackView(HOSTILE, HOSTILE, 99999, "Jamendo", HOSTILE)] * 5
    t = ui.search_text(HOSTILE, hostile, 0, 500)
    assert_valid_html(t, ui.TEXT_LIMIT)
    assert "<script>" not in t


def test_album():
    cap = ui.album_caption("Moonlight Sessions", "Aria Vale", 12, 48, "Jamendo", "CC BY-SA 4.0")
    assert_valid_html(cap, ui.CAPTION_LIMIT)
    kb = ui.album_kb(KEY, 12, "High")
    check_kb(kb)
    assert kb[0][0].text == "⬇️ All · 12" and kb[0][0].data == f"da:{KEY}"
    assert kb[1][0].data == f"p:{KEY}:0"
    assert_valid_html(ui.album_caption(HOSTILE, HOSTILE, 99, 999, HOSTILE, HOSTILE), ui.CAPTION_LIMIT)


def test_picker():
    kb = ui.picker_kb(KEY, TRACKS, 0, {0, 2})
    check_kb(kb)
    assert kb[0][0].text.startswith("✅ 1 Song 0") and kb[1][0].text.startswith("⬜ 2 ")
    assert kb[0][0].data == f"s:{KEY}:0:0"
    assert len([r for r in kb if r[0].data.startswith("s:")]) == ui.PICK_PER_PAGE
    flat = [b.text for b in all_rows(kb)]
    assert "⬇️ Get 2" in flat and "📦 All · 12" in flat and "🧹" in flat
    page2 = ui.picker_kb(KEY, TRACKS, 1, set())
    assert page2[0][0].data == f"s:{KEY}:6:1"
    assert "⬇️ Get 0" in [b.text for b in all_rows(page2)]
    assert_valid_html(ui.picker_text(HOSTILE, 3, 12), ui.TEXT_LIMIT)
    assert all(len(b.text) <= 60 for b in all_rows(ui.picker_kb(KEY, [TrackView(HOSTILE)] * 8, 0, set())))


def test_progress_text_and_monotonic_pct():
    t = ui.progress_text(3, 12, "Silver Hours", "Aria Vale", "convert", source="Jamendo", target="MP3 320", sent=2)
    assert_valid_html(t, ui.TEXT_LIMIT)
    assert "✅ Found · Jamendo" in t and "✅ Download" in t and "⏳ Convert · MP3 320" in t and "▫️ Upload" in t
    assert "2 sent · 9 queued" in t
    last = -1
    for sent in range(12):
        for stage in ui.STAGES:
            m = re.search(r"(\d+)%", ui.progress_text(sent + 1, 12, "x", "", stage, sent=sent))
            p = int(m.group(1))
            assert p >= last
            last = p
    assert last < 100  # 100% is reserved for the Done message
    single = ui.progress_text(1, 1, "x", "y", "download")
    assert "Working" in single and "queued" not in single
    assert_valid_html(ui.progress_text(1, 12, HOSTILE, HOSTILE, "upload", source=HOSTILE, target=HOSTILE), ui.TEXT_LIMIT)
    kb = ui.progress_kb("job123")
    check_kb(kb)
    assert kb[0][0].data == "c:job123"
    assert_valid_html(ui.queued_text(12, HOSTILE), ui.TEXT_LIMIT)


def test_delivered_and_done():
    cap = ui.delivered_caption("Low Tide Waltz", "Aria Vale", "Moonlight Sessions", "MP3 320 kbps · 44.1 kHz",
                               "CC BY-SA 4.0", "The source has no lossless file.")
    assert_valid_html(cap, ui.CAPTION_LIMIT)
    assert "🎵 <b>Low Tide Waltz</b>" in cap and "ℹ️" in cap
    assert_valid_html(ui.delivered_caption(HOSTILE, HOSTILE, HOSTILE, HOSTILE, HOSTILE, HOSTILE), ui.CAPTION_LIMIT)
    d = ui.done_text(12, 12, 134, notes=["Track 7 came as MP3 320."])
    assert_valid_html(d, ui.TEXT_LIMIT)
    assert "✅ <b>Done · 12/12</b>" in d and "2 min 14 s" in d and "<blockquote>" in d
    partial = ui.done_text(11, 12, 40, skipped=1)
    assert "⚠️" in partial and "1 skipped" in partial
    assert_valid_html(ui.done_text(1, 1, 5, notes=[HOSTILE] * 10), ui.TEXT_LIMIT)
    assert [b.text for b in ui.done_kb(False)[0]] == ["🎛 App", "🔎 New", "💎 Premium"]
    assert [b.text for b in ui.done_kb(True)[0]] == ["🎛 App", "🔎 New"]
    check_kb(ui.done_kb(False))


def test_quality():
    assert_valid_html(ui.quality_text("high"), ui.TEXT_LIMIT)
    kb = ui.quality_kb("high", {"lossless", "hifi"}, premium=False)
    check_kb(kb)
    txt = {b.data: b.text for b in all_rows(kb) if b.data}
    assert txt["q:high"] == "✅ High · 320" and txt["q:lossless"] == "🔒 Lossless" and txt["q:hifi"] == "🔒 Hi-Fi"
    assert txt["q:low"] == "Low · 128"
    assert "pm" in txt
    prem = ui.quality_kb("lossless", set(), premium=True)
    assert "pm" not in {b.data for b in all_rows(prem)}
    assert {b.data: b.text for b in all_rows(prem) if b.data}["q:lossless"] == "✅ Lossless"


def test_premium():
    assert_valid_html(ui.premium_text(ui.plan_line(False, 1, 10, 5), 100, 50), ui.TEXT_LIMIT)
    kb = ui.premium_kb(250, 600)
    check_kb(kb)
    assert [(b.text, b.data) for b in all_rows(kb)] == [("⭐ 250 · 30 days", "inv:30"), ("⭐ 600 · 90 days", "inv:90")]


def test_status_messages():
    for text in (ui.nothing_found(), ui.sources_busy(30), ui.daily_limit(10, 10), ui.already_running(),
                 ui.list_expired(), ui.cancelled(4, 12), ui.provider_error(HOSTILE)):
        assert_valid_html(text, ui.TEXT_LIMIT)
    assert "<script>" not in ui.provider_error(HOSTILE)
    assert "~30 s" in ui.sources_busy(30) and "~5 s" in ui.sources_busy(1)
    check_kb(ui.daily_limit_kb())


def test_every_keyboard_uses_known_callbacks():
    for rows in (ui.welcome_kb(), ui.search_kb(KEY, 1, 5, 12), ui.album_kb(KEY, 12, "High"),
                 ui.picker_kb(KEY, TRACKS, 1, {7}), ui.progress_kb("j"), ui.done_kb(False),
                 ui.quality_kb("low", {"hifi"}, False), ui.premium_kb(1, 2), ui.daily_limit_kb()):
        check_kb(rows)


def test_no_unrenderable_decoration():
    """Telegram cannot render CSS rules or waveforms; the templates must not pretend to."""
    sample = "\n".join([ui.welcome_caption("x"), ui.search_text("q", TRACKS[:5], 0, 12),
                        ui.progress_text(1, 2, "t", "a", "download"), ui.done_text(2, 2, 3)])
    assert "───" not in sample and "━━━" not in sample and "<hr" not in sample


def test_toasts_fit_telegram_limit():
    assert all(len(v) <= 200 for v in ui.TOAST.values())


def test_to_markup_with_real_aiogram():
    pytest.importorskip("aiogram.types")
    from aiogram.types import InlineKeyboardMarkup

    m = ui.to_markup(ui.welcome_kb(), webapp_url="https://example.invalid/app/")
    assert isinstance(m, InlineKeyboardMarkup)
    assert m.inline_keyboard[0][0].web_app.url.endswith("/app/")
    assert m.inline_keyboard[1][0].callback_data == "qm"
    # Mini App not configured: that button is dropped, the rest stays
    m2 = ui.to_markup(ui.welcome_kb(), webapp_url=None)
    assert len(m2.inline_keyboard) == 1 and m2.inline_keyboard[0][0].callback_data == "qm"


def test_limits_are_telegrams_real_limits():
    assert ui.CAPTION_LIMIT == 1024 and ui.TEXT_LIMIT == 4096
