// Dev-only check of the GLB pipeline: export a car to GLB, load it back through the model loader
// (wheel auto-detection + fitting) and put it on the current car. Run from the console:
//   const t = await import('/src/debug/modelTest.ts'); await t.roundTrip(game)
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { parseCarModel } from '../render/modelLoader';
import type { CarVisual } from '../render/CarVisual';

export async function roundTrip(game: { visual: CarVisual }) {
  const visual = game.visual;
  // Build a stand-in "downloaded model": the car's body + wheels, scaled ×3 and turned around,
  // the way real downloads often come (wrong units, facing the wrong way).
  const src = visual.root.clone(true);
  src.position.set(0, 0, 0);
  src.quaternion.identity();
  src.scale.setScalar(3);
  src.traverse((o) => {
    if (o.name.startsWith('wheel_')) o.name = o.name.replace('wheel_', 'Wheel_');
  });
  const exporter = new GLTFExporter();
  const glb = (await exporter.parseAsync(src, { binary: true })) as ArrayBuffer;
  const fitted = await parseCarModel(glb, { url: '' }, visual.fitFrame);
  const box = new THREE.Box3().setFromObject(fitted.body);
  const size = box.getSize(new THREE.Vector3());
  const found = fitted.wheels.map((w) => (w ? 'yes' : 'no'));
  visual.applyModel(fitted);
  return {
    glbKB: Math.round(glb.byteLength / 1024),
    wheelsFound: found,
    fittedLength: +size.z.toFixed(3),
    expectedLength: visual.fitFrame.length,
    groundY: +box.min.y.toFixed(3),
  };
}
