"""Discogs requests for the Worker, made from the house.

Discogs counts requests by IP address, and Cloudflare Workers share one whose allowance is always used
up. So this keeps a WebSocket open to the Worker, makes each Discogs request it is sent, and returns
the answer as it came. The Worker decides what to ask; workers/now-spinning/src/relay.ts has the format.

Each request brings the owner's Discogs token with it. It goes to api.discogs.com and nowhere else: the
host is fixed here, redirects aren't followed, and it is never kept or logged. Neither are the
requests: they name records.
"""

from __future__ import annotations

import asyncio
import json
import logging

import aiohttp
from yarl import URL

from .config import Config

log = logging.getLogger(__name__)

DISCOGS = "https://api.discogs.com"
USER_AGENT = "NowSpinningShelf/1.0"
METHODS = ("GET", "POST", "DELETE")
MAX_TIMEOUT_S = 30
PING_EVERY_S = 30  # the connection counts as dead when a ping isn't answered in half that
RETRY_S = (5, 15, 60, 300)  # waits between attempts to connect; the last one repeats


async def answer(session: aiohttp.ClientSession, text: str, base: str = DISCOGS) -> str | None:
    """Make one request. The answer to send back, or None if the message isn't a request."""
    try:
        req = json.loads(text)
        id_, method, path, auth = str(req["id"]), req["method"], req["path"], req["auth"]
        timeout = min(float(req["timeoutMs"]) / 1000, MAX_TIMEOUT_S)
        if method not in METHODS or not path.startswith("/"):
            raise ValueError
    except (ValueError, KeyError, TypeError, AttributeError):
        log.warning("relay: not a request")
        return None
    status, body = 0, ""  # 0: no answer from Discogs
    try:
        async with session.request(
            method,
            URL(base + path, encoded=True),
            headers={"Authorization": auth, "User-Agent": USER_AGENT},
            allow_redirects=False,
            timeout=aiohttp.ClientTimeout(total=timeout),
        ) as r:
            body = await r.text()
            status = r.status
    except Exception as e:  # noqa: BLE001 - whatever went wrong, the Worker is waiting
        log.warning("relay: no answer from Discogs (%s)", type(e).__name__)
    return json.dumps({"id": id_, "status": status}) + "\n" + body


async def connect(cfg: Config, session: aiohttp.ClientSession, base: str = DISCOGS) -> None:
    """One connection, until it ends."""
    headers = {"Authorization": f"Bearer {cfg.ingest_token}"}
    async with session.ws_connect(f"{cfg.worker_url}/api/now-spinning/relay", headers=headers, heartbeat=PING_EVERY_S) as ws:
        log.info("relay: connected")

        async def carry_out(text: str) -> None:
            reply = await answer(session, text, base)
            if reply is not None and not ws.closed:
                await ws.send_str(reply)

        # Each on its own, so a slow answer doesn't hold up the pings or a press on the remote.
        async with asyncio.TaskGroup() as tasks:
            async for msg in ws:
                if msg.type is aiohttp.WSMsgType.TEXT:
                    tasks.create_task(carry_out(msg.data))


async def run(cfg: Config) -> None:
    """Stay connected. Never raises: the listener's own work doesn't depend on this."""
    failures = 0
    async with aiohttp.ClientSession() as session:
        while True:
            started = asyncio.get_running_loop().time()
            try:
                await connect(cfg, session)
                reason = "closed"
            except Exception as e:  # noqa: BLE001
                reason = type(e).__name__
            if asyncio.get_running_loop().time() - started > RETRY_S[-1]:
                failures = 0
            wait = RETRY_S[min(failures, len(RETRY_S) - 1)]
            failures += 1
            # Once per wait, so an outage doesn't fill the journal.
            if failures <= len(RETRY_S):
                log.warning("relay: not connected (%s); trying again in %ds", reason, wait)
            await asyncio.sleep(wait)
