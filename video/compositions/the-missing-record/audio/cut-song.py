"""Cuts the film's music from the owner's own recording of "Pale Shelter". Neither is ever committed.

Needs numpy and ffmpeg:  python3 cut-song.py <recording>   -> song.mp3
The song runs at 118.88 beats a minute, and so does the film (data-bpm in index.html). Its full beat comes in on the
film's beat 44, as The Hurting lands. Four bars come out at beat 60. At beat 104, before any singing, the full beat's
first hit comes round again as the ending, and fades. The opening is turned up, because the song starts very quietly.
"""
import os, subprocess, sys
import numpy as np

SR, B = 48000, 60 / 118.88
LIFT, PRE, N = 22.060, 0.02, int(0.012 * 48000)  # the full beat in the recording; joins fall 20 ms ahead of a beat
at = lambda beats: LIFT + beats * B
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", sys.argv[1], "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"], capture_output=True, check=True).stdout
x = np.frombuffer(raw, np.float32).reshape(-1, 2).astype(float)
need = int((at(76) + 1) * SR)
if len(x) < need: sys.exit(f"The recording is {len(x) / SR:.0f} s long; this needs at least {need / SR:.0f} s.")

def join(y, to):
    j, r = int((to - PRE) * SR), np.linspace(0, np.pi / 2, N)[:, None]
    y = y.copy(); y[-N:] = y[-N:] * np.cos(r) + x[j:j + N] * np.sin(r)
    return y, j + N

y, j = join(x[:int((at(16) - PRE) * SR) + N], at(32))
y, j = join(np.concatenate([y, x[j:int((at(76) - PRE) * SR) + N]]), at(0))
y = np.concatenate([np.zeros((int((44 * B - LIFT) * SR), 2)), y, x[j:j + 8 * SR]])[:int(110.5 * B * SR)]
t, lift, land, end = np.arange(len(y)) / SR, 44 * B, 104 * B, 110.5 * B
gain = 4.5 + np.interp(t, [0, lift - 7, lift - 1, lift], [8, 8, 2, 0])
fade = np.where(t < land + 0.6, 1, np.cos(np.clip((t - land - 0.6) / (end - land - 0.75), 0, 1) * np.pi / 2) ** 1.6)
y *= (10 ** (gain / 20) * fade * np.minimum(1, t / 0.6))[:, None]
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "song.mp3")
subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ac", "2", "-ar", str(SR), "-i", "-", "-c:a", "libmp3lame", "-b:a", "320k", out], input=y.astype("<f4").tobytes(), check=True)
print(f"{out}: {len(y) / SR:.2f} s")
