import * as THREE from 'three';
import {
  BuildingCollider,
  ColliderTag,
  CylinderCollider,
  DynamicBoxCollider,
  RampSupportResult,
  SpatialColliderGrid,
  StuntRamp,
  WATER_LEVEL,
  evaluateRampSupport,
  getTerrainHeight,
  getTerrainNormal,
  resolveRampSolidWalls,
} from '../world/Terrain';
import { BuiltVehicleMesh, VEHICLE_SPECS, VehiclePresetId, VehicleSpec } from './CarBuilder';

export interface VehicleInput {
  throttle: number; // -1..1
  steer: number;    // -1..1 (+1 = left)
  brake: boolean;
  handbrake: boolean;
  nitro: boolean;
}

export interface VehicleCollisionEvent {
  point: THREE.Vector3;
  closingSpeed: number; // m/s
  damageToB: number;
  damageToA: number;
  callout: string;
}

// Module-level zero-allocation scratch objects for 60+ FPS physics
const _normal = new THREE.Vector3();
const _hillNorm = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _pitchVec = new THREE.Vector3();
const _rollVec = new THREE.Vector3();
const _targetQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _slopeQuat = new THREE.Quaternion();
const _hitPos = new THREE.Vector3();
const _queryBoxes: BuildingCollider[] = [];
const _queryCyls: CylinderCollider[] = [];
const _rampRes: RampSupportResult = {
  onRamp: false,
  deckY: 0,
  ramp: null,
  slopeRatio: 0,
  u: 0,
  normalX: 0,
  normalY: 1,
  normalZ: 0,
};
const _wheelRampRes: RampSupportResult = {
  onRamp: false,
  deckY: 0,
  ramp: null,
  slopeRatio: 0,
  u: 0,
  normalX: 0,
  normalY: 1,
  normalZ: 0,
};

/**
 * Midtown Madness 2-inspired arcade-sim vehicle physics body with:
 * - Directional stunt ramp climbing & geometric tangent Big Air launches (zero sky-launch bugs!)
 * - Solid ramp back/side wall collisions + full-city O(1) spatial grid (boxes, tree/pillar cylinders, moving Cable Cars)
 * - 4-point wheel terrain pitch/roll sampling + spring-damper landing rebound suspension
 * - Progressive speed-sensitive steering, handbrake powerslides, nitro boost, and Hollywood ramming spinouts
 */
export class Vehicle {
  public readonly spec: VehicleSpec;
  public readonly visual: BuiltVehicleMesh;

  public pos = new THREE.Vector3();
  public vel = new THREE.Vector3();
  public yaw = 0; // radians, 0 faces +Z
  public yawVel = 0;

  public grounded = true;
  public steerAngle = 0;
  public wheelSpin = 0;
  public rearWheelSpin = 0;
  public slipAmount = 0; // 0..1 lateral drift slip for tire screech & smoke
  public speedMps = 0;
  public forwardSpeed = 0;

  // Authentic Drift / Handbrake state
  public handbrakeActive = false;
  public isDrifting = false;
  public driftAngleDeg = 0; // signed slip angle between nose and world travel velocity
  public driftScore = 0;
  public lastCompletedDriftScore = 0;
  private driftBlend = 0; // 0 = full grip, 1 = full powerslide
  private driftExitTimer = 0;

  public hp: number;
  public nitro = 100; // 0..100
  public gear = 1;
  public rpm = 0.15; // 0..1
  public inWater = false;

  // Directional ramp & hill-crest tracking (kills vertical discontinuity spikes forever!)
  private activeRamp: StuntRamp | null = null;
  private activeRampU = 0;
  private rampLaunchVelY = 0;
  private prevHillVy = 0;

  // Suspension visual state (pitch, roll + crisp vertical heave rebound on landings!)
  private pitchSpring = 0;
  private rollSpring = 0;
  private heaveOffset = 0;
  private heaveVel = 0;
  private visualQuat = new THREE.Quaternion();
  private prevForwardSpeed = 0;
  private sirenClock = 0;
  private hitCooldown = 0;

  constructor(preset: VehiclePresetId, visual: BuiltVehicleMesh) {
    this.spec = VEHICLE_SPECS[preset];
    this.visual = visual;
    this.hp = this.spec.maxHp;
  }

  public get radius(): number {
    return (this.spec.width + this.spec.length) * 0.24;
  }

  public get mph(): number {
    return Math.round(Math.abs(this.speedMps) * 2.23694);
  }

  public reset(x: number, z: number, yaw: number): void {
    const y = getTerrainHeight(x, z);
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.yawVel = 0;
    this.grounded = true;
    this.steerAngle = 0;
    this.wheelSpin = 0;
    this.rearWheelSpin = 0;
    this.slipAmount = 0;
    this.speedMps = 0;
    this.forwardSpeed = 0;
    this.prevForwardSpeed = 0;
    this.handbrakeActive = false;
    this.isDrifting = false;
    this.driftAngleDeg = 0;
    this.driftScore = 0;
    this.lastCompletedDriftScore = 0;
    this.driftBlend = 0;
    this.driftExitTimer = 0;
    this.activeRamp = null;
    this.activeRampU = 0;
    this.rampLaunchVelY = 0;
    this.prevHillVy = 0;
    this.hp = this.spec.maxHp;
    this.nitro = 100;
    this.inWater = false;
    this.pitchSpring = 0;
    this.rollSpring = 0;
    this.heaveOffset = 0;
    this.heaveVel = 0;
    this.hitCooldown = 0;
    this.applyDamageVisuals();
    this.syncVisual(0.016, false, true);
  }

