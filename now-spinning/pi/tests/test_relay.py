"""The relay against a real local WebSocket server and a pretend Discogs."""

import asyncio
import json
import logging
from contextlib import asynccontextmanager

import aiohttp
from aiohttp import web
from now_spinning import relay
from now_spinning.config import Config


def cfg(url: str) -> Config:
    return Config(worker_url=url, ingest_token="tok", receiver_host="r", apple_tv_id="id", apple_tv_host="h", tv_mac="aa:bb:cc:dd:ee:ff")


def req(id_="1", method="GET", path="/x", timeout_ms=2000):
    return json.dumps({"id": id_, "method": method, "path": path, "auth": "Discogs token=secret", "timeoutMs": timeout_ms})


@asynccontextmanager
async def served(*routes):
    app = web.Application()
    app.add_routes(routes)
    runner = web.AppRunner(app, shutdown_timeout=0.1)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    try:
        yield f"http://127.0.0.1:{site._server.sockets[0].getsockname()[1]}"
    finally:
        await runner.cleanup()


def test_makes_the_request_and_returns_the_answer_as_it_came(caplog):
    caplog.set_level(logging.DEBUG)
    seen = []

    async def discogs(r):
        seen.append((r.method, r.raw_path, r.headers["Authorization"], r.headers["User-Agent"]))
        if r.method == "DELETE":
            return web.Response(status=204)
        return web.Response(status=404 if r.method == "GET" else 201, text='{"title": "Jóga"}\n')

    async def go():
        async with served(web.route("*", "/{p:.*}", discogs)) as url, aiohttp.ClientSession() as s:
            path = "/users/some%20one/x?q=a%2Bb"
            return [await relay.answer(s, req(method=m, path=path), url) for m in ("GET", "POST", "DELETE")]

    got = [r.split("\n", 1) for r in asyncio.run(go())]
    assert [(json.loads(h), b) for h, b in got] == [
        ({"id": "1", "status": 404}, '{"title": "Jóga"}\n'),
        ({"id": "1", "status": 201}, '{"title": "Jóga"}\n'),
        ({"id": "1", "status": 204}, ""),
    ]
    assert seen[0] == ("GET", "/users/some%20one/x?q=a%2Bb", "Discogs token=secret", "NowSpinningShelf/1.0")
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("now_spinning")]
    assert not any("secret" in m or "some" in m for m in ours)


def test_no_answer_is_status_0_and_a_redirect_is_not_followed():
    hits = []

    async def slow(_):
        await asyncio.sleep(1)

    async def moved(_):
        raise web.HTTPFound("/elsewhere")

    async def elsewhere(_):
        hits.append(1)
        return web.Response()

    async def go():
        async with served(web.get("/slow", slow), web.get("/moved", moved), web.get("/elsewhere", elsewhere)) as url, aiohttp.ClientSession() as s:
            return await relay.answer(s, req(path="/slow", timeout_ms=50), url), await relay.answer(s, req(path="/moved"), url)

    late, redirect = asyncio.run(go())
    assert late == '{"id": "1", "status": 0}\n'
    assert json.loads(redirect.split("\n")[0])["status"] == 302 and hits == []


def test_only_ever_asks_discogs():
    async def go():
        async with aiohttp.ClientSession() as s:
            for bad in ("", "null", "[]", "{}", req(path="@evil.example/x"), req(path=".evil.example"), req(method="PUT")):
                assert await relay.answer(s, bad) is None

    assert relay.DISCOGS == "https://api.discogs.com"
    asyncio.run(go())


def test_connects_with_the_token_and_a_slow_answer_does_not_hold_up_the_next():
    got = {}

    async def worker(r):
        got["auth"] = r.headers.get("Authorization")
        ws = web.WebSocketResponse()
        await ws.prepare(r)
        await ws.send_str(req("slow", path="/slow"))
        await ws.send_str("nonsense")
        await ws.send_str(req("fast"))
        got["order"] = [json.loads((await ws.receive_str()).split("\n")[0])["id"] for _ in range(2)]
        await ws.close()
        return ws

    async def slow(_):
        await asyncio.sleep(0.2)
        return web.Response()

    async def fast(_):
        return web.Response()

    async def go():
        async with served(web.get("/api/now-spinning/relay", worker), web.get("/slow", slow), web.get("/x", fast)) as url, aiohttp.ClientSession() as s:
            await relay.connect(cfg(url), s, url)

    asyncio.run(go())
    assert got == {"auth": "Bearer tok", "order": ["fast", "slow"]}


def test_keeps_trying_and_never_raises(monkeypatch, caplog):
    waits = []

    async def sleep(s):
        waits.append(s)
        if len(waits) == 6:
            raise asyncio.CancelledError

    async def refused(*_):
        raise OSError("down")

    monkeypatch.setattr(relay, "connect", refused)
    monkeypatch.setattr(relay.asyncio, "sleep", sleep)
    try:
        asyncio.run(relay.run(cfg("http://example.invalid")))
    except asyncio.CancelledError:
        pass
    assert waits == [5, 15, 60, 300, 300, 300]
    assert len([r for r in caplog.records if "not connected" in r.message]) == 4
