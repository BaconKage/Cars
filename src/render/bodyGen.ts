import * as THREE from 'three';

/**
 * Procedural car bodies.
 *
 * A body is described by a few cross-sections ("stations") along its length. Each station gives
 * the half-width, the underside height, the shoulder (belt) height and the crown of the upper
 * surface (hood / deck). Stations are interpolated with a monotone cubic, so the shape flows
 * without overshooting, and lofted into a smooth closed skin. Wheel arches are cut by lifting the
 * underside around each physics wheel. The greenhouse (glass + roof) is lofted the same way from
 * its own stations and sits on the body's upper surface.
 *
 * All heights are metres above the ground. f runs 0 (rear bumper) → 1 (front bumper).
 */

export interface BodyStation {
  f: number;
  /** Half-width, m. */
  hw: number;
  /** Underside height, m. */
  bottom: number;
  /** Shoulder line height (widest point), m. */
  belt: number;
  /** Height of the upper surface at the centreline, m (may be below belt: a channel between fenders). */
  top: number;
}

export interface CabinStation {
  f: number;
  /** Half-width at the base and at the roof edge, m. */
  hwB: number;
  hwT: number;
  /** Roof height at the centreline, m. Equal to the body top = no cabin here. */
  roof: number;
}

export interface Arch {
  /** Wheel centre z in body space (m, same space as the loft), wheel radius. */
  z: number;
  radius: number;
}

export interface LoftOptions {
  length: number;
  /** z of the rear bumper in body space; front bumper = zRear + length. */
  zRear: number;
  /** Superellipse exponents: higher = boxier. */
  sideExp?: number;
  crownExp?: number;
  rings?: number;
}

/** Monotone cubic interpolation (Fritsch–Carlson): smooth and never overshoots the data. */
class Monotone {
  private m: number[];
  constructor(
    private xs: number[],
    private ys: number[],
  ) {
    const n = xs.length;
    const d: number[] = [];
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
    const m = new Array(n).fill(0);
    m[0] = d[0] ?? 0;
    m[n - 1] = d[n - 2] ?? 0;
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) {
        m[i] = m[i + 1] = 0;
        continue;
      }
      const a = m[i] / d[i];
      const b = m[i + 1] / d[i];
      const s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        m[i] = t * a * d[i];
        m[i + 1] = t * b * d[i];
      }
    }
    this.m = m;
  }
  at(x: number): number {
    const { xs, ys, m } = this;
    const n = xs.length;
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  }
}

function interpolator<T extends { f: number }>(stations: T[], key: keyof T): Monotone {
  const sorted = [...stations].sort((a, b) => a.f - b.f);
  return new Monotone(
    sorted.map((s) => s.f),
    sorted.map((s) => s[key] as unknown as number),
  );
}

export class BodyShape {
  private hw: Monotone;
  private bottom: Monotone;
  private belt: Monotone;
  private top: Monotone;
  readonly fMin: number;
  readonly fMax: number;

  constructor(
    stations: BodyStation[],
    private arches: Arch[],
    readonly opts: LoftOptions,
  ) {
    this.hw = interpolator(stations, 'hw');
    this.bottom = interpolator(stations, 'bottom');
    this.belt = interpolator(stations, 'belt');
    this.top = interpolator(stations, 'top');
    this.fMin = Math.min(...stations.map((s) => s.f));
    this.fMax = Math.max(...stations.map((s) => s.f));
  }

  zAt(f: number): number {
    return this.opts.zRear + f * this.opts.length;
  }

  /** Section parameters at f, with the wheel arches applied. */
  section(f: number) {
    const z = this.zAt(f);
    const belt = this.belt.at(f);
    let bottom = this.bottom.at(f);
    for (const a of this.arches) {
      const r = a.radius + 0.055;
      const dz = z - a.z;
      if (Math.abs(dz) < r) {
        const archY = a.radius + Math.sqrt(r * r - dz * dz);
        bottom = Math.max(bottom, Math.min(archY, belt - 0.05));
      }
    }
    return { z, hw: this.hw.at(f), bottom, belt, top: this.top.at(f) };
  }