  public update(
    dt: number,
    input: VehicleInput,
    colliders: BuildingCollider[] | SpatialColliderGrid,
    wetness: number,
    onWallScrape?: (pos: THREE.Vector3, speed: number, tag?: ColliderTag) => void
  ): void {
    const safeDt = Math.min(dt, 0.05);
    if (this.hitCooldown > 0) this.hitCooldown -= safeDt;
    this.lastCompletedDriftScore = 0;
    if (this.driftExitTimer > 0) this.driftExitTimer = Math.max(0, this.driftExitTimer - safeDt);

    // Damage slows severely wrecked vehicles slightly (adds drama!)
    const hpRatio = Math.max(0, this.hp / this.spec.maxHp);
    const dmgSpeedMult = hpRatio < 0.25 ? 0.72 + hpRatio : 1.0;

    // Nitro boost (plus brief drift-exit traction surge!)
    let nitroActive = false;
    if (input.nitro && this.nitro > 2 && input.throttle > 0.1 && this.grounded) {
      nitroActive = true;
      this.nitro = Math.max(0, this.nitro - 28 * safeDt);
    } else {
      this.nitro = Math.min(100, this.nitro + 8 * safeDt);
    }

    const exitBoostMult = this.driftExitTimer > 0 ? 1.22 : 1.0;
    const maxSpd = this.spec.maxSpeed * dmgSpeedMult * (nitroActive ? 1.24 : 1.0);
    const accelForce = this.spec.accel * (nitroActive ? 1.55 : 1.0) * exitBoostMult;

    // Progressive speed-sensitive front-wheel steering angle
    const prevSpeedHoriz = Math.hypot(this.vel.x, this.vel.z);
    const speedSteerLimit = THREE.MathUtils.lerp(0.62, 0.38, Math.min(1, prevSpeedHoriz / 48));
    const targetSteer = input.steer * speedSteerLimit;
    this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, targetSteer, Math.min(1, safeDt * 13));

    let vFwd = 0;
    let vLat = 0;

