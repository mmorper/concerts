"""The AV7703, over its telnet control port (23), or its web control (8080) when telnet is silent.

What Phase 0 checks 6 and 6b found (#688):
- Replies end in a bare `\\r`. A command doesn't always get a reply (`Z2ON` sent none when the
  receiver was already on), so the result is confirmed by asking again.
- While another controller (the Marantz app) is connected, the receiver sends status lines to
  every client, nonstop. So a reply is read until a fixed deadline, not until a pause, and only
  `PW`, `ZM`, `SI` and `Z2` lines are kept.
- More than one client at a time works. Each poll opens a short connection and closes it, so this
  listener never holds the port.
- `SI?` reports PHONO in standby too, so a record can only be playing when `ZM` is ON as well.
- In standby the receiver ignores `SIMPLAY`; `ZMON`, `SIMPLAY`, `PWSTANDBY` works.

What 2026-12-25 added: telnet can accept a connection and answer nothing, for hours, even after the
receiver was unplugged, while the web control still gives the true status. So when a telnet poll
fails, the web control is asked instead. While it answers, it is used for status and commands (the
same command codes), and telnet is tried again every TELNET_RETRY_S.
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass

import aiohttp
from yarl import URL

log = logging.getLogger(__name__)

PORT = 23
REPLY_WINDOW_S = 1.5  # how long to collect lines after the last query is sent
CONNECT_TIMEOUT_S = 3.0
KEEP = ("PW", "ZM", "SI", "Z2")
WEB_PORT = 8080
WEB_TIMEOUT_S = 3.0
TELNET_RETRY_S = 300  # on the web control: how often to see whether telnet answers again
WEB_FAILURES = 3  # in a row, before the web control is left alone for WEB_RETRY_S; one hiccup isn't an outage
WEB_RETRY_S = 30
WEB_MAIN = "formMainZone_MainZoneXmlStatusLite.xml"
WEB_ZONE2 = "formZone2_Zone2XmlStatusLite.xml"


@dataclass(frozen=True)
class ReceiverStatus:
    power_on: bool  # PWON (anything on) vs PWSTANDBY
    main_on: bool  # ZMON
    source: str  # main zone input, e.g. "PHONO", "MPLAY"
    zone2_on: bool
    zone2_source: str

    @property
    def standby(self) -> bool:
        return not self.power_on

    @property
    def main_on_phono(self) -> bool:
        return self.main_on and self.source == "PHONO"


def parse(lines: list[str]) -> ReceiverStatus | None:
    """The status from the kept lines, or None when a field is missing (a partial reply)."""
    pw = zm = si = z2p = z2s = None
    for line in lines:
        if line in ("PWON", "PWSTANDBY"):
            pw = line == "PWON"
        elif line in ("ZMON", "ZMOFF"):
            zm = line == "ZMON"
        elif line.startswith("SI"):
            si = line[2:]
        elif line in ("Z2ON", "Z2OFF"):
            z2p = line == "Z2ON"
        elif _is_zone2_source(line):
            z2s = line[2:]
    if None in (pw, zm, si, z2p):
        return None
    return ReceiverStatus(power_on=pw, main_on=zm, source=si, zone2_on=z2p, zone2_source=z2s or "")


# Zone 2 lines that aren't its source: mute, sleep, channel volume, settings, auto standby, quick
# select. A source code can have digits or a slash (Z2AUX1, Z2USB/IPOD); a bare number (Z260) is
# the volume.
_Z2_NOT_SOURCE = ("Z2MU", "Z2SLP", "Z2CV", "Z2PS", "Z2HPF", "Z2CS", "Z2STBY", "Z2QUICK", "Z2SMART", "Z2HDA")


def _is_zone2_source(line: str) -> bool:
    rest = line[2:]
    return (
        line.startswith("Z2") and rest[:1].isalpha() and rest not in ("ON", "OFF")
        and not line.startswith(_Z2_NOT_SOURCE)
        and all(c.isalnum() or c in "/." for c in rest)
    )


def split_lines(data: bytes) -> list[str]:
    text = data.decode("ascii", errors="replace")
    return [s.strip() for s in text.replace("\n", "\r").split("\r") if s.strip().startswith(KEEP)]


def _web_zone(xml: str) -> tuple[bool, str] | None:
    """One zone's status page: (on, input), or None when either is missing."""
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return None
    power = (root.findtext("Power/value") or "").strip()
    source = (root.findtext("InputFuncSelect/value") or "").strip()
    if power not in ("ON", "OFF", "STANDBY") or not source:
        return None
    return power == "ON", source


