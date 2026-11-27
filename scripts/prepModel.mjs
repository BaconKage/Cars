// Turns a downloaded car model into a game-ready GLB:
//  - wheel geometry split into four corner nodes (wheel_fl, wheel_fr, wheel_rl, wheel_rr), so
//    wheels can spin and steer even when the download merged them into one mesh,
//  - the car turned to face +Z,
//  - body paint material renamed "paint" (the garage colour picker repaints it),
//  - heavy meshes simplified, geometry Meshopt-compressed.
//
//   node scripts/prepModel.mjs <car>        (reads models-src/<car>.glb → public/models/<car>.glb)
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, simplify, prune, dedup, meshopt, getBounds } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';

/**
 * Per-model recipes.
 * rotateY: degrees to turn the model so its front faces +Z (left side then faces +X).
 * wheels:  which parts are wheels (tested against "node name | material name").
 * paint:   material names that are body paint.
 * simplify: keep this fraction of triangles (1 = untouched).
 */
const RECIPES = {
  z06: { rotateY: 180, wheels: /LOD_A_(TYRE|WHEEL)_mm_(tyre|wheel)/i, paint: [/ext_accelerate_yellow/i], simplify: 1 },
  jesko: { rotateY: 0, wheels: /LOD_A_(TYRE|WHEEL)_mm_(tyre|wheel)/i, paint: [/Exterior_mm_ext1/i], simplify: 1 },
  svj: { rotateY: 0, wheels: /(^|\/ )Wheel(FrLeft|RearLeft)/i, paint: [/^CARROSSERIE$/], simplify: 1 },
  roadster: { rotateY: 180, wheels: /\| Meshesmesheswheel/i, paint: [/^Paint1Mtl$/], simplify: 1 },
  phantom: { rotateY: 90, wheels: /^Object_(28|37|38|39|40) [/|]/, paint: [/^Material\.002$/], simplify: 0.55, error: 0.003, weldByPosition: true, capture: true, keepStatic: [/^Material\.014$/] },
};

const car = process.argv[2];
const recipe = RECIPES[car];
if (!recipe) throw new Error(`No recipe for "${car}". Known: ${Object.keys(RECIPES).join(', ')}`);

await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(`models-src/${car}.glb`);
const root = doc.getRoot();
const scene = root.listScenes()[0];
const buffer = root.listBuffers()[0];

// --- math helpers (column-major 4×4) ---
const mul = (m, p) => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];
const mulDir = (m, d) => {
  const v = [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]];
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l);
};
const th = (recipe.rotateY * Math.PI) / 180;
// Model frame after the turn: +Z forward, +X left.
const toCar = (p) => [p[0] * Math.cos(th) + p[2] * Math.sin(th), p[1], -p[0] * Math.sin(th) + p[2] * Math.cos(th)];

// --- find wheel primitives ---
const picks = [];
for (const node of root.listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  for (const prim of mesh.listPrimitives()) {
    // Match against the node's name and its ancestors' (meshes often sit in unnamed children).
    const names = [];
    for (let n = node; n; n = n.getParentNode()) names.push(n.getName());
    const label = `${names.join(' / ')} | ${prim.getMaterial()?.getName() ?? ''}`;
    if (recipe.wheels.test(label) && prim.getMode() === 4) picks.push({ node, mesh, prim });
  }
}
if (picks.length === 0) throw new Error('No wheel parts matched the recipe.');

// Car centre in the turned frame, from the wheel parts' extent.
let lo = [Infinity, Infinity, Infinity];
let hi = [-Infinity, -Infinity, -Infinity];
for (const { node, prim } of picks) {
  const m = node.getWorldMatrix();
  const pos = prim.getAttribute('POSITION');
  const e = [0, 0, 0];
  for (let i = 0; i < pos.getCount(); i += 7) {
    const p = toCar(mul(m, pos.getElement(i, e)));
    lo = lo.map((v, k) => Math.min(v, p[k]));
    hi = hi.map((v, k) => Math.max(v, p[k]));
  }
}
const cx = (lo[0] + hi[0]) / 2;
const cz = (lo[2] + hi[2]) / 2;

// --- split geometry into the four corner wheels, baking world transforms into the vertices ---
const CORNERS = ['fl', 'fr', 'rl', 'rr'];
const cornerMesh = Object.fromEntries(CORNERS.map((c) => [c, doc.createMesh(`wheel_${c}`)]));
const counts = Object.fromEntries(CORNERS.map((c) => [c, 0]));
const quadrant = (p) => (p[2] > cz ? 'f' : 'r') + (p[0] > cx ? 'l' : 'r');

