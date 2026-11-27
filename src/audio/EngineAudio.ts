import type { Vehicle } from '../vehicle/Vehicle';
import type { CarConfig, EngineSample } from '../vehicle/types';

interface RecordedLayer {
  data: Float32Array;
  rate: number;
  times?: number[];
  pitch?: number[];
}

// Recordings are decoded once and shared by every car that uses them.
let manifest: Promise<Record<string, { times?: number[]; pitch?: number[] }>> | null = null;
const decoded = new Map<string, Promise<RecordedLayer>>();
function loadLayer(ctx: AudioContext, name: string): Promise<RecordedLayer> {
  manifest ??= fetch('/audio/engine/manifest.json').then((r) => r.json());
  let p = decoded.get(name);
  if (!p) {
    p = Promise.all([manifest, fetch(`/audio/engine/${name}.wav`).then((r) => r.arrayBuffer())]).then(async ([m, buf]) => {
      const audio = await ctx.decodeAudioData(buf);
      return { data: audio.getChannelData(0), rate: audio.sampleRate, times: m[name]?.times, pitch: m[name]?.pitch };
    });
    decoded.set(name, p);
  }
  return p;
}

/**
 * Engine sound for one car.
 *
 * The main voice is the physically-inspired synthesiser in public/worklets/engine-synth.js
 * (cylinder firings through a modelled exhaust). Turbo whistle and blow-off are layered on top
 * here. If the car's sound config lists recorded loops, they are loaded and crossfaded by rpm and
 * load, and take over from the synthesiser once they've loaded.
 */
export class EngineAudio {
  private synth: AudioWorkletNode;
  private out: GainNode;
  private turboOsc: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;
  private samples: SamplePlayer | null = null;
  private grain: AudioWorkletNode | null = null;
  private grainReady = false;
  private lastThrottle = 0;
  private lastGear = 1;
  /** Called when the exhaust pops (for the visual flame). */
  onPop: (() => void) | null = null;

  constructor(
    private ctx: AudioContext,
    dest: AudioNode,
    private cfg: CarConfig,
    private noiseBuffer: AudioBuffer,
  ) {
    const e = cfg.engine;
    const snd = cfg.sound;
    this.out = ctx.createGain();
    this.out.gain.value = snd.volume;
    this.out.connect(dest);

    this.synth = new AudioWorkletNode(ctx, 'engine-synth', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    this.synth.port.postMessage({
      electric: !!e.electric,
      cylinders: e.cylinders,
      redline: e.redlineRpm,
      pipes: snd.pipes,
      muffler: snd.muffler,
      feedback: snd.feedback,
      pipeDamping: snd.pipeDamping,
      roughness: snd.roughness,
      crackle: snd.crackle,
      intake: snd.intake,
      mechanical: snd.mechanical,
      level: snd.level,
      drive: snd.drive,
      polePairs: snd.polePairs ?? 4,
      gearTeeth: snd.gearTeeth ?? 23,
      pwm: snd.pwm ?? 9000,
    });
    let lastPop = 0;
    this.synth.port.onmessage = () => {
      const now = performance.now();
      if (now - lastPop > 40) {
        lastPop = now;
        this.onPop?.();
      }
    };
    this.synth.connect(this.out);

    if (snd.turboWhistle) {
      this.turboOsc = ctx.createOscillator();
      this.turboOsc.type = 'sine';
      this.turboGain = ctx.createGain();
      this.turboGain.gain.value = 0;
      this.turboOsc.connect(this.turboGain).connect(this.out);
      this.turboOsc.start();
    }

    // Real recordings through the granular engine (replaces the synthesiser once loaded).
    if (snd.recorded && !e.electric) {
      const r = snd.recorded;
      const node = new AudioWorkletNode(ctx, 'grain-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      node.connect(this.out);
      this.grain = node;
      Promise.all([loadLayer(ctx, r.idle), loadLayer(ctx, r.pull)])
        .then(([idle, pull]) => {
          node.port.postMessage({
            cfg: {
              idleRpm: e.idleRpm,
              topRpm: r.topRpm ?? e.redlineRpm,
              idlePitch: r.idlePitch ?? 1,
              muffle: r.muffle ?? 900,
              tone: r.tone ?? 12000,
            },
            idle: { data: idle.data.slice(), rate: idle.rate },
            pull: { data: pull.data.slice(), rate: pull.rate, times: pull.times, pitch: pull.pitch },
          });
          this.grainReady = true;
        })
        .catch((err) => console.warn('Engine recordings failed to load; using the synthesiser.', err));
    }

    if (snd.samples?.onLoad.length) {
      this.samples = new SamplePlayer(ctx, this.out, snd.samples.onLoad, snd.samples.offLoad ?? []);
    }
  }

  private param(name: string): AudioParam {
    return this.synth.parameters.get(name)!;
  }

  update(v: Vehicle, dt: number, volume: number): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const e = this.cfg.engine;
    const rpm = Math.max(0, v.engine.rpm);
    const rpmN = rpm / e.redlineRpm;
    const thr = v.engine.throttleEff;
    // How hard the engine is working: positive torque relative to its peak, plus throttle.
    const torque = Math.max(0, v.engine.lastTorque) / v.engine.peakTorque;
    const load = Math.min(1, Math.max(0, thr * 0.6 + torque * 0.5));
    const samplesOn = (this.samples?.ready ?? false) || this.grainReady;

    this.param('rpm').setTargetAtTime(rpm, t, 0.01);
    this.param('load').setTargetAtTime(load, t, 0.02);
    this.param('overrun').setValueAtTime(v.engine.overrun ? 1 : 0, t);
    // Rev limiter: the fuel cut drops the level for a moment.
    const cut = v.engine.limiterActive ? 0.6 : 1;
    this.param('gain').setTargetAtTime((samplesOn ? 0 : 1) * volume * cut, t, 0.015);
    this.samples?.update(rpm, load, cut * volume);
    if (this.grain) {
      const gp = (n: string) => this.grain!.parameters.get(n)!;
      gp('rpm').setTargetAtTime(rpm, t, 0.012);
      gp('load').setTargetAtTime(load, t, 0.03);
      gp('gain').setTargetAtTime(this.grainReady ? (this.cfg.sound.recorded?.gain ?? 1) * volume * cut : 0, t, 0.015);
      // Afterfire on the overrun (the synthesiser did this before; recordings need it added).
      const crackle = this.cfg.sound.crackle;
      if (this.grainReady && crackle > 0 && v.engine.overrun && rpmN > 0.45 && Math.random() < dt * crackle * 10 * rpmN) {
        this.burst(0.03 + Math.random() * 0.04, 500 + Math.random() * 900, 0.3 + Math.random() * 0.35);
        this.onPop?.();
      }
    }

    if (this.turboOsc && this.turboGain) {
      const boost = v.engine.boost;
      this.turboOsc.frequency.setTargetAtTime(2400 + boost * 4800 + rpmN * 1500, t, 0.05);
      this.turboGain.gain.setTargetAtTime(boost * boost * (this.cfg.sound.turboWhistle ?? 0), t, 0.05);
      // Blow-off on a sharp lift with boost up.
      if (this.lastThrottle > 0.6 && thr < 0.1 && boost > 0.45) this.burst(0.18, 2600, 0.12);
    }

    // A crisp "bark" on quick upshifts for the sporty gearboxes.
    const gear = v.gearbox.gear;
    if (gear > this.lastGear && this.lastGear > 0 && this.cfg.gearbox.style !== 'torqueConverter' && rpmN > 0.6 && thr > 0.5) {
      this.burst(0.05, 700, 0.35);
      this.onPop?.();
    }
    this.lastGear = gear;
    this.lastThrottle = thr;
  }

  private burst(dur: number, freq: number, gain: number): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.out);
    src.start(t, Math.random() * 1.5, dur + 0.02);
  }

  dispose(): void {
    const t = this.ctx.currentTime;
    this.out.gain.setTargetAtTime(0, t, 0.05);
    setTimeout(() => {
      this.turboOsc?.stop();
      this.samples?.dispose();
      this.grain?.disconnect();
      this.synth.disconnect();
      this.out.disconnect();
    }, 300);
  }
}

