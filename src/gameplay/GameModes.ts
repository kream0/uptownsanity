import * as THREE from 'three';
import { BLOCK_STRIDE, getTerrainHeight } from '../world/Terrain';
import { Vehicle, VehicleInput } from './VehiclePhysics';

export type GameModeId = 'bonnie' | 'blitz' | 'heat' | 'cruise';

export interface BlitzCheckpoint {
  x: number;
  z: number;
  label: string;
}

export const BLITZ_ROUTE: BlitzCheckpoint[] = [
  { x: 2 * BLOCK_STRIDE, z: -1 * BLOCK_STRIDE, label: 'FINANCIAL DIST.' },
  { x: 0 * BLOCK_STRIDE, z: -2 * BLOCK_STRIDE, label: 'CHINATOWN GATE' },
  { x: -2 * BLOCK_STRIDE, z: -1 * BLOCK_STRIDE, label: 'RUSSIAN HILL' },
  { x: -2 * BLOCK_STRIDE, z: 2 * BLOCK_STRIDE, label: 'NOB HILL CREST' },
  { x: 1 * BLOCK_STRIDE, z: 2 * BLOCK_STRIDE, label: 'CIVIC PLAZA' },
  { x: 3 * BLOCK_STRIDE, z: 0 * BLOCK_STRIDE, label: 'EMBARCADERO FINISH' },
];

export const HEAT_SAFE_ZONE = {
  x: 3 * BLOCK_STRIDE,
  z: -2 * BLOCK_STRIDE,
  label: 'EMBARCADERO PIER SAFEHOUSE',
};

/**
 * Glowing 3D Midtown Madness Checkpoint Gate / Safe-Zone Beacon!
 */
export class CheckpointBeacon {
  public readonly group = new THREE.Group();
  private ring: THREE.Mesh;
  private pillarMat: THREE.MeshBasicMaterial;

  constructor() {
    const postGeo = new THREE.CylinderGeometry(0.32, 0.36, 9.5, 8);
    const postMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: new THREE.Color(0xf59e0b),
      emissiveIntensity: 1.8,
    });
    const postL = new THREE.Mesh(postGeo, postMat);
    postL.position.set(-7.5, 4.75, 0);
    const postR = new THREE.Mesh(postGeo, postMat);
    postR.position.set(7.5, 4.75, 0);

    const arch = new THREE.Mesh(new THREE.BoxGeometry(15.6, 1.0, 0.8), postMat);
    arch.position.set(0, 9.2, 0);

    this.pillarMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(7.2, 7.2, 42, 18, 1, true), this.pillarMat);
    beam.position.y = 21;

    this.ring = new THREE.Mesh(
      new THREE.TorusGeometry(7.4, 0.28, 8, 28),
      new THREE.MeshBasicMaterial({ color: 0xfef08a })
    );
    this.ring.rotation.x = Math.PI / 2;
    this.ring.position.y = 0.6;

    this.group.add(postL, postR, arch, beam, this.ring);
    this.group.visible = false;
  }

  public setPosition(x: number, z: number, colorHex = 0xfbbf24): void {
    const y = getTerrainHeight(x, z);
    this.group.position.set(x, y, z);
    this.pillarMat.color.setHex(colorHex);
    this.group.visible = true;
  }

  public hide(): void {
    this.group.visible = false;
  }

  public update(time: number): void {
    if (!this.group.visible) return;
    this.ring.position.y = 0.7 + Math.sin(time * 4.2) * 0.45;
    this.ring.rotation.z = time * 1.4;
  }
}

/**
 * Aggressive SFPD Pursuit Interceptor AI for "The Heat Is On" mode:
 * Hunts down the player directly across San Francisco streets attempting PIT slams!
 */
export class PolicePursuitAI {
  private stuckTimer = 0;
  private reverseTimer = 0;

  public computeInput(
    dt: number,
    cop: Vehicle,
    player: Vehicle,
    difficulty: 'amateur' | 'pro'
  ): VehicleInput {
    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      return { throttle: -0.9, steer: 0.85, brake: false, handbrake: false, nitro: false };
    }
    if (cop.speedMps < 2.2) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 1.1) {
        this.stuckTimer = 0;
        this.reverseTimer = 0.85;
      }
    } else {
      this.stuckTimer = 0;
    }

    // Intercept prediction point ahead of player
    const leadX = player.pos.x + player.vel.x * 0.65;
    const leadZ = player.pos.z + player.vel.z * 0.65;
    const desiredYaw = Math.atan2(leadX - cop.pos.x, leadZ - cop.pos.z);
    let err = desiredYaw - cop.yaw;
    while (err > Math.PI) err -= Math.PI * 2;
    while (err < -Math.PI) err += Math.PI * 2;

    const steer = THREE.MathUtils.clamp(err * 2.2, -1, 1);
    const maxSpd = difficulty === 'pro' ? 44 : 36;
    const cornerSlow = Math.abs(err) > 0.7 ? 0.55 : 1.0;
    const throttle = cop.forwardSpeed < maxSpd * cornerSlow ? 1.0 : 0.2;

    return {
      throttle,
      steer,
      brake: Math.abs(err) > 1.2 && cop.forwardSpeed > 18,
      handbrake: Math.abs(err) > 1.4 && cop.forwardSpeed > 15,
      nitro: false,
    };
  }
}
