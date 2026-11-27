import * as THREE from 'three';
import type { Vehicle } from '../vehicle/Vehicle';
import type { CarConfig } from '../vehicle/types';
import { BodyShape, buildGreenhouse } from './bodyGen';
import type { CarLook, DetailPart, PartMat } from './look';
import { buildWheel, type WheelParts } from './wheels';
import { loadCarModel, type FitFrame, type FittedModel } from './modelLoader';

const DEG = Math.PI / 180;

/** Materials for one car. Lights are per car so brake lights can glow independently. */
function makeMaterials(cfg: CarConfig, look: CarLook | undefined) {
  const paint = new THREE.MeshPhysicalMaterial({
    color: cfg.body.color,
    metalness: look?.paint.metalness ?? 0.5,
    roughness: look?.paint.roughness ?? 0.3,
    clearcoat: look?.paint.clearcoat ?? 1,
    clearcoatRoughness: 0.04,
  });
  return {
    paint,
    glass: new THREE.MeshPhysicalMaterial({ color: look?.glassTint ?? 0x0a0d12, metalness: 0.25, roughness: 0.04, clearcoat: 1 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x0e0e10, roughness: 0.62 }),
    carbon: new THREE.MeshPhysicalMaterial({ color: 0x1b1c1f, metalness: 0.35, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.12 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.07 }),
    head: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xe4ecff, emissiveIntensity: 1.3, roughness: 0.2 }),
    drl: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 3 }),
    tail: new THREE.MeshStandardMaterial({ color: 0x4a0000, emissive: 0xff1208, emissiveIntensity: 0.7, roughness: 0.3 }),
    plate: new THREE.MeshStandardMaterial({ color: 0xeeeee8, roughness: 0.55 }),
    accent: new THREE.MeshStandardMaterial({ color: look?.accent ?? 0x111111, roughness: 0.4 }),
    liner: new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 1, side: THREE.DoubleSide }),
  };
}
type Mats = ReturnType<typeof makeMaterials>;

/**
 * The car you see: a lofted procedural body (or a real GLB model when the car's look names one),
 * four wheels that spin, steer and ride the suspension, lights, exhaust pops and thruster flames.
 * Physics never reads any of this.
 */
export class CarVisual {
  readonly root = new THREE.Group();
  /** Ground-relative body frame: y = height above ground, z = metres from the centre of mass. */
  private bodyFrame = new THREE.Group();
  private procedural = new THREE.Group();
  private wheelGroups: THREE.Group[] = [];
  private wheelParts: WheelParts[] = [];
  private modelWheels: (THREE.Object3D | null)[] = [];
  /** With a real model, wheels sit in the model's own arches (centre at rest, COM frame). */
  private modelWheelPos: (THREE.Vector3 | null)[] = [];
  private mats: Mats;
  private flameGroup: THREE.Group | null = null;
  private flameMat: THREE.MeshBasicMaterial | null = null;
  private exhaustFlames: THREE.Mesh[] = [];
  private exhaustMat: THREE.MeshBasicMaterial | null = null;
  private discHeat = [0, 0, 0, 0];
  private tmpPos = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private disposed = false;
  exhaustFlash = 0;
  /** Body-space z of the bumpers. */
  readonly zRear: number;
  readonly zFront: number;

  /**
   * @param prewarm compiles an object's shaders ahead of time (see SceneManager.prewarm), so
   *   nothing compiles mid-drive. Called for the car itself and for a real model before it shows.
   */
  constructor(
    private v: Vehicle,
    scene: THREE.Scene,
    private prewarm?: (o: THREE.Object3D) => Promise<void>,
  ) {
    const cfg = v.cfg;
    const look = cfg.look;
    this.mats = makeMaterials(cfg, look);
    this.zFront = v.a + cfg.body.frontOverhang;
    this.zRear = this.zFront - cfg.body.length;
    this.bodyFrame.position.y = -cfg.cgHeight;
    this.root.add(this.bodyFrame);
    this.bodyFrame.add(this.procedural);

    if (look) this.buildBody(look);
    this.buildWheels();
    this.buildEffects();

    if (look?.model) {
      // Show nothing until the real model arrives (no pop from the stand-in body);
      // fall back to the procedural car only if loading fails.
      this.setProceduralVisible(false);
      loadCarModel(look.model, this.fitFrame)
        .then(async (m) => {
          // Compile the model's shaders while it's still off screen, then show it.
          const parts = [m.body, ...m.wheels].filter((o): o is THREE.Object3D => !!o);
          await Promise.all(parts.map((o) => this.prewarm?.(o).catch(() => undefined)));
          this.applyModel(m);
        })
        .catch((err) => {
          console.warn(`Model for ${cfg.name} failed to load, using the procedural body.`, err);
          this.setProceduralVisible(true);
        });
    }

    scene.add(this.root);
    void this.prewarm?.(this.root).catch(() => undefined);
  }

