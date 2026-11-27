import * as THREE from 'three';

export type RimStyle = 'multi' | 'split' | 'twin' | 'blade' | 'aero';

export interface WheelLook {
  style: RimStyle;
  /** Rim radius as a fraction of the tyre radius (low profile tyres ≈ 0.74). */
  rimFraction: number;
  rimColor: number;
  rimMetal: number;
  caliperColor: number;
}

export interface WheelParts {
  /** Spins with the wheel. */
  spin: THREE.Group;
  /** Brake disc + caliper: steer with the wheel but don't spin. */
  fixed: THREE.Group;
  discMat: THREE.MeshStandardMaterial;
}

const shared = new Map<string, THREE.Material>();
function mat(key: string, make: () => THREE.Material): THREE.Material {
  let m = shared.get(key);
  if (!m) {
    m = make();
    shared.set(key, m);
  }
  return m;
}

/** Tyre cross-section revolved around the axle: rounded shoulders and a bit of sidewall bulge. */
function tyreGeometry(R: number, w: number, rim: number): THREE.BufferGeometry {
  const h = w / 2;
  const pts = [
    [rim + 0.005, -h + 0.01],
    [rim + (R - rim) * 0.45, -h - 0.004],
    [R - 0.035, -h + 0.004],
    [R - 0.01, -h + 0.025],
    [R, -h + 0.05],
    [R, h - 0.05],
    [R - 0.01, h - 0.025],
    [R - 0.035, h - 0.004],
    [rim + (R - rim) * 0.45, h + 0.004],
    [rim + 0.005, h - 0.01],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const g = new THREE.LatheGeometry(pts, 48);
  g.rotateZ(-Math.PI / 2); // lathe axis Y → axle X
  return g;
}

/**
 * Builds one wheel. `out` = +1 when the outside face is +x (left wheels), -1 for right wheels.
 */
export function buildWheel(R: number, width: number, look: WheelLook, out: 1 | -1): WheelParts {
  const spin = new THREE.Group();
  const fixed = new THREE.Group();
  const rubber = mat('rubber', () => new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 0.88 }));
  const rimMat = mat(
    `rim${look.rimColor}-${look.rimMetal}`,
    () => new THREE.MeshStandardMaterial({ color: look.rimColor, metalness: look.rimMetal, roughness: look.rimMetal > 0.8 ? 0.18 : 0.35 }),
  );
  const darkMat = mat('rimdark', () => new THREE.MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.6 }));

  const rim = R * look.rimFraction;
  const tyre = new THREE.Mesh(tyreGeometry(R, width, rim), rubber);
  tyre.castShadow = true;
  spin.add(tyre);

  // Rim barrel (seen through the spokes) and the dark inside.
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(rim, rim, width * 0.92, 32, 1, true), darkMat);
  barrel.rotation.z = Math.PI / 2;
  spin.add(barrel);
  const back = new THREE.Mesh(new THREE.CircleGeometry(rim, 24), darkMat);
  back.rotation.y = out > 0 ? Math.PI / 2 : -Math.PI / 2;
  back.position.x = -out * width * 0.2;
  spin.add(back);

  // Outer lip.
  const face = out * (width / 2 - 0.012);
  const lip = new THREE.Mesh(new THREE.TorusGeometry(rim - 0.008, 0.012, 8, 40), rimMat);
  lip.rotation.y = Math.PI / 2;
  lip.position.x = face;
  spin.add(lip);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(rim * 0.2, rim * 0.22, 0.05, 20), rimMat);
  hub.rotation.z = Math.PI / 2;
  hub.position.x = face - out * 0.02;
  spin.add(hub);

  const spoke = (angle: number, w: number, len: number, inner: number, twist = 0, m: THREE.Material = rimMat, depth = 0.035) => {
    const s = new THREE.Mesh(new THREE.BoxGeometry(depth, len, w), m);
    s.position.set(face - out * 0.03, 0, 0);
    const g = new THREE.Group();
    s.position.y = inner + len / 2;
    s.rotation.x = twist;
    g.add(s);
    g.rotation.x = angle;
    g.position.x = 0;
    spin.add(g);
    s.castShadow = false;
    return s;
  };

  const span = rim - rim * 0.2;
  switch (look.style) {
    case 'multi': // many thin spokes (Phantom)
      for (let i = 0; i < 14; i++) spoke((i / 14) * Math.PI * 2, 0.022, span, rim * 0.2);
      break;
    case 'split': // five split Y spokes (Z06)
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        spoke(a, 0.05, span * 0.45, rim * 0.2);
        spoke(a + 0.13, 0.03, span * 0.6, rim * 0.2 + span * 0.4, 0);
        spoke(a - 0.13, 0.03, span * 0.6, rim * 0.2 + span * 0.4, 0);
      }
      break;
    case 'twin': // five twin spokes (SVJ)
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        spoke(a + 0.09, 0.028, span, rim * 0.2);
        spoke(a - 0.09, 0.028, span, rim * 0.2);
      }
      break;
    case 'blade': // ten swept blades (Jesko)
      for (let i = 0; i < 10; i++) spoke((i / 10) * Math.PI * 2, 0.045, span, rim * 0.2, 0.5);
      break;
    case 'aero': {
      // Flat aero cover with dark slots (Roadster).
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(rim - 0.01, rim - 0.01, 0.02, 40), rimMat);
      disc.rotation.z = Math.PI / 2;
      disc.position.x = face - out * 0.025;
      spin.add(disc);
      for (let i = 0; i < 5; i++) {
        const slot = spoke((i / 5) * Math.PI * 2 + 0.3, 0.07, span * 0.42, rim * 0.48, 0.35, darkMat, 0.03);
        slot.position.x = face - out * 0.018;
      }
      break;
    }
  }

  // Brake disc (glows when hot) and caliper.
  const discMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3c, metalness: 0.85, roughness: 0.35, emissive: 0xff3300, emissiveIntensity: 0 });
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(rim * 0.82, rim * 0.82, 0.032, 28), discMat);
  disc.rotation.z = Math.PI / 2;
  disc.position.x = face - out * 0.085;
  fixed.add(disc);
  const caliperMat = mat(`cal${look.caliperColor}`, () => new THREE.MeshStandardMaterial({ color: look.caliperColor, roughness: 0.4, metalness: 0.2 }));
  const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.07, rim * 0.5, rim * 0.22), caliperMat);
  caliper.position.set(face - out * 0.07, rim * 0.55, -rim * 0.45);
  caliper.rotation.x = -0.7;
  fixed.add(caliper);

  return { spin, fixed, discMat };
}
