// Offline render of the granular engine (real recordings) → audio-preview/<car>_real.wav
//   node scripts/renderGrain.mjs [car]
import { readFileSync, writeFileSync } from 'node:fs';
const SR = 48000;
globalThis.sampleRate = SR;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {}, onmessage: null }; } };
let Proc;
globalThis.registerProcessor = (_n, c) => (Proc = c);
await import('../public/worklets/grain-engine.js');

const manifest = JSON.parse(readFileSync('public/audio/engine/manifest.json', 'utf8'));
function wav(name) {
  const b = readFileSync(`public/audio/engine/${name}.wav`);
  const n = (b.length - 44) / 2;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = b.readInt16LE(44 + i * 2) / 32768;
  return { data: d, rate: b.readUInt32LE(24), times: manifest[name].times, pitch: manifest[name].pitch };
}
const CARS = {
  phantom: { idle: 650, red: 5500, r: { idle: 'idle_smooth', pull: 'pull_c', idlePitch: 0.8, muffle: 450, tone: 1600 } },
  z06: { idle: 900, red: 8600, r: { idle: 'idle_lumpy', pull: 'pull_b', idlePitch: 1.0, muffle: 900, tone: 12000 } },
  svj: { idle: 1000, red: 8700, r: { idle: 'idle_smooth', pull: 'pull_a', idlePitch: 1.2, muffle: 1100, tone: 14000 } },
  jesko: { idle: 1000, red: 8500, r: { idle: 'idle_lumpy', pull: 'pull_a', idlePitch: 0.95, muffle: 800, tone: 6500 } },
};
for (const [id, c] of Object.entries(CARS)) {
  if (process.argv[2] && process.argv[2] !== id) continue;
  const p = new Proc();
  p.setup({ cfg: { idleRpm: c.idle, topRpm: c.red, idlePitch: c.r.idlePitch, muffle: c.r.muffle, tone: c.r.tone }, idle: wav(c.r.idle), pull: wav(c.r.pull) });
  const segs = [
    [2, () => [c.idle, 0.05]],
    [5, (t) => [c.idle * 1.3 + (c.red - c.idle * 1.3) * Math.pow(t, 0.85), 1]],
    [3, (t) => [c.red - (c.red - c.idle * 1.6) * t, 0]],
  ];
  const B = 128;
  const out = new Float32Array(segs.reduce((a, s) => a + Math.round((s[0] * SR) / B) * B, 0));
  const buf = new Float32Array(B);
  let n = 0;
  for (const [dur, f] of segs) {
    const blocks = Math.round((dur * SR) / B);
    for (let k = 0; k < blocks; k++) {
      const [rpm, load] = f(k / blocks);
      p.process([], [[buf]], { rpm: [rpm], load: [load], gain: [0.9] });
      out.set(buf, n);
      n += B;
    }
  }
  // Clicks: biggest sample-to-sample jump relative to local level.
  let worstJump = 0;
  for (let i = 1; i < out.length; i++) worstJump = Math.max(worstJump, Math.abs(out[i] - out[i - 1]));
  const rms = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += out[i] ** 2; return Math.sqrt(s / (b - a)); };
  const pcm = Buffer.alloc(44 + out.length * 2);
  pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + out.length * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 2, 28);
  pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(out.length * 2, 40);
  for (let i = 0; i < out.length; i++) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, out[i])) * 32000), 44 + i * 2);
  writeFileSync(`audio-preview/${id}_real.wav`, pcm);
  console.log(`${id.padEnd(8)} rms idle ${rms(SR * 0.2, SR * 1.8).toFixed(3)} pull ${rms(SR * 4, SR * 6.5).toFixed(3)} lift ${rms(SR * 7.5, SR * 9.5).toFixed(3)}  worst jump ${worstJump.toFixed(3)}`);
}
