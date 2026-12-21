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
  tex.anisotropy = IS_SW_GPU ? 1 : 8;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (tex.image != null) {
    tex.needsUpdate = true;
  }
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
  const tex = texLoader.load(url);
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

  const promise: Promise<THREE.Texture> = ktx2Initialized
    ? ktx2Loader
        .loadAsync(`${BASE}assets/textures/${ktx2Rel}`)
        .then((tex) => configureTexture(tex, isColor, rx, ry, rot))
        .catch(() => loadWebpFallback())
    : loadWebpFallback();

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

/**
 * Loads a real 16-bit unclipped CC0 photographic Poly Haven HDRI asynchronously.
 */
export function loadRealHDRITexture(tod: 'golden' | 'noon' | 'dusk' | 'night'): Promise<THREE.DataTexture> {
  const existing = hdriRawCache.get(tod);
  if (existing) return existing;

  const url = `${BASE}assets/hdri/${tod}.hdr`;
  const promise = hdrLoader.loadAsync(url).then((tex) => {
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
  });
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
  const promise = gltfLoader.loadAsync(url);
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
