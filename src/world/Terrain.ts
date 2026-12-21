import * as THREE from 'three';

export const GRID_MIN = -3;
export const GRID_MAX = 3;
export const BLOCK_STRIDE = 84; // meters between road centers
export const ROAD_WIDTH = 18;   // wide SF boulevards
export const HALF_ROAD = ROAD_WIDTH / 2;
export const SIDEWALK_WIDTH = 3.2;
export const CITY_MIN = GRID_MIN * BLOCK_STRIDE - HALF_ROAD;
export const CITY_MAX = GRID_MAX * BLOCK_STRIDE + HALF_ROAD;
export const BAY_SHORELINE_X = CITY_MAX + 12; // East edge drops into SF Bay
export const WATER_LEVEL = -1.6;

export type ColliderTag =
  | 'building'
  | 'ramp'
  | 'landmark'
  | 'shelter'
  | 'parked_car'
  | 'barrier'
  | 'pier'
  | 'tree'
  | 'column'
  | 'bollard'
  | 'cable_car';

export interface BuildingCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
  minY?: number;
  tag?: ColliderTag;
  disabled?: boolean;
}

export interface CylinderCollider {
  x: number;
  z: number;
  radius: number;
  maxY: number;
  minY?: number;
  tag?: ColliderTag;
  disabled?: boolean;
}

export interface DynamicBoxCollider {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
  velX: number;
  velZ: number;
  tag: ColliderTag;
  disabled?: boolean;
}

export interface StuntRamp {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  length: number;
  width: number;
  height: number;
}

export interface RampSupportResult {
  onRamp: boolean;
  deckY: number;
  ramp: StuntRamp | null;
  slopeRatio: number;
  u: number; // 0 at low entry lip, 1 at high jump lip
  normalX: number;
  normalY: number;
  normalZ: number;
}

export const STUNT_RAMPS: StuntRamp[] = [
  // Embarcadero waterfront jump ramp facing north
  { x: 3 * BLOCK_STRIDE, z: 42, dirX: 0, dirZ: -1, length: 16, width: 7.5, height: 3.1 },
  // Park plaza ramp facing east
  { x: -42, z: 1 * BLOCK_STRIDE, dirX: 1, dirZ: 0, length: 15, width: 7.5, height: 2.9 },
  // Market Ave stunt ramp facing west toward Nob Hill
  { x: 126, z: 0, dirX: -1, dirZ: 0, length: 15, width: 7.5, height: 2.8 },
];

/**
 * Fast O(1) 24m spatial hash grid covering the entire San Francisco city map.
 * Supports static AABB boxes, static cylinders (trees, columns, bollards), and
 * dynamic moving AABBs (Powell St Cable Cars) with ZERO per-frame allocations!
 */
export class SpatialColliderGrid {
  public readonly boxes: BuildingCollider[] = [];
  public readonly cylinders: CylinderCollider[] = [];
  public readonly dynamicBoxes: DynamicBoxCollider[] = [];

  private readonly cellSize = 24;
  private readonly minCoord = -360;
  private readonly gridDim = 34; // covers [-360 .. +456] in X and Z
  private readonly boxCells: number[][];
  private readonly cylCells: number[][];
  private boxStamp: Uint32Array = new Uint32Array(256);
  private cylStamp: Uint32Array = new Uint32Array(256);
  private currentStamp = 1;

  constructor() {
    const total = this.gridDim * this.gridDim;
    this.boxCells = new Array(total);
    this.cylCells = new Array(total);
    for (let i = 0; i < total; i++) {
      this.boxCells[i] = [];
      this.cylCells[i] = [];
    }
  }

  private toCell(coord: number): number {
    const c = Math.floor((coord - this.minCoord) / this.cellSize);
    return c < 0 ? 0 : c >= this.gridDim ? this.gridDim - 1 : c;
  }

  public addBox(box: BuildingCollider): BuildingCollider {
    const idx = this.boxes.length;
    this.boxes.push(box);
    if (idx >= this.boxStamp.length) {
      const next = new Uint32Array(this.boxStamp.length * 2);
      next.set(this.boxStamp);
      this.boxStamp = next;
    }
    const cx0 = this.toCell(box.minX);
    const cx1 = this.toCell(box.maxX);
    const cz0 = this.toCell(box.minZ);
    const cz1 = this.toCell(box.maxZ);
    for (let cz = cz0; cz <= cz1; cz++) {
      const row = cz * this.gridDim;
      for (let cx = cx0; cx <= cx1; cx++) {
        this.boxCells[row + cx].push(idx);
      }
    }
    return box;
  }

