"""Learning a record Shazam doesn't know, one side at a time, and recognising it from then on.

    sudo now-spinning-learn 1234567      learn the sides of this Discogs release not learned yet
    sudo now-spinning-learn 1234567 C    learn (or learn again) these sides
    sudo now-spinning-learn               what is learned, and what it is waiting for
    sudo now-spinning-learn --cancel      stop waiting

The command only leaves a request in the service's home and exits. The service, which hears every
second anyway, takes the next side played from its start as the side asked for, checks that it's
as long as listed and isn't a side or record known by another name, and saves its fingerprints. Nothing stops while it learns: the screen goes on as usual.
Song names come from Discogs through the Worker, since Discogs answers nobody without a token.

Sound is kept in memory until the side ends, then dropped. The fingerprints and the song names are
saved, in the service's home, readable by its user only, and leave the Pi for nowhere.
"""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import logging
import os
import re
import sys
import time
import urllib.request
import wave
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import __version__
from .fingerprints import DOWN, MIN_LEAD, MIN_SCORE, Side, down, songs, spans
from .loop import SILENCE_DBFS
from .recognition import CLIP_S, SAMPLE_RATE, Match, RecognitionError, Recognizer, wav_bytes

log = logging.getLogger(__name__)

USER_AGENT = f"now-spinning-pi/{__version__}"

BEFORE_S = 10  # a side starts after this much silence: more than there is between two songs
AFTER_S = 25  # and is over after this much
SHORT_S = 60  # anything shorter was a needle put down and lifted
LONG_S = 45 * 60
STALLED_S = 3  # seconds are missing: the audio stream broke off
EXPIRES_S = 12 * 3600  # so a request forgotten about doesn't take another record for this one, days later
# How far the music may be from the listed length: more when the silences give the right number of songs.
OFF_COUNTED, OFF = 0.25, 0.10


def home() -> Path:
    return Path(os.environ.get("HOME") or "/var/lib/now-spinning") / "learned"


def clock(s: float) -> str:
    return f"{int(s) // 60}:{int(s) % 60:02d}"


# ── What is kept ───────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Learned:
    side: Side
    album: str
    songs: list[dict]  # start, end, artist, title


def save(folder: Path, name: str, side: Side, album: str, found: list[tuple[int, int]], tracks: list[dict]) -> None:
    about = {"album": album, "songs": [{"start": a, "end": b, "artist": t["artist"], "title": t["title"]} for (a, b), t in zip(found, tracks)]}
    folder.mkdir(mode=0o700, exist_ok=True)
    part = folder / f"{name}.part"
    with part.open("wb") as f:
        np.savez_compressed(f, keys=side.keys.astype(np.int32), at=side.at.astype(np.int32), about=np.array(json.dumps(about)))
        f.flush()
        os.fsync(f.fileno())
    part.replace(folder / f"{name}.npz")


def load(path: Path) -> Learned:
    with np.load(path) as f:
        about = json.loads(str(f["about"]))
        return Learned(Side(f["keys"].astype(int), f["at"].astype(int)), about["album"], about["songs"])


