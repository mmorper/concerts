"""Original music and sound effects for the Now Spinning film, written from scratch: no samples.

Needs numpy and ffmpeg:  python3 make-audio.py   -> mix.mp3
The same band as "The missing record" (sequenced bass, drum machine with a gated snare, string
machine, chorused guitar, square-wave lead) playing a different song: E minor into D major, 120 bpm.
Two beats are one second, and every cut in film.js lands on a beat. The song plays from the
first frame to the last: scenes change the arrangement, not whether it plays.
"""
import os, subprocess, wave
from functools import lru_cache
import numpy as np

SR, DUR, B = 44100, 71.0, 60 / 120
N = int(SR * DUR)
OPEN = 24   # beats in the opening. Beat 0 is where the story starts, so the opening counts from -24.
LATE = 0   # beats added to everything placed after the 1985 stop (set below)
rng = np.random.default_rng(84)
music, verb, echo, fx, gated = (np.zeros((N, 2)) for _ in range(5))

def hz(m): return 440 * 2 ** ((m - 69) / 12)
def t(d): return np.arange(int(SR * d)) / SR
def lp(x, c):
    f = np.fft.rfftfreq(len(x), 1 / SR); return np.fft.irfft(np.fft.rfft(x) / np.sqrt(1 + (f / c) ** 4), len(x))
def hp(x, c): return x - lp(x, c)
def noise(d): return rng.normal(size=int(SR * d))
def put(x, beat, g=1.0, pan=0.0, rev=0.0, dly=0.0, bus=None):
    i = int((beat + OPEN + LATE) * B * SR)
    if i >= N: return
    x = x[: N - i] * g
    st = np.stack([x * np.cos((pan + 1) * np.pi / 4), x * np.sin((pan + 1) * np.pi / 4)], 1)
    (music if bus is None else bus)[i:i + len(x)] += st
    if rev: verb[i:i + len(x)] += st * rev
    if dly: echo[i:i + len(x)] += st * dly

def osc(f, a, cut, shape="saw", q=0.0, detune=0.0):
    """Band-limited saw or square through a moving low-pass (cut: Hz, one value or one per sample)."""
    ph = 2 * np.pi * np.cumsum(np.broadcast_to(f * (1 + detune), a.shape)) / SR
    x = np.zeros(len(a)); top = np.max(f)
    for k in range(1, int(min(48, 14000 / top)) + 1, 2 if shape == "square" else 1):
        r = k * top / cut
        x += np.sin(k * ph) / k * (1 + q * np.exp(-((r - 1) * 3) ** 2)) / np.sqrt(1 + r ** 6)
    return x

# ── The band ──────────────────────────────────────────────────────────────────
@lru_cache(None)
def seq(n, open_=1.0):   # sequenced analogue bass
    a = t(0.2); cut = 180 + 1700 * open_ * np.exp(-a * 17)
    return (osc(hz(n), a, cut, q=1.1) + 0.5 * osc(hz(n), a, cut, "square", detune=0.004)) * np.minimum(1, a / 0.003) * np.clip((0.2 - a) / 0.05, 0, 1)
@lru_cache(None)
def strings(notes, beats, bright=2600):   # string machine: detuned saws, ensemble wobble
    a = t(beats * B + 0.5); x = 0
    for i, n in enumerate(notes):
        for v, d in enumerate((-0.0055, 0.0005, 0.006)):
            x = x + osc(hz(n) * (1 + 0.0022 * np.sin(2 * np.pi * (0.7 + 0.35 * v) * a + i + 2 * v)), a, bright, detune=d)
    return hp(x, 220) * np.minimum(1, a / 0.16) * np.clip((a[-1] - a) / 0.5, 0, 1) / (3 * len(notes))
@lru_cache(None)
def guitar(n, d=0.42):   # clean, picked and chorused
    a = t(d); x = 0
    for det in (-0.003, 0.003):
        x = x + sum(np.sin(2 * np.pi * hz(n) * (1 + det) * k * a) * np.sin(np.pi * k * 0.19) / k * np.exp(-a * (5 + 2.2 * k)) for k in range(1, 15))
    return hp(x, 250) * np.minimum(1, a / 0.002)
def lead(n, beats, prev=None):   # square and saw, with a little glide and late vibrato
    a = t(beats * B * 0.94 + 0.08); f0 = hz(prev if prev else n)
    f = hz(n) + (f0 - hz(n)) * np.exp(-a * 45); f = f * (1 + 0.005 * np.sin(2 * np.pi * 5.4 * a) * np.clip((a - 0.25) * 4, 0, 1))
    cut = 1500 + 1500 * np.exp(-a * 5)
    return (osc(f, a, cut, "square") + 0.6 * osc(f, a, cut, detune=0.006)) * np.minimum(1, a / 0.008) * np.clip((a[-1] - a) / 0.08, 0, 1)