// Each wheel's volume (car frame) from the matched parts: centre, radius, half width.
const vol = Object.fromEntries(CORNERS.map((c) => [c, { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] }]));
for (const { node, prim } of picks) {
  const m = node.getWorldMatrix();
  const pos = prim.getAttribute('POSITION');
  const e = [0, 0, 0];
  for (let i = 0; i < pos.getCount(); i += 3) {
    const p = toCar(mul(m, pos.getElement(i, e)));
    const v = vol[quadrant(p)];
    for (let k = 0; k < 3; k++) {
      v.lo[k] = Math.min(v.lo[k], p[k]);
      v.hi[k] = Math.max(v.hi[k], p[k]);
    }
  }
}
for (const c of CORNERS) {
  const v = vol[c];
  v.c = v.lo.map((x, k) => (x + v.hi[k]) / 2);
  v.r = Math.max(v.hi[1] - v.lo[1], v.hi[2] - v.lo[2]) / 2;
  v.hw = (v.hi[0] - v.lo[0]) / 2;
}

/** New primitive from a subset of triangles; with a matrix, vertices are baked into world space. */
function subset(prim, tris, vi, m) {
  const remap = new Map();
  const order = [];
  const newIdx = new Uint32Array(tris.length * 3);
  tris.forEach((t, j) => {
    for (let k = 0; k < 3; k++) {
      const v = vi(t, k);
      let n = remap.get(v);
      if (n === undefined) {
        n = order.length;
        remap.set(v, n);
        order.push(v);
      }
      newIdx[j * 3 + k] = n;
    }
  });
  const out = doc.createPrimitive().setMaterial(prim.getMaterial()).setMode(4);
  for (const sem of prim.listSemantics()) {
    const src = prim.getAttribute(sem);
    const size = src.getElementSize();
    const arr = new Float32Array(order.length * size);
    const el = new Array(size).fill(0);
    order.forEach((v, j) => {
      src.getElement(v, el);
      let val = el;
      if (m && sem === 'POSITION') val = mul(m, el);
      else if (m && sem === 'NORMAL') val = mulDir(m, el);
      else if (m && sem === 'TANGENT') val = [...mulDir(m, el), el[3]];
      for (let k = 0; k < size; k++) arr[j * size + k] = val[k];
    });
    out.setAttribute(sem, doc.createAccessor().setType(src.getType()).setArray(arr).setBuffer(buffer).setNormalized(src.getNormalized()));
  }
  out.setIndices(doc.createAccessor().setType('SCALAR').setArray(newIdx).setBuffer(buffer));
  return out;
}

/** Move the triangles that `classify` assigns to a corner into that wheel; the rest stay put. */
function splitPrim(node, mesh, prim, classify) {
  const m = node.getWorldMatrix();
  const pos = prim.getAttribute('POSITION');
  const idx = prim.getIndices();
  const triCount = (idx ? idx.getCount() : pos.getCount()) / 3;
  const vi = (t, k) => (idx ? idx.getScalar(t * 3 + k) : t * 3 + k);
  const buckets = Object.fromEntries(CORNERS.map((c) => [c, []]));
  const stay = [];
  const e = [0, 0, 0];
  for (let t = 0; t < triCount; t++) {
    const c = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const p = toCar(mul(m, pos.getElement(vi(t, k), e)));
      c[0] += p[0] / 3;
      c[1] += p[1] / 3;
      c[2] += p[2] / 3;
    }
    const b = classify(c);
    if (b) buckets[b].push(t);
    else stay.push(t);
  }
  if (stay.length === triCount) return 0;
  for (const c of CORNERS) {
    if (buckets[c].length === 0) continue;
    cornerMesh[c].addPrimitive(subset(prim, buckets[c], vi, m));
    counts[c] += buckets[c].length;
  }
  if (stay.length) mesh.addPrimitive(subset(prim, stay, vi, null));
  mesh.removePrimitive(prim);
  return triCount - stay.length;
}

// 1) The matched wheel parts go wholly to their corner.
for (const { node, mesh, prim } of picks) splitPrim(node, mesh, prim, quadrant);