  public addCylinder(cyl: CylinderCollider): CylinderCollider {
    const idx = this.cylinders.length;
    this.cylinders.push(cyl);
    if (idx >= this.cylStamp.length) {
      const next = new Uint32Array(this.cylStamp.length * 2);
      next.set(this.cylStamp);
      this.cylStamp = next;
    }
    const cx0 = this.toCell(cyl.x - cyl.radius);
    const cx1 = this.toCell(cyl.x + cyl.radius);
    const cz0 = this.toCell(cyl.z - cyl.radius);
    const cz1 = this.toCell(cyl.z + cyl.radius);
    for (let cz = cz0; cz <= cz1; cz++) {
      const row = cz * this.gridDim;
      for (let cx = cx0; cx <= cx1; cx++) {
        this.cylCells[row + cx].push(idx);
      }
    }
    return cyl;
  }

  public addDynamicBox(dyn: DynamicBoxCollider): DynamicBoxCollider {
    this.dynamicBoxes.push(dyn);
    return dyn;
  }

  public queryNearby(
    x: number,
    z: number,
    radius: number,
    outBoxes: BuildingCollider[],
    outCylinders: CylinderCollider[]
  ): void {
    outBoxes.length = 0;
    outCylinders.length = 0;

    let stamp = ++this.currentStamp;
    if (stamp === 0xffffffff) {
      this.boxStamp.fill(0);
      this.cylStamp.fill(0);
      this.currentStamp = 1;
      stamp = 1;
    }

    const cx0 = this.toCell(x - radius);
    const cx1 = this.toCell(x + radius);
    const cz0 = this.toCell(z - radius);
    const cz1 = this.toCell(z + radius);

    for (let cz = cz0; cz <= cz1; cz++) {
      const row = cz * this.gridDim;
      for (let cx = cx0; cx <= cx1; cx++) {
        const cellIdx = row + cx;
        const bList = this.boxCells[cellIdx];
        for (let i = 0; i < bList.length; i++) {
          const bi = bList[i];
          if (this.boxStamp[bi] !== stamp) {
            this.boxStamp[bi] = stamp;
            const b = this.boxes[bi];
            if (!b.disabled) outBoxes.push(b);
          }
        }
        const cList = this.cylCells[cellIdx];
        for (let i = 0; i < cList.length; i++) {
          const ci = cList[i];
          if (this.cylStamp[ci] !== stamp) {
            this.cylStamp[ci] = stamp;
            const c = this.cylinders[ci];
            if (!c.disabled) outCylinders.push(c);
          }
        }
      }
    }
  }
}

/**
 * Smooth analytic San Francisco elevation field (smooth SF hills ONLY — zero ramp step cliffs!).
 * Embarcadero (east) is flat near sea level; Nob Hill, Russian Hill,
 * and Telegraph Hill create genuine crest jumps and downhill chases.
 */
export function getTerrainHeight(x: number, z: number): number {
  // Drop-off into San Francisco Bay on the east waterfront
  if (x > BAY_SHORELINE_X) {
    const t = Math.min(1, (x - BAY_SHORELINE_X) / 14);
    return THREE.MathUtils.lerp(0, WATER_LEVEL - 4.5, t * t);
  }

  // Smooth fade to flat along Embarcadero (x > 175)
  const bayFlat = THREE.MathUtils.smoothstep(x, 225, 130);

  // Russian Hill (NW)
  const dx1 = x + 150;
  const dz1 = z + 135;
  const h1 = 23.5 * Math.exp(-(dx1 * dx1 + dz1 * dz1) / (135 * 135));

  // Nob Hill (West-Central)
  const dx2 = x + 105;
  const dz2 = z - 45;
  const h2 = 19.0 * Math.exp(-(dx2 * dx2 + dz2 * dz2) / (115 * 115));

  // Pacific Heights / Twin Peaks ridge (SW)
  const dx3 = x + 185;
  const dz3 = z - 185;
  const h3 = 21.0 * Math.exp(-(dx3 * dx3 + dz3 * dz3) / (140 * 140));

  // Telegraph Hill / Coit Tower (North-East-ish)
  const dx4 = x - 60;
  const dz4 = z + 185;
  const h4 = 15.5 * Math.exp(-(dx4 * dx4 + dz4 * dz4) / (95 * 95));

  // Subtle rolling street undulations for Midtown Madness crest airtime
  const ripple =
    (Math.sin(x * 0.022) * Math.cos(z * 0.02) + Math.sin((x - z) * 0.015) * 0.5) * 2.2;

  return Math.max(0, (h1 + h2 + h3 + h4 + Math.max(0, ripple)) * bayFlat);
}

