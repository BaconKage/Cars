// Physics jitter probe: drives scripted manoeuvres and measures fast oscillation (> 8 Hz) in the
// car's motion and in the signals the camera reacts to. Step-to-step alternation = instability.
import * as THREE from 'three';
import { initPhysics, createWorld, RAPIER, GROUPS, PHYSICS_HZ } from '../src/physics/world';
import { Vehicle } from '../src/vehicle/Vehicle';
import { CARS, cloneCar } from '../src/cars';
declare const process: { argv: string[] };
await initPhysics();
const dt = 1 / PHYSICS_HZ;

function hp(xs: number[], win = 24) {
  // high-pass: value minus centred moving average (≈ 0.2 s), RMS of the residual
  let s = 0;
  let n = 0;
  for (let i = win; i < xs.length - win; i++) {
    let m = 0;
    for (let k = -win; k <= win; k++) m += xs[i + k];
    m /= 2 * win + 1;
    s += (xs[i] - m) ** 2;
    n++;
  }
  return Math.sqrt(s / Math.max(1, n));
}
function alternation(xs: number[]) {
  // fraction of steps where the derivative flips sign (pure noise ≈ 0.67, smooth ≈ small)
  let flips = 0;
  for (let i = 2; i < xs.length; i++) if ((xs[i] - xs[i - 1]) * (xs[i - 1] - xs[i - 2]) < 0) flips++;
  return flips / Math.max(1, xs.length - 2);
}

function run(id: string, name: string, script: (v: Vehicle, t: number) => void, secs: number) {
  const world = createWorld();
  const g = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.cuboid(5000, 1, 5000).setTranslation(0, -1, 0).setCollisionGroups(GROUPS.ground), g);
  const v = new Vehicle(world, cloneCar(CARS.find((c) => c.id === id)!), new THREE.Vector3(), 0);
  const step = () => { v.beforeStep(); v.step(dt); world.step(); v.afterStep(); };
  for (let i = 0; i < 120; i++) step();
  const rec = { gLong: [] as number[], pitch: [] as number[], roll: [] as number[], yaw: [] as number[], y: [] as number[], tc: [] as number[], esc: [] as number[], absF: [] as number[], thr: [] as number[] };
  for (let i = 0; i < secs * PHYSICS_HZ; i++) {
    script(v, i * dt);
    step();
    if (i > PHYSICS_HZ) {
      rec.gLong.push(v.gLong);
      rec.pitch.push(v.angvel.dot(v.right));
      rec.roll.push(v.angvel.dot(v.fwd));
      rec.yaw.push(v.yawRate);
      rec.y.push(v.pos.y);
      rec.tc.push(v.tcCut);
      rec.esc.push(v.escCut);
      rec.absF.push(v.wheels[0].absFactor);
      rec.thr.push(v.engine.throttleEff);
    }
  }
  world.free();
  const f = (k: keyof typeof rec, d = 3) => `${hp(rec[k]).toFixed(d)}/${alternation(rec[k]).toFixed(2)}`;
  console.log(`${id.padEnd(8)} ${name.padEnd(12)} gLong ${f('gLong')}  pitch ${f('pitch')}  roll ${f('roll')}  yaw ${f('yaw')}  height ${f('y', 4)}  tc ${f('tc')}  esc ${f('esc')}  thrEff ${f('thr')}`);
}
const ids = process.argv[2] ? [process.argv[2]] : CARS.map((c) => c.id);
console.log('values: high-pass RMS / fraction of step-to-step direction flips');
for (const id of ids) {
  run(id, 'full throttle', (v) => { v.inputs.throttle = 1; }, 8);
  run(id, 'cruise 100', (v) => { v.inputs.throttle = Math.max(0, Math.min(1, (100 - v.speedKmh) * 0.1 + 0.2)); }, 10);
  run(id, 'corner 80', (v, t) => { v.inputs.throttle = Math.max(0, Math.min(1, (80 - v.speedKmh) * 0.1 + 0.3)); v.inputs.steer = t > 4 ? 0.6 : 0; }, 10);
  run(id, 'brake 120', (v, t) => { v.inputs.throttle = t < 5 && v.speedKmh < 120 ? 1 : 0; v.inputs.brake = t >= 5 ? 1 : 0; }, 9);
}