  /** Height of the upper surface at (x, f): used to seat the greenhouse and details. */
  surfaceY(f: number, x = 0): number {
    const s = this.section(f);
    const u = Math.min(1, Math.abs(x) / Math.max(0.01, s.hw));
    const ce = this.opts.crownExp ?? 2.6;
    // Inverse of x = hw·cos^(2/n)θ → sinθ, then y = belt + (top − belt)·sin^(2/n)θ.
    const c = Math.pow(u, ce / 2);
    const sn = Math.sqrt(Math.max(0, 1 - c * c));
    return s.belt + (s.top - s.belt) * Math.pow(sn, 2 / ce);
  }

  /** Is the point (x, y) inside the body section at f? */
  contains(x: number, y: number, f: number): boolean {
    const s = this.section(f);
    const ax = Math.abs(x) / Math.max(1e-3, s.hw);
    if (ax > 1) return false;
    if (y < s.belt) {
      if (y < s.bottom) return false;
      const se = this.opts.sideExp ?? 5;
      return Math.pow(ax, se) + Math.pow((s.belt - y) / Math.max(1e-3, s.belt - s.bottom), se) <= 1;
    }
    if (s.top <= s.belt) return false;
    const ce = this.opts.crownExp ?? 2.6;
    return Math.pow(ax, ce) + Math.pow((y - s.belt) / (s.top - s.belt), ce) <= 1;
  }

  /**
   * Where the skin is, looking from the front (dir = 1) or rear (dir = -1) at the point (x, y).
   * Returns the body fraction f of the surface, or null if the line misses the body.
   */
  endSurface(x: number, y: number, dir: 1 | -1): number | null {
    const start = dir > 0 ? this.fMax : this.fMin;
    const steps = 400;
    for (let i = 0; i <= steps; i++) {
      const f = start - (dir * 0.6 * i) / steps;
      if (this.contains(x, y, f)) return f;
    }
    return null;
  }

  /** x of the side skin at height y and fraction f (0 if y misses the section). */
  sideX(y: number, f: number): number {
    const s = this.section(f);
    if (y < s.bottom) return 0;
    if (y <= s.belt) {
      const se = this.opts.sideExp ?? 5;
      const t = (s.belt - y) / Math.max(1e-3, s.belt - s.bottom);
      return s.hw * Math.pow(Math.max(0, 1 - Math.pow(t, se)), 1 / se);
    }
    if (s.top <= s.belt || y > s.top) return 0;
    const ce = this.opts.crownExp ?? 2.6;
    const t = (y - s.belt) / (s.top - s.belt);
    return s.hw * Math.pow(Math.max(0, 1 - Math.pow(t, ce)), 1 / ce);
  }

  /** Closed, smooth skin of the lower body. */
  buildGeometry(): THREE.BufferGeometry {
    const K = 18; // points per half ring
    const N = this.opts.rings ?? 120;
    const se = this.opts.sideExp ?? 5;
    const ce = this.opts.crownExp ?? 2.6;
    const ringSize = 2 * K;
    const pos: number[] = [];
    const idx: number[] = [];
    const ring = (f: number) => {
      const s = this.section(f);
      const pts: [number, number][] = [];
      for (let k = 0; k <= K; k++) {
        const th = -Math.PI / 2 + (Math.PI * k) / K;
        const c = Math.max(0, Math.cos(th));
        let x: number;
        let y: number;
        if (th < 0) {
          x = s.hw * Math.pow(c, 2 / se);
          y = s.belt - (s.belt - s.bottom) * Math.pow(-Math.sin(th), 2 / se);
        } else {
          x = s.hw * Math.pow(c, 2 / ce);
          y = s.belt + (s.top - s.belt) * Math.pow(Math.sin(th), 2 / ce);
        }
        pts.push([x, y]);
      }
      // Left half (x > 0 is the car's left), then the mirrored right half.
      const out: [number, number][] = [...pts];
      for (let k = K - 1; k >= 1; k--) out.push([-pts[k][0], pts[k][1]]);
      return { s, out };
    };
    // Rings packed closer near the bumpers where the shape changes fastest.
    const fs: number[] = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const e = 0.5 - 0.5 * Math.cos(Math.PI * t);
      fs.push(this.fMin + (this.fMax - this.fMin) * (0.35 * t + 0.65 * e));
    }
    for (const f of fs) {
      const { s, out } = ring(f);
      for (const [x, y] of out) pos.push(x, y, s.z);
    }
    for (let i = 0; i < N; i++) {
      const a = i * ringSize;
      const b = (i + 1) * ringSize;
      for (let k = 0; k < ringSize; k++) {
        const k2 = (k + 1) % ringSize;
        // Winding so normals face outward (+x on the left side, rings run rear → front).
        idx.push(a + k, a + k2, b + k);
        idx.push(b + k, a + k2, b + k2);
      }
    }
    // End caps (fans to the centre of each end ring).
    const cap = (ringIndex: number, flip: boolean) => {
      const base = ringIndex * ringSize;
      let cx = 0;
      let cy = 0;
      for (let k = 0; k < ringSize; k++) cy += pos[(base + k) * 3 + 1];
      cy /= ringSize;
      const z = pos[base * 3 + 2];
      const c = pos.length / 3;
      pos.push(cx, cy, z);
      for (let k = 0; k < ringSize; k++) {
        const k2 = (k + 1) % ringSize;
        if (flip) idx.push(c, base + k2, base + k);
        else idx.push(c, base + k, base + k2);
      }
      cx = 0;
    };
    cap(0, true);
    cap(N, false);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }
}

