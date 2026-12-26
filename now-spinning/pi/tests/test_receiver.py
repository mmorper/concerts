"""The receiver client, against a fake receiver speaking its telnet protocol over a real socket.

The replies are the ones Phase 0 recorded from the AV7703 (#688), including the unprompted
status lines it streams while the Marantz app is connected.
"""

import asyncio
import time

from aiohttp import web

from now_spinning.receiver import Receiver, parse, parse_web, split_lines

# What the AV7703 actually sent (check 6b, receiver on, Phono, Zone 2 on at 60).
REAL = b"PWON\rZMON\rSIPHONO\rSVON\rSVMPLAY\rZ2ON\rZ2PHONO\rZ260\rSVON\rSVMPLAY\rZ2SLPOFF\rTFHDCMP\rTPHD01\r"
# The stream another controller causes (check 6), between the answers.
NOISE = b"SSINFSIGRES I --- \rSSAUDSTS 2202222012000000\rOPSTS 0000000000000000000000222220\rMV45\rCVFL 50\r"


def test_parse_the_real_reply():
    st = parse(split_lines(REAL))
    assert st and st.power_on and st.main_on and st.main_on_phono
    assert st.zone2_on and st.zone2_source == "PHONO"


def test_parse_ignores_the_noise_and_zone2_volume_mute_sleep():
    st = parse(split_lines(NOISE + REAL + b"Z2MUOFF\r"))
    assert st and st.zone2_source == "PHONO"


def test_standby_still_reports_phono_but_main_is_off():
    st = parse(split_lines(b"PWSTANDBY\rZMOFF\rSIPHONO\rZ2OFF\rZ2PHONO\r"))
    assert st and st.standby and not st.main_on_phono and st.source == "PHONO"


def test_a_partial_reply_is_none():
    assert parse(split_lines(b"PWON\rSIPHONO\r")) is None


class FakeAV:
    """Answers queries from its state, applies commands, and streams noise like the real one."""

    def __init__(self) -> None:
        self.state = {"PW": "PWSTANDBY", "ZM": "ZMOFF", "SI": "SIPHONO", "Z2": "Z2OFF", "Z2S": "Z2PHONO"}
        self.received: list[str] = []

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        writer.write(NOISE)
        buf = b""
        try:
            while chunk := await reader.read(256):
                buf += chunk
                while b"\r" in buf:
                    line, buf = buf.split(b"\r", 1)
                    cmd = line.decode()
                    self.received.append(cmd)
                    writer.write(self.answer(cmd) + NOISE)
                    await writer.drain()
        finally:
            writer.close()

    def answer(self, cmd: str) -> bytes:
        s = self.state
        if cmd == "PW?":
            return f"{s['PW']}\r".encode()
        if cmd == "ZM?":
            return f"{s['ZM']}\r".encode()
        if cmd == "SI?":
            return f"{s['SI']}\r".encode()
        if cmd == "Z2?":
            return f"{s['Z2']}\r{s['Z2S']}\rZ260\r".encode()
        if cmd == "ZMON":
            s.update(PW="PWON", ZM="ZMON")
        elif cmd == "PWSTANDBY":
            s.update(PW="PWSTANDBY", ZM="ZMOFF", Z2="Z2OFF")
        elif cmd.startswith("SI"):
            if s["PW"] == "PWON":  # in standby the input doesn't change (Phase 0)
                s["SI"] = cmd
        elif cmd == "Z2ON":
            s.update(PW="PWON", Z2="Z2ON")
            return b""  # sometimes no reply at all
        elif cmd == "Z2OFF":
            s["Z2"] = "Z2OFF"
        elif cmd.startswith("Z2"):
            s["Z2S"] = cmd
        return b""


