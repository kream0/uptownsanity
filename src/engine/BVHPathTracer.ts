import * as THREE from 'three';
import { BuildingCollider, getTerrainHeight } from '../world/Terrain';

export interface BVHBoxPrimitive {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  color: [number, number, number];
  roughness: number;
  metallic: number;
}

interface BVHNode {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  left?: BVHNode;
  right?: BVHNode;
  primitives?: BVHBoxPrimitive[];
}

export interface RayHit {
  t: number;
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  color: [number, number, number];
  roughness: number;
  metallic: number;
}

function intersectAABB(
  ox: number,
  oy: number,
  oz: number,
  invDx: number,
  invDy: number,
  invDz: number,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  tMax: number
): number {
  const t1 = (minX - ox) * invDx;
  const t2 = (maxX - ox) * invDx;
  let tmin = Math.min(t1, t2);
  let tmax = Math.max(t1, t2);

  const t3 = (minY - oy) * invDy;
  const t4 = (maxY - oy) * invDy;
  tmin = Math.max(tmin, Math.min(t3, t4));
  tmax = Math.min(tmax, Math.max(t3, t4));

  const t5 = (minZ - oz) * invDz;
  const t6 = (maxZ - oz) * invDz;
  tmin = Math.max(tmin, Math.min(t5, t6));
  tmax = Math.min(tmax, Math.max(t5, t6));

  if (tmax >= Math.max(0.001, tmin) && tmin < tMax) {
    return tmin > 0.001 ? tmin : tmax;
  }
  return -1;
}

/**
 * Spatial BVH (Bounding Volume Hierarchy) Acceleration Structure + Inline Ray Queries
 * + Progressive Monte Carlo Path Tracer (RTGI, RT Reflections, RT Shadows, Stratified Blue-Noise Sampling)
 * used for:
 *  1) Real-time inline ray queries (sun visibility for Auto-Exposure EV100 & AI line-of-sight)
 *  2) Interactive Photo Mode multi-bounce Path-Traced Snapshot rendering!
 */
export class BVHPathTracer {
  private staticRoot: BVHNode | null = null;
  private dynamicPrims: BVHBoxPrimitive[] = [];
  public nodeCount = 0;

  constructor(colliders: BuildingCollider[]) {
    const palette: Array<[number, number, number]> = [
      [0.74, 0.68, 0.59],
      [0.54, 0.61, 0.68],
      [0.65, 0.36, 0.3],
      [0.62, 0.68, 0.65],
    ];
    const prims: BVHBoxPrimitive[] = colliders.map((c, i) => ({
      minX: c.minX,
      minY: -10,
      minZ: c.minZ,
      maxX: c.maxX,
      maxY: c.maxY,
      maxZ: c.maxZ,
      color: palette[i % palette.length],
      roughness: i % 2 === 0 ? 0.35 : 0.78,
      metallic: i % 2 === 0 ? 0.35 : 0.06,
    }));
    this.staticRoot = this.buildNode(prims, 0);
  }

  private buildNode(prims: BVHBoxPrimitive[], depth: number): BVHNode {
    this.nodeCount++;
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;

    for (const p of prims) {
      if (p.minX < minX) minX = p.minX;
      if (p.minY < minY) minY = p.minY;
      if (p.minZ < minZ) minZ = p.minZ;
      if (p.maxX > maxX) maxX = p.maxX;
      if (p.maxY > maxY) maxY = p.maxY;
      if (p.maxZ > maxZ) maxZ = p.maxZ;
    }

    if (prims.length <= 4 || depth >= 10) {
      return { minX, minY, minZ, maxX, maxY, maxZ, primitives: prims };
    }

    const ex = maxX - minX;
    const ez = maxZ - minZ;
    const axis = ex >= ez ? 'x' : 'z';
    const sorted = [...prims].sort((a, b) =>
      axis === 'x'
        ? (a.minX + a.maxX) * 0.5 - (b.minX + b.maxX) * 0.5
        : (a.minZ + a.maxZ) * 0.5 - (b.minZ + b.maxZ) * 0.5
    );
    const mid = Math.floor(sorted.length / 2);

    return {
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      left: this.buildNode(sorted.slice(0, mid), depth + 1),
      right: this.buildNode(sorted.slice(mid), depth + 1),
    };
  }

