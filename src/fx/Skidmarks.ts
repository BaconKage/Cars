import * as THREE from 'three';
import type { Vehicle } from '../vehicle/Vehicle';

const MAX = 6000; // segments in the ring buffer

/** Rubber left on the road when a tyre slides. One ring-buffered mesh, no allocations per frame. */
export class Skidmarks {
  private geo = new THREE.BufferGeometry();
  private pos = new Float32Array(MAX * 4 * 3);
  private col = new Float32Array(MAX * 4 * 4);
  private next = 0;
  private count = 0;
  private last: { l: THREE.Vector3; r: THREE.Vector3; a: number; active: boolean }[] = [];
  private tmpL = new THREE.Vector3();
  private tmpR = new THREE.Vector3();
  private mesh: THREE.Mesh;

  constructor(scene: THREE.Scene) {
    const idx = new Uint32Array(MAX * 6);
    for (let i = 0; i < MAX; i++) {
      const v = i * 4;
      idx.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6);
    }
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
    for (let i = 0; i < 4; i++) this.last.push({ l: new THREE.Vector3(), r: new THREE.Vector3(), a: 0, active: false });
  }

  update(v: Vehicle): void {
    const posAttr = this.geo.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.geo.getAttribute('color') as THREE.BufferAttribute;
    let changed = false;
    for (let i = 0; i < 4; i++) {
      const w = v.wheels[i];
      const st = this.last[i];
      const slide = Math.max(0, w.combined - 1.05) * 0.6 + Math.max(0, w.slipVel - 2.5) * 0.06;
      const a = Math.min(0.75, slide) * Math.min(1, w.load / w.staticLoad);
      if (!w.onGround || a < 0.04) {
        st.active = false;
        continue;
      }
      const half = w.width * 0.45;
      this.tmpL.copy(w.contact).addScaledVector(w.right, -half).addScaledVector(w.normal, 0.015);
      this.tmpR.copy(w.contact).addScaledVector(w.right, half).addScaledVector(w.normal, 0.015);
      if (st.active && st.l.distanceToSquared(this.tmpL) > 0.04) {
        const s = this.next;
        const p = s * 12;
        this.pos.set([st.l.x, st.l.y, st.l.z, st.r.x, st.r.y, st.r.z, this.tmpL.x, this.tmpL.y, this.tmpL.z, this.tmpR.x, this.tmpR.y, this.tmpR.z], p);
        const c = s * 16;
        const g = 0.04;
        this.col.set([g, g, g, st.a, g, g, g, st.a, g, g, g, a, g, g, g, a], c);
        posAttr.addUpdateRange(p, 12);
        colAttr.addUpdateRange(c, 16);
        this.next = (this.next + 1) % MAX;
        this.count = Math.min(MAX, this.count + 1);
        changed = true;
        st.l.copy(this.tmpL);
        st.r.copy(this.tmpR);
        st.a = a;
      } else if (!st.active) {
        st.l.copy(this.tmpL);
        st.r.copy(this.tmpR);
        st.a = a;
      }
      st.active = true;
    }
    if (changed) {
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      this.geo.setDrawRange(0, this.count * 6);
    }
  }

  clear(): void {
    this.count = 0;
    this.next = 0;
    this.geo.setDrawRange(0, 0);
  }
}
