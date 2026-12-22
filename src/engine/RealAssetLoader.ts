/// <reference types="vite/client" />
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export interface LoadedPBRSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  metalnessMap?: THREE.Texture;
  emissiveMap?: THREE.Texture;
}

export interface LoadTextureOptions {
  isColor?: boolean;
  repeatX?: number;
  repeatY?: number;
  rotation?: number;
  fallbackRelPath?: string;
}

const BASE = import.meta.env.BASE_URL || '/';

const texLoader = new THREE.TextureLoader();
const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);
const ktx2Loader = new KTX2Loader();
ktx2Loader.setTranscoderPath(`${BASE}basis/`);
gltfLoader.setKTX2Loader(ktx2Loader);
const hdrLoader = new HDRLoader();

let ktx2Initialized = false;

const texCache = new Map<string, THREE.Texture>();
const ktx2TexCache = new Map<string, Promise<THREE.Texture>>();
const glbCache = new Map<string, Promise<GLTF>>();
const hdriRawCache = new Map<string, Promise<THREE.DataTexture>>();

const IS_SW_GPU = (() => {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return false;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const r = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /swiftshader|llvmpipe|software|mesa offscreen|basic render/i.test(r);
  } catch {
    return false;
  }
})();

let currentAnisotropy = IS_SW_GPU ? 1 : 4;
const trackedTextures = new Set<THREE.Texture>();

let bootTotalAssets = 0;
let bootLoadedAssets = 0;
const pendingBootPromises = new Set<Promise<void>>();

function trackBootPromise<T>(promise: Promise<T>): Promise<T> {
  bootTotalAssets++;
  const settled: Promise<void> = promise
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      bootLoadedAssets++;
      pendingBootPromises.delete(settled);
    });
  pendingBootPromises.add(settled);
  return promise;
}

/**
 * Returns real-time startup loading progress across all GLB, HDRI, and PBR texture fetches.
 */
export function getBootAssetProgress(): { loaded: number; total: number; ratio: number } {
  const total = bootTotalAssets;
  const loaded = Math.min(bootLoadedAssets, total);
  return {
    loaded,
    total,
    ratio: total <= 0 ? 1 : Math.min(1, loaded / total),
  };
}

/**
 * Resolves once all currently queued boot assets (GLBs, HDRIs, PBR textures) have settled,
 * capped cleanly by `timeoutMs` so slow networks never stall boot.
 */
export async function whenBootAssetsReady(timeoutMs = 6000): Promise<void> {
  if (pendingBootPromises.size === 0) return;
  const deadline = performance.now() + Math.max(100, timeoutMs);
  // Loop up to 3 passes in case a loaded GLB/arch kit triggers follow-up loads immediately after city build.
  for (let pass = 0; pass < 3; pass++) {
    const snapshot = Array.from(pendingBootPromises);
    if (snapshot.length === 0) return;
    const remaining = Math.max(10, deadline - performance.now());
    let timedOut = false;
    await Promise.race([
      Promise.allSettled(snapshot),
      new Promise<void>((resolve) =>
        setTimeout(() => {
          timedOut = true;
          resolve();
        }, remaining)
      ),
    ]);
    if (timedOut || pendingBootPromises.size === 0) return;
  }
}

/**
 * Dynamically updates anisotropic filtering across all cached and future PBR/GLB textures
 * to match the active hardware quality tier (Ultra 8, High 4, Medium 2, Low 1).
 */
export function setTextureAnisotropy(level: number): void {
  const clamped = Math.max(1, Math.min(16, Math.round(level)));
  currentAnisotropy = IS_SW_GPU ? 1 : clamped;
  for (const tex of trackedTextures) {
    if (tex.anisotropy !== currentAnisotropy) {
      tex.anisotropy = currentAnisotropy;
      if (tex.image != null) {
        tex.needsUpdate = true;
      }
    }
  }
}

/**
 * Initializes GPU-compressed texture transcoding (Basis Universal / KTX2) for both
 * standalone textures and GLTF/GLB assets. Must be called immediately after
 * `await renderer.init()` on WebGPURenderer (or after creating a WebGLRenderer).
 */
export function initAssetLoaders(renderer: THREE.WebGLRenderer | WebGPURenderer): KTX2Loader {
  ktx2Loader.setTranscoderPath(`${BASE}basis/`);
  ktx2Loader.detectSupport(renderer);
  gltfLoader.setKTX2Loader(ktx2Loader);
  ktx2Initialized = true;
  return ktx2Loader;
}

