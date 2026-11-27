import * as THREE from 'three';
import type { Vehicle } from '../vehicle/Vehicle';

const MAX = 900;

/** Tyre smoke when sliding hard. Pooled particles drawn as one Points object. */
export class TireSmoke {
  private geo = new THREE.BufferGeometry();
  private pos = new Float32Array(MAX * 3);
  private size = new Float32Array(MAX);
  private alpha = new Float32Array(MAX);
  private vel = new Float32Array(MAX * 3);
  private age = new Float32Array(MAX).fill(1e9);
  private life = new Float32Array(MAX).fill(1);
  private next = 0;
  private emitAcc = [0, 0, 0, 0];
  private points: THREE.Points;

  constructor(scene: THREE.Scene) {
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: window.innerHeight * 0.5 } },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        uniform float uScale;
        varying float vAlpha;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = aSize * uScale / max(0.1, -mv.z);
          vAlpha = aAlpha;
        }`,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = dot(d, d) * 4.0;
          float a = vAlpha * smoothstep(1.0, 0.0, r);
          if (a < 0.003) discard;
          gl_FragColor = vec4(vec3(0.86, 0.86, 0.88), a);
        }`,
    });
    window.addEventListener('resize', () => (mat.uniforms.uScale.value = window.innerHeight * 0.5));
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    scene.add(this.points);
  }

  update(v: Vehicle, dt: number): void {
    // Emit
    for (let i = 0; i < 4; i++) {
      const w = v.wheels[i];
      if (!w.onGround) continue;
      const intensity = Math.max(0, w.slipVel - 4) * Math.max(0, w.combined - 1.2);
      if (intensity <= 0) continue;
      this.emitAcc[i] += Math.min(60, intensity * 6) * dt;
      while (this.emitAcc[i] >= 1) {
        this.emitAcc[i] -= 1;
        const k = this.next;
        this.next = (this.next + 1) % MAX;
        const p = k * 3;
        this.pos[p] = w.contact.x + (Math.random() - 0.5) * 0.3;
        this.pos[p + 1] = w.contact.y + 0.15;
        this.pos[p + 2] = w.contact.z + (Math.random() - 0.5) * 0.3;
        // Smoke is left behind: it starts with a fraction of the car's velocity.
        this.vel[p] = v.linvel.x * 0.15 + (Math.random() - 0.5) * 1.2;
        this.vel[p + 1] = 0.4 + Math.random() * 0.6;
        this.vel[p + 2] = v.linvel.z * 0.15 + (Math.random() - 0.5) * 1.2;
        this.age[k] = 0;
        this.life[k] = 1.6 + Math.random() * 1.6;
        this.size[k] = 0.6;
      }
    }
    // Simulate
    const drag = Math.exp(-1.6 * dt);
    for (let k = 0; k < MAX; k++) {
      if (this.age[k] > this.life[k]) {
        this.alpha[k] = 0;
        continue;
      }
      this.age[k] += dt;
      const p = k * 3;
      this.vel[p] *= drag;
      this.vel[p + 1] = this.vel[p + 1] * drag + 0.25 * dt;
      this.vel[p + 2] *= drag;
      this.pos[p] += this.vel[p] * dt;
      this.pos[p + 1] += this.vel[p + 1] * dt;
      this.pos[p + 2] += this.vel[p + 2] * dt;
      const t = this.age[k] / this.life[k];
      this.size[k] = 0.8 + t * 4.5;
      this.alpha[k] = (1 - t) * Math.min(1, this.age[k] * 6) * 0.32;
    }
    this.geo.getAttribute('position').needsUpdate = true;
    this.geo.getAttribute('aSize').needsUpdate = true;
    this.geo.getAttribute('aAlpha').needsUpdate = true;
  }
}
