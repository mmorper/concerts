"""Cuts the film's music from the owner's own recording of "Hold Me Now" (extended version). Neither is ever committed.

Needs numpy and ffmpeg:  python3 cut-song.py <recording>   -> song.mp3
film.js counts time at 120 bpm and index.html plays it at the song's 108.3. The recording is placed so its full beat
comes in as the song's name appears (film second 27). Four bars come out at film second 63, so the music is back on
its home chord at 67, where it fades, well before the singing.
"""
import os, subprocess, sys
import numpy as np

SR, K = 48000, 120 / 108.3
START = 36.15 - 27 * K                       # where film second 0 falls in the recording
song = lambda film: START + film * K
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", sys.argv[1], "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"], capture_output=True, check=True).stdout
x = np.frombuffer(raw, np.float32).reshape(-1, 2).astype(float)
need = int((song(69.5) + 8 * K) * SR) + 100
if len(x) < need: sys.exit(f"The recording is {len(x) / SR:.0f} s long; this needs at least {need / SR:.0f} s.")

n = int(0.012 * SR)                          # a 12 ms crossfade, just ahead of the beat
cut, jump = int((song(63) - 0.012) * SR), int((song(71) - 0.012) * SR) + 52  # 52 samples line the two sides up
r = np.linspace(0, np.pi / 2, n)[:, None]
y = np.concatenate([x[int(START * SR):cut], x[cut:cut + n] * np.cos(r) + x[jump:jump + n] * np.sin(r), x[jump + n:]])[:int(69.5 * K * SR)]
t, land, end = np.arange(len(y)) / SR, 67 * K, 69.4 * K
fade = np.where(t < land + 0.5, 1, np.cos(np.clip((t - land - 0.5) / (end - land - 0.5), 0, 1) * np.pi / 2) ** 1.5)
y *= (10 ** (4 / 20) * fade * np.minimum(1, t / 0.05))[:, None]
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "song.mp3")
subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ac", "2", "-ar", str(SR), "-i", "-", "-c:a", "libmp3lame", "-b:a", "320k", out], input=y.astype("<f4").tobytes(), check=True)
print(f"{out}: {len(y) / SR:.2f} s")