export function getKTX2Loader(): KTX2Loader {
  return ktx2Loader;
}

export function isKTX2Ready(): boolean {
  return ktx2Initialized;
}

export function disposeAssetLoaders(): void {
  ktx2Loader.dispose();
  ktx2Initialized = false;
  ktx2TexCache.clear();
}

function configureTexture<T extends THREE.Texture>(
  tex: T,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1,
  rotation = 0
): T {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (rotation !== 0) {
    tex.center.set(0.5, 0.5);
    tex.rotation = rotation;
  }
  tex.anisotropy = currentAnisotropy;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (tex.image != null) {
    tex.needsUpdate = true;
  }
  trackedTextures.add(tex);
  return tex;
}

function loadCachedTexture(
  relPath: string,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1,
  rotation = 0
): THREE.Texture {
  const key = `${relPath}|${repeatX}|${repeatY}|${rotation.toFixed(3)}`;
  const existing = texCache.get(key);
  if (existing) return existing;

  const url = `${BASE}assets/textures/${relPath}`;
  let resolveTex!: () => void;
  const texPromise = new Promise<void>((resolve) => {
    resolveTex = resolve;
  });
  trackBootPromise(texPromise);

  const tex = texLoader.load(
    url,
    () => {
      tex.anisotropy = currentAnisotropy;
      resolveTex();
    },
    undefined,
    () => {
      resolveTex();
    }
  );
  configureTexture(tex, isColor, repeatX, repeatY, rotation);
  texCache.set(key, tex);
  return tex;
}

/**
 * Loads a Basis/UASTC/ETC1S `.ktx2` texture asynchronously with automatic `.webp`
 * fallback if KTX2 hasn't been initialized yet or the `.ktx2` file is unavailable.
 */
export function loadKTX2Texture(
  relPath: string,
  opts?: LoadTextureOptions
): Promise<THREE.Texture> {
  const isColor = opts?.isColor ?? true;
  const rx = opts?.repeatX ?? 1;
  const ry = opts?.repeatY ?? 1;
  const rot = opts?.rotation ?? 0;

  const ktx2Rel = /\.(ktx2|webp|png|jpe?g)$/i.test(relPath)
    ? relPath.replace(/\.(webp|png|jpe?g)$/i, '.ktx2')
    : `${relPath}.ktx2`;
  const webpRel =
    opts?.fallbackRelPath ??
    (/\.(ktx2|webp|png|jpe?g)$/i.test(relPath)
      ? relPath.replace(/\.(ktx2|png|jpe?g)$/i, '.webp')
      : `${relPath}.webp`);

  const key = `${ktx2Rel}|${webpRel}|${isColor ? 1 : 0}|${rx}|${ry}|${rot.toFixed(3)}`;
  const existing = ktx2TexCache.get(key);
  if (existing) return existing;

  const loadWebpFallback = () =>
    texLoader
      .loadAsync(`${BASE}assets/textures/${webpRel}`)
      .then((tex) => configureTexture(tex, isColor, rx, ry, rot));

  const promise: Promise<THREE.Texture> = trackBootPromise(
    ktx2Initialized
      ? ktx2Loader
          .loadAsync(`${BASE}assets/textures/${ktx2Rel}`)
          .then((tex) => configureTexture(tex, isColor, rx, ry, rot))
          .catch(() => loadWebpFallback())
      : loadWebpFallback()
  );

  ktx2TexCache.set(key, promise);
  return promise;
}

/**
 * Loads a real photoscanned CC0 PBR texture set (Poly Haven / ambientCG, WebP-optimized)
 * asynchronously without ever stalling the main thread.
 */
export function loadRealPBRSet(
  prefix: string,
  opts?: {
    hasMetal?: boolean;
    hasEmissive?: boolean;
    repeatX?: number;
    repeatY?: number;
    rotation?: number;
  }
): LoadedPBRSet {
  const rx = opts?.repeatX ?? 1;
  const ry = opts?.repeatY ?? 1;
  const rot = opts?.rotation ?? 0;

  const set: LoadedPBRSet = {
    map: loadCachedTexture(`${prefix}_color.webp`, true, rx, ry, rot),
    normalMap: loadCachedTexture(`${prefix}_normal.webp`, false, rx, ry, rot),
    roughnessMap: loadCachedTexture(`${prefix}_rough.webp`, false, rx, ry, rot),
  };
  if (opts?.hasMetal) {
    set.metalnessMap = loadCachedTexture(`${prefix}_metal.webp`, false, rx, ry, rot);
  }
  if (opts?.hasEmissive) {
    set.emissiveMap = loadCachedTexture(`${prefix}_emissive.webp`, true, rx, ry, rot);
  }
  return set;
}