/**
 * Smooth San Francisco hill surface normal (terrain ONLY — guaranteed continuous, never spikes at ramp edges!).
 */
export function getTerrainNormal(x: number, z: number, target = new THREE.Vector3()): THREE.Vector3 {
  const eps = 0.75;
  const hL = getTerrainHeight(x - eps, z);
  const hR = getTerrainHeight(x + eps, z);
  const hD = getTerrainHeight(x, z - eps);
  const hU = getTerrainHeight(x, z + eps);
  return target.set(hL - hR, 2 * eps, hD - hU).normalize();
}

/**
 * Directional elevation-aware stunt ramp support query.
 * Only reports `onRamp = true` when the vehicle is actually ON or ABOVE the ramp deck
 * (entered from the low entry lip `u ≈ 0` or landed onto the deck from above).
 * Approaching from the high back cliff or side walls returns `onRamp = false`, letting
 * `resolveRampSolidWalls()` bounce the car cleanly off the steel ramp wall with ZERO sky launch!
 */
export function evaluateRampSupport(
  x: number,
  y: number,
  z: number,
  radius: number,
  out: RampSupportResult = {
    onRamp: false,
    deckY: 0,
    ramp: null,
    slopeRatio: 0,
    u: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
  }
): RampSupportResult {
  out.onRamp = false;
  out.deckY = -Infinity;
  out.ramp = null;
  out.slopeRatio = 0;
  out.u = 0;
  out.normalX = 0;
  out.normalY = 1;
  out.normalZ = 0;

  const halfPadW = Math.min(0.35, radius * 0.25);

  for (let i = 0; i < STUNT_RAMPS.length; i++) {
    const r = STUNT_RAMPS[i];
    const rx = x - r.x;
    const rz = z - r.z;
    const fwd = rx * r.dirX + rz * r.dirZ;
    const right = rx * -r.dirZ + rz * r.dirX;
    const halfL = r.length * 0.5;
    const halfW = r.width * 0.5;

    if (Math.abs(right) > halfW + halfPadW) continue;
    if (fwd < -halfL - 0.35 || fwd > halfL + 0.35) continue;

    const u = THREE.MathUtils.clamp((fwd + halfL) / r.length, 0, 1);
    const baseY = getTerrainHeight(r.x, r.z);
    const deckY = baseY + u * r.height;

    // Crucial anti-teleport guard: car must be near/above the deck surface (within 0.68m climb tolerance)
    if (y >= deckY - 0.68 && deckY > out.deckY) {
      const slope = r.height / r.length;
      const invLen = 1 / Math.sqrt(slope * slope + 1);
      out.onRamp = true;
      out.deckY = deckY;
      out.ramp = r;
      out.slopeRatio = slope;
      out.u = u;
      out.normalX = -r.dirX * slope * invLen;
      out.normalY = invLen;
      out.normalZ = -r.dirZ * slope * invLen;
    }
  }

  return out;
}

const _rampHitPoint = new THREE.Vector3();

/**
 * Resolves solid collisions against every stunt ramp's high back face and angled side walls.
 * Approaching a ramp from behind or from the side collides against solid steel with sparks + crunch,
 * NEVER popping onto the deck or shooting the car into the sky!
 */
