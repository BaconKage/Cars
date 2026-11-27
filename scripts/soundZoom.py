"""Detailed spectrograms (0–1200 Hz, gridlines) of selected files, to pick rev segments by eye.
    python -I scripts/soundZoom.py <folder> <out.png> 031 032 045 ...
"""
import sys, os
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
sys.path.insert(0, os.path.dirname(__file__))
from soundSheet import read  # noqa: E402

folder, out, ids = sys.argv[1], sys.argv[2], sys.argv[3:]
fig, axes = plt.subplots(len(ids), 1, figsize=(13, 2.3 * len(ids)))
for ax, i in zip(np.atleast_1d(axes), ids):
    x, sr = read(os.path.join(folder, f'{i}-performance-cars-mutedio.wav'), 12000)
    ax.specgram(x, NFFT=4096, Fs=sr, noverlap=3800, cmap='magma', vmin=-120)
    ax.set_ylim(0, 1200)
    ax.set_yticks(range(0, 1201, 200))
    ax.grid(True, color='w', alpha=0.25, lw=0.5)
    ax.set_xticks(np.arange(0, len(x) / sr, 0.5))
    ax.tick_params(labelsize=7)
    ax.set_title(i, fontsize=9, loc='left', pad=2)
plt.tight_layout(pad=0.4)
plt.savefig(out, dpi=60)
print('ok')
