import type { CarLook } from '../render/look';

// Every car is described by one CarConfig. Units: SI (kg, m, N, Nm, s) unless the name says otherwise.

export type DriveLayout = 'RWD' | 'FWD' | 'AWD';
export type DiffType = 'open' | 'lsd' | 'locked';

/**
 * How a gear change feels.
 * - torqueConverter: slow, smooth, torque never fully cut (luxury automatic)
 * - dct: quick dual-clutch, near seamless
 * - singleClutch: torque fully cut, then a hard kick when the clutch bites
 * - multiClutch: near-instant, can jump straight to any gear (Koenigsegg LST)
 * - direct: single speed (electric)
 */
export type ShiftStyle = 'torqueConverter' | 'dct' | 'singleClutch' | 'multiClutch' | 'direct';

export type Category = 'Luxury' | 'Sports' | 'Super' | 'Hyper' | 'Crazy';

export interface EngineConfig {
  /** Full-throttle torque curve: [rpm, Nm]. Linear interpolation between points. */
  torqueCurve: [number, number][];
  idleRpm: number;
  redlineRpm: number;
  /** Fuel cut rpm (rev limiter). */
  limiterRpm: number;
  /** Flywheel + crank inertia, kg·m². */
  inertia: number;
  /** Engine braking torque at redline with throttle closed, Nm. */
  engineBrakeNm: number;
  /** Turbo spool time constant in seconds (0 = naturally aspirated). */
  turboLag: number;
  /** Torque fraction available with zero boost (only used when turboLag > 0). */
  turboBaseFraction: number;
  /** Electric motor: no idle, no clutch, regen on lift. */
  electric?: boolean;
  /** Number of cylinders (sound). 0 for electric. */
  cylinders: number;
}

export interface GearboxConfig {
  style: ShiftStyle;
  /** Forward ratios, 1st first. */
  ratios: number[];
  reverse: number;
  finalDrive: number;
  /** Total shift time in ms. */
  shiftTimeMs: number;
  /** Automatic mode shift points as fraction of redline at full throttle. */
  autoUpshiftFraction: number;
}

export interface DrivetrainConfig {
  layout: DriveLayout;
  /** AWD only: fraction of torque to the front axle. */
  frontSplit: number;
  diff: DiffType;
  /** LSD locking: preload torque (Nm) and torque-sensitive locking (fraction of input torque). */
  lsdPreload: number;
  lsdLock: number;
  /** AWD centre coupling locking (fraction of input torque). */
  centerLock: number;
  /** Max torque the clutch can carry, as multiple of peak engine torque. */
  clutchCapacity: number;
}

export interface SuspensionConfig {
  /** Travel from the static ride height down to full extension, m. */
  droop: number;
  /** Travel from the static ride height up to the bump stop, m. */
  bump: number;
  springF: number;
  springR: number;
  /** Damping ratio (fraction of critical), bump and rebound. */
  bumpRatio: number;
  reboundRatio: number;
  /** Anti-roll bar stiffness, N/m of left/right compression difference. */
  antiRollF: number;
  antiRollR: number;
  /** Roll centre height above ground, m. Tyre forces act here (lower = more body roll). */
  rollCenterF: number;
  rollCenterR: number;
}

export interface TireConfig {
  radiusF: number;
  radiusR: number;
  widthF: number;
  widthR: number;
  /** Peak friction coefficient. */
  mu: number;
  /** Rear axle grip multiplier (staggered setups, wider rears). */
  rearGrip: number;
  /** Extra grip when accelerating/braking vs cornering (performance tyres ≈ 1.1). */
  longGrip: number;
  /** Slip ratio at peak longitudinal grip. */
  peakSlipRatio: number;
  /** Slip angle at peak lateral grip, degrees. */
  peakSlipAngleDeg: number;
  /** Curve shape: higher = sharper drop after the peak (1.3 gentle .. 1.7 snappy). */
  shape: number;
  /** Grip loss per unit of extra load (0.1 typical). */
  loadSensitivity: number;
  /** Wheel + tyre + brake disc rotational inertia, kg·m². */
  wheelInertia: number;
  rollingResistance: number;
}

export interface BrakeConfig {
  /** Max brake torque per front wheel and per rear wheel, Nm. */
  frontNm: number;
  rearNm: number;
  handbrakeNm: number;
}

export interface AeroConfig {
  /** Drag coefficient × frontal area, m². */
  cdA: number;
  /** Lift coefficient × area, m² (positive = downforce). */
  clA: number;
  /** Fraction of downforce on the front axle. */
  balance: number;
  /** Active aero: downforce stops growing above this speed (0 = never). */
  maxDownforceKmh: number;
}