    if (this.grounded) {
      // Measure current slip before stepping yaw
      const oldSin = Math.sin(this.yaw);
      const oldCos = Math.cos(this.yaw);
      const oldFwd = this.vel.x * oldSin + this.vel.z * oldCos;
      const oldLat = this.vel.x * oldCos - this.vel.z * oldSin;
      const curSlipRad =
        prevSpeedHoriz > 3.5 ? Math.atan2(oldLat, Math.max(2.0, Math.abs(oldFwd))) : 0;

      // Smoothly ramp drift blend UP on Spacebar handbrake and decay gracefully on release
      this.handbrakeActive = input.handbrake;
      const wantDrift = input.handbrake && prevSpeedHoriz > 5.0;
      if (wantDrift) {
        this.driftBlend = Math.min(1, this.driftBlend + safeDt * 9.5);
      } else {
        const decayRate = Math.abs(curSlipRad) > 0.28 ? 2.1 : 3.8;
        this.driftBlend = Math.max(0, this.driftBlend - safeDt * decayRate);
      }

      // 1. Progressive Speed-Sensitive Steering (crisp city turn-in, planted high-speed composure!)
      const steerSpeedScale = Math.min(1, prevSpeedHoriz / 4.2);
      const lowSpeedCrisp = 1.0 + (1.0 - Math.min(1, prevSpeedHoriz / 16.0)) * 0.22;
      const highSpeedDamp = 1 / (1 + prevSpeedHoriz * (wantDrift ? 0.008 : 0.0165));
      const dirSign = oldFwd >= -0.4 ? 1 : -1;
      const hbYawBoost = 1.0 + this.driftBlend * 0.92;
      let targetYawVel =
        input.steer *
        this.spec.turnRate *
        lowSpeedCrisp *
        steerSpeedScale *
        highSpeedDamp *
        hbYawBoost *
        dirSign;

      // Handbrake tail-whip kick & arcade-sim oversteer stabilization (holds juicy 25-48 deg slides!)
      if (this.driftBlend > 0.15 && prevSpeedHoriz > 6.5) {
        const maxHoldRad = 0.78;
        if (Math.abs(curSlipRad) > maxHoldRad && input.throttle > 0.1) {
          const excess = Math.abs(curSlipRad) - maxHoldRad;
          targetYawVel -= Math.sign(curSlipRad) * excess * 2.6;
        }
        if (Math.abs(input.steer) < 0.08 && Math.abs(curSlipRad) > 0.12) {
          targetYawVel -= curSlipRad * 1.35;
        }
      }

      const yawResp = wantDrift ? 13.0 : 10.2;
      this.yawVel = THREE.MathUtils.lerp(this.yawVel, targetYawVel, Math.min(1, safeDt * yawResp));
      this.yaw += this.yawVel * safeDt;

      // 2. Decompose existing world velocity into new yaw frame (True Momentum Conservation!)
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      _forward.set(sinY, 0, cosY);
      _right.set(cosY, 0, -sinY);

      vFwd = this.vel.x * _forward.x + this.vel.z * _forward.z;
      vLat = this.vel.x * _right.x + this.vel.z * _right.z;

      // 3. Longitudinal acceleration / braking / powerslide throttle
      if (input.throttle > 0) {
        if (vFwd < -1.0) {
          vFwd += this.spec.brakeForce * safeDt;
        } else {
          const speedFactor = Math.max(0.22, 1 - Math.abs(vFwd) / (maxSpd * 1.15));
          const slideDriveMult = input.handbrake ? 0.88 : 1.0;
          vFwd += input.throttle * accelForce * speedFactor * slideDriveMult * safeDt;
        }
      } else if (input.throttle < 0) {
        if (vFwd > 1.2) {
          vFwd -= this.spec.brakeForce * safeDt;
        } else {
          vFwd += input.throttle * accelForce * 0.58 * safeDt;
          vFwd = Math.max(vFwd, -17);
        }
      }

      if (input.brake) {
        const sign = Math.sign(vFwd);
        vFwd -= sign * Math.min(Math.abs(vFwd), this.spec.brakeForce * safeDt);
      }

      if (input.handbrake) {
        const hbDecel = input.throttle > 0.15 && Math.abs(input.steer) > 0.1 ? 4.2 : 19.5;
        const sign = Math.sign(vFwd);
        vFwd -= sign * Math.min(Math.abs(vFwd), hbDecel * safeDt);
      }

      // Rolling resistance + aerodynamic drag
      const drag = 0.34 + Math.abs(vFwd) * 0.0075;
      vFwd *= Math.max(0, 1 - drag * safeDt);
      vFwd = THREE.MathUtils.clamp(vFwd, -18, maxSpd);

      // 4. Lateral Tire Grip (low during handbrake drift so the rear genuinely slides sideways!)
      const wetGripMult = 1 - wetness * 0.32;
      const baseGrip = THREE.MathUtils.lerp(
        this.spec.grip,
        Math.max(0.95, this.spec.driftGrip * 0.52),
        this.driftBlend
      );
      const lateralGrip = baseGrip * wetGripMult;
      const prevLat = vLat;
      vLat *= Math.exp(-lateralGrip * safeDt);

      // Reconstruct horizontal world velocity in the new yaw frame
      this.vel.x = sinY * vFwd + cosY * vLat;
      this.vel.z = cosY * vFwd - sinY * vLat;

      // Hill gravity slope pull (smooth terrain normal ONLY — zero ramp edge spikes!)
      getTerrainNormal(this.pos.x, this.pos.z, _hillNorm);
      this.vel.x += _hillNorm.x * 16.5 * safeDt;
      this.vel.z += _hillNorm.z * 16.5 * safeDt;

      // 5. Drift Telemetry, Slip Angle, Nitro Refill & Drift-Exit Boost
      const curSpeed = Math.hypot(this.vel.x, this.vel.z);
      const slipRad = curSpeed > 4.0 ? Math.atan2(vLat, Math.max(2.0, Math.abs(vFwd))) : 0;
      this.driftAngleDeg = THREE.MathUtils.radToDeg(slipRad);

      const latSlip = Math.min(1, Math.abs(prevLat) / 7.2);
      const angleSlip = Math.min(1, Math.abs(this.driftAngleDeg) / 30);
      this.slipAmount =
        input.handbrake && curSpeed > 5.5
          ? Math.max(0.72, latSlip, angleSlip)
          : Math.max(latSlip, angleSlip * 0.9);

      const nowDrifting =
        curSpeed > 8.5 &&
        (Math.abs(this.driftAngleDeg) > 12.5 || (input.handbrake && Math.abs(prevLat) > 2.2));
      if (nowDrifting) {
        this.isDrifting = true;
        this.driftScore +=
          curSpeed * Math.max(0.5, Math.abs(this.driftAngleDeg) / 24) * 9.5 * safeDt;
        this.nitro = Math.min(100, this.nitro + 16 * safeDt);
      } else {
        if (this.isDrifting && this.driftScore >= 120) {
          this.lastCompletedDriftScore = Math.round(this.driftScore);
          this.driftExitTimer = 0.55;
          this.vel.x += sinY * 4.5;
          this.vel.z += cosY * 4.5;
        }
        this.isDrifting = false;
        this.driftScore = 0;
      }
    } else {
      // Airborne over San Francisco hill crests & stunt ramps!
      this.yaw += this.yawVel * 0.42 * safeDt;
      this.yawVel *= Math.exp(-1.5 * safeDt);
      this.slipAmount = 0;
      this.handbrakeActive = false;
      this.isDrifting = false;
      this.driftAngleDeg = 0;
      this.driftScore = 0;
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      vFwd = this.vel.x * sinY + this.vel.z * cosY;
    }

    // 6. Integrate motion & resolve ALL world collisions (ramps back/side walls, buildings, trees, landmarks, shelters, parked cars, moving Cable Cars!)
    this.vel.y -= 26.0 * safeDt;
    this.pos.x += this.vel.x * safeDt;
    this.pos.y += this.vel.y * safeDt;
    this.pos.z += this.vel.z * safeDt;

