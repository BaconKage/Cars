import * as THREE from 'three';
import { RAPIER, GROUPS, SUBSTEPS, surfaceGrip } from '../physics/world';
import type { CarConfig } from './types';
import { TireModel, type TireForces } from './Tire';
import { Engine, RAD_TO_RPM } from './Engine';
import { Gearbox, NEUTRAL, REVERSE } from './Gearbox';

const AIR_DENSITY = 1.225;
const G = 9.81;
const DEG = Math.PI / 180;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth01 = (t: number) => {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
};

/** Driver inputs after smoothing. */
export interface DriverInputs {
  throttle: number;
  brake: number;
  /** -1 (left) .. 1 (right) */
  steer: number;
  handbrake: number;
  thrust: boolean;
}

export interface Aids {
  tc: boolean;
  abs: boolean;
  esc: boolean;
  /** 0..1: steering works relative to the direction of travel and leans into slides. */
  steerAssist: number;
}

export class Wheel {
  // --- set up from config ---
  local = new THREE.Vector3();
  radius = 0.34;
  width = 0.3;
  inertia = 1.2;
  restLength = 0.3;
  travel = 0.15;
  spring = 50000;
  bumpC = 3000;
  reboundC = 5000;
  rollCenter = 0.1;
  staticLoad = 4000;
  driveWeight = 0;
  brakeMax = 0;
  gripMul = 1;

  // --- state ---
  omega = 0;
  spin = 0;
  /** Values at the previous physics step, for smooth rendering between steps. */
  prevSpin = 0;
  prevSteer = 0;
  prevSuspLength = 0.3;
  steer = 0;
  onGround = false;
  compression = 0;
  prevCompression = 0;
  suspLength = 0.3;
  load = 0;
  vx = 0;
  vy = 0;
  fx = 0;
  fy = 0;
  slipRatio = 0;
  slipAngle = 0;
  combined = 0;
  slipVel = 0;
  absFactor = 1;
  brakeTorque = 0;
  surface = 1;
  hardpoint = new THREE.Vector3();
  contact = new THREE.Vector3();
  normal = new THREE.Vector3(0, 1, 0);
  fwd = new THREE.Vector3();
  right = new THREE.Vector3();
  /** Tyre accumulators over the substeps. */
  accFx = 0;
  accFy = 0;
  mu = 1;
  /** Share of the car's mass this corner carries (for the substep velocity estimate). */
  cornerMass = 400;
  /** Contact velocity estimated inside the substeps. */
  lvx = 0;
  lvy = 0;
  accSlip = 0;
  /** Slip ratio averaged over the last physics step (smoother, used by traction control). */
  slipRatioAvg = 0;

  constructor(
    readonly index: number,
    readonly isFront: boolean,
    readonly isLeft: boolean,
    readonly tire: TireModel,
  ) {}

  get isDriven(): boolean {
    return this.driveWeight > 0;
  }
}

// Scratch objects (no allocations in the physics loop).
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _tire: TireForces = { fx: 0, fy: 0, slipRatio: 0, slipAngle: 0, combined: 0 };

export class Vehicle {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly wheels: Wheel[];
  readonly engine: Engine;
  readonly gearbox: Gearbox;
  readonly tireF: TireModel;
  readonly tireR: TireModel;

  inputs: DriverInputs = { throttle: 0, brake: 0, steer: 0, handbrake: 0, thrust: false };
  aids: Aids = { tc: true, abs: true, esc: true, steerAssist: 1 };

  // World-space state, refreshed each step.
  pos = new THREE.Vector3();
  quat = new THREE.Quaternion();
  linvel = new THREE.Vector3();
  angvel = new THREE.Vector3();
  fwd = new THREE.Vector3(0, 0, 1);
  up = new THREE.Vector3(0, 1, 0);
  right = new THREE.Vector3(-1, 0, 0);

  /** Interpolation snapshots for rendering. */
  prevPos = new THREE.Vector3();
  prevQuat = new THREE.Quaternion();

  // Telemetry
  forwardSpeed = 0;
  get speedKmh(): number {
    return Math.abs(this.forwardSpeed) * 3.6;
  }
  gLong = 0;
  gLat = 0;
  private prevLinvel = new THREE.Vector3();
  steerAngle = 0;
  clutchEngage = 0;
  clutchSlipping = false;
  tcCut = 0;
  private tcI = 0;
  escCut = 0;
  absActive = false;
  tcActive = false;
  escActive = false;
  thrusterFuel = 1;
  thrusting = false;
  private thrustCooldown = 0;
  /** Yaw rate about the car's up axis, rad/s (positive = turning left). */
  get yawRate(): number {
    return this.angvel.dot(this.up);
  }
  /** Set when a gear bites (0..1); the camera consumes it as a jolt. */
  shiftJolt = 0;
  /** Body slip angle (rad) – how sideways the car is travelling. */
  bodySlip = 0;
  /** Slip angle of the rear axle (rad): > ~6° means the rear is sliding (oversteer). */
  rearSlip = 0;
  /** Stability-control brake on one front wheel this step (Nm) and which wheel. */
  private escBrake = 0;
  private escWheel = 0;
  /** Seconds the car has been upside down / stuck on its side. */
  upsideDownTime = 0;

