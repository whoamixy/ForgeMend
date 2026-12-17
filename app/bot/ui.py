"""Bot inbox design: every user-facing message template and keyboard in one pure module.

Rules this module enforces (see MELODIA_BOT_INBOX_SPEC.md):
  * Text is Telegram HTML. Every dynamic value is escaped and length-clamped BEFORE it is placed in a template,
    so a message can never exceed Telegram's limits or contain a broken tag.
  * Dividers are blank lines and progress bars are ▰▱ text. Telegram cannot render CSS rules or bars.
  * Keyboards are plain data (`Btn`). `to_markup()` is the only place that imports aiogram.
  * All callback_data values are the existing ones (t: s: p: sa: sc: d: da: x q: qm pm c: inv:), plus ONE new
    value, `nw` (a toast only). Each is far below Telegram's 64-byte limit.
Nothing here touches the network, the database or Telegram, so it is unit-testable offline.
"""
from __future__ import annotations

import html
from dataclasses import dataclass
from typing import Iterable, Sequence

CAPTION_LIMIT = 1024  # Telegram caption limit (sendAnimation / sendPhoto / sendAudio)
TEXT_LIMIT = 4096  # Telegram message text limit
SEARCH_PER_PAGE = 5
PICK_PER_PAGE = 6

# Reactions the bot sets on the user's own message. Both are in Telegram's allowed reaction set.
REACT_SEEN = "👀"
REACT_DONE = "🔥"
# Message effect (confetti) for the "Done" message in private chats. DELIBERATELY None: the effect id must be
# verified against the live Bot API before use, then set here. Always wrap the send in try/except and retry
# without the effect.
CONFETTI_EFFECT_ID: str | None = None

STAGES = ("found", "download", "convert", "upload")


# ------------------------------- helpers ------------------------------------
def esc(s: object) -> str:
    return html.escape("" if s is None else str(s), quote=False)


def short(s: object, n: int) -> str:
    """Clamp a raw (unescaped) value to n characters with an ellipsis, then escape it."""
    t = " ".join(("" if s is None else str(s)).split())
    if len(t) > n:
        t = t[: max(1, n - 1)].rstrip() + "…"
    return html.escape(t, quote=False)


def clamp(text: str, limit: int) -> str:
    """Last-resort guard. Templates already clamp fields, so this should never cut."""
    return text if len(text) <= limit else text[: limit - 1] + "…"


def fmt_dur(seconds: int | float | None) -> str:
    if not seconds or seconds < 0:
        return ""
    s = int(seconds)
    return f"{s // 60}:{s % 60:02d}"


def fmt_elapsed(seconds: int | float) -> str:
    s = max(0, int(seconds))
    if s < 60:
        return f"{s} s"
    return f"{s // 60} min {s % 60} s"


def bar(done: float, total: float, width: int = 10) -> str:
    n = 0 if not total else max(0, min(width, round(width * done / total)))
    return "▰" * n + "▱" * (width - n)


def pct(done: float, total: float) -> int:
    return 0 if not total else max(0, min(100, round(100 * done / total)))


@dataclass(frozen=True)
class TrackView:
    """What the UI needs to know about a track. Built from providers.base.Track by the handler."""

    title: str
    artist: str = ""
    duration_s: int = 0
    source: str = ""  # "Jamendo" | "Audius" | "Archive"
    license_label: str = ""  # already human readable, e.g. "CC BY-SA 4.0"


# ------------------------------ keyboards ------------------------------------
@dataclass(frozen=True)
class Btn:
    text: str
    data: str | None = None  # callback_data
    webapp: bool = False  # opens the Mini App
    style: str | None = None  # "primary" | "success" | "danger": applied only if the Bot API/aiogram supports it


Rows = list[list[Btn]]


def to_markup(rows: Rows, webapp_url: str | None = None):
    """Convert `Rows` to an aiogram InlineKeyboardMarkup. Imported lazily so ui.py stays pure."""
    from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo

    can_style = "style" in getattr(InlineKeyboardButton, "model_fields", {})
    out = []
    for row in rows:
        line = []
        for b in row:
            kw: dict = {"text": b.text}
            if b.webapp:
                if not webapp_url:
                    continue  # no Mini App configured: drop the button instead of sending a broken one
                kw["web_app"] = WebAppInfo(url=webapp_url)
            else:
                kw["callback_data"] = b.data
            if b.style and can_style:
                kw["style"] = b.style
            line.append(InlineKeyboardButton(**kw))
        if line:
            out.append(line)
    return InlineKeyboardMarkup(inline_keyboard=out)