  /**
   * Updates TLAS dynamic vehicle bounding volumes for ray queries & photo-mode path tracing.
   */
  public setDynamicBoxes(boxes: BVHBoxPrimitive[]): void {
    this.dynamicPrims = boxes;
  }

  /**
   * Fast inline occlusion query (shadow ray / line-of-sight ray).
   */
  public isOccluded(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number
  ): boolean {
    const invDx = 1 / (Math.abs(dir.x) < 1e-6 ? 1e-6 : dir.x);
    const invDy = 1 / (Math.abs(dir.y) < 1e-6 ? 1e-6 : dir.y);
    const invDz = 1 / (Math.abs(dir.z) < 1e-6 ? 1e-6 : dir.z);

    if (this.staticRoot) {
      const stack: BVHNode[] = [this.staticRoot];
      while (stack.length > 0) {
        const node = stack.pop()!;
        const t = intersectAABB(
          origin.x,
          origin.y,
          origin.z,
          invDx,
          invDy,
          invDz,
          node.minX,
          node.minY,
          node.minZ,
          node.maxX,
          node.maxY,
          node.maxZ,
          maxDist
        );
        if (t < 0) continue;
        if (node.primitives) {
          for (const p of node.primitives) {
            const pt = intersectAABB(
              origin.x,
              origin.y,
              origin.z,
              invDx,
              invDy,
              invDz,
              p.minX,
              p.minY,
              p.minZ,
              p.maxX,
              p.maxY,
              p.maxZ,
              maxDist
            );
            if (pt > 0.001 && pt < maxDist) return true;
          }
        } else {
          if (node.left) stack.push(node.left);
          if (node.right) stack.push(node.right);
        }
      }
    }
    return false;
  }

  /**
   * Closest-hit BVH ray traversal (buildings + TLAS vehicles + analytic terrain heightfield).
   */
  public traceClosest(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist = 420
  ): RayHit | null {
    let bestT = maxDist;
    let hitPrim: BVHBoxPrimitive | null = null;

    const invDx = 1 / (Math.abs(dx) < 1e-6 ? 1e-6 : dx);
    const invDy = 1 / (Math.abs(dy) < 1e-6 ? 1e-6 : dy);
    const invDz = 1 / (Math.abs(dz) < 1e-6 ? 1e-6 : dz);

    // Traverse static city BLAS
    if (this.staticRoot) {
      const stack: BVHNode[] = [this.staticRoot];
      while (stack.length > 0) {
        const node = stack.pop()!;
        const nt = intersectAABB(
          ox,
          oy,
          oz,
          invDx,
          invDy,
          invDz,
          node.minX,
          node.minY,
          node.minZ,
          node.maxX,
          node.maxY,
          node.maxZ,
          bestT
        );
        if (nt < 0) continue;
        if (node.primitives) {
          for (const p of node.primitives) {
            const t = intersectAABB(
              ox,
              oy,
              oz,
              invDx,
              invDy,
              invDz,
              p.minX,
              p.minY,
              p.minZ,
              p.maxX,
              p.maxY,
              p.maxZ,
              bestT
            );
            if (t > 0.001 && t < bestT) {
              bestT = t;
              hitPrim = p;
            }
          }
        } else {
          if (node.left) stack.push(node.left);
          if (node.right) stack.push(node.right);
        }
      }
    }

    // Traverse dynamic vehicle TLAS
    for (const p of this.dynamicPrims) {
      const t = intersectAABB(
        ox,
        oy,
        oz,
        invDx,
        invDy,
        invDz,
        p.minX,
        p.minY,
        p.minZ,
        p.maxX,
        p.maxY,
        p.maxZ,
        bestT
      );
      if (t > 0.001 && t < bestT) {
        bestT = t;
        hitPrim = p;
      }
    }

    // Check ground plane / SF hill terrain march if ray points downward
    if (dy < -0.005) {
      const step = 3.5;
      for (let t = 0.5; t < Math.min(bestT, 180); t += step) {
        const rx = ox + dx * t;
        const ry = oy + dy * t;
        const rz = oz + dz * t;
        const gh = getTerrainHeight(rx, rz);
        if (ry <= gh) {
          bestT = t;
          return {
            t,
            px: rx,
            py: gh + 0.02,
            pz: rz,
            nx: 0,
            ny: 1,
            nz: 0,
            color: [0.19, 0.21, 0.24],
            roughness: 0.42,
            metallic: 0.08,
          };
        }
      }
    }

    if (!hitPrim) return null;

    const px = ox + dx * bestT;
    const py = oy + dy * bestT;
    const pz = oz + dz * bestT;

    // Box face normal
    const eps = 0.04;
    let nx = 0,
      ny = 0,
      nz = 0;
    if (Math.abs(px - hitPrim.minX) < eps) nx = -1;
    else if (Math.abs(px - hitPrim.maxX) < eps) nx = 1;
    else if (Math.abs(py - hitPrim.maxY) < eps) ny = 1;
    else if (Math.abs(py - hitPrim.minY) < eps) ny = -1;
    else if (Math.abs(pz - hitPrim.minZ) < eps) nz = -1;
    else nz = 1;

    return {
      t: bestT,
      px,
      py,
      pz,
      nx,
      ny,
      nz,
      color: hitPrim.color,
      roughness: hitPrim.roughness,
      metallic: hitPrim.metallic,
    };
  }

