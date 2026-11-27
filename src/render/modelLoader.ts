import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { ModelSpec } from './look';

/**
 * Loads a real car model (glTF / GLB, Draco or Meshopt compressed) and fits it to the physics car:
 * scaled to the configured length, sitting on the ground, front wheels on the front axle.
 * Wheels are found by name (or given explicitly) and returned as pivots so they can spin and steer.
 */

export interface FittedModel {
  body: THREE.Object3D;
  /** Pivots centred on each wheel, order FL, FR, RL, RR (null if not found). */
  wheels: (THREE.Object3D | null)[];
  /** Where each wheel's centre sits in the body frame (ground-relative y). */
  wheelCentres: (THREE.Vector3 | null)[];
}

let loader: GLTFLoader | null = null;
function getLoader(): GLTFLoader {
  if (!loader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('/draco/');
    loader = new GLTFLoader();
    loader.setDRACOLoader(draco);
    loader.setMeshoptDecoder(MeshoptDecoder);
  }
  return loader;
}

// Wheel-ish node names; steering wheels are not road wheels.
const WHEEL_RE = /wheel|tire|tyre|rim|rueda/i;
const NOT_WHEEL_RE = /steer|lenkrad|volant/i;

export interface FitFrame {
  length: number;
  /** Body-space z of the front axle and the rear axle. */
  frontAxleZ: number;
  rearAxleZ: number;
  zRear: number;
  paintColor: number;
  /** Shared paint material, so the garage colour picker repaints the model too. */
  paint?: THREE.Material;
}

// Each file is downloaded and parsed once; every car that uses it gets a clone.
const cache = new Map<string, Promise<THREE.Object3D>>();

export async function loadCarModel(spec: ModelSpec, frame: FitFrame): Promise<FittedModel> {
  let p = cache.get(spec.url);
  if (!p) {
    p = getLoader()
      .loadAsync(spec.url)
      .then((g) => g.scene);
    cache.set(spec.url, p);
  }
  const scene = await p;
  return fitModel(scene.clone(true), spec, frame);
}

/** Parse an in-memory GLB (used by tests). */
export async function parseCarModel(data: ArrayBuffer, spec: ModelSpec, frame: FitFrame): Promise<FittedModel> {
  const gltf = await getLoader().parseAsync(data, '');
  return fitModel(gltf.scene, spec, frame);
}

