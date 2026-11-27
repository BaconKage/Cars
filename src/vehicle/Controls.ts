import type { Input } from '../core/input';
import type { Vehicle } from './Vehicle';
import { REVERSE, NEUTRAL } from './Gearbox';

const approach = (v: number, target: number, maxDelta: number) =>
  v < target ? Math.min(target, v + maxDelta) : Math.max(target, v - maxDelta);

/**
 * Turns on/off keys into smooth driver inputs.
 * Keys are either 0 or 1, so without this the car feels twitchy: steering eases in and snaps
 * back to centre twice as fast, throttle ramps over a per-car time, brakes ramp quickly.
 */
export class VehicleControls {
  private reverseHold = 0;
  private driveHold = 0;
  /** > 0 while the HUD should say "press M for manual". */
  autoHint = 0;

  constructor(private input: Input) {}

  update(v: Vehicle, dt: number): void {
    const input = this.input;
    const gb = v.gearbox;
    const out = v.inputs;
    const sc = v.cfg.steering;

    if (input.consume('toggleManual') && !gb.isDirect) {
      gb.manual = !gb.manual;
      if (!gb.manual && gb.gear === NEUTRAL) v.selectGear(1);
    }
    const ups = input.consume('shiftUp');
    const downs = input.consume('shiftDown');
    if (gb.manual) {
      for (let i = 0; i < ups; i++) v.requestShift(1);
      for (let i = 0; i < downs; i++) v.requestShift(-1);
    } else if ((ups || downs) && !gb.isDirect) {
      this.autoHint = 2;
    }
    if (this.autoHint > 0) this.autoHint -= dt;

    const w = input.isDown('throttle');
    const s = input.isDown('brake');
    let throttleT = 0;
    let brakeT = 0;

    // Automatic (and the single-speed Roadster): S at a standstill selects reverse, W selects drive.
    if (!gb.manual || gb.isDirect) {
      const speed = v.forwardSpeed;
      if (gb.gear === REVERSE) {
        throttleT = s ? 1 : 0;
        brakeT = w ? 1 : 0;
        if (w && !s && speed > -0.6) {
          this.driveHold += dt;
          if (this.driveHold > 0.12) v.selectGear(1);
        } else this.driveHold = 0;
      } else {
        throttleT = w ? 1 : 0;
        brakeT = s ? 1 : 0;
        if (s && !w && speed < 0.6) {
          this.reverseHold += dt;
          if (this.reverseHold > 0.12) v.selectGear(REVERSE);
        } else this.reverseHold = 0;
      }
    } else {
      throttleT = w ? 1 : 0;
      brakeT = s ? 1 : 0;
    }

    const ramp = Math.max(0.02, sc.throttleRampS);
    out.throttle = approach(out.throttle, throttleT, (dt / ramp) * (throttleT < out.throttle ? 2 : 1));
    // Brakes bite almost instantly (games and real brake assist both do this).
    out.brake = approach(out.brake, brakeT, dt / (brakeT > out.brake ? 0.05 : 0.06));
    out.handbrake = approach(out.handbrake, input.isDown('handbrake') ? 1 : 0, dt / 0.05);
    out.thrust = input.isDown('thrusters');

    // Steering: ease in, return to centre twice as fast, a bit slower at very high speed.
    const steerT = (input.isDown('right') ? 1 : 0) - (input.isDown('left') ? 1 : 0);
    const speedFactor = 1 - 0.35 * Math.min(1, v.speedKmh / 250);
    const rate = sc.steerRate * speedFactor;
    const returning = steerT === 0 || Math.sign(steerT) !== Math.sign(out.steer);
    out.steer = approach(out.steer, steerT, dt * rate * (returning ? 2 : 1));
  }

  reset(v: Vehicle): void {
    v.inputs.throttle = v.inputs.brake = v.inputs.steer = v.inputs.handbrake = 0;
    v.inputs.thrust = false;
    this.reverseHold = this.driveHold = 0;
  }
}
