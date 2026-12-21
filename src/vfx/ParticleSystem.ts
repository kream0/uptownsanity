import * as THREE from 'three';
import { SpriteNodeMaterial } from 'three/webgpu';
import {
  Fn,
  float,
  instancedDynamicBufferAttribute,
  texture,
  uv,
  vec2,
  vec4,
} from 'three/tsl';
import { getSurfaceHeight } from '../world/Terrain';

type ParticleKind = 0 | 1 | 2 | 3; // 0 = fBm smoke, 1 = spark streak, 2 = water spray/mist, 3 = exhaust flame

interface Particle {
  active: boolean;
  kind: ParticleKind;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  sizeStart: number;
  sizeEnd: number;
  aspect: number; // width/height stretch (sparks & flames elongate cleanly)
  rotation: number;
  rotSpeed: number;
  gravity: number;
  drag: number;
  restitution: number;
  maxAlpha: number;
  fadeInFrac: number;
  bounce: boolean;
  alignVel: boolean;
  colorStart: THREE.Color;
  colorEnd: THREE.Color;
}

function hash2d(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2d(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2d(ix, iy, seed);
  const b = hash2d(ix + 1, iy, seed);
  const c = hash2d(ix, iy + 1, seed);
  const d = hash2d(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2d(x: number, y: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let o = 0; o < 4; o++) {
    sum += valueNoise2d(x * freq, y * freq, seed + o * 31) * amp;
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

/**
 * AAA Multi-Layer GPU-Instanced Particle & Decal System (Three.js r187 TSL WebGPU + WebGL2):
 * - 100% Brave-safe procedural typed-array textures (ZERO 2D canvas readback calls!)
 * - 2x2 packed sprite atlas across 2 clean GPU layers (NormalBlending volumetric smoke/water +
 *   AdditiveBlending HDR incandescent sparks/nitro exhaust flames) = only 2 sprite draw calls!
 * - Zero per-frame heap allocations (pooled particles + scratch vectors/colors)
 * - Bouncing sparks with ground restitution, billowing/rotating fBm tire & radiator smoke,
 *   pressurized parabolic hydrant water arcs + ground splash mist rings, multi-layer nitrous
 *   backfire tongues, and crisp persistent dark rubber skid ribbons & glossy oil slicks.
 */
export class ParticleSystem {
  public readonly group = new THREE.Group();

  // Layer 0 (NormalBlending): Smoke, steam, hydrant water droplets & ground mist (720 pooled)
  private readonly maxSoft = 720;
  private softParticles: Particle[] = [];
  private softCursor = 0;
  private softDirty = true;

  private softPositions: Float32Array;
  private softColors: Float32Array;
  private softScales: Float32Array;
  private softAlphas: Float32Array;
  private softRots: Float32Array;
  private softTileUv: Float32Array;

  private softPosAttr: THREE.InstancedBufferAttribute;
  private softColorAttr: THREE.InstancedBufferAttribute;
  private softScaleAttr: THREE.InstancedBufferAttribute;
  private softAlphaAttr: THREE.InstancedBufferAttribute;
  private softRotAttr: THREE.InstancedBufferAttribute;
  private softTileAttr: THREE.InstancedBufferAttribute;

  // Layer 1 (AdditiveBlending): HDR incandescent sparks & multi-layer exhaust flames (420 pooled)
  private readonly maxGlow = 420;
  private glowParticles: Particle[] = [];
  private glowCursor = 0;
  private glowDirty = true;

  private glowPositions: Float32Array;
  private glowColors: Float32Array;
  private glowScales: Float32Array;
  private glowAlphas: Float32Array;
  private glowRots: Float32Array;
  private glowTileUv: Float32Array;

  private glowPosAttr: THREE.InstancedBufferAttribute;
  private glowColorAttr: THREE.InstancedBufferAttribute;
  private glowScaleAttr: THREE.InstancedBufferAttribute;
  private glowAlphaAttr: THREE.InstancedBufferAttribute;
  private glowRotAttr: THREE.InstancedBufferAttribute;
  private glowTileAttr: THREE.InstancedBufferAttribute;

  // Crisp persistent dark rubber skid ribbon ring buffer
  private readonly maxSkids = 320;
  private skidMesh: THREE.InstancedMesh;
  private skidCursor = 0;
  private skidDummy = new THREE.Object3D();

  // Glossy leaking oil slick decal ring buffer
  private readonly maxOils = 120;
  private oilMesh: THREE.InstancedMesh;
  private oilCursor = 0;

  // Reusable scratch objects (zero per-frame GC allocations!)
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpColA = new THREE.Color();
  private readonly tmpColB = new THREE.Color();

  /**
   * Builds a 256x256 2x2 procedural RGBA DataTexture atlas purely in memory (zero 2D canvas readbacks):
   *   [0, 0] (u: 0..0.5, v: 0..0.5)   -> Billowing 4-octave fBm smoke puff w/ warm top-lit / cool belly depth
   *   [1, 0] (u: 0.5..1, v: 0..0.5)   -> Velocity-aligned incandescent spark streak (white-gold core + orange tail)
   *   [0, 1] (u: 0..0.5, v: 0.5..1)   -> Pressurized water spray droplet & fine foam mist
   *   [1, 1] (u: 0.5..1, v: 0.5..1)   -> Volumetric tapered exhaust flame tongue w/ turbulent core
   */
  private static createParticleAtlasTexture(): THREE.DataTexture {
    const size = 256;
    const half = 128;
    const data = new Uint8Array(size * size * 4);

    const writePixel = (x: number, y: number, r: number, g: number, b: number, a: number) => {
      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(r * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
    };

    // Quadrant [0,0]: Billowing 4-octave fBm smoke cloud w/ directional warm-top / cool-bottom shading
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const nx = (x / (half - 1)) * 2 - 1;
        const ny = (y / (half - 1)) * 2 - 1;
        const dist = Math.hypot(nx, ny);
        const n = fbm2d(nx * 2.4 + 4.1, ny * 2.4 + 2.7, 17);
        const nFine = fbm2d(nx * 5.2 + 9.3, ny * 5.2 - 3.4, 73);
        const edge = Math.max(0, 1 - dist / (0.82 + (n - 0.5) * 0.34));
        const alpha = Math.pow(edge, 1.35) * (0.62 + nFine * 0.38);
        // Subtle 3D puff lighting: warm sunlit upper lobes, cool slate shadowed belly
        const lightBias = THREE.MathUtils.clamp(0.56 + ny * 0.24 + (n - 0.5) * 0.32, 0.38, 1.0);
        const r = Math.min(1, lightBias * 1.03);
        const g = Math.min(1, lightBias * 1.0);
        const b = Math.min(1, lightBias * 0.96 + (1 - lightBias) * 0.14);
        writePixel(x, y, r, g, b, alpha);
      }
    }

    // Quadrant [1,0]: Incandescent spark streak (horizontal streak along +X, bright white-gold head + glowing orange tail)
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const u = x / (half - 1); // 0 = tail, 1 = leading head
        const v = (y / (half - 1)) * 2 - 1; // -1..+1 transverse
        const headDist = Math.hypot((u - 0.78) * 3.1, v * 3.6);
        const headCore = Math.exp(-headDist * headDist * 2.4);
        const tailLen = THREE.MathUtils.clamp((u - 0.04) / 0.76, 0, 1);
        const widthProfile = 0.08 + tailLen * 0.24;
        const streak = Math.exp(-(v * v) / Math.max(0.002, widthProfile * widthProfile)) * Math.pow(tailLen, 0.75) * (u <= 0.88 ? 1 : Math.max(0, (1 - u) / 0.12));
        const glow = Math.min(1, headCore * 1.15 + streak * 0.88);
        const hot = Math.min(1, headCore * 1.2 + streak * 0.35);
        const r = 1.0;
        const g = THREE.MathUtils.lerp(0.45, 0.96, hot);
        const b = THREE.MathUtils.lerp(0.08, 0.88, Math.pow(hot, 1.8));
        writePixel(half + x, y, r, g, b, glow);
      }
    }

    // Quadrant [0,1]: Pressurized water spray droplet & fine foam mist cluster
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const nx = (x / (half - 1)) * 2 - 1;
        const ny = (y / (half - 1)) * 2 - 1;
        const dist = Math.hypot(nx, ny);
        const n = fbm2d(nx * 3.8 + 1.4, ny * 3.8 + 6.2, 109);
        const mist = Math.pow(Math.max(0, 1 - dist / 0.94), 1.65) * (0.55 + n * 0.55);
        // Micro-droplet sparkle beads inside the spray
        const speck = fbm2d(nx * 11.5 - 2.1, ny * 11.5 + 3.8, 211);
        const droplets = Math.max(0, (speck - 0.56) * 2.5) * Math.max(0, 1 - dist * 1.1);
        const alpha = Math.min(1, mist * 0.78 + droplets * 0.68);
        const hi = Math.min(1, 0.78 + droplets * 0.25 + ny * 0.08);
        writePixel(x, half + y, hi * 0.94, hi * 0.98, 1.0, alpha);
      }
    }

    // Quadrant [1,1]: Volumetric tapered exhaust flame tongue (base at left u=0.12 -> tapered turbulent tip u=0.96)
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const u = x / (half - 1);
        const v = (y / (half - 1)) * 2 - 1;
        const turb = (fbm2d(u * 4.5 + 2.1, v * 3.2 + 5.7, 307) - 0.5) * 0.24;
        const envelope = Math.sin(THREE.MathUtils.clamp(u, 0, 1) * Math.PI);
        const taper = Math.max(0.05, Math.pow(1 - u, 0.72) * 0.65 * Math.pow(Math.min(1, u * 5.0), 0.45));
        const vDist = Math.abs(v + turb * u) / taper;
        const body = Math.max(0, 1 - vDist * vDist) * envelope;
        const core = Math.exp(-(((u - 0.24) * 3.4) ** 2 + (v * 4.2) ** 2));
        const alpha = Math.min(1, body * 0.92 + core * 0.85);
        const hot = Math.min(1, core * 1.1 + body * 0.45);
        const r = Math.min(1, 0.72 + hot * 0.28);
        const g = Math.min(1, 0.45 + hot * 0.52);
        const b = Math.min(1, 0.62 + hot * 0.38);
        writePixel(half + x, half + y, r, g, b, alpha);
      }
    }

    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Builds a crisp worn rubber tire-tread skid mark texture in memory (zero 2D canvas readbacks).
   */
  private static createSkidMarkTexture(): THREE.DataTexture {
    const w = 64;
    const h = 64;
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const v = y / (h - 1);
      const endFade = Math.sin(v * Math.PI);
      for (let x = 0; x < w; x++) {
        const u = x / (w - 1);
        // Realistic twin-groove bias-ply tread ribs + feathered rubber edges
        const edge = Math.sin(u * Math.PI);
        const groove1 = Math.abs(u - 0.32) < 0.055 ? 0.38 : 1.0;
        const groove2 = Math.abs(u - 0.68) < 0.055 ? 0.38 : 1.0;
        const grain = 0.78 + hash2d(x, y, 91) * 0.22;
        const alpha = Math.pow(edge, 0.55) * Math.pow(endFade, 0.35) * groove1 * groove2 * grain * 0.72;
        const idx = (y * w + x) * 4;
        data[idx] = 16;
        data[idx + 1] = 17;
        data[idx + 2] = 20;
        data[idx + 3] = Math.round(THREE.MathUtils.clamp(alpha, 0, 1) * 255);
      }
    }
    const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  }

  private static makeParticlePool(count: number): Particle[] {
    const arr: Particle[] = [];
    for (let i = 0; i < count; i++) {
      arr.push({
        active: false,
        kind: 0,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        life: 1,
        sizeStart: 1,
        sizeEnd: 2,
        aspect: 1,
        rotation: 0,
        rotSpeed: 0,
        gravity: 0,
        drag: 1,
        restitution: 0.45,
        maxAlpha: 0.8,
        fadeInFrac: 0.12,
        bounce: false,
        alignVel: false,
        colorStart: new THREE.Color(1, 1, 1),
        colorEnd: new THREE.Color(1, 1, 1),
      });
    }
    return arr;
  }

  private static createLayerSprite(
    atlasTex: THREE.DataTexture,
    count: number,
    blending: THREE.Blending,
    posAttr: THREE.InstancedBufferAttribute,
    colorAttr: THREE.InstancedBufferAttribute,
    scaleAttr: THREE.InstancedBufferAttribute,
    alphaAttr: THREE.InstancedBufferAttribute,
    rotAttr: THREE.InstancedBufferAttribute,
    tileAttr: THREE.InstancedBufferAttribute
  ): THREE.Sprite {
    const aPos = instancedDynamicBufferAttribute<'vec3'>(posAttr, 'vec3');
    const aColor = instancedDynamicBufferAttribute<'vec3'>(colorAttr, 'vec3');
    const aScale = instancedDynamicBufferAttribute<'vec2'>(scaleAttr, 'vec2');
    const aAlpha = instancedDynamicBufferAttribute<'float'>(alphaAttr, 'float');
    const aRot = instancedDynamicBufferAttribute<'float'>(rotAttr, 'float');
    const aTile = instancedDynamicBufferAttribute<'vec2'>(tileAttr, 'vec2');

    const mat = new SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending,
      alphaTest: 0.005,
      sizeAttenuation: true,
    });

    mat.positionNode = aPos;
    mat.scaleNode = aScale;
    mat.rotationNode = aRot;
    mat.colorNode = Fn(() => {
      // Sample exact 2x2 sub-tile with 1.5px inset to prevent mip bleed across quadrants
      const localUv = uv().mul(float(0.485)).add(vec2(0.0075, 0.0075));
      const tileUv = aTile.add(localUv);
      const tex = texture(atlasTex, tileUv);
      return vec4(tex.rgb.mul(aColor), tex.a.mul(aAlpha));
    })();

    const sprite = new THREE.Sprite(mat);
    sprite.count = count;
    sprite.frustumCulled = false;
    return sprite;
  }

  constructor() {
    const atlasTex = ParticleSystem.createParticleAtlasTexture();

    // Layer 0: Soft NormalBlending particles (fBm tire/radiator smoke, water jets & mist)
    this.softParticles = ParticleSystem.makeParticlePool(this.maxSoft);
    this.softPositions = new Float32Array(this.maxSoft * 3);
    this.softColors = new Float32Array(this.maxSoft * 3);
    this.softScales = new Float32Array(this.maxSoft * 2);
    this.softAlphas = new Float32Array(this.maxSoft);
    this.softRots = new Float32Array(this.maxSoft);
    this.softTileUv = new Float32Array(this.maxSoft * 2);
    for (let i = 0; i < this.maxSoft; i++) {
      this.softPositions[i * 3 + 1] = -9999;
    }

    this.softPosAttr = new THREE.InstancedBufferAttribute(this.softPositions, 3).setUsage(THREE.DynamicDrawUsage);
    this.softColorAttr = new THREE.InstancedBufferAttribute(this.softColors, 3).setUsage(THREE.DynamicDrawUsage);
    this.softScaleAttr = new THREE.InstancedBufferAttribute(this.softScales, 2).setUsage(THREE.DynamicDrawUsage);
    this.softAlphaAttr = new THREE.InstancedBufferAttribute(this.softAlphas, 1).setUsage(THREE.DynamicDrawUsage);
    this.softRotAttr = new THREE.InstancedBufferAttribute(this.softRots, 1).setUsage(THREE.DynamicDrawUsage);
    this.softTileAttr = new THREE.InstancedBufferAttribute(this.softTileUv, 2).setUsage(THREE.DynamicDrawUsage);

    const softSprite = ParticleSystem.createLayerSprite(
      atlasTex,
      this.maxSoft,
      THREE.NormalBlending,
      this.softPosAttr,
      this.softColorAttr,
      this.softScaleAttr,
      this.softAlphaAttr,
      this.softRotAttr,
      this.softTileAttr
    );
    this.group.add(softSprite);

    // Layer 1: HDR AdditiveBlending particles (bouncing spark streaks & nitrous/engine flames)
    this.glowParticles = ParticleSystem.makeParticlePool(this.maxGlow);
    this.glowPositions = new Float32Array(this.maxGlow * 3);
    this.glowColors = new Float32Array(this.maxGlow * 3);
    this.glowScales = new Float32Array(this.maxGlow * 2);
    this.glowAlphas = new Float32Array(this.maxGlow);
    this.glowRots = new Float32Array(this.maxGlow);
    this.glowTileUv = new Float32Array(this.maxGlow * 2);
    for (let i = 0; i < this.maxGlow; i++) {
      this.glowPositions[i * 3 + 1] = -9999;
    }

    this.glowPosAttr = new THREE.InstancedBufferAttribute(this.glowPositions, 3).setUsage(THREE.DynamicDrawUsage);
    this.glowColorAttr = new THREE.InstancedBufferAttribute(this.glowColors, 3).setUsage(THREE.DynamicDrawUsage);
    this.glowScaleAttr = new THREE.InstancedBufferAttribute(this.glowScales, 2).setUsage(THREE.DynamicDrawUsage);
    this.glowAlphaAttr = new THREE.InstancedBufferAttribute(this.glowAlphas, 1).setUsage(THREE.DynamicDrawUsage);
    this.glowRotAttr = new THREE.InstancedBufferAttribute(this.glowRots, 1).setUsage(THREE.DynamicDrawUsage);
    this.glowTileAttr = new THREE.InstancedBufferAttribute(this.glowTileUv, 2).setUsage(THREE.DynamicDrawUsage);

    const glowSprite = ParticleSystem.createLayerSprite(
      atlasTex,
      this.maxGlow,
      THREE.AdditiveBlending,
      this.glowPosAttr,
      this.glowColorAttr,
      this.glowScaleAttr,
      this.glowAlphaAttr,
      this.glowRotAttr,
      this.glowTileAttr
    );
    this.group.add(glowSprite);

    // Persistent crisp dark rubber skid mark ribbons
    const skidTex = ParticleSystem.createSkidMarkTexture();
    const skidGeo = new THREE.PlaneGeometry(0.36, 1.48);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      map: skidTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.skidMesh = new THREE.InstancedMesh(skidGeo, skidMat, this.maxSkids);
    this.skidMesh.frustumCulled = false;

    // Persistent glossy oil-slick decals
    const oilGeo = new THREE.CircleGeometry(0.78, 12);
    oilGeo.rotateX(-Math.PI / 2);
    const oilMat = new THREE.MeshStandardMaterial({
      color: 0x07090d,
      roughness: 0.06,
      metalness: 0.74,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    this.oilMesh = new THREE.InstancedMesh(oilGeo, oilMat, this.maxOils);
    this.oilMesh.frustumCulled = false;

    this.skidDummy.position.set(0, -9999, 0);
    this.skidDummy.updateMatrix();
    for (let i = 0; i < this.maxSkids; i++) {
      this.skidMesh.setMatrixAt(i, this.skidDummy.matrix);
    }
    for (let i = 0; i < this.maxOils; i++) {
      this.oilMesh.setMatrixAt(i, this.skidDummy.matrix);
    }
    this.group.add(this.skidMesh, this.oilMesh);
  }

  private static tileOrigin(kind: ParticleKind): [number, number] {
    if (kind === 1) return [0.5, 0.0]; // Spark streak
    if (kind === 2) return [0.0, 0.5]; // Water spray/mist
    if (kind === 3) return [0.5, 0.5]; // Exhaust flame tongue
    return [0.0, 0.0]; // fBm smoke puff
  }

  private spawnOnLayer(
    additive: boolean,
    kind: ParticleKind,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    sizeStart: number,
    sizeEnd: number,
    aspect: number,
    colorStart: THREE.Color,
    colorEnd: THREE.Color,
    gravity: number,
    drag: number,
    maxAlpha: number,
    fadeInFrac: number,
    bounce: boolean,
    restitution: number,
    alignVel: boolean,
    rotSpeed: number
  ): void {
    let p: Particle;
    let idx: number;
    if (additive) {
      idx = this.glowCursor;
      this.glowCursor = (this.glowCursor + 1) % this.maxGlow;
      p = this.glowParticles[idx];
      const [tu, tv] = ParticleSystem.tileOrigin(kind);
      this.glowTileUv[idx * 2] = tu;
      this.glowTileUv[idx * 2 + 1] = tv;
      this.glowDirty = true;
    } else {
      idx = this.softCursor;
      this.softCursor = (this.softCursor + 1) % this.maxSoft;
      p = this.softParticles[idx];
      const [tu, tv] = ParticleSystem.tileOrigin(kind);
      this.softTileUv[idx * 2] = tu;
      this.softTileUv[idx * 2 + 1] = tv;
      this.softDirty = true;
    }

    p.active = true;
    p.kind = kind;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.age = 0;
    p.life = life;
    p.sizeStart = sizeStart;
    p.sizeEnd = sizeEnd;
    p.aspect = aspect;
    p.rotation = alignVel ? Math.atan2(vel.y, Math.hypot(vel.x, vel.z) + 0.001) : Math.random() * Math.PI * 2;
    p.rotSpeed = rotSpeed;
    p.gravity = gravity;
    p.drag = drag;
    p.restitution = restitution;
    p.maxAlpha = maxAlpha;
    p.fadeInFrac = fadeInFrac;
    p.bounce = bounce;
    p.alignVel = alignVel;
    p.colorStart.copy(colorStart);
    p.colorEnd.copy(colorEnd);
  }

  /**
   * Emits velocity-aligned HDR incandescent metal-scrape sparks that bounce off SF asphalt
   * with realistic restitution and cool from white-gold -> ember orange.
   */
  public emitSparks(origin: THREE.Vector3, count: number, intensity = 1): void {
    const clamped = Math.min(count, 44);
    for (let i = 0; i < clamped; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (5.5 + Math.random() * 13.5) * intensity;
      this.tmpVel.set(
        Math.cos(a) * spd,
        2.8 + Math.random() * 7.8 * intensity,
        Math.sin(a) * spd
      );
      this.tmpColA.setRGB(3.8, 2.7 + Math.random() * 0.9, 1.15);
      this.tmpColB.setRGB(2.6, 0.72, 0.12);
      this.spawnOnLayer(
        true,
        1,
        origin,
        this.tmpVel,
        0.34 + Math.random() * 0.36,
        0.26 * (0.8 + intensity * 0.35),
        0.09,
        2.6 + Math.random() * 1.4,
        this.tmpColA,
        this.tmpColB,
        25.0,
        0.85,
        0.95,
        0.05,
        true,
        0.52,
        true,
        0
      );
    }
    // Flash core ember puff on heavy impacts
    if (intensity >= 0.75) {
      this.tmpVel.set((Math.random() - 0.5) * 1.5, 1.2, (Math.random() - 0.5) * 1.5);
      this.tmpColA.setRGB(3.0, 1.6, 0.45);
      this.tmpColB.setRGB(1.4, 0.35, 0.05);
      this.spawnOnLayer(
        true,
        0,
        origin,
        this.tmpVel,
        0.14,
        0.85 * intensity,
        1.65 * intensity,
        1.0,
        this.tmpColA,
        this.tmpColB,
        0,
        3.5,
        0.55,
        0.1,
        false,
        0,
        false,
        0
      );
    }
  }

  /**
   * Emits billowing, rotating, expanding volumetric rubber drift smoke with smooth alpha ease-in/out.
   */
  public emitTireSmoke(origin: THREE.Vector3, carVel: THREE.Vector3): void {
    this.tmpColA.setRGB(0.92, 0.9, 0.86);
    this.tmpColB.setRGB(0.76, 0.78, 0.82);
    for (let k = 0; k < 2; k++) {
      this.tmpPos.set(
        origin.x + (Math.random() - 0.5) * 0.25,
        origin.y + Math.random() * 0.12,
        origin.z + (Math.random() - 0.5) * 0.25
      );
      this.tmpVel.set(
        carVel.x * 0.14 + (Math.random() - 0.5) * 2.4,
        0.95 + Math.random() * 1.35,
        carVel.z * 0.14 + (Math.random() - 0.5) * 2.4
      );
      this.spawnOnLayer(
        false,
        0,
        this.tmpPos,
        this.tmpVel,
        0.78 + Math.random() * 0.46,
        0.58 + Math.random() * 0.22,
        3.1 + Math.random() * 0.9,
        1.05,
        this.tmpColA,
        this.tmpColB,
        -0.55,
        2.15,
        0.46,
        0.16,
        false,
        0,
        false,
        (Math.random() - 0.5) * 2.2
      );
    }
  }

  /**
   * Emits billowing radiator steam/soot smoke + flickering incandescent hood flames when critically damaged.
   */
  public emitDamagePlume(origin: THREE.Vector3, hpRatio: number): void {
    this.tmpVel.set(
      (Math.random() - 0.5) * 1.5,
      2.3 + Math.random() * 2.0,
      (Math.random() - 0.5) * 1.5
    );
    const shade = THREE.MathUtils.lerp(0.12, 0.82, THREE.MathUtils.clamp(hpRatio / 0.72, 0, 1));
    this.tmpColA.setRGB(shade, shade * 0.98, shade * 0.96);
    this.tmpColB.setRGB(shade * 0.55, shade * 0.56, shade * 0.6);
    this.spawnOnLayer(
      false,
      0,
      origin,
      this.tmpVel,
      0.95 + Math.random() * 0.45,
      0.62,
      3.1,
      1.0,
      this.tmpColA,
      this.tmpColB,
      -1.15,
      1.5,
      0.66,
      0.14,
      false,
      0,
      false,
      (Math.random() - 0.5) * 1.8
    );

    // Flames & rising embers when critically damaged (< 25% HP)
    if (hpRatio < 0.25 && Math.random() < 0.65) {
      this.tmpColA.setRGB(3.6, 1.85, 0.35);
      this.tmpColB.setRGB(2.2, 0.35, 0.05);
      this.tmpVel.set(
        (Math.random() - 0.5) * 1.2,
        2.8 + Math.random() * 2.4,
        (Math.random() - 0.5) * 1.2
      );
      this.spawnOnLayer(
        true,
        3,
        origin,
        this.tmpVel,
        0.28 + Math.random() * 0.18,
        0.65,
        0.2,
        1.5,
        this.tmpColA,
        this.tmpColB,
        -2.2,
        1.1,
        0.88,
        0.1,
        false,
        0,
        true,
        0
      );
    }
  }

  /**
   * Emits pressurized parabolic San Francisco fire-hydrant water arcs + fine ground splash mist ring!
   */
  public emitHydrantWater(origin: THREE.Vector3): void {
    // High-pressure upward column droplets
    this.tmpColA.setRGB(0.92, 0.98, 1.04);
    this.tmpColB.setRGB(0.78, 0.9, 1.0);
    for (let i = 0; i < 2; i++) {
      this.tmpVel.set(
        (Math.random() - 0.5) * 2.6,
        11.8 + Math.random() * 4.8,
        (Math.random() - 0.5) * 2.6
      );
      this.spawnOnLayer(
        false,
        2,
        origin,
        this.tmpVel,
        0.95 + Math.random() * 0.35,
        0.48,
        1.95,
        1.25,
        this.tmpColA,
        this.tmpColB,
        20.5,
        0.38,
        0.68,
        0.08,
        true,
        0.22,
        false,
        (Math.random() - 0.5) * 2.4
      );
    }
    // Base foam mist halo around the broken hydrant valve
    if (Math.random() < 0.45) {
      const a = Math.random() * Math.PI * 2;
      this.tmpPos.set(origin.x + Math.cos(a) * 0.45, origin.y + 0.15, origin.z + Math.sin(a) * 0.45);
      this.tmpVel.set(Math.cos(a) * (1.8 + Math.random() * 1.4), 1.4 + Math.random(), Math.sin(a) * (1.8 + Math.random() * 1.4));
      this.spawnOnLayer(
        false,
        0,
        this.tmpPos,
        this.tmpVel,
        0.55 + Math.random() * 0.3,
        0.6,
        2.1,
        1.0,
        this.tmpColA,
        this.tmpColB,
        3.5,
        2.4,
        0.36,
        0.18,
        false,
        0,
        false,
        (Math.random() - 0.5) * 1.6
      );
    }
  }

  /**
   * Backwards-compatible alias for emitHydrantWater.
   */
  public emitWaterJet(origin: THREE.Vector3): void {
    this.emitHydrantWater(origin);
  }

  /**
   * Emits multi-layer nitrous backfire jets: hot blue-white inner flame tongue + trailing orange ember spark!
   */
  public emitNitroFlame(origin: THREE.Vector3, backDir: THREE.Vector3): void {
    // Inner blue-cyan plasma flame tongue
    this.tmpColA.setRGB(1.4, 2.8, 4.4);
    this.tmpColB.setRGB(0.35, 1.0, 3.2);
    this.tmpVel
      .copy(backDir)
      .multiplyScalar(8.5 + Math.random() * 5.0);
    this.tmpVel.x += (Math.random() - 0.5) * 0.7;
    this.tmpVel.y += Math.random() * 0.45;
    this.tmpVel.z += (Math.random() - 0.5) * 0.7;

    this.spawnOnLayer(
      true,
      3,
      origin,
      this.tmpVel,
      0.13 + Math.random() * 0.05,
      0.46,
      0.14,
      2.1,
      this.tmpColA,
      this.tmpColB,
      0,
      3.2,
      0.92,
      0.08,
      false,
      0,
      true,
      0
    );

    // Outer amber backfire pop occasionally
    if (Math.random() < 0.42) {
      this.tmpColA.setRGB(3.4, 1.75, 0.45);
      this.tmpColB.setRGB(2.0, 0.45, 0.08);
      this.tmpVel.multiplyScalar(1.25);
      this.spawnOnLayer(
        true,
        1,
        origin,
        this.tmpVel,
        0.18,
        0.24,
        0.07,
        2.4,
        this.tmpColA,
        this.tmpColB,
        6.0,
        2.2,
        0.82,
        0.05,
        false,
        0,
        true,
        0
      );
    }
  }

  /**
   * Emits a dramatic San Francisco Bay water plunge splash column + outward spray ring.
   */
  public emitSplash(origin: THREE.Vector3): void {
    this.tmpColA.setRGB(0.92, 0.98, 1.04);
    this.tmpColB.setRGB(0.72, 0.88, 0.98);
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 2.8 + Math.random() * 9.5;
      this.tmpVel.set(Math.cos(a) * r, 7.5 + Math.random() * 11.0, Math.sin(a) * r);
      this.spawnOnLayer(
        false,
        2,
        origin,
        this.tmpVel,
        0.95 + Math.random() * 0.55,
        0.85,
        2.9,
        1.15,
        this.tmpColA,
        this.tmpColB,
        21.0,
        0.72,
        0.78,
        0.08,
        false,
        0,
        false,
        (Math.random() - 0.5) * 2.5
      );
    }
  }

  public stampSkidMark(x: number, z: number, yaw: number): void {
    const y = getSurfaceHeight(x, z) + 0.05;
    this.skidDummy.position.set(x, y, z);
    this.skidDummy.rotation.set(0, yaw, 0);
    this.skidDummy.scale.set(1, 1, 1);
    this.skidDummy.updateMatrix();
    this.skidMesh.setMatrixAt(this.skidCursor, this.skidDummy.matrix);
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.skidCursor = (this.skidCursor + 1) % this.maxSkids;
  }

  public stampOilSlick(x: number, z: number): void {
    const y = getSurfaceHeight(x, z) + 0.04;
    this.skidDummy.position.set(x, y, z);
    this.skidDummy.rotation.set(0, Math.random() * Math.PI * 2, 0);
    const sc = 0.72 + Math.random() * 0.85;
    this.skidDummy.scale.set(sc, 1, sc * (0.7 + Math.random() * 0.6));
    this.skidDummy.updateMatrix();
    this.oilMesh.setMatrixAt(this.oilCursor, this.skidDummy.matrix);
    this.oilMesh.instanceMatrix.needsUpdate = true;
    this.oilCursor = (this.oilCursor + 1) % this.maxOils;
  }

  public clearSkids(): void {
    this.skidDummy.position.set(0, -9999, 0);
    this.skidDummy.rotation.set(0, 0, 0);
    this.skidDummy.scale.set(1, 1, 1);
    this.skidDummy.updateMatrix();
    for (let i = 0; i < this.maxSkids; i++) {
      this.skidMesh.setMatrixAt(i, this.skidDummy.matrix);
    }
    for (let i = 0; i < this.maxOils; i++) {
      this.oilMesh.setMatrixAt(i, this.skidDummy.matrix);
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.oilMesh.instanceMatrix.needsUpdate = true;
  }

  private stepLayer(
    dt: number,
    pool: Particle[],
    positions: Float32Array,
    colors: Float32Array,
    scales: Float32Array,
    alphas: Float32Array,
    rots: Float32Array,
    posAttr: THREE.InstancedBufferAttribute,
    colorAttr: THREE.InstancedBufferAttribute,
    scaleAttr: THREE.InstancedBufferAttribute,
    alphaAttr: THREE.InstancedBufferAttribute,
    rotAttr: THREE.InstancedBufferAttribute,
    tileAttr: THREE.InstancedBufferAttribute,
    wasDirty: boolean
  ): boolean {
    let anyActive = false;
    let needsUpload = wasDirty;

    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        positions[i * 3 + 1] = -9999;
        scales[i * 2] = 0;
        scales[i * 2 + 1] = 0;
        alphas[i] = 0;
        needsUpload = true;
        continue;
      }

      anyActive = true;
      p.vel.y -= p.gravity * dt;
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vel.multiplyScalar(damp);
      p.pos.addScaledVector(p.vel, dt);

      if (p.bounce) {
        const g = getSurfaceHeight(p.pos.x, p.pos.z) + 0.06;
        if (p.pos.y < g) {
          p.pos.y = g;
          p.vel.y = Math.abs(p.vel.y) * p.restitution;
          p.vel.x *= 0.82;
          p.vel.z *= 0.82;
        }
      }

      if (p.alignVel) {
        const horiz = Math.hypot(p.vel.x, p.vel.z);
        p.rotation = Math.atan2(p.vel.y, Math.max(0.01, horiz));
      } else {
        p.rotation += p.rotSpeed * dt;
      }

      const t = p.age / p.life;
      const easeOut = 1 - (1 - t) * (1 - t);
      const size = THREE.MathUtils.lerp(p.sizeStart, p.sizeEnd, easeOut);

      // Smooth fade-in then natural ease-out tail
      const fadeIn = p.fadeInFrac > 0 ? Math.min(1, t / p.fadeInFrac) : 1;
      const fadeOut = Math.pow(1 - t, 1.35);
      const alpha = fadeIn * fadeOut * p.maxAlpha;

      positions[i * 3] = p.pos.x;
      positions[i * 3 + 1] = p.pos.y;
      positions[i * 3 + 2] = p.pos.z;

      colors[i * 3] = THREE.MathUtils.lerp(p.colorStart.r, p.colorEnd.r, t);
      colors[i * 3 + 1] = THREE.MathUtils.lerp(p.colorStart.g, p.colorEnd.g, t);
      colors[i * 3 + 2] = THREE.MathUtils.lerp(p.colorStart.b, p.colorEnd.b, t);

      // Stretch velocity-aligned streaks by speed while keeping smoke/water proportional
      const stretch = p.alignVel
        ? Math.min(p.aspect, 1.0 + p.vel.length() * 0.16)
        : p.aspect;
      scales[i * 2] = size * stretch;
      scales[i * 2 + 1] = size;
      alphas[i] = alpha;
      rots[i] = p.rotation;
    }

    if (anyActive || needsUpload) {
      posAttr.needsUpdate = true;
      colorAttr.needsUpdate = true;
      scaleAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
      rotAttr.needsUpdate = true;
      tileAttr.needsUpdate = true;
    }

    return anyActive;
  }

  public update(dt: number): void {
    this.softDirty = this.stepLayer(
      dt,
      this.softParticles,
      this.softPositions,
      this.softColors,
      this.softScales,
      this.softAlphas,
      this.softRots,
      this.softPosAttr,
      this.softColorAttr,
      this.softScaleAttr,
      this.softAlphaAttr,
      this.softRotAttr,
      this.softTileAttr,
      this.softDirty
    );
    this.glowDirty = this.stepLayer(
      dt,
      this.glowParticles,
      this.glowPositions,
      this.glowColors,
      this.glowScales,
      this.glowAlphas,
      this.glowRots,
      this.glowPosAttr,
      this.glowColorAttr,
      this.glowScaleAttr,
      this.glowAlphaAttr,
      this.glowRotAttr,
      this.glowTileAttr,
      this.glowDirty
    );
  }
}
