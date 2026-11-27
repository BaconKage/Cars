// Lists every mesh node with its materials, size and centre (helps find wheels in unnamed models).
//   node scripts/listParts.mjs models-src/roadster.glb [filterRegex]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]);
const re = process.argv[3] ? new RegExp(process.argv[3], 'i') : null;
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const mats = [...new Set(mesh.listPrimitives().map((p) => p.getMaterial()?.getName() ?? '-'))].join(',');
  const line = `${node.getName()}  mats[${mats}]`;
  if (re && !re.test(line)) continue;
  const b = getBounds(node);
  const size = b.max.map((v, i) => (v - b.min[i]).toFixed(2));
  const c = b.min.map((v, i) => ((v + b.max[i]) / 2).toFixed(2));
  let tris = 0;
  for (const p of mesh.listPrimitives()) tris += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
  console.log(`${line}  size[${size}] centre[${c}] tris ${Math.round(tris)}`);
}
