"""Bridge between the Melodia admin panel and the ForgeMend bot.

The admin panel (melodia-admin/) serves published content, remote-config flags and brand settings at
``GET /api/public/config?scope=app`` (see core/api.js -> publicConfig). This module is the bot-side
mirror of client/config-client.js: it fetches that endpoint with ETag caching and serves the last good
value when the panel is unreachable, so the bot keeps working offline.

All reads are synchronous (handlers call them directly); a background refresh keeps the cache fresh.
When ADMIN_PANEL_URL is empty the client stays empty and every getter returns its default, so the bot
behaves exactly as before with no panel deployed.

Environment:
  ADMIN_PANEL_URL   base URL of the admin panel, e.g. https://admin.example.com  (empty = panel disabled)
  ADMIN_PANEL_SCOPE app | bot  (default app)
  ADMIN_CONFIG_TTL_MS cache lifetime in ms (default 5000)
"""
import logging
import os
import time
from typing import Any, Optional

logger = logging.getLogger(__name__)

DEFAULT_URL = os.environ.get("ADMIN_PANEL_URL", "")
DEFAULT_SCOPE = os.environ.get("ADMIN_PANEL_SCOPE", "app")
DEFAULT_TTL = float(os.environ.get("ADMIN_CONFIG_TTL_MS", "5000")) / 1000.0


async def _httpx_fetch(url: str, headers: dict) -> Optional[dict]:
    """Return parsed JSON, or None on 304 / network error (keep last good)."""
    import httpx

    try:
        async with httpx.AsyncClient(timeout=3.0, follow_redirects=True) as client:
            r = await client.get(url, headers=headers)
            if r.status_code == 304:
                return None
            r.raise_for_status()
            data = r.json()
            data["__etag"] = r.headers.get("etag")
            return data
    except Exception as exc:  # noqa: BLE001 - never let config refresh crash the bot
        logger.warning("admin config fetch failed (%s): %s", url, exc)
        return None


class ConfigClient:
    def __init__(self, url: str = DEFAULT_URL, scope: str = DEFAULT_SCOPE, ttl: float = DEFAULT_TTL, fetch_fn=None) -> None:
        self.url = (url or "").rstrip("/")
        self.scope = scope if scope in ("app", "bot") else "app"
        self.ttl = ttl
        self._fetch = fetch_fn or _httpx_fetch
        self._flags: dict = {}
        self._content: dict = {}
        self._brand: Optional[str] = None
        self._etag: Optional[str] = None
        self._at: float = 0.0

    async def refresh(self) -> None:
        if not self.url:
            return
        headers = {"If-None-Match": self._etag} if self._etag else {}
        data = await self._fetch(f"{self.url}/api/public/config?scope={self.scope}", headers)
        if data is None:
            self._at = time.time()  # 304 or transient error: keep last good copy
            return
        self._flags = data.get("flags") or {}
        self._content = data.get("content") or {}
        self._brand = data.get("brand")
        self._etag = data.get("__etag")
        self._at = time.time()

    # --- synchronous reads (safe to call from any handler) ---
    def get_flag(self, key: str, default: Any = None) -> Any:
        return self._flags.get(key, default)

    def get_text(self, key: str, default: Any = None) -> Any:
        val = self._content.get(key)
        return val if val is not None else default

    def brand(self, default: str = "ForgeMend") -> str:
        return self._brand or default

    def tagline(self, default: str = "Build Android APKs with AI") -> str:
        return self.get_flag("brand.tagline", default)

    def is_maintenance(self) -> bool:
        return bool(self.get_flag("maintenance.enabled", False))

    def maintenance_message(self, default: str = "We are doing a short maintenance. Please try again soon.") -> str:
        return self.get_text("text.maintenance", default)


# Module-level singleton the bot uses everywhere.
client = ConfigClient()


async def refresh() -> None:
    await client.refresh()


def get_flag(key: str, default: Any = None) -> Any:
    return client.get_flag(key, default)


def get_text(key: str, default: Any = None) -> Any:
    return client.get_text(key, default)


def brand(default: str = "ForgeMend") -> str:
    return client.brand(default)


def tagline(default: str = "Build Android APKs with AI") -> str:
    return client.tagline(default)


def is_maintenance() -> bool:
    return client.is_maintenance()


def maintenance_message(default: str = "We are doing a short maintenance. Please try again soon.") -> str:
    return client.maintenance_message(default)
