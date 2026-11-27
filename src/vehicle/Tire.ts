import type { TireConfig } from './types';

/**
 * Below this speed the slip ratio / slip angle use this value as their denominator.
 * Without it the tyre forces become infinitely stiff near standstill and the car jitters.
 * This is the "low-speed fix": slip turns into a damper that settles the car smoothly.
 */
export const LOW_SPEED = 3.0;

export interface TireForces {
  fx: number;
  fy: number;
  slipRatio: number;
  slipAngle: number;
  /** Combined slip normalised to the peak (1 = at the limit, > 1 = sliding). */
  combined: number;
}

/**
 * Combined-slip tyre model.
 *
 * Longitudinal slip ratio and lateral slip angle are each normalised by their peak value and
 * combined into one slip magnitude `s`. Grip follows a Pacejka-style curve of `s`: it rises
 * almost linearly, peaks at s = 1 and then falls away to a sliding value. The total force is
 * shared between the two directions in proportion to each one's share of the slip, so
 * braking or spinning the tyre while cornering costs cornering grip (and vice-versa).
 */
export class TireModel {
  private B = 0;
  private C = 1.5;
  private peakSlip = 0.1;
  private peakAngle = 0.14;
  private longGrip = 1;

  /** @param shapeOffset added to the curve shape (negative = more grip kept when sliding). */
  constructor(
    private cfg: TireConfig,
    private shapeOffset = 0,
  ) {
    this.refresh();
  }

  /** Recompute curve constants (call after tuning the config). */
  refresh(): void {
    this.C = Math.max(1.05, this.cfg.shape + this.shapeOffset);
    // Choose B so the curve peaks exactly at s = 1: C·atan(B) = π/2.
    this.B = Math.tan(Math.PI / (2 * this.C));
    this.peakSlip = this.cfg.peakSlipRatio;
    this.peakAngle = (this.cfg.peakSlipAngleDeg * Math.PI) / 180;
    this.longGrip = this.cfg.longGrip;
  }

  /** Normalised grip curve: 0 at s=0, 1 at s=1, decays towards sin(C·π/2) when sliding. */
  curve(s: number): number {
    return Math.sin(this.C * Math.atan(this.B * s));
  }

  /** Slope of the curve at zero slip (used for the stiffness estimate). */
  get initialSlope(): number {
    return this.B * this.C;
  }

  /**
   * @param vx contact-patch velocity along the wheel's heading, m/s
   * @param vy contact-patch velocity to the wheel's right, m/s
   * @param omega wheel angular velocity, rad/s (positive = rolling forward)
   * @param radius wheel radius, m
   * @param load normal load, N
   * @param mu friction coefficient after load sensitivity and grip multipliers
   */
  compute(vx: number, vy: number, omega: number, radius: number, load: number, mu: number, out: TireForces): TireForces {
    const vden = Math.max(Math.abs(vx), LOW_SPEED);
    const kappa = (omega * radius - vx) / vden;
    const alpha = Math.atan2(vy, vden);
    out.slipRatio = kappa;
    out.slipAngle = alpha;
    if (load <= 0) {
      out.fx = 0;
      out.fy = 0;
      out.combined = 0;
      return out;
    }
    const sx = kappa / this.peakSlip;
    const sy = alpha / this.peakAngle;
    const s = Math.sqrt(sx * sx + sy * sy);
    out.combined = s;
    if (s < 1e-9) {
      out.fx = 0;
      out.fy = 0;
      return out;
    }
    const f = (mu * load * this.curve(s)) / s;
    // Friction ellipse: a little more grip along the tyre than across it.
    out.fx = f * sx * this.longGrip;
    out.fy = -f * sy;
    return out;
  }

  /** Longitudinal force only (used for the numerical stiffness in the wheel integrator). */
  fxOnly(vx: number, vy: number, omega: number, radius: number, load: number, mu: number): number {
    if (load <= 0) return 0;
    const vden = Math.max(Math.abs(vx), LOW_SPEED);
    const sx = (omega * radius - vx) / vden / this.peakSlip;
    const sy = Math.atan2(vy, vden) / this.peakAngle;
    const s = Math.sqrt(sx * sx + sy * sy);
    if (s < 1e-9) return 0;
    return ((mu * load * this.curve(s)) / s) * sx * this.longGrip;
  }
}