export type V6PBRTextureName =
  | 'asphalt_02'
  | 'asphalt_pit_lane'
  | 'brick_pavement_02'
  | 'concrete_pavement'
  | 'brick_wall_02'
  | 'blue_plaster_weathered'
  | 'cobblestone_01'
  | 'aerial_grass_rock'
  | 'wood_plank';

/**
 * Loads a v6.1.0 Poly Haven CC0 1K photoscanned PBR WebP texture set from
 * `public/assets/textures/v6/${name}_{color,normal,rough}.webp` with proper sRGB/linear
 * colorSpace, wrapping, boot progress tracking, and hardware-adaptive anisotropy.
 */
export function loadRealPBRSetV6(
  name: V6PBRTextureName | string,
  opts?: {
    repeatX?: number;
    repeatY?: number;
    rotation?: number;
  }
): LoadedPBRSet {
  const rx = opts?.repeatX ?? 1;
  const ry = opts?.repeatY ?? 1;
  const rot = opts?.rotation ?? 0;
  return {
    map: loadCachedTexture(`v6/${name}_color.webp`, true, rx, ry, rot),
    normalMap: loadCachedTexture(`v6/${name}_normal.webp`, false, rx, ry, rot),
    roughnessMap: loadCachedTexture(`v6/${name}_rough.webp`, false, rx, ry, rot),
  };
}

/**
 * Loads a real 16-bit unclipped CC0 photographic Poly Haven HDRI asynchronously.
 */
export function loadRealHDRITexture(tod: 'golden' | 'noon' | 'dusk' | 'night'): Promise<THREE.DataTexture> {
  const existing = hdriRawCache.get(tod);
  if (existing) return existing;

  const url = `${BASE}assets/hdri/${tod}.hdr`;
  const promise = trackBootPromise(
    hdrLoader.loadAsync(url).then((tex) => {
      // Soft-knee compress extreme raw sun/moon radiance spikes (50..400+ in raw .hdr)
      // so photographic skies stay rich without blinding bloom/anamorphic whiteouts!
      const raw = tex.image?.data as Uint16Array | Float32Array | undefined;
      if (raw && raw.length > 0) {
        const knee = tod === 'night' ? 1.15 : 1.75;
        const head = tod === 'night' ? 0.65 : 1.15;
        if (raw instanceof Uint16Array) {
          for (let i = 0; i < raw.length; i++) {
            if ((i & 3) === 3) continue; // skip alpha
            const v = THREE.DataUtils.fromHalfFloat(raw[i]);
            if (v > knee) {
              const c = knee + Math.tanh((v - knee) * 0.35) * head;
              raw[i] = THREE.DataUtils.toHalfFloat(c);
            }
          }
        } else if (raw instanceof Float32Array) {
          for (let i = 0; i < raw.length; i++) {
            if ((i & 3) === 3) continue;
            const v = raw[i];
            if (v > knee) {
              raw[i] = knee + Math.tanh((v - knee) * 0.35) * head;
            }
          }
        }
        tex.needsUpdate = true;
      }
      tex.mapping = THREE.EquirectangularReflectionMapping;
      return tex;
    })
  );
  hdriRawCache.set(tod, promise);
  return promise;
}

/**
 * Loads a meshopt-compressed sculpted 3D GLB model once and caches the parsed scene for instant cloning.
 */
export function loadSculptedGLB(filename: string): Promise<GLTF> {
  const existing = glbCache.get(filename);
  if (existing) return existing;

  const url = `${BASE}assets/models/${filename}`;
  const promise = trackBootPromise(
    gltfLoader.loadAsync(url).then((gltf) => {
      gltf.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          const sm = m as THREE.MeshStandardMaterial | undefined;
          if (!sm) continue;
          for (const t of [sm.map, sm.normalMap, sm.roughnessMap, sm.metalnessMap, sm.emissiveMap, sm.aoMap]) {
            if (t) {
              t.anisotropy = currentAnisotropy;
              trackedTextures.add(t);
            }
          }
        }
      });
      return gltf;
    })
  );
  glbCache.set(filename, promise);
  return promise;
}

