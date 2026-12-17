import * as THREE from 'three';
import { BLOCK_STRIDE, GRID_MAX, GRID_MIN } from '../world/Terrain';
import { Vehicle, VehicleInput } from './VehiclePhysics';

interface GridNode {
  ix: number;
  iz: number;
}

function nodeToWorld(n: GridNode, laneOffset = 0, headingX = 0, headingZ = 0): { x: number; z: number } {
  // Right-hand lane offset perpendicular to travel direction
  const rx = -headingZ * laneOffset;
  const rz = headingX * laneOffset;
  return {
    x: n.ix * BLOCK_STRIDE + rx,
    z: n.iz * BLOCK_STRIDE + rz,
  };
}

function clampGrid(v: number): number {
  return Math.max(GRID_MIN, Math.min(GRID_MAX, v));
}

function normalizeAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Intelligent fleeing Getaway Car AI for "Bonnie & Collide".
 * Actively weaves through San Francisco intersections away from the player,
 * recovers cleanly when spun out or pinned, and never plunges into SF Bay.
 */
export class TargetChaseAI {
  private targetNode: GridNode = { ix: 2, iz: -1 };
  private prevNode: GridNode = { ix: 2, iz: 0 };
  private stuckTimer = 0;
  private reverseTimer = 0;
  private reverseSteer = 1;

  public reset(startIx: number, startIz: number, nextIx: number, nextIz: number): void {
    this.prevNode = { ix: startIx, iz: startIz };
    this.targetNode = { ix: nextIx, iz: nextIz };
    this.stuckTimer = 0;
    this.reverseTimer = 0;
  }

  public computeInput(
    dt: number,
    self: Vehicle,
    player: Vehicle,
    difficulty: 'amateur' | 'pro'
  ): VehicleInput {
    // If totaled (0% HP), coast to a smoking stop!
    if (self.hp <= 0) {
      return { throttle: 0, steer: 0, brake: true, handbrake: true, nitro: false };
    }

    // Stuck / pinned recovery (reverse + turn out so it never deadlocks against a wall)
    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      return {
        throttle: -0.9,
        steer: this.reverseSteer,
        brake: false,
        handbrake: false,
        nitro: false,
      };
    }

    if (self.speedMps < 2.2) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 1.05) {
        this.stuckTimer = 0;
        this.reverseTimer = 0.95;
        this.reverseSteer = Math.random() > 0.5 ? 1 : -1;
        this.pickEvasiveNextNode(self, player, true);
      }
    } else {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt * 2);
    }

    const wp = nodeToWorld(this.targetNode);
    const dx = wp.x - self.pos.x;
    const dz = wp.z - self.pos.z;
    const distToWp = Math.hypot(dx, dz);

    // Advance to next SF intersection when entering current intersection
    if (distToWp < 15) {
      this.pickEvasiveNextNode(self, player, false);
    }

    const nextWp = nodeToWorld(this.targetNode);
    const tx = nextWp.x - self.pos.x;
    const tz = nextWp.z - self.pos.z;
    const desiredYaw = Math.atan2(tx, tz);
    const angleErr = normalizeAngle(desiredYaw - self.yaw);

    // Slight evasive swerve when player is closing fast right behind
    const playerDist = self.pos.distanceTo(player.pos);
    let swerve = 0;
    if (playerDist < 16 && Math.abs(angleErr) < 0.35) {
      swerve = Math.sin(performance.now() * 0.0045) * 0.22;
    }

    const steer = THREE.MathUtils.clamp(angleErr * 2.1 + swerve, -1, 1);

    // Dynamic chase pacing: fast enough to be exciting, fair rubber-banding if far ahead
    const baseSpeed = difficulty === 'pro' ? 35.5 : 29.0;
    const rubberBand = playerDist > 95 ? 0.72 : playerDist < 22 ? 1.12 : 1.0;
    const cornerBrake = Math.abs(angleErr) > 0.65 ? 0.52 : Math.abs(angleErr) > 0.35 ? 0.78 : 1.0;
    const desiredSpeed = baseSpeed * rubberBand * cornerBrake;

    const brake = self.forwardSpeed > desiredSpeed + 5;
    const throttle = brake ? 0 : THREE.MathUtils.clamp((desiredSpeed - self.forwardSpeed) * 0.14 + 0.5, 0.25, 1.0);
    const handbrake = Math.abs(angleErr) > 1.15 && self.forwardSpeed > 15;

    return {
      throttle,
      steer,
      brake,
      handbrake,
      nitro: false,
    };
  }

  private pickEvasiveNextNode(self: Vehicle, player: Vehicle, allowUturn: boolean): void {
    const cur = this.targetNode;
    const dirs: Array<[number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    let best: GridNode | null = null;
    let bestScore = -Infinity;

    for (const [dx, dz] of dirs) {
      const nix = cur.ix + dx;
      const niz = cur.iz + dz;
      // Stay cleanly inside drivable SF grid (never drive into Bay!)
      if (nix < GRID_MIN || nix > GRID_MAX || niz < GRID_MIN || niz > GRID_MAX) continue;
      if (!allowUturn && nix === this.prevNode.ix && niz === this.prevNode.iz) continue;

      const worldPos = nodeToWorld({ ix: nix, iz: niz });
      const distFromPlayer = Math.hypot(worldPos.x - player.pos.x, worldPos.z - player.pos.z);

      // Prefer turning away from player while maintaining flowing speed
      const headingAlign =
        (worldPos.x - self.pos.x) * Math.sin(self.yaw) +
        (worldPos.z - self.pos.z) * Math.cos(self.yaw);

      // Slight preference toward central scenic hills rather than hugging outer corner
      const centerBonus = -(Math.abs(nix) + Math.abs(niz)) * 6;
      const score = distFromPlayer * 1.15 + headingAlign * 0.25 + centerBonus + Math.random() * 24;

      if (score > bestScore) {
        bestScore = score;
        best = { ix: nix, iz: niz };
      }
    }

    if (best) {
      this.prevNode = { ...cur };
      this.targetNode = best;
    }
  }
}

