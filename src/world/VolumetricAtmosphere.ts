import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  Fn,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  max,
  mix,
  normalize,
  positionGeometry,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { BAY_SHORELINE_X, BLOCK_STRIDE } from './Terrain';

// WGSL & GLSL ES 3.0 safe inverted smoothstep (low < high always enforced)
function invSmoothstep(low: number, high: number, x: any) {
  return float(1.0).sub(smoothstep(low, high, x));
}

// WGSL-safe pow (avoids NaN when base <= 0)
function safePow(base: any, exponent: number) {
  return pow(max(base, 0.0001), exponent);
}

const cloudHash = Fn(([p]: [any]) => {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
});

const cloudNoise = Fn(([p]: [any]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3.0).sub(f.mul(2.0)));
  const a = cloudHash(i);
  const b = cloudHash(i.add(vec2(1.0, 0.0)));
  const c = cloudHash(i.add(vec2(0.0, 1.0)));
  const d = cloudHash(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const cloudFbm = Fn(([pIn]: [any]) => {
  // 3-octave rotated FBM matching GLSL mat2(0.8, 0.6, -0.6, 0.8)
  const rotStep = (q: any) =>
    vec2(q.x.mul(0.8).sub(q.y.mul(0.6)), q.x.mul(0.6).add(q.y.mul(0.8)))
      .mul(2.06)
      .add(vec2(1.7, 9.2));

  const n0 = cloudNoise(pIn).mul(0.54);
  const p1 = rotStep(pIn);
  const n1 = cloudNoise(p1).mul(0.27);
  const p2 = rotStep(p1);
  const n2 = cloudNoise(p2).mul(0.135);
  return n0.add(n1).add(n2);
});

interface FogBankState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  vx: number;
  vz: number;
  zone: 'gate' | 'bay';
}

const _atmDummy = new THREE.Object3D();

/**
 * Volumetric Atmosphere System (Three.js r187 TSL WebGPU + WebGL2 — 3 Draw Calls Total!):
 * 1. Procedural FBM Coastal San Francisco Cloud Canopy with calibrated non-blinding Mie silver-lining scattering (1 DC)
 * 2. Instanced Volumetric Crepuscular God-Ray Light Shafts between downtown skyscrapers (1 DC, down from 5!)
 * 3. Instanced TSL Procedural FBM Marine-Layer Fog Banks ("Karl the Fog") drifting through the Golden Gate
 *    Strait, Marin Headlands saddle & SF Bayfront with dynamic TOD/weather adaptation (1 DC, down from 6!)
 */
export class VolumetricAtmosphere {
  public readonly group = new THREE.Group();
  public readonly wind = new THREE.Vector2(1.4, -0.6);
  public lightningFlash = 0;

  private cloudDome: THREE.Mesh;
  private cloudMat: MeshBasicNodeMaterial;
  private shaftMat: MeshBasicNodeMaterial;
  private shaftInst: THREE.InstancedMesh;
  private shaftCoords: Array<[number, number]>;
  private fogBankMat: MeshBasicNodeMaterial;
  private fogBankInst: THREE.InstancedMesh;
  private fogBankStates: FogBankState[] = [];
  private lightningCooldown = 5.0;

  // Cloud TSL Uniforms
  private uCloudTime = uniform(0);
  private uSunDir = uniform(new THREE.Vector3(-0.6, 0.25, -0.5).normalize());
  private uSunColor = uniform(new THREE.Color(0xffc98b));
  private uCloudBase = uniform(new THREE.Color(0x9fb0c2));
  private uCloudLit = uniform(new THREE.Color(0xfff1dc));
  private uCoverage = uniform(0.48);
  private uLightning = uniform(0.0);
  private uMieStrength = uniform(0.28);

  // God-ray shaft TSL Uniforms
  private uShaftColor = uniform(new THREE.Color(0xffd294));
  private uShaftOpacity = uniform(0.032);
  private uShaftTime = uniform(0);

  // Rolling Marine-Layer Fog ("Karl the Fog") TSL Uniforms
  private uFogTime = uniform(0);
  private uFogBankBase = uniform(new THREE.Color(0xaab8c6));
  private uFogBankLit = uniform(new THREE.Color(0xe8d0b8));
  private uFogBankOpacity = uniform(0.26);