/**
 * Greenhouse: windscreen, side glass, rear glass and (optionally) a painted roof.
 * Returns one geometry with two groups: 0 = glass, 1 = roof panel.
 */
export function buildGreenhouse(body: BodyShape, cabin: CabinStation[], roofPaint: boolean): THREE.BufferGeometry {
  const hwB = interpolator(cabin, 'hwB');
  const hwT = interpolator(cabin, 'hwT');
  const roof = interpolator(cabin, 'roof');
  const f0 = Math.min(...cabin.map((c) => c.f));
  const f1 = Math.max(...cabin.map((c) => c.f));
  const N = 64;
  const P = 6; // points per side
  const ringSize = 2 * P - 1;
  const pos: number[] = [];
  let maxH = 0;
  const heights: number[] = [];
  for (let i = 0; i <= N; i++) {
    const f = f0 + ((f1 - f0) * i) / N;
    const base = body.surfaceY(f, hwB.at(f)) - 0.01;
    const r = Math.max(base, roof.at(f));
    heights.push(r - base);
    maxH = Math.max(maxH, r - base);
    const h = r - base;
    const edge = r - Math.min(0.07, 0.3 * h);
    const wb = hwB.at(f);
    const wt = Math.min(wb, hwT.at(f));
    const side: [number, number][] = [
      [wb, base],
      [wb * 0.55 + wt * 0.45 + 0.015, base + 0.5 * (edge - base)],
      [wt, edge],
      [wt * 0.78, r - 0.012 * Math.min(1, h * 4)],
      [wt * 0.42, r - 0.002],
      [0, r],
    ];
    const z = body.zAt(f);
    for (const [x, y] of side) pos.push(x, y, z);
    for (let k = P - 2; k >= 0; k--) pos.push(-side[k][0], side[k][1], z);
  }
  const glass: number[] = [];
  const roofIdx: number[] = [];
  const pa = new THREE.Vector3();
  const pb = new THREE.Vector3();
  const pc = new THREE.Vector3();
  const at = (i: number, v: THREE.Vector3) => v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  for (let i = 0; i < N; i++) {
    const a = i * ringSize;
    const b = (i + 1) * ringSize;
    const tall = Math.min(heights[i], heights[i + 1]) > 0.5 * maxH;
    for (let k = 0; k < ringSize - 1; k++) {
      // The roof panel is the near-flat top strip; windscreen and rear glass are sloped.
      let isRoof = false;
      if (roofPaint && tall && k >= 3 && k < ringSize - 4) {
        at(a + k, pa);
        at(a + k + 1, pb);
        at(b + k, pc);
        const n = pb.sub(pa).cross(pc.sub(pa)).normalize();
        isRoof = n.y > 0.94;
      }
      const list = isRoof ? roofIdx : glass;
      list.push(a + k, a + k + 1, b + k);
      list.push(b + k, a + k + 1, b + k + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex([...glass, ...roofIdx]);
  g.addGroup(0, glass.length, 0);
  g.addGroup(glass.length, roofIdx.length, 1);
  g.computeVertexNormals();
  return g;
}
