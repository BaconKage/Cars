// Prints a launch trace for one car: npx tsx scripts/launch.ts jesko [noaids]
import * as THREE from 'three';
import { initPhysics, createWorld, RAPIER, GROUPS, PHYSICS_HZ } from '../src/physics/world';
import { Vehicle } from '../src/vehicle/Vehicle';
import { CARS, cloneCar } from '../src/cars';
declare const process: { argv: string[] };
await initPhysics();
const cfg = CARS.find((c) => c.id === (process.argv[2] ?? 'jesko'))!;
const world = createWorld();
const g = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
world.createCollider(RAPIER.ColliderDesc.cuboid(40000, 1, 40000).setTranslation(0, -1, 0).setCollisionGroups(GROUPS.ground), g);
const v = new Vehicle(world, cloneCar(cfg), new THREE.Vector3(), 0);
if (process.argv[3] === 'noaids') v.aids = { tc: false, abs: false, esc: false, steerAssist: 1 };
const dt = 1 / PHYSICS_HZ;
const step = () => { v.beforeStep(); v.step(dt); world.step(); v.afterStep(); };
for (let i = 0; i < 120; i++) step();
v.inputs.throttle = 1;
console.log(' t     kmh  gear  rpm   clutch slip  tc    rearSlip  rearLoad  gLong');
for (let i = 0; i < 6 * PHYSICS_HZ; i++) {
  step();
  if (i % 12 === 0) {
    const rl = v.wheels[2], rr = v.wheels[3];
    console.log(`${(i * dt).toFixed(2).padStart(4)} ${v.speedKmh.toFixed(1).padStart(6)}  ${String(v.gearbox.gear).padStart(2)}${v.gearbox.shifting ? '*' : ' '} ${v.engine.rpm.toFixed(0).padStart(5)}  ${v.clutchEngage.toFixed(2)} ${v.clutchSlipping ? 'Y' : 'n'}   ${v.tcCut.toFixed(2)}  ${rl.slipRatio.toFixed(3).padStart(7)} ${rr.slipRatio.toFixed(3).padStart(7)} avg${rl.slipRatioAvg.toFixed(3)}  ${rl.load.toFixed(0).padStart(7)}  ${v.gLong.toFixed(2)}`);
  }
  if (v.speedKmh > 105) break;
}
