import type { Vehicle } from '../vehicle/Vehicle';
import { EngineAudio } from './EngineAudio';

/** Owns the AudioContext: engine, tyre squeal, wind and rocket thrusters. */
export class AudioManager {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private noiseBuffer!: AudioBuffer;
  engine: EngineAudio | null = null;
  private squealGain!: GainNode;
  private squealFilter!: BiquadFilterNode;
  private squealOsc!: OscillatorNode;
  private squealOscGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private thrustGain!: GainNode;
  private scrubGain!: GainNode;
  volume = 0.8;
  muted = false;
  onPop: (() => void) | null = null;
  private pendingVehicle: Vehicle | null = null;
  workletReady = false;

  /** Must be called from a user gesture (browsers block audio until then). */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);

    const len = ctx.sampleRate * 2;
    this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    const loopNoise = () => {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      src.start(0, Math.random() * 2);
      return src;
    };

    // Tyre squeal: tonal (vibrato oscillator) plus band-passed noise.
    this.squealFilter = ctx.createBiquadFilter();
    this.squealFilter.type = 'bandpass';
    this.squealFilter.frequency.value = 1000;
    this.squealFilter.Q.value = 7;
    this.squealGain = ctx.createGain();
    this.squealGain.gain.value = 0;
    loopNoise().connect(this.squealFilter).connect(this.squealGain).connect(this.master);
    this.squealOsc = ctx.createOscillator();
    this.squealOsc.type = 'sawtooth';
    this.squealOsc.frequency.value = 850;
    const sqf = ctx.createBiquadFilter();
    sqf.type = 'bandpass';
    sqf.frequency.value = 1100;
    sqf.Q.value = 3;
    this.squealOscGain = ctx.createGain();
    this.squealOscGain.gain.value = 0;
    this.squealOsc.connect(sqf).connect(this.squealOscGain).connect(this.master);
    this.squealOsc.start();

    // Low rumble / scrub when sliding (gravelly, lower than the squeal).
    const scrubF = ctx.createBiquadFilter();
    scrubF.type = 'lowpass';
    scrubF.frequency.value = 300;
    this.scrubGain = ctx.createGain();
    this.scrubGain.gain.value = 0;
    loopNoise().connect(scrubF).connect(this.scrubGain).connect(this.master);

    // Wind.
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 500;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    loopNoise().connect(this.windFilter).connect(this.windGain).connect(this.master);

    // Rocket thrusters.
    const thrF = ctx.createBiquadFilter();
    thrF.type = 'lowpass';
    thrF.frequency.value = 900;
    this.thrustGain = ctx.createGain();
    this.thrustGain.gain.value = 0;
    loopNoise().connect(thrF).connect(this.thrustGain).connect(this.master);

    // The engine synthesiser runs on the audio thread; load it, then build the current car's engine.
    Promise.all([ctx.audioWorklet.addModule('/worklets/engine-synth.js'), ctx.audioWorklet.addModule('/worklets/grain-engine.js')])
      .then(() => {
        this.workletReady = true;
        if (this.pendingVehicle) this.setVehicle(this.pendingVehicle);
      })
      .catch((err) => console.error('Engine sound worklet failed to load', err));
  }

  setVehicle(v: Vehicle): void {
    this.pendingVehicle = v;
    if (!this.ctx || !this.workletReady) return;
    this.engine?.dispose();
    this.engine = new EngineAudio(this.ctx, this.master, v.cfg, this.noiseBuffer);
    this.engine.onPop = () => this.onPop?.();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : v, this.ctx.currentTime, 0.05);
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    this.setVolume(this.volume);
    return this.muted;
  }

  /** Paused (garage / menu): fade everything down. */
  setPaused(paused: boolean): void {
    if (!this.ctx) return;
    const target = this.muted ? 0 : paused ? this.volume * 0.25 : this.volume;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.2);
  }

  update(v: Vehicle, dt: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.engine) return;
    const t = ctx.currentTime;
    this.engine.update(v, dt, 1);

    // Tyres: squeal grows with combined slip past the peak, scaled by load.
    let squeal = 0;
    let scrub = 0;
    for (const w of v.wheels) {
      if (!w.onGround || w.load <= 0) continue;
      const load = Math.min(1.5, w.load / w.staticLoad);
      const over = Math.max(0, w.combined - 0.85);
      squeal += Math.min(1, over * 0.9) * load * 0.25 * Math.min(1, w.slipVel / 2);
      scrub += Math.min(1, w.slipVel / 12) * load * 0.25;
    }
    squeal = Math.min(1, squeal);
    const sp = v.speedKmh;
    this.squealGain.gain.setTargetAtTime(squeal * 0.22, t, 0.05);
    this.squealOscGain.gain.setTargetAtTime(squeal * 0.05, t, 0.05);
    this.squealFilter.frequency.setTargetAtTime(850 + squeal * 450, t, 0.05);
    this.squealOsc.frequency.setTargetAtTime(780 + squeal * 260 + Math.sin(t * 31) * 18, t, 0.02);
    this.scrubGain.gain.setTargetAtTime(Math.min(1, scrub) * 0.18, t, 0.05);

    // Wind: rises with the square of speed.
    const wind = Math.min(1, (sp / 320) ** 2);
    this.windGain.gain.setTargetAtTime(wind * 0.32, t, 0.1);
    this.windFilter.frequency.setTargetAtTime(300 + sp * 7, t, 0.1);

    this.thrustGain.gain.setTargetAtTime(v.thrusting ? 0.55 : 0, t, v.thrusting ? 0.04 : 0.15);
  }
}
