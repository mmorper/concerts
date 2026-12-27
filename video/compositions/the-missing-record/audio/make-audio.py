"""Original music and sound effects for "The missing record", written from scratch: no samples.

Needs numpy and ffmpeg:  python3 make-audio.py   -> mix.mp3
UK new wave, 1983: a sequenced synth bass, a drum machine with a gated snare, string machine,
chorused guitar and a square-wave lead, in A minor at 112 bpm. No bells.
Times are in beats and match film.js. The groove never stops, but for a short breath as the record falls.
"""
import os, subprocess, wave
from functools import lru_cache
import numpy as np

OPEN = 12   # beats of opening before the film's beat 0
SR, DUR, B = 44100, 56.5, 60 / 112
N = int(SR * DUR)
rng = np.random.default_rng(83)
music, verb, echo, fx, gated = (np.zeros((N, 2)) for _ in range(5))

def hz(m): return 440 * 2 ** ((m - 69) / 12)
def t(d): return np.arange(int(SR * d)) / SR
def lp(x, c):
    f = np.fft.rfftfreq(len(x), 1 / SR); return np.fft.irfft(np.fft.rfft(x) / np.sqrt(1 + (f / c) ** 4), len(x))
def hp(x, c): return x - lp(x, c)
def noise(d): return rng.normal(size=int(SR * d))
def put(x, beat, g=1.0, pan=0.0, rev=0.0, dly=0.0, bus=None):
    i = int((beat + OPEN) * B * SR)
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

# Am F Dm Em, then the lift: F G Am C
VERSE = [((57, 60, 64, 69), 33), ((57, 60, 65, 69), 29), ((57, 62, 65, 69), 38), ((55, 59, 64, 67), 28)]
LIFT = [((57, 60, 65, 69), 29), ((55, 59, 62, 67), 31), ((57, 60, 64, 69), 33), ((55, 60, 64, 67), 36), ((57, 60, 65, 69), 29)]
# The hook: (beat, note, beats)
HOOK = [(0, 69, .5), (.5, 72, .5), (1, 71, .75), (1.75, 67, .75), (2.5, 69, 1.5), (4, 65, .5), (4.5, 69, .5), (5, 67, .75), (5.75, 64, .75), (6.5, 65, 1.5),
        (8, 69, .5), (8.5, 72, .5), (9, 74, .75), (9.75, 72, .75), (10.5, 69, 1.5), (12, 71, .5), (12.5, 67, .5), (13, 64, 1.75)]