/**
 * Recorded engine loops: each one is pitched by rpm / recordedRpm, and the two nearest to the
 * current rpm are crossfaded (equal power). On-load and off-load sets blend with load.
 */
class SamplePlayer {
  ready = false;
  private voices: { rpm: number; onLoad: boolean; src: AudioBufferSourceNode; gain: GainNode }[] = [];
  private disposed = false;

  constructor(
    private ctx: AudioContext,
    private dest: AudioNode,
    onLoad: EngineSample[],
    offLoad: EngineSample[],
  ) {
    const all = [...onLoad.map((s) => [...s, true] as const), ...offLoad.map((s) => [...s, false] as const)];
    Promise.all(
      all.map(async ([rpm, url, on]) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        const buf = await ctx.decodeAudioData(await res.arrayBuffer());
        return { rpm, on, buf };
      }),
    )
      .then((list) => {
        if (this.disposed) return;
        for (const { rpm, on, buf } of list) {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          const gain = ctx.createGain();
          gain.gain.value = 0;
          src.connect(gain).connect(this.dest);
          src.start(0, Math.random() * buf.duration);
          this.voices.push({ rpm, onLoad: on, src, gain });
        }
        this.voices.sort((a, b) => a.rpm - b.rpm);
        this.ready = true;
      })
      .catch((err) => console.warn('Engine samples failed to load; using the synthesiser.', err));
  }

  update(rpm: number, load: number, volume: number): void {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const hasOff = this.voices.some((v) => !v.onLoad);
    for (const set of [true, false]) {
      const list = this.voices.filter((v) => v.onLoad === set);
      if (list.length === 0) continue;
      const setGain = hasOff ? (set ? load : 1 - load) : 1;
      // Find the two recordings either side of the current rpm.
      let i = list.findIndex((v) => v.rpm >= rpm);
      if (i === -1) i = list.length - 1;
      const hi = list[i];
      const lo = list[Math.max(0, i - 1)];
      const span = Math.max(1, hi.rpm - lo.rpm);
      const x = lo === hi ? 1 : Math.min(1, Math.max(0, (rpm - lo.rpm) / span));
      for (const v of list) {
        let w = 0;
        if (v === hi) w = Math.sin((x * Math.PI) / 2);
        if (v === lo) w += Math.cos((x * Math.PI) / 2) * (lo === hi ? 0 : 1);
        v.gain.gain.setTargetAtTime(w * setGain * volume, t, 0.03);
        v.src.playbackRate.setTargetAtTime(Math.min(2.5, Math.max(0.4, rpm / v.rpm)), t, 0.01);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const v of this.voices) {
      v.src.stop();
      v.gain.disconnect();
    }
  }
}
