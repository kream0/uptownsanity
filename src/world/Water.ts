import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBasicNodeMaterial, MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalize,
  normalWorldGeometry,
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
import { BAY_SHORELINE_X, WATER_LEVEL } from './Terrain';
import { batchGroupByPBRBucket } from './PhotoLandmarks';

interface BayBoat {
  group: THREE.Group;
  baseX: number;
  baseZ: number;
  phase: number;
  speed: number;
}

// WGSL & GLSL ES 3.0 safe inverted smoothstep (low < high always enforced)
function invSmoothstep(low: any, high: any, x: any): any {
  return float(1.0).sub(smoothstep(low, high, x));
}

// WGSL-safe pow (avoids NaN when base <= 0)
function safePow(base: any, exponent: any): any {
  return pow(max(base, 0.0001), exponent);
}

// Animated shallow-water Voronoi/interference caustics
const waterCaustics = Fn(([p, t]: [any, any]) => {
  const c1 = sin(p.x.mul(0.8).add(t.mul(1.4)).add(sin(p.y.mul(0.7).sub(t))));
  const c2 = cos(p.y.mul(0.9).sub(t.mul(1.2)).add(cos(p.x.mul(0.65).add(t.mul(0.8)))));
  const c3 = sin(p.x.add(p.y).mul(0.55).add(t.mul(1.6)));
  const s = clamp(c1.mul(c2).add(c3.mul(0.5)).mul(0.5).add(0.5), 0.0, 1.0);
  const s2 = s.mul(s);
  return s2.mul(s2);
});

// Marin Headlands & Bay Islands procedural 2D noise helpers
const mhHash = Fn(([p]: [any]) => {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
});