class Library:
    """Every learned side, read again when the folder changes."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self._seen: list[tuple[str, int]] | None = None
        self._sides: list[tuple[str, Learned]] = []

    def sides(self) -> list[tuple[str, Learned]]:
        paths = sorted(self.folder.glob("*.npz"))
        seen = [(p.name, p.stat().st_mtime_ns) for p in paths]
        if seen != self._seen:
            self._seen, self._sides = seen, []
            for p in paths:
                try:
                    self._sides.append((p.stem, load(p)))
                except Exception as e:  # noqa: BLE001 - one bad file mustn't cost the others
                    log.warning("learned: can't read a side's file (%s)", type(e).__name__)
        return self._sides

    def find(self, wav: bytes) -> Match | None:
        if not self.sides():
            return None
        with wave.open(io.BytesIO(wav)) as w:
            found = self.match(down(np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768))
        return found[1] if found else None

    def match(self, clip: np.ndarray) -> tuple[str, Match] | None:
        """The learned side (its file's name) and the song."""
        best, match = MIN_SCORE - 1, None
        for name, s in self.sides():
            at, score, lead = s.side.find(clip)
            if score > best and lead >= MIN_LEAD:
                middle = at + CLIP_S / 2
                song = min(s.songs, key=lambda x: max(x["start"] - middle, middle - x["end"], 0))
                best, match = score, (name, Match(title=song["title"], artist=song["artist"], album=s.album))
        return match


class LearnedFirst:
    """A recogniser that tries the learned sides, then asks the other one."""

    def __init__(self, library: Library, other: Recognizer) -> None:
        self.library, self.other = library, other

    async def recognize(self, wav: bytes) -> Match | None:
        try:
            match = await asyncio.to_thread(self.library.find, wav)
        except Exception as e:  # noqa: BLE001 - Shazam can still answer
            log.warning("learned: looking failed (%s)", type(e).__name__)
            match = None
        return match or await self.other.recognize(wav)


# ── The request, left by the command for the service ───────────────────────────


def read_request(folder: Path, now: float) -> dict | None:
    try:
        r = json.loads((folder / "request.json").read_text())
    except (OSError, ValueError):
        return None
    return r if r["sides"] and now - r["asked"] < EXPIRES_S else None


def write_request(folder: Path, request: dict | None) -> None:
    path = folder / "request.json"
    if request is None:
        path.unlink(missing_ok=True)
        return
    folder.mkdir(mode=0o700, exist_ok=True)
    part = folder / "request.part"
    part.write_text(json.dumps(request))
    part.replace(path)


@dataclass
class Heard:
    """A side as it was played, still to be checked."""

    side: Side
    where: list[tuple[int, int]]  # of each listed song
    clips: list[bytes]  # from the middle of each


def note(folder: Path, request: dict, text: str, wall: float, learned: bool = False) -> None:
    """Say what became of a side, unless the owner has asked for something else since."""
    current = read_request(folder, wall)
    if current and current["asked"] == request["asked"]:
        write_request(folder, {**current, "sides": current["sides"][1:] if learned else current["sides"], "note": text})


def measure(request: dict, sound: np.ndarray, levels: list[float]) -> Heard | str:
    """The side heard, if it's as long as the one asked for, or why it isn't that one."""
    side, tracks = request["sides"][0]["side"], request["sides"][0]["tracks"]
    found, lengths = songs(levels), [t["seconds"] for t in tracks]
    counted = len(found) == len(tracks)
    listed = sum(lengths) if all(lengths) else None
    music = found[-1][1] - found[0][0] if found else 0
    if listed is None and not counted:
        return (
            f"Heard {len(found)} songs, but side {side} has {len(tracks)}, and Discogs doesn't list every length, so there's no telling "
            f"which is which. Not learned: play side {side} again from its start, or add the lengths on Discogs if its songs run together."
        )
    if not found or (listed is not None and abs(music - listed) > listed * (OFF_COUNTED if counted else OFF)):
        return (
            f"Heard {clock(music)} of music in {len(found)} songs, but side {side} is listed as {clock(listed) + ' in ' if listed else ''}{len(tracks)}. "
            f"Not learned: play side {side} again from its start."
        )
    where = spans(found, lengths)
    rate = SAMPLE_RATE // DOWN
    clips = []
    for a, b in where:
        first = max(a, (a + b - CLIP_S) // 2)
        clips.append(sound[first * rate : (first + CLIP_S) * rate])
    return Heard(Side.learn(sound), where, clips)


def same_title(a: str, b: str) -> bool:
    """The same but for what is added after it, as in "One (Live)" or "One - 2012 Remaster"."""

    def plain(x: str) -> str:
        x = re.split(r"\s+[(\[]|\s+[-–—]\s", x.casefold().replace("&", " and "))[0]
        return "".join(c for c in re.sub(r"^the\s+", "", x.strip()) if c.isalnum())

    return plain(a) == plain(b) != ""


# ── In the service ─────────────────────────────────────────────────────────────


class Learner:
    """Gets every second of sound (audio.py). Does nothing with it unless a side was asked for."""

    def __init__(self, folder: Path, shazam: Recognizer | None = None, clock_: Callable[[], float] = time.monotonic, wall: Callable[[], float] = time.time) -> None:
        self.folder, self.clock, self.wall = folder, clock_, wall
        self.shazam, self.library = shazam, Library(folder)
        self.last = 0.0
        self.quiet = 0
        self.request: dict | None = None
        self.sound: list[np.ndarray] = []
        self.levels: list[float] = []
        self.task: asyncio.Task | None = None

    def drop(self) -> None:
        self.request, self.sound, self.levels = None, [], []

    def hear(self, level: float, mono: np.ndarray) -> None:
        now = self.clock()
        if now - self.last > STALLED_S:
            if self.request:
                note(self.folder, self.request, "The sound broke off, so nothing was learned: play the side again from its start.", self.wall())
            self.drop()
            self.quiet = 0
        self.last = now
        before, self.quiet = self.quiet, self.quiet + 1 if level < SILENCE_DBFS else 0
        if self.request is None:
            if self.quiet or before < BEFORE_S:
                return
            self.request = read_request(self.folder, self.wall())
            if self.request is None:
                return
        self.sound.append(mono)
        self.levels.append(level)
        if self.quiet < AFTER_S and len(self.levels) < LONG_S:
            return
        request, sound, levels = self.request, self.sound, self.levels
        self.drop()
        if self.quiet < AFTER_S:
            note(self.folder, request, f"Heard {LONG_S // 60} minutes without an end, so nothing was learned. Lift the needle when a side is over.", self.wall())
        elif len(levels) - AFTER_S > SHORT_S:
            self.task = asyncio.get_running_loop().create_task(self._learn(request, sound, levels, self.task))

    async def _learn(self, request: dict, sound: list[np.ndarray], levels: list[float], before: asyncio.Task | None) -> None:
        # The side before may still be being checked. Which side this one is depends on how that went.
        if before is not None:
            await before
        current = read_request(self.folder, self.wall())
        if current is None or current["asked"] != request["asked"]:
            return  # nothing more is asked for
        request = current
        try:
            why = await self.learn(request, sound, levels)
            log.info("learned: %s", "a side was heard, but not learned" if why else "a side was learned")
        except Exception as e:  # noqa: BLE001 - a background task: never lose it silently
            log.warning("learned: learning a side failed (%s)", type(e).__name__)
            why = "Something went wrong, so nothing was learned."
        if why:
            note(self.folder, request, why, self.wall())

    async def learn(self, request: dict, sound: list[np.ndarray], levels: list[float]) -> str | None:
        """Learn the side if it's the one asked for. Otherwise, why not."""
        name = f"{request['release']}-{request['sides'][0]['side']}"
        heard = await asyncio.to_thread(lambda: measure(request, slow(sound), levels))
        if isinstance(heard, str):
            return heard
        why = await self.another(request, heard)
        if why:
            return why
        # Read again: the owner may have cancelled, or asked for something else, while it played.
        current = read_request(self.folder, self.wall())
        if not current or current["asked"] != request["asked"]:
            return "That side is no longer asked for."
        await asyncio.to_thread(save, self.folder, name, heard.side, request["album"], heard.where, request["sides"][0]["tracks"])
        note(self.folder, request, f"Learned side {request['sides'][0]['side']}.", self.wall(), learned=True)
        return None

    async def another(self, request: dict, heard: Heard) -> str | None:
        """Two records can be equally long. Is this a side already learned, or one Shazam knows as something else?"""
        side, titles = request["sides"][0]["side"], [t["title"] for t in request["sides"][0]["tracks"]]
        again = f"Not learned: play side {side} from its start."
        # Those still asked for may be learned already, under each other's names: that's why they're asked for again.
        asked = {f"{request['release']}-{s['side']}" for s in request["sides"]}
        known = [m for c in heard.clips if (m := await asyncio.to_thread(self.library.match, c)) and m[0] not in asked]
        if len(known) * 2 >= len(heard.clips) and known:
            return f"That was side {known[0][0].split('-')[1]} of {known[0][1].album}, which is learned already. {again}"
        if self.shazam is None:
            return None
        right, others = 0, []
        for c in heard.clips:
            try:
                m = await self.shazam.recognize(wav_bytes(c, SAMPLE_RATE // DOWN))
            except RecognitionError:
                continue  # the length has to do
            if m and any(same_title(m.title, t) for t in titles):
                right += 1
            elif m:
                others.append(m)
        # Shazam can be wrong once.
        if len(others) > right and len(others) >= min(2, len(heard.clips)):
            return f"That sounded like another record: Shazam knows it as {others[0].title} by {others[0].artist}. {again}"
        return None


def slow(blocks: list[np.ndarray]) -> np.ndarray:
    """A side's int16 seconds at the fingerprints' rate, a minute at a time to spare the Pi's memory."""
    out = []
    for i in range(0, len(blocks), 60):
        # A second more at each end, so the filter has no edge inside the minute.
        first, last = max(0, i - 1), min(len(blocks), i + 61)
        part = down(np.concatenate(blocks[first:last]).astype(np.float32) / 32768)
        start = (i - first) * SAMPLE_RATE // DOWN
        out.append(part[start : start + sum(map(len, blocks[i : i + 60])) // DOWN])
    return np.concatenate(out)


# ── The command ────────────────────────────────────────────────────────────────


def names(artists: list[dict]) -> str:
    """Discogs' credits as printed, without its numbers for acts that share a name: "The Beat (2)"."""
    parts = []
    for a in artists:
        parts += [re.sub(r" \(\d+\)$", "", a.get("anv") or a["name"]), a.get("join") or ""]
    return re.sub(r"\s+,", ",", " ".join(p for p in parts[:-1] if p)).strip()


def listing(release: dict) -> dict[str, list[dict]]:
    """Each side's songs, by the letter their positions start with."""
    sides: dict[str, list[dict]] = {}
    for t in release["tracklist"]:
        # A medley is one song here, where its first part is.
        position = t.get("position") or next((p.get("position") for p in t.get("sub_tracks") or []), None)
        # A1, A-1, AA2 or LP2-C1, but not CD1.
        m = re.match(r"(?:LP ?\d*[ -])?(([A-Z])\2?)(?:[ .-]?\d|\.|$)", position or "")
        if t.get("type_") == "heading" or not m:
            continue
        length = re.fullmatch(r"(?:(\d+):)?(\d+):(\d\d)", t.get("duration") or "")
        h, mins, s = (int(x or 0) for x in length.groups()) if length else (0, 0, 0)
        sides.setdefault(m[1], []).append({"title": t["title"], "artist": names(t.get("artists") or release["artists"]), "seconds": h * 3600 + mins * 60 + s})
    return sides


def fetch(release: int) -> dict:
    """From the Worker, which asks Discogs through the running service (relay.py). The command's wrapper has the settings."""
    url, token = os.environ.get("NS_WORKER_URL", "").rstrip("/"), os.environ.get("NS_INGEST_TOKEN", "")
    if not url or not token:
        sys.exit("Run it as: sudo now-spinning-learn")
    req = urllib.request.Request(f"{url}/api/now-spinning/release/{release}", headers={"Authorization": f"Bearer {token}", "User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def take_test(folder: Path, release: int, side: str, album: str, tracks: list[dict], data: bytes) -> None:
    """Keep a side learned by the first test, so it needn't be played again."""
    with np.load(io.BytesIO(data)) as f:
        rows = [str(x).split("|") for x in f["songs"]]
        if len(rows) != len(tracks):
            sys.exit(f"That file has {len(rows)} songs, and side {side} is listed with {len(tracks)}.")
        save(folder, f"{release}-{side}", Side(f["keys"], f["at"]), album, [(int(a), int(b)) for a, b, *_ in rows], tracks)


def status(folder: Path) -> None:
    sides = Library(folder).sides()
    for name, s in sides:
        print(f"{s.album}, side {name.split('-')[1]}:")
        for x in s.songs:
            print(f"  {clock(x['start']):>5}  {x['title']}")
    r = read_request(folder, time.time())
    if r:
        print(f"Waiting for side {r['sides'][0]['side']} of {r['album']}.")
    elif not sides:
        print("Nothing learned yet.")
    try:
        last = json.loads((folder / "request.json").read_text()).get("note")
    except (OSError, ValueError):
        last = None
    if last:
        print(f"Last: {last}")


def main(argv: list[str] | None = None, get: Callable[[int], dict] = fetch) -> None:
    p = argparse.ArgumentParser(prog="now-spinning-learn", description="Teach Now Spinning a record Shazam doesn't know.")
    p.add_argument("release", type=int, nargs="?", help="the number in the record's Discogs address")
    p.add_argument("side", nargs="*", type=str.upper, help="the sides to learn; all not learned yet if left out")
    p.add_argument("--cancel", action="store_true", help="stop waiting for a side")
    p.add_argument("--from-test", action="store_true", help="take one side from the first test's file, on standard input")
    args = p.parse_args(argv)
    folder = home()
    if args.cancel:
        write_request(folder, None)
        print("Not waiting for a side any more.")
        return
    if args.release is None:
        status(folder)
        return
    try:
        release = get(args.release)
    except OSError as e:
        sys.exit(f"Couldn't get that record from Discogs ({e}). Check the number, and that Now Spinning is running.")
    album, sides = release["title"], listing(release)
    if not sides:
        sys.exit(f"Discogs doesn't say which songs are on which side of {album}.")
    if unknown := [s for s in args.side if s not in sides]:
        sys.exit(f"{album} has no side {', '.join(unknown)}. It has {', '.join(sides)}.")
    if args.from_test:
        if len(args.side) != 1:
            sys.exit("Say which one side the file is.")
        take_test(folder, args.release, args.side[0], album, sides[args.side[0]], sys.stdin.buffer.read())
        r = read_request(folder, time.time())
        if r and r["release"] == args.release:
            write_request(folder, {**r, "sides": [s for s in r["sides"] if s["side"] != args.side[0]]})
        print(f"Side {args.side[0]} of {album} is learned.")
        return
    have = [name for name, _ in Library(folder).sides()]
    todo = args.side or [s for s in sides if f"{args.release}-{s}" not in have]
    if not todo:
        print(f"Every side of {album} is learned already.")
        return
    write_request(folder, {"release": args.release, "album": album, "asked": time.time(), "sides": [{"side": s, "tracks": sides[s]} for s in todo]})
    order = " then ".join(todo)
    print(f"Ready to learn {album}: side {order}.")
    print("Play each from its start to its end, in that order, and lift the needle for half a minute after each.")
    print("Played the wrong one? Ask for it again by its letter (for two mixed up, both letters), and play it.")
    print("You can close this. To see how it went: sudo now-spinning-learn")


if __name__ == "__main__":
    main()
