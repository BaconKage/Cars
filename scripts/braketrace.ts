// Trace braking in a corner: per-wheel ABS factor, slip, load. npx tsx scripts/braketrace.ts z06 [straight]
import * as THREE from 'three';
import { initPhysics, createWorld, RAPIER, GROUPS, PHYSICS_HZ } from '../src/physics/world';
import { Vehicle } from '../src/vehicle/Vehicle';
import { CARS, cloneCar } from '../src/cars';
declare const process: { argv: string[] };
await initPhysics();
const dt = 1 / PHYSICS_HZ;
const id = process.argv[2] ?? 'z06';
const straight = process.argv[3] === 'straight';
const world = createWorld();
const g = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
world.createCollider(RAPIER.ColliderDesc.cuboid(40000, 1, 40000).setTranslation(0, -1, 0).setCollisionGroups(GROUPS.ground), g);
const v = new Vehicle(world, cloneCar(CARS.find((c) => c.id === id)!), new THREE.Vector3(), 0);
const step = () => { v.beforeStep(); v.step(dt); world.step(); v.afterStep(); };
for (let i = 0; i < 120; i++) step();
v.inputs.throttle = 1;
while (v.speedKmh < 110) step();
for (let i = 0; i < 2 * PHYSICS_HZ; i++) {
  v.inputs.steer = straight ? 0 : Math.min(0.7, v.inputs.steer + 2.6 * dt);
  v.inputs.throttle = Math.max(0, Math.min(1, (110 - v.speedKmh) * 0.2 + 0.3));
  step();
}
v.inputs.throttle = 0;
console.log(' t    kmh   gLong  gLat  | absF FL FR RL RR | slip% FL FR RL RR | comb FL RL | esc');
for (let i = 0; i < 1.5 * PHYSICS_HZ; i++) {
  v.inputs.brake = Math.min(1, (i * dt) / 0.05);
  step();
  if (i % 12 === 0) {
    const w = v.wheels;
    console.log(`${(i*dt).toFixed(2)} ${v.speedKmh.toFixed(0).padStart(4)} ${v.gLong.toFixed(2).padStart(6)} ${v.gLat.toFixed(2).padStart(5)} | ${w.map(x=>x.absFactor.toFixed(2)).join(' ')} | ${w.map(x=>(x.slipRatio*100).toFixed(0).padStart(3)).join(' ')} | ${w[0].combined.toFixed(2)} ${w[2].combined.toFixed(2)} | ${v.escActive ? 'ESC' : ''}`);
  }
}
