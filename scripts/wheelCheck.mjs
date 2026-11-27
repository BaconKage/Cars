// For each prepared model: per wheel node, bounding box size (a clean wheel is as tall as it is long),
// the bbox centre vs. the centre of the tyre ring (circle fit of the outermost vertices), and the
// parts (materials) inside. An offset between the two centres = the wheel wobbles when it spins.
//   node scripts/wheelCheck.mjs [car]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const mul = (m, p) => [m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12], m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13], m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]];
const cars = process.argv[2] ? [process.argv[2]] : ['phantom', 'z06', 'svj', 'jesko', 'roadster'];
for (const car of cars) {
  const doc = await io.read(`public/models/${car}.glb`);
  for (const node of doc.getRoot().listNodes()) {
    if (!/^wheel_(fl|fr|rl|rr)$/.test(node.getName())) continue;
    const m = node.getWorldMatrix();
    const pts = []; const mats = new Map();
    for (const prim of node.getMesh().listPrimitives()) {
      const pos = prim.getAttribute('POSITION'); const e = [0,0,0];
      const name = prim.getMaterial()?.getName() ?? '-';
      let lo = [1e9,1e9,1e9], hi = [-1e9,-1e9,-1e9];
      for (let i = 0; i < pos.getCount(); i++) { const p = mul(m, pos.getElement(i, e)); pts.push(p); for (let k=0;k<3;k++){lo[k]=Math.min(lo[k],p[k]);hi[k]=Math.max(hi[k],p[k]);} }
      mats.set(name, { n: pos.getCount(), lo, hi });
    }
    const lo = [0,1,2].map(k => Math.min(...pts.map(p => p[k]))), hi = [0,1,2].map(k => Math.max(...pts.map(p => p[k])));
    const size = hi.map((v,k)=>v-lo[k]); const c = hi.map((v,k)=>(v+lo[k])/2);
    // Tyre ring: points in the outer 8 % of radius (about the bbox centre), fit centre as mean of the ring's y/z extremes
    const R = Math.max(size[1], size[2]) / 2;
    const ring = pts.filter(p => Math.hypot(p[1]-c[1], p[2]-c[2]) > R * 0.85);
    const rc = [1,2].map(k => (Math.min(...ring.map(p=>p[k])) + Math.max(...ring.map(p=>p[k]))) / 2);
    const scale = size[1];
    console.log(`${car.padEnd(8)} ${node.getName()}  size x ${size[0].toFixed(3)} y ${size[1].toFixed(3)} z ${size[2].toFixed(3)}  (z/y ${(size[2]/size[1]).toFixed(3)})  bbox-vs-ring offset y ${((c[1]-rc[0])/scale*100).toFixed(1)}% z ${((c[2]-rc[1])/scale*100).toFixed(1)}%`);
    for (const [name, v] of mats) {
      const s2 = v.hi.map((h,k)=>h-v.lo[k]);
      console.log(`      ${name.padEnd(28)} verts ${String(v.n).padStart(6)}  size [${s2.map(x=>(x/scale).toFixed(2)).join(', ')}] (× wheel height)`);
    }
  }
}