  private setProceduralVisible(on: boolean): void {
    this.procedural.visible = on;
    for (const p of this.wheelParts) {
      p.spin.visible = on;
      p.fixed.visible = on;
    }
  }

  /** Swap the procedural body for a fitted real model. Model wheels replace ours if all four were found. */
  applyModel(m: FittedModel): void {
    if (this.disposed) return;
    this.procedural.visible = false;
    this.bodyFrame.add(m.body);
    if (m.wheels.every((w) => w)) {
      this.modelWheels = m.wheels;
      this.modelWheelPos = m.wheelCentres.map((c) => (c ? c.clone().setY(c.y - this.v.cfg.cgHeight) : null));
      for (let i = 0; i < 4; i++) {
        this.wheelParts[i].spin.visible = false;
        this.wheelParts[i].fixed.visible = false;
        this.wheelGroups[i].add(m.wheels[i]!);
      }
    } else {
      // Model without separable wheels: keep ours.
      for (const p of this.wheelParts) p.spin.visible = p.fixed.visible = true;
    }
  }

  /** Repaint the body (garage paint picker). */
  setPaint(color: number): void {
    this.mats.paint.color.set(color);
  }

  /** Fit frame for loading a model onto this car. */
  get fitFrame(): FitFrame {
    const cfg = this.v.cfg;
    return { length: cfg.body.length, frontAxleZ: this.v.a, rearAxleZ: -this.v.b, zRear: this.zRear, paintColor: cfg.body.color, paint: this.mats.paint };
  }

  /** Body-space z from a body fraction f (0 = rear bumper, 1 = front bumper). */
  private zAt(f: number): number {
    return this.zRear + f * this.v.cfg.body.length;
  }

  private buildBody(look: CarLook): void {
    const v = this.v;
    const cfg = v.cfg;
    const t = cfg.tires;
    const shape = new BodyShape(
      look.body,
      [
        { z: v.a, radius: t.radiusF },
        { z: -v.b, radius: t.radiusR },
      ],
      { length: cfg.body.length, zRear: this.zRear, sideExp: look.sideExp, crownExp: look.crownExp },
    );
    const body = new THREE.Mesh(shape.buildGeometry(), this.mats.paint);
    body.castShadow = body.receiveShadow = true;
    body.name = 'body';
    this.procedural.add(body);

    const gh = new THREE.Mesh(buildGreenhouse(shape, look.cabin, look.roofPaint), [this.mats.glass, this.mats.paint]);
    gh.castShadow = true;
    gh.name = 'greenhouse';
    this.procedural.add(gh);

    // Dark wheel-well liners so you don't see painted underside through the arches.
    for (const [z, r, track] of [
      [v.a, t.radiusF, cfg.trackF],
      [-v.b, t.radiusR, cfg.trackR],
    ] as const) {
      const g = new THREE.CylinderGeometry(r + 0.05, r + 0.05, track + 0.36, 24, 1, true, Math.PI, Math.PI);
      g.rotateZ(-Math.PI / 2);
      const liner = new THREE.Mesh(g, this.mats.liner);
      liner.position.set(0, r, z);
      this.procedural.add(liner);
    }
    // Flat dark underbody between the arches.
    const under = new THREE.Mesh(new THREE.PlaneGeometry(cfg.body.width * 0.9, cfg.body.length * 0.8), this.mats.trim);
    under.rotation.x = Math.PI / 2;
    under.position.set(0, cfg.body.groundClearance + 0.02, (this.zFront + this.zRear) / 2);
    this.procedural.add(under);

    for (const p of look.parts) {
      this.procedural.add(this.makePart(p, false, shape));
      if (p.mirror) this.procedural.add(this.makePart(p, true, shape));
    }
  }

