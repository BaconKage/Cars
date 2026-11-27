import RAPIER from '@dimforge/rapier3d-compat';

export { RAPIER };

/** Physics rate. Tyres and drivetrain run SUBSTEPS times inside each step (120 × 4 = 480 Hz). */
export const PHYSICS_HZ = 120;
export const SUBSTEPS = 4;

// Rapier interaction groups: high 16 bits = membership, low 16 bits = what it collides with.
const G_GROUND = 0x0001;
const G_CHASSIS = 0x0002;
const G_PROP = 0x0004;
const G_WHEELRAY = 0x0008;

const groups = (member: number, filter: number) => ((member << 16) | filter) >>> 0;

export const GROUPS = {
  /** Road, terrain, ramps: everything collides with it, wheel rays hit it. */
  ground: groups(G_GROUND, G_CHASSIS | G_PROP | G_WHEELRAY),
  chassis: groups(G_CHASSIS, G_GROUND | G_PROP | G_CHASSIS),
  /** Cones and other loose props: pushed by the body, ignored by wheel rays. */
  prop: groups(G_PROP, G_GROUND | G_CHASSIS | G_PROP),
  wheelRay: groups(G_WHEELRAY, G_GROUND),
};

/** Grip multiplier per ground collider (asphalt = 1). Unregistered colliders count as asphalt. */
const surfaces = new Map<number, number>();
export function setSurfaceGrip(collider: RAPIER.Collider, grip: number): void {
  surfaces.set(collider.handle, grip);
}
export function surfaceGrip(collider: RAPIER.Collider): number {
  return surfaces.get(collider.handle) ?? 1;
}

let ready: Promise<void> | null = null;
export function initPhysics(): Promise<void> {
  ready ??= RAPIER.init();
  return ready;
}

export function createWorld(): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / PHYSICS_HZ;
  return world;
}