export interface SteeringConfig {
  /** Max wheel angle when parking, degrees. */
  maxLockDeg: number;
  /**
   * How far past the "grip-limit" wheel angle a full key press may go, as a multiple of the
   * tyre's peak slip angle (1 = right at the peak). Lower = calmer at speed.
   */
  lockAllowance: number;
  /** Keyboard steer speed, full lock per second (turn in). Return is twice as fast. */
  steerRate: number;
  /** Seconds for throttle to go 0 → 100 %. */
  throttleRampS: number;
}

export interface ThrusterConfig {
  /** Rocket thrust, N. */
  thrustN: number;
  /** Seconds of full thrust in a full tank. */
  burnSeconds: number;
  /** Seconds to refill from empty. */
  refillSeconds: number;
}

/** A recorded engine loop: the rpm it was recorded at and its URL (under /public). */
export type EngineSample = [rpm: number, url: string];

/** How the engine sounds. See public/worklets/engine-synth.js. */
export interface SoundConfig {
  /** Effective exhaust pipe length per bank, m: sets the pipe resonance. */
  pipes: [number, number];
  /** Muffler cutoff, Hz (lower = more muffled). */
  muffler: number;
  /** Pipe resonance strength 0..0.9, and the frequency above which the pipe damps it, Hz. */
  feedback: number;
  pipeDamping: number;
  /** Cycle-to-cycle variation of each firing (0 = machine-perfect, 0.15 = lumpy). */
  roughness: number;
  /** Afterfire on the overrun (0 = never). */
  crackle: number;
  intake: number;
  mechanical: number;
  /** Level into the output saturation, and the saturation drive. */
  level: number;
  drive: number;
  /** Output volume. */
  volume: number;
  turboWhistle?: number;
  /** Electric motors. */
  polePairs?: number;
  gearTeeth?: number;
  /** Inverter switching frequency, Hz. */
  pwm?: number;
  /**
   * Optional real recordings, looped and pitched with rpm (replaces the synthesiser when they
   * load). Several rpm points crossfade; offLoad is used when lifting off.
   */
  samples?: { onLoad: EngineSample[]; offLoad?: EngineSample[] };
  /**
   * Real recordings played by the granular engine (public/worklets/grain-engine.js), by name from
   * public/audio/engine/manifest.json. Replaces the synthesiser once loaded.
   */
  recorded?: {
    idle: string;
    pull: string;
    /** Pitch of the idle recording at the car's idle rpm (1 = as recorded). */
    idlePitch?: number;
    /** rpm the top of the pull maps to (default: redline). */
    topRpm?: number;
    /** Off-throttle muffling cutoff, Hz. */
    muffle?: number;
    /** Overall tone cutoff, Hz (lower = more refined / muffled). */
    tone?: number;
    /** Level of the recorded engine. */
    gain?: number;
  };
}

export interface BodyConfig {
  length: number;
  width: number;
  height: number;
  groundClearance: number;
  /** Front axle to front bumper, m (the rest of the length minus wheelbase is rear overhang). */
  frontOverhang: number;
  color: number;
}

export interface CarConfig {
  id: string;
  name: string;
  category: Category;
  blurb: string;
  massKg: number;
  /** Centre of gravity height above ground, m. */
  cgHeight: number;
  wheelbase: number;
  trackF: number;
  trackR: number;
  /** Static weight on the front axle, 0..1. */
  frontWeight: number;
  /** Multiplier on box-shaped inertia (mid-engine cars < 1). */
  inertiaScale: number;
  /** Electronic top speed limiter (0 = none). */
  speedLimiterKmh: number;
  engine: EngineConfig;
  gearbox: GearboxConfig;
  drivetrain: DrivetrainConfig;
  suspension: SuspensionConfig;
  tires: TireConfig;
  brakes: BrakeConfig;
  aero: AeroConfig;
  steering: SteeringConfig;
  body: BodyConfig;
  thrusters?: ThrusterConfig;
  /** How the car looks (procedural body, wheels, details, optional GLB model). */
  look?: CarLook;
  sound: SoundConfig;
  /** Real-world reference numbers we tune against. */
  targets: {
    zeroTo100: number;
    topSpeedKmh: number;
    powerHp: number;
    /** 100–0 km/h braking distance, m. */
    brake100M: number;
    /** Steady-state cornering grip, g. */
    latG: number;
  };
}