  private makePart(p: DetailPart, mirrored: boolean, shape: BodyShape): THREE.Mesh {
    let geo: THREE.BufferGeometry;
    if (p.shape === 'cyl') {
      geo = new THREE.CylinderGeometry(p.size[0], p.size[0], p.size[1], 20);
      geo.rotateX(Math.PI / 2);
    } else {
      geo = new THREE.BoxGeometry(p.size[0], p.size[1], p.size[2]);
    }
    const m = new THREE.Mesh(geo, this.matFor(p.mat));
    let x = mirrored ? -p.at[0] : p.at[0];
    let y = p.at[1];
    let z = this.zAt(p.at[2]);
    // Depth of the part along the snap direction, and how much of it sinks into the skin.
    const inset = p.inset ?? 0.35;
    const depthZ = p.shape === 'cyl' ? p.size[1] : p.size[2];
    if (p.snap === 'front' || p.snap === 'rear') {
      const dir = p.snap === 'front' ? 1 : -1;
      const f = shape.endSurface(x, y, dir);
      if (f !== null) z = this.zAt(f) + dir * depthZ * (0.5 - inset);
    } else if (p.snap === 'side') {
      const sx = shape.sideX(y, p.at[2]);
      if (sx > 0) x = Math.sign(x || 1) * (sx + p.size[0] * (0.5 - inset));
    } else if (p.snap === 'top') {
      y = shape.surfaceY(p.at[2], x) + p.size[1] * (0.5 - inset);
    }
    m.position.set(x, y, z);
    if (p.rot) {
      const s = mirrored ? -1 : 1;
      m.rotation.set(p.rot[0] * DEG, s * p.rot[1] * DEG, s * p.rot[2] * DEG);
    }
    m.castShadow = p.mat !== 'head' && p.mat !== 'drl';
    return m;
  }

  private matFor(k: PartMat): THREE.Material {
    return this.mats[k];
  }

  private buildWheels(): void {
    const look = this.v.cfg.look?.wheel ?? { style: 'twin' as const, rimFraction: 0.74, rimColor: 0xb0b4ba, rimMetal: 1, caliperColor: 0x333333 };
    for (const w of this.v.wheels) {
      const g = new THREE.Group();
      g.name = `wheel_${['fl', 'fr', 'rl', 'rr'][w.index]}`;
      const parts = buildWheel(w.radius, w.width, look, w.isLeft ? 1 : -1);
      g.add(parts.spin, parts.fixed);
      this.root.add(g);
      this.wheelGroups.push(g);
      this.wheelParts.push(parts);
    }
  }

  private buildEffects(): void {
    const cfg = this.v.cfg;
    // Exhaust pops: a flame at every rear chrome tip (or one in the middle).
    if (!cfg.engine.electric) {
      this.exhaustMat = new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const geo = new THREE.ConeGeometry(0.06, 0.45, 10);
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, 0, -0.24);
      const tips = (cfg.look?.parts ?? []).filter((p) => p.mat === 'chrome' && p.shape === 'cyl' && p.at[2] < 0.05);
      const spots: [number, number][] = [];
      for (const t of tips) {
        spots.push([t.at[0], t.at[1]]);
        if (t.mirror) spots.push([-t.at[0], t.at[1]]);
      }
      if (spots.length === 0) spots.push([0, cfg.body.groundClearance + 0.18]);
      for (const [x, y] of spots) {
        const f = new THREE.Mesh(geo, this.exhaustMat);
        f.position.set(x, y, this.zRear - 0.02);
        f.scale.setScalar(0);
        this.bodyFrame.add(f);
        this.exhaustFlames.push(f);
      }
    }