@lru_cache(None)
def kick():
    a = t(0.3); return np.sin(2 * np.pi * (52 * a + 5.5 * (1 - np.exp(-a * 42)))) * np.exp(-a * 11) + hp(noise(0.3), 2500) * np.exp(-a * 260) * 0.25
@lru_cache(None)
def snare():
    a = t(0.3); return lp(hp(noise(0.3), 700), 7500) * np.exp(-a * 17) * 0.55 + np.sin(2 * np.pi * (175 * a + 1.6 * (1 - np.exp(-a * 50)))) * np.exp(-a * 19) * 0.8
@lru_cache(None)
def clap():
    a = t(0.25); return lp(hp(noise(0.25), 900), 5000) * sum(np.exp(-np.clip(a - s, 0, 9) * r) * (a >= s) for s, r in ((0, 190), (0.011, 190), (0.022, 24))) * 0.5
@lru_cache(None)
def hat(open_=False):
    d = 0.24 if open_ else 0.06; a = t(d); return hp(noise(d), 7500) * np.exp(-a * (15 if open_ else 80))
def tom(f, d=0.42):
    a = t(d); return np.sin(2 * np.pi * (f * a + f / 22 * (1 - np.exp(-a * 16)))) * np.exp(-a * 7.5) + lp(noise(d), 2200) * np.exp(-a * 45) * 0.3
def stab(notes, d=0.5):
    a = t(d); return sum(osc(hz(n), a, 500 + 4200 * np.exp(-a * 9), detune=e) for n in notes for e in (-0.005, 0.005)) * np.exp(-a * 5.5) * np.minimum(1, a / 0.003) / len(notes)
def sweep(d, up=True):
    a = t(d); p = a / d; x = noise(d); lo, hi = lp(x, 500), hp(lp(x, 5000), 700)
    return (lo * (1 - p) + hi * p if up else hi * (1 - p) + lo * p) * np.sin(np.pi * p) ** 2

# Em G Bm A, then the chorus: D A Em G
VERSE = [((55, 59, 64, 67), 28), ((55, 59, 62, 67), 31), ((54, 59, 62, 66), 35), ((57, 61, 64, 69), 33)]
CHORUS = [((57, 62, 66, 69), 38), ((57, 61, 64, 69), 33), ((55, 59, 64, 67), 28), ((55, 59, 62, 67), 31)]
# The hook: (beat, note, beats)
HOOK = [(0, 66, .75), (.75, 69, .75), (1.5, 74, 1), (2.5, 73, .5), (3, 69, 1), (4, 71, .75), (4.75, 69, .75), (5.5, 64, 1.5), (7, 66, .5), (7.5, 69, .5),
        (8, 71, .75), (8.75, 74, .75), (9.5, 76, 1), (10.5, 74, .5), (11, 71, 1), (12, 74, .75), (12.75, 71, .75), (13.5, 69, 1.5), (15, 67, .5), (15.5, 69, .5)]
HOOK2 = [(0, 78, 1.5), (1.5, 76, .5), (2, 74, 1), (3, 69, 1), (4, 76, 1.5), (5.5, 73, .5), (6, 69, 1.5), (7.5, 71, .5),
         (8, 71, .75), (8.75, 74, .75), (9.5, 76, 1), (10.5, 78, .5), (11, 76, 1), (12, 74, .75), (12.75, 71, .75), (13.5, 74, 2)]
QUIET = [(0, 71, 1.5), (1.5, 74, .5), (2, 73, 1), (3, 71, 1), (4, 69, 3)]

