import * as THREE from 'three';
import type { Vehicle } from '../vehicle/Vehicle';
import type { Settings } from '../core/settings';

/**
 * Times your runs the way car magazines do and pops up the result:
 * 0–100 and 0–200 km/h from a standstill, 100–0 braking distance, and your top speed.
 * Bests are kept per car.
 */
export class PerfTimer {
  private state: 'idle' | 'armed' | 'running' = 'idle';
  private t = 0;
  private got100 = false;
  private braking = false;
  private brakeFrom = new THREE.Vector3();
  private peak = 0;
  private peakReported = 0;

  constructor(
    private settings: Settings,
    private toast: (label: string, value: string, best: boolean) => void,
  ) {}

  reset(): void {
    this.state = 'idle';
    this.braking = false;
    this.peak = this.peakReported = 0;
  }

  update(v: Vehicle, dt: number): void {
    const kmh = v.speedKmh;
    const forward = v.forwardSpeed > 0;
    const mph = this.settings.mph;
    const best = (this.settings.best[v.cfg.id] ??= {});

    // --- standing start ---
    if (kmh < 0.8) {
      this.state = 'armed';
      this.t = 0;
      this.got100 = false;
    } else if (this.state === 'armed' && forward && v.inputs.throttle > 0.1) {
      this.state = 'running';
    }
    if (this.state === 'running') {
      this.t += dt;
      if (v.inputs.brake > 0.2 || !forward || this.t > 40) this.state = 'idle';
      else if (!this.got100 && kmh >= 100) {
        this.got100 = true;
        const isBest = !best.t100 || this.t < best.t100;
        if (isBest) best.t100 = this.t;
        this.toast(mph ? '0–62 mph' : '0–100 km/h', `${this.t.toFixed(2)} s`, isBest);
      } else if (kmh >= 200) {
        const isBest = !best.t200 || this.t < best.t200;
        if (isBest) best.t200 = this.t;
        this.toast(mph ? '0–124 mph' : '0–200 km/h', `${this.t.toFixed(2)} s`, isBest);
        this.state = 'idle';
      }
    }

    // --- 100–0 braking: starts as the speed drops through 100 with the brake down ---
    if (!this.braking && forward && kmh <= 100 && kmh > 97 && v.inputs.brake > 0.6 && v.inputs.throttle < 0.05) {
      this.braking = true;
      this.brakeFrom.copy(v.pos);
    }
    if (this.braking) {
      if (v.inputs.brake < 0.3 || v.inputs.throttle > 0.05) this.braking = false;
      else if (kmh < 0.5) {
        const d = v.pos.distanceTo(this.brakeFrom);
        const isBest = !best.brake || d < best.brake;
        if (isBest) best.brake = d;
        this.toast(mph ? '62–0 mph' : '100–0 km/h', `${d.toFixed(1)} m`, isBest);
        this.braking = false;
      }
    }

    // --- top speed: report a peak once you come off it ---
    if (kmh > this.peak) this.peak = kmh;
    if (this.peak > 150 && kmh < this.peak - 12 && this.peak > this.peakReported + 2) {
      const isBest = !best.top || this.peak > best.top;
      if (isBest) best.top = this.peak;
      const shown = mph ? `${Math.round(this.peak * 0.621)} mph` : `${Math.round(this.peak)} km/h`;
      this.toast('Top speed', shown, isBest);
      this.peakReported = this.peak;
    }
    if (kmh < 80) this.peak = this.peakReported = 0;
  }
}
