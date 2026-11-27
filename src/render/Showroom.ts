import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createWorld, RAPIER, GROUPS } from '../physics/world';
import { Vehicle } from '../vehicle/Vehicle';
import type { CarConfig } from '../vehicle/types';
import { CarVisual } from './CarVisual';

const TABLE_TOP = 0.1;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * The garage: a dark studio with a turntable, soft studio reflections and a key light.
 * The display car is a real Vehicle settled on its suspension in a private physics world, so it
 * sits exactly as it does on the road. Drag to orbit, wheel to zoom; it slowly turns when idle.
 */
export class Showroom {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
  private world = createWorld();
  private vehicle: Vehicle | null = null;
  private visual: CarVisual | null = null;
  private turntable = new THREE.Group();
  private carLength = 4.6;
  private azimuth = 0.75;
  private elevation = 0.16;
  private zoom = 1;
  private spin = 0;
  private key: THREE.DirectionalLight;

  constructor(private renderer: THREE.WebGLRenderer) {
    const s = this.scene;
    s.background = new THREE.Color(0x0a0b0e);
    s.fog = new THREE.Fog(0x0a0b0e, 16, 42);
    const pmrem = new THREE.PMREMGenerator(renderer);
    s.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    s.environmentIntensity = 0.5;
    pmrem.dispose();

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(60, 64),
      new THREE.MeshStandardMaterial({ color: 0x0e0f12, roughness: 0.5, metalness: 0.15, envMapIntensity: 0.4 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);

    const table = new THREE.Mesh(
      new THREE.CylinderGeometry(3.7, 3.8, TABLE_TOP, 96),
      new THREE.MeshStandardMaterial({ color: 0x1d1f24, roughness: 0.28, metalness: 0.6 }),
    );
    table.position.y = TABLE_TOP / 2;
    table.receiveShadow = true;
    this.turntable.add(table);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(3.74, 0.014, 8, 180),
      new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffb020, emissiveIntensity: 2.2 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = TABLE_TOP;
    this.turntable.add(ring);
    s.add(this.turntable);

    // Studio lighting: a soft key from above-front, two cool rims from behind, a dim fill.
    this.key = new THREE.DirectionalLight(0xffffff, 2.4);
    this.key.position.set(3, 10, 5);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    const sc = this.key.shadow.camera;
    sc.left = sc.bottom = -6;
    sc.right = sc.top = 6;
    sc.near = 1;
    sc.far = 30;
    this.key.shadow.bias = -0.0005;
    this.key.shadow.radius = 6;
    s.add(this.key);
    const rimL = new THREE.DirectionalLight(0x9cc4ff, 1.4);
    rimL.position.set(-8, 4, -6);
    const rimR = new THREE.DirectionalLight(0xffe2c0, 0.9);
    rimR.position.set(8, 3, -5);
    s.add(rimL, rimR, new THREE.HemisphereLight(0x8090a0, 0x101010, 0.35));

    // Private physics: just the turntable top, so the display car settles on its springs.
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.5, 20).setTranslation(0, TABLE_TOP - 0.5, 0).setCollisionGroups(GROUPS.ground), body);

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  /** Put a car on the turntable. */
  showCar(cfg: CarConfig): void {
    this.visual?.dispose();
    this.vehicle?.dispose();
    const v = new Vehicle(this.world, cfg, new THREE.Vector3(0, TABLE_TOP, 0), 0);
    // Let it settle onto its suspension (hill-hold brake keeps it still).
    for (let i = 0; i < 180; i++) {
      v.beforeStep();
      v.step(1 / 120);
      this.world.step();
      v.afterStep();
    }
    const visual = new CarVisual(v, this.scene, (o) => this.renderer.compileAsync(o, this.camera, this.scene).then(() => undefined));
    visual.update(1, 0);
    // Centre the car on the turntable (its body, not its centre of mass).
    visual.root.position.z -= (visual.zFront + visual.zRear) / 2;
    this.turntable.add(visual.root);
    this.vehicle = v;
    this.visual = visual;
    this.carLength = cfg.body.length;
  }

  setPaint(color: number): void {
    this.visual?.setPaint(color);
  }

  /** Mouse: drag orbits, wheel zooms; idle = seconds since the last drag. */
  update(dt: number, m: { dx: number; dy: number; wheel: number }, idle: number, sensitivity: number): void {
    const k = 0.005 * sensitivity;
    this.azimuth -= m.dx * k;
    this.elevation = clamp(this.elevation + m.dy * k, 0.02, 1.25);
    this.zoom = clamp(this.zoom * Math.exp(m.wheel * 0.0012), 0.45, 2.2);
    // Turntable creeps round when nobody is touching it.
    if (idle > 2.5) this.spin += dt * 0.16;
    this.turntable.rotation.y = this.spin;

    // Frame the car: its length fills ~60 % of the width, its height ~40 % of the picture.
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const tanH = tanV * this.camera.aspect;
    const fit = Math.max(this.carLength / 2 / (tanH * 0.6), 2.2 / (tanV * 0.8));
    const dist = fit * this.zoom;
    const target = new THREE.Vector3(0, 0.62, 0);
    this.camera.position.set(
      Math.sin(this.azimuth) * Math.cos(this.elevation) * dist,
      target.y + Math.sin(this.elevation) * dist,
      Math.cos(this.azimuth) * Math.cos(this.elevation) * dist,
    );
    this.camera.lookAt(target);
  }

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    // Shift the picture up so the car sits above the garage panel.
    // and to the right of the info panel on wide screens.
    this.camera.setViewOffset(w, h, w / h > 1.2 ? -w * 0.09 : 0, h * 0.13, w, h);
    this.camera.updateProjectionMatrix();
  }

  render(renderer: THREE.WebGLRenderer): void {
    const exposure = renderer.toneMappingExposure;
    renderer.toneMappingExposure = 0.85;
    renderer.render(this.scene, this.camera);
    renderer.toneMappingExposure = exposure;
  }
}
