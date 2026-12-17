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

export interface BuildingCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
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

export const STUNT_RAMPS: StuntRamp[] = [
  // Embarcadero waterfront jump ramp facing north
  { x: 3 * BLOCK_STRIDE, z: 42, dirX: 0, dirZ: -1, length: 16, width: 7.5, height: 3.1 },
  // Park plaza ramp facing east
  { x: -42, z: 1 * BLOCK_STRIDE, dirX: 1, dirZ: 0, length: 15, width: 7.5, height: 2.9 },
  // Market Ave stunt ramp facing west toward Nob Hill
  { x: 126, z: 0, dirX: -1, dirZ: 0, length: 15, width: 7.5, height: 2.8 },
];

/**
 * Smooth analytic San Francisco elevation field.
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
 * Total driveable surface height including stunt ramps.
 */
export function getSurfaceHeight(x: number, z: number): number {
  let h = getTerrainHeight(x, z);

  for (const r of STUNT_RAMPS) {
    const rx = x - r.x;
    const rz = z - r.z;
    // Project onto ramp forward & right axes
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
 */
export function getSurfaceNormal(x: number, z: number, target = new THREE.Vector3()): THREE.Vector3 {
  const eps = 0.75;
  const hL = getSurfaceHeight(x - eps, z);
  const hR = getSurfaceHeight(x + eps, z);
  const hD = getSurfaceHeight(x, z - eps);
  const hU = getSurfaceHeight(x, z + eps);
  return target.set(hL - hR, 2 * eps, hD - hU).normalize();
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