    // Rocket thrusters (Roadster): nozzles hidden low in the rear, blue flames.
    if (cfg.thrusters) {
      this.flameGroup = new THREE.Group();
      this.flameMat = new THREE.MeshBasicMaterial({ color: 0x9fd4ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const nozzleMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, metalness: 0.9, roughness: 0.3 });
      for (const s of [-1, 1]) {
        const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.2, 16), nozzleMat);
        nozzle.rotation.x = Math.PI / 2;
        nozzle.position.set(s * 0.42, 0.5, this.zRear + 0.06);
        this.bodyFrame.add(nozzle);
        const fgeo = new THREE.ConeGeometry(0.11, 1.6, 14);
        fgeo.rotateX(-Math.PI / 2);
        fgeo.translate(0, 0, -0.8);
        const flame = new THREE.Mesh(fgeo, this.flameMat);
        flame.position.set(s * 0.42, 0.5, this.zRear - 0.04);
        this.flameGroup.add(flame);
      }
      this.bodyFrame.add(this.flameGroup);
    }
  }

  update(alpha: number, dt: number): void {
    const v = this.v;
    v.interpolate(alpha, this.tmpPos, this.tmpQuat);
    this.root.position.copy(this.tmpPos);
    this.root.quaternion.copy(this.tmpQuat);

    for (let i = 0; i < 4; i++) {
      const w = v.wheels[i];
      const g = this.wheelGroups[i];
      // Blend between the last two physics steps, like the body, so wheels never judder.
      const susp = w.prevSuspLength + (w.suspLength - w.prevSuspLength) * alpha;
      const steer = w.prevSteer + (w.steer - w.prevSteer) * alpha;
      const spin = w.prevSpin + (w.spin - w.prevSpin) * alpha;
      const mp = this.modelWheelPos[i];
      if (mp) {
        // Model's wheel position, moved up/down by how far the suspension is from its rest length.
        const staticLen = w.restLength - w.staticLoad / w.spring;
        g.position.set(mp.x, mp.y + (staticLen - susp), mp.z);
      } else {
        g.position.set(w.local.x, w.local.y - susp, w.local.z);
      }
      g.rotation.set(0, -steer, 0);
      this.wheelParts[i].spin.rotation.x = spin;
      const mw = this.modelWheels[i];
      if (mw) mw.rotation.x = spin;
      // Brake discs heat up under hard braking and cool slowly.
      const heatIn = (w.brakeTorque / Math.max(1, w.brakeMax)) * Math.abs(w.omega) * 0.004;
      this.discHeat[i] = Math.min(1, Math.max(0, this.discHeat[i] + heatIn * dt * 10 - dt * 0.12));
      this.wheelParts[i].discMat.emissiveIntensity = Math.max(0, this.discHeat[i] - 0.25) * 3;
    }

    this.mats.tail.emissiveIntensity = v.inputs.brake > 0.05 ? 4 : 0.7;

    if (this.flameGroup && this.flameMat) {
      const on = v.thrusting;
      this.flameMat.opacity += ((on ? 0.95 : 0) - this.flameMat.opacity) * Math.min(1, dt * 18);
      this.flameGroup.scale.set(1, 1, on ? 0.85 + Math.random() * 0.3 : 0.3);
      // Never toggle `visible` (that would compile a shader mid-drive); collapse it instead.
      if (this.flameMat.opacity <= 0.02) this.flameGroup.scale.set(0, 0, 0);
    }

    if (this.exhaustMat) {
      this.exhaustFlash = Math.max(0, this.exhaustFlash - dt * 9);
      this.exhaustMat.opacity = this.exhaustFlash;
      const on = this.exhaustFlash > 0.02;
      const sc = 0.7 + this.exhaustFlash * 0.8 + Math.random() * 0.2;
      for (const f of this.exhaustFlames) f.scale.setScalar(on ? sc : 0);
    }
  }

  dispose(): void {
    this.disposed = true;
    // The root may have been re-parented (garage turntable), so detach from whatever holds it.
    this.root.removeFromParent();
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    // Wheel rim/rubber materials are shared between cars; only dispose this car's own.
    for (const m of Object.values(this.mats)) m.dispose();
    this.wheelParts.forEach((p) => p.discMat.dispose());
  }
}
