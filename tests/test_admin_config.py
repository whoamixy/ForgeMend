"""Tests for the admin-panel -> bot config bridge (services/admin_config.py) and its wiring.

These prove the AGENT.md acceptance items without a live Telegram bot:
  - the bot reads published content/flags from the panel,
  - toggling a flag changes what the bot sees (real app behaviour),
  - maintenance mode can block non-admin users.
"""
import asyncio
import os
import shutil
import socket
import subprocess
import time
from pathlib import Path

import httpx
import pytest

from services import admin_config

REPO_ROOT = Path(__file__).resolve().parents[1]
ADMIN_DIR = REPO_ROOT / "melodia-admin"
NODE = shutil.which("node")


def test_defaults_without_panel():
    c = admin_config.ConfigClient(url="")
    assert c.get_flag("features.apk_build", True) is True
    assert c.get_text("text.welcome") is None
    assert c.brand() == "ForgeMend"
    assert c.is_maintenance() is False


def test_client_parses_published_config():
    async def fake_fetch(url, headers):
        return {
            "flags": {"features.apk_build": False, "brand.tagline": "X"},
            "content": {"text.welcome": "Hi {name}!"},
            "brand": "Melodia",
            "etag": "v1",
        }

    c = admin_config.ConfigClient(url="http://x", fetch_fn=fake_fetch)
    asyncio.run(c.refresh())
    assert c.get_flag("features.apk_build") is False
    assert c.get_text("text.welcome") == "Hi {name}!"
    assert c.brand() == "Melodia"
    assert c.tagline() == "X"


def test_welcome_text_uses_published_template():
    from handlers import commands

    saved_content = admin_config.client._content
    saved_brand = admin_config.client._brand
    admin_config.client._content = {"text.welcome": "<b>{name}</b> @ {brand}"}
    admin_config.client._brand = "ForgeMend"
    try:
        out = commands.welcome_text("Sam")
        assert "Sam" in out and "ForgeMend" in out
        # unescaped names cannot break the markup
        out2 = commands.welcome_text("<script>")
        assert "<script>" not in out2
    finally:
        admin_config.client._content = saved_content
        admin_config.client._brand = saved_brand


def test_maintenance_middleware_blocks_non_admins():
    from bot.app import MaintenanceMiddleware

    mw = MaintenanceMiddleware()
    admin_config.client._flags = {"maintenance.enabled": True}

    async def fake_fetch(url, headers):
        return None

    async def run():
        c = admin_config.ConfigClient(url="http://x", fetch_fn=fake_fetch)
        await c.refresh()

        handled = []

        class Msg:
            text = "/ai make a button"
            from_user = type("U", (), {"id": 999})()

        async def handler(msg, data):
            handled.append(msg)

        answered = []
        Msg.answer = staticmethod(lambda *a, **k: answered.append(a))

        await mw(handler, Msg(), {})
        return handled, answered

    try:
        handled, answered = asyncio.run(run())
        assert handled == []            # blocked: handler not called
        assert answered                # maintenance message sent
    finally:
        admin_config.client._flags = {}


@pytest.mark.skipif(NODE is None, reason="node not available")
def test_live_panel_publish_and_flag_toggle():
    """End-to-end: boot the real Node admin server, confirm the bot-side client reads it, then toggle a
    flag through the panel API and confirm the bot client sees the change."""
    port = _free_port()
    data = Path(__file__).parent / "._admin_live"
    data.mkdir(exist_ok=True)
    env = {
        **os.environ,
        "ADMIN_PASSWORD": "test-password-1",
        "ADMIN_PORT": str(port),
        "MELODIA_ADMIN_DATA": str(data),
        "NODE_ENV": "production",
    }
    proc = subprocess.Popen(
        [NODE, "server/integration.js"], cwd=str(ADMIN_DIR), env=env,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    base = f"http://127.0.0.1:{port}"
    try:
        _wait_for(base)
        # login
        r = httpx.post(f"{base}/api/admin/login", json={"password": "test-password-1"}, timeout=5)
        assert r.status_code == 200, r.text
        cookie = r.headers.get("set-cookie").split(";")[0]
        csrf = r.json()["csrf"]
        # the panel's public endpoint reflects the seeded ForgeMend values
        cfg = httpx.get(f"{base}/api/public/config?scope=app", timeout=5).json()
        assert cfg["flags"]["features.apk_build"] is True
        assert cfg["brand"] == "ForgeMend"
        # the bot client reads exactly that endpoint
        c = admin_config.ConfigClient(url=base, scope="app")
        asyncio.run(c.refresh())
        assert c.get_flag("features.apk_build") is True
        assert c.brand() == "ForgeMend"
        # toggle the flag in the panel
        r = httpx.put(
            f"{base}/api/admin/config/features.apk_build",
            json={"value": False, "version": 1},
            headers={"cookie": cookie, "x-csrf-token": csrf},
            timeout=5,
        )
        assert r.status_code == 200, r.text
        # the bot sees the change after its next refresh
        asyncio.run(c.refresh())
        assert c.get_flag("features.apk_build") is False
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        _rmtree(data)


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def _wait_for(base: str, timeout: float = 20.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            httpx.get(f"{base}/api/public/config?scope=app", timeout=1.0)
            return
        except Exception:
            time.sleep(0.3)
    raise AssertionError("admin server did not start in time")


def _rmtree(p: Path) -> None:
    import shutil as _shutil
    _shutil.rmtree(p, ignore_errors=True)