/**
 * Safely de-quantizes Meshopt / KHR_mesh_quantization (normalized Int16/Uint16) GLB geometry into
 * unquantized Float32Array attributes and bakes mesh.matrixWorld so translate()/scale() never clamp to [-1, 1].
 */
export function extractBakedFloat32Geometry(mesh: THREE.Mesh): THREE.BufferGeometry {
  const src = mesh.geometry;
  const geo = new THREE.BufferGeometry();
  const posAttr = src.attributes.position as THREE.BufferAttribute;
  const count = posAttr.count;

  const posOut = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
    posOut[i * 3] = v.x;
    posOut[i * 3 + 1] = v.y;
    posOut[i * 3 + 2] = v.z;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(posOut, 3));

  const normAttr = src.attributes.normal as THREE.BufferAttribute | undefined;
  if (normAttr) {
    const normOut = new Float32Array(count * 3);
    const nMat = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(normAttr, i).applyMatrix3(nMat).normalize();
      normOut[i * 3] = v.x;
      normOut[i * 3 + 1] = v.y;
      normOut[i * 3 + 2] = v.z;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
  }

  const uvAttr = src.attributes.uv as THREE.BufferAttribute | undefined;
  if (uvAttr) {
    const uvOut = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      uvOut[i * 2] = uvAttr.getX(i);
      uvOut[i * 2 + 1] = uvAttr.getY(i);
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvOut, 2));
  }

  if (src.index) {
    geo.setIndex(src.index.clone());
  }
  if (!normAttr) {
    geo.computeVertexNormals();
  }
  return geo;
}

/**
 * Merges a multi-mesh GLB prop (e.g. NVIDIA USDCraft-10K) into a single unquantized Float32
 * BufferGeometry with per-vertex material colors baked in, centered on X/Z, grounded on y=0,
 * and uniformly scaled to targetHeight — ready for 1-draw-call THREE.InstancedMesh!
 */
export function extractMergedPropGeometry(
  root: THREE.Object3D,
  targetHeight: number,
  opts?: { skipMatSubstr?: string[]; onlyMatSubstr?: string[]; rotateY?: number }
): THREE.BufferGeometry | null {
  root.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  const skip = opts?.skipMatSubstr?.map((s) => s.toLowerCase()) ?? [];
  const only = opts?.onlyMatSubstr?.map((s) => s.toLowerCase()) ?? [];

  // Measure full un-filtered model bounding box first so filtered sub-parts (e.g. lamp lens vs pole) share exact origin & scale!
  const fullBox = new THREE.Box3();
  const tmpV = new THREE.Vector3();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const pos = obj.geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      tmpV.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      fullBox.expandByPoint(tmpV);
    }
  });
  if (fullBox.isEmpty()) return null;

  const fullH = Math.max(0.01, fullBox.max.y - fullBox.min.y);
  const scale = targetHeight / fullH;
  const cx = (fullBox.min.x + fullBox.max.x) * 0.5;
  const minY = fullBox.min.y;
  const cz = (fullBox.min.z + fullBox.max.z) * 0.5;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawMat = (Array.isArray(obj.material) ? obj.material[0] : obj.material) as THREE.MeshStandardMaterial;
    const mName = (rawMat?.name || '').toLowerCase();
    if (skip.length > 0 && skip.some((s) => mName.includes(s))) return;
    if (only.length > 0 && !only.some((s) => mName.includes(s))) return;

    const baked = extractBakedFloat32Geometry(obj);
    const nonIdx = baked.index ? baked.toNonIndexed() : baked;
    if (nonIdx !== baked) baked.dispose();

    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
    // Strip extra attributes so every part has identical (position, normal, color) layout
    for (const key of Object.keys(nonIdx.attributes)) {
      if (key !== 'position' && key !== 'normal') {
        nonIdx.deleteAttribute(key);
      }
    }

    const posAttr = nonIdx.attributes.position as THREE.BufferAttribute;
    const count = posAttr.count;
    const col = rawMat?.color ? rawMat.color.clone() : new THREE.Color(0xcccccc);
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    nonIdx.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(nonIdx);
  });

  if (parts.length === 0) return null;
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!merged) return null;

  merged.translate(-cx, -minY, -cz);
  if (opts?.rotateY) merged.rotateY(opts.rotateY);
  merged.scale(scale, scale, scale);
  merged.computeBoundingSphere();
  return merged;
}