    // Solid ramp back & side walls FIRST (guarantees wrong-way/side approaches NEVER climb or sky-launch!)
    resolveRampSolidWalls(this.pos, this.vel, this.spec.width * 0.54, (pt, spd, tag) => {
      if (spd > 13) this.takeDamage((spd - 11) * 0.42);
      onWallScrape?.(pt, spd, tag);
    });

    // Full-city spatial grid collisions (buildings, trees, pillars, shelters, parked cars, Cable Cars)
    this.resolveWorldCollisions(colliders, onWallScrape);

    // 7. Directional Stunt Ramp Support & Analytic Hill Ground Contact (ZERO `(groundY - prevGround)/dt` sky-launch bug!)
    const terrainY = getTerrainHeight(this.pos.x, this.pos.z);
    const rampSup = evaluateRampSupport(
      this.pos.x,
      this.pos.y,
      this.pos.z,
      this.spec.width * 0.45,
      _rampRes
    );
    const supportY = rampSup.onRamp ? Math.max(terrainY, rampSup.deckY) : terrainY;

    // Compute smooth analytic terrain vertical velocity component along current horizontal travel
    getTerrainNormal(this.pos.x, this.pos.z, _hillNorm);
    const hillVy =
      -(_hillNorm.x * this.vel.x + _hillNorm.z * this.vel.z) / Math.max(0.25, _hillNorm.y);

    if (rampSup.onRamp && rampSup.ramp) {
      // Driving on a stunt ramp deck: project velocity cleanly along the ramp's forward direction
      const r = rampSup.ramp;
      const vAlong = this.vel.x * r.dirX + this.vel.z * r.dirZ;
      const geomLaunchVy = THREE.MathUtils.clamp(vAlong * rampSup.slopeRatio, 0, 13.5);

      if (this.pos.y <= supportY + 0.14) {
        if (!this.grounded && this.vel.y < -6.5) {
          this.triggerLandingRebound(-this.vel.y);
        }
        this.pos.y = supportY;
        this.vel.y = geomLaunchVy;
        this.grounded = true;
        this.activeRamp = r;
        this.activeRampU = rampSup.u;
        this.rampLaunchVelY = geomLaunchVy;
      } else if (this.pos.y > supportY + 0.3) {
        this.grounded = false;
      }
    } else {
      // Check clean exit off the HIGH launch lip of a stunt ramp!
      if (this.activeRamp !== null) {
        const exitedHighLip = this.activeRampU > 0.62 && this.rampLaunchVelY > 1.4;
        if (exitedHighLip) {
          this.vel.y = THREE.MathUtils.clamp(this.rampLaunchVelY, 0, 13.5);
          this.grounded = false;
        }
        this.activeRamp = null;
        this.activeRampU = 0;
        this.rampLaunchVelY = 0;
      }

      if (this.pos.y <= supportY + 0.08) {
        // Authentic San Francisco hill crest launch (Nob Hill / Russian Hill) via analytic slope drop!
        const horizSpd = Math.hypot(this.vel.x, this.vel.z);
        const crestDrop = this.prevHillVy - hillVy;
        if (this.grounded && crestDrop > 4.2 && horizSpd > 24 && this.prevHillVy > 1.2) {
          this.vel.y = THREE.MathUtils.clamp(this.prevHillVy * 0.92, 1.5, 11.5);
          this.grounded = false;
        } else {
          if (!this.grounded && this.vel.y < -6.0) {
            this.triggerLandingRebound(-this.vel.y);
          }
          this.pos.y = supportY;
          this.vel.y = THREE.MathUtils.clamp(hillVy, -6.0, 10.5);
          this.grounded = true;
        }
      } else if (this.pos.y > supportY + 0.28) {
        this.grounded = false;
      }
    }
    this.prevHillVy = hillVy;

    // Bay water plunge check ("Sleep with the fishes!")
    this.inWater = this.pos.y < WATER_LEVEL + 0.35;

    // Telemetry: speed, gears, RPM (rev up slightly during powerslide wheelspin!)
    this.forwardSpeed = vFwd;
    this.speedMps = Math.hypot(this.vel.x, this.vel.z);
    this.updateTransmission(safeDt, this.isDrifting && input.throttle > 0.1 ? 1.0 : input.throttle);

    // Suspension squat/dive, lateral body roll, and crisp spring-damper vertical landing rebound!
    const longAccel = (vFwd - this.prevForwardSpeed) / Math.max(0.008, safeDt);
    this.prevForwardSpeed = vFwd;
    const targetPitch = THREE.MathUtils.clamp(-longAccel * 0.0034, -0.09, 0.09);
    const driftRoll = THREE.MathUtils.clamp((vLat / 14) * 0.095, -0.14, 0.14);
    const targetRoll = THREE.MathUtils.clamp(
      -this.yawVel * Math.min(1, this.speedMps / 18) * 0.048 + driftRoll,
      -0.16,
      0.16
    );
    this.pitchSpring = THREE.MathUtils.lerp(this.pitchSpring, targetPitch, Math.min(1, safeDt * 10));
    this.rollSpring = THREE.MathUtils.lerp(this.rollSpring, targetRoll, Math.min(1, safeDt * 10));