export function resolveRampSolidWalls(
  pos: THREE.Vector3,
  vel: THREE.Vector3,
  radius: number,
  onWallHit?: (pos: THREE.Vector3, speed: number, tag: ColliderTag) => void
): boolean {
  let hitAny = false;

  for (let i = 0; i < STUNT_RAMPS.length; i++) {
    const r = STUNT_RAMPS[i];
    const rx = pos.x - r.x;
    const rz = pos.z - r.z;
    const fwd = rx * r.dirX + rz * r.dirZ;
    const right = rx * -r.dirZ + rz * r.dirX;
    const halfL = r.length * 0.5;
    const halfW = r.width * 0.5;

    // Quick reject outside expanded ramp footprint
    if (fwd < -halfL - radius || fwd > halfL + radius) continue;
    if (Math.abs(right) > halfW + radius) continue;

    // Clamped point on ramp wedge footprint to check local deck height
    const clampedFwd = THREE.MathUtils.clamp(fwd, -halfL, halfL);
    const u = (clampedFwd + halfL) / r.length;
    const baseY = getTerrainHeight(r.x, r.z);
    const localDeckY = baseY + u * r.height;

    // Only collide as a solid wall when the ramp is actually taller than a low curb (>0.55m)
    // AND the car's underside is well below the deck surface!
    if (u * r.height < 0.55 || pos.y >= localDeckY - 0.58) continue;

    // Nearest point on ramp footprint in local (fwd, right) coordinates
    const clampedRight = THREE.MathUtils.clamp(right, -halfW, halfW);
    const df = fwd - clampedFwd;
    const dr = right - clampedRight;
    const distSq = df * df + dr * dr;

    if (distSq >= radius * radius) continue;

    // Compute push-out normal in local ramp (fwd, right) frame (never push out through the low entry lip unless outside)
    let nf = 0;
    let nr = 0;
    let pen = 0;

    if (distSq > 0.00001) {
      const dist = Math.sqrt(distSq);
      nf = df / dist;
      nr = dr / dist;
      pen = radius - dist;
    } else {
      // Deep overlap fallback: push out toward back wall or nearest side wall
      const dBack = halfL - fwd;
      const dLeft = halfW + right;
      const dRight = halfW - right;
      const m = Math.min(dBack, dLeft, dRight);
      if (m === dBack) {
        nf = 1;
        pen = dBack + radius;
      } else if (m === dLeft) {
        nr = -1;
        pen = dLeft + radius;
      } else {
        nr = 1;
        pen = dRight + radius;
      }
    }

    // Transform local push normal back to world XZ
    const rightX = -r.dirZ;
    const rightZ = r.dirX;
    const wx = nf * r.dirX + nr * rightX;
    const wz = nf * r.dirZ + nr * rightZ;

    pos.x += wx * pen;
    pos.z += wz * pen;
    hitAny = true;

    const vn = vel.x * wx + vel.z * wz;
    if (vn < 0) {
      const impactSpeed = -vn;
      const restitution = 0.24;
      vel.x -= (1 + restitution) * vn * wx;
      vel.z -= (1 + restitution) * vn * wz;
      vel.x *= 0.88;
      vel.z *= 0.88;
      // Guarantee hitting a ramp wall NEVER imparts upward sky-launch velocity!
      if (vel.y > 0) vel.y = 0;

      if (impactSpeed > 4.5) {
        _rampHitPoint.set(
          r.x + clampedFwd * r.dirX + clampedRight * rightX,
          pos.y + 0.65,
          r.z + clampedFwd * r.dirZ + clampedRight * rightZ
        );
        onWallHit?.(_rampHitPoint, impactSpeed, 'ramp');
      }
    }
  }

  return hitAny;
}

/**
 * Total static surface height including stunt ramp decks (used for static placement/cameras/spawns).
 * Driving physics uses `getTerrainHeight` + `evaluateRampSupport` so ramps are strictly directional!
 */
export function getSurfaceHeight(x: number, z: number): number {
  let h = getTerrainHeight(x, z);

  for (const r of STUNT_RAMPS) {
    const rx = x - r.x;
    const rz = z - r.z;
    const fwd = rx * r.dirX + rz * r.dirZ;
    const right = rx * -r.dirZ + rz * r.dirX;
    if (Math.abs(right) <= r.width * 0.5 && fwd >= -r.length * 0.5 && fwd <= r.length * 0.5) {
      const u = (fwd + r.length * 0.5) / r.length; // 0 at base, 1 at lip
      const rampY = getTerrainHeight(r.x, r.z) + u * r.height;
      if (rampY > h) {
        h = rampY;
      }
    }
  }

  return h;
}

/**
 * Computes terrain surface normal using central finite differences.
 * Uses smooth `getTerrainNormal` so distant/spawn queries never see cliff discontinuities.
 */
export function getSurfaceNormal(x: number, z: number, target = new THREE.Vector3()): THREE.Vector3 {
  return getTerrainNormal(x, z, target);
}

export function getDistrictName(x: number, z: number): string {
  if (x > 210) return 'EMBARCADERO';
  if (x > 60 && z < -110) return 'TELEGRAPH HILL';
  if (x > 40 && z >= -110 && z <= 100) return 'FINANCIAL DIST.';
  if (x <= -60 && z < -40) return 'RUSSIAN HILL';
  if (x <= -40 && z >= -40 && z <= 110) return 'NOB HILL';
  if (z > 110) return 'CIVIC / MISSION';
  return 'DOWNTOWN SF';
}
