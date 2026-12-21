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

/**
 * Volumetric Atmosphere System (Three.js r187 TSL WebGPU + WebGL2):
 * - Procedural FBM Coastal San Francisco Cloud Canopy with calibrated non-blinding Mie silver-lining scattering
 * - Volumetric Crepuscular God-Ray light shafts streaming between downtown skyscrapers
 * - Low-lying San Francisco Bay coastal fog banks drifting near the Golden Gate
 * - Dynamic Wind vector & optional Rainstorm sheet-lightning flash
 */
export class VolumetricAtmosphere {
  public readonly group = new THREE.Group();
  public readonly wind = new THREE.Vector2(1.4, -0.6);
  public lightningFlash = 0;

  private cloudMat: MeshBasicNodeMaterial;
  private shaftMat: MeshBasicNodeMaterial;
  private shaftsGroup = new THREE.Group();
  private fogBanks: THREE.Mesh[] = [];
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

  constructor() {
    // 1. Volumetric Raymarched Cloud Sky Canopy
    const cloudGeo = new THREE.SphereGeometry(1050, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.48);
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

      // Fade cleanly near horizon for seamless aerial perspective (drops to 0 for dir.y <= 0.04, triggering alphaTest discard)
      const horizonFade = smoothstep(0.04, 0.24, dir.y);
      const alpha = density.mul(horizonFade).mul(0.62);

      // Calibrated v4.5.1 restrained natural Mie silver-lining scattering (never blinds around sun or moon!)
      const sunStep = this.uSunDir.xz.mul(0.18);
      const shadowSample = cloudNoise(cloudUv.mul(2.0).add(drift.mul(2.0)).add(sunStep.mul(2.0)));
      const selfShadow = clamp(float(1.0).sub(shadowSample.sub(d1).mul(1.4)), 0.32, 1.0);
      const sunDot = max(dot(dir, normalize(this.uSunDir)), 0.0);
      const mieHalo = safePow(sunDot, 9.0)
        .mul(0.22)
        .add(safePow(sunDot, 36.0).mul(0.16))
        .mul(this.uMieStrength);

      let col: any = mix(this.uCloudBase, this.uCloudLit, selfShadow.mul(0.74).add(0.16));
      col = col.add(this.uSunColor.mul(mieHalo).mul(float(1.0).sub(density.mul(0.55))));
      col = col.add(vec3(0.55, 0.68, 0.85).mul(this.uLightning).mul(0.65));

      return vec4(col, alpha);
    })();

    const cloudDome = new THREE.Mesh(cloudGeo, this.cloudMat);
    cloudDome.frustumCulled = false;
    this.group.add(cloudDome);

    // 2. Subtle Volumetric Crepuscular God-Ray Light Shafts between SF Skyscrapers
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
    const shaftCoords: Array<[number, number]> = [
      [2 * BLOCK_STRIDE, 0],
      [2 * BLOCK_STRIDE, -1 * BLOCK_STRIDE],
      [1 * BLOCK_STRIDE, 0],
      [0, -1 * BLOCK_STRIDE],
      [3 * BLOCK_STRIDE, 0],
    ];
    for (const [sx, sz] of shaftCoords) {
      const m = new THREE.Mesh(shaftGeo, this.shaftMat);
      m.position.set(sx, 50, sz);
      this.shaftsGroup.add(m);
    }
    this.group.add(this.shaftsGroup);

    // 3. Coastal San Francisco Bay Mist / Marine Fog Ribbons
    const mistCanvas = document.createElement('canvas');
    mistCanvas.width = 256;
    mistCanvas.height = 128;
    const mctx = mistCanvas.getContext('2d')!;
    const mg = mctx.createRadialGradient(128, 64, 10, 128, 64, 120);
    mg.addColorStop(0, 'rgba(226, 234, 242, 0.34)');
    mg.addColorStop(0.6, 'rgba(210, 222, 235, 0.14)');
    mg.addColorStop(1, 'rgba(200, 214, 228, 0)');
    mctx.fillStyle = mg;
    mctx.fillRect(0, 0, 256, 128);
    const mistTex = new THREE.CanvasTexture(mistCanvas);

    const mistMat = new THREE.MeshBasicMaterial({
      map: mistTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });
    const mistGeo = new THREE.PlaneGeometry(260, 72);
    for (let i = 0; i < 6; i++) {
      const bank = new THREE.Mesh(mistGeo, mistMat);
      bank.position.set(
        BAY_SHORELINE_X + 75 + (i % 3) * 85,
        16 + (i % 2) * 14,
        -380 + i * 145
      );
      bank.rotation.y = -Math.PI * 0.42;
      this.fogBanks.push(bank);
      this.group.add(bank);
    }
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
    this.group.children[0].position.set(cameraPos.x, 0, cameraPos.z);

    this.uCloudTime.value = time;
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
    } else if (tod === 'dusk') {
      this.uCloudBase.value.setHex(0x4b425c);
      this.uCloudLit.value.setHex(0xd68964);
      this.uMieStrength.value = 0.3;
    } else if (tod === 'golden') {
      this.uCloudBase.value.setHex(0x7c8696);
      this.uCloudLit.value.setHex(0xebd2b0);
      this.uMieStrength.value = 0.28;
    } else {
      this.uCloudBase.value.setHex(0x9fb2c7);
      this.uCloudLit.value.setHex(0xedf2f7);
      this.uMieStrength.value = 0.22;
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

    // Orient subtle Volumetric Crepuscular God-Ray Shafts toward sun
    const showShafts = godRaysEnabled && tod !== 'night' && weather !== 'rain';
    this.shaftsGroup.visible = showShafts;
    if (showShafts) {
      this.uShaftTime.value = time;
      this.uShaftColor.value.copy(sunColor);
      this.uShaftOpacity.value =
        tod === 'golden' ? 0.032 : tod === 'dusk' ? 0.042 : 0.018;
      const tiltZ = -Math.atan2(sunDir.x, Math.max(0.25, sunDir.y)) * 0.45;
      const yaw = Math.atan2(cameraPos.x - 84, cameraPos.z);
      for (const child of this.shaftsGroup.children) {
        child.rotation.set(0, yaw * 0.25, tiltZ);
      }
    }

    // Drift coastal fog ribbons gently
    for (let i = 0; i < this.fogBanks.length; i++) {
      const b = this.fogBanks[i];
      b.position.z += dt * (2.8 + (i % 3) * 0.8);
      if (b.position.z > 460) b.position.z = -460;
      (b.material as THREE.MeshBasicMaterial).opacity =
        weather === 'foggy' ? 0.68 : weather === 'rain' ? 0.46 : 0.22;
    }
  }
}
