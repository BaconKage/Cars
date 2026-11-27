import * as THREE from 'three';
import { RAPIER, GROUPS } from '../physics/world';

/**
 * Phase 1/2 proving ground: a big flat pad with a 2 km straight lined with lamp posts,
 * a cone slalom, a skidpad circle, a jump ramp, a 10° hill and braking boards.
 * The real map comes later; this is where the car gets tuned.
 */
export class TestTrack {
  readonly spawn = new THREE.Vector3(0, 0, 0);
  readonly spawnYaw = 0;
  private cones: RAPIER.RigidBody[] = [];
  private coneHome: THREE.Vector3[] = [];
  private coneMesh!: THREE.InstancedMesh;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3(1, 1, 1);

  constructor(
    private scene: THREE.Scene,
    private world: RAPIER.World,
    renderer: THREE.WebGLRenderer,
  ) {
    const aniso = renderer.capabilities.getMaxAnisotropy();
    this.buildGround(aniso);
    this.buildStraight(aniso);
    this.buildLampPosts();
    this.buildCones();
    this.buildSkidpad();
    this.buildRamp();
    this.buildHill();
    this.buildBrakingBoards();
  }

  // ---------------------------------------------------------------------------------------

  private fixed(desc: RAPIER.ColliderDesc, pos: THREE.Vector3, rot?: THREE.Quaternion): void {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation(rot ? { x: rot.x, y: rot.y, z: rot.z, w: rot.w } : { x: 0, y: 0, z: 0, w: 1 }),
    );
    this.world.createCollider(desc.setCollisionGroups(GROUPS.ground).setFriction(0.8), body);
  }

  private buildGround(aniso: number): void {
    // One 512² tile = 10 m: asphalt speckle plus a faint 10 m grid (you read speed off it).
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d')!;
    g.fillStyle = '#45474a';
    g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 9000; i++) {
      const v = 50 + Math.random() * 40;
      g.fillStyle = `rgb(${v},${v},${v + 3})`;
      g.fillRect(Math.random() * 512, Math.random() * 512, 1 + Math.random() * 2, 1 + Math.random() * 2);
    }
    g.fillStyle = 'rgba(255,255,255,0.10)';
    g.fillRect(0, 0, 512, 3);
    g.fillRect(0, 0, 3, 512);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(300, 300);
    tex.anisotropy = aniso;
    tex.colorSpace = THREE.SRGBColorSpace;

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(3000, 3000),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.fixed(RAPIER.ColliderDesc.cuboid(1500, 0.5, 1500), new THREE.Vector3(0, -0.5, 0));
  }

  private buildStraight(aniso: number): void {
    // Darker, fresher asphalt strip with edge lines and a dashed centre line.
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const g = c.getContext('2d')!;
    g.fillStyle = '#2f3134';
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 3000; i++) {
      const v = 38 + Math.random() * 25;
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(Math.random() * 256, Math.random() * 256, 1, 1);
    }
    g.fillStyle = '#e8e8e0';
    g.fillRect(6, 0, 6, 256); // left edge line
    g.fillRect(244, 0, 6, 256); // right edge line
    g.fillRect(125, 0, 6, 128); // centre dash
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 2000 / 12);
    tex.anisotropy = aniso;
    tex.colorSpace = THREE.SRGBColorSpace;
    const strip = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 2000),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -2 }),
    );
    strip.rotation.x = -Math.PI / 2;
    strip.position.set(0, 0.005, 850);
    strip.receiveShadow = true;
    this.scene.add(strip);
  }

  private buildLampPosts(): void {
    const poleGeo = new THREE.CylinderGeometry(0.1, 0.14, 8, 8);
    poleGeo.translate(0, 4, 0);
    const headGeo = new THREE.BoxGeometry(1.6, 0.18, 0.4);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.5, metalness: 0.7 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2cc, emissiveIntensity: 0.6 });
    const count = 2 * 50;
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, count);
    const heads = new THREE.InstancedMesh(headGeo, headMat, count);
    poles.castShadow = true;
    let i = 0;
    for (let k = 0; k < 50; k++) {
      const z = -100 + k * 40;
      for (const side of [-1, 1]) {
        const x = side * 16;
        this.m.makeTranslation(x, 0, z);
        poles.setMatrixAt(i, this.m);
        this.m.makeTranslation(x - side * 0.7, 8, z);
        heads.setMatrixAt(i, this.m);
        this.fixed(RAPIER.ColliderDesc.cylinder(4, 0.14), new THREE.Vector3(x, 4, z));
        i++;
      }
    }
    this.scene.add(poles, heads);
  }

  private buildCones(): void {
    const geo = new THREE.ConeGeometry(0.17, 0.7, 12);
    geo.translate(0, 0.35, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0xff5a14, roughness: 0.6 });
    const positions: THREE.Vector3[] = [];
    // Slalom: 15 cones, 18 m apart, beside the straight.
    for (let k = 0; k < 15; k++) positions.push(new THREE.Vector3(45, 0, 20 + k * 18));
    // Lane-change box near the start of the straight.
    for (const z of [520, 535, 560, 575]) {
      positions.push(new THREE.Vector3(-3, 0, z), new THREE.Vector3(3, 0, z));
    }
    this.coneMesh = new THREE.InstancedMesh(geo, mat, positions.length);
    this.coneMesh.castShadow = true;
    this.coneMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (const p of positions) {
      const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setCanSleep(true));
      this.world.createCollider(
        RAPIER.ColliderDesc.cone(0.35, 0.17)
          .setTranslation(0, 0.35, 0)
          .setDensity(60)
          .setFriction(0.6)
          .setCollisionGroups(GROUPS.prop),
        body,
      );
      this.cones.push(body);
      this.coneHome.push(p.clone());
    }
    this.scene.add(this.coneMesh);
    this.update();
  }

  private ring(cx: number, cz: number, r: number, w: number, color = 0xf0f0e8): void {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(r - w / 2, r + w / 2, 128),
      new THREE.MeshStandardMaterial({ color, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -3 }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, 0.01, cz);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  private buildSkidpad(): void {
    this.ring(-110, 120, 40, 0.3);
    this.ring(-110, 120, 30, 0.3);
    this.ring(-110, 120, 50, 0.3, 0xe0b020);
  }

  private buildRamp(): void {
    const angle = THREE.MathUtils.degToRad(12);
    const len = 14;
    const thick = 0.6;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -angle);
    const pos = new THREE.Vector3(60, (len / 2) * Math.sin(angle) - (thick / 2) * Math.cos(angle) + 0.02, 420);
    const mat = new THREE.MeshStandardMaterial({ color: 0xc9c2b4, roughness: 0.8 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(8, thick, len), mat);
    mesh.position.copy(pos);
    mesh.quaternion.copy(q);
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
    this.fixed(RAPIER.ColliderDesc.cuboid(4, thick / 2, len / 2), pos, q);
    // Chevrons so you can find it.
    this.ring(60, 400, 1.2, 0.4, 0xe0b020);
  }

  private buildHill(): void {
    // 10° climb, flat top, 10° descent. Good for testing hill starts and holds.
    const a = THREE.MathUtils.degToRad(10);
    const len = 60;
    const thick = 2;
    const rise = len * Math.sin(a);
    const mat = new THREE.MeshStandardMaterial({ color: 0x55585c, roughness: 0.9 });
    const x = -60;
    const parts: { z: number; y: number; ang: number; l: number }[] = [
      { z: 300 + (len / 2) * Math.cos(a), y: rise / 2, ang: -a, l: len },
      { z: 300 + len * Math.cos(a) + 15, y: rise, ang: 0, l: 30 },
      { z: 300 + len * Math.cos(a) + 30 + (len / 2) * Math.cos(a), y: rise / 2, ang: a, l: len },
    ];
    for (const p of parts) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), p.ang);
      // Centre of the slab sits half a thickness below its top surface.
      const n = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
      const pos = new THREE.Vector3(x, p.y, p.z).addScaledVector(n, -thick / 2);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(14, thick, p.l + (p.ang === 0 ? 0 : 0.6)), mat);
      mesh.position.copy(pos);
      mesh.quaternion.copy(q);
      mesh.castShadow = mesh.receiveShadow = true;
      this.scene.add(mesh);
      this.fixed(RAPIER.ColliderDesc.cuboid(7, thick / 2, p.l / 2 + 0.3), pos, q);
    }
  }

  private buildBrakingBoards(): void {
    // Boards at 300 / 200 / 100 m before the end of the straight (which ends at z = 1850).
    const end = 1800;
    for (const d of [300, 200, 100]) {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 160;
      const g = c.getContext('2d')!;
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, 256, 160);
      g.fillStyle = '#c01818';
      g.font = 'bold 110px sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(d), 128, 84);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, side: THREE.DoubleSide });
      for (const side of [-1, 1]) {
        const board = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.5), mat);
        board.position.set(side * 13.5, 1.6, end - d);
        board.rotation.y = Math.PI; // face oncoming cars
        this.scene.add(board);
      }
    }
    // A wall of tyre-coloured blocks at the far end, well past the boards.
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(40, 2, 2),
      new THREE.MeshStandardMaterial({ color: 0xd23c2c, roughness: 0.7 }),
    );
    wall.position.set(0, 1, 1900);
    wall.castShadow = true;
    this.scene.add(wall);
    this.fixed(RAPIER.ColliderDesc.cuboid(20, 1, 1), new THREE.Vector3(0, 1, 1900));
  }

  // ---------------------------------------------------------------------------------------

  /** Copy cone physics into the instanced mesh. */
  update(): void {
    for (let i = 0; i < this.cones.length; i++) {
      const b = this.cones[i];
      const t = b.translation();
      const r = b.rotation();
      this.p.set(t.x, t.y, t.z);
      this.q.set(r.x, r.y, r.z, r.w);
      this.m.compose(this.p, this.q, this.s);
      this.coneMesh.setMatrixAt(i, this.m);
    }
    this.coneMesh.instanceMatrix.needsUpdate = true;
  }

  /** Put the cones back. */
  resetCones(): void {
    for (let i = 0; i < this.cones.length; i++) {
      const b = this.cones[i];
      const p = this.coneHome[i];
      b.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
      b.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  }
}
