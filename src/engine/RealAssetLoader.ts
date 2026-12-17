/// <reference types="vite/client" />
import * as THREE from 'three';
import { GLTFLoader, GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export interface LoadedPBRSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  metalnessMap?: THREE.Texture;
  emissiveMap?: THREE.Texture;
}

const BASE = import.meta.env.BASE_URL || '/';

const texLoader = new THREE.TextureLoader();
const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);
const rgbeLoader = new RGBELoader();

const texCache = new Map<string, THREE.Texture>();
const glbCache = new Map<string, Promise<GLTF>>();
const hdriRawCache = new Map<string, Promise<THREE.DataTexture>>();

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
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (rotation !== 0) {
    tex.center.set(0.5, 0.5);
    tex.rotation = rotation;
  }
  tex.anisotropy = 8;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texCache.set(key, tex);
  return tex;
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
  const promise = rgbeLoader.loadAsync(url).then((tex) => {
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
