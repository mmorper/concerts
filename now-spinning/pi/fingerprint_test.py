"""A one-off test: can the Pi recognise a record Shazam doesn't know, by its own fingerprints?

Not part of the service, and install.sh doesn't copy it. Run on the Pi with Phono selected and MULTI
ZONE lit:

    sudo /opt/now-spinning/venv/bin/python -I fingerprint_test.py

It runs in the background as its own systemd unit and shows you what it prints, so a closed terminal
doesn't stop it: run the same command again to see it from the start. It stops the listener while it
runs, since only one program can use the Blackjack, and starts it again at the end. You play one side
through once; it learns the side and saves that. Then it listens, and says every few seconds which song
it thinks is on. With a side already saved it goes straight to listening; add --learn to learn it anew.
It ends after three quiet minutes, or with: sudo systemctl stop fingerprint-test

Sound stays in memory. Only the fingerprints are saved, which can't be turned back into music. Nothing
leaves the Pi.
"""

from __future__ import annotations

import os
import queue
import signal
import subprocess
import sys
import time

import numpy as np

RATE = 44_100
DOWN = 4  # to 11,025 Hz: the music's peaks are nearly all below 5 kHz
FFT, HOP = 1024, 256
FPS = RATE / DOWN / HOP
NEAR_F, NEAR_T = 10, 7  # a peak is the loudest thing this near, in bins and frames
FAN, MAX_DT, MAX_DF = 8, 63, 63
CLIP_S = 12  # what the listener sends Shazam
SILENCE_DBFS = -50.0  # as loop.py
GAP_S = 1  # this much silence parts two songs
SIDE_OVER_S = 25
DONE_S = 180  # this much silence while listening ends the test
UNIT = "fingerprint-test"
# Agreeing pairs a match needs, and how far ahead of the next best place it must be.
MIN_SCORE, MIN_LEAD = 20, 1.5

# The Beat At The BBC, side A, with Discogs' lengths in seconds.
SIDE_A = [("Tears Of A Clown", 173), ("Ranking Full Stop", 182), ("Click Click", 90), ("Mirror In The Bathroom", 144), ("Big Shot", 113)]


# ── Fingerprints ───────────────────────────────────────────────────────────────


def down(mono: np.ndarray) -> np.ndarray:
    """44.1 kHz to 11 kHz, with a plain low-pass so nothing folds back."""
    n = 63
    t = np.arange(n) - n // 2
    fir = np.sinc(t / DOWN * 0.9) * np.hamming(n)
    return np.convolve(mono, (fir / fir.sum()).astype(np.float32), "same")[::DOWN].astype(np.float32)


def spread(a: np.ndarray, by: int, axis: int) -> np.ndarray:
    """The largest value within `by` places along an axis."""
    out = a.copy()
    for d in range(1, by + 1):
        a_, b_ = [slice(None)] * 2, [slice(None)] * 2
        a_[axis], b_[axis] = slice(d, None), slice(None, -d)
        np.maximum(out[tuple(b_)], a[tuple(a_)], out=out[tuple(b_)])
        np.maximum(out[tuple(a_)], a[tuple(b_)], out=out[tuple(a_)])
    return out