// 2) Optionally capture anything else inside a wheel's cylinder (rims, spokes, discs that the
//    download merged into body chunks). Parts in keepStatic stay on the body.
let captured = 0;
if (recipe.capture) {
  const inWheel = (p) => {
    for (const c of CORNERS) {
      const v = vol[c];
      const radial = Math.hypot(p[1] - v.c[1], p[2] - v.c[2]);
      if (radial < v.r * 0.98 && Math.abs(p[0] - v.c[0]) < v.hw * 1.1) return c;
    }
    return null;
  };
  const jobs = [];
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    if (mesh.listParents().filter((x) => x.propertyType === 'Node').length > 1) continue; // shared mesh
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue;
      if (recipe.keepStatic?.some((re) => re.test(prim.getMaterial()?.getName() ?? ''))) continue;
      jobs.push({ node, mesh, prim });
    }
  }
  for (const j of jobs) captured += splitPrim(j.node, j.mesh, j.prim, inWheel);
}

// --- straighten wheels: some models are posed with the front wheels steered (or cambered).
// The game spins each wheel about the car's axle, so a wheel whose own axle points elsewhere
// would wobble. Measure each wheel's real axle (the tyre ring's thinnest direction) and rotate
// the whole wheel about its centre until that axle lines up with the car's.
const fromCar = (q) => [q[0] * Math.cos(th) - q[2] * Math.sin(th), q[1], q[0] * Math.sin(th) + q[2] * Math.cos(th)];
const straightened = {};
for (const c of CORNERS) {
  const prims = cornerMesh[c].listPrimitives();
  if (!prims.length) continue;
  // All vertices in the car frame.
  const pts = [];
  for (const prim of prims) {
    const arr = prim.getAttribute('POSITION').getArray();
    for (let i = 0; i < arr.length; i += 3) pts.push(toCar([arr[i], arr[i + 1], arr[i + 2]]));
  }
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    for (let k = 0; k < 3; k++) {
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
  }
  const ctr = lo.map((v, k) => (v + hi[k]) / 2);
  // A straight wheel is narrowest along its axle. Find the steer (about Y) and then the camber
  // (about Z) that make it thinnest in X; percentiles ignore stray bits like calipers.
  const m = [ctr[0], (lo[1] + hi[1]) / 2, ctr[2]];
  const sample = pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 6000)) === 0).map((p) => [p[0] - m[0], p[1] - m[1], p[2] - m[2]]);
  const width = (xs) => {
    const a = Float64Array.from(xs).sort();
    return a[Math.floor(a.length * 0.99)] - a[Math.floor(a.length * 0.01)];
  };
  const best = (f) => {
    let bestA = 0;
    let bestW = Infinity;
    for (let d = -35; d <= 35; d += 0.25) {
      const w = width(sample.map((p) => f(p, (d * Math.PI) / 180)));
      if (w < bestW - 1e-9) {
        bestW = w;
        bestA = d;
      }
    }
    return bestA;
  };
  const steerDeg = best((p, a) => p[0] * Math.cos(a) - p[2] * Math.sin(a));
  const sa = (steerDeg * Math.PI) / 180;
  const unsteer = (v) => [v[0] * Math.cos(sa) - v[2] * Math.sin(sa), v[1], v[0] * Math.sin(sa) + v[2] * Math.cos(sa)];
  const camberDeg = best((p, a) => {
    const q = unsteer(p);
    return q[0] * Math.cos(a) + q[1] * Math.sin(a);
  });
  if (Math.abs(steerDeg) < 1 && Math.abs(camberDeg) < 1) continue;
  const ca = (camberDeg * Math.PI) / 180;
  const rot = (v) => {
    const q = unsteer(v);
    return [q[0] * Math.cos(ca) + q[1] * Math.sin(ca), -q[0] * Math.sin(ca) + q[1] * Math.cos(ca), q[2]];
  };
  const angle = Math.hypot(steerDeg, camberDeg) * (Math.PI / 180);
  for (const prim of prims) {
    for (const sem of ['POSITION', 'NORMAL', 'TANGENT']) {
      const acc = prim.getAttribute(sem);
      if (!acc) continue;
      const arr = acc.getArray().slice();
      const n = acc.getElementSize();
      for (let i = 0; i < arr.length; i += n) {
        const v = toCar([arr[i], arr[i + 1], arr[i + 2]]);
        let out;
        if (sem === 'POSITION') {
          const r = rot([v[0] - m[0], v[1] - m[1], v[2] - m[2]]);
          out = fromCar([r[0] + m[0], r[1] + m[1], r[2] + m[2]]);
        } else {
          out = fromCar(rot(v));
        }
        arr[i] = out[0];
        arr[i + 1] = out[1];
        arr[i + 2] = out[2];
      }
      acc.setArray(arr);
    }
  }
  straightened[c] = { steer: steerDeg, camber: camberDeg };
}