export interface MaterialBucketPart {
  materialName: string;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
}

export interface ModularArchKit {
  filename: string;
  parts: MaterialBucketPart[];
  byMaterial: Map<string, MaterialBucketPart>;
  bbox: THREE.Box3;
  size: THREE.Vector3;
}

const archKitCache = new Map<string, Promise<ModularArchKit>>();

function ensureCubicUVs(geo: THREE.BufferGeometry, uvScale = 0.25): void {
  if (geo.attributes.uv) return;
  const pos = geo.attributes.position as THREE.BufferAttribute;
  let norm = geo.attributes.normal as THREE.BufferAttribute | undefined;
  if (!norm) {
    geo.computeVertexNormals();
    norm = geo.attributes.normal as THREE.BufferAttribute;
  }
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const nz = Math.abs(norm.getZ(i));
    if (nz >= nx && nz >= ny) {
      uvs[i * 2] = px * uvScale;
      uvs[i * 2 + 1] = py * uvScale;
    } else if (nx >= ny && nx >= nz) {
      uvs[i * 2] = pz * uvScale;
      uvs[i * 2 + 1] = py * uvScale;
    } else {
      uvs[i * 2] = px * uvScale;
      uvs[i * 2 + 1] = pz * uvScale;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

function normalizeBucketGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.attributes.normal) geo.computeVertexNormals();
  ensureCubicUVs(geo, 0.25);
  for (const key of Object.keys(geo.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      geo.deleteAttribute(key);
    }
  }
  return geo;
}

/**
 * Extracts de-quantized Float32 geometries grouped by named material slot while preserving
 * `position`, `normal`, `uv` (`TEXCOORD_0`), and original glTF PBR material properties
 * (`map`, `normalMap`, `roughnessMap`, `metalnessMap`, `clearcoat`, `transmission`, `alphaTest`).
 * Designed for low-draw-call `THREE.InstancedMesh` modular architecture & street props!
 */
export function extractMaterialBucketGeometries(
  root: THREE.Object3D,
  opts?: {
    normalizeToHeight?: number;
    groundAtZero?: boolean;
    centerXZ?: boolean;
    rotateY?: number;
  }
): MaterialBucketPart[] {
  root.updateMatrixWorld(true);

  const buckets = new Map<
    string,
    { material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial; geos: THREE.BufferGeometry[] }
  >();

  let unnamedCounter = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawMats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const baked = extractBakedFloat32Geometry(obj);

    if (rawMats.length === 1 || baked.groups.length === 0) {
      const mat = rawMats[0] as THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
      const matName = mat?.name || `material_${unnamedCounter++}`;
      normalizeBucketGeometry(baked);
      let entry = buckets.get(matName);
      if (!entry) {
        entry = { material: mat, geos: [] };
        buckets.set(matName, entry);
      }
      entry.geos.push(baked);
      return;
    }

    // Split multi-group mesh cleanly into per-material sub-geometries
    const nonIdx = baked.index ? baked.toNonIndexed() : baked;
    if (nonIdx !== baked) baked.dispose();
    normalizeBucketGeometry(nonIdx);
    const pos = nonIdx.attributes.position as THREE.BufferAttribute;
    const norm = nonIdx.attributes.normal as THREE.BufferAttribute;
    const uv = nonIdx.attributes.uv as THREE.BufferAttribute;

    for (const grp of nonIdx.groups) {
      const mat = rawMats[grp.materialIndex ?? 0] as THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
      const matName = mat?.name || `material_${unnamedCounter++}`;
      const start = grp.start;
      const count = grp.count === Infinity ? pos.count - start : grp.count;
      if (count <= 0) continue;

      const sub = new THREE.BufferGeometry();
      sub.setAttribute('position', new THREE.BufferAttribute(new Float32Array((pos.array as Float32Array).subarray(start * 3, (start + count) * 3)), 3));
      sub.setAttribute('normal', new THREE.BufferAttribute(new Float32Array((norm.array as Float32Array).subarray(start * 3, (start + count) * 3)), 3));
      sub.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((uv.array as Float32Array).subarray(start * 2, (start + count) * 2)), 2));

      let entry = buckets.get(matName);
      if (!entry) {
        entry = { material: mat, geos: [] };
        buckets.set(matName, entry);
      }
      entry.geos.push(sub);
    }
    nonIdx.dispose();
  });

  const parts: MaterialBucketPart[] = [];
  const fullBox = new THREE.Box3();

  for (const [materialName, entry] of buckets.entries()) {
    let finalGeo: THREE.BufferGeometry | null = null;
    if (entry.geos.length === 1) {
      finalGeo = entry.geos[0];
    } else {
      const prepared = entry.geos.map((g) => {
        const ni = g.index ? g.toNonIndexed() : g;
        if (ni !== g) g.dispose();
        return ni;
      });
      finalGeo = mergeGeometries(prepared, false);
      prepared.forEach((g) => g.dispose());
    }
    if (!finalGeo) continue;
    finalGeo.computeBoundingBox();
    if (finalGeo.boundingBox) fullBox.union(finalGeo.boundingBox);
    parts.push({
      materialName,
      geometry: finalGeo,
      material: entry.material,
    });
  }

  if (parts.length > 0 && !fullBox.isEmpty() && (opts?.centerXZ || opts?.groundAtZero || opts?.rotateY || opts?.normalizeToHeight)) {
    const cx = opts.centerXZ ? (fullBox.min.x + fullBox.max.x) * 0.5 : 0;
    const minY = opts.groundAtZero ? fullBox.min.y : 0;
    const cz = opts.centerXZ ? (fullBox.min.z + fullBox.max.z) * 0.5 : 0;
    const fullH = Math.max(fullBox.max.y - fullBox.min.y, 0.01);
    const scale = opts.normalizeToHeight ? opts.normalizeToHeight / fullH : 1;

    for (const part of parts) {
      if (cx !== 0 || minY !== 0 || cz !== 0) part.geometry.translate(-cx, -minY, -cz);
      if (opts.rotateY) part.geometry.rotateY(opts.rotateY);
      if (scale !== 1) part.geometry.scale(scale, scale, scale);
    }
  }

  for (const part of parts) {
    part.geometry.computeBoundingBox();
    part.geometry.computeBoundingSphere();
  }

  return parts;
}

