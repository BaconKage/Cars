import type { EngineConfig } from './types';

export const RPM_TO_RAD = (2 * Math.PI) / 60;
export const RAD_TO_RPM = 60 / (2 * Math.PI);

/**
 * Engine: torque curve, idle control, engine braking, bouncing rev limiter, turbo lag.
 * The crank speed `omega` is integrated by the drivetrain; this class only produces torque.
 */
export class Engine {
  omega: number;
  /** Turbo boost 0..1. */
  boost = 0;
  /** Effective throttle after idle control / limiter cut, for sound and telemetry. */
  throttleEff = 0;
  /** True for a moment each time the limiter cuts fuel (sound + HUD). */
  limiterActive = false;
  private cutTimer = 0;
  /** Fuel cut on overrun (lift-off at high rpm) – drives the exhaust crackle. */
  overrun = false;
  peakTorque = 0;
  /** rpm where the torque curve peaks (launch target). */
  peakTorqueRpm = 0;
  /** Torque the engine produced last call, Nm (telemetry). */
  lastTorque = 0;

  constructor(public cfg: EngineConfig) {
    this.omega = cfg.electric ? 0 : cfg.idleRpm * RPM_TO_RAD;
    this.refresh();
  }

  refresh(): void {
    this.peakTorque = 0;
    for (const [rpm, nm] of this.cfg.torqueCurve) {
      if (nm > this.peakTorque) {
        this.peakTorque = nm;
        this.peakTorqueRpm = rpm;
      }
    }
  }

  get rpm(): number {
    return this.omega * RAD_TO_RPM;
  }

  /** Full-throttle, full-boost torque at an rpm. */
  curveTorque(rpm: number): number {
    const c = this.cfg.torqueCurve;
    if (rpm <= c[0][0]) {
      // Below the first point, fade towards a fraction of it (engines make little torque near 0 rpm).
      return this.cfg.electric ? c[0][1] : c[0][1] * Math.max(0.3, rpm / c[0][0]);
    }
    for (let i = 1; i < c.length; i++) {
      if (rpm <= c[i][0]) {
        const [r0, t0] = c[i - 1];
        const [r1, t1] = c[i];
        return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
      }
    }
    // Past the last point the torque falls off quickly.
    const [rl, tl] = c[c.length - 1];
    return Math.max(0, tl * (1 - (rpm - rl) / 1500));
  }

  /** Full-throttle torque available right now (current rpm and boost), Nm. */
  availableTorque(): number {
    let t = this.curveTorque(this.rpm);
    if (this.cfg.turboLag > 0) t *= this.cfg.turboBaseFraction + (1 - this.cfg.turboBaseFraction) * this.boost;
    return t;
  }

  /** Turbo spool, limiter timer. Call once per substep before torque(). */
  update(throttle: number, dt: number): void {
    const cfg = this.cfg;
    if (cfg.turboLag > 0) {
      // The torque curve is steady-state (full boost). Lag is the transient: the turbo spools
      // slowly at low rpm (little exhaust flow) and quickly near the top.
      const flow = Math.min(1, Math.max(0, (this.rpm - cfg.idleRpm) / (0.45 * (cfg.redlineRpm - cfg.idleRpm))));
      const target = throttle;
      const rate = target > this.boost ? (0.25 + 0.75 * flow) / cfg.turboLag : 4 / cfg.turboLag; // dumps faster than it builds
      this.boost += (target - this.boost) * (1 - Math.exp(-rate * dt));
    }
    if (this.cutTimer > 0) this.cutTimer -= dt;
    if (this.rpm > cfg.limiterRpm) this.cutTimer = cfg.electric ? 0.01 : 0.055;
    this.limiterActive = this.cutTimer > 0;
  }

  /** Net crank torque (Nm) for a throttle position 0..1. */
  torque(throttle: number): number {
    const cfg = this.cfg;
    const rpm = this.rpm;
    let thr = throttle;

    if (!cfg.electric) {
      // Idle controller: open the throttle a little to hold idle.
      const idleThr = Math.min(1, Math.max(0, (cfg.idleRpm + 60 - rpm) / 400)) * 0.35;
      thr = Math.max(thr, idleThr);
    }
    if (this.cutTimer > 0) thr = 0;
    this.throttleEff = thr;
    this.overrun = !cfg.electric && throttle < 0.05 && rpm > cfg.idleRpm * 2.2;

    let drive = this.curveTorque(rpm);
    if (cfg.turboLag > 0) drive *= cfg.turboBaseFraction + (1 - cfg.turboBaseFraction) * this.boost;

    let drag: number;
    if (cfg.electric) {
      // Regenerative braking on lift-off, fading out at very low speed.
      drag = cfg.engineBrakeNm * Math.min(1, rpm / 1500);
    } else {
      drag = cfg.engineBrakeNm * (0.12 + 0.88 * Math.min(1.2, rpm / cfg.redlineRpm));
      if (rpm < cfg.idleRpm * 0.5) drag *= rpm / (cfg.idleRpm * 0.5);
    }
    const t = thr * drive - (1 - thr) * drag;
    this.lastTorque = t;
    return t;
  }
}