  // Geometry
  a = 0; // COM → front axle
  b = 0; // COM → rear axle
  private ray: RAPIER.Ray;
  private drivenRadius = 0.34;
  private staticNF = 0;
  private staticNR = 0;

  constructor(
    private world: RAPIER.World,
    public cfg: CarConfig,
    spawn: THREE.Vector3,
    yaw: number,
  ) {
    this.tireF = new TireModel(cfg.tires);
    // Rear tyres lose grip more gently past the limit: slides build progressively and are
    // easier to catch (most real road cars are set up this way).
    this.tireR = new TireModel(cfg.tires, -0.12);
    this.engine = new Engine(cfg.engine);
    this.gearbox = new Gearbox(cfg.gearbox);

    this.wheels = [
      new Wheel(0, true, true, this.tireF),
      new Wheel(1, true, false, this.tireF),
      new Wheel(2, false, true, this.tireR),
      new Wheel(3, false, false, this.tireR),
    ];

    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y + cfg.cgHeight + 0.05, spawn.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setCanSleep(false)
      .setCcdEnabled(true);
    this.body = world.createRigidBody(desc);

    const bc = cfg.body;
    const boxH = bc.height - bc.groundClearance;
    const colDesc = RAPIER.ColliderDesc.cuboid(bc.width / 2, boxH / 2, bc.length / 2)
      .setDensity(0)
      .setFriction(0.45)
      .setRestitution(0.05)
      .setCollisionGroups(GROUPS.chassis);
    this.collider = world.createCollider(colDesc, this.body);

    this.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this.applyConfig();
    this.snapshot();
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
  }

  /** (Re)derive every physical quantity from the config. Safe to call while driving (tuning panel). */
  applyConfig(): void {
    const cfg = this.cfg;
    this.tireF.refresh();
    this.tireR.refresh();
    this.engine.refresh();
    this.gearbox.refresh();

    const L = cfg.wheelbase;
    this.b = L * cfg.frontWeight;
    this.a = L - this.b;
    const m = cfg.massKg;
    this.staticNF = (m * G * cfg.frontWeight) / 2;
    this.staticNR = (m * G * (1 - cfg.frontWeight)) / 2;

    // Inertia of a box, scaled (mass concentrated between the axles → smaller).
    const bc = cfg.body;
    const s = cfg.inertiaScale;
    const ix = (m * (bc.length ** 2 + bc.height ** 2)) / 12;
    const iy = (m * (bc.length ** 2 + bc.width ** 2)) / 12;
    const iz = (m * (bc.width ** 2 + bc.height ** 2)) / 12;
    this.body.setAdditionalMassProperties(m, { x: 0, y: 0, z: 0 }, { x: ix * s, y: iy * s, z: iz * s }, { x: 0, y: 0, z: 0, w: 1 }, true);

    // Chassis box: from ground clearance to roof, bumper to bumper.
    const boxH = bc.height - bc.groundClearance;
    const boxY = bc.groundClearance + boxH / 2 - cfg.cgHeight;
    const zFront = this.a + bc.frontOverhang;
    this.collider.setTranslationWrtParent({ x: 0, y: boxY, z: zFront - bc.length / 2 });

    const sus = cfg.suspension;
    const t = cfg.tires;
    const dl = cfg.drivetrain;
    for (const w of this.wheels) {
      const front = w.isFront;
      const k = front ? sus.springF : sus.springR;
      const staticN = front ? this.staticNF : this.staticNR;
      w.radius = front ? t.radiusF : t.radiusR;
      w.width = front ? t.widthF : t.widthR;
      w.inertia = t.wheelInertia;
      // Spring free length = static compression + droop, so the car always sits at cgHeight.
      const staticComp = staticN / k;
      w.restLength = staticComp + sus.droop;
      w.travel = staticComp + sus.bump;
      w.spring = k;
      w.staticLoad = staticN;
      const cornerMass = staticN / G;
      w.cornerMass = cornerMass;
      const crit = 2 * Math.sqrt(k * cornerMass);
      w.bumpC = sus.bumpRatio * crit;
      w.reboundC = sus.reboundRatio * crit;
      w.rollCenter = front ? sus.rollCenterF : sus.rollCenterR;
      w.brakeMax = front ? cfg.brakes.frontNm : cfg.brakes.rearNm;
      w.gripMul = front ? 1 : t.rearGrip;

      // Place the hardpoint so the car sits at exactly cgHeight when at rest.
      const hpY = w.restLength - staticComp + w.radius - cfg.cgHeight;
      const track = front ? cfg.trackF : cfg.trackR;
      w.local.set(w.isLeft ? track / 2 : -track / 2, hpY, front ? this.a : -this.b);

      // Drivetrain weights: share of the input torque each wheel receives.
      let dw = 0;
      if (dl.layout === 'RWD') dw = front ? 0 : 0.5;
      else if (dl.layout === 'FWD') dw = front ? 0.5 : 0;
      else dw = front ? dl.frontSplit / 2 : (1 - dl.frontSplit) / 2;
      w.driveWeight = dw;
    }
    this.drivenRadius = cfg.drivetrain.layout === 'FWD' ? t.radiusF : t.radiusR;
  }

