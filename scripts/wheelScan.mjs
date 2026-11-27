// For a model: which meshes have geometry inside the four wheel volumes? (finds wheel parts that
// a name/material rule missed). Wheel volumes are estimated from the largest dark round parts
// near the ground: here we take them as arguments in the model's own units.
//   node scripts/wheelScan.mjs models-src/phantom.glb
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]);
const mul = (m, p) => [m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12], m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13], m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]];
// Gather all vertices low in the car (bottom 35 %), find the 4 corner clusters' extents.
const sb = getBounds(doc.getRoot().listScenes()[0]);
const H = sb.max[1] - sb.min[1];
const rows = [];
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh(); if (!mesh) continue;
  const m = node.getWorldMatrix();
  let inside = 0, total = 0;
  const per = [0,0,0,0];
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION'); const e = [0,0,0];
    for (let i = 0; i < pos.getCount(); i += 3) {
      const p = mul(m, pos.getElement(i, e)); total++;
      if (p[1] - sb.min[1] > H * 0.55) continue;
      inside++;
    }
  }
  const b = getBounds(node);
  rows.push({ name: node.getName(), mats: mesh.listPrimitives().map(p => p.getMaterial()?.getName()).join(','), low: inside / Math.max(1,total), total, size: b.max.map((v,i)=>(v-b.min[i]).toFixed(2)).join(','), c: b.min.map((v,i)=>((v+b.max[i])/2).toFixed(2)).join(',') });
}
rows.sort((a,b) => b.low - a.low);
for (const r of rows.filter(r => r.low > 0.5)) console.log(`${r.name.padEnd(12)} low ${(r.low*100).toFixed(0).padStart(3)}%  verts ${String(r.total).padStart(6)}  mats ${r.mats.padEnd(14)} size[${r.size}] centre[${r.c}]`);
