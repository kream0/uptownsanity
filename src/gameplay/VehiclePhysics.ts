import * as THREE from 'three';
import {
  BuildingCollider,
  WATER_LEVEL,
  getSurfaceHeight,
  getSurfaceNormal,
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

const _normal = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _targetQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _slopeQuat = new THREE.Quaternion();

/**
 * Midtown Madness-inspired arcade-sim vehicle physics body with suspension pitch/roll,
 * hill crest airtime, handbrake drifting, nitro boost, building wall sliding, and ramming impulses.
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

  // Suspension visual state
  private pitchSpring = 0;
  private rollSpring = 0;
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
    const y = getSurfaceHeight(x, z);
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
    this.hp = this.spec.maxHp;
    this.nitro = 100;
    this.inWater = false;
    this.pitchSpring = 0;
    this.rollSpring = 0;
    this.hitCooldown = 0;
    this.applyDamageVisuals();
    this.syncVisual(0.016, false, true);
  }

  public update(
    dt: number,
    input: VehicleInput,
    colliders: BuildingCollider[],
    wetness: number,
    onWallScrape?: (pos: THREE.Vector3, speed: number) => void
  ): void {
    if (this.hitCooldown > 0) this.hitCooldown -= dt;
    this.lastCompletedDriftScore = 0;
    if (this.driftExitTimer > 0) this.driftExitTimer = Math.max(0, this.driftExitTimer - dt);

    // Damage slows severely wrecked vehicles slightly (adds drama!)
    const hpRatio = Math.max(0, this.hp / this.spec.maxHp);
    const dmgSpeedMult = hpRatio < 0.25 ? 0.72 + hpRatio : 1.0;

    // Nitro boost (plus brief drift-exit traction surge!)
    let nitroActive = false;
    if (input.nitro && this.nitro > 2 && input.throttle > 0.1 && this.grounded) {
      nitroActive = true;
      this.nitro = Math.max(0, this.nitro - 28 * dt);
    } else {
      this.nitro = Math.min(100, this.nitro + 8 * dt);
    }

    const exitBoostMult = this.driftExitTimer > 0 ? 1.22 : 1.0;
    const maxSpd = this.spec.maxSpeed * dmgSpeedMult * (nitroActive ? 1.24 : 1.0);
    const accelForce = this.spec.accel * (nitroActive ? 1.55 : 1.0) * exitBoostMult;

    // Smooth visual front-wheel steering angle (plus subtle auto counter-steer look during deep drifts)
    const targetSteer = input.steer * 0.58;
    this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, targetSteer, Math.min(1, dt * 12));

    const prevSpeedHoriz = Math.hypot(this.vel.x, this.vel.z);
    let vFwd = 0;
    let vLat = 0;

    if (this.grounded) {
      // Measure current slip before stepping yaw
      const oldSin = Math.sin(this.yaw);
      const oldCos = Math.cos(this.yaw);
      const oldFwd = this.vel.x * oldSin + this.vel.z * oldCos;
      const oldLat = this.vel.x * oldCos - this.vel.z * oldSin;
      const curSlipRad = prevSpeedHoriz > 3.5 ? Math.atan2(oldLat, Math.max(2.0, Math.abs(oldFwd))) : 0;

      // Smoothly ramp drift blend UP on Spacebar handbrake and decay gracefully on release
      this.handbrakeActive = input.handbrake;
      const wantDrift = input.handbrake && prevSpeedHoriz > 5.0;
      if (wantDrift) {
        this.driftBlend = Math.min(1, this.driftBlend + dt * 9.5);
      } else {
        // Keep sliding smoothly while significant lateral angle exists so release hooks up naturally
        const decayRate = Math.abs(curSlipRad) > 0.28 ? 2.1 : 3.8;
        this.driftBlend = Math.max(0, this.driftBlend - dt * decayRate);
      }

      // 1. STEP YAW FIRST so world momentum naturally produces real sideways slip!
      const steerSpeedScale = Math.min(1, prevSpeedHoriz / 4.8);
      const highSpeedDamp = 1 / (1 + prevSpeedHoriz * (wantDrift ? 0.008 : 0.014));
      const dirSign = oldFwd >= -0.4 ? 1 : -1;
      const hbYawBoost = 1.0 + this.driftBlend * 0.92;
      let targetYawVel =
        input.steer * this.spec.turnRate * steerSpeedScale * highSpeedDamp * hbYawBoost * dirSign;

      // Handbrake tail-whip kick & arcade-sim oversteer stabilization (holds juicy 25-48 deg slides!)
      if (this.driftBlend > 0.15 && prevSpeedHoriz > 6.5) {
        // Gentle self-stabilizing counter-torque above 44 deg so car drifts smoothly instead of uncontrollable spinouts
        const maxHoldRad = 0.78; // ~45 deg sweet spot (still allows 180 J-turns when throttle=0!)
        if (Math.abs(curSlipRad) > maxHoldRad && input.throttle > 0.1) {
          const excess = Math.abs(curSlipRad) - maxHoldRad;
          targetYawVel -= Math.sign(curSlipRad) * excess * 2.6;
        }
        // Subtle nose-pull into active drift if holding Space + throttle without full countersteer
        if (Math.abs(input.steer) < 0.08 && Math.abs(curSlipRad) > 0.12) {
          targetYawVel -= curSlipRad * 1.35;
        }
      }

      const yawResp = wantDrift ? 12.5 : 9.5;
      this.yawVel = THREE.MathUtils.lerp(this.yawVel, targetYawVel, Math.min(1, dt * yawResp));
      this.yaw += this.yawVel * dt;

      // 2. DECOMPOSE EXISTING WORLD VELOCITY INTO NEW YAW FRAME (True Momentum Conservation!)
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      _forward.set(sinY, 0, cosY);
      _right.set(cosY, 0, -sinY);

      vFwd = this.vel.x * _forward.x + this.vel.z * _forward.z;
      vLat = this.vel.x * _right.x + this.vel.z * _right.z;

      // 3. Longitudinal acceleration / braking / powerslide throttle
      if (input.throttle > 0) {
        if (vFwd < -1.0) {
          vFwd += this.spec.brakeForce * dt;
        } else {
          const speedFactor = Math.max(0.22, 1 - Math.abs(vFwd) / (maxSpd * 1.15));
          // Maintain strong drive through a powerslide when holding W + Space!
          const slideDriveMult = input.handbrake ? 0.88 : 1.0;
          vFwd += input.throttle * accelForce * speedFactor * slideDriveMult * dt;
        }
      } else if (input.throttle < 0) {
        if (vFwd > 1.2) {
          vFwd -= this.spec.brakeForce * dt;
        } else {
          vFwd += input.throttle * accelForce * 0.58 * dt;
          vFwd = Math.max(vFwd, -17);
        }
      }

      if (input.brake) {
        const sign = Math.sign(vFwd);
        vFwd -= sign * Math.min(Math.abs(vFwd), this.spec.brakeForce * dt);
      }

      if (input.handbrake) {
        // Strong parking brake when coasting/J-turning; light scrubbing drag when powersliding on throttle!
        const hbDecel = input.throttle > 0.15 && Math.abs(input.steer) > 0.1 ? 4.2 : 19.5;
        const sign = Math.sign(vFwd);
        vFwd -= sign * Math.min(Math.abs(vFwd), hbDecel * dt);
      }

      // Rolling resistance + aerodynamic drag
      const drag = 0.34 + Math.abs(vFwd) * 0.0075;
      vFwd *= Math.max(0, 1 - drag * dt);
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
      vLat *= Math.exp(-lateralGrip * dt);

      // Reconstruct horizontal world velocity in the new yaw frame
      this.vel.x = sinY * vFwd + cosY * vLat;
      this.vel.z = cosY * vFwd - sinY * vLat;

      // Hill gravity slope pull (speeds you up downhill, challenges uphill!)
      getSurfaceNormal(this.pos.x, this.pos.z, _normal);
      this.vel.x += _normal.x * 16.5 * dt;
      this.vel.z += _normal.z * 16.5 * dt;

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

      const nowDrifting = curSpeed > 8.5 && (Math.abs(this.driftAngleDeg) > 12.5 || (input.handbrake && Math.abs(prevLat) > 2.2));
      if (nowDrifting) {
        this.isDrifting = true;
        this.driftScore += curSpeed * Math.max(0.5, Math.abs(this.driftAngleDeg) / 24) * 9.5 * dt;
        // Reward stylish drifting with Nitro recharge!
        this.nitro = Math.min(100, this.nitro + 16 * dt);
      } else {
        if (this.isDrifting && this.driftScore >= 120) {
          this.lastCompletedDriftScore = Math.round(this.driftScore);
          // Clean drift exit traction surge!
          this.driftExitTimer = 0.55;
          this.vel.x += sinY * 4.5;
          this.vel.z += cosY * 4.5;
        }
        this.isDrifting = false;
        this.driftScore = 0;
      }
    } else {
      // Airborne over San Francisco hill crests & stunt ramps!
      this.yaw += this.yawVel * 0.45 * dt;
      this.yawVel *= Math.exp(-1.5 * dt);
      this.slipAmount = 0;
      this.handbrakeActive = false;
      this.isDrifting = false;
      this.driftAngleDeg = 0;
      this.driftScore = 0;
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      vFwd = this.vel.x * sinY + this.vel.z * cosY;
    }

    // Vertical gravity & San Francisco terrain / ramp contact
    this.vel.y -= 26.0 * dt;
    const prevGround = getSurfaceHeight(this.pos.x, this.pos.z);

    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;
    this.pos.z += this.vel.z * dt;

    // Building AABB sliding collisions
    this.resolveBuildingCollisions(colliders, onWallScrape);

    const groundY = getSurfaceHeight(this.pos.x, this.pos.z);

    if (this.pos.y <= groundY + 0.05) {
      // Check crest launch! If driving fast over a sharp crest where slope drops faster than gravity
      const slopeDelta = (groundY - prevGround) / Math.max(0.001, dt);
      if (this.grounded && slopeDelta < -6.5 && this.speedMps > 20) {
        // Launch into the air!
        this.grounded = false;
      } else {
        // Landing impact compression
        if (!this.grounded && this.vel.y < -8) {
          this.pitchSpring = Math.min(0.14, -this.vel.y * 0.009);
        }
        this.pos.y = groundY;
        // Follow upward ramp slope smoothly into upward velocity for jumps
        this.vel.y = Math.max(0, slopeDelta * 0.85);
        this.grounded = true;
      }
    } else if (this.pos.y > groundY + 0.25) {
      this.grounded = false;
    }

    // Bay water plunge check ("Sleep with the fishes!")
    this.inWater = this.pos.y < WATER_LEVEL + 0.35;

    // Telemetry: speed, gears, RPM (rev up slightly during powerslide wheelspin!)
    this.forwardSpeed = vFwd;
    this.speedMps = Math.hypot(this.vel.x, this.vel.z);
    this.updateTransmission(dt, this.isDrifting && input.throttle > 0.1 ? 1.0 : input.throttle);

    // Suspension squat/dive & dramatic lateral body roll leaning into drifts!
    const longAccel = (vFwd - this.prevForwardSpeed) / Math.max(0.008, dt);
    this.prevForwardSpeed = vFwd;
    const targetPitch = THREE.MathUtils.clamp(-longAccel * 0.0034, -0.09, 0.09);
    const driftRoll = THREE.MathUtils.clamp((vLat / 14) * 0.095, -0.14, 0.14);
    const targetRoll = THREE.MathUtils.clamp(
      -this.yawVel * Math.min(1, this.speedMps / 18) * 0.048 + driftRoll,
      -0.16,
      0.16
    );
    this.pitchSpring = THREE.MathUtils.lerp(this.pitchSpring, targetPitch, Math.min(1, dt * 10));
    this.rollSpring = THREE.MathUtils.lerp(this.rollSpring, targetRoll, Math.min(1, dt * 10));

    this.syncVisual(dt, input.brake || input.throttle < -0.1 || input.handbrake);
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

  private resolveBuildingCollisions(
    colliders: BuildingCollider[],
    onWallScrape?: (pos: THREE.Vector3, speed: number) => void
  ): void {
    const r = this.spec.width * 0.56;
    for (const box of colliders) {
      if (this.pos.y > box.maxY) continue;
      const closestX = THREE.MathUtils.clamp(this.pos.x, box.minX, box.maxX);
      const closestZ = THREE.MathUtils.clamp(this.pos.z, box.minZ, box.maxZ);
      const dx = this.pos.x - closestX;
      const dz = this.pos.z - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq < r * r) {
        let nx = 0;
        let nz = 0;
        let pen = 0;
        if (distSq > 0.00001) {
          const dist = Math.sqrt(distSq);
          nx = dx / dist;
          nz = dz / dist;
          pen = r - dist;
        } else {
          // Inside box fallback: push out nearest face
          const dL = Math.abs(this.pos.x - box.minX);
          const dR = Math.abs(box.maxX - this.pos.x);
          const dN = Math.abs(this.pos.z - box.minZ);
          const dS = Math.abs(box.maxZ - this.pos.z);
          const m = Math.min(dL, dR, dN, dS);
          if (m === dL) { nx = -1; pen = dL + r; }
          else if (m === dR) { nx = 1; pen = dR + r; }
          else if (m === dN) { nz = -1; pen = dN + r; }
          else { nz = 1; pen = dS + r; }
        }

        this.pos.x += nx * pen;
        this.pos.z += nz * pen;

        const vn = this.vel.x * nx + this.vel.z * nz;
        if (vn < 0) {
          const impactSpeed = -vn;
          // Bounce + slide cleanly along building wall
          const restitution = 0.28;
          this.vel.x -= (1 + restitution) * vn * nx;
          this.vel.z -= (1 + restitution) * vn * nz;
          // Slight tangential friction
          this.vel.x *= 0.9;
          this.vel.z *= 0.9;

          if (impactSpeed > 6.5) {
            if (impactSpeed > 13) {
              this.takeDamage((impactSpeed - 11) * 0.45);
            }
            onWallScrape?.(
              new THREE.Vector3(closestX, this.pos.y + 0.7, closestZ),
              impactSpeed
            );
          }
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
    // Crumple hood slightly & scuff clearcoat paint roughness as vehicle takes hits
    if (this.visual.hoodMesh) {
      const dmg = 1 - ratio;
      this.visual.hoodMesh.rotation.x = -dmg * 0.16;
      this.visual.hoodMesh.position.y = 0.92 + dmg * 0.08;
    }
    const baseRough = this.spec.id === 'target' ? 0.15 : 0.2;
    this.visual.paintMaterial.roughness = baseRough + (1 - ratio) * 0.45;
  }

  private syncVisual(dt: number, braking: boolean, snap = false): void {
    this.visual.root.position.copy(this.pos);

    // Align smoothly to terrain normal when grounded, slight nose dip when airborne
    if (this.grounded) {
      getSurfaceNormal(this.pos.x, this.pos.z, _normal);
    } else {
      _normal.set(0, 1, 0);
    }
    _slopeQuat.setFromUnitVectors(_up, _normal);
    _yawQuat.setFromAxisAngle(_up, this.yaw);
    _targetQuat.multiplyQuaternions(_slopeQuat, _yawQuat);
    if (snap) {
      this.visualQuat.copy(_targetQuat);
    } else {
      this.visualQuat.slerp(_targetQuat, Math.min(1, dt * (this.grounded ? 14 : 4)));
    }
    this.visual.root.quaternion.copy(this.visualQuat);

    // Suspension pitch & roll on inner chassis
    this.visual.bodyGroup.rotation.x = this.pitchSpring + (this.grounded ? 0 : -this.vel.y * 0.014);
    this.visual.bodyGroup.rotation.z = this.rollSpring;

    // Grounded under-chassis contact shadow fades softly when catching San Francisco hill air!
    if (this.visual.contactShadow) {
      const shMat = this.visual.contactShadow.material as THREE.MeshBasicMaterial;
      if (this.grounded) {
        shMat.opacity = 0.94;
      } else {
        const clearance = Math.max(0, this.pos.y - getSurfaceHeight(this.pos.x, this.pos.z));
        shMat.opacity = THREE.MathUtils.clamp(0.94 - clearance * 0.28, 0.14, 0.94);
      }
    }

    // Spin & steer wheels (rear wheels visibly lock up during Spacebar handbrake!)
    this.wheelSpin += (this.forwardSpeed / 0.35) * dt;
    if (!this.handbrakeActive) {
      this.rearWheelSpin += (this.forwardSpeed / 0.35) * dt;
    }
    // Subtle visual counter-steer into active slide so front wheels look authentically pitched into the drift!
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
 * and computes takedown damage for Bonnie & Collide.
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
  const restitution = 0.42;
  const j = (-(1 + restitution) * velAlongNormal) / invTotal;

  a.vel.x -= j * invMassA * nx;
  a.vel.z -= j * invMassA * nz;
  b.vel.x += j * invMassB * nx;
  b.vel.z += j * invMassB * nz;

  // Hollywood PIT spin torque based on glancing angle
  const bFwdX = Math.sin(b.yaw);
  const bFwdZ = Math.cos(b.yaw);
  const sideHit = Math.abs(nx * bFwdZ - nz * bFwdX); // 1 = pure T-bone, 0 = rear/head-on
  const spinTorque = (nx * bFwdZ - nz * bFwdX) * closingSpeed * 0.24;
  b.yawVel += THREE.MathUtils.clamp(spinTorque, -5.5, 5.5);
  a.yawVel -= THREE.MathUtils.clamp(spinTorque * 0.25, -2.0, 2.0);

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