/**
 * Loads and caches a modular 3D San Francisco architectural kit from `public/assets/models/arch/`
 * split into de-quantized Float32 per-material geometry buckets with preserved `TEXCOORD_0` UVs,
 * normals, and exact metric dimensions ready for `THREE.InstancedMesh` placement.
 */
export function loadModularArchKit(filename: string): Promise<ModularArchKit> {
  const relPath = filename.startsWith('arch/') ? filename : `arch/${filename}`;
  const existing = archKitCache.get(relPath);
  if (existing) return existing;

  const promise = loadSculptedGLB(relPath).then((gltf) => {
    const parts = extractMaterialBucketGeometries(gltf.scene);
    const byMaterial = new Map<string, MaterialBucketPart>();
    const bbox = new THREE.Box3();
    for (const p of parts) {
      byMaterial.set(p.materialName, p);
      if (p.geometry.boundingBox) bbox.union(p.geometry.boundingBox);
    }
    const size = new THREE.Vector3();
    if (!bbox.isEmpty()) bbox.getSize(size);
    return { filename: relPath, parts, byMaterial, bbox, size };
  });

  archKitCache.set(relPath, promise);
  return promise;
}

export type InstancedPropBucketKind = 'decal' | 'glass' | 'metal' | 'gloss_coat' | 'satin_matte';

export interface InstancedPropPart {
  bucketKey: string;
  kind: InstancedPropBucketKind;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
}

interface OpaqueSubPart {
  geo: THREE.BufferGeometry;
  tris: number;
  metalness: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
}

function buildVertexColoredBucket(
  bucketKey: string,
  kind: 'metal' | 'gloss_coat' | 'satin_matte',
  items: OpaqueSubPart[]
): InstancedPropPart | null {
  if (items.length === 0) return null;
  const geos = items.map((it) => it.geo);
  const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
  if (geos.length > 1) geos.forEach((g) => g.dispose());
  if (!merged) return null;

  let wSum = 0;
  let metalAcc = 0;
  let roughAcc = 0;
  let coatAcc = 0;
  let coatRoughAcc = 0;
  for (const it of items) {
    const w = Math.max(1, it.tris);
    wSum += w;
    metalAcc += it.metalness * w;
    roughAcc += it.roughness * w;
    coatAcc += it.clearcoat * w;
    coatRoughAcc += it.clearcoatRoughness * w;
  }
  const avgMetal = metalAcc / wSum;
  const avgRough = roughAcc / wSum;
  const avgCoat = coatAcc / wSum;
  const avgCoatRough = coatRoughAcc / wSum;

  const material =
    avgCoat >= 0.15
      ? new THREE.MeshPhysicalMaterial({
          name: bucketKey,
          color: 0xffffff,
          vertexColors: true,
          metalness: avgMetal,
          roughness: avgRough,
          clearcoat: avgCoat,
          clearcoatRoughness: Math.max(0.06, avgCoatRough),
        })
      : new THREE.MeshStandardMaterial({
          name: bucketKey,
          color: 0xffffff,
          vertexColors: true,
          metalness: avgMetal,
          roughness: avgRough,
        });

  return { bucketKey, kind, geometry: merged, material };
}

