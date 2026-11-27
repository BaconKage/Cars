// Handling test: full keyboard steer (ramped like the real controls) at a given speed,
// holding throttle to maintain speed. Reports peak lateral g, max rear slide and spins.
// Usage: npx tsx scripts/handling.ts [car]
import * as THREE from 'three';
import { initPhysics, createWorld, RAPIER, GROUPS, PHYSICS_HZ } from '../src/physics/world';
import { Vehicle } from '../src/vehicle/Vehicle';
import { CARS, cloneCar } from '../src/cars';
declare const process: { argv: string[]; exit?: (c: number) => void };
await initPhysics();
const dt = 1 / PHYSICS_HZ;
const DEG = 180 / Math.PI;

function run(id: string, kmh: number, aids: boolean, handbrake = false) {
  const world = createWorld();
  const g = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.cuboid(40000, 1, 40000).setTranslation(0, -1, 0).setCollisionGroups(GROUPS.ground), g);
  const v = new Vehicle(world, cloneCar(CARS.find((c) => c.id === id)!), new THREE.Vector3(), 0);
  v.aids = { tc: aids, abs: aids, esc: aids, steerAssist: 1 };
  const step = () => { v.beforeStep(); v.step(dt); world.step(); v.afterStep(); };
  for (let i = 0; i < 120; i++) step();
  v.inputs.throttle = 1;
  let n = 0;
  while (v.speedKmh < kmh && n++ < 120 * 40) step();
  let maxLat = 0, maxSlide = 0, spun = false, maxRoll = 0;
  const rate = v.cfg.steering.steerRate;
  for (let i = 0; i < 4 * PHYSICS_HZ; i++) {
    const t = i * dt;
    v.inputs.steer = Math.min(1, v.inputs.steer + rate * dt);
    v.inputs.throttle = Math.max(0, Math.min(1, (kmh - v.speedKmh) * 0.2 + 0.25));
    v.inputs.handbrake = handbrake && t < 0.5 && t > 0.2 ? 1 : 0;
    step();
    maxLat = Math.max(maxLat, Math.abs(v.gLat));
    maxSlide = Math.max(maxSlide, Math.abs(v.rearSlip) * DEG);
    maxRoll = Math.max(maxRoll, Math.abs(Math.asin(Math.max(-1, Math.min(1, v.right.y)))) * DEG);
    if (Math.abs(v.bodySlip) * DEG > 35) spun = true;
  }
  world.free();
  return `${id.padEnd(9)} ${String(kmh).padStart(3)}km/h aids ${aids ? 'on ' : 'off'}${handbrake ? ' +hb' : '    '}  maxLatG ${maxLat.toFixed(2)}  rearSlide ${maxSlide.toFixed(1).padStart(5)}°  roll ${maxRoll.toFixed(1)}°  ${spun ? 'SPUN' : 'ok'}`;
}
/** Scenario: steady corner, then brake hard (trail braking) or lift off. Max rear slide = how much it wants to drift. */
function corner(id: string, kmh: number, action: 'brake' | 'lift', aids = true) {
  const world = createWorld();
  const g = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.cuboid(40000, 1, 40000).setTranslation(0, -1, 0).setCollisionGroups(GROUPS.ground), g);
  const v = new Vehicle(world, cloneCar(CARS.find((c) => c.id === id)!), new THREE.Vector3(), 0);
  v.aids = { tc: aids, abs: aids, esc: aids, steerAssist: 1 };
  const step = () => { v.beforeStep(); v.step(dt); world.step(); v.afterStep(); };
  for (let i = 0; i < 120; i++) step();
  v.inputs.throttle = 1;
  let n = 0;
  while (v.speedKmh < kmh && n++ < 120 * 40) step();
  const rate = v.cfg.steering.steerRate;
  // Settle into the corner at 70 % input, holding speed.
  for (let i = 0; i < 2 * PHYSICS_HZ; i++) {
    v.inputs.steer = Math.min(0.7, v.inputs.steer + rate * dt);
    v.inputs.throttle = Math.max(0, Math.min(1, (kmh - v.speedKmh) * 0.2 + 0.3));
    step();
  }
  let maxSlide = 0;
  let spun = false;
  const v0 = v.speedKmh;
  let stopT = NaN;
  for (let i = 0; i < 3 * PHYSICS_HZ; i++) {
    v.inputs.throttle = 0;
    v.inputs.brake = action === 'brake' ? Math.min(1, i * dt / 0.05) : 0;
    step();
    maxSlide = Math.max(maxSlide, Math.abs(v.rearSlip) * DEG);
    if (Math.abs(v.bodySlip) * DEG > 35) spun = true;
    if (isNaN(stopT) && v.speedKmh < v0 - 60) stopT = i * dt;
  }
  world.free();
  return `${id.padEnd(9)} ${String(kmh).padStart(3)}km/h ${action.padEnd(5)} aids ${aids ? 'on ' : 'off'}  rearSlide ${maxSlide.toFixed(1).padStart(5)}°  ${action === 'brake' ? `-60km/h in ${stopT.toFixed(2)}s` : ''}  ${spun ? 'SPUN' : 'ok'}`;
}

const ids = process.argv[2] ? [process.argv[2]] : CARS.map((c) => c.id);
if (process.argv[3] === 'corner') {
  for (const id of ids) for (const a of ['brake', 'lift'] as const) for (const aids of [true, false]) console.log(corner(id, 110, a, aids));
  process.exit?.(0);
}
for (const id of ids) {
  for (const kmh of [60, 120, 200]) for (const aids of [true, false]) console.log(run(id, kmh, aids));
  console.log(run(id, 70, true, true));
}