// --- new root: turned to face +Z, holding the old scene and the four wheels ---
const carRoot = doc.createNode('car').setRotation([0, Math.sin(th / 2), 0, Math.cos(th / 2)]);
for (const child of scene.listChildren()) {
  scene.removeChild(child);
  carRoot.addChild(child);
}
for (const c of CORNERS) carRoot.addChild(doc.createNode(`wheel_${c}`).setMesh(cornerMesh[c]));
scene.addChild(carRoot);

// Paint.
let painted = 0;
for (const mat of root.listMaterials()) {
  if (recipe.paint.some((re) => re.test(mat.getName()))) {
    mat.setName(painted === 0 ? 'paint' : `paint_${painted}`);
    painted++;
  }
}

/**
 * Some exports are "triangle soup": every triangle has its own three vertices, so nothing can be
 * simplified. Merge vertices that share a position (dropping their per-face normals), and rebuild
 * smooth normals after simplifying.
 */
function weldByPosition() {
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4 || prim.getAttribute('TEXCOORD_0')) continue;
      const pos = prim.getAttribute('POSITION');
      const idx = prim.getIndices();
      const n = idx ? idx.getCount() : pos.getCount();
      const keyOf = new Map();
      const verts = [];
      const newIdx = new Uint32Array(n);
      const e = [0, 0, 0];
      for (let i = 0; i < n; i++) {
        const v = idx ? idx.getScalar(i) : i;
        pos.getElement(v, e);
        const key = `${Math.round(e[0] * 1e5)},${Math.round(e[1] * 1e5)},${Math.round(e[2] * 1e5)}`;
        let k = keyOf.get(key);
        if (k === undefined) {
          k = verts.length / 3;
          keyOf.set(key, k);
          verts.push(e[0], e[1], e[2]);
        }
        newIdx[i] = k;
      }
      for (const sem of prim.listSemantics()) if (sem !== 'POSITION') prim.setAttribute(sem, null);
      prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(verts)).setBuffer(buffer));
      prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(newIdx).setBuffer(buffer));
    }
  }
}

function smoothNormals() {
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4 || prim.getAttribute('NORMAL')) continue;
      const pos = prim.getAttribute('POSITION').getArray();
      const idx = prim.getIndices().getArray();
      const nrm = new Float32Array(pos.length);
      for (let t = 0; t < idx.length; t += 3) {
        const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
        const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // area-weighted
        for (const o of [a, b, c]) {
          nrm[o] += nx;
          nrm[o + 1] += ny;
          nrm[o + 2] += nz;
        }
      }
      for (let i = 0; i < nrm.length; i += 3) {
        const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
        nrm[i] /= l;
        nrm[i + 1] /= l;
        nrm[i + 2] /= l;
      }
      prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(nrm).setBuffer(buffer));
    }
  }
}

// Slim down and compress.
if (recipe.weldByPosition) weldByPosition();
await doc.transform(dedup(), prune(), weld());
const before = root.listMeshes().reduce((s, me) => s + me.listPrimitives().reduce((a, p) => a + (p.getIndices()?.getCount() ?? 0) / 3, 0), 0);
if (recipe.simplify < 1) await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: recipe.simplify, error: recipe.error ?? 0.002 }));
const after = root.listMeshes().reduce((s, me) => s + me.listPrimitives().reduce((a, p) => a + (p.getIndices()?.getCount() ?? 0) / 3, 0), 0);
if (recipe.weldByPosition) smoothNormals();
await doc.transform(prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
await io.write(`public/models/${car}.glb`, doc);

const b = getBounds(scene);
console.log(
  `${car}: wheels split fl ${counts.fl} fr ${counts.fr} rl ${counts.rl} rr ${counts.rr} tris; ` +
    `captured ${captured}; straightened ${JSON.stringify(straightened)}; paint materials ${painted}; triangles ${Math.round(before).toLocaleString()} → ${Math.round(after).toLocaleString()}; ` +
    `size [${b.max.map((v, i) => (v - b.min[i]).toFixed(2))}]`,
);