def _pager(key: str, page: int, pages: int) -> list[Btn]:
    prev_ = Btn("◀️", f"p:{key}:{page - 1}") if page > 0 else Btn("◀️", "x")
    next_ = Btn("▶️", f"p:{key}:{page + 1}") if page < pages - 1 else Btn("▶️", "x")
    return [prev_, Btn(f"{page + 1} / {pages}", "x"), next_]


def _pages(n: int, per: int) -> int:
    return max(1, -(-n // per))


# ------------------------------- 1 · welcome ---------------------------------
def plan_line(premium: bool, used: int, daily: int, batch: int, until: str = "", quality_short: str = "") -> str:
    q = f" · 🎚 {esc(quality_short)}" if quality_short else ""
    if premium:
        return f"💎 Premium{' · until ' + esc(until) if until else ''} · {used}/{daily} today{q}"
    return f"🆓 Free · {used}/{daily} today · batch ≤ {batch}{q}"


def welcome_caption(plan: str) -> str:
    """Caption of the animated banner (sendAnimation). `plan` is the output of plan_line()."""
    return clamp(
        "🎧 <b>Melodia</b>\n"
        "Open-licensed music, delivered fast.\n\n"
        "<blockquote>🔎 Type a song or artist\n"
        "🔗 Paste a Jamendo · Audius · Archive link\n"
        "💿 Albums &amp; playlists too</blockquote>\n\n"
        f"{plan}",
        CAPTION_LIMIT)


def welcome_kb() -> Rows:
    return [[Btn("🎛 Open app", webapp=True, style="primary")],
            [Btn("🎚 Quality", "qm"), Btn("💎 Premium", "pm")]]


# ------------------------------ 2 · search -----------------------------------
_KEYCAPS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣"]


def search_text(query: str, tracks: Sequence[TrackView], page: int, total: int) -> str:
    """`tracks` is the slice for this page (<= SEARCH_PER_PAGE). `total` is the number of results overall."""
    first = page * SEARCH_PER_PAGE + 1
    last = first + len(tracks) - 1
    lines = [f"🔎 <b>{short(query, 60)}</b>", f"{first}–{last} of {total} · open licences only", ""]
    for pos, t in enumerate(tracks[:SEARCH_PER_PAGE]):
        by = f" · {short(t.artist, 40)}" if t.artist else ""
        meta = " · ".join(x for x in (fmt_dur(t.duration_s), esc(t.source), short(t.license_label, 30)) if x)
        lines.append(f"{_KEYCAPS[pos]} <b>{short(t.title, 60)}</b>{by}")
        lines.append(f"<i>{meta}</i>" if meta else "")
        lines.append("")
    return clamp("\n".join(lines).rstrip(), TEXT_LIMIT)


def search_kb(key: str, page: int, shown: int, total: int) -> Rows:
    """Numbered download row (t:key:idx), pager (p:key:page), then quality and app."""
    pages = _pages(total, SEARCH_PER_PAGE)
    page = max(0, min(page, pages - 1))
    base = page * SEARCH_PER_PAGE
    nums = [Btn(f"⬇️ {i + 1}", f"t:{key}:{base + i}") for i in range(shown)]
    return [nums, _pager(key, page, pages), [Btn("🎚 Quality", "qm"), Btn("🎛 App", webapp=True)]]


# ------------------------------ 3 · album ------------------------------------
def album_caption(title: str, artist: str, tracks: int, minutes: int, source: str, license_label: str) -> str:
    lines = [f"💿 <b>{short(title, 80)}</b>"]
    if artist:
        lines.append(short(artist, 60))
    lines += ["", f"{tracks} tracks" + (f" · {minutes} min" if minutes else ""),
              " · ".join(x for x in (esc(source), short(license_label, 40)) if x)]
    return clamp("\n".join(lines).rstrip(), CAPTION_LIMIT)


def album_kb(key: str, total: int, quality_short: str) -> Rows:
    return [[Btn(f"⬇️ All · {total}", f"da:{key}", style="primary")],
            [Btn("☑️ Pick", f"p:{key}:0"), Btn(f"🎚 {quality_short}", "qm"), Btn("🎛 App", webapp=True)]]


# ------------------------------ 4 · picker -----------------------------------
def picker_text(title: str, selected: int, total: int) -> str:
    return f"☑️ <b>{short(title, 80)}</b>\n{selected} of {total} selected"


def picker_kb(key: str, tracks: Sequence[TrackView], page: int, selected: set[int]) -> Rows:
    pages = _pages(len(tracks), PICK_PER_PAGE)
    page = max(0, min(page, pages - 1))
    rows: Rows = []
    for i in range(page * PICK_PER_PAGE, min(len(tracks), (page + 1) * PICK_PER_PAGE)):
        t = tracks[i]
        d = fmt_dur(t.duration_s)
        label = f"{'✅' if i in selected else '⬜'} {i + 1} {t.title}" + (f" · {d}" if d else "")
        rows.append([Btn(label[:60], f"s:{key}:{i}:{page}")])
    rows.append(_pager(key, page, pages))
    rows.append([Btn("✔️ All", f"sa:{key}:{page}"), Btn("🧹", f"sc:{key}:{page}")])
    rows.append([Btn(f"⬇️ Get {len(selected)}", f"d:{key}", style="primary"),
                 Btn(f"📦 All · {len(tracks)}", f"da:{key}")])
    return rows


# ------------------------------ 5 · progress ---------------------------------
_STAGE_LABEL = {"found": "Found", "download": "Download", "convert": "Convert", "upload": "Upload"}


def queued_text(total: int, title: str) -> str:
    return f"⏳ <b>Queued</b> · {total} track{'s' if total != 1 else ''}\n{short(title, 80)}"


def progress_text(index: int, total: int, title: str, artist: str, stage: str, *, source: str = "",
                  target: str = "", sent: int = 0) -> str:
    """index is 1-based. `stage` is one of STAGES. `target` e.g. "MP3 320". `sent` = tracks already delivered."""
    cur = STAGES.index(stage) if stage in STAGES else 0
    steps = []
    for i, s in enumerate(STAGES):
        extra = ""
        if s == "found" and source:
            extra = f" · {esc(source)}"
        elif s == "convert" and target:
            extra = f" · {esc(target)}"
        icon = "✅" if i < cur else "⏳" if i == cur else "▫️"
        steps.append(f"{icon} {_STAGE_LABEL[s]}{extra}")
    done_frac = (sent + cur / len(STAGES)) / total if total else 0
    head = f"⬇️ <b>Track {index}/{total}</b>" if total > 1 else "⬇️ <b>Working</b>"
    who = short(title, 60) + (f" · {short(artist, 40)}" if artist else "")
    queued = max(0, total - sent - 1)
    tail = f"{sent} sent · {queued} queued" if total > 1 else ""
    parts = [head, f"🎵 {who}", "", *steps, "", f"{bar(done_frac, 1)} {pct(done_frac, 1)}%"]
    if tail:
        parts.append(tail)
    return clamp("\n".join(parts), TEXT_LIMIT)


def progress_kb(job_id: str) -> Rows:
    return [[Btn("✖️ Cancel", f"c:{job_id}", style="danger")]]


# ------------------------------ 6 · delivered --------------------------------
def delivered_caption(title: str, artist: str, album: str, detail: str, license_label: str = "", note: str = "") -> str:
    """Caption under each delivered audio file. Replaces pipeline.caption_for."""
    lines = [f"🎵 <b>{short(title, 100)}</b>"]
    who = " · ".join(x for x in (short(artist, 60), short(album, 60)) if x)
    if who:
        lines.append(who)
    lines.append(" · ".join(x for x in (short(detail, 80), short(license_label, 40)) if x))
    if note:
        lines.append(f"ℹ️ <i>{short(note, 160)}</i>")
    return clamp("\n".join(l for l in lines if l), CAPTION_LIMIT)


def done_text(delivered: int, total: int, seconds: float, notes: Iterable[str] = (), skipped: int = 0) -> str:
    ok = skipped == 0 and delivered == total
    head = f"{'✅' if ok else '⚠️'} <b>Done · {delivered}/{total}</b>"
    lines = [head, f"Finished in {fmt_elapsed(seconds)}"]
    if skipped:
        lines.append(f"{skipped} skipped")
    ns = [short(n, 200) for n in notes if n][:4]
    if ns:
        lines += ["", "<blockquote>" + "\n".join("ℹ️ " + n for n in ns) + "</blockquote>"]
    return clamp("\n".join(lines), TEXT_LIMIT)


def done_kb(premium: bool) -> Rows:
    row = [Btn("🎛 App", webapp=True), Btn("🔎 New", "nw")]
    if not premium:
        row.append(Btn("💎 Premium", "pm", style="success"))
    return [row]


# ------------------------------ 7 · quality ----------------------------------
# preset key -> (button label, locked-aware)
_Q_BTN = {"low": "Low · 128", "high": "High · 320", "lossless": "Lossless", "hifi": "Hi-Fi"}


def quality_short(key: str) -> str:
    return {"low": "Low", "high": "High", "lossless": "Lossless", "hifi": "Hi-Fi"}.get(key, key.title())


def quality_text(current: str) -> str:
    return clamp(
        "🎚 <b>Quality</b>\n"
        f"Now · <b>{esc(quality_short(current))}</b>\n\n"
        "<blockquote>Low · MP3 128\nHigh · MP3 320\nLossless · FLAC 16-bit\nHi-Fi · FLAC 24-bit where available</blockquote>\n\n"
        "🔒 Lossless and Hi-Fi are 💎 Premium.", TEXT_LIMIT)


def quality_kb(current: str, locked: set[str], premium: bool) -> Rows:
    def b(k: str) -> Btn:
        mark = "✅ " if k == current else "🔒 " if k in locked else ""
        return Btn(f"{mark}{_Q_BTN[k]}", f"q:{k}", style="primary" if k == current else None)

    tail = [Btn("🎛 More", webapp=True)]
    if not premium:
        tail.insert(0, Btn("💎 Premium", "pm"))
    return [[b("low"), b("high")], [b("lossless"), b("hifi")], tail]


# ------------------------------ 8 · premium ----------------------------------
def premium_text(plan: str, daily: int, batch: int) -> str:
    return clamp(
        "💎 <b>Melodia Premium</b>\nPaid with Telegram Stars.\n\n"
        "<blockquote>🎚 Lossless &amp; Hi-Fi quality\n"
        f"📀 {daily}/day · batches up to {batch}\n"
        "⚡ Priority queue</blockquote>\n\n"
        f"{plan}", TEXT_LIMIT)


def premium_kb(price30: int, price90: int) -> Rows:
    return [[Btn(f"⭐ {price30} · 30 days", "inv:30", style="primary")],
            [Btn(f"⭐ {price90} · 90 days", "inv:90", style="primary")]]


# ------------------------------ 9 · status messages ---------------------------
def nothing_found() -> str:
    return "🔎 <b>Nothing found</b>\nTry fewer words, or paste a link."


def sources_busy(seconds: int = 30) -> str:
    return f"⚠️ <b>Sources busy</b>\nA source is slow right now. Try again in ~{max(5, int(seconds))} s."


def daily_limit(used: int, daily: int) -> str:
    return f"🚦 <b>Daily limit · {used}/{daily}</b>\nResets at 00:00 UTC."


def daily_limit_kb() -> Rows:
    return [[Btn("💎 Premium", "pm", style="primary")]]


def already_running() -> str:
    return "⏳ <b>Already running</b>\nThis list is being delivered. Cancel it first to restart."


def list_expired() -> str:
    return "⌛ <b>List expired</b>\nSend the search again to get a fresh one."


def cancelled(delivered: int, total: int) -> str:
    return f"✖️ <b>Cancelled</b>\n{delivered} of {total} delivered."


def provider_error(message: str) -> str:
    """ProviderError text is already user-safe; it is escaped and clamped here."""
    return f"⚠️ <b>Couldn't fetch that</b>\n{short(message, 300)}"


# Short toasts for CallbackQuery.answer() (<= 200 chars by Telegram's rule). Always answer within ~1 s.
TOAST = {
    "selected": "✅ Added",
    "unselected": "Removed",
    "all": "✔️ All selected",
    "clear": "🧹 Cleared",
    "queued": "⏳ Queued",
    "cancelled": "✖️ Cancelled",
    "new": "Type a song or artist, or paste a link",
    "locked": "🔒 Premium quality",
    "stale": "⌛ List expired",
}
