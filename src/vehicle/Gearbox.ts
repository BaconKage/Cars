import type { GearboxConfig, ShiftStyle } from './types';

/** Gear numbering: -1 = reverse, 0 = neutral, 1..n = forward gears. */
export const REVERSE = -1;
export const NEUTRAL = 0;

interface ShiftProfile {
  /** Fraction of the shift at which the new gear engages. */
  switchAt: number;
  /** Clutch capacity multiplier during the shift, given progress 0..1. */
  clutch: (p: number, switched: boolean) => number;
  /** Throttle multiplier during an upshift (ignition cut), progress 0..1. */
  upCut: (p: number, switched: boolean) => number;
  /** Can a new request retarget a shift that is already in progress (gear skipping)? */
  retarget: boolean;
}

const PROFILES: Record<ShiftStyle, ShiftProfile> = {
  // Luxury automatic: torque dips but never disappears, very smooth.
  torqueConverter: {
    switchAt: 0.5,
    clutch: (p) => 1 - 0.65 * Math.sin(Math.PI * p),
    upCut: (p) => 1 - 0.45 * Math.sin(Math.PI * p),
    retarget: false,
  },
  // Dual clutch: one clutch hands over to the other, small dip, ignition-cut "pop".
  dct: {
    switchAt: 0.5,
    clutch: (p) => 1 - 0.55 * Math.sin(Math.PI * p),
    upCut: (_p, s) => (s ? 1 : 0.35),
    retarget: false,
  },
  // Single clutch (ISR): torque fully cut, then the clutch bites hard = shift kick.
  singleClutch: {
    switchAt: 0.75,
    clutch: (_p, s) => (s ? 1 : 0),
    upCut: (_p, s) => (s ? 1 : 0),
    retarget: false,
  },
  // Koenigsegg LST: near instant, and a second press mid-shift jumps straight to that gear.
  multiClutch: {
    switchAt: 0.5,
    clutch: (p) => 1 - 0.4 * Math.sin(Math.PI * p),
    upCut: (p) => 1 - 0.3 * Math.sin(Math.PI * p),
    retarget: true,
  },
  direct: {
    switchAt: 0,
    clutch: () => 1,
    upCut: () => 1,
    retarget: false,
  },
};

export class Gearbox {
  gear = 1;
  manual = false;
  shifting = false;
  from = 1;
  to = 1;
  private t = 0;
  private switched = false;
  private pending = 0;
  /** > 0 while the HUD should flash a refused shift. */
  refusedFlash = 0;
  /** Set to 1 at the moment a single-clutch gear bites; the vehicle turns it into a jolt. */
  kick = 0;
  /** True for the one step in which a new forward gear engages. */
  engaged = false;
  /** Text like "7 → 4" for the HUD when a shift skipped gears; cleared by the HUD. */
  skipped = '';
  timeSinceShift = 10;
  private profile: ShiftProfile;

  constructor(public cfg: GearboxConfig) {
    this.profile = PROFILES[cfg.style];
    if (cfg.style === 'direct') this.gear = 1;
  }

  refresh(): void {
    this.profile = PROFILES[this.cfg.style];
  }

  get numGears(): number {
    return this.cfg.ratios.length;
  }

  get isDirect(): boolean {
    return this.cfg.style === 'direct';
  }

  /** Total ratio engine→wheels for a gear (negative in reverse, 0 in neutral). */
  ratioFor(gear: number): number {
    if (gear === NEUTRAL) return 0;
    if (gear === REVERSE) return -this.cfg.reverse * this.cfg.finalDrive;
    return this.cfg.ratios[Math.min(gear, this.numGears) - 1] * this.cfg.finalDrive;
  }

  get ratio(): number {
    return this.ratioFor(this.gear);
  }

  get shiftDuration(): number {
    return this.cfg.shiftTimeMs / 1000;
  }

  get progress(): number {
    return this.shifting ? this.t / this.shiftDuration : 1;
  }

  get isUpshift(): boolean {
    return this.shifting && this.to > this.from && this.from > 0;
  }

  get isDownshift(): boolean {
    return this.shifting && this.to < this.from && this.to > 0;
  }

  /** Destination gear (the gear we'll be in once any shift finishes). */
  get targetGear(): number {
    return this.shifting ? this.to + this.pending : this.gear + this.pending;
  }

  /** Change gear immediately (standstill reverse/drive selection, resets). */
  setGear(g: number): void {
    this.gear = g;
    this.shifting = false;
    this.pending = 0;
    this.from = this.to = g;
    this.timeSinceShift = 0;
  }

  /** Start a shift to `target`. Returns false if it can't be done now. */
  shiftTo(target: number): boolean {
    if (this.isDirect) return false;
    target = Math.max(REVERSE, Math.min(this.numGears, target));
    if (this.shifting) {
      if (this.profile.retarget && !this.switched) {
        this.to = target;
        return true;
      }
      // Queue one more step in the same direction.
      const delta = target - this.to;
      this.pending = Math.max(-1, Math.min(1, delta));
      return true;
    }
    if (target === this.gear) return false;
    // Moving into/out of neutral or reverse is a quick, plain clutch action.
    this.from = this.gear;
    this.to = target;
    this.t = 0;
    this.switched = false;
    this.shifting = true;
    this.timeSinceShift = 0;
    return true;
  }

  update(dt: number): void {
    this.timeSinceShift += dt;
    if (this.refusedFlash > 0) this.refusedFlash -= dt;
    this.kick = 0;
    this.engaged = false;
    if (!this.shifting) return;
    this.t += dt;
    const dur = this.shiftDuration;
    if (!this.switched && this.t >= dur * this.profile.switchAt) {
      this.gear = this.to;
      this.switched = true;
      if (this.from > 0 && this.to > 0) {
        this.engaged = true;
        if (Math.abs(this.to - this.from) > 1) this.skipped = `${this.from} → ${this.to}`;
      }
      if (this.cfg.style === 'singleClutch' && this.from > 0 && this.to > 0) this.kick = 1;
    }
    if (this.t >= dur) {
      this.shifting = false;
      this.gear = this.to;
      if (this.pending !== 0) {
        const next = this.gear + this.pending;
        this.pending = 0;
        this.shiftTo(next);
      }
    }
  }

  /** Clutch capacity multiplier from the shift in progress (1 when not shifting). */
  clutchScale(): number {
    if (!this.shifting) return 1;
    // Shifts through neutral/reverse: just open the clutch.
    if (this.from <= 0 || this.to <= 0) return this.switched ? 1 : 0;
    return this.profile.clutch(this.progress, this.switched);
  }

  /** Throttle multiplier from an upshift in progress. */
  throttleScale(): number {
    if (!this.isUpshift) return 1;
    return this.profile.upCut(this.progress, this.switched);
  }

  /** True while the clutch is open enough for a rev-matching blip on downshifts. */
  get wantsBlip(): boolean {
    return this.isDownshift && !this.switched;
  }
}