    // Underdamped vertical suspension bounce spring (gives unmistakable MTM2 landing squat & rebound!)
    const springK = 88.0;
    const dampC = 11.5;
    const heaveAcc = -springK * this.heaveOffset - dampC * this.heaveVel;
    this.heaveVel += heaveAcc * safeDt;
    this.heaveOffset = THREE.MathUtils.clamp(this.heaveOffset + this.heaveVel * safeDt, -0.22, 0.12);

    this.syncVisual(safeDt, input.brake || input.throttle < -0.1 || input.handbrake);
  }

  private triggerLandingRebound(impactDownSpeed: number): void {
    const strength = Math.min(1, impactDownSpeed / 18);
    this.pitchSpring = Math.min(0.14, this.pitchSpring + strength * 0.11);
    this.heaveVel = Math.max(-2.2, this.heaveVel - strength * 1.9);
  }

  private updateTransmission(dt: number, throttle: number): void {
    if (this.forwardSpeed < -0.8) {
      this.gear = 0; // Reverse
      this.rpm = THREE.MathUtils.clamp(0.2 + Math.abs(this.forwardSpeed) / 18, 0.18, 0.92);
      return;
    }
    const thresholds = [0, 12, 22, 33, 44, 65];
    let g = 1;
    for (let i = 1; i < thresholds.length - 1; i++) {
      if (this.forwardSpeed > thresholds[i]) g = i + 1;
    }
    this.gear = g;
    const low = thresholds[g - 1];
    const high = thresholds[g];
    const rawRpm = 0.22 + ((this.forwardSpeed - low) / Math.max(1, high - low)) * 0.74;
    const targetRpm = THREE.MathUtils.clamp(rawRpm + (throttle > 0.1 ? 0.06 : 0), 0.14, 0.98);
    this.rpm = THREE.MathUtils.lerp(this.rpm, targetRpm, Math.min(1, dt * 12));
  }

  private applyGlancingWallImpulse(
    nx: number,
    nz: number,
    hitX: number,
    hitZ: number,
    tag: ColliderTag,
    otherVelX = 0,
    otherVelZ = 0,
    onWallScrape?: (pos: THREE.Vector3, speed: number, tag?: ColliderTag) => void
  ): void {
    const rvx = this.vel.x - otherVelX;
    const rvz = this.vel.z - otherVelZ;
    const vn = rvx * nx + rvz * nz;
    if (vn >= 0) return;

    const impactSpeed = -vn;
    const totalSpeed = Math.hypot(rvx, rvz);
    // Shallow glance (< ~28 deg) slides smoothly along walls without sticky dead-stops!
    const glanceFactor = totalSpeed > 0.5 ? Math.min(1, impactSpeed / totalSpeed) : 1;
    const restitution = tag === 'cable_car' ? 0.45 : glanceFactor < 0.45 ? 0.16 : 0.3;
    const impulse = -(1 + restitution) * vn;

    this.vel.x += impulse * nx;
    this.vel.z += impulse * nz;

    // Preserve momentum on shallow glancing scrapes; firmer crunch on head-on impacts
    const tangentKeep = THREE.MathUtils.lerp(0.955, 0.84, glanceFactor);
    this.vel.x *= tangentKeep;
    this.vel.z *= tangentKeep;

    // Slight glancing yaw deflection away from wall/tree/cable car
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const crossYaw = fwdX * nz - fwdZ * nx;
    this.yawVel += THREE.MathUtils.clamp(crossYaw * impactSpeed * 0.08, -2.4, 2.4);

    if (impactSpeed > 4.5) {
      if (impactSpeed > 11.5) {
        const dmgScale = tag === 'cable_car' ? 0.75 : tag === 'tree' ? 0.55 : 0.42;
        this.takeDamage((impactSpeed - 10) * dmgScale);
      }
      _hitPos.set(hitX, this.pos.y + 0.7, hitZ);
      onWallScrape?.(_hitPos, impactSpeed, tag);
    }
  }

  private resolveWorldCollisions(
    colliders: BuildingCollider[] | SpatialColliderGrid,
    onWallScrape?: (pos: THREE.Vector3, speed: number, tag?: ColliderTag) => void
  ): void {
    const r = this.spec.width * 0.56;
    const rSq = r * r;

    let boxes: BuildingCollider[];
    let cylinders: CylinderCollider[] | null = null;
    let dynamicBoxes: DynamicBoxCollider[] | null = null;

    if (colliders instanceof SpatialColliderGrid) {
      colliders.queryNearby(this.pos.x, this.pos.z, r + 2.0, _queryBoxes, _queryCyls);
      boxes = _queryBoxes;
      cylinders = _queryCyls;
      dynamicBoxes = colliders.dynamicBoxes;
    } else {
      boxes = colliders;
    }

    // 1. Static AABB colliders (buildings, landmarks, Muni shelters, parked cars, pier bollards, barriers)
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.disabled) continue;
      if (this.pos.y > box.maxY) continue;
      if (box.minY !== undefined && this.pos.y + this.spec.height < box.minY) continue;

      const closestX = THREE.MathUtils.clamp(this.pos.x, box.minX, box.maxX);
      const closestZ = THREE.MathUtils.clamp(this.pos.z, box.minZ, box.maxZ);
      const dx = this.pos.x - closestX;
      const dz = this.pos.z - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq < rSq) {
        let nx = 0;
        let nz = 0;
        let pen = 0;
        if (distSq > 0.00001) {
          const dist = Math.sqrt(distSq);
          nx = dx / dist;
          nz = dz / dist;
          pen = r - dist;
        } else {
          const dL = Math.abs(this.pos.x - box.minX);
          const dR = Math.abs(box.maxX - this.pos.x);
          const dN = Math.abs(this.pos.z - box.minZ);
          const dS = Math.abs(box.maxZ - this.pos.z);
          const m = Math.min(dL, dR, dN, dS);
          if (m === dL) {
            nx = -1;
            pen = dL + r;
          } else if (m === dR) {
            nx = 1;
            pen = dR + r;
          } else if (m === dN) {
            nz = -1;
            pen = dN + r;
          } else {
            nz = 1;
            pen = dS + r;
          }
        }

        this.pos.x += nx * pen;
        this.pos.z += nz * pen;
        this.applyGlancingWallImpulse(
          nx,
          nz,
          closestX,
          closestZ,
          box.tag ?? 'building',
          0,
          0,
          onWallScrape
        );
      }
    }

    // 2. Static Cylinder colliders (ALL tree trunks, Chinatown Gate pillars, Embarcadero palms, park fountains)
    if (cylinders) {
      for (let i = 0; i < cylinders.length; i++) {
        const cyl = cylinders[i];
        if (cyl.disabled) continue;
        if (this.pos.y > cyl.maxY) continue;
        if (cyl.minY !== undefined && this.pos.y + this.spec.height < cyl.minY) continue;

        const dx = this.pos.x - cyl.x;
        const dz = this.pos.z - cyl.z;
        const sumR = r + cyl.radius;
        const distSq = dx * dx + dz * dz;
        if (distSq < sumR * sumR) {
          let nx = 1;
          let nz = 0;
          let pen = sumR;
          if (distSq > 0.00001) {
            const dist = Math.sqrt(distSq);
            nx = dx / dist;
            nz = dz / dist;
            pen = sumR - dist;
          }
          this.pos.x += nx * pen;
          this.pos.z += nz * pen;
          this.applyGlancingWallImpulse(
            nx,
            nz,
            cyl.x + nx * cyl.radius,
            cyl.z + nz * cyl.radius,
            cyl.tag ?? 'tree',
            0,
            0,
            onWallScrape
          );
        }
      }
    }

    // 3. Dynamic Moving Box colliders (Powell Street Cable Cars — immovable 18-ton SF icons!)
    if (dynamicBoxes) {
      for (let i = 0; i < dynamicBoxes.length; i++) {
        const dyn = dynamicBoxes[i];
        if (dyn.disabled) continue;
        if (this.pos.y > dyn.maxY || this.pos.y + this.spec.height < dyn.minY) continue;

        const closestX = THREE.MathUtils.clamp(this.pos.x, dyn.minX, dyn.maxX);
        const closestZ = THREE.MathUtils.clamp(this.pos.z, dyn.minZ, dyn.maxZ);
        const dx = this.pos.x - closestX;
        const dz = this.pos.z - closestZ;
        const distSq = dx * dx + dz * dz;

        if (distSq < rSq) {
          let nx = 0;
          let nz = 0;
          let pen = 0;
          if (distSq > 0.00001) {
            const dist = Math.sqrt(distSq);
            nx = dx / dist;
            nz = dz / dist;
            pen = r - dist;
          } else {
            const dL = Math.abs(this.pos.x - dyn.minX);
            const dR = Math.abs(dyn.maxX - this.pos.x);
            const dN = Math.abs(this.pos.z - dyn.minZ);
            const dS = Math.abs(dyn.maxZ - this.pos.z);
            const m = Math.min(dL, dR, dN, dS);
            if (m === dL) {
              nx = -1;
              pen = dL + r;
            } else if (m === dR) {
              nx = 1;
              pen = dR + r;
            } else if (m === dN) {
              nz = -1;
              pen = dN + r;
            } else {
              nz = 1;
              pen = dS + r;
            }
          }

          this.pos.x += nx * pen;
          this.pos.z += nz * pen;
          this.applyGlancingWallImpulse(
            nx,
            nz,
            closestX,
            closestZ,
            dyn.tag,
            dyn.velX,
            dyn.velZ,
            onWallScrape
          );
        }
      }
    }
  }

  public takeDamage(amount: number): void {
    this.hp = Math.max(0, this.hp - amount);
    this.applyDamageVisuals();
  }

  public applyDamageVisuals(): void {
    const ratio = THREE.MathUtils.clamp(this.hp / this.spec.maxHp, 0, 1);
    if (this.visual.hoodMesh) {
      const dmg = 1 - ratio;
      this.visual.hoodMesh.rotation.x = -dmg * 0.16;
      this.visual.hoodMesh.position.y = 0.92 + dmg * 0.08;
    }
    const baseRough = this.spec.id === 'target' ? 0.15 : 0.2;
    this.visual.paintMaterial.roughness = baseRough + (1 - ratio) * 0.45;
  }

  /**
   * 4-point wheel elevation sampler honoring smooth SF hills AND active stunt ramp decks.
   */
  private sampleWheelSupportY(wx: number, wz: number): number {
    const ty = getTerrainHeight(wx, wz);
    if (this.activeRamp) {
      const rSup = evaluateRampSupport(wx, this.pos.y + 0.35, wz, 0.35, _wheelRampRes);
      if (rSup.onRamp && rSup.deckY > ty) return rSup.deckY;
    }
    return ty;
  }

  private syncVisual(dt: number, braking: boolean, snap = false): void {
    this.visual.root.position.copy(this.pos);

    // 4-point wheel terrain pitch/roll plane sampling when grounded (nose & tail stay planted on SF hills & ramps!)
    if (this.grounded) {
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      const halfL = this.spec.length * 0.34;
      const halfW = this.spec.width * 0.44;

      const fx = sinY * halfL;
      const fz = cosY * halfL;
      const rx = cosY * halfW;
      const rz = -sinY * halfW;

      const yFL = this.sampleWheelSupportY(this.pos.x + fx + rx, this.pos.z + fz + rz);
      const yFR = this.sampleWheelSupportY(this.pos.x + fx - rx, this.pos.z + fz - rz);
      const yRL = this.sampleWheelSupportY(this.pos.x - fx + rx, this.pos.z - fz + rz);
      const yRR = this.sampleWheelSupportY(this.pos.x - fx - rx, this.pos.z - fz - rz);

      const yFront = (yFL + yFR) * 0.5;
      const yRear = (yRL + yRR) * 0.5;
      const yLeft = (yFL + yRL) * 0.5;
      const yRight = (yFR + yRR) * 0.5;

      // Forward vector from rear axle to front axle; right vector from left wheels to right wheels
      _pitchVec.set(2 * fx, yFront - yRear, 2 * fz);
      _rollVec.set(-2 * rx, yRight - yLeft, -2 * rz);
      _normal.crossVectors(_rollVec, _pitchVec);
      if (_normal.lengthSq() > 1e-6) {
        _normal.normalize();
        if (_normal.y < 0) _normal.negate();
      } else {
        _normal.set(0, 1, 0);
      }
    } else {
      _normal.set(0, 1, 0);
    }

    _slopeQuat.setFromUnitVectors(_up, _normal);
    _yawQuat.setFromAxisAngle(_up, this.yaw);
    _targetQuat.multiplyQuaternions(_slopeQuat, _yawQuat);
    if (snap) {
      this.visualQuat.copy(_targetQuat);
    } else {
      this.visualQuat.slerp(_targetQuat, Math.min(1, dt * (this.grounded ? 15 : 4.2)));
    }
    this.visual.root.quaternion.copy(this.visualQuat);

    // Suspension pitch, roll & crisp landing heave rebound on inner chassis
    const airPitch = this.grounded ? 0 : THREE.MathUtils.clamp(-this.vel.y * 0.015, -0.26, 0.24);
    this.visual.bodyGroup.rotation.x = this.pitchSpring + airPitch;
    this.visual.bodyGroup.rotation.z = this.rollSpring;
    this.visual.bodyGroup.position.y = this.heaveOffset;

    // Grounded under-chassis contact shadow fades softly when catching San Francisco hill air!
    if (this.visual.contactShadow) {
      const shMat = this.visual.contactShadow.material as THREE.MeshBasicMaterial;
      if (this.grounded) {
        shMat.opacity = 0.94;
      } else {
        const groundRef = this.activeRamp
          ? Math.max(getTerrainHeight(this.pos.x, this.pos.z), _rampRes.deckY)
          : getTerrainHeight(this.pos.x, this.pos.z);
        const clearance = Math.max(0, this.pos.y - groundRef);
        shMat.opacity = THREE.MathUtils.clamp(0.94 - clearance * 0.26, 0.14, 0.94);
      }
    }

    // Spin & steer wheels (rear wheels visibly lock up during Spacebar handbrake!)
    this.wheelSpin += (this.forwardSpeed / 0.35) * dt;
    if (!this.handbrakeActive) {
      this.rearWheelSpin += (this.forwardSpeed / 0.35) * dt;
    }
    const counterVisual = this.isDrifting
      ? THREE.MathUtils.clamp(-THREE.MathUtils.degToRad(this.driftAngleDeg) * 0.45, -0.32, 0.32)
      : 0;
    const visualSteer = THREE.MathUtils.clamp(this.steerAngle + counterVisual, -0.62, 0.62);
    for (const fw of this.visual.frontWheels) {
      fw.rotation.y = visualSteer;
      if (fw.children[0]) fw.children[0].rotation.x = this.wheelSpin;
    }
    for (const rw of this.visual.rearWheels) {
      rw.rotation.x = this.rearWheelSpin;
    }

    // Brake light glow + dynamic taillight halo flare
    const brakeHot = braking || this.handbrakeActive;
    this.visual.brakeLightMat.emissiveIntensity = brakeHot ? 2.4 : 0.72;
    if (this.visual.brakeHalos) {
      for (const h of this.visual.brakeHalos) {
        const mat = h.material as THREE.SpriteMaterial;
        mat.opacity = brakeHot ? 0.78 : 0.34;
        h.scale.set(brakeHot ? 0.76 : 0.52, brakeHot ? 0.38 : 0.26, 1);
      }
    }

    // Police siren flash
    if (this.visual.sirenRed && this.visual.sirenBlue) {
      this.sirenClock += dt * 11;
      const alt = Math.sin(this.sirenClock) > 0;
      this.visual.sirenRed.emissiveIntensity = alt ? 2.2 : 0.2;
      this.visual.sirenBlue.emissiveIntensity = alt ? 0.2 : 2.2;
    }

    // Floating Target Beacon animation
    if (this.visual.targetBeacon) {
      this.visual.targetBeacon.rotation.y += dt * 2.6;
      this.visual.targetBeacon.position.y = Math.sin(performance.now() * 0.006) * 0.32;
    }
  }

  public canRegisterHit(): boolean {
    return this.hitCooldown <= 0;
  }

  public markHitRegistered(): void {
    this.hitCooldown = 0.28;
  }
}