def parse_web(main_xml: str, zone2_xml: str) -> ReceiverStatus | None:
    """The status from the two zones' pages, or None when a field is missing. The receiver is in
    standby when both zones are off."""
    main, zone2 = _web_zone(main_xml), _web_zone(zone2_xml)
    if main is None or zone2 is None:
        return None
    return ReceiverStatus(
        power_on=main[0] or zone2[0], main_on=main[0], source=main[1], zone2_on=zone2[0], zone2_source=zone2[1]
    )


class Receiver:
    def __init__(
        self, host: str, port: int = PORT, reply_window_s: float = REPLY_WINDOW_S, web_port: int = WEB_PORT
    ) -> None:
        self.host, self.port, self.reply_window_s, self.web_port = host, port, reply_window_s, web_port
        self.on_web = False  # telnet failed and the web control answered
        self._telnet_retry_at = self._web_retry_at = -math.inf
        self._web_failures = 0  # in a row

    async def _exchange(self, commands: list[str], gap_s: float = 0.0) -> list[str]:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(self.host, self.port), CONNECT_TIMEOUT_S)
        try:
            for cmd in commands:
                writer.write(f"{cmd}\r".encode("ascii"))
                await writer.drain()
                if gap_s:
                    await asyncio.sleep(gap_s)
            data = b""
            loop = asyncio.get_running_loop()
            deadline = loop.time() + self.reply_window_s
            while (left := deadline - loop.time()) > 0:
                try:
                    chunk = await asyncio.wait_for(reader.read(4096), left)
                except asyncio.TimeoutError:
                    break
                if not chunk:
                    break
                data += chunk
            return split_lines(data)
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

    async def _web(self, path: str) -> str:
        """One web request. Any failure is an OSError or a TimeoutError, as over telnet."""
        # encoded=True: the command is the whole query string ("?Z2ON"), sent exactly as written.
        url = URL(f"http://{self.host}:{self.web_port}/goform/{path}", encoded=True)
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=WEB_TIMEOUT_S)) as s:
                async with s.get(url) as r:
                    r.raise_for_status()
                    return await r.text(errors="replace")
        except aiohttp.ClientError as e:
            raise OSError(f"web control: {type(e).__name__}") from e

    async def _web_status(self) -> ReceiverStatus | None:
        try:
            st = parse_web(await self._web(WEB_MAIN), await self._web(WEB_ZONE2))
        except (OSError, asyncio.TimeoutError) as e:
            log.debug("receiver: %s", e)
            st = None
        self._web_failures = 0 if st is not None else self._web_failures + 1
        if self._web_failures >= WEB_FAILURES:
            self._web_retry_at = time.monotonic() + WEB_RETRY_S
        return st

    async def _telnet_status(self) -> ReceiverStatus | None:
        return parse(await self._exchange(["PW?", "ZM?", "SI?", "Z2?"], gap_s=0.05))

    async def status(self) -> ReceiverStatus | None:
        """Telnet, or the web control while telnet is silent. Raises or returns None when both fail.

        The caller's loop also reads the loudness, once a second, so this must not hang for long:
        the web control is asked at most once per call, and not for WEB_RETRY_S after WEB_FAILURES in a row."""
        now = time.monotonic()
        ask_web = now >= self._web_retry_at
        if self.on_web and ask_web and now < self._telnet_retry_at:
            if (st := await self._web_status()) is not None:
                return st
            ask_web = False
        error: Exception | None = None
        try:
            st = await self._telnet_status()
        except (OSError, asyncio.TimeoutError) as e:
            st, error = None, e
        if st is not None:
            self._web_failures = 0  # an old outage doesn't count towards the next one
            if self.on_web:
                log.info("receiver: telnet answers again")
                self.on_web = False
            return st
        if ask_web and (st := await self._web_status()) is not None:
            if not self.on_web:
                log.warning("receiver: no answer over telnet; using its web control")
            self.on_web, self._telnet_retry_at = True, time.monotonic() + TELNET_RETRY_S
            return st
        if error is not None:
            raise error
        return None

    async def send(self, *commands: str, gap_s: float = 0.3) -> None:
        log.info("receiver: %s%s", " ".join(commands), " (web control)" if self.on_web else "")
        if not self.on_web:
            await self._exchange(list(commands), gap_s=gap_s)
            return
        for cmd in commands:
            await self._web(f"formiPhoneAppDirect.xml?{cmd}")
            await asyncio.sleep(gap_s)
