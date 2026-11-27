// Prints what's inside a GLB: size, triangles, textures, bounding box, and the node tree
// (with likely wheel nodes marked) so it can be wired into a car.
//   node scripts/inspectModel.mjs models-src/z06.glb [--tree]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';

const file = process.argv[2];
const showTree = process.argv.includes('--tree');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(file);
const root = doc.getRoot();

let tris = 0;
for (const mesh of root.listMeshes()) {
  for (const prim of mesh.listPrimitives()) {
    const idx = prim.getIndices();
    const pos = prim.getAttribute('POSITION');
    tris += idx ? idx.getCount() / 3 : (pos?.getCount() ?? 0) / 3;
  }
}
const texBytes = root.listTextures().reduce((s, t) => s + (t.getImage()?.byteLength ?? 0), 0);
const scene = root.listScenes()[0];
const b = getBounds(scene);
const size = b.max.map((v, i) => +(v - b.min[i]).toFixed(3));
console.log(`${file}`);
console.log(`  triangles ${Math.round(tris).toLocaleString()}  meshes ${root.listMeshes().length}  materials ${root.listMaterials().length}  textures ${root.listTextures().length} (${(texBytes / 1e6).toFixed(1)} MB)`);
console.log(`  bounds size [x ${size[0]}, y ${size[1]}, z ${size[2]}]  min [${b.min.map((v) => v.toFixed(2))}]`);
console.log(`  materials: ${root.listMaterials().map((m) => m.getName()).join(', ')}`);
const texSizes = root.listTextures().map((t) => {
  const s = t.getSize();
  return s ? `${s[0]}x${s[1]}` : '?';
});
console.log(`  texture sizes: ${[...new Set(texSizes)].join(', ')}`);

const WHEEL = /wheel|tire|tyre|rim|rad|rueda/i;
const wheelish = [];
const walk = (node, depth) => {
  const name = node.getName();
  const nb = getBounds(node);
  const c = nb.min.map((v, i) => ((v + nb.max[i]) / 2).toFixed(2));
  if (WHEEL.test(name)) wheelish.push(`${'  '.repeat(depth)}${name}  centre [${c}]`);
  if (showTree && depth < 6) console.log(`  ${'  '.repeat(depth)}${name || '(unnamed)'}${node.getMesh() ? ' [mesh]' : ''}  centre [${c}]`);
  for (const ch of node.listChildren()) walk(ch, depth + 1);
};
for (const n of scene.listChildren()) walk(n, 0);
console.log(`  wheel-like nodes (${wheelish.length}):`);
for (const w of wheelish.slice(0, 40)) console.log('   ' + w);
