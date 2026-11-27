/*
 * Engine sound synthesiser (AudioWorklet, runs on the audio thread).
 *
 * Combustion engines: every cylinder firing pushes a pressure pulse into the exhaust. We fire the
 * cylinders at the right crank angles (firing order, per bank), give each pulse a little random
 * variation in strength and timing like a real engine, and pass the pulses through a model of the
 * exhaust: two banks of pipe (delay-line resonators with losses), a collector, a muffler and
 * tail-pipe radiation, then soft saturation. Intake roar and overrun afterfire are added on top.
 *
 * Electric motors: motor whine at the electrical frequency and its harmonics, inverter switching
 * tone, gear whine, all scaled by torque.
 *
 * Parameters (k-rate): rpm, load (0..1, how hard the engine works), overrun (0/1), gain.
 * Configuration arrives once over the port.
 */

const TAU = Math.PI * 2;

class EngineSynth extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 800, minValue: 0, maxValue: 30000, automationRate: 'k-rate' },
      { name: 'load', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'overrun', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'gain', defaultValue: 0, minValue: 0, maxValue: 4, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.cfg = null;
    this.seed = 22222;
    this.crank = 0;
    this.rpm = 800;
    this.load = 0;
    this.port.onmessage = (e) => this.configure(e.data);
  }

  rand() {
    // xorshift32 → [0, 1)
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  configure(c) {
    this.cfg = c;
    const sr = sampleRate;
    if (c.electric) {
      this.ph = new Float64Array(8);
      this.pwm = 0;
      return;
    }
    // Firing events across one 720° cycle, alternating banks.
    const n = c.cylinders;
    this.events = [];
    for (let k = 0; k < n; k++) {
      const angle = (k * 720) / n + (c.uneven ? c.uneven[k % c.uneven.length] : 0);
      // Each cylinder has its own slightly different strength (manufacturing, flow).
      this.events.push({ angle, bank: k % 2, bias: 0.9 + 0.2 * this.rand() });
    }
    this.nextEvent = 0;
    // Per-bank pulse envelopes (fast attack shape = difference of two exponentials).
    this.e1 = [0, 0];
    this.e2 = [0, 0];
    this.amp = [0, 0];
    // Exhaust pipes: delay lines with lossy feedback (gives the pipe resonance).
    const maxDelay = Math.ceil(sr * 0.03);
    this.lines = [new Float32Array(maxDelay), new Float32Array(maxDelay)];
    this.widx = 0;
    const speedOfSound = 520; // hot exhaust gas, m/s
    this.delay = c.pipes.map((L) => Math.min(maxDelay - 2, Math.max(4, Math.round(((2 * L) / speedOfSound) * sr))));
    this.lossState = [0, 0];
    // Filters.
    this.lp1 = 0;
    this.lp2 = 0;
    this.hp = 0;
    this.hpIn = 0;
    this.intakeEnv = 0;
    this.intakeBp1 = 0;
    this.intakeBp2 = 0;
    this.pop = 0;
    this.popTone = 0;
    this.mech = 0;
  }

  process(_inputs, outputs, params) {
    const out = outputs[0][0];
    const c = this.cfg;
    if (!c) {
      out.fill(0);
      return true;
    }
    const N = out.length;
    const sr = sampleRate;
    const rpmT = params.rpm[0];
    const loadT = params.load[0];
    const overrun = params.overrun[0] > 0.5;
    const gain = params.gain[0];
    const rpm0 = this.rpm;
    const load0 = this.load;

    if (c.electric) {
      this.electric(out, N, sr, rpm0, rpmT, load0, loadT, gain);
      this.rpm = rpmT;
      this.load = loadT;
      return true;
    }

    // Muffler cutoff opens up with load and revs (valves open, more flow).
    const rpmN = Math.min(1.2, rpmT / c.redline);
    const cutoff = c.muffler * (0.55 + 0.45 * loadT) * (0.7 + 0.5 * rpmN);
    const a1 = 1 - Math.exp((-TAU * cutoff) / sr);
    const lossA = 1 - Math.exp((-TAU * c.pipeDamping) / sr);
    const hpA = Math.exp((-TAU * 35) / sr);
    const tauA = (0.00045 + 0.0011 * (1 - loadT)) * sr; // pulse body (sharper under load)
    const tauB = 0.00012 * sr; // pulse rise
    const k1 = Math.exp(-1 / tauA);
    const k2 = Math.exp(-1 / tauB);
    const intakeK = Math.exp(-1 / (0.004 * sr));
    const fb = c.feedback;
    const drive = c.drive;
    const roughness = c.roughness;

    for (let i = 0; i < N; i++) {
      const t = i / N;
      const rpm = rpm0 + (rpmT - rpm0) * t;
      const load = load0 + (loadT - load0) * t;
      const prev = this.crank;
      this.crank += (rpm / 60) * (360 / sr); // crank degrees per sample
      // Fire every event whose crank angle we just passed.
      let wrapped = false;
      if (this.crank >= 720) {
        this.crank -= 720;
        wrapped = true;
      }
      for (let guard = 0; guard < 4; guard++) {
        const ev = this.events[this.nextEvent];
        const passed = wrapped
          ? ev.angle > prev || ev.angle <= this.crank
          : ev.angle > prev && ev.angle <= this.crank;
        if (!passed) break;
        // Pulse strength: combustion pressure ∝ load, with cycle-to-cycle variation.
        const a = (0.12 + 0.88 * load) * ev.bias * (1 + roughness * (this.rand() - 0.5));
        // Afterfire rate: a handful of pops per second, more at high revs (not per firing).
        const firingsPerSec = (rpm / 60) * (c.cylinders / 2);
        const popsPerSec = c.crackle * 14 * Math.min(1, rpm / c.redline) ** 1.5;
        if (overrun && this.rand() < popsPerSec / Math.max(1, firingsPerSec)) {
          // Afterfire: unburnt fuel lighting in the hot exhaust – a sharp bang.
          this.pop = 0.9 + 0.8 * this.rand();
          this.popTone = 0;
          this.port.postMessage('pop');
        }
        this.amp[ev.bank] = a;
        this.e1[ev.bank] = 1;
        this.e2[ev.bank] = 1;
        this.intakeEnv = Math.max(this.intakeEnv, load);
        this.nextEvent = (this.nextEvent + 1) % this.events.length;
      }

      // Exhaust: each bank's pulses ring through its pipe (lossy delay-line resonator).
      let collector = 0;
      for (let b = 0; b < 2; b++) {
        const e1 = this.e1[b];
        const e2 = this.e2[b];
        const noise = this.rand() * 2 - 1;
        const pulse = this.amp[b] * (e1 - e2) * (1 + 0.38 * noise * e1);
        this.e1[b] = e1 * k1;
        this.e2[b] = e2 * k2;
        const line = this.lines[b];
        const L = line.length;
        let r = this.widx - this.delay[b];
        if (r < 0) r += L;
        // Losses: a one-pole lowpass inside the feedback loop (walls, bends, absorption).
        this.lossState[b] += lossA * (line[r] - this.lossState[b]);
        const y = pulse + fb * this.lossState[b];
        line[this.widx] = y;
        collector += y;
      }
      this.widx = (this.widx + 1) % this.lines[0].length;

      // Afterfire pop goes straight out of the tail pipe.
      if (this.pop > 0.001) {
        collector += this.pop * (this.rand() * 2 - 1) * 0.9;
        this.pop *= 0.9965;
      }

      // Muffler (2-pole lowpass) and tail-pipe radiation (remove DC / rumble below 35 Hz).
      this.lp1 += a1 * (collector - this.lp1);
      this.lp2 += a1 * (this.lp1 - this.lp2);
      const hpOut = hpA * (this.hp + this.lp2 - this.hpIn);
      this.hpIn = this.lp2;
      this.hp = hpOut;

      // Intake roar: band-limited noise breathing with each intake stroke, only under load.
      this.intakeEnv *= intakeK;
      const n2 = this.rand() * 2 - 1;
      this.intakeBp1 += 0.08 * (n2 - this.intakeBp1);
      this.intakeBp2 += 0.25 * (this.intakeBp1 - this.intakeBp2);
      const intake = (this.intakeBp1 - this.intakeBp2) * this.intakeEnv * c.intake * load;

      // Mechanical hash (valvetrain, chains): faint, grows with revs.
      this.mech += 0.5 * (this.rand() * 2 - 1 - this.mech);
      const mech = this.mech * 0.012 * rpmN * c.mechanical;

      const x = (hpOut * c.level + intake + mech) * drive;
      out[i] = Math.tanh(x) * gain;
    }
    this.rpm = rpmT;
    this.load = loadT;
    return true;
  }

  electric(out, N, sr, rpm0, rpmT, load0, loadT, gain) {
    const c = this.cfg;
    const ph = this.ph;
    for (let i = 0; i < N; i++) {
      const t = i / N;
      const rpm = rpm0 + (rpmT - rpm0) * t;
      const load = load0 + (loadT - load0) * t;
      const fe = (rpm / 60) * c.polePairs; // electrical frequency
      const fg = (rpm / 60) * c.gearTeeth; // gear mesh
      // Motor: fundamental + 2nd, 6th (torque ripple) harmonics.
      ph[0] = (ph[0] + fe / sr) % 1;
      ph[1] = (ph[1] + (2 * fe) / sr) % 1;
      ph[2] = (ph[2] + (6 * fe) / sr) % 1;
      ph[3] = (ph[3] + fg / sr) % 1;
      ph[4] = (ph[4] + (fg * 2.01) / sr) % 1;
      // Inverter: switching carrier with sidebands that move with the motor frequency.
      ph[5] = (ph[5] + (c.pwm + 2 * fe) / sr) % 1;
      ph[6] = (ph[6] + (c.pwm - 2 * fe) / sr) % 1;
      const torque = 0.15 + 0.85 * load;
      const motor = Math.sin(TAU * ph[0]) * 0.5 + Math.sin(TAU * ph[1]) * 0.3 + Math.sin(TAU * ph[2]) * 0.18;
      const gears = (Math.sin(TAU * ph[3]) * 0.6 + Math.sin(TAU * ph[4]) * 0.25) * Math.min(1, rpm / 3000);
      const inverter = (Math.sin(TAU * ph[5]) + Math.sin(TAU * ph[6])) * 0.05 * Math.min(1, rpm / 600);
      const fade = Math.min(1, rpm / 400);
      const x = (motor * torque * 0.55 + gears * (0.2 + 0.4 * load) + inverter * torque) * fade;
      out[i] = Math.tanh(x * c.drive) * gain;
    }
  }
}

registerProcessor('engine-synth', EngineSynth);
