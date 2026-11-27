import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

export type Quality = 'low' | 'medium' | 'high';

const QUALITY = {
  low: { pixelRatio: 1.0, shadowMap: 1024, shadows: true, antialias: false },
  medium: { pixelRatio: 1.25, shadowMap: 2048, shadows: true, antialias: true },
  high: { pixelRatio: 1.5, shadowMap: 4096, shadows: true, antialias: true },
};

/** Renderer, sky, sun, environment reflections and fog. */
export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly sun: THREE.DirectionalLight;
  readonly sunDir = new THREE.Vector3();
  private quality: Quality;
  /** Scales the pixel ratio down automatically if frames get slow. */
  private dynamicScale = 1;
  private frameEma = 1 / 60;
  private slowTime = 0;
  private fastTime = 0;
  private cooldown = 5;

  constructor(container: HTMLElement, quality: Quality = 'medium') {
    this.quality = quality;
    const q = QUALITY[quality];
    this.renderer = new THREE.WebGLRenderer({ antialias: q.antialias, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, q.pixelRatio));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 0.5; // the Sky shader outputs HDR values
    this.renderer.shadowMap.enabled = q.shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 6000);

    // Sky + sun
    const sky = new Sky();
    sky.scale.setScalar(5000);
    const u = sky.material.uniforms;
    u.turbidity.value = 4;
    u.rayleigh.value = 1.4;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.85;
    const elevation = 38;
    const azimuth = 140;
    this.sunDir.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth));
    u.sunPosition.value.copy(this.sunDir);
    this.scene.add(sky);

    // Reflections for the car paint: prefilter the sky once into an environment map.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    const envSky = new Sky();
    envSky.scale.setScalar(1000);
    envSky.material.uniforms.turbidity.value = 4;
    envSky.material.uniforms.rayleigh.value = 1.4;
    envSky.material.uniforms.mieCoefficient.value = 0.004;
    envSky.material.uniforms.mieDirectionalG.value = 0.85;
    envSky.material.uniforms.sunPosition.value.copy(this.sunDir);
    envScene.add(envSky);
    // A dark ground disc so reflections have a horizon instead of sky below.
    const groundDisc = new THREE.Mesh(new THREE.CircleGeometry(900, 32), new THREE.MeshBasicMaterial({ color: 0x3a3d40 }));
    groundDisc.rotation.x = -Math.PI / 2;
    groundDisc.position.y = -2;
    envScene.add(groundDisc);
    this.scene.environment = pmrem.fromScene(envScene, 0.02).texture;
    this.scene.environmentIntensity = 0.5;
    pmrem.dispose();

    this.scene.fog = new THREE.Fog(0xb9c8d6, 400, 2600);

    this.sun = new THREE.DirectionalLight(0xfff1df, 2.6);
    this.sun.castShadow = q.shadows;
    this.sun.shadow.mapSize.set(q.shadowMap, q.shadowMap);
    const s = this.sun.shadow.camera;
    s.left = -45;
    s.right = 45;
    s.top = 45;
    s.bottom = -45;
    s.near = 1;
    s.far = 400;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x4a4438, 0.55));

    window.addEventListener('resize', () => this.resize());
  }

  setQuality(q: Quality): void {
    this.quality = q;
    const c = QUALITY[q];
    this.dynamicScale = 1;
    this.applyPixelRatio();
    this.sun.shadow.mapSize.set(c.shadowMap, c.shadowMap);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
  }

  get currentQuality(): Quality {
    return this.quality;
  }

  private applyPixelRatio(): void {
    const c = QUALITY[this.quality];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, c.pixelRatio) * this.dynamicScale);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  /**
   * Lower the resolution a little if frames are consistently slow, raise it back when there's
   * clear headroom. Uses a smoothed frame time with hysteresis and a cooldown, so it never flips
   * back and forth (each change is itself a small hitch).
   */
  adaptResolution(frameDt: number): void {
    if (frameDt > 0.25) return; // tab switch / breakpoint, not a slow frame
    this.frameEma += (frameDt - this.frameEma) * 0.05;
    this.cooldown -= frameDt;
    if (this.cooldown > 0) return;
    if (this.frameEma > 1 / 45) this.slowTime += frameDt;
    else this.slowTime = 0;
    if (this.frameEma < 1 / 85) this.fastTime += frameDt;
    else this.fastTime = 0;
    if (this.slowTime > 2 && this.dynamicScale > 0.6) {
      this.dynamicScale = Math.max(0.6, this.dynamicScale - 0.15);
      this.applyPixelRatio();
      this.slowTime = 0;
      this.cooldown = 8;
    } else if (this.fastTime > 6 && this.dynamicScale < 1) {
      this.dynamicScale = Math.min(1, this.dynamicScale + 0.15);
      this.applyPixelRatio();
      this.fastTime = 0;
      this.cooldown = 8;
    }
  }

  /**
   * Compile every shader an object (and its hidden effects) will ever need, ahead of time.
   * WebGL compiles a shader the first time something is drawn with it, which can freeze the game
   * for half a second mid-drive (first exhaust flame, first skid mark…). Doing it up front avoids that.
   */
  async prewarm(root: THREE.Object3D, scene: THREE.Scene = this.scene, camera: THREE.Camera = this.camera): Promise<void> {
    const hidden: THREE.Object3D[] = [];
    root.traverse((o) => {
      if (!o.visible) {
        hidden.push(o);
        o.visible = true;
      }
    });
    try {
      await this.renderer.compileAsync(root, camera, scene);
    } finally {
      for (const o of hidden) o.visible = false;
    }
  }

  /** Keep the shadow box centred on the car (shadows only where they matter). */
  followShadow(target: THREE.Vector3): void {
    // Snap to shadow-map texels so shadows don't shimmer as the car moves.
    const step = 90 / this.sun.shadow.mapSize.x;
    const x = Math.round(target.x / step) * step;
    const z = Math.round(target.z / step) * step;
    this.sun.target.position.set(x, target.y, z);
    this.sun.position.set(x, target.y, z).addScaledVector(this.sunDir, 150);
  }

  resize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
