"""Pitch-tracks engine recordings and ranks rev sweeps (rising pitch) and steady holds.

    python -I scripts/soundScan.py <wav folder> [out.json]

Engine pitch: harmonic-sum spectrum over a log-frequency grid (25–700 Hz), tracked with a
continuity penalty (Viterbi), so octave jumps are rare. Prints the best candidates.
"""
import sys, glob, os, json, wave
import numpy as np
from scipy.signal import resample_poly, stft, medfilt

SR = 12000


def read(path):
    w = wave.open(path)
    n, ch, sw, sr = w.getnframes(), w.getnchannels(), w.getsampwidth(), w.getframerate()
    raw = np.frombuffer(w.readframes(n), dtype=np.uint8)
    b = raw.reshape(-1, 3).astype(np.int32)
    x = b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16)
    x = np.where(x >= 1 << 23, x - (1 << 24), x).astype(np.float32) / (1 << 23)
    x = x.reshape(-1, ch).mean(axis=1)
    g = np.gcd(sr, SR)
    return resample_poly(x, SR // g, sr // g).astype(np.float32)


def track(x):
    """Harmonic spacing per frame: autocorrelation of the magnitude spectrum (40–2500 Hz)."""
    hop = 0.02
    f, t, Z = stft(x, fs=SR, nperseg=4096, noverlap=4096 - int(hop * SR))
    df = f[1] - f[0]
    band = (f > 40) & (f < 2500)
    mag = np.abs(Z[band]) + 1e-9
    spec = np.log(mag)
    spec = spec - spec.mean(0)
    # Whiten slowly varying envelope so peaks dominate.
    from scipy.ndimage import uniform_filter1d
    spec = spec - uniform_filter1d(spec, size=31, axis=0)
    spec = np.maximum(spec, 0)
    lags = np.arange(int(25 / df), int(600 / df))
    T = spec.shape[1]
    ac = np.zeros((len(lags), T))
    for i, L in enumerate(lags):
        ac[i] = (spec[:-L] * spec[L:]).sum(0)
    ac = ac / (np.sqrt((spec ** 2).sum(0)) ** 2 + 1e-6)
    # Prefer the smallest lag with a strong peak: weight down long lags slightly.
    score = ac * (1 - 0.15 * np.arange(len(lags))[:, None] / len(lags))
    score = (score - score.mean(0)) / (score.std(0) + 1e-6)
    n = len(lags)
    idx = np.arange(n)
    # Viterbi on log-lag distance.
    loglag = np.log(lags)
    pen = 6.0 * np.abs(loglag[:, None] - loglag[None, :])
    D = score[:, 0].copy()
    back = np.zeros((n, T), dtype=np.int32)
    for k in range(1, T):
        M = D[None, :] - pen
        back[:, k] = M.argmax(1)
        D = M.max(1) + score[:, k]
    path = np.zeros(T, dtype=np.int32)
    path[-1] = D.argmax()
    for k in range(T - 1, 0, -1):
        path[k - 1] = back[path[k], k]
    f0 = lags[path] * df
    clarity = score[path, np.arange(T)]
    rms = np.sqrt((np.abs(Z) ** 2).mean(0))
    return t, f0, clarity, rms


if len(sys.argv) > 3 and sys.argv[3] == 'debug':
    x = read(os.path.join(sys.argv[1], sys.argv[2]))
    t, f0, clar, rms = track(x)
    for k in range(0, len(t), 12):
        print(f'{t[k]:5.2f}s  f0 {f0[k]:6.1f}  clar {clar[k]:4.2f}  rms {20*np.log10(rms[k]+1e-9):6.1f} dB')
    sys.exit(0)

folder = sys.argv[1]
out = sys.argv[2] if len(sys.argv) > 2 else None
results = []
for path in sorted(glob.glob(os.path.join(folder, '*.wav'))):
    name = os.path.basename(path)[:3]
    x = read(path)
    t, f0, clar, rms = track(x)
    lf = medfilt(np.log(f0), 9)
    good = clar > 1.5
    # Rev sweeps: longest stretch where pitch keeps rising (allowing small dips), clear harmonics.
    best = None
    i = 0
    T = len(t)
    while i < T:
        j = i
        lo = lf[i]
        peak = lf[i]
        while j + 1 < T and lf[j + 1] > peak - 0.04 and good[j + 1]:
            j += 1
            peak = max(peak, lf[j])
        dur = t[j] - t[i]
        ratio = np.exp(peak - lo)
        if dur > 0.8 and ratio > 1.8:
            mono = np.mean(np.diff(lf[i:j + 1]) >= -0.005)
            s = np.log(ratio) * min(dur, 4) * mono * np.mean(clar[i:j + 1])
            if not best or s > best['score']:
                best = dict(kind='sweep', file=name, start=round(float(t[i]), 2), end=round(float(t[j]), 2),
                            f0_lo=round(float(np.exp(lo)), 1), f0_hi=round(float(np.exp(peak)), 1),
                            clarity=round(float(np.mean(clar[i:j + 1])), 2), mono=round(float(mono), 2), score=round(float(s), 2))
        i = j + 1
    if best:
        results.append(best)
    # Steady holds: ≥2 s within ±4 % pitch, clear harmonics.
    w = int(2.0 / 0.02)
    sbest = None
    for k in range(0, T - w, 5):
        seg = lf[k:k + w]
        if np.ptp(seg) < 0.08 and good[k:k + w].mean() > 0.9:
            c = float(np.mean(clar[k:k + w]))
            if not sbest or c > sbest['clarity']:
                sbest = dict(kind='steady', file=name, start=round(float(t[k]), 2), end=round(float(t[k + w - 1]), 2),
                             f0=round(float(np.exp(seg.mean())), 1), clarity=round(c, 2))
    if sbest:
        results.append(sbest)
    print(name, 'sweep' if best else '     ', best and f"{best['start']}-{best['end']}s {best['f0_lo']}->{best['f0_hi']}Hz clar {best['clarity']} mono {best['mono']} score {best['score']}", '| steady', sbest and f"{sbest['start']}s f0 {sbest['f0']} clar {sbest['clarity']}", flush=True)

if out:
    json.dump(results, open(out, 'w'), indent=1)
print('\nTOP SWEEPS')
for r in sorted([r for r in results if r['kind'] == 'sweep'], key=lambda r: -r['score'])[:12]:
    print(r)
print('\nTOP STEADY')
for r in sorted([r for r in results if r['kind'] == 'steady'], key=lambda r: -r['clarity'])[:8]:
    print(r)