  /** Copy the Rapier body state into three.js vectors. */
  private snapshot(): void {
    const t = this.body.translation();
    this.pos.set(t.x, t.y, t.z);
    const r = this.body.rotation();
    this.quat.set(r.x, r.y, r.z, r.w);
    const lv = this.body.linvel();
    this.linvel.set(lv.x, lv.y, lv.z);
    const av = this.body.angvel();
    this.angvel.set(av.x, av.y, av.z);
    this.fwd.set(0, 0, 1).applyQuaternion(this.quat);
    this.up.set(0, 1, 0).applyQuaternion(this.quat);
    this.right.set(-1, 0, 0).applyQuaternion(this.quat);
  }

  /** Call before world.step(). */
  beforeStep(): void {
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    for (const w of this.wheels) {
      w.prevSpin = w.spin;
      w.prevSteer = w.steer;
      w.prevSuspLength = w.suspLength;
    }
  }

  /** Call after world.step() to read the new body state. */
  afterStep(): void {
    this.snapshot();
  }

  /** rpm the engine would have in a gear at the current road speed. */
  speedRpm(gear: number): number {
    return (Math.abs(this.forwardSpeed) / this.drivenRadius) * Math.abs(this.gearbox.ratioFor(gear)) * RAD_TO_RPM;
  }

  /** Manual gear change request: +1 up, -1 down. Refuses shifts that would over-rev. */
  requestShift(dir: 1 | -1): boolean {
    const gb = this.gearbox;
    if (gb.isDirect) return false;
    const target = gb.targetGear + dir;
    const refuse = () => {
      gb.refusedFlash = 0.35;
      return false;
    };
    if (target > gb.numGears || target < REVERSE) return refuse();
    if (dir < 0 && target >= 1 && this.speedRpm(target) > this.cfg.engine.redlineRpm * 1.0) return refuse();
    if (target === REVERSE && this.forwardSpeed > 1.5) return refuse();
    if (target >= 1 && gb.targetGear <= NEUTRAL && this.forwardSpeed < -1.5) return refuse();
    return gb.shiftTo(target);
  }

  /** Instantly select a gear (auto box at standstill: D ↔ R). */
  selectGear(g: number): void {
    this.gearbox.setGear(g);
  }

