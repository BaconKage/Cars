// Repro: steer and press gas. How fast does each car get going, and what is cutting power?
import * as THREE from 'three';
import { initPhysics, createWorld, RAPIER, GROUPS, PHYSICS_HZ } from '../src/physics/world';
import { Vehicle } from '../src/vehicle/Vehicle';
import { CARS, cloneCar } from '../src/cars';
declare const process: { argv: string[] };
await initPhysics();
const dt = 1 / PHYSICS_HZ;
function run(id: string, startKmh: number, steer: number, aids: boolean) {
  const world = createWorld();
  const g = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.cuboid(4000, 1, 4000).setTranslation(0, -1, 0).setCollisionGroups(GROUPS.ground), g);
  const v = new Vehicle(world, cloneCar(CARS.find((c) => c.id === id)!), new THREE.Vector3(), 0);
  v.aids = { tc: aids, abs: aids, esc: aids, steerAssist: 1 };
  const step = () => { v.beforeStep(); v.step(dt); world.step(); v.afterStep(); };
  for (let i = 0; i < 120; i++) step();
  v.inputs.throttle = 1;
  while (v.speedKmh < startKmh) step();
  v.inputs.throttle = 0.3;
  for (let i = 0; i < 30; i++) step();
  const rate = v.cfg.steering.steerRate;
  let log = '';
  const v0 = v.speedKmh;
  for (let i = 0; i < 3 * PHYSICS_HZ; i++) {
    v.inputs.steer = Math.min(steer, v.inputs.steer + rate * dt);
    v.inputs.throttle = 1;
    step();
    if (i === PHYSICS_HZ) log = `@1s tc ${v.tcCut.toFixed(2)} esc ${v.escCut.toFixed(2)} clutch ${v.clutchEngage.toFixed(2)}${v.clutchSlipping ? 's' : ''} rpm ${v.engine.rpm.toFixed(0)} gear ${v.gearbox.gear} thrEff ${v.engine.throttleEff.toFixed(2)} rearSlip ${(v.rearSlip * 57.3).toFixed(1)} slipRR ${v.wheels[3].slipRatioAvg.toFixed(2)}`;
  }
  world.free();
  return `${id.padEnd(9)} start ${String(startKmh).padStart(3)} steer ${steer} aids ${aids ? 'on ' : 'off'} → ${v0.toFixed(0)} → ${v.speedKmh.toFixed(0)} km/h after 3s  ${log}`;
}
for (const id of CARS.map((c) => c.id)) {
  for (const [s, k] of [[0, 1], [1, 1], [1, 30], [0.5, 60]] as const) console.log(run(id, k, s, true));
  console.log(run(id, 30, 1, false));
}
