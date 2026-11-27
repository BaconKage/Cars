import * as THREE from 'three';
import type { Vehicle } from '../vehicle/Vehicle';

export type CameraMode = 'chase' | 'far' | 'hood' | 'bumper';
const MODES: CameraMode[] = ['chase', 'far', 'hood', 'bumper'];

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _look = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _local = new THREE.Vector3();

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Driving camera.
 *
 * Chase / far: follows on a spring, trailing the car's heading so you see it rotate in a slide.
 * Field of view opens up with speed, with a faint shake above ~200 km/h and a jolt on hard shifts.
 * Mouse: right-drag orbits around the car, the wheel zooms. Let go while moving and the view
 * eases back behind the car; stopped, it stays where you put it.
 * Hood / bumper: right-drag turns your head, the wheel zooms the field of view.
 */
export class ChaseCam {
  mode: CameraMode = 'chase';
  /** Distance multiplier for chase/far (wheel). */
  zoom = 1;
  /** Field-of-view multiplier for hood/bumper (wheel). */
  fovZoom = 1;
  sensitivity = 1;
  private lookYaw = 0;
  private lookPitch = 0;
  private yaw = 0;
  private height = 0;
  private distKick = 0;
  private fov = 60;
  private t = 0;
  private initialised = false;
  private pos = new THREE.Vector3();
  private jolt = 0;
  private joltVel = 0;

  constructor(private camera: THREE.PerspectiveCamera) {}

  next(): CameraMode {
    this.setMode(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]);
    return this.mode;
  }

  setMode(m: CameraMode): void {
    this.mode = m;
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.fovZoom = 1;
  }

  snap(): void {
    this.initialised = false;
    this.pos.set(0, 0, 0);
  }

  /** Feed mouse movement (pixels) and wheel; idle = seconds since the mouse last moved. */
  applyMouse(m: { dx: number; dy: number; wheel: number }, idle: number, speedKmh: number, dt: number): void {
    const k = 0.0045 * this.sensitivity;
    const cockpit = this.mode === 'hood' || this.mode === 'bumper';
    this.lookYaw -= m.dx * k;
    this.lookPitch += m.dy * k * (cockpit ? -1 : 1);
    if (cockpit) {
      this.lookYaw = clamp(this.lookYaw, -2.3, 2.3);
      this.lookPitch = clamp(this.lookPitch, -0.6, 0.6);
      this.fovZoom = clamp(this.fovZoom * Math.exp(m.wheel * 0.0012), 0.45, 1.3);
    } else {
      this.lookYaw = Math.atan2(Math.sin(this.lookYaw), Math.cos(this.lookYaw));
      this.lookPitch = clamp(this.lookPitch, -0.25, 1.2);
      this.zoom = clamp(this.zoom * Math.exp(m.wheel * 0.0012), 0.5, 3);
    }
    // Ease back behind the car once you let go and drive on.
    if (idle > 1.2 && speedKmh > 8) {
      const r = 1 - Math.exp(-2.5 * dt);
      this.lookYaw -= this.lookYaw * r;
      this.lookPitch -= this.lookPitch * r;
    }
  }

  update(v: Vehicle, alpha: number, dt: number): void {
    v.interpolate(alpha, _pos, _quat);
    _fwd.set(0, 0, 1).applyQuaternion(_quat);
    const cfg = v.cfg;
    const kmh = v.speedKmh;
    this.t += dt;

    const heading = Math.atan2(_fwd.x, _fwd.z);
    if (!this.initialised) {
      this.yaw = heading;
      this.height = _pos.y;
      this.initialised = true;
    }

    // Gear-change jolt: a kick backwards that springs back.
    if (v.shiftJolt > 0) {
      this.joltVel += v.shiftJolt * 2.2;
      v.shiftJolt = 0;
    }
    this.joltVel += (-260 * this.jolt - 16 * this.joltVel) * dt;
    this.jolt += this.joltVel * dt;

    if (this.mode === 'hood' || this.mode === 'bumper') {
      if (this.mode === 'hood') _local.set(0, cfg.body.height - cfg.cgHeight + 0.02, v.a * 0.25);
      else _local.set(0, 0.45 - cfg.cgHeight, v.a + cfg.body.frontOverhang + 0.05);
      this.camera.position.copy(_local.applyQuaternion(_quat).add(_pos));
      this.camera.quaternion.copy(_quat);
      // three.js cameras look down -Z; the car faces +Z. Then the head turn.
      this.camera.rotateY(Math.PI + this.lookYaw);
      this.camera.rotateX(this.lookPitch);
      this.camera.position.y -= this.jolt * 0.04;
      this.setFov((this.mode === 'hood' ? 68 : 72) * this.fovZoom, dt);
      this.yaw = heading;
      this.height = _pos.y;
      return;
    }

    // Yaw follows the car with a lag; faster at speed so you don't lose the car on a highway.
    const rate = 4 + Math.min(4, kmh / 60);
    let d = heading - this.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.yaw += d * (1 - Math.exp(-rate * dt));
    this.height += (_pos.y - this.height) * (1 - Math.exp(-6 * dt));
    // Push back on acceleration, pull in on braking.
    this.distKick += (v.gLong * 0.45 - this.distKick) * (1 - Math.exp(-5 * dt));

    const far = this.mode === 'far';
    const dist = (cfg.body.length * (far ? 1.6 : 1.12) + (far ? 3 : 1.6)) * this.zoom + this.distKick + this.jolt * 0.35;
    const h = (cfg.body.height * (far ? 1.6 : 1.05) + (far ? 1.2 : 0.55)) * Math.sqrt(this.zoom);
    // Spherical placement around the car: base elevation from the chase framing, plus mouse offsets.
    const elev = clamp(Math.atan2(h, dist) + this.lookPitch, -0.08, 1.35);
    const radius = Math.hypot(dist, h);
    const yaw = this.yaw + this.lookYaw;
    const pivotY = this.height + cfg.body.height * 0.35;
    _desired.set(
      _pos.x - Math.sin(yaw) * Math.cos(elev) * radius,
      pivotY + Math.sin(elev) * radius,
      _pos.z - Math.cos(yaw) * Math.cos(elev) * radius,
    );
    // Never dip under the road.
    _desired.y = Math.max(_desired.y, _pos.y - cfg.cgHeight + 0.25);
    if (this.pos.lengthSq() === 0) this.pos.copy(_desired);
    this.pos.lerp(_desired, 1 - Math.exp(-18 * dt));
    this.camera.position.copy(this.pos);
    this.camera.position.y -= this.jolt * 0.12;

    // Speed shake above 200 km/h.
    if (kmh > 200) {
      const a = Math.min(1, (kmh - 200) / 200) * 0.025;
      this.camera.position.x += Math.sin(this.t * 37.3) * a + Math.sin(this.t * 61.7) * a * 0.5;
      this.camera.position.y += Math.sin(this.t * 43.1) * a;
    }

    // Look a little ahead of the car when behind it; at the car itself when orbiting.
    const ahead = 2.5 * clamp(1 - Math.abs(this.lookYaw) / 0.6, 0, 1);
    _look.set(_pos.x + Math.sin(this.yaw) * ahead, this.height + cfg.body.height * 0.45, _pos.z + Math.cos(this.yaw) * ahead);
    this.camera.lookAt(_look);
    this.setFov(60 + 20 * Math.min(1, kmh / 320), dt);
  }

  private setFov(target: number, dt: number): void {
    this.fov += (target - this.fov) * (1 - Math.exp(-6 * dt));
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }
}
