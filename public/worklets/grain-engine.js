/*
 * Granular engine (AudioWorklet): real recordings driven by rpm.
 *
 * Layers (sent once over the port as Float32Arrays):
 *   idle – a steady idle recording, played continuously and re-pitched by rpm / idleRpm.
 *   pull – an engine accelerating up the rev range, with a pitch-vs-time table traced from it.
 *          For the current rpm we find the moment in the pull whose pitch matches, and play short
 *          overlapping grains from there (with a little random spread, pitch-corrected), so the
 *          sound follows the revs continuously and never loops audibly.
 * Off throttle the pull layer is muffled and quieter, like a real engine on the overrun.
 *
 * Parameters (k-rate): rpm, load (0..1), gain.
 */

const G = 3072; // grain length (samples at the buffer's rate) ≈ 64 ms at 48 kHz
const OVERLAP = 3; // grains sounding at once

class Layer {
  constructor(data, bufferRate) {
    this.data = data;
    this.rate = bufferRate / sampleRate; // buffer samples per output sample at pitch 1
    this.grains = [];
    this.nextIn = 0;
    this.cursor = 0; // for sequential (idle) playback
  }
}

function hann(x) {
  return 0.5 - 0.5 * Math.cos(2 * Math.PI * x);
}

class GrainEngine extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 800, minValue: 0, maxValue: 30000, automationRate: 'k-rate' },
      { name: 'load', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'gain', defaultValue: 0, minValue: 0, maxValue: 4, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.ready = false;
    this.seed = 9871;
    this.loadS = 0;
    this.lp = 0;
    this.tone = 0;
    this.port.onmessage = (e) => this.setup(e.data);
  }

  rand() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  setup(d) {
    this.cfg = d.cfg;
    this.idle = new Layer(d.idle.data, d.idle.rate);
    this.pull = new Layer(d.pull.data, d.pull.rate);
    this.times = d.pull.times;
    this.pitch = d.pull.pitch;
    this.range = this.pitch[this.pitch.length - 1];
    this.pullSeconds = d.pull.data.length / d.pull.rate;
    this.ready = true;
  }

  /** Time (s) in the pull where the traced pitch equals p (relative to the pull's start). */
  timeForPitch(p) {
    const P = this.pitch;
    const T = this.times;
    if (p <= P[0]) return T[0];
    if (p >= P[P.length - 1]) return T[T.length - 1];
    let lo = 0;
    let hi = P.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (P[mid] < p) lo = mid;
      else hi = mid;
    }
    const f = (p - P[lo]) / Math.max(1e-6, P[hi] - P[lo]);
    return T[lo] + f * (T[hi] - T[lo]);
  }

  pitchAt(t) {
    const P = this.pitch;
    const T = this.times;
    if (t <= T[0]) return P[0];
    if (t >= T[T.length - 1]) return P[P.length - 1];
    let lo = 0;
    let hi = T.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (T[mid] < t) lo = mid;
      else hi = mid;
    }
    const f = (t - T[lo]) / Math.max(1e-6, T[hi] - T[lo]);
    return P[lo] + f * (P[hi] - P[lo]);
  }

  spawnPull(rpm) {
    const c = this.cfg;
    const L = this.pull;
    const R = this.range;
    // The pull is spread over the rev range from the crossover to the top (by log rpm), and the
    // remaining pitch difference is made up by playback rate. The anchor k centres that rate
    // correction (≈ 1/x at the bottom, x at the top) so no part of the range is badly re-pitched.
    const cross = c.idleRpm * 1.7;
    const top = c.topRpm;
    const q = Math.log(Math.max(rpm, 1) / cross) / Math.log(top / cross);
    const qc = Math.min(1, Math.max(0, q));
    let t = this.timeForPitch(Math.pow(R, qc));
    // Spread grains around that moment and pitch-correct each, so repeats never line up.
    // Near the ends of the recording use a wider window, so redline doesn't buzz.
    const edge = qc > 0.9 || qc < 0.05 ? 0.16 : 0.06;
    t = Math.min(this.pullSeconds - 0.08, Math.max(0.02, t + (this.rand() - 0.5) * edge));
    const k = Math.sqrt(R / (cross * top));
    const rate = (k * rpm) / this.pitchAt(t);
    L.grains.push({ pos: (t * L.data.length) / this.pullSeconds, step: L.rate * rate, age: 0 });
  }

  spawnIdle(rpm) {
    const c = this.cfg;
    const L = this.idle;
    const rate = (rpm / c.idleRpm) * c.idlePitch;
    // Sequential playback with a little jitter; wraps round the loop.
    const jitter = (this.rand() - 0.5) * 400;
    let pos = L.cursor + jitter;
    if (pos < 0) pos += L.data.length - G * 3;
    if (pos > L.data.length - G * 3) pos -= L.data.length - G * 3;
    L.grains.push({ pos, step: L.rate * rate, age: 0 });
    L.cursor += (G / OVERLAP) * L.rate * rate;
    if (L.cursor > L.data.length - G * 3) L.cursor -= L.data.length - G * 3;
  }

  render(L, i) {
    let s = 0;
    const d = L.data;
    for (let k = L.grains.length - 1; k >= 0; k--) {
      const g = L.grains[k];
      const p = g.pos + g.age * g.step;
      const j = p | 0;
      const f = p - j;
      const v = j + 1 < d.length ? d[j] + (d[j + 1] - d[j]) * f : 0;
      s += v * hann(g.age / G);
      g.age++;
      if (g.age >= G) L.grains.splice(k, 1);
    }
    return s / (OVERLAP / 2);
  }

  process(_in, outputs, params) {
    const out = outputs[0][0];
    if (!this.ready) {
      out.fill(0);
      return true;
    }
    const c = this.cfg;
    const rpm = Math.max(1, params.rpm[0]);
    const load = params.load[0];
    const gain = params.gain[0];
    // Idle ↔ pull crossfade by rpm.
    const a = c.idleRpm * 1.12;
    const b = c.idleRpm * 1.75;
    const x = Math.min(1, Math.max(0, (rpm - a) / (b - a)));
    const wIdle = Math.cos((x * Math.PI) / 2);
    const wPull = Math.sin((x * Math.PI) / 2);
    const hop = G / OVERLAP;
    const lpA = 1 - Math.exp((-2 * Math.PI * c.muffle) / sampleRate);
    const toneA = 1 - Math.exp((-2 * Math.PI * c.tone) / sampleRate);
    for (let i = 0; i < out.length; i++) {
      this.loadS += (load - this.loadS) * 0.0005;
      if (this.idle.nextIn-- <= 0) {
        this.spawnIdle(rpm);
        this.idle.nextIn = hop;
      }
      if (this.pull.nextIn-- <= 0) {
        this.spawnPull(rpm);
        this.pull.nextIn = hop;
      }
      // Idle is much quieter than a full-throttle pull, like a real engine.
      const idle = this.render(this.idle, i) * (0.42 + 0.2 * this.loadS);
      const pullDry = this.render(this.pull, i);
      // Off throttle: muffled and quieter.
      this.lp += lpA * (pullDry - this.lp);
      const ls = this.loadS;
      const pull = (this.lp * (1 - ls) + pullDry * ls) * (0.4 + 0.6 * ls);
      const mix = idle * wIdle + pull * wPull;
      // Overall tone (luxury cars are filtered down).
      this.tone += toneA * (mix - this.tone);
      out[i] = Math.tanh(this.tone * 1.4) * gain;
    }
    return true;
  }
}

registerProcessor('grain-engine', GrainEngine);