def test_against_the_fake_receiver():
    async def go():
        av = FakeAV()
        server = await asyncio.start_server(av.handle, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        rx = Receiver("127.0.0.1", port, reply_window_s=0.3)
        try:
            st = await rx.status()
            assert st and st.standby and st.source == "PHONO"

            await rx.send("SIMPLAY", gap_s=0)  # ignored in standby
            assert (await rx.status()).source == "PHONO"

            await rx.send("ZMON", "SIMPLAY", "PWSTANDBY", gap_s=0.01)  # the standby return
            st = await rx.status()
            assert st.standby and st.source == "MPLAY"

            await rx.send("ZMON", "SIPHONO", "Z2ON", "Z2PHONO", gap_s=0.01)
            st = await rx.status()
            assert st.main_on_phono and st.zone2_on and st.zone2_source == "PHONO"
        finally:
            server.close()
            await server.wait_closed()

    asyncio.run(go())


def test_an_unreachable_receiver_raises_oserror():
    async def go():
        rx = Receiver("127.0.0.1", 1, reply_window_s=0.1, web_port=1)
        try:
            await rx.status()
        except OSError:
            return True
        return False

    assert asyncio.run(go())


def test_zone2_sources_with_digits_or_a_slash():
    for code in ("AUX1", "USB/IPOD", "CD", "PHONO", "NET"):
        st = parse(split_lines(f"PWON\rZMON\rSIMPLAY\rZ2ON\rZ2{code}\rZ260\rZ2STBY8H\rZ2MUOFF\r".encode()))
        assert st is not None and st.zone2_source == code, code


# ── the web control, when telnet is silent (2026-12-25) ──────────────────────────────────────


def page(power: str, source: str) -> str:
    """A zone's status page, as the AV7703 sent it."""
    return (
        '<?xml version="1.0" encoding="utf-8" ?>\r\n<item>\r\n'
        f"<Power><value>{power}</value></Power>\r\n<InputFuncSelect><value>{source}</value></InputFuncSelect>\r\n"
        "<VolumeDisplay><value>Absolute</value></VolumeDisplay>\r\n<MasterVolume><value>-34.0</value></MasterVolume>\r\n"
        "<Mute><value>off</value></Mute>\r\n</item>\r\n"
    )


def test_parse_web():
    st = parse_web(page("ON", "MPLAY"), page("OFF", "PHONO"))  # the real answer, 2026-12-25 16:51
    assert st and st.main_on and st.source == "MPLAY" and not st.zone2_on and st.zone2_source == "PHONO"
    st = parse_web(page("ON", "PHONO"), page("OFF", "PHONO"))
    assert st and st.main_on_phono
    st = parse_web(page("OFF", "PHONO"), page("ON", "PHONO"))  # only Zone 2 on: not standby, not playing
    assert st and not st.main_on_phono and not st.standby
    st = parse_web(page("STANDBY", "PHONO"), page("OFF", "PHONO"))
    assert st and st.standby and st.source == "PHONO"


def test_parse_web_incomplete_or_not_xml_is_none():
    ok = page("ON", "PHONO")
    for bad in ("", "<html><body>x</html>", "<rx></rx>", "<item><Power><value>ON</value></Power></item>", page("", "PHONO")):
        assert parse_web(bad, ok) is None and parse_web(ok, bad) is None, bad


class FakeWeb:
    """The web control over the same state as FakeAV, taking the same commands."""

    def __init__(self, av: FakeAV) -> None:
        self.av, self.up, self.asked = av, True, 0

    async def status(self, request: web.Request) -> web.Response:
        self.asked += 1
        if not self.up:
            return web.Response(status=500)
        s = self.av.state
        main = "MainZone" in request.path
        xml = page(s["ZM"][2:], s["SI"][2:]) if main else page(s["Z2"][2:], s["Z2S"][2:])
        return web.Response(text=xml, content_type="text/xml")

    async def command(self, request: web.Request) -> web.Response:
        if not self.up:
            return web.Response(status=500)
        cmd = request.raw_path.partition("?")[2]
        self.av.received.append(f"web {cmd}")
        self.av.answer(cmd)
        return web.Response(text="")


def with_both(test):
    """Run `test(rx, av, fake_web, telnet)`; clear `telnet["answers"]` to make it accept and stay silent."""

    async def go():
        av, telnet = FakeAV(), {"answers": True, "connections": 0}

        async def handle(reader, writer):
            telnet["connections"] += 1
            if telnet["answers"]:
                return await av.handle(reader, writer)
            await reader.read()  # as the AV7703 did: connected, nothing sent
            writer.close()

        fake = FakeWeb(av)
        app = web.Application()
        app.add_routes([
            web.get("/goform/formMainZone_MainZoneXmlStatusLite.xml", fake.status),
            web.get("/goform/formZone2_Zone2XmlStatusLite.xml", fake.status),
            web.get("/goform/formiPhoneAppDirect.xml", fake.command),
        ])
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        server = await asyncio.start_server(handle, "127.0.0.1", 0)
        rx = Receiver(
            "127.0.0.1", server.sockets[0].getsockname()[1], reply_window_s=0.1,
            web_port=site._server.sockets[0].getsockname()[1],
        )
        try:
            await test(rx, av, fake, telnet)
        finally:
            server.close()
            await runner.cleanup()

    asyncio.run(go())


def test_the_web_control_takes_over_when_telnet_is_silent():
    async def t(rx, av, fake, telnet):
        telnet["answers"] = False
        av.state.update(PW="PWON", ZM="ZMON")
        st = await rx.status()
        assert rx.on_web and st.main_on_phono and not st.zone2_on

        await rx.send("Z2ON", "Z2PHONO", gap_s=0)
        assert av.received == ["web Z2ON", "web Z2PHONO"]
        assert (await rx.status()).zone2_on
        assert telnet["connections"] == 1  # not tried again on every poll

    with_both(t)


def test_telnet_is_used_again_once_it_answers():
    async def t(rx, av, fake, telnet):
        telnet["answers"] = False
        await rx.status()
        assert rx.on_web
        telnet["answers"] = True
        await rx.status()
        assert rx.on_web  # not due yet
        rx._telnet_retry_at = 0
        await rx.status()
        assert not rx.on_web
        await rx.send("ZMON", gap_s=0)
        assert av.received[-1] == "ZMON"

    with_both(t)


def test_telnet_is_preferred_and_the_web_control_left_alone():
    async def t(rx, av, fake, telnet):
        fake.up = False
        assert (await rx.status()).standby and not rx.on_web

    with_both(t)


def test_both_silent_is_no_status():
    async def t(rx, av, fake, telnet):
        telnet["answers"], fake.up = False, False
        assert await rx.status() is None and not rx.on_web

    with_both(t)


def test_a_web_control_that_keeps_failing_is_left_alone_for_a_while():
    async def t(rx, av, fake, telnet):
        telnet["answers"] = False
        await rx.status()
        assert rx.on_web

        fake.up = False
        assert await rx.status() is None
        fake.up = True
        assert (await rx.status()) is not None  # one hiccup: asked again at the very next poll

        fake.up, fake.asked, telnet["connections"] = False, 0, 0
        for _ in range(5):
            assert await rx.status() is None
        assert fake.asked == 3 and telnet["connections"] == 5  # asked once a poll, then not; telnet always
        assert 20 < rx._web_retry_at - time.monotonic() <= 30

        fake.up, rx._web_retry_at = True, 0
        assert (await rx.status()) is not None

    with_both(t)


def test_web_failures_from_an_old_outage_are_forgotten_once_telnet_answers():
    async def t(rx, av, fake, telnet):
        telnet["answers"], fake.up = False, False
        for _ in range(3):
            await rx.status()
        telnet["answers"] = True
        assert (await rx.status()) is not None

        rx._web_retry_at = 0  # days later: telnet is silent again, and the web control has one hiccup
        telnet["answers"] = False
        assert await rx.status() is None
        fake.up = True
        assert (await rx.status()) is not None

    with_both(t)


def test_a_command_the_web_control_refuses_raises():
    async def t(rx, av, fake, telnet):
        telnet["answers"] = False
        await rx.status()
        fake.up = False
        try:
            await rx.send("Z2ON", gap_s=0)
        except OSError:
            return
        raise AssertionError("a refused command looked like it worked")

    with_both(t)