/**
 * Civilian SF traffic vehicle AI cruising along right-hand avenues.
 */
export class TrafficCarAI {
  private prevNode: GridNode;
  private targetNode: GridNode;
  private dirX = 0;
  private dirZ = 1;
  private cruiseSpeed: number;

  constructor(startIx: number, startIz: number, nextIx: number, nextIz: number, speed: number) {
    this.prevNode = { ix: startIx, iz: startIz };
    this.targetNode = { ix: nextIx, iz: nextIz };
    this.dirX = Math.sign(nextIx - startIx);
    this.dirZ = Math.sign(nextIz - startIz);
    this.cruiseSpeed = speed;
  }

  public computeInput(self: Vehicle, obstacles: Vehicle[]): VehicleInput {
    const wp = nodeToWorld(this.targetNode, 4.2, this.dirX, this.dirZ);
    const dx = wp.x - self.pos.x;
    const dz = wp.z - self.pos.z;
    if (dx * dx + dz * dz < 14 * 14) {
      this.pickNext();
    }

    const nextWp = nodeToWorld(this.targetNode, 4.2, this.dirX, this.dirZ);
    const desiredYaw = Math.atan2(nextWp.x - self.pos.x, nextWp.z - self.pos.z);
    const angleErr = normalizeAngle(desiredYaw - self.yaw);
    const steer = THREE.MathUtils.clamp(angleErr * 1.8, -1, 1);

    // Yield / brake if another vehicle is directly in front
    let blocked = false;
    const fwdX = Math.sin(self.yaw);
    const fwdZ = Math.cos(self.yaw);
    for (const o of obstacles) {
      if (o === self) continue;
      const ox = o.pos.x - self.pos.x;
      const oz = o.pos.z - self.pos.z;
      const dist = Math.hypot(ox, oz);
      if (dist < 13) {
        const dot = (ox * fwdX + oz * fwdZ) / Math.max(0.1, dist);
        if (dot > 0.72) {
          blocked = true;
          break;
        }
      }
    }

    const targetSpd = blocked ? 0 : Math.abs(angleErr) > 0.55 ? this.cruiseSpeed * 0.55 : this.cruiseSpeed;
    const brake = blocked || self.forwardSpeed > targetSpd + 3;
    const throttle = brake ? 0 : THREE.MathUtils.clamp((targetSpd - self.forwardSpeed) * 0.15, 0, 0.75);

    return { throttle, steer, brake, handbrake: false, nitro: false };
  }

  private pickNext(): void {
    const cur = this.targetNode;
    const candidates: GridNode[] = [];
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const nix = clampGrid(cur.ix + dx);
      const niz = clampGrid(cur.iz + dz);
      if (nix === cur.ix && niz === cur.iz) continue;
      if (nix === this.prevNode.ix && niz === this.prevNode.iz) continue;
      candidates.push({ ix: nix, iz: niz });
    }
    const chosen =
      candidates.length > 0
        ? candidates[Math.floor(Math.random() * candidates.length)]
        : this.prevNode;
    this.dirX = Math.sign(chosen.ix - cur.ix);
    this.dirZ = Math.sign(chosen.iz - cur.iz);
    this.prevNode = { ...cur };
    this.targetNode = chosen;
  }
}