  constructor() {
    // 1. Volumetric Procedural Cloud Sky Canopy (1 DC)
    const cloudGeo = new THREE.SphereGeometry(1120, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.48);
    const vCloudDir = varying(normalize(positionGeometry), 'vCloudDir');

    this.cloudMat = new MeshBasicNodeMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
      alphaTest: 0.01,
    });

    this.cloudMat.colorNode = Fn(() => {
      const dir = normalize(vCloudDir);
      const safeDirY = max(dir.y, 0.001);

      // Project ray onto curved high-altitude cloud plane
      const cloudUv = dir.xz.div(safeDirY.add(0.16)).mul(1.45);
      const drift = vec2(this.uCloudTime.mul(0.018), this.uCloudTime.mul(-0.009));

      const d1 = cloudFbm(cloudUv.add(drift));
      const d2 = cloudNoise(cloudUv.mul(3.1).sub(drift.mul(1.5)).add(d1.mul(0.9)));
      const edgeLow = float(1.0).sub(this.uCoverage);
      const edgeHigh = edgeLow.add(0.36);
      const density = smoothstep(edgeLow, edgeHigh, d1.mul(0.76).add(d2.mul(0.28)));

      // Fade cleanly near horizon for seamless aerial perspective
      const horizonFade = smoothstep(0.04, 0.24, dir.y);
      const alpha = density.mul(horizonFade).mul(0.6);

      // Restrained natural Mie silver-lining scattering (zero blinding whiteout around sun or moon!)
      const sunStep = this.uSunDir.xz.mul(0.18);
      const shadowSample = cloudNoise(cloudUv.mul(2.0).add(drift.mul(2.0)).add(sunStep.mul(2.0)));
      const selfShadow = clamp(float(1.0).sub(shadowSample.sub(d1).mul(1.4)), 0.32, 1.0);
      const sunDot = max(dot(dir, normalize(this.uSunDir)), 0.0);
      const mieHalo = safePow(sunDot, 9.0)
        .mul(0.2)
        .add(safePow(sunDot, 36.0).mul(0.14))
        .mul(this.uMieStrength);

      let col: any = mix(this.uCloudBase, this.uCloudLit, selfShadow.mul(0.74).add(0.16));
      col = col.add(this.uSunColor.mul(mieHalo).mul(float(1.0).sub(density.mul(0.55))));
      col = col.add(vec3(0.55, 0.68, 0.85).mul(this.uLightning).mul(0.6));

      return vec4(col, alpha);
    })();

    this.cloudDome = new THREE.Mesh(cloudGeo, this.cloudMat);
    this.cloudDome.frustumCulled = false;
    this.group.add(this.cloudDome);

    // 2. Instanced Volumetric Crepuscular God-Ray Light Shafts between SF Skyscrapers (1 DC instead of 5!)
    this.shaftMat = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
    });

    this.shaftMat.colorNode = Fn(() => {
      const sUv = uv();
      const edgeX = sin(sUv.x.mul(Math.PI));
      const edgeY = smoothstep(0.0, 0.35, sUv.y).mul(invSmoothstep(0.15, 1.0, sUv.y));
      const dust = float(0.82).add(
        sin(sUv.x.mul(14.0).add(this.uShaftTime.mul(0.7)))
          .mul(cos(sUv.y.mul(8.0).sub(this.uShaftTime.mul(0.4))))
          .mul(0.18)
      );
      const a = edgeX.mul(edgeX).mul(edgeY).mul(this.uShaftOpacity).mul(dust);
      return vec4(this.uShaftColor.rgb, a);
    })();

    const shaftGeo = new THREE.PlaneGeometry(28, 128);
    this.shaftCoords = [
      [2 * BLOCK_STRIDE, 0],
      [2 * BLOCK_STRIDE, -1 * BLOCK_STRIDE],
      [1 * BLOCK_STRIDE, 0],
      [0, -1 * BLOCK_STRIDE],
      [3 * BLOCK_STRIDE, 0],
    ];
    this.shaftInst = new THREE.InstancedMesh(shaftGeo, this.shaftMat, this.shaftCoords.length);
    this.shaftInst.frustumCulled = false;
    this.shaftCoords.forEach(([sx, sz], i) => {
      _atmDummy.position.set(sx, 50, sz);
      _atmDummy.rotation.set(0, 0, 0);
      _atmDummy.scale.set(1, 1, 1);
      _atmDummy.updateMatrix();
      this.shaftInst.setMatrixAt(i, _atmDummy.matrix);
    });
    this.shaftInst.instanceMatrix.needsUpdate = true;
    this.group.add(this.shaftInst);

    // 3. Instanced Procedural TSL Marine-Layer Fog Banks ("Karl the Fog") across Golden Gate & SF Bay (1 DC instead of 6!)
    this.fogBankMat = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });

    this.fogBankMat.colorNode = Fn(() => {
      const fUv = uv();
      const wp = positionWorld;
      // Soft elliptical billboard feathering so ZERO hard quad edges ever appear
      const edgeX = sin(clamp(fUv.x, 0.0, 1.0).mul(Math.PI));
      const edgeY = smoothstep(0.0, 0.34, fUv.y).mul(invSmoothstep(0.48, 1.0, fUv.y));
      const softEnvelope = edgeX.mul(edgeX).mul(edgeY);

      // Animated 3-octave FBM billowing marine-layer curl wisps (world-space seeded so every bank is unique!)
      const wSeed = vec2(wp.x.mul(0.0038), wp.z.mul(0.0038));
      const drift = vec2(this.uFogTime.mul(0.026), this.uFogTime.mul(-0.008));
      const fbm1 = cloudFbm(fUv.mul(vec2(3.2, 1.5)).add(wSeed).add(drift));
      const fbm2 = cloudNoise(fUv.mul(vec2(6.4, 3.0)).sub(drift.mul(1.3)).add(fbm1.mul(0.85)));
      const wisps = smoothstep(0.24, 0.78, fbm1.mul(0.7).add(fbm2.mul(0.3)));

      // Top rim illuminated gently by Golden Hour / Noon sun; lower base stays cool Pacific mist
      const rimLit = smoothstep(0.32, 0.88, fUv.y).mul(0.65).add(fbm1.mul(0.35));
      const col = mix(this.uFogBankBase, this.uFogBankLit, clamp(rimLit, 0.0, 1.0));
      const alpha = clamp(softEnvelope.mul(wisps).mul(this.uFogBankOpacity), 0.0, 0.58);
      return vec4(col, alpha);
    })();

    this.fogBankStates = [
      // 4 Iconic "Karl the Fog" banks pouring through the Golden Gate Strait & curling over Marin Headlands saddle!
      { x: 40, y: 28, z: -720, yaw: 0.14, sx: 460, sy: 66, vx: 3.6, vz: 0.9, zone: 'gate' },
      { x: 260, y: 24, z: -685, yaw: -0.18, sx: 420, sy: 58, vx: 3.1, vz: 0.6, zone: 'gate' },
      { x: -160, y: 42, z: -800, yaw: 0.08, sx: 520, sy: 76, vx: 2.8, vz: 0.5, zone: 'gate' },
      { x: 440, y: 36, z: -770, yaw: -0.22, sx: 480, sy: 72, vx: 2.5, vz: 0.7, zone: 'gate' },
      // 4 Low coastal mist ribbons drifting along SF Bay & Alcatraz Strait
      { x: BAY_SHORELINE_X + 145, y: 18, z: -310, yaw: -Math.PI * 0.44, sx: 310, sy: 54, vx: 0.4, vz: 3.0, zone: 'bay' },
      { x: BAY_SHORELINE_X + 245, y: 24, z: -120, yaw: -Math.PI * 0.4, sx: 340, sy: 58, vx: 0.3, vz: 2.4, zone: 'bay' },
      { x: BAY_SHORELINE_X + 190, y: 16, z: 95, yaw: -Math.PI * 0.46, sx: 300, sy: 50, vx: 0.5, vz: 2.8, zone: 'bay' },
      { x: BAY_SHORELINE_X + 310, y: 26, z: -490, yaw: -Math.PI * 0.35, sx: 360, sy: 62, vx: 0.6, vz: 2.2, zone: 'bay' },
    ];

    const fogGeo = new THREE.PlaneGeometry(1, 1);
    this.fogBankInst = new THREE.InstancedMesh(fogGeo, this.fogBankMat, this.fogBankStates.length);
    this.fogBankInst.frustumCulled = false;
    this.syncFogBankMatrices();
    this.group.add(this.fogBankInst);
  }

  private syncFogBankMatrices(): void {
    for (let i = 0; i < this.fogBankStates.length; i++) {
      const b = this.fogBankStates[i];
      _atmDummy.position.set(b.x, b.y, b.z);
      _atmDummy.rotation.set(0, b.yaw, 0);
      _atmDummy.scale.set(b.sx, b.sy, 1);
      _atmDummy.updateMatrix();
      this.fogBankInst.setMatrixAt(i, _atmDummy.matrix);
    }
    this.fogBankInst.instanceMatrix.needsUpdate = true;
  }

  public update(
    dt: number,
    time: number,
    cameraPos: THREE.Vector3,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    tod: 'golden' | 'noon' | 'dusk' | 'night',
    weather: 'clear' | 'foggy' | 'rain',
    godRaysEnabled: boolean
  ): void {
    // Keep cloud dome centered on camera horizontally
    this.cloudDome.position.set(cameraPos.x, 0, cameraPos.z);

    this.uCloudTime.value = time;
    this.uFogTime.value = time;
    this.uSunDir.value.copy(sunDir);
    this.uSunColor.value.copy(sunColor);

    const coverage = weather === 'rain' ? 0.78 : weather === 'foggy' ? 0.66 : 0.44;
    this.uCoverage.value = THREE.MathUtils.lerp(
      this.uCoverage.value,
      coverage,
      Math.min(1, dt * 2)
    );

    if (tod === 'night') {
      this.uCloudBase.value.setHex(0x131c2b);
      this.uCloudLit.value.setHex(0x283a58);
      this.uMieStrength.value = 0.06;
      this.uFogBankBase.value.setHex(0x141d2c);
      this.uFogBankLit.value.setHex(0x283952);
    } else if (tod === 'dusk') {
      this.uCloudBase.value.setHex(0x4b425c);
      this.uCloudLit.value.setHex(0xd68964);
      this.uMieStrength.value = 0.28;
      this.uFogBankBase.value.setHex(0x4b475e);
      this.uFogBankLit.value.setHex(0xc48268);
    } else if (tod === 'golden') {
      this.uCloudBase.value.setHex(0x7c8696);
      this.uCloudLit.value.setHex(0xebd2b0);
      this.uMieStrength.value = 0.26;
      this.uFogBankBase.value.setHex(0x8c97a6);
      this.uFogBankLit.value.setHex(0xdec4a6);
    } else {
      this.uCloudBase.value.setHex(0x9fb2c7);
      this.uCloudLit.value.setHex(0xedf2f7);
      this.uMieStrength.value = 0.2;
      this.uFogBankBase.value.setHex(0x9db0c4);
      this.uFogBankLit.value.setHex(0xd9e4ef);
    }

    // Storm sheet lightning flash in rain
    if (weather === 'rain') {
      this.lightningCooldown -= dt;
      if (this.lightningCooldown <= 0) {
        this.lightningFlash = 0.65;
        this.lightningCooldown = 6 + Math.random() * 10;
      }
    }
    this.lightningFlash = Math.max(0, this.lightningFlash - dt * 4.2);
    this.uLightning.value = this.lightningFlash;

    // Orient instanced Volumetric Crepuscular God-Ray Shafts toward sun (1 DC total!)
    const showShafts = godRaysEnabled && tod !== 'night' && weather !== 'rain';
    this.shaftInst.visible = showShafts;
    if (showShafts) {
      this.uShaftTime.value = time;
      this.uShaftColor.value.copy(sunColor);
      this.uShaftOpacity.value =
        tod === 'golden' ? 0.032 : tod === 'dusk' ? 0.04 : 0.018;
      const tiltZ = -Math.atan2(sunDir.x, Math.max(0.25, sunDir.y)) * 0.45;
      const yaw = Math.atan2(cameraPos.x - 84, cameraPos.z) * 0.25;
      for (let i = 0; i < this.shaftCoords.length; i++) {
        const [sx, sz] = this.shaftCoords[i];
        _atmDummy.position.set(sx, 50, sz);
        _atmDummy.rotation.set(0, yaw, tiltZ);
        _atmDummy.scale.set(1, 1, 1);
        _atmDummy.updateMatrix();
        this.shaftInst.setMatrixAt(i, _atmDummy.matrix);
      }
      this.shaftInst.instanceMatrix.needsUpdate = true;
    }

    // Drift "Karl the Fog" marine-layer ribbons gently across the Golden Gate & SF Bay
    const targetFogOp =
      weather === 'foggy' ? 0.54 : weather === 'rain' ? 0.4 : tod === 'night' ? 0.28 : 0.26;
    this.uFogBankOpacity.value = THREE.MathUtils.lerp(
      this.uFogBankOpacity.value,
      targetFogOp,
      Math.min(1, dt * 2.5)
    );
    for (const b of this.fogBankStates) {
      b.x += b.vx * dt;
      b.z += b.vz * dt;
      if (b.zone === 'gate') {
        if (b.x > 640) b.x = -460;
        if (b.z > -560) b.z = -840;
      } else {
        if (b.z > 420) b.z = -520;
      }
    }
    this.syncFogBankMatrices();
  }
}
