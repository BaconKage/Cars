// Renders the engine synthesiser offline to WAV files (audio-preview/<car>.wav) and prints level
// and spectrum stats, so the sound can be checked without a browser.
//   node scripts/renderEngine.mjs [car]
import { writeFileSync } from 'node:fs';

const SR = 48000;
globalThis.sampleRate = SR;
globalThis.AudioWorkletProcessor = class {
  constructor() {
    this.port = { postMessage() {}, onmessage: null };
  }
};
let Proc;
globalThis.registerProcessor = (_n, c) => (Proc = c);
await import('../public/worklets/engine-synth.js');

// Mirror of the sound/engine numbers in src/cars/*.ts (kept small on purpose).
const CARS = {
  phantom: { idle: 650, red: 5500, cyl: 12, s: { pipes: [1.9, 2.05], muffler: 650, feedback: 0.35, pipeDamping: 900, roughness: 0.04, crackle: 0, intake: 0.15, mechanical: 0.2, level: 2.0, drive: 1.3, volume: 0.55 } },
  z06: { idle: 900, red: 8600, cyl: 8, s: { pipes: [0.55, 0.6], muffler: 3600, feedback: 0.55, pipeDamping: 2600, roughness: 0.12, crackle: 0.6, intake: 0.5, mechanical: 0.6, level: 2.2, drive: 1.8, volume: 0.5 } },
  svj: { idle: 1000, red: 8700, cyl: 12, s: { pipes: [0.62, 0.7], muffler: 4500, feedback: 0.5, pipeDamping: 3200, roughness: 0.07, crackle: 0.8, intake: 0.6, mechanical: 0.5, level: 2.0, drive: 1.6, volume: 0.5 } },
  jesko: { idle: 1000, red: 8500, cyl: 8, s: { pipes: [0.58, 0.64], muffler: 2300, feedback: 0.5, pipeDamping: 2000, roughness: 0.1, crackle: 0.7, intake: 0.35, mechanical: 0.5, level: 2.1, drive: 1.7, volume: 0.5 } },
  roadster: { idle: 0, red: 21000, cyl: 0, electric: true, s: { drive: 0.8, volume: 0.5, polePairs: 4, gearTeeth: 23, pwm: 9000 } },
};

function render(id) {
  const c = CARS[id];
  const p = new Proc();
  p.configure({ electric: !!c.electric, cylinders: c.cyl, redline: c.red, ...c.s });
  // Script: idle 1.5 s, full-throttle sweep to redline over 5 s, lift-off 2.5 s back down.
  const segs = [
    [1.5, (t) => [Math.max(c.idle, 900), 0.05, 0]],
    [5, (t) => [Math.max(c.idle, 1200) + (c.red - Math.max(c.idle, 1200)) * Math.pow(t, 0.8), 1, 0]],
    [2.5, (t) => [c.red - (c.red - Math.max(c.idle, 1200) * 1.6) * t, 0, 1]],
  ];
  const B = 128;
  const out = new Float32Array(segs.reduce((a, s) => a + Math.round((s[0] * SR) / B) * B, 0));
  const buf = new Float32Array(B);
  let n = 0;
  for (const [dur, f] of segs) {
    const blocks = Math.round((dur * SR) / B);
    for (let b = 0; b < blocks; b++) {
      const [rpm, load, overrun] = f(b / blocks);
      p.process([], [[buf]], { rpm: [rpm], load: [load], overrun: [overrun], gain: [c.s.volume * 1.6] });
      out.set(buf, n);
      n += B;
    }
  }
  // Stats
  let peak = 0;
  let nan = 0;
  for (const x of out) {
    if (!Number.isFinite(x)) nan++;
    peak = Math.max(peak, Math.abs(x));
  }
  const rms = (a, b) => {
    let s = 0;
    for (let i = a; i < b; i++) s += out[i] * out[i];
    return Math.sqrt(s / (b - a));
  };
  const at = (sec) => Math.floor(sec * SR);
  // Dominant frequency (simple DFT scan) during the sweep at ~half redline.
  const mid = at(1.5 + 5 * Math.pow(0.5, 1 / 0.8) * 0.999);
  const win = 8192;
  let best = 0;
  let bestF = 0;
  for (let f = 40; f < 2000; f += 5) {
    let re = 0;
    let im = 0;
    for (let i = 0; i < win; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win);
      const v = out[mid + i] * w;
      re += v * Math.cos((2 * Math.PI * f * i) / SR);
      im += v * Math.sin((2 * Math.PI * f * i) / SR);
    }
    const m = re * re + im * im;
    if (m > best) {
      best = m;
      bestF = f;
    }
  }
  const midRpm = Math.max(c.idle, 1200) + (c.red - Math.max(c.idle, 1200)) * 0.5;
  const firing = c.electric ? (midRpm / 60) * 4 : ((midRpm / 60) * c.cyl) / 2;
  // 16-bit WAV
  const pcm = Buffer.alloc(44 + out.length * 2);
  pcm.write('RIFF', 0);
  pcm.writeUInt32LE(36 + out.length * 2, 4);
  pcm.write('WAVEfmt ', 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(SR, 24);
  pcm.writeUInt32LE(SR * 2, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write('data', 36);
  pcm.writeUInt32LE(out.length * 2, 40);
  for (let i = 0; i < out.length; i++) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, out[i])) * 32000), 44 + i * 2);
  writeFileSync(`audio-preview/${id}.wav`, pcm);
  console.log(
    `${id.padEnd(9)} peak ${peak.toFixed(2)}  rms idle ${rms(at(0.2), at(1.4)).toFixed(3)}  full ${rms(at(4), at(6)).toFixed(3)}  overrun ${rms(at(7), at(8.5)).toFixed(3)}  NaN ${nan}  dominant ${bestF} Hz (firing ~${firing.toFixed(0)} Hz)`,
  );
}

const ids = process.argv[2] ? [process.argv[2]] : Object.keys(CARS);
for (const id of ids) render(id);
