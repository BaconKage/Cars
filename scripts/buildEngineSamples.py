"""Builds the recorded engine sounds used by the granular engine (public/worklets/grain-engine.js).

From the CC0 muted.io "Performance Cars" pack (audio-src/, not shipped) it cuts:
  - idle loops (steady segments),
  - "pulls": an engine accelerating up the rev range. For each pull a ridge follower traces one
    clear harmonic from a seed band, giving pitch-vs-time, so the game can play the grain whose
    pitch matches the current rpm.
Writes public/audio/engine/<name>.wav (mono 16-bit 48 kHz) and manifest.json.

    python -I scripts/buildEngineSamples.py
"""
import os, json, wave
import numpy as np
from scipy.signal import resample_poly, stft, butter, sosfiltfilt, savgol_filter

SRC = 'C:/Personel/Game/audio-src/performance-cars/performance-cars-free-sample-pack-mutedio'
OUT = 'C:/Personel/Game/public/audio/engine'
SR = 48000

# name: (file, start s, end s, kind, seed band Hz for the traced harmonic)
SEGMENTS = {
    'idle_lumpy': ('039', 10.0, 22.0, 'idle', None),
    'idle_smooth': ('029', 6.0, 18.0, 'idle', None),
    'pull_a': ('050', 0.85, 3.0, 'pull', (115, 175)),
    'pull_b': ('042', 1.8, 3.65, 'pull', (170, 240)),
    'pull_c': ('011', 0.3, 1.6, 'pull', (120, 230)),
}


def read(fid):
    w = wave.open(os.path.join(SRC, f'{fid}-performance-cars-mutedio.wav'))
    n, ch, sr = w.getnframes(), w.getnchannels(), w.getframerate()
    b = np.frombuffer(w.readframes(n), dtype=np.uint8).reshape(-1, 3).astype(np.int32)
    x = b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16)
    x = np.where(x >= 1 << 23, x - (1 << 24), x).astype(np.float64) / (1 << 23)
    x = x.reshape(-1, ch).mean(axis=1)
    g = np.gcd(sr, SR)
    return resample_poly(x, SR // g, sr // g)


def trace(x, band):
    """Follow one harmonic: start at the strongest peak in `band`, then track the peak within ±7 %."""
    hop = int(0.01 * SR)
    f, t, Z = stft(x, fs=SR, nperseg=8192, noverlap=8192 - hop)
    mag = np.abs(Z)
    df = f[1] - f[0]
    lo, hi = int(band[0] / df), int(band[1] / df)
    k0 = int(np.argmax(mag[lo:hi, : max(3, int(0.08 * SR / hop))].mean(1))) + lo
    fr = k0 * df
    out = []
    for i in range(mag.shape[1]):
        a, b2 = int(fr * 0.93 / df), int(fr * 1.07 / df) + 1
        k = a + int(np.argmax(mag[a:b2, i]))
        # Parabolic interpolation for sub-bin accuracy.
        if 0 < k < mag.shape[0] - 1:
            y0, y1, y2 = np.log(mag[k - 1:k + 2, i] + 1e-12)
            k = k + 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2 + 1e-12)
        fr = k * df
        out.append(fr)
    out = np.array(out)
    sm = savgol_filter(out, 21, 2) if len(out) > 25 else out
    # A pull only goes up: enforce monotonic so every rpm maps to one place.
    sm = np.maximum.accumulate(sm)
    return t, sm


os.makedirs(OUT, exist_ok=True)
hp = butter(2, 35, btype='highpass', fs=SR, output='sos')
manifest = {}
for name, (fid, s0, s1, kind, band) in SEGMENTS.items():
    x = read(fid)
    seg = x[int(s0 * SR):int(s1 * SR)]
    seg = sosfiltfilt(hp, seg)
    # Normalise loudness (RMS) so layers mix predictably, leave headroom.
    rms = np.sqrt(np.mean(seg ** 2))
    seg = seg * (0.18 / max(rms, 1e-6))
    peak = np.max(np.abs(seg))
    if peak > 0.98:
        seg = seg * 0.98 / peak
    # Short fades at the ends.
    n = int(0.01 * SR)
    seg[:n] *= np.linspace(0, 1, n)
    seg[-n:] *= np.linspace(1, 0, n)
    pcm = (seg * 32767).astype('<i2')
    with wave.open(os.path.join(OUT, f'{name}.wav'), 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    entry = {'kind': kind, 'source': f'{fid}-performance-cars-mutedio.wav', 'seconds': round(len(seg) / SR, 3)}
    if kind == 'pull':
        t, fr = trace(seg, band)
        rel = fr / fr[0]
        # Thin the table to ~25 ms steps.
        step = max(1, int(0.025 / 0.01))
        entry['times'] = [round(float(v), 4) for v in t[::step]]
        entry['pitch'] = [round(float(v), 4) for v in rel[::step]]
        entry['range'] = round(float(rel[-1]), 3)
        entry['startHz'] = round(float(fr[0]), 1)
        print(f'{name}: {fid} {s0}-{s1}s  traced {fr[0]:.0f} -> {fr[-1]:.0f} Hz  (x{rel[-1]:.2f})')
    else:
        print(f'{name}: {fid} {s0}-{s1}s  idle loop')
    manifest[name] = entry

json.dump(manifest, open(os.path.join(OUT, 'manifest.json'), 'w'), indent=1)
open(os.path.join(OUT, 'LICENSE.txt'), 'w').write(
    'Engine recordings: "Performance Cars" free sample pack by muted.io (https://muted.io/performance-cars/), '
    'licensed CC0 1.0 (public domain dedication). Cut, filtered and normalised for this game.\n')
print('wrote', OUT)