function fitModel(scene: THREE.Object3D, spec: ModelSpec, frame: FitFrame): FittedModel {
  const root = new THREE.Group();
  const holder = new THREE.Group();
  holder.add(scene);
  root.add(holder);
  if (spec.rotateY !== undefined) {
    holder.rotation.y = THREE.MathUtils.degToRad(spec.rotateY);
  } else {
    // Many downloads lie along X; turn them so their length runs along Z (the car's forward).
    root.updateMatrixWorld(true);
    const s0 = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
    if (s0.x > s0.z * 1.2) holder.rotation.y = Math.PI / 2;
  }
  root.updateMatrixWorld(true);

  // Scale to the real length.
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const s = frame.length / Math.max(0.01, size.z);
  holder.scale.setScalar(s);
  root.updateMatrixWorld(true);

  // Find wheels.
  const wheelNodes = findWheels(scene, spec);
  if (!wheelNodes.every((w) => w)) {
    const names: string[] = [];
    scene.traverse((o) => o.name && names.push(o.name));
    console.warn(
      `[model] ${spec.url}: couldn't find all four wheels by name. Set look.model.wheels to the node names ` +
        `[FL, FR, RL, RR]. Nodes in this file:`,
      names,
    );
  }
  const centres = wheelNodes.map((n) => (n ? new THREE.Box3().setFromObject(n).getCenter(new THREE.Vector3()) : null));

  // Position: on the ground, centred in x, front wheels on the front axle (or bumper on bumper).
  box.setFromObject(root);
  const off = new THREE.Vector3(-(box.min.x + box.max.x) / 2, -box.min.y, 0);
  if (centres[0] && centres[1] && centres[2] && centres[3]) {
    const frontZ = (centres[0].z + centres[1].z) / 2;
    const rearZ = (centres[2].z + centres[3].z) / 2;
    // Match the wheelbase exactly by centring between the axles.
    off.z = (frame.frontAxleZ + frame.rearAxleZ) / 2 - (frontZ + rearZ) / 2;
  } else {
    off.z = frame.zRear + frame.length - box.max.z;
  }
  holder.position.add(off);
  root.updateMatrixWorld(true);

  // Repaint body panels in the car's colour, and make everything cast shadows.
  const paintRe = spec.paintMaterials ? null : /paint|body|carpaint|exterior|lack/i;
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m: THREE.Material, i: number) => {
      cheapGlass(m);
      const isPaint = spec.paintMaterials ? spec.paintMaterials.includes(m.name) : paintRe!.test(m.name);
      if (isPaint && 'color' in m) {
        const p = frame.paint ?? new THREE.MeshPhysicalMaterial({ color: frame.paintColor, metalness: 0.5, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 });
        if (Array.isArray(o.material)) o.material[i] = p;
        else o.material = p;
      }
    });
  });

  // Turn each wheel into a pivot centred on its axle.
  const wheelCentres: (THREE.Vector3 | null)[] = [null, null, null, null];
  const pivots = wheelNodes.map((n, i) => {
    if (!n || !centres[i]) return null;
    const c = new THREE.Box3().setFromObject(n).getCenter(new THREE.Vector3());
    wheelCentres[i] = c.clone();
    const pivot = new THREE.Group();
    pivot.name = `pivot_${['fl', 'fr', 'rl', 'rr'][i]}`;
    pivot.position.copy(c);
    root.add(pivot);
    root.updateMatrixWorld(true);
    pivot.attach(n);
    root.remove(pivot);
    // Pivot's local content is now relative to the wheel centre.
    pivot.position.set(0, 0, 0);
    return pivot;
  });

  return { body: root, wheels: pivots, wheelCentres };
}

/**
 * Glass that uses "transmission" (real refraction) makes three.js draw the whole scene a second
 * time, at full resolution, every frame. That doubled the GPU cost of the Z06 and Jesko and dropped
 * them to ~20 fps on laptops. Plain alpha-blended glass looks almost the same on a car at a
 * distance, so swap it.
 */
function cheapGlass(m: THREE.Material): void {
  if (!(m instanceof THREE.MeshPhysicalMaterial) || m.transmission <= 0) return;
  m.transmission = 0;
  if (!m.transparent) {
    m.transparent = true;
    m.opacity = Math.min(m.opacity, 0.35);
    m.depthWrite = false;
  }
  m.needsUpdate = true;
}

function findWheels(scene: THREE.Object3D, spec: ModelSpec): (THREE.Object3D | null)[] {
  if (spec.wheels) return spec.wheels.map((n) => scene.getObjectByName(n) ?? null);
  // Top-most nodes whose name looks like a wheel, sorted into the four corners.
  const hits: THREE.Object3D[] = [];
  scene.traverse((o) => {
    if (!WHEEL_RE.test(o.name) || NOT_WHEEL_RE.test(o.name)) return;
    let p = o.parent;
    while (p) {
      if (hits.includes(p)) return;
      p = p.parent;
    }
    hits.push(o);
  });
  if (hits.length < 4) return [null, null, null, null];
  const bounds = new THREE.Box3().setFromObject(scene);
  const mid = bounds.getCenter(new THREE.Vector3());
  const corners: THREE.Object3D[][] = [[], [], [], []];
  for (const h of hits) {
    const c = new THREE.Box3().setFromObject(h).getCenter(new THREE.Vector3());
    const front = c.z > mid.z;
    const left = c.x > mid.x;
    corners[(front ? 0 : 2) + (left ? 0 : 1)].push(h);
  }
  return corners.map((list) => {
    if (list.length === 0) return null;
    if (list.length === 1) return list[0];
    // Several parts (tyre, rim, caliper…) in one corner: group them.
    const g = new THREE.Group();
    const parent = list[0].parent!;
    parent.add(g);
    for (const n of list) g.attach(n);
    return g;
  });
}