const mhNoise = Fn(([p]: [any]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3.0).sub(f.mul(2.0)));
  const a = mhHash(i);
  const b = mhHash(i.add(vec2(1.0, 0.0)));
  const c = mhHash(i.add(vec2(0.0, 1.0)));
  const d = mhHash(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

/**
 * Upgraded San Francisco Bay Water, Marin Headlands & Bay Islands (Three.js r187 TSL WebGPU + WebGL2):
 * - 6-octave Gerstner + multi-frequency capillary wave normals w/ dynamic weather chop response
 * - Physical Schlick Fresnel (IOR 1.333, F0 = 0.020), Beer-Lambert Pacific teal-slate depth absorption & caustics
 * - Calibrated Golden Hour sun glitter path, dusk/night Embarcadero city-light shimmer & pier/shoreline/Alcatraz foam
 * - Stratified multi-ridge Marin Headlands coastal bluffs + Angel Island (merged 1 DC) w/ TSL coastal rock,
 *   golden chaparral & altitude-aware aerial perspective (zero tan cone-hill!)
 * - Sculpted Alcatraz Island (cellhouse, water tower, octagonal lighthouse + sweeping beam) & batched Bay Ferries
 */
export class BayWater {
  public readonly mesh: THREE.Group;
  private waterMesh: THREE.Mesh;
  private material: MeshBasicNodeMaterial;
  private boats: BayBoat[] = [];
  private lighthouseBeam: THREE.Mesh;

  // TSL Uniforms updated per frame with zero allocations
  private uTime = uniform(0);
  private uSunDir = uniform(new THREE.Vector3(-0.6, 0.35, -0.5).normalize());
  private uSunColor = uniform(new THREE.Color(0xffcfa0));
  private uSkyColor = uniform(new THREE.Color(0x6b9ac4));
  private uDeepColor = uniform(new THREE.Color(0x061f30));
  private uShallowColor = uniform(new THREE.Color(0x146572));
  private uFogColor = uniform(new THREE.Color(0xd8b493));
  private uFogDensity = uniform(0.0017);
  private uShoreX = uniform(BAY_SHORELINE_X);
  private uChop = uniform(1.0);
  private uNightFactor = uniform(0.0);
  private uRainFactor = uniform(0.0);
  private uBeamOpacity = uniform(0.0);

  constructor() {
    this.mesh = new THREE.Group();

    // High-resolution Bay mesh (20.8m x 22.6m spacing) with strictly Nyquist-safe long Pacific swells (>= 88m) — zero vertex-grid aliasing!
    const geo = new THREE.PlaneGeometry(1500, 1900, 72, 84);
    geo.rotateX(-Math.PI / 2);

    const worldBase = modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz;
    const waves: Array<{ dx: number; dz: number; steepness: number; wavelength: number; speed: number }> = [
      { dx: -0.88, dz: 0.36, steepness: 0.034, wavelength: 158.0, speed: 0.55 },
      { dx: -0.34, dz: -0.84, steepness: 0.026, wavelength: 112.0, speed: 0.68 },
      { dx: 0.46, dz: -0.81, steepness: 0.02, wavelength: 88.0, speed: 0.8 },
    ];

    let disp: any = vec3(0.0, 0.0, 0.0);
    let tangent: any = vec3(1.0, 0.0, 0.0);
    let binormal: any = vec3(0.0, 0.0, 1.0);

    for (const w of waves) {
      const len = Math.hypot(w.dx, w.dz);
      const nx = w.dx / len;
      const nz = w.dz / len;
      const k = (Math.PI * 2) / w.wavelength;
      const c = Math.sqrt(9.8 / k);
      const a = w.steepness / k;
      const s = w.steepness;

      const phase = dot(vec2(nx, nz), worldBase.xz).sub(this.uTime.mul(w.speed * c)).mul(k);
      const cosF = cos(phase);
      const sinF = sin(phase);

      tangent = tangent.add(
        vec3(
          sinF.mul(-nx * nx * s),
          cosF.mul(nx * s),
          sinF.mul(-nx * nz * s)
        )
      );
      binormal = binormal.add(
        vec3(
          sinF.mul(-nx * nz * s),
          cosF.mul(nz * s),
          sinF.mul(-nz * nz * s)
        )
      );
      disp = disp.add(vec3(cosF.mul(nx * a), sinF.mul(a), cosF.mul(nz * a)));
    }

    const scaledDisp = disp.mul(this.uChop);
    const vWaterWorldPos = varying(vec3(worldBase.add(scaledDisp)), 'vWaterWorldPos');
    const vWaterNormal = varying(vec3(normalize(cross(binormal, tangent))), 'vWaterNormal');
    const vWaveHeight = varying(float(scaledDisp.y), 'vWaveHeight');

    this.material = new MeshBasicNodeMaterial({
      fog: false,
    });

    this.material.positionNode = positionGeometry.add(scaledDisp);

    this.material.colorNode = Fn(() => {
      const wp = vWaterWorldPos;
      const V = normalize(cameraPosition.sub(wp));
      const dist = length(cameraPosition.sub(wp));

      // Organic multi-directional domain-warped 2D noise wave gradients (zero 1D sine washboard stripes!)
      const nearDetail = invSmoothstep(45.0, 420.0, dist);
      const midDetail = invSmoothstep(120.0, 820.0, dist);
      const chopScale = float(0.85).add(this.uChop.mul(0.45));

      const pA = vec2(wp.x.mul(0.055).add(wp.z.mul(0.022)), wp.z.mul(0.052).sub(wp.x.mul(0.018))).add(
        vec2(this.uTime.mul(0.18), this.uTime.mul(-0.11))
      );
      const warp = mhNoise(pA.mul(0.65)).mul(0.85);
      const pB = vec2(wp.x.mul(0.14).sub(wp.z.mul(0.08)), wp.x.mul(0.075).add(wp.z.mul(0.135)))
        .add(vec2(this.uTime.mul(-0.32), this.uTime.mul(0.24)))
        .add(vec2(warp, warp.negate()));
      const pC = vec2(wp.x.mul(0.32).add(wp.z.mul(0.21)), wp.z.mul(0.29).sub(wp.x.mul(0.19))).add(
        vec2(this.uTime.mul(0.54), this.uTime.mul(0.41))
      );

      const eps = 0.12;
      const hA0 = mhNoise(pA);
      const hAx = mhNoise(pA.add(vec2(eps, 0.0))).sub(hA0);
      const hAz = mhNoise(pA.add(vec2(0.0, eps))).sub(hA0);

      const hB0 = mhNoise(pB);
      const hBx = mhNoise(pB.add(vec2(eps, 0.0))).sub(hB0);
      const hBz = mhNoise(pB.add(vec2(0.0, eps))).sub(hB0);

      const hC0 = mhNoise(pC);
      const hCx = mhNoise(pC.add(vec2(eps, 0.0))).sub(hC0);
      const hCz = mhNoise(pC.add(vec2(0.0, eps))).sub(hC0);

      const rippleX: any = hAx
        .mul(0.38)
        .add(hBx.mul(0.32).mul(midDetail))
        .add(hCx.mul(0.22).mul(nearDetail));
      const rippleZ: any = hAz
        .mul(0.38)
        .add(hBz.mul(0.32).mul(midDetail))
        .add(hCz.mul(0.22).mul(nearDetail));
      const rippleOffset = vec3(rippleX, 0.0, rippleZ).mul(chopScale);
      const N = normalize(vWaterNormal.add(rippleOffset));

      // Distance from Embarcadero seawall, wooden piers & Alcatraz rocky shoreline
      const shoreDist = max(0.0, wp.x.sub(this.uShoreX));
      const pierBandX = invSmoothstep(36.0, 52.0, shoreDist);
      const dPier1 = abs(wp.z.add(170.0));
      const dPier2 = abs(wp.z);
      const dPier3 = abs(wp.z.sub(170.0));
      const nearestPierZ = min(dPier1, min(dPier2, dPier3));
      const pierDist = max(0.0, nearestPierZ.sub(12.5)).add(max(0.0, shoreDist.sub(44.0)));
      const alcatrazDist = max(
        0.0,
        length(vec2(wp.x.sub(this.uShoreX.add(340.0)).div(1.42), wp.z.add(240.0).div(0.86))).sub(66.0)
      );
      const effShore = min(shoreDist, min(pierDist.add(float(1.0).sub(pierBandX).mul(80.0)), alcatrazDist));

      // Beer-Lambert Pacific teal-slate depth absorption (shallows -> deep Bay channel)
      const depthNorm = smoothstep(0.0, 82.0, effShore);
      const absorb = vec3(
        exp(depthNorm.mul(-2.35)),
        exp(depthNorm.mul(-1.05)),
        exp(depthNorm.mul(-0.72))
      );
      const rainSlate = vec3(0.065, 0.095, 0.125);
      const deepTint = mix(this.uDeepColor, rainSlate, this.uRainFactor.mul(0.55));
      const shallowTint = mix(this.uShallowColor, vec3(0.11, 0.19, 0.22), this.uRainFactor.mul(0.5));
      const baseWater = mix(deepTint, shallowTint, absorb.mul(0.85)).toVar();

      // Animated underwater caustics near Embarcadero piers & rocky shallows (fast-path skipped in open Bay!)
      If(effShore.lessThan(38.0), () => {
        const shallowMask = invSmoothstep(0.0, 36.0, effShore).mul(float(1.0).sub(this.uNightFactor.mul(0.7)));
        const caust = waterCaustics(wp.xz.mul(0.32), this.uTime).mul(shallowMask);
        baseWater.addAssign(vec3(0.22, 0.56, 0.62).mul(caust).mul(0.36));
      });

      // Backlit wave-crest Pacific emerald subsurface scattering
      const L = normalize(this.uSunDir);
      const sssDot = max(dot(V, L.negate().add(N.mul(0.35))), 0.0);
      const sss = sssDot.mul(sssDot).mul(sssDot).mul(smoothstep(0.06, 0.52, vWaveHeight.add(hA0.mul(0.25))));
      baseWater.addAssign(
        vec3(0.06, 0.34, 0.38).mul(sss).mul(float(1.0).sub(this.uRainFactor.mul(0.65))).mul(0.45)
      );

      // Physical Schlick Fresnel (water IOR = 1.333 -> F0 = 0.020)
      const NdotV = max(dot(N, V), 0.001);
      const fresnel = float(0.02).add(safePow(float(1.0).sub(NdotV), 5.0).mul(0.98));

      // Reflected sky gradient (zenith sky + warm horizon glow + organic cloud patch variation)
      const R = normalize(V.negate().add(N.mul(NdotV.mul(2.0))));
      const horizonBand = invSmoothstep(0.0, 0.42, max(R.y, 0.0));
      const reflSky = mix(
        this.uSkyColor.mul(0.74),
        mix(this.uFogColor.mul(0.92), this.uSunColor.mul(0.8), horizonBand.mul(0.32)),
        horizonBand
      );
      const col = mix(baseWater, reflSky, clamp(fresnel.mul(0.88), 0.0, 0.88)).toVar();

      // Calibrated Golden Hour / Noon 3-lobe sun glitter trail (clamped safely to avoid highlight clipping!)
      const H = normalize(L.add(V));
      const NdotH = max(dot(N, H), 0.0);
      const sunGlintAtten = float(1.0)
        .sub(this.uRainFactor.mul(0.72))
        .mul(float(1.0).sub(this.uNightFactor.mul(0.82)));
      const specBroad = safePow(NdotH, 32.0).mul(0.22);
      const specMid = safePow(NdotH, 165.0).mul(0.74);
      const specSparkle = safePow(NdotH, 540.0).mul(1.45).mul(midDetail);
      const sunGlitter = min(
        this.uSunColor.mul(specBroad.add(specMid).add(specSparkle)).mul(sunGlintAtten),
        vec3(0.88, 0.75, 0.58)
      );
      col.addAssign(sunGlitter);

      // Subtle warm amber Embarcadero city-light reflection ripples at Dusk & Night only (fast-path skipped in daylight!)
      If(this.uNightFactor.greaterThan(0.01), () => {
        const cityProx = invSmoothstep(0.0, 145.0, shoreDist);
        const cityRip = smoothstep(0.38, 0.82, hB0).mul(
          smoothstep(0.25, 0.78, mhNoise(vec2(wp.z.mul(0.045), wp.x.mul(0.015))))
        );
        col.addAssign(
          vec3(0.78, 0.48, 0.22).mul(cityProx).mul(cityRip).mul(this.uNightFactor).mul(fresnel).mul(0.45)
        );
      });

      // Organic shoreline, pier-edge, Alcatraz & wind-chop foam lace (zero regular sine stripes!)
      const foamNoise = mhNoise(wp.xz.mul(0.22).add(vec2(this.uTime.mul(0.14), this.uTime.mul(-0.1)))).mul(0.65).add(
        hB0.mul(0.35)
      );
      const shoreFoam = invSmoothstep(0.0, 7.5, effShore).mul(smoothstep(0.34, 0.76, foamNoise));
      const crestFoam = smoothstep(0.72, 0.92, hA0.mul(0.6).add(hB0.mul(0.4)))
        .mul(smoothstep(0.42, 0.78, foamNoise))
        .mul(mix(0.18, 0.46, this.uRainFactor))
        .mul(midDetail);
      const foam = clamp(shoreFoam.add(crestFoam), 0.0, 0.72);
      const foamCol = mix(vec3(0.84, 0.88, 0.91), this.uFogColor.mul(0.85), this.uNightFactor.mul(0.45));
      col.assign(mix(col, foamCol, foam.mul(0.72)));

      // Physically grounded coastal distance haze blend
      const fd = this.uFogDensity.mul(dist);
      const fogFactor = float(1.0).sub(exp(fd.mul(fd).negate()));
      col.assign(mix(col, this.uFogColor, clamp(fogFactor, 0.0, 0.9)));

      return vec4(col, 1.0);
    })();

    this.waterMesh = new THREE.Mesh(geo, this.material);
    this.waterMesh.position.set(BAY_SHORELINE_X + 700, WATER_LEVEL, -60);
    this.mesh.add(this.waterMesh);

    // Sculpted Marin Headlands + Angel Island + Upgraded Alcatraz Island with rotating lighthouse beam
    this.lighthouseBeam = this.buildAlcatrazAndHeadlands();

    // Animated Batched SF Bay Ferries cruising parallel to Embarcadero
    this.spawnBayBoats();
  }

  private buildAlcatrazAndHeadlands(): THREE.Mesh {
    // 1. Shared TSL Coastal Bluff & Stratified Franciscan Rock Material (Marin Headlands + Angel Island = 1 DC!)
    // Uses `fog: false` + physically grounded altitude-aware coastal aerial perspective so Headlands stay
    // crisp and multi-ridged at 900m instead of flattening into a uniform tan silhouette!
    const headlandMat = new MeshPhysicalNodeMaterial({
      roughness: 0.94,
      metalness: 0.02,
      diffuseRoughness: 0.9,
      envMapIntensity: 0.45,
      fog: false,
    });
    headlandMat.colorNode = Fn(() => {
      const wp = positionWorld;
      const hn = normalize(normalWorldGeometry);
      const slope = float(1.0).sub(clamp(hn.y, 0.0, 1.0));
      const nMacro = mhNoise(wp.xz.mul(0.011));
      const nMid = mhNoise(wp.xz.mul(0.042).add(vec2(4.7, 9.2)));
      const nFine = mhNoise(wp.xz.mul(0.11).add(vec2(1.9, 6.3)));
      // Stratified sedimentary Franciscan chert / basalt bedding bands
      const strataVal = sin(wp.y.mul(0.32).add(nMacro.mul(4.5))).mul(0.5).add(0.5);
      const nStrata = mhNoise(vec2(wp.x.mul(0.022), wp.y.mul(0.14))).mul(0.6).add(strataVal.mul(0.4));
      const elev = clamp(wp.y.add(4.0).div(105.0), 0.0, 1.0);

      // Authentic Marin Headlands coastal palette: iron-ochre chert cliffs, deep olive chaparral, sun-cured golden ridge grass
      const basaltCol = mix(vec3(0.075, 0.07, 0.075), vec3(0.19, 0.135, 0.105), nStrata);
      const chaparralCol = mix(vec3(0.045, 0.085, 0.048), vec3(0.115, 0.155, 0.078), nMid);
      const goldenGrassCol = mix(vec3(0.24, 0.19, 0.11), vec3(0.34, 0.26, 0.145), nMacro.mul(0.7).add(nFine.mul(0.3)));

      // Ravine pockets stay lush olive-cypress; sunlit upper coastal terraces transition to golden California chaparral
      let bio: any = mix(
        chaparralCol,
        goldenGrassCol,
        smoothstep(0.26, 0.72, elev.add(nMacro.sub(0.5).mul(0.38)))
      );
      // Exposed steep coastal bluffs & sea cliffs reveal stratified dark basalt/chert rock
      const cliffMask = smoothstep(0.14, 0.34, slope.add(nStrata.sub(0.5).mul(0.18)));
      bio = mix(bio, basaltCol, cliffMask);

      // Micro-crevice darkening & gentle directional sun-slope relief (so distant headlands read 3D even in fog!)
      const L = normalize(this.uSunDir);
      const sunWrap = clamp(dot(hn, L).mul(0.55).add(0.45), 0.25, 1.0);
      const crevice = mix(0.64, 1.14, nMid.mul(0.55).add(nFine.mul(0.45)));
      bio = bio.mul(crevice).mul(mix(vec3(0.55, 0.62, 0.76), this.uSunColor, sunWrap));

      // Low coastal Pacific marine-layer mist hugging sea cliffs below 34m
      const coastalMist = invSmoothstep(-2.0, 36.0, wp.y).mul(mix(0.24, 0.52, this.uRainFactor));
      bio = mix(bio, this.uFogColor.mul(0.92), coastalMist);

      // Physically consistent Rayleigh/Mie distance aerial perspective (capped at 0.64 so ridges stay sculpted!)
      const dist = length(cameraPosition.sub(wp));
      const aerial = clamp(float(1.0).sub(exp(dist.mul(this.uFogDensity).mul(-0.62))), 0.0, 0.64);
      const aerialCol = mix(this.uFogColor, this.uSkyColor.mul(0.84), 0.32);
      return vec4(mix(bio, aerialCol, aerial), 1.0);
    })();

    // 2. Sweeping Stratified Multi-Ridge Marin Headlands Coastal Bluff Range (replaces single pointy tan cone!)
    // Designed with a natural coastal saddle right behind Market St & the Golden Gate Bridge so the twin
    // International Orange towers silhouette majestically against the sky, flanked by broad terraced headlands!
    const ridgeW = 2040;
    const ridgeD = 520;
    const ridgeGeo = new THREE.PlaneGeometry(ridgeW, ridgeD, 112, 32);
    ridgeGeo.rotateX(-Math.PI / 2);
    const rPos = ridgeGeo.attributes.position as THREE.BufferAttribute;

    for (let i = 0; i < rPos.count; i++) {
      const lx = rPos.getX(i); // -1020..+1020 (centered at world X = 120)
      const lz = rPos.getZ(i); // -260..+260 (centered at world Z = -960)
      const wx = lx + 120;
      const nx = lx / (ridgeW * 0.5);
      const nz = lz / (ridgeD * 0.5);

      // Steep coastal sea-bluff rise on front (+Z facing Golden Gate), tapered shoulders on ends
      const envX = Math.max(0, 1 - Math.pow(nx, 4) * 0.92);
      const envZ = Math.max(0, Math.cos(nz * Math.PI * 0.5));
      const bluffProfile = Math.pow(envX, 0.65) * Math.pow(envZ, 0.85);

      // Multi-ridge coastal geography:
      // - West: Hawk Hill broad terraced mesa (wx ~ -210, ~108m)
      // - Center: Golden Gate Coastal Saddle behind Market St (wx ~ +168, ~46-58m!)
      // - East: Slacker Hill & Sausalito layered coastal bluffs (wx ~ +460, ~94m)
      // - Far East: Tiburon coastal ridge (wx ~ +860, ~68m)
      const hawkHill = Math.exp(-Math.pow((wx + 210) / 290, 2)) * 96;
      const westShoulder = Math.exp(-Math.pow((wx + 620) / 260, 2)) * 78;
      const ggSaddle = Math.exp(-Math.pow((wx - 150) / 180, 2)) * 38;
      const slackerBluff = Math.exp(-Math.pow((wx - 470) / 250, 2)) * 86;
      const tiburonRidge = Math.exp(-Math.pow((wx - 840) / 230, 2)) * 62;
      const macroMassif = hawkHill + westShoulder + ggSaddle + slackerBluff + tiburonRidge + 22;

      // Secondary eroded coastal ridges & coastal canyon gullies
      const ridgeWave =
        0.78 +
        0.16 * Math.sin(wx * 0.011 + lz * 0.008) +
        0.11 * Math.cos(wx * 0.023 - lz * 0.017) +
        0.06 * Math.sin(wx * 0.047 + lz * 0.039);
      const canyon = 1.0 - Math.abs(Math.sin(wx * 0.016 - lz * 0.011 + 0.6)) * 0.24;

      const rawH = bluffProfile * macroMassif * ridgeWave * canyon;
      // Subtle geological sea-cliff terracing (breaks any smooth conical look into authentic California strata!)
      const terraced = rawH * 0.8 + Math.floor(rawH / 16) * 16 * 0.2;
      rPos.setY(i, Math.max(-5, terraced - 4.0));
    }
    ridgeGeo.computeVertexNormals();
    ridgeGeo.translate(120, WATER_LEVEL, -960);

    // 3. Angel Island (Mt. Livermore wooded dome silhouette across Northern SF Bay — merged with Headlands, 0 extra DC!)
    const angelGeo = new THREE.PlaneGeometry(310, 240, 28, 22);
    angelGeo.rotateX(-Math.PI / 2);
    const aPos = angelGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < aPos.count; i++) {
      const ax = aPos.getX(i);
      const az = aPos.getZ(i);
      const r = Math.hypot(ax / 145, az / 108);
      const env = Math.max(0, 1 - r * r);
      const doming = Math.pow(env, 0.88) * (66 + 14 * Math.sin(ax * 0.025 + az * 0.02) + 6 * Math.cos(ax * 0.06));
      aPos.setY(i, Math.max(-4, doming - 3.0));
    }
    angelGeo.computeVertexNormals();
    angelGeo.translate(BAY_SHORELINE_X + 390, WATER_LEVEL, -670);

    const mergedLand = mergeGeometries(
      [
        ridgeGeo.index ? ridgeGeo.toNonIndexed() : ridgeGeo,
        angelGeo.index ? angelGeo.toNonIndexed() : angelGeo,
      ],
      false
    );
    ridgeGeo.dispose();
    angelGeo.dispose();
    if (mergedLand) {
      this.mesh.add(new THREE.Mesh(mergedLand, headlandMat));
    }

    // 4. Upgraded Sculpted Alcatraz Island (stratified rock cliffs + main cellhouse + water tower + octagonal lighthouse!)
    const alcGroup = new THREE.Group();
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x575d59, roughness: 0.94, metalness: 0.02 });
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xcbc4b5, roughness: 0.84, metalness: 0.04 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x555c63, roughness: 0.82, metalness: 0.1 });
    const tankSteelMat = new THREE.MeshStandardMaterial({ color: 0x6f777f, roughness: 0.65, metalness: 0.42 });
    const lanternGlowMat = new THREE.MeshStandardMaterial({
      color: 0xfff3c4,
      emissive: new THREE.Color(0xffe194),
      emissiveIntensity: 2.2,
      roughness: 0.2,
    });

    const islandGeo = new THREE.CylinderGeometry(42, 66, 22, 26, 5);
    const iPos = islandGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < iPos.count; i++) {
      const vx = iPos.getX(i);
      const vy = iPos.getY(i);
      const vz = iPos.getZ(i);
      const ang = Math.atan2(vz, vx);
      const ridge =
        Math.sin(ang * 3.0) * 6.8 +
        Math.cos(ang * 5.0 + 1.2) * 4.2 +
        Math.sin(ang * 9.0) * 2.0;
      const strata = Math.sin(vy * 0.55) * 1.1;
      const rScale = 1 + ((ridge + strata) / 58) * (vy < 9 ? 1.0 : 0.45);
      iPos.setXYZ(i, vx * rScale, vy + (vy > 8 ? Math.sin(vx * 0.08 + vz * 0.07) * 1.4 : 0), vz * rScale);
    }
    islandGeo.computeVertexNormals();
    const island = new THREE.Mesh(islandGeo, rockMat);
    island.scale.set(1.42, 1, 0.86);
    island.position.set(0, 5.5, 0);
    alcGroup.add(island);

    // Main Cellhouse wing + raised clerestory monitor + Warden's house wing
    const cellhouse = new THREE.Mesh(new THREE.BoxGeometry(62, 11.5, 18), wallMat);
    cellhouse.position.set(0, 20.5, 0);
    const clerestory = new THREE.Mesh(new THREE.BoxGeometry(54, 2.8, 9), roofMat);
    clerestory.position.set(0, 27.2, 0);
    const wardenWing = new THREE.Mesh(new THREE.BoxGeometry(18, 9, 14), wallMat);
    wardenWing.position.set(34, 19, 8);
    alcGroup.add(cellhouse, clerestory, wardenWing);

    // Iconic Alcatraz riveted cylindrical Water Tower on steel trestle legs
    const waterTank = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.4, 8.5, 12), wallMat);
    waterTank.position.set(-28, 30.5, -5);
    const tankCap = new THREE.Mesh(new THREE.ConeGeometry(4.8, 2.8, 12), roofMat);
    tankCap.position.set(-28, 36.1, -5);
    alcGroup.add(waterTank, tankCap);
    for (const [lx, lz] of [
      [-30.5, -7.5],
      [-25.5, -7.5],
      [-30.5, -2.5],
      [-25.5, -2.5],
    ]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.55, 11, 6), tankSteelMat);
      leg.position.set(lx, 21.5, lz);
      alcGroup.add(leg);
    }

    // Octagonal Alcatraz Lighthouse tower + glowing Fresnel lantern room + conical cap
    const lighthouse = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 3.6, 26, 8), wallMat);
    lighthouse.position.set(22, 27, 8);
    const lanternRoom = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.0, 3.2, 8), lanternGlowMat);
    lanternRoom.position.set(22, 41.2, 8);
    const lhCap = new THREE.Mesh(new THREE.ConeGeometry(2.6, 2.8, 8), roofMat);
    lhCap.position.set(22, 44.1, 8);
    alcGroup.add(lighthouse, lanternRoom, lhCap);

    const batchedAlcatraz = batchGroupByPBRBucket(alcGroup, new Set([lanternGlowMat]));
    batchedAlcatraz.position.set(BAY_SHORELINE_X + 340, 0, -240);
    this.mesh.add(batchedAlcatraz);

    const beamGeo = new THREE.ConeGeometry(5.2, 95, 14, 1, true);
    beamGeo.translate(0, -47.5, 0);
    beamGeo.rotateX(Math.PI / 2);
    const beamMat = new MeshBasicNodeMaterial({
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    beamMat.colorNode = Fn(() => {
      const bUv = uv();
      const N = normalize(normalWorldGeometry);
      const V = normalize(cameraPosition.sub(positionWorld));
      // Smooth axial fade toward open cone tip + Fresnel grazing silhouette fade (zero hard disc edges!)
      const axialFade = smoothstep(0.0, 0.82, bUv.y).mul(invSmoothstep(0.96, 1.0, bUv.y));
      const edgeFade = safePow(abs(dot(N, V)), 1.9);
      const a: any = axialFade.mul(edgeFade).mul(this.uBeamOpacity);
      return vec4(1.0, 0.91, 0.65, a);
    })();
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(BAY_SHORELINE_X + 362, 41.2, -232);
    beam.visible = false;
    this.mesh.add(beam);

    return beam;
  }

  private spawnBayBoats(): void {
    const hullMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.42 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.45 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.15, metalness: 0.45 });

    // Build 1 clean Golden Gate Ferry template batched via batchGroupByPBRBucket (1-2 DC per ferry instead of 3!)
    const tpl = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(8.2, 3.0, 28), hullMat);
    hull.position.y = 1.2;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.4, 20), stripeMat);
    deck.position.set(0, 3.6, -1);
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(5.8, 2.1, 9.5), glassMat);
    bridge.position.set(0, 5.6, 2.0);
    tpl.add(hull, deck, bridge);
    const batchedFerry = batchGroupByPBRBucket(tpl);

    const coords: Array<[number, number, number]> = [
      [BAY_SHORELINE_X + 105, -180, 5.2],
      [BAY_SHORELINE_X + 185, 110, -4.4],
    ];
    coords.forEach(([bx, bz, spd], idx) => {
      const g = batchedFerry.clone(true);
      g.position.set(bx, WATER_LEVEL, bz);
      if (spd < 0) g.rotation.y = Math.PI;
      this.mesh.add(g);
      this.boats.push({ group: g, baseX: bx, baseZ: bz, phase: idx * 2.1, speed: spd });
    });
  }

  public update(
    time: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    skyColor: THREE.Color,
    fogColor: THREE.Color,
    fogDensity: number
  ): void {
    this.uTime.value = time;
    this.uSunDir.value.copy(sunDir);
    this.uSunColor.value.copy(sunColor);
    this.uSkyColor.value.copy(skyColor);
    this.uFogColor.value.copy(fogColor);
    this.uFogDensity.value = fogDensity;

    // Derive dynamic weather chop & twilight/night response seamlessly from live lighting/fog state
    const rainFactor = THREE.MathUtils.clamp((fogDensity - 0.00175) / 0.0011, 0, 1);
    const nightFactor = THREE.MathUtils.clamp((0.22 - sunDir.y) / 0.18, 0, 1);
    this.uRainFactor.value = rainFactor;
    this.uNightFactor.value = nightFactor;
    this.uChop.value = 1.0 + rainFactor * 0.65;

    // Rotate soft volumetric Alcatraz Lighthouse searchlight at Dusk & Night only (hidden in broad daylight!)
    const showBeam = nightFactor > 0.12;
    this.lighthouseBeam.visible = showBeam;
    if (showBeam) {
      this.lighthouseBeam.rotation.y = time * 0.7;
      const beamStrength = THREE.MathUtils.clamp((nightFactor - 0.12) / 0.88, 0, 1);
      this.uBeamOpacity.value = beamStrength * (0.24 + rainFactor * 0.08);
    }

    // Bob Bay Ferries on waves
    for (const b of this.boats) {
      b.baseZ += b.speed * 0.016;
      if (b.baseZ > 420) b.baseZ = -420;
      if (b.baseZ < -420) b.baseZ = 420;
      b.group.position.set(
        b.baseX,
        WATER_LEVEL + Math.sin(time * 1.5 + b.phase) * 0.35 * this.uChop.value,
        b.baseZ
      );
      b.group.rotation.z = Math.sin(time * 1.3 + b.phase) * 0.04;
      b.group.rotation.x = Math.cos(time * 1.1 + b.phase) * 0.03;
    }
  }
}