HOOK2 = [(0, 72, .5), (.5, 76, .5), (1, 77, .75), (1.75, 76, .75), (2.5, 72, 1.5), (4, 74, .5), (4.5, 71, .5), (5, 74, .75), (5.75, 71, .75), (6.5, 67, 1.5),
         (8, 69, .5), (8.5, 72, .5), (9, 76, .75), (9.75, 74, .75), (10.5, 72, 1.5), (12, 76, .5), (12.5, 74, .5), (13, 72, .75), (13.75, 67, 1.75), (16, 69, .5), (16.5, 72, .5), (17, 69, 2.5)]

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
# The band plays from the first frame to the last. While the shelf shows, before the needle, it is a little muffled.
NEEDLE, HOLD, LAND = 15.5, 59.25, 60
play(-OPEN, OPEN, [VERSE[0], VERSE[1], VERSE[3]], {"strings": -12, "bass": -12, "kick": -12, "hat": -12, "snare": -8, "guitar": -8})
play(0, 16, VERSE, dict.fromkeys(("strings", "bass", "hat", "kick", "snare"), 0))
put(stab((57, 60, 63), 0.9), 4.64, 0.16, rev=0.6, dly=0.5)                         # "What happens when …?"
put(sweep(1.2), 10.2, 0.16, bus=fx)
# The needle: the music opens up
put(kick(), NEEDLE, 0.35, bus=fx); put(hp(noise(0.06), 900) * np.exp(-t(0.06) * 90), NEEDLE, 0.12, bus=fx)
crackle = np.zeros(N)
for p in rng.uniform(15.5 * B, 56 * B, int(40.5 * B * 16)): crackle[int(p * SR)] += rng.normal() * 0.9
crackle = np.convolve(crackle, np.exp(-np.arange(60) / 9))[:N]; gate = (np.arange(N) > 15.5 * B * SR) & (np.arange(N) < 56 * B * SR)
put(crackle + hp(rng.normal(size=N), 2500) * 0.006 * gate, 0, 0.07, bus=fx)
# Clues land on 23, 25, 27, 29, 31, each with a stab; the guitar joins on the third, the lead after the fifth.
play(16, 32, VERSE, {"strings": 16, "bass": 16, "kick": 16, "hat": 16, "snare": 16, "guitar": 27})
for w, n in zip((23, 25, 27, 29, 31), ((57, 64), (60, 67), (62, 69), (64, 71), (69, 76))): put(stab(n), w, 0.16, 0, 0.4, 0.45)
for w, f in ((31, 190), (31.25, 190), (31.5, 140), (31.75, 105)): put(tom(f), w, 0.40, (190 - f) / 170 - 0.2); put(tom(f), w, 0.3, bus=gated)
sing(32, HOOK, 0.105)
# The question: the lead rests, the band keeps going
play(48, 11.25, VERSE, {"strings": 48, "bass": 48, "kick": 48, "hat": 48, "snare": 48, "guitar": 48})
# One press
a = t(0.09); put(lp(hp(noise(0.09), 1500) * np.exp(-a * 150) * 0.6 + np.sin(2 * np.pi * 1500 * a) * np.exp(-a * 110) * 0.7 + np.sin(2 * np.pi * 200 * a) * np.exp(-a * 55), 9000), 56, 0.62, rev=0.4, bus=fx)
put(sweep(1.6), 56.4, 0.22, bus=fx)
for i, w in enumerate((58, 58.25, 58.5, 58.75, 59)): put(tom(100 + 16 * i), w, 0.26 + 0.04 * i, -0.4 + 0.2 * i); put(tom(100 + 16 * i), w, 0.24, bus=gated)
# The one pause: the band holds its breath while the record falls (HOLD to LAND, cut at the desk)
# On the shelf: the whole band
a = t(1.6); put(np.sin(2 * np.pi * (40 * a + 5 * (1 - np.exp(-a * 14)))) * np.exp(-a * 3), 60, 0.45, bus=fx); put(hp(noise(1.6), 4000) * np.exp(-a * 3.2), 60, 0.10, rev=0.3)
play(60, 20, LIFT, dict.fromkeys(("strings", "kick", "bass", "snare", "hat", "guitar"), 60), 1.12)
sing(60, HOOK2, 0.13)
for i, w in enumerate((79, 79.25, 79.5, 79.75)): put(tom(190 - 28 * i), w, 0.4, -0.3 + 0.2 * i); put(tom(190 - 28 * i), w, 0.3, bus=gated)
# The close: the band plays on under the end card, with the hook's first notes in echo
play(80, 13, [VERSE[0], VERSE[1], VERSE[0], VERSE[0]], {"strings": 80, "bass": 80, "kick": 80, "hat": 80, "snare": 80})
put(stab((57, 64, 69, 72), 1.4), 80, 0.16, rev=0.6, dly=0.4)
sing(84, [(0, 69, .5), (.5, 72, .5), (1, 71, .75), (1.75, 67, .75), (2.5, 69, 3)], 0.09)

# ── The desk ──────────────────────────────────────────────────────────────────
def conv(x, ir):
    size = 2 ** int(np.ceil(np.log2(len(x) + len(ir)))); return np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[:len(x)]
def room(d, decay, bright):
    ir = lp(rng.normal(size=int(SR * d)), bright) * np.exp(-t(d) * decay); return ir / np.sqrt((ir ** 2).sum())
beats = np.arange(N) / SR / B - OPEN
breath = np.interp(beats, [HOLD - 0.05, HOLD, LAND - 0.01, LAND], [1, 0, 0, 1])[:, None]
music *= breath; verb *= breath; echo *= breath; gated *= breath
out = music.copy()
step = int(0.75 * B * SR)                           # dotted-eighth echo, side to side
for k in range(1, 6): out[k * step:] += np.roll(echo, k, axis=1)[:-k * step] * 0.62 ** k * (1 if k % 2 else 0.9)
for c in range(2):
    out[:, c] += 0.5 * conv(verb[:, c], room(1.8, 3.2, 5000))
    plate = room(0.23, 1.5, 6000); plate[-400:] *= np.linspace(1, 0, 400); out[:, c] += 0.55 * conv(gated[:, c], plate)   # the gated snare
open_ = np.interp(beats, [-0.2, 0.2, NEEDLE, NEEDLE + 0.1], [1, 0, 0, 1])[:, None]
out = out * open_ + 1.1 * np.stack([lp(out[:, c], 2600) for c in range(2)], 1) * (1 - open_) + fx
out *= np.clip((DUR - np.arange(N) / SR) / 2.2, 0, 1)[:, None]
out = np.tanh(out * 1.3 / np.quantile(np.abs(out), 0.9992)) / np.tanh(1.3)
here = os.path.dirname(os.path.abspath(__file__)); tmp = os.path.join(here, "mix.wav")
with wave.open(tmp, "wb") as f:
    f.setnchannels(2); f.setsampwidth(2); f.setframerate(SR); f.writeframes((np.clip(out, -1, 1) * 0.9 * 32767).astype("<i2").tobytes())
subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp, "-af", "bass=g=-3.5:f=110,treble=g=6:f=3000,volume=-3dB,lowpass=f=16000,alimiter=limit=0.75:level=false", "-ar", "44100", "-b:a", "192k", os.path.join(here, "mix.mp3")], check=True)
os.remove(tmp)
