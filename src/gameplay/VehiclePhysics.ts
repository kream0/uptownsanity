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
  public slipAmount = 0; // 0..1 lateral drift slip for tire screech & smoke
  public speedMps = 0;
  public forwardSpeed = 0;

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
    this.slipAmount = 0;
    this.speedMps = 0;
    this.forwardSpeed = 0;
    this.prevForwardSpeed = 0;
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

    // Basis vectors from current yaw
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    _forward.set(sinY, 0, cosY);
    _right.set(cosY, 0, -sinY);

    // Local horizontal velocity decomposition
    let vFwd = this.vel.x * _forward.x + this.vel.z * _forward.z;
    let vLat = this.vel.x * _right.x + this.vel.z * _right.z;

    // Damage slows severely wrecked vehicles slightly (adds drama!)
    const hpRatio = Math.max(0, this.hp / this.spec.maxHp);
    const dmgSpeedMult = hpRatio < 0.25 ? 0.72 + hpRatio : 1.0;

    // Nitro boost
    let nitroActive = false;
    if (input.nitro && this.nitro > 2 && input.throttle > 0.1 && this.grounded) {
      nitroActive = true;
      this.nitro = Math.max(0, this.nitro - 28 * dt);
    } else {
      this.nitro = Math.min(100, this.nitro + 9 * dt);
    }

    const maxSpd = this.spec.maxSpeed * dmgSpeedMult * (nitroActive ? 1.24 : 1.0);
    const accelForce = this.spec.accel * (nitroActive ? 1.55 : 1.0);

    // Smooth steering angle
    const targetSteer = input.steer * 0.56;
    this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, targetSteer, Math.min(1, dt * 11));

    if (this.grounded) {
      // Longitudinal acceleration / braking / reverse
      if (input.throttle > 0) {
        if (vFwd < -1.0) {
          vFwd += this.spec.brakeForce * dt;
        } else {
          const speedFactor = Math.max(0.18, 1 - Math.abs(vFwd) / (maxSpd * 1.15));
          vFwd += input.throttle * accelForce * speedFactor * dt;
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
        const sign = Math.sign(vFwd);
        vFwd -= sign * Math.min(Math.abs(vFwd), 16 * dt);
      }

      // Rolling resistance + aerodynamic drag
      const drag = 0.35 + Math.abs(vFwd) * 0.008;
      vFwd *= Math.max(0, 1 - drag * dt);
      vFwd = THREE.MathUtils.clamp(vFwd, -18, maxSpd);

      // Steering yaw rate (scales cleanly with speed; handbrake enables sharp 180 J-turns!)
      const steerSpeedScale = Math.min(1, Math.abs(vFwd) / 5.5);
      const highSpeedDamp = 1 / (1 + Math.abs(vFwd) * 0.015);
      const dirSign = vFwd >= -0.2 ? 1 : -1;
      const hbYawBoost = input.handbrake ? 1.48 : 1.0;
      const targetYawVel =
        input.steer * this.spec.turnRate * steerSpeedScale * highSpeedDamp * hbYawBoost * dirSign;

      this.yawVel = THREE.MathUtils.lerp(this.yawVel, targetYawVel, Math.min(1, dt * 10));
      this.yaw += this.yawVel * dt;

      // Wet roads & handbrake reduce lateral tire grip for controllable SF power slides
      const wetGripMult = 1 - wetness * 0.28;
      const lateralGrip = (input.handbrake ? this.spec.driftGrip : this.spec.grip) * wetGripMult;
      const prevLat = vLat;
      vLat *= Math.exp(-lateralGrip * dt);

      // Measure tire slip for screech audio, tire smoke, and skid marks
      const latSlip = Math.min(1, Math.abs(prevLat) / 9.5);
      this.slipAmount = input.handbrake && Math.abs(vFwd) > 7 ? Math.max(0.75, latSlip) : latSlip;

      // Reconstruct horizontal world velocity
      const ns = Math.sin(this.yaw);
      const nc = Math.cos(this.yaw);
      this.vel.x = ns * vFwd + nc * vLat;
      this.vel.z = nc * vFwd - ns * vLat;

      // Hill gravity slope pull (speeds you up downhill, challenges uphill!)
      getSurfaceNormal(this.pos.x, this.pos.z, _normal);
      this.vel.x += _normal.x * 16.5 * dt;
      this.vel.z += _normal.z * 16.5 * dt;
    } else {
      // Airborne over San Francisco hill crests & stunt ramps!
      this.yaw += this.yawVel * 0.45 * dt;
      this.yawVel *= Math.exp(-1.5 * dt);
      this.slipAmount = 0;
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

    // Telemetry: speed, gears, RPM
    this.forwardSpeed = vFwd;
    this.speedMps = Math.hypot(this.vel.x, this.vel.z);
    this.updateTransmission(dt, input.throttle);

    // Suspension squat/dive & body roll
    const longAccel = (vFwd - this.prevForwardSpeed) / Math.max(0.008, dt);
    this.prevForwardSpeed = vFwd;
    const targetPitch = THREE.MathUtils.clamp(-longAccel * 0.0034, -0.09, 0.09);
    const targetRoll = THREE.MathUtils.clamp(
      -this.yawVel * Math.min(1, this.speedMps / 18) * 0.045,
      -0.11,
      0.11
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
    // Crumple hood slightly & darken paint roughness as vehicle takes hits
    if (this.visual.hoodMesh) {
      const dmg = 1 - ratio;
      this.visual.hoodMesh.rotation.x = -dmg * 0.16;
      this.visual.hoodMesh.position.y = 0.92 + dmg * 0.08;
    }
    this.visual.paintMaterial.roughness = 0.22 + (1 - ratio) * 0.45;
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

    // Spin & steer wheels
    this.wheelSpin += (this.forwardSpeed / 0.38) * dt;
    for (const fw of this.visual.frontWheels) {
      fw.rotation.y = this.steerAngle;
      fw.children[0].rotation.x = this.wheelSpin;
    }
    for (const rw of this.visual.rearWheels) {
      rw.rotation.x = this.wheelSpin;
    }

    // Brake light glow
    this.visual.brakeLightMat.emissiveIntensity = braking ? 4.2 : 0.9;

    // Police siren flash
    if (this.visual.sirenRed && this.visual.sirenBlue) {
      this.sirenClock += dt * 11;
      const alt = Math.sin(this.sirenClock) > 0;
      this.visual.sirenRed.emissiveIntensity = alt ? 4.5 : 0.3;
      this.visual.sirenBlue.emissiveIntensity = alt ? 0.3 : 4.5;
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