  /**
   * Renders a multi-bounce Monte Carlo Path-Traced Photo-Mode preview onto targetCanvas
   * featuring RT Shadows, RT Reflections (Fresnel), RTGI color bleeding, and Blue-Noise/R2 stratified jitter!
   */
  public renderPathTracedPreview(
    targetCanvas: HTMLCanvasElement,
    camera: THREE.PerspectiveCamera,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    skyColor: THREE.Color,
    samplesPerPixel = 4
  ): void {
    const w = targetCanvas.width;
    const h = targetCanvas.height;
    const ctx = targetCanvas.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    const data = img.data;

    camera.updateMatrixWorld();
    const camPos = camera.position;
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const aspect = w / h;
    const sunVec = sunDir.clone().normalize();
    const tmpOrigin = new THREE.Vector3();

    // R2 low-discrepancy blue-noise-like sequence
    const phi2 = 1.324717957244746;
    const a1 = 1 / phi2;
    const a2 = 1 / (phi2 * phi2);

    const sampleSky = (dx: number, dy: number, dz: number): [number, number, number] => {
      const t = THREE.MathUtils.clamp(dy * 0.5 + 0.5, 0, 1);
      const sunDot = Math.max(0, dx * sunVec.x + dy * sunVec.y + dz * sunVec.z);
      const mie = Math.pow(sunDot, 16) * 1.4;
      return [
        THREE.MathUtils.lerp(0.85, skyColor.r, t) + sunColor.r * mie,
        THREE.MathUtils.lerp(0.75, skyColor.g, t) + sunColor.g * mie,
        THREE.MathUtils.lerp(0.68, skyColor.b, t) + sunColor.b * mie,
      ];
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let accR = 0,
          accG = 0,
          accB = 0;

        for (let s = 0; s < samplesPerPixel; s++) {
          const idx = (y * w + x) * samplesPerPixel + s;
          const jx = ((idx * a1) % 1) - 0.5;
          const jy = ((idx * a2) % 1) - 0.5;

          const ndcX = ((x + 0.5 + jx) / w) * 2 - 1;
          const ndcY = 1 - ((y + 0.5 + jy) / h) * 2;

          let rdx = forward.x + right.x * ndcX * aspect * tanHalfFov + up.x * ndcY * tanHalfFov;
          let rdy = forward.y + right.y * ndcX * aspect * tanHalfFov + up.y * ndcY * tanHalfFov;
          let rdz = forward.z + right.z * ndcX * aspect * tanHalfFov + up.z * ndcY * tanHalfFov;
          const invLen = 1 / Math.hypot(rdx, rdy, rdz);
          rdx *= invLen;
          rdy *= invLen;
          rdz *= invLen;

          let ox = camPos.x,
            oy = camPos.y,
            oz = camPos.z;
          let thrR = 1,
            thrG = 1,
            thrB = 1;
          let radR = 0,
            radG = 0,
            radB = 0;

          // 2-bounce Path Tracing (Direct RT Shadows + Glossy RT Reflections + Diffuse RTGI Bounce!)
          for (let bounce = 0; bounce < 2; bounce++) {
            const hit = this.traceClosest(ox, oy, oz, rdx, rdy, rdz);
            if (!hit) {
              const sky = sampleSky(rdx, rdy, rdz);
              radR += thrR * sky[0];
              radG += thrG * sky[1];
              radB += thrB * sky[2];
              break;
            }

            // Direct sun ray-traced shadow query
            const ndotl = Math.max(0, hit.nx * sunVec.x + hit.ny * sunVec.y + hit.nz * sunVec.z);
            if (ndotl > 0) {
              tmpOrigin.set(
                hit.px + hit.nx * 0.08,
                hit.py + hit.ny * 0.08,
                hit.pz + hit.nz * 0.08
              );
              const inShadow = this.isOccluded(tmpOrigin, sunVec, 340);
              if (!inShadow) {
                const direct = ndotl * 1.9;
                radR += thrR * hit.color[0] * sunColor.r * direct;
                radG += thrG * hit.color[1] * sunColor.g * direct;
                radB += thrB * hit.color[2] * sunColor.b * direct;
              }
            }

            // Fresnel specular reflection vs diffuse GI bounce
            const ndotv = Math.max(0, -(rdx * hit.nx + rdy * hit.ny + rdz * hit.nz));
            const fresnel = 0.04 + 0.96 * Math.pow(1 - ndotv, 4);
            const specProb = Math.min(0.85, (1 - hit.roughness) * 0.65 + fresnel * 0.45);
            const isSpec = ((idx * 0.6180339 + bounce * 0.37) % 1) < specProb;

            if (isSpec) {
              const dot2 = 2 * (rdx * hit.nx + rdy * hit.ny + rdz * hit.nz);
              rdx = rdx - dot2 * hit.nx + jx * hit.roughness * 0.35;
              rdy = rdy - dot2 * hit.ny + jy * hit.roughness * 0.35;
              rdz = rdz - dot2 * hit.nz;
              thrR *= THREE.MathUtils.lerp(0.85, hit.color[0], hit.metallic);
              thrG *= THREE.MathUtils.lerp(0.85, hit.color[1], hit.metallic);
              thrB *= THREE.MathUtils.lerp(0.85, hit.color[2], hit.metallic);
            } else {
              // Cosine-biased hemisphere RTGI bounce
              rdx = hit.nx + jx * 1.25;
              rdy = hit.ny + 0.45 + jy * 0.9;
              rdz = hit.nz + ((jx + jy) * 0.7);
              thrR *= hit.color[0] * 0.78;
              thrG *= hit.color[1] * 0.78;
              thrB *= hit.color[2] * 0.78;
            }
            const nl = 1 / Math.max(1e-5, Math.hypot(rdx, rdy, rdz));
            rdx *= nl;
            rdy *= nl;
            rdz *= nl;
            ox = hit.px + hit.nx * 0.08;
            oy = hit.py + hit.ny * 0.08;
            oz = hit.pz + hit.nz * 0.08;
          }

          accR += radR;
          accG += radG;
          accB += radB;
        }

        // ACES Filmic tone map + sRGB gamma
        const invS = 1 / samplesPerPixel;
        const tm = (v: number) => {
          const x1 = v * invS * 0.85;
          const mapped = (x1 * (2.51 * x1 + 0.03)) / (x1 * (2.43 * x1 + 0.59) + 0.14);
          return Math.round(Math.pow(THREE.MathUtils.clamp(mapped, 0, 1), 1 / 2.2) * 255);
        };

        const p = (y * w + x) * 4;
        data[p] = tm(accR);
        data[p + 1] = tm(accG);
        data[p + 2] = tm(accB);
        data[p + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
  }
}