/**
 * Resolves arcade-realistic vehicle-to-vehicle impulse collision (PIT maneuvers, T-bones, rams)
 * and computes takedown damage for Bonnie & Collide with juicy MTM2 spinouts.
 */
export function resolveVehicleCollision(a: Vehicle, b: Vehicle): VehicleCollisionEvent | null {
  const dx = b.pos.x - a.pos.x;
  const dz = b.pos.z - a.pos.z;
  const dy = Math.abs(b.pos.y - a.pos.y);
  if (dy > 2.4) return null;

  const minDist = a.radius + b.radius;
  const distSq = dx * dx + dz * dz;
  if (distSq >= minDist * minDist || distSq < 0.0001) return null;

  const dist = Math.sqrt(distSq);
  const nx = dx / dist;
  const nz = dz / dist;
  const overlap = minDist - dist;

  // Mass-weighted separation
  const invMassA = 1 / a.spec.mass;
  const invMassB = 1 / b.spec.mass;
  const invTotal = invMassA + invMassB;

  a.pos.x -= nx * overlap * (invMassA / invTotal);
  a.pos.z -= nz * overlap * (invMassA / invTotal);
  b.pos.x += nx * overlap * (invMassB / invTotal);
  b.pos.z += nz * overlap * (invMassB / invTotal);

  // Relative velocity along collision normal
  const rvx = b.vel.x - a.vel.x;
  const rvz = b.vel.z - a.vel.z;
  const velAlongNormal = rvx * nx + rvz * nz;

  if (velAlongNormal > 0) return null; // Already separating

  const closingSpeed = -velAlongNormal;
  const restitution = 0.46;
  const j = (-(1 + restitution) * velAlongNormal) / invTotal;

  a.vel.x -= j * invMassA * nx;
  a.vel.z -= j * invMassA * nz;
  b.vel.x += j * invMassB * nx;
  b.vel.z += j * invMassB * nz;

  // Hollywood PIT spin torque based on glancing angle (juicy MTM2 rear-quarter spinouts!)
  const bFwdX = Math.sin(b.yaw);
  const bFwdZ = Math.cos(b.yaw);
  const sideHit = Math.abs(nx * bFwdZ - nz * bFwdX); // 1 = pure T-bone, 0 = rear/head-on
  const spinTorque = (nx * bFwdZ - nz * bFwdX) * closingSpeed * 0.34;
  b.yawVel += THREE.MathUtils.clamp(spinTorque, -6.8, 6.8);
  a.yawVel -= THREE.MathUtils.clamp(spinTorque * 0.22, -2.0, 2.0);

  if (closingSpeed < 3.2) return null;

  // Determine impact style & damage (rewarding bold T-bones and high-speed rams!)
  const massAdvantage = Math.pow(a.spec.mass / b.spec.mass, 0.45);
  const tBoneBonus = sideHit > 0.65 ? 1.32 : 1.0;
  const baseDamage = closingSpeed * 1.18 * a.spec.ramMultiplier * massAdvantage * tBoneBonus;
  const damageToB = THREE.MathUtils.clamp(baseDamage, 3, 44);
  const damageToA = THREE.MathUtils.clamp(
    closingSpeed * 0.32 * (b.spec.mass / a.spec.mass),
    0.5,
    12
  );

  let callout = 'SOLID HIT!';
  if (damageToB >= 28) callout = 'DEVASTATING SLAM!';
  else if (sideHit > 0.68 && closingSpeed > 12) callout = 'T-BONE CRUSH!';
  else if (closingSpeed > 18) callout = 'HIGH-SPEED RAM!';
  else if (Math.abs(spinTorque) > 2.2) callout = 'PIT MANEUVER!';

  const point = new THREE.Vector3(
    a.pos.x + nx * a.radius,
    Math.max(a.pos.y, b.pos.y) + 0.75,
    a.pos.z + nz * a.radius
  );

  return {
    point,
    closingSpeed,
    damageToB,
    damageToA,
    callout,
  };
}
