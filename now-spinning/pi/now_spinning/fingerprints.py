"""Our own fingerprints, for records Shazam doesn't know: learn a side once, recognise it after.

The same idea as Shazam's: the loudest points of the sound, in pairs. A pair is one number, and a clip
is on a side when many of its pairs are there, all the same distance apart in time. It knows a
recording, not a song: another version of the same song doesn't match. Fingerprints can't be turned
back into music.

Pure numpy, no I/O. Tried on the Pi with a side Shazam didn't know (2026-12-30): right on all 36 clips,
with 210 agreeing pairs or more, and never more than 3 on another record. Learning a side: learn.py.
"""

from __future__ import annotations

import numpy as np

from .loop import SILENCE_DBFS
from .recognition import SAMPLE_RATE

DOWN = 4  # to 11,025 Hz: the music's peaks are nearly all below 5 kHz
FFT, HOP = 1024, 256
FPS = SAMPLE_RATE / DOWN / HOP
NEAR_F, NEAR_T = 10, 7  # a peak is the loudest thing this near, in bins and frames
FAN, MAX_DT, MAX_DF = 8, 63, 63
GAP_S = 1  # this much silence parts two songs
SONG_S = 20  # a shorter sound isn't a song
# Agreeing pairs a match needs, and how far ahead of the next best place it must be.
MIN_SCORE, MIN_LEAD = 40, 1.5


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
    """(start, end) of each stretch of sound long enough to be a song, in seconds, from one level a second."""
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
                if end - start >= SONG_S:
                    out.append((start, end))
                start = None
    return out


def spans(found: list[tuple[int, int]], lengths: list[int]) -> list[tuple[int, int]]:
    """Where each listed song is: as the silences give them if there are as many as listed, else by the
    listed lengths, stretched to fit. The caller checks that one of the two will do."""
    if len(found) == len(lengths):
        return found
    first, last = found[0][0], found[-1][1]
    fit = (last - first) / sum(lengths)
    ends = first + np.cumsum([0, *lengths]) * fit
    return [(round(a), round(b)) for a, b in zip(ends, ends[1:])]