  /** Put the car back on its wheels where it is, facing the same way. */
  reset(at?: THREE.Vector3, yaw?: number): void {
    const p = at ?? this.pos;
    const heading = yaw ?? Math.atan2(this.fwd.x, this.fwd.z);
    _q.setFromAxisAngle(_v1.set(0, 1, 0), heading);
    this.body.setTranslation({ x: p.x, y: p.y + (at ? this.cfg.cgHeight + 0.05 : 1.2), z: p.z }, true);
    this.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of this.wheels) {
      w.omega = 0;
      w.prevCompression = 0;
      w.onGround = false;
    }
    if (!this.gearbox.isDirect) this.gearbox.setGear(1);
    this.engine.omega = this.cfg.engine.electric ? 0 : this.cfg.engine.idleRpm * (Math.PI / 30);
    this.upsideDownTime = 0;
    this.snapshot();
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    this.prevLinvel.set(0, 0, 0);
  }

  // ------------------------------------------------------------------------------------------
  // Main physics step
  // ------------------------------------------------------------------------------------------

  step(dt: number): void {
    const cfg = this.cfg;
    const inp = this.inputs;
    this.forwardSpeed = this.linvel.dot(this.fwd);

    this.updateSteering();
    this.updateSuspension(dt);
    this.updateAssists(dt);
    this.updateAutoGearbox();
    this.gearbox.update(dt);

    // --- throttle the engine actually sees ---
    const gb = this.gearbox;
    let thr = inp.throttle;
    thr *= gb.throttleScale();
    thr *= 1 - this.escCut;
    if (cfg.speedLimiterKmh > 0) thr *= clamp(1 - (this.speedKmh - cfg.speedLimiterKmh) / 4, 0, 1);
    // Reverse is limited to a sensible speed.
    if (gb.gear === REVERSE) thr *= clamp(1 - (this.speedKmh - 35) / 4, 0, 1);
    if (cfg.engine.electric && inp.handbrake > 0.3) thr = 0;
    if (gb.wantsBlip) {
      // Rev-matching blip: bring the engine up to the rpm of the lower gear.
      thr = this.engine.rpm < this.speedRpm(gb.to) * 1.03 ? 1 : 0;
    }

    // --- brake torque per wheel ---
    let brake = inp.brake;
    // Hill hold: stop rolling when the driver is off the pedals at a standstill.
    if (Math.abs(this.forwardSpeed) < 0.4 && inp.throttle < 0.02 && !this.thrusting) brake = Math.max(brake, 0.35);

    // --- clutch capacity (auto clutch + shift profile) ---
    const eng = this.engine;
    const ecfg = cfg.engine;
    const ratio = gb.ratio;

    // Traction control, part 1 (feedforward, like launch control): never send the driven tyres
    // more torque than they can put down. Part 2 (updateAssists) trims around it on measured slip.
    let tcLimit = Infinity; // engine-side Nm
    if (this.aids.tc && ratio !== 0) {
      let force = 0;
      let grounded = false;
      for (const w of this.wheels) {
        if (!w.isDriven || !w.onGround) continue;
        force += w.mu * w.load * cfg.tires.longGrip;
        grounded = true;
      }
      if (grounded) {
        const r = this.drivenRadius;
        // Torque for the tyres plus what the engine's own flywheel soaks up while accelerating.
        const accel = force / cfg.massKg;
        tcLimit = (force * r * 1.15) / Math.abs(ratio) + ecfg.inertia * Math.abs(ratio) * (accel / r);
      }
    }
    const tcThrottle = Math.min(1, tcLimit / Math.max(1, eng.availableTorque()));

    let capacity = 0;
    if (ecfg.electric) {
      capacity = 1e9;
      this.clutchEngage = 1;
      thr = Math.min(thr, tcThrottle) * (1 - this.tcCut);
    } else if (gb.gear !== NEUTRAL) {
      const idle = ecfg.idleRpm;
      const maxCap = cfg.drivetrain.clutchCapacity * eng.peakTorque;
      // Road speed (not wheel speed) decides when the clutch must be in, so wheelspin can't
      // slam it shut and feed more spin.
      const roadRpm = this.speedRpm(gb.gear);
      // Pulling away: the clutch slips to hold the engine near its torque peak (more throttle =
      // higher revs), then closes once road speed catches up – how launch control works.
      const launchRpm = lerp(idle * 1.4, Math.min(eng.peakTorqueRpm, ecfg.redlineRpm * 0.8), inp.throttle);
      const pulling = inp.throttle > 0.05 && inp.handbrake < 0.3;
      const launching =
        pulling &&
        ((gb.gear === 1 && roadRpm < launchRpm) || // launch in 1st
          roadRpm < idle * 1.5); // or creeping off in any gear (2nd-gear starts, reverse)
      if (launching) {
        const targetRpm = gb.gear === 1 ? launchRpm + 0.3 * roadRpm : idle * 1.6;
        const hold = (ecfg.inertia / 0.08) * (eng.omega - (targetRpm * Math.PI) / 30);
        capacity = clamp(eng.availableTorque() * thr + hold, 0, maxCap);
        this.clutchEngage = capacity / maxCap;
        capacity *= gb.clutchScale();
        // Traction control trims the clutch while it slips.
        capacity = Math.min(capacity, tcLimit) * (1 - this.tcCut);
      } else {
        let target = clamp((roadRpm - idle * 0.85) / (idle * 0.35), 0, 1);
        if (inp.handbrake > 0.3) target = 0;
        // The clutch closes progressively (never dumped) and opens instantly.
        this.clutchEngage = target < this.clutchEngage ? target : Math.min(target, this.clutchEngage + dt * 3);
        capacity = this.clutchEngage * gb.clutchScale() * maxCap;
        if (this.clutchSlipping) capacity = Math.min(capacity, tcLimit) * (1 - this.tcCut);
        thr = Math.min(thr, tcThrottle) * (1 - this.tcCut);
      }
    } else {
      this.clutchEngage = 0;
    }

    const rearBrakeScale = 1 - 0.4 * clamp(Math.abs(this.gLat) / 1.0, 0, 1);

    // --- substeps: tyres, wheels, engine, clutch, differentials at 480 Hz ---
    const h = dt / SUBSTEPS;
    const Ie = ecfg.inertia;
    const dcfg = cfg.drivetrain;
    for (const w of this.wheels) {
      w.accFx = 0;
      w.accFy = 0;
      w.accSlip = 0;
      w.lvx = w.vx;
      w.lvy = w.vy;
    }
    let absAny = false;
    let slipping = false;

    for (let s = 0; s < SUBSTEPS; s++) {
      // Engine
      eng.update(thr, h);
      const te = eng.torque(thr);
      eng.omega += (te / Ie) * h;
      if (eng.omega < 0) eng.omega = 0;

      // Clutch: an impulse that tries to make engine speed = driveshaft speed, limited by capacity.
      // The wheel side of it is fed into the tyre update below, so the tyre can resist it in the
      // same (implicit) step – applying it separately makes the wheel speed jitter.
      let J = 0;
      let tIn = 0;
      if (ratio !== 0 && capacity > 0) {
        let wIn = 0;
        let invIin = 0;
        for (const w of this.wheels) {
          if (w.driveWeight === 0) continue;
          wIn += w.driveWeight * w.omega;
          invIin += (w.driveWeight * w.driveWeight) / w.inertia;
        }
        const slip = eng.omega - ratio * wIn;
        const k = 1 / Ie + ratio * ratio * invIin;
        J = slip / k;
        const jMax = capacity * h;
        if (J > jMax) {
          J = jMax;
          slipping = true;
        } else if (J < -jMax) {
          J = -jMax;
          slipping = true;
        }
        eng.omega -= J / Ie;
        tIn = Math.abs((J / h) * ratio);
      }

      // Tyres + wheel spin. Semi-implicit: drive and brake torque go through the same update as
      // the stiff tyre force, so the wheel can't oscillate or overshoot.
      for (const w of this.wheels) {
        let fx = 0;
        let fy = 0;
        const drive = J * ratio * w.driveWeight; // angular impulse from the engine this substep
        const onGround = w.onGround && w.load > 0;
        let dF = 0;
        if (onGround) {
          const mu = w.mu;
          w.tire.compute(w.lvx, w.lvy, w.omega, w.radius, w.load, mu, _tire);
          fx = _tire.fx;
          fy = _tire.fy;
          w.slipRatio = _tire.slipRatio;
          w.slipAngle = _tire.slipAngle;
          w.combined = _tire.combined;
          // Stiffness dFx/dω. Past the grip peak the tangent goes flat or negative, so also take
          // the secant (force / slip speed), which stays positive: a sliding wheel can still spin
          // up or lock, it just can't overshoot.
          const eps = 0.05;
          dF = (w.tire.fxOnly(w.lvx, w.lvy, w.omega + eps, w.radius, w.load, mu) - fx) / eps;
          const slipV = w.omega * w.radius - w.lvx;
          if (Math.abs(slipV) > 1e-3) dF = Math.max(dF, (fx * w.radius) / slipV);
          if (dF < 0) dF = 0;
        } else {
          w.slipRatio = 0;
          w.slipAngle = 0;
          w.combined = 0;
        }

        // Brake torque (with ABS) + rolling resistance.
        let tb = brake * w.brakeMax;
        // Cornering brake control / EBD: ease the rear brakes while the car is cornering, so
        // braking into a turn doesn't swing the tail out.
        if (!w.isFront && this.aids.esc) tb *= rearBrakeScale;
        if (this.aids.abs && tb > 0 && onGround) {
          // ABS holds each tyre's braking slip at its grip peak. The rears are held below the
          // peak (EBD) so they keep sideways grip and the car stays straight under braking.
          const lock = -(w.slipRatio * Math.sign(w.vx)) / cfg.tires.peakSlipRatio;
          const target = w.isFront ? 1.0 : 0.7;
          if (Math.abs(w.vx) > 1.5 && lock > target) {
            w.absFactor = Math.max(0.2, w.absFactor - h * 30 * (lock - target + 0.05));
          } else if (lock < target * 0.85) {
            w.absFactor = Math.min(1, w.absFactor + h * 8);
          }
          tb *= w.absFactor;
          if (w.absFactor < 0.95) absAny = true;
        } else {
          w.absFactor = 1;
        }
        if (!w.isFront) tb += inp.handbrake * cfg.brakes.handbrakeNm;
        else if (w.index === this.escWheel) tb += this.escBrake;
        tb += cfg.tires.rollingResistance * w.load * w.radius;
        w.brakeTorque = tb;

        const denom = w.inertia + h * w.radius * dF;
        let omegaNew = w.omega + (drive - fx * w.radius * h) / denom;
        // Brakes oppose rotation but can never reverse it.
        const dB = (tb * h) / denom;
        if (Math.abs(omegaNew) <= dB) omegaNew = 0;
        else omegaNew -= Math.sign(omegaNew) * dB;

        if (onGround) {
          fx += dF * (omegaNew - w.omega); // force consistent with the implicit update
          // The chassis only moves once per physics step; estimate how this corner's contact
          // velocity responds within the step so stiff low-speed grip can't overshoot.
          w.lvx += (fx / w.cornerMass) * h;
          w.lvy += (fy / w.cornerMass) * h;
        }
        w.omega = omegaNew;
        w.accFx += fx;
        w.accFy += fy;
        w.accSlip += w.slipRatio;
      }

      // Differentials: limited-slip / locked transfer torque from the faster wheel to the slower.
      if (dcfg.layout !== 'FWD') this.lockAxle(this.wheels[2], this.wheels[3], tIn * (dcfg.layout === 'AWD' ? 1 - dcfg.frontSplit : 1), h);
      if (dcfg.layout !== 'RWD') this.lockAxle(this.wheels[0], this.wheels[1], tIn * (dcfg.layout === 'AWD' ? dcfg.frontSplit : 1), h);
      if (dcfg.layout === 'AWD') {
        // Centre coupling: pulls front and rear axle ground speeds together (radii can differ).
        const [fl, fr, rl, rr] = this.wheels;
        const rF = fl.radius;
        const rR = rl.radius;
        const uF = ((fl.omega + fr.omega) / 2) * rF;
        const uR = ((rl.omega + rr.omega) / 2) * rR;
        const iF = fl.inertia + fr.inertia;
        const iR = rl.inertia + rr.inertia;
        // The front axle runs a wider arc than the rear when the wheels are steered.
        const arc = 1 / Math.max(0.5, Math.cos(this.steerAngle));
        let J = (uF - uR * arc) / ((rF * rF) / iF + (rR * rR) / iR);
        const cap = ((150 + dcfg.centerLock * tIn) * h) / rR;
        J = clamp(J, -cap, cap);
        fl.omega -= (J * rF) / 2 / fl.inertia;
        fr.omega -= (J * rF) / 2 / fr.inertia;
        rl.omega += (J * rR) / 2 / rl.inertia;
        rr.omega += (J * rR) / 2 / rr.inertia;
      }
    }
    this.absActive = absAny;
    this.clutchSlipping = slipping;

    // --- apply forces to the chassis ---
    const body = this.body;
    const inv = 1 / SUBSTEPS;
    for (const w of this.wheels) {
      w.fx = w.accFx * inv;
      w.fy = w.accFy * inv;
      w.slipRatioAvg = w.accSlip * inv;
      w.spin += w.omega * dt;
      if (w.spin > 1e4 || w.spin < -1e4) {
        const wrap = w.spin - (w.spin % (Math.PI * 2));
        w.spin -= wrap;
        w.prevSpin -= wrap;
      }
      if (!w.onGround) continue;
      // Suspension along the strut.
      _v1.copy(this.up).multiplyScalar(w.load * dt);
      body.applyImpulseAtPoint(_v1, w.hardpoint, true);
      // Tyre forces in the contact plane, acting at the roll centre height.
      _v2.copy(w.fwd).multiplyScalar(w.fx * dt).addScaledVector(w.right, w.fy * dt);
      _v3.copy(w.contact).addScaledVector(this.up, w.rollCenter);
      body.applyImpulseAtPoint(_v2, _v3, true);
      w.slipVel = Math.hypot(w.omega * w.radius - w.vx, w.vy);
    }

    // Aerodynamics: drag at the centre of mass, downforce split between the axles.
    const v2 = this.linvel.lengthSq();
    if (v2 > 0.01) {
      const drag = 0.5 * AIR_DENSITY * cfg.aero.cdA * Math.sqrt(v2);
      _v1.copy(this.linvel).multiplyScalar(-drag * dt);
      body.applyImpulse(_v1, true);
      let vf = Math.abs(this.forwardSpeed);
      if (cfg.aero.maxDownforceKmh > 0) vf = Math.min(vf, cfg.aero.maxDownforceKmh / 3.6);
      const down = 0.5 * AIR_DENSITY * cfg.aero.clA * vf * vf;
      if (down > 0) {
        _v1.copy(this.up).multiplyScalar(-down * cfg.aero.balance * dt);
        _v2.copy(this.pos).addScaledVector(this.fwd, this.a);
        body.applyImpulseAtPoint(_v1, _v2, true);
        _v1.copy(this.up).multiplyScalar(-down * (1 - cfg.aero.balance) * dt);
        _v2.copy(this.pos).addScaledVector(this.fwd, -this.b);
        body.applyImpulseAtPoint(_v1, _v2, true);
      }
    }

    // Rocket thrusters (Roadster).
    this.thrusting = false;
    const th = cfg.thrusters;
    if (th) {
      if (inp.thrust && this.thrusterFuel > 0) {
        this.thrusting = true;
        this.thrusterFuel = Math.max(0, this.thrusterFuel - dt / th.burnSeconds);
        this.thrustCooldown = 1.0;
        _v1.copy(this.fwd).multiplyScalar(th.thrustN * dt);
        body.applyImpulse(_v1, true);
      } else {
        if (this.thrustCooldown > 0) this.thrustCooldown -= dt;
        else this.thrusterFuel = Math.min(1, this.thrusterFuel + dt / th.refillSeconds);
      }
    }

    // Shift feel for the camera: how hard this gearbox kicks when the next gear bites.
    if (gb.engaged) {
      const kick = { torqueConverter: 0, dct: 0.25, singleClutch: 1, multiClutch: 0.15, direct: 0 }[cfg.gearbox.style];
      this.shiftJolt = Math.max(this.shiftJolt, kick * Math.min(1, inp.throttle * 1.2));
    }
    // Single-clutch shift kick: a short shove as the next gear bites.
    if (gb.kick > 0) {
      _v1.copy(this.fwd).multiplyScalar(cfg.massKg * 0.09);
      body.applyImpulse(_v1, true);
    }

    // g-forces (smoothed) for HUD / telemetry / camera.
    _v1.copy(this.linvel).sub(this.prevLinvel).divideScalar(dt);
    this.prevLinvel.copy(this.linvel);
    const kG = 1 - Math.exp(-dt * 12);
    this.gLong += (_v1.dot(this.fwd) / G - this.gLong) * kG;
    this.gLat += (_v1.dot(this.right) / G - this.gLat) * kG;

    const sp = this.linvel.length();
    this.bodySlip = sp > 3 ? Math.atan2(this.linvel.dot(this.right), Math.abs(this.forwardSpeed)) : 0;

    if (this.up.y < 0.3) this.upsideDownTime += dt;
    else this.upsideDownTime = 0;
  }

  /** Limited-slip / locked axle: move ω towards each other within the locking capacity. */
  private lockAxle(l: Wheel, r: Wheel, axleTorque: number, h: number): void {
    const d = this.cfg.drivetrain;
    if (d.diff === 'open' || (!l.isDriven && !r.isDriven)) return;
    const cap = d.diff === 'locked' ? 1e9 : (d.lsdPreload + d.lsdLock * axleTorque) * h;
    // In a turn the outside wheel must turn faster than the inside one. The diff only resists
    // the difference beyond that (otherwise the wheels scrub and the car bogs in tight turns).
    const track = Math.abs(l.local.x - r.local.x);
    const expected = (-this.yawRate * track) / l.radius;
    let J = (l.omega - r.omega - expected) / (1 / l.inertia + 1 / r.inertia);
    J = clamp(J, -cap, cap);
    l.omega -= J / l.inertia;
    r.omega += J / r.inertia;
  }

  // ------------------------------------------------------------------------------------------

  private updateSteering(): void {
    const cfg = this.cfg;
    const sc = cfg.steering;
    const v = Math.abs(this.forwardSpeed);
    const kmh = v * 3.6;
    const maxLock = sc.maxLockDeg;

    // Speed-sensitive lock: the wheel angle needed to corner at the grip limit at this speed
    // (wheelbase / radius) plus the tyre's peak slip angle. Full lock when parking, ~5° at
    // 250 km/h – so a full key press is "turn as hard as the tyres allow", not "spin".
    const peak = cfg.tires.peakSlipAngleDeg;
    const kinematic = Math.atan((cfg.wheelbase * cfg.tires.mu * G) / Math.max(v * v, 1)) / DEG;
    const allowance = peak * sc.lockAllowance * lerp(1.1, 0.7, clamp((kmh - 80) / 220, 0, 1));
    const lock = Math.min(maxLock, kinematic + allowance);

    // Countersteer help: once the REAR is sliding, the front wheels lean towards the direction
    // the front axle is travelling (like a real car's caster pulling the wheel into the slide).
    // With no input that holds a drift; steering against the slide straightens the car.
    _v1.copy(this.fwd).multiplyScalar(-this.b);
    _v2.copy(this.angvel).cross(_v1).add(this.linvel);
    const vrx = _v2.dot(this.fwd);
    const betaR = Math.atan2(_v2.dot(this.right), Math.max(Math.abs(vrx), 0.1));
    _v1.copy(this.fwd).multiplyScalar(this.a);
    _v2.copy(this.angvel).cross(_v1).add(this.linvel);
    const vfx = _v2.dot(this.fwd);
    const betaF = clamp(Math.atan2(_v2.dot(this.right), Math.max(vfx, 0.1)), -maxLock * DEG, maxLock * DEG);
    this.rearSlip = betaR;
    const sliding = smooth01((Math.abs(betaR) / DEG - 2) / 6);
    const w = this.aids.steerAssist * sliding * clamp((vfx - 3) / 5, 0, 1);

    // Steer a bit past the slide direction (betaR term) so the front pulls the car straight
    // again instead of holding the drift – like the stability steering in arcade-sim games.
    let delta = w * (betaF + 0.5 * betaR) + this.inputs.steer * lock * DEG;
    delta = clamp(delta, -maxLock * DEG, maxLock * DEG);
    this.steerAngle = delta;

    // Ackermann: the inside wheel turns tighter.
    const [fl, fr, rl, rr] = this.wheels;
    rl.steer = rr.steer = 0;
    if (Math.abs(delta) < 1e-4) {
      fl.steer = fr.steer = delta;
      return;
    }
    const L = this.cfg.wheelbase;
    const R = L / Math.tan(Math.abs(delta));
    const half = this.cfg.trackF / 2;
    const inner = Math.atan(L / Math.max(0.5, R - half));
    const outer = Math.atan(L / (R + half));
    const sgn = Math.sign(delta);
    // Steering right (delta > 0): the right wheel is the inside one.
    fr.steer = sgn * (sgn > 0 ? inner : outer);
    fl.steer = sgn * (sgn > 0 ? outer : inner);
  }

  private updateSuspension(dt: number): void {
    const sus = this.cfg.suspension;
    const tc = this.cfg.tires;
    for (const w of this.wheels) {
      w.hardpoint.copy(w.local).applyQuaternion(this.quat).add(this.pos);
      const o = this.ray.origin;
      o.x = w.hardpoint.x;
      o.y = w.hardpoint.y;
      o.z = w.hardpoint.z;
      const d = this.ray.dir;
      d.x = -this.up.x;
      d.y = -this.up.y;
      d.z = -this.up.z;
      const maxDist = w.restLength + w.radius;
      const hit = this.world.castRayAndGetNormal(this.ray, maxDist, true, undefined, GROUPS.wheelRay, undefined, this.body);
      if (!hit) {
        w.onGround = false;
        w.compression = 0;
        w.prevCompression = 0;
        w.suspLength = w.restLength;
        w.load = 0;
        continue;
      }
      const dist = hit.timeOfImpact;
      const minLen = w.restLength - w.travel;
      let len = dist - w.radius;
      let bump = 0;
      if (len < minLen) {
        bump = (minLen - len) * w.spring * 8;
        len = minLen;
      }
      const comp = w.restLength - len;
      const compVel = w.onGround ? (comp - w.prevCompression) / dt : 0;
      w.prevCompression = comp;
      w.compression = comp;
      w.suspLength = len;
      w.onGround = true;
      w.surface = surfaceGrip(hit.collider);
      w.contact.copy(w.hardpoint).addScaledVector(this.up, -dist);
      w.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
      const damper = compVel * (compVel > 0 ? w.bumpC : w.reboundC);
      w.load = w.spring * comp + damper + bump;
    }

    // Anti-roll bars push down the extended side and lift the compressed side.
    const [fl, fr, rl, rr] = this.wheels;
    const arbF = sus.antiRollF * (fl.compression - fr.compression);
    const arbR = sus.antiRollR * (rl.compression - rr.compression);
    if (fl.onGround) fl.load += arbF;
    if (fr.onGround) fr.load -= arbF;
    if (rl.onGround) rl.load += arbR;
    if (rr.onGround) rr.load -= arbR;

    for (const w of this.wheels) {
      if (!w.onGround) continue;
      if (w.load < 0) w.load = 0;
      // Contact frame: wheel heading projected on the ground.
      _q.setFromAxisAngle(_v1.set(0, 1, 0), -w.steer);
      w.fwd.set(0, 0, 1).applyQuaternion(_q).applyQuaternion(this.quat);
      w.fwd.addScaledVector(w.normal, -w.fwd.dot(w.normal)).normalize();
      w.right.crossVectors(w.fwd, w.normal);
      // Contact patch velocity.
      _v1.copy(w.contact).sub(this.pos);
      _v2.copy(this.angvel).cross(_v1).add(this.linvel);
      w.vx = _v2.dot(w.fwd);
      w.vy = _v2.dot(w.right);
      // Grip: load sensitivity (each extra kg adds less grip), surface and axle multipliers.
      const ls = clamp(1 - tc.loadSensitivity * (w.load / w.staticLoad - 1), 0.7, 1.15);
      w.mu = tc.mu * w.gripMul * ls * w.surface;
    }
  }

  private updateAssists(dt: number): void {
    const peak = this.cfg.tires.peakSlipRatio;
    // Traction control: cut torque when a driven tyre spins past its peak.
    // Wheelspin = the driven tyres' average slip (inside/outside differences in a turn cancel),
    // or one tyre spinning wildly. Tiny slip speeds at a crawl are not wheelspin.
    let sum = 0;
    let count = 0;
    let worst = 0;
    const dir = Math.abs(this.forwardSpeed) > 0.5 ? Math.sign(this.forwardSpeed) : Math.sign(this.gearbox.ratio) || 1;
    for (const w of this.wheels) {
      if (!w.isDriven || !w.onGround) continue;
      const slipV = (w.omega * w.radius - w.vx) * dir;
      const s = slipV > 0.5 ? (w.slipRatioAvg * dir) / peak : 0;
      sum += s;
      count++;
      worst = Math.max(worst, s);
    }
    const maxSpin = Math.max(count ? sum / count : 0, worst / 2.2);
    if (this.aids.tc) {
      // PI controller: holds driven-tyre slip right at the grip peak.
      const e = maxSpin - 1.0;
      this.tcI = clamp(this.tcI + e * dt * (e > 0 ? 3 : 4), 0, 0.9);
      this.tcCut = clamp(this.tcI + 0.3 * Math.max(0, e), 0, 0.95);
    } else {
      this.tcCut = 0;
      this.tcI = 0;
    }
    this.tcActive = this.tcCut > 0.05;

    // Stability control: when the rear steps out, ease off the power and brake the outside
    // front wheel, which pulls the nose back out of the spin.
    const slideDeg = Math.abs(this.rearSlip) / DEG;
    if (this.aids.esc && this.speedKmh > 15 && this.forwardSpeed > 0) {
      const target = clamp((slideDeg - 4.5) / 7, 0, 0.9);
      const rate = target > this.escCut ? 25 : 4;
      this.escCut += (target - this.escCut) * (1 - Math.exp(-rate * dt));
      this.escBrake = clamp((slideDeg - 4) / 6, 0, 1) * this.cfg.brakes.frontNm * 0.8;
      // Turning right = negative yaw rate about +Y: brake the left front, and vice-versa.
      this.escWheel = this.angvel.dot(this.up) < 0 ? 0 : 1;
    } else {
      this.escCut = 0;
      this.escBrake = 0;
    }
    this.escActive = this.escCut > 0.05 || this.escBrake > 50;
  }

  private updateAutoGearbox(): void {
    const gb = this.gearbox;
    if (gb.manual || gb.isDirect || gb.shifting) return;
    const e = this.cfg.engine;
    const g = gb.gear;
    if (g === NEUTRAL) {
      gb.setGear(1);
      return;
    }
    if (g < 1) return;
    const minGap = this.cfg.gearbox.style === 'torqueConverter' ? 0.6 : 0.35;
    if (gb.timeSinceShift < minGap) return;
    const thr = this.inputs.throttle;
    const idle = e.idleRpm;
    const red = e.redlineRpm;
    const rpmSpeed = this.speedRpm(g);
    const rpmUp = Math.max(rpmSpeed, this.clutchEngage > 0.99 && !this.clutchSlipping ? this.engine.rpm : 0);
    const upRpm = lerp(idle + 0.32 * (red - idle), red * this.cfg.gearbox.autoUpshiftFraction, smooth01(thr));
    if (g < gb.numGears && rpmUp > upRpm && this.forwardSpeed > 1) {
      gb.shiftTo(g + 1);
      return;
    }
    if (g > 1) {
      const lower = this.speedRpm(g - 1);
      const downRpm = lerp(idle * 1.5, red * 0.5, thr);
      const braking = this.inputs.brake > 0.3 && lower < red * 0.7;
      if ((rpmSpeed < downRpm || braking) && lower < red * 0.85) {
        let target = g - 1;
        // Koenigsegg LST: a kickdown goes straight to the best gear in one shift (7 → 4).
        if (this.cfg.gearbox.style === 'multiClutch' && thr > 0.85) {
          while (target > 1 && this.speedRpm(target - 1) < red * 0.8) target--;
        }
        gb.shiftTo(target);
      }
    }
  }

  // ------------------------------------------------------------------------------------------

  /** Interpolated transform for rendering. */
  interpolate(alpha: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    outPos.lerpVectors(this.prevPos, this.pos, alpha);
    outQuat.slerpQuaternions(this.prevQuat, this.quat, alpha);
  }

  dispose(): void {
    this.world.removeRigidBody(this.body);
  }
}
