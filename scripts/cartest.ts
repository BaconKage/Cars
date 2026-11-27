// Headless car test: runs the real physics in Node and measures each car against its targets.
// Usage: npm run test:cars            (all cars)
//        npm run test:cars -- jesko   (one car)
import * as THREE from 'three';
import { initPhysics, createWorld, RAPIER, GROUPS, PHYSICS_HZ } from '../src/physics/world';
import { Vehicle } from '../src/vehicle/Vehicle';
import { CARS, cloneCar } from '../src/cars';
import type { CarConfig } from '../src/vehicle/types';

const DT = 1 / PHYSICS_HZ;

function makeWorld() {
  const world = createWorld();
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(40000, 1, 40000).setTranslation(0, -1, 0).setCollisionGroups(GROUPS.ground).setFriction(0.9),
    ground,
  );
  return world;
}

function sim(world: RAPIER.World, v: Vehicle, seconds: number, each?: (t: number) => boolean | void) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    v.beforeStep();
    v.step(DT);
    world.step();
    v.afterStep();
    if (each && each(i * DT) === true) return i * DT;
  }
  return seconds;
}

function idle(v: Vehicle) {
  Object.assign(v.inputs, { throttle: 0, brake: 0, steer: 0, handbrake: 0, thrust: false });
}

interface Result {
  car: string;
  settleJitter: number;
  rideErr: number;
  zeroTo100: number;
  zeroTo200: number;
  brake100: number;
  topSpeed: number;
  latG: number;
  target100: number;
  targetTop: number;
  targetBrake: number;
  targetLat: number;
}

function testCar(cfg: CarConfig): Result {
  // --- settle & jitter ---
  let world = makeWorld();
  let v = new Vehicle(world, cloneCar(cfg), new THREE.Vector3(0, 0, 0), 0);
  idle(v);
  sim(world, v, 2.0);
  let jitter = 0;
  sim(world, v, 1.0, () => {
    // Horizontal creep + rotation while parked (Rapier reports a small constant vertical velocity at rest).
    jitter = Math.max(jitter, Math.hypot(v.linvel.x, v.linvel.z), v.angvel.length());
  });
  const rideErr = v.pos.y - cfg.cgHeight;

  // --- 0-100 / 0-200 (auto, aids on) ---
  let t100 = NaN;
  let t200 = NaN;
  v.inputs.throttle = 1;
  sim(world, v, 40, (t) => {
    if (isNaN(t100) && v.speedKmh >= 100) t100 = t;
    if (isNaN(t200) && v.speedKmh >= 200) {
      t200 = t;
      return true;
    }
  });

  // --- braking 100-0 ---
  world.free();
  world = makeWorld();
  v = new Vehicle(world, cloneCar(cfg), new THREE.Vector3(0, 0, 0), 0);
  idle(v);
  sim(world, v, 1.0);
  v.inputs.throttle = 1;
  sim(world, v, 30, () => v.speedKmh >= 101);
  v.inputs.throttle = 0;
  sim(world, v, 0.2, () => v.speedKmh <= 100);
  const start = v.pos.clone();
  v.inputs.brake = 1;
  sim(world, v, 10, () => v.speedKmh < 0.5);
  const brake100 = v.pos.distanceTo(start);

  // --- top speed (full throttle 70 s, or until it stops gaining) ---
  world.free();
  world = makeWorld();
  v = new Vehicle(world, cloneCar(cfg), new THREE.Vector3(0, 0, -30000), 0);
  idle(v);
  sim(world, v, 1.0);
  v.inputs.throttle = 1;
  let top = 0;
  let lastGain = 0;
  sim(world, v, 120, (t) => {
    if (v.speedKmh > top + 0.05) {
      top = v.speedKmh;
      lastGain = t;
    }
    return t - lastGain > 4;
  });

  // --- steady circle at 80 km/h: sweep the steering input, keep the best sustained lateral g ---
  let latBest = 0;
  for (const steer of [0.35, 0.5, 0.65, 0.8, 1.0]) {
    world.free();
    world = makeWorld();
    v = new Vehicle(world, cloneCar(cfg), new THREE.Vector3(0, 0, 0), 0);
    idle(v);
    sim(world, v, 1.0);
    v.inputs.throttle = 1;
    sim(world, v, 20, () => v.speedKmh >= 80);
    let latSum = 0;
    let latN = 0;
    sim(world, v, 6, (t) => {
      v.inputs.steer = Math.min(steer, t * 2);
      v.inputs.throttle = Math.max(0, Math.min(1, (80 - v.speedKmh) * 0.15 + 0.3));
      if (t > 3.5) {
        latSum += Math.abs(v.gLat);
        latN++;
      }
    });
    latBest = Math.max(latBest, latSum / Math.max(1, latN));
  }
  world.free();

  return {
    car: cfg.id,
    settleJitter: jitter,
    rideErr,
    zeroTo100: t100,
    zeroTo200: t200,
    brake100,
    topSpeed: top,
    latG: latBest,
    target100: cfg.targets.zeroTo100,
    targetTop: cfg.targets.topSpeedKmh,
    targetBrake: cfg.targets.brake100M,
    targetLat: cfg.targets.latG,
  };
}

declare const process: { argv: string[] };
await initPhysics();
const only = process.argv[2];
const list = only ? CARS.filter((c) => c.id === only) : CARS;
const rows = list.map(testCar);
const f = (n: number, d = 2) => (isNaN(n) ? '  -  ' : n.toFixed(d));
const pct = (a: number, b: number) => (isNaN(a) ? '' : `${a > b ? '+' : ''}${(((a - b) / b) * 100).toFixed(0)}%`);
console.log('\ncar        creep  0-100 s (real)        100-0 m (real)        top km/h (real)       lat g (real)          0-200 s');
let worst = 0;
for (const r of rows) {
  const cols: [number, number, number][] = [
    [r.zeroTo100, r.target100, 2],
    [r.brake100, r.targetBrake, 1],
    [r.topSpeed, r.targetTop, 0],
    [r.latG, r.targetLat, 2],
  ];
  const cells = cols.map(([a, b, d]) => {
    worst = Math.max(worst, Math.abs((a - b) / b));
    return `${f(a, d)} (${b} ${pct(a, b)})`.padEnd(22);
  });
  console.log(`${r.car.padEnd(10)} ${f(r.settleJitter, 3).padStart(5)}  ${cells.join('')}${f(r.zeroTo200)}`);
}
console.log(`\nworst deviation from the real figures: ${(worst * 100).toFixed(0)}%`);