/**
 * Extracts normalized, grounded, full-PBR instanced geometry buckets from a multi-material GLB prop
 * (such as NVIDIA USDCraft-10K street furniture), while keeping draw calls lean:
 *   - Textured decals (`map` / `alphaTest`) and transmissive/transparent glass keep exact dedicated
 *     buckets with `TEXCOORD_0` (`uv`), `alphaTest`, `map`, and original PBR parameters intact.
 *   - Untextured opaque sub-meshes collapse into at most `maxOpaqueBuckets` (default `2`) physically
 *     distinct vertex-colored PBR buckets (`metal`, `gloss_coat`, `satin_matte`).
 * All returned parts share the exact full-model centerXZ / groundAtZero / scale transform so a
 * single array of `InstancedMesh` matrices aligns every bucket to the millimeter.
 */
export function extractInstancedPropParts(
  root: THREE.Object3D,
  targetHeight: number,
  opts?: {
    skipMatSubstr?: string[];
    onlyMatSubstr?: string[];
    rotateY?: number;
    maxOpaqueBuckets?: 1 | 2 | 3;
  }
): InstancedPropPart[] {
  root.updateMatrixWorld(true);
  const fullBox = new THREE.Box3().setFromObject(root);
  if (fullBox.isEmpty()) return [];

  const fullH = Math.max(fullBox.max.y - fullBox.min.y, 0.01);
  const scale = targetHeight / fullH;
  const cx = (fullBox.min.x + fullBox.max.x) * 0.5;
  const minY = fullBox.min.y;
  const cz = (fullBox.min.z + fullBox.max.z) * 0.5;

  const skip = (opts?.skipMatSubstr ?? []).map((s) => s.toLowerCase());
  const only = (opts?.onlyMatSubstr ?? []).map((s) => s.toLowerCase());
  const maxOpaque = opts?.maxOpaqueBuckets ?? 2;

  const exactBuckets = new Map<
    string,
    { kind: 'decal' | 'glass'; material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial; geos: THREE.BufferGeometry[] }
  >();
  const opaqueByClass: Record<'metal' | 'gloss_coat' | 'satin_matte', OpaqueSubPart[]> = {
    metal: [],
    gloss_coat: [],
    satin_matte: [],
  };

  let unnamedIdx = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawMat = (Array.isArray(obj.material) ? obj.material[0] : obj.material) as
      | THREE.MeshStandardMaterial
      | THREE.MeshPhysicalMaterial
      | undefined;
    if (!rawMat) return;

    const mNameRaw = rawMat.name || `prop_mat_${unnamedIdx++}`;
    const mName = mNameRaw.toLowerCase();
    if (skip.length > 0 && skip.some((s) => mName.includes(s))) return;
    if (only.length > 0 && !only.some((s) => mName.includes(s))) return;

    const phys = rawMat as THREE.MeshPhysicalMaterial;
    const hasMap = Boolean(rawMat.map || rawMat.alphaMap);
    const isTransmissive = (phys.transmission ?? 0) > 0.05 || rawMat.transparent;
    const isAlphaMask = (rawMat.alphaTest ?? 0) > 0;

    const baked = extractBakedFloat32Geometry(obj);
    const nonIdx = baked.index ? baked.toNonIndexed() : baked;
    if (nonIdx !== baked) baked.dispose();
    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();

    if (hasMap || isAlphaMask || isTransmissive) {
      ensureCubicUVs(nonIdx, 1.0);
      for (const key of Object.keys(nonIdx.attributes)) {
        if (key !== 'position' && key !== 'normal' && key !== 'uv') {
          nonIdx.deleteAttribute(key);
        }
      }
      const kind: 'decal' | 'glass' = hasMap || isAlphaMask ? 'decal' : 'glass';
      let entry = exactBuckets.get(mNameRaw);
      if (!entry) {
        const cloned = rawMat.clone() as THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
        if (cloned.map) {
          cloned.map.colorSpace = THREE.SRGBColorSpace;
        }
        if (kind === 'decal') {
          cloned.side = THREE.DoubleSide;
          if (isAlphaMask && cloned.alphaTest <= 0) cloned.alphaTest = 0.5;
        }
        entry = { kind, material: cloned, geos: [] };
        exactBuckets.set(mNameRaw, entry);
      }
      entry.geos.push(nonIdx);
      return;
    }

    // Untextured opaque mesh -> bake linear material color into vertex colors for lean PBR bucketing
    for (const key of Object.keys(nonIdx.attributes)) {
      if (key !== 'position' && key !== 'normal') {
        nonIdx.deleteAttribute(key);
      }
    }
    const posAttr = nonIdx.attributes.position as THREE.BufferAttribute;
    const count = posAttr.count;
    const col = rawMat.color ? rawMat.color.clone() : new THREE.Color(0xcccccc);
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    nonIdx.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const metalness = rawMat.metalness ?? 0.0;
    const roughness = rawMat.roughness ?? 0.55;
    const clearcoat = phys.clearcoat ?? 0.0;
    const clearcoatRoughness = phys.clearcoatRoughness ?? 0.14;

    const cls: 'metal' | 'gloss_coat' | 'satin_matte' =
      metalness >= 0.55 ? 'metal' : clearcoat >= 0.25 || roughness <= 0.30 ? 'gloss_coat' : 'satin_matte';

    opaqueByClass[cls].push({
      geo: nonIdx,
      tris: Math.floor(count / 3),
      metalness,
      roughness,
      clearcoat,
      clearcoatRoughness,
    });
  });

  const parts: InstancedPropPart[] = [];

  // 1. Emit exact textured decal & transmissive glass buckets
  for (const [matName, entry] of exactBuckets.entries()) {
    const merged = entry.geos.length === 1 ? entry.geos[0] : mergeGeometries(entry.geos, false);
    if (entry.geos.length > 1) entry.geos.forEach((g) => g.dispose());
    if (!merged) continue;
    parts.push({
      bucketKey: `${entry.kind}:${matName}`,
      kind: entry.kind,
      geometry: merged,
      material: entry.material,
    });
  }

  // 2. Emit physically-grouped opaque PBR buckets honoring maxOpaqueBuckets
  if (maxOpaque === 1) {
    const all = [...opaqueByClass.metal, ...opaqueByClass.gloss_coat, ...opaqueByClass.satin_matte];
    const b = buildVertexColoredBucket('opaque:combined', 'satin_matte', all);
    if (b) parts.push(b);
  } else {
    if (
      maxOpaque === 2 &&
      opaqueByClass.metal.length > 0 &&
      opaqueByClass.gloss_coat.length > 0 &&
      opaqueByClass.satin_matte.length > 0
    ) {
      // Keep metallic parts distinct; merge smaller dielectric gloss/matte bucket into larger dielectric bucket
      const glossTris = opaqueByClass.gloss_coat.reduce((s, x) => s + x.tris, 0);
      const matteTris = opaqueByClass.satin_matte.reduce((s, x) => s + x.tris, 0);
      if (glossTris >= matteTris) {
        opaqueByClass.gloss_coat.push(...opaqueByClass.satin_matte);
        opaqueByClass.satin_matte = [];
      } else {
        opaqueByClass.satin_matte.push(...opaqueByClass.gloss_coat);
        opaqueByClass.gloss_coat = [];
      }
    }
    for (const cls of ['metal', 'gloss_coat', 'satin_matte'] as const) {
      const b = buildVertexColoredBucket(`opaque:${cls}`, cls, opaqueByClass[cls]);
      if (b) parts.push(b);
    }
  }

  // 3. Apply shared full-model normalization transform to EVERY bucket
  for (const part of parts) {
    part.geometry.translate(-cx, -minY, -cz);
    if (opts?.rotateY) part.geometry.rotateY(opts.rotateY);
    part.geometry.scale(scale, scale, scale);
    part.geometry.computeBoundingBox();
    part.geometry.computeBoundingSphere();
  }

  return parts;
}


