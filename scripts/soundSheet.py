"""Contact sheet of spectrograms for a folder of WAVs (to find rev-ups / steady revs without listening).

    python -I scripts/soundSheet.py <wav folder> <out.png> [first] [count]
"""
import sys, glob, os, wave
import numpy as np
import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt
from scipy.signal import resample_poly


def read(path, target_sr=24000):
    w = wave.open(path)
    n, ch, sw, sr = w.getnframes(), w.getnchannels(), w.getsampwidth(), w.getframerate()
    raw = np.frombuffer(w.readframes(n), dtype=np.uint8)
    if sw == 3:
        b = raw.reshape(-1, 3).astype(np.int32)
        x = (b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16))
        x = np.where(x >= 1 << 23, x - (1 << 24), x).astype(np.float32) / (1 << 23)
    elif sw == 2:
        x = np.frombuffer(raw.tobytes(), dtype=np.int16).astype(np.float32) / 32768
    else:
        raise ValueError(sw)
    x = x.reshape(-1, ch).mean(axis=1)
    g = np.gcd(sr, target_sr)
    return resample_poly(x, target_sr // g, sr // g).astype(np.float32), target_sr


if __name__ == "__main__":
    folder, out = sys.argv[1], sys.argv[2]
    first = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    count = int(sys.argv[4]) if len(sys.argv) > 4 else 34
    files = sorted(glob.glob(os.path.join(folder, '*.wav')))[first:first + count]
    cols = 2
    rows = (len(files) + cols - 1) // cols
    fig, axes = plt.subplots(rows, cols, figsize=(14, rows * 1.25))
    for ax, f in zip(axes.flat, files):
        x, sr = read(f)
        ax.specgram(x, NFFT=2048, Fs=sr, noverlap=1536, cmap='magma', vmin=-110)
        ax.set_ylim(0, 1500)
        ax.set_yticks([])
        ax.tick_params(labelsize=6)
        ax.set_title(f'{os.path.basename(f)[:3]}  {len(x) / sr:.1f}s', fontsize=7, loc='left', pad=1)
    for ax in list(axes.flat)[len(files):]:
        ax.axis('off')
    plt.tight_layout(pad=0.3)
    plt.savefig(out, dpi=55)
    print('wrote', out)