def play(at, beats, chords, parts, big=1.0):
    """parts: name -> the beat it comes in on."""
    on = lambda p, w: p in parts and w >= parts[p] - 1e-6
    for i in range(int(beats * 4)):
        w = at + i / 4; notes, root = chords[int((w - at) // 4) % len(chords)]; s = i % 16
        if on("bass", w): put(seq(root + (12 if s % 4 == 2 or s in (7, 15) else 0), 1.0 if s % 4 == 0 else 0.62), w, 0.15 * big)
        if on("kick", w) and s in (0, 4, 8, 12): put(kick(), w, 0.62 * big)
        if on("snare", w) and s in (4, 12):
            put(snare(), w, 0.5 * big); put(snare(), w, 0.5 * big, bus=gated); put(clap(), w, 0.16 * big, 0.15)
        if on("hat", w): put(hat(s % 4 == 2), w, (0.17 if s % 4 == 2 else 0.10 if s % 2 == 0 else 0.055), 0.3)
        if on("guitar", w) and s in (2, 3, 6, 9, 11, 14): put(guitar(notes[(s * 5) % 4] + 12), w, 0.17 * big, -0.55, 0.15, 0.3)
        if on("strings", w) and s == 0: put(strings(notes, 4), w, 0.30 * big, 0.1, 0.35)
def sing(at, tune, g, end=99):
    prev = None
    for b, n, d in tune:
        if at + b < end: put(lead(n, d, prev), at + b, g, 0.08, 0.2, 0.35)
        prev = n

# ── The film ──────────────────────────────────────────────────────────────────
ALL = ("strings", "kick", "bass", "snare", "hat", "guitar")
# (Times are the story's, which starts twelve seconds in.)
# -0:12 Didn't we see them live? A record is playing at home: strings and a soft bass, then the guitar
play(-24, 12, VERSE, {"strings": -24, "bass": -24, "guitar": -20}, 0.72)
put(guitar(71), -19.2, 0.1, 0.3, 0.5, 0.5); put(guitar(74), -18.7, 0.1, 0.4, 0.5, 0.5); put(sweep(1.0), -14, 0.14, bus=fx)
# -0:06 This is Now Spinning: the bass, strings and guitar of the song, with a small tune, before the drums arrive
play(-12, 16, VERSE, {"strings": -12, "bass": -12, "guitar": -12, "hat": -8}, 0.9)
sing(-12, QUIET, 0.075); sing(-4, QUIET[:4], 0.075)
put(sweep(0.8), -9.4, 0.12, bus=fx); put(stab((64, 71, 76), 1.0), -8, 0.16, 0.4, 0.5, 0.5)      # the TV answers
put(sweep(2.0), 0, 0.26, bus=fx)
for i, w in enumerate((3, 3.25, 3.5, 3.75)): put(tom(130 + 20 * i), w, 0.3, -0.3 + 0.2 * i)
crackle = np.zeros(N)
for p in rng.uniform(0, 124 * B, 930): crackle[int(p * SR)] += rng.normal() * 0.9
crackle = np.convolve(crackle, np.exp(-np.arange(60) / 9))[:N]
put(crackle * np.interp(np.arange(N) / SR, [0, 17, 24, 62], [1, 1, .35, .2]), -OPEN, 0.08, bus=fx)
# 0:02 The needle lands, and the drums with it
put(kick(), 4, 0.42, bus=fx); put(hp(noise(0.06), 900) * np.exp(-t(0.06) * 90), 4, 0.16, bus=fx)
play(4, 8, VERSE[2:], {"strings": 4, "bass": 4, "kick": 4, "hat": 4, "guitar": 4, "snare": 8}, 0.95)
# 0:06 It listens: twelve ticks, one a beat
play(12, 12, VERSE, {"strings": 12, "bass": 12, "kick": 12, "snare": 12, "hat": 12, "guitar": 16})
for i in range(12): put(np.sin(2 * np.pi * hz(83 if i < 11 else 88) * t(0.12)) * np.exp(-t(0.12) * 38), 12 + i, 0.10, -0.6 + 0.11 * i, 0.3, 0.2, bus=fx)
# 0:12 The fingerprint, and at 0:15 the name
put(sweep(0.9), 23, 0.22, bus=fx)
play(24, 12, VERSE, dict.fromkeys(ALL, 0))
for i, n in enumerate((64, 67, 71, 74, 76, 79)): put(guitar(n), 28 + i / 4, 0.12, -0.5 + 0.2 * i, 0.4, 0.4)
put(stab((59, 64, 67, 71), 1.0), 30, 0.17, rev=0.5, dly=0.5); put(sweep(0.8), 28.4, 0.2, bus=fx)
# 0:18 Were we there? Three shows light up, at 0:21, 0:21.5 and 0:22
play(36, 12, VERSE, dict.fromkeys(ALL, 0))
put(sweep(1.0), 35, 0.2, bus=fx)
for w, ns in ((42, (62, 69)), (43, (64, 71)), (44, (66, 74))): put(stab(ns, 1.0), w, 0.16, -0.5 if w < 44 else 0.5, 0.6, 0.6)
# 0:24 1984. The drums step back; the bass, strings and a small tune carry on
play(48, 12, VERSE, {"strings": 48, "bass": 48, "kick": 48, "guitar": 52}, 0.92)
put(tom(82, 0.9), 48, 0.5, rev=0.5); sing(48, QUIET, 0.085)
# 0:27 1985: a second hit, and the tune starts again
put(tom(98, 0.9), 54, 0.4, rev=0.5); put(stab((61, 64, 69), 1.0), 54, 0.12, rev=0.5, dly=0.4); sing(56, QUIET[:4], 0.085)
LATE = 4
# 0:28 The years race by
play(56, 4, [VERSE[3]], dict.fromkeys(ALL, 0))
put(sweep(2.0), 56, 0.42, bus=fx)
for i in range(8): put(snare(), 58 + i / 4, 0.12 + 0.035 * i, bus=gated); put(tom(105 + 11 * i), 58 + i / 4, 0.15 + 0.03 * i, -0.5 + 0.14 * i)
# 0:30 Glasgow: the chorus, right through the TV and the three records
def crash(w, g=0.10): put(hp(noise(1.6), 4000) * np.exp(-t(1.6) * 3.2), w, g, rev=0.3)
play(60, 40, CHORUS, dict.fromkeys(ALL, 0), 1.12)
sing(60, HOOK, 0.125); sing(76, HOOK2, 0.12); sing(92, HOOK[:10], 0.10)
crash(60, 0.13); crash(76); crash(90, 0.08); put(sweep(1.0, False), 74, 0.24, bus=fx)
for w, ns in ((92, (62, 69, 74)), (94, (64, 69, 73)), (96, (64, 71, 76))): put(stab(ns, 0.8), w, 0.14, (w - 94) * 0.3, 0.5, 0.4)
for i, w in enumerate((99, 99.25, 99.5, 99.75)): put(tom(190 - 28 * i), w, 0.4, -0.3 + 0.2 * i); put(tom(190 - 28 * i), w, 0.3, bus=gated)
# 0:50 The close: the band plays on, thinning out under a held chord
crash(100, 0.12); put(kick(), 100, 0.4)
play(100, 8, [CHORUS[0], CHORUS[3]], {"bass": 100, "kick": 100, "hat": 100, "guitar": 100}, 0.85)
put(strings((50, 57, 62, 66, 69), 14, 2000), 100, 0.32, rev=0.5)
sing(100, [(0, 66, .75), (.75, 69, .75), (1.5, 74, 1), (2.5, 73, .5), (3, 69, 2), (8, 66, .75), (8.75, 69, .75), (9.5, 74, 4)], 0.09)
for i in range(20): put(seq(38 if i % 4 != 2 else 50, 0.5), 108 + i / 4, 0.12 * (1 - i / 22))

# ── The desk ──────────────────────────────────────────────────────────────────
def conv(x, ir):
    size = 2 ** int(np.ceil(np.log2(len(x) + len(ir)))); return np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[:len(x)]
def room(d, decay, bright):
    ir = lp(rng.normal(size=int(SR * d)), bright) * np.exp(-t(d) * decay); return ir / np.sqrt((ir ** 2).sum())
out = music + fx
step = int(0.75 * B * SR)                           # dotted-eighth echo, side to side
for k in range(1, 6): out[k * step:] += np.roll(echo, k, axis=1)[:-k * step] * 0.62 ** k * (1 if k % 2 else 0.9)
for c in range(2):
    out[:, c] += 0.5 * conv(verb[:, c], room(1.8, 3.2, 5000))
    plate = room(0.23, 1.5, 6000); plate[-400:] *= np.linspace(1, 0, 400); out[:, c] += 0.55 * conv(gated[:, c], plate)   # the gated snare
out *= np.clip((DUR - np.arange(N) / SR) / 2.2, 0, 1)[:, None]
out = np.tanh(out * 1.3 / np.quantile(np.abs(out), 0.9992)) / np.tanh(1.3)
here = os.path.dirname(os.path.abspath(__file__)); tmp = os.path.join(here, "mix.wav")
with wave.open(tmp, "wb") as f:
    f.setnchannels(2); f.setsampwidth(2); f.setframerate(SR); f.writeframes((np.clip(out, -1, 1) * 0.9 * 32767).astype("<i2").tobytes())
subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp, "-af", "bass=g=-3.5:f=110,treble=g=6:f=3000,volume=-3dB,lowpass=f=16000,alimiter=limit=0.75:level=false", "-ar", "44100", "-b:a", "192k", os.path.join(here, "mix.mp3")], check=True)
os.remove(tmp)