def peaks(audio: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(frame, bin) of each peak, in time order."""
    if len(audio) < FFT:
        return np.empty(0, int), np.empty(0, int)
    frames = np.lib.stride_tricks.sliding_window_view(audio, FFT)[::HOP]
    spec = np.log(np.abs(np.fft.rfft(frames * np.hanning(FFT).astype(np.float32), axis=1)).astype(np.float32) + 1e-6)
    top = spread(spread(spec, NEAR_F, 1), NEAR_T, 0)
    keep = (spec == top) & (spec > np.median(spec, axis=1, keepdims=True) + 2.0)
    keep[:, :4] = False  # rumble and hum
    return np.nonzero(keep)


def pairs(audio: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Fingerprints: two peaks and the time between them as one number, and the frame each starts at."""
    t, f = peaks(audio)
    keys, at = [], []
    made = np.zeros(len(t), int)
    for ahead in range(1, 60):
        if ahead >= len(t):
            break
        dt, df = t[ahead:] - t[:-ahead], f[ahead:] - f[:-ahead]
        ok = (dt > 0) & (dt <= MAX_DT) & (np.abs(df) <= MAX_DF) & (made[:-ahead] < FAN)
        made[:-ahead][ok] += 1
        keys.append((f[:-ahead][ok] << 13) | ((df[ok] + 64) << 6) | dt[ok])
        at.append(t[:-ahead][ok])
    if not keys:
        return np.empty(0, int), np.empty(0, int)
    return np.concatenate(keys), np.concatenate(at)


class Side:
    """One learned side."""

    def __init__(self, keys: np.ndarray, at: np.ndarray) -> None:
        order = np.argsort(keys, kind="stable")
        self.keys, self.at = keys[order], at[order]

    @classmethod
    def learn(cls, audio: np.ndarray) -> Side:
        """A minute at a time, with some overlap, so the Pi's memory isn't filled."""
        step, extra = int(60 * FPS), int(5 * FPS)
        keys, at = [], []
        for first in range(0, max(1, len(audio) // HOP), step):
            k, t = pairs(audio[first * HOP : (first + step + extra) * HOP + FFT])
            mine = t < step
            keys.append(k[mine])
            at.append(t[mine] + first)
        return cls(np.concatenate(keys), np.concatenate(at))

    def find(self, clip: np.ndarray) -> tuple[float, int, float]:
        """(seconds into the side where the clip starts, agreeing pairs, how far ahead of the next best)."""
        keys, at = pairs(clip)
        lo, hi = np.searchsorted(self.keys, keys, "left"), np.searchsorted(self.keys, keys, "right")
        n = hi - lo
        if not n.sum():
            return 0.0, 0, 0.0
        index = np.repeat(lo - np.concatenate(([0], np.cumsum(n)[:-1])), n) + np.arange(n.sum())
        where = self.at[index] - np.repeat(at, n)
        first = where.min()
        votes = np.convolve(np.bincount(where - first), [1, 1, 1], "same")  # a turntable drifts a frame or so
        best = int(votes.argmax())
        score = int(votes[best])
        rest = votes.copy()
        rest[max(0, best - 3) : best + 4] = 0
        return (best + first) / FPS, score, score / max(1, int(rest.max()))


def songs(levels: list[float]) -> list[tuple[int, int]]:
    """(start, end) of each stretch of sound of 20 s or more, in seconds, from one level a second."""
    out: list[tuple[int, int]] = []
    start, quiet = None, 0
    for i, db in enumerate([*levels, *[-99.0] * (GAP_S + 1)]):
        if db >= SILENCE_DBFS:
            start = i if start is None else start
            quiet = 0
        elif start is not None:
            quiet += 1
            if quiet >= GAP_S:
                end = i - quiet + 1
                if end - start >= 20:
                    out.append((start, end))
                start = None
    return out


def name_songs(found: list[tuple[int, int]], listed: list[tuple[str, int]]) -> list[tuple[int, int, str]]:
    """Names by order where the silences give the right number of songs; else by the listed lengths, stretched to fit."""
    if len(found) == len(listed) or not found:
        return [(a, b, listed[i][0]) for i, (a, b) in enumerate(found)]
    first, last = found[0][0], found[-1][1]
    fit = (last - first) / sum(n for _, n in listed)
    out, at = [], float(first)
    for name, length in listed:
        out.append((round(at), round(at + length * fit), name))
        at += length * fit
    return out


# ── On the Pi ──────────────────────────────────────────────────────────────────

clock = lambda s: f"{int(s) // 60}:{int(s) % 60:02d}"  # noqa: E731


def dbfs(x: np.ndarray) -> float:
    return float(20 * np.log10(max(np.sqrt(np.mean(np.square(x))), 1e-6)))


class Ears:
    """One second of sound at a time."""

    def __init__(self) -> None:
        sys.path.insert(0, "/opt/now-spinning/app")
        import sounddevice as sd
        from now_spinning.audio import find_device

        self.q: queue.Queue[np.ndarray] = queue.Queue()
        self.stream = sd.InputStream(
            device=find_device(os.environ.get("NS_AUDIO_DEVICE") or "Blackjack"), samplerate=RATE, channels=2, dtype="float32", blocksize=RATE,
            callback=lambda data, *_: self.q.put(data.copy()),
        )
        self.stream.start()

    def second(self) -> tuple[np.ndarray, float]:
        data = self.q.get(timeout=10)
        return data.mean(axis=1), dbfs(data)


def learn(ears: Ears, listed: list[tuple[str, int]]) -> tuple[Side, list[tuple[int, int, str]]]:
    print("\n1. Put the needle down at the start of side A and play it to the end.")
    print("   Lift it when the side is over.\n")
    sound: list[np.ndarray] = []
    levels: list[float] = []
    quiet = 0
    while True:
        mono, db = ears.second()
        if not levels and db < SILENCE_DBFS:
            continue  # not started
        if not levels:
            print("   Hearing it. Learning…")
        sound.append(mono)
        levels.append(db)
        quiet = quiet + 1 if db < SILENCE_DBFS else 0
        if len(levels) % 30 == 0:
            print(f"   {clock(len(levels))}  level {db:.0f} dB", flush=True)
        if quiet >= SIDE_OVER_S and len(levels) > 90:
            break
    began = time.monotonic()
    side = Side.learn(down(np.concatenate(sound)))
    found = songs(levels)
    print(f"\n   Learned {clock(len(levels))} of sound: {len(side.keys):,} fingerprints, worked out in {time.monotonic() - began:.0f} s.")
    print(f"   Songs found by the silences between them: {len(found)} (the record lists {len(listed)}).")
    if len(found) != len(listed):
        print("   Not the same number, so the names below go by the listed lengths and may be off near the joins.")
    named = name_songs(found, listed)
    for a, b, name in named:
        print(f"     {clock(a):>5}  {name}  ({clock(b - a)})")
    return side, named


def listen(ears: Ears, side: Side, named: list[tuple[int, int, str]]) -> None:
    print("\n2. Now play any song from side A again, from anywhere in it. Try a few.")
    print("   Then play a different record for a minute: it should say \"not this side\".")
    print("   When you're done, lift the needle. The test ends after three quiet minutes.\n")
    blocks: list[np.ndarray] = []
    since = quiet = 0
    while quiet < DONE_S:
        mono, db = ears.second()
        if db < SILENCE_DBFS:
            blocks, since = [], 0
            quiet += 1
            continue
        quiet = 0
        blocks = [*blocks, mono][-CLIP_S:]
        since += 1
        if since < CLIP_S or (since - CLIP_S) % 5:
            continue
        began = time.monotonic()
        at, score, lead = side.find(down(np.concatenate(blocks)))
        took = time.monotonic() - began
        now = at + CLIP_S
        if score >= MIN_SCORE and lead >= MIN_LEAD:
            name, start = next(((n, a) for a, b, n in named if a - 2 <= now <= b + 2), ("between songs", 0))
            print(f"   {name}, {clock(max(0, now - start))} in   (score {score}, {lead:.1f}x, {took:.1f} s)", flush=True)
        else:
            print(f"   not this side   (score {score}, {lead:.1f}x, {took:.1f} s)", flush=True)


def saved_at() -> tuple[str, int, int]:
    """In the home of whoever ran it, so the side needn't be learned again."""
    import pwd

    who = pwd.getpwnam(os.environ.get("SUDO_USER") or "root")
    return os.path.join(who.pw_dir, "side-a-fingerprints.npz"), who.pw_uid, who.pw_gid


def save(side: Side, named: list[tuple[int, int, str]]) -> None:
    path, uid, gid = saved_at()
    np.savez_compressed(path, keys=side.keys, at=side.at, songs=np.array([f"{a}|{b}|{n}" for a, b, n in named]))
    os.chown(path, uid, gid)
    print(f"   Saved the fingerprints to {path} (no sound is saved).")


def load(path: str) -> tuple[Side, list[tuple[int, int, str]]]:
    with np.load(path) as f:
        side = Side(f["keys"], f["at"])
        rows = [str(row).split("|", 2) for row in f["songs"]]
    print(f"\n1. Side A is already learned: {len(side.keys):,} fingerprints.")
    return side, [(int(a), int(b), n) for a, b, n in rows]


def start(anew: bool) -> None:
    """Run the test in the background, then show what it prints. If it's already running, only show it."""
    if subprocess.run(["systemctl", "is-active", "--quiet", UNIT]).returncode != 0:
        subprocess.run(
            ["systemd-run", "--quiet", "--collect", f"--unit={UNIT}", f"--setenv=SUDO_USER={os.environ.get('SUDO_USER') or 'root'}",
             sys.executable, "-Iu", os.path.abspath(__file__), "--run", *(["--learn"] if anew else [])],
            check=True,
        )
    run = subprocess.run(["systemctl", "show", "--value", "-p", "InvocationID", UNIT], capture_output=True, text=True).stdout.strip()
    print("The test runs in the background. If this session closes, run the same command to see it again.", flush=True)
    os.execvp("journalctl", ["journalctl", "-f", "-n", "all", "-o", "cat", *([f"_SYSTEMD_INVOCATION_ID={run}"] if run else ["-u", UNIT])])


def test(anew: bool) -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    listener = "now-spinning"
    try:
        print("Stopping the Now Spinning listener for the test…")
        subprocess.run(["systemctl", "stop", listener], check=True)
        ears = Ears()
        path = saved_at()[0]
        if os.path.exists(path) and not anew:
            side, named = load(path)
        else:
            side, named = learn(ears, SIDE_A)
            save(side, named)
        listen(ears, side, named)
    except queue.Empty:
        print("No sound is arriving from the Blackjack.")
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        on = subprocess.run(["systemctl", "start", listener]).returncode == 0
        print("The test is over, and the Now Spinning listener is running again. Press Ctrl-C to leave." if on else f"The listener didn't start again. Run: sudo systemctl start {listener}")


if __name__ == "__main__":
    if os.geteuid() != 0:
        sys.exit("Run it with sudo: it stops the listener and starts it again.")
    (test if "--run" in sys.argv else start)("--learn" in sys.argv)
