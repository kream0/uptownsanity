import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  Fn,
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
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { BAY_SHORELINE_X, WATER_LEVEL } from './Terrain';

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

// Marin Headlands procedural 2D noise helpers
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
 * Upgraded San Francisco Bay Water System (Three.js r187 TSL WebGPU + WebGL2):
 * - Multi-octave Gerstner + capillary spectrum waves via TSL positionNode & analytical varyings
 * - Shallow-water animated underwater Caustics near Embarcadero piers
 * - Depth-based refraction/absorption tint, Fresnel sky reflections, dual-lobe sun glitter & shoreline foam
 * - Alcatraz Island with rotating lighthouse beam, TSL EON Marin Headlands, and bobbing Bay Ferries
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
  private uDeepColor = uniform(new THREE.Color(0x072133));
  private uShallowColor = uniform(new THREE.Color(0x166b78));
  private uFogColor = uniform(new THREE.Color(0xd8b493));
  private uFogDensity = uniform(0.0017);
  private uShoreX = uniform(BAY_SHORELINE_X);

  constructor() {
    this.mesh = new THREE.Group();

    const geo = new THREE.PlaneGeometry(1400, 1800, 36, 36);
    geo.rotateX(-Math.PI / 2);

    // Build 4-octave Gerstner wave displacement & analytical tangent/binormal in TSL vertex stage
    const worldBase = modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz;
    const waves: Array<{ dx: number; dz: number; steepness: number; wavelength: number; speed: number }> = [
      { dx: -0.85, dz: 0.35, steepness: 0.14, wavelength: 30.0, speed: 0.9 },
      { dx: -0.4, dz: -0.8, steepness: 0.1, wavelength: 16.0, speed: 1.15 },
      { dx: 0.35, dz: -0.88, steepness: 0.07, wavelength: 9.0, speed: 1.38 },
      { dx: -0.6, dz: 0.72, steepness: 0.05, wavelength: 5.2, speed: 1.65 },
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

    const vWaterWorldPos = varying(vec3(worldBase.add(disp)), 'vWaterWorldPos');
    const vWaterNormal = varying(vec3(normalize(cross(binormal, tangent))), 'vWaterNormal');
    const vWaveHeight = varying(float(disp.y), 'vWaveHeight');

    this.material = new MeshBasicNodeMaterial({
      fog: false,
    });

    this.material.positionNode = positionGeometry.add(disp);

    this.material.colorNode = Fn(() => {
      const wp = vWaterWorldPos;
      const V = normalize(cameraPosition.sub(wp));

      // Multi-frequency animated capillary ripples
      const r1 = sin(wp.x.mul(0.62).add(this.uTime.mul(1.8))).mul(
        cos(wp.z.mul(0.54).sub(this.uTime.mul(1.3)))
      );
      const r2 = sin(wp.x.mul(1.45).sub(this.uTime.mul(2.2)).add(wp.z.mul(0.95)));
      const r3 = cos(wp.x.mul(2.7).add(wp.z.mul(2.1)).sub(this.uTime.mul(3.1)));
      const rippleOffset = vec3(
        r1.mul(0.075).add(r2.mul(0.045)).add(r3.mul(0.025)),
        0.0,
        r2.mul(0.065).sub(r3.mul(0.025))
      );
      const N = normalize(vWaterNormal.add(rippleOffset));

      // Depth-based water refraction/absorption tint near Embarcadero seawall
      const shoreDist = max(0.0, wp.x.sub(this.uShoreX));
      const depthFactor = smoothstep(0.0, 68.0, shoreDist);
      let baseWater: any = mix(this.uShallowColor, this.uDeepColor, depthFactor);

      // Underwater caustics shimmering in shallow Embarcadero bayfront
      const shallowMask = invSmoothstep(0.0, 42.0, shoreDist);
      const caust = waterCaustics(wp.xz.mul(0.38), this.uTime).mul(shallowMask);
      baseWater = baseWater.add(vec3(0.28, 0.68, 0.75).mul(caust).mul(0.55));

      // Subsurface wave-crest teal translucency when backlit by sun
      const L = normalize(this.uSunDir);
      const sssDot = max(dot(V, L.negate().add(N.mul(0.45))), 0.0);
      const sss = sssDot.mul(sssDot).mul(sssDot).mul(smoothstep(0.0, 0.5, vWaveHeight));
      baseWater = baseWater.add(vec3(0.08, 0.42, 0.45).mul(sss).mul(0.6));

      // Schlick Fresnel reflection of physical sky
      const NdotV = max(dot(N, V), 0.001);
      const fresnel = float(0.04).add(safePow(float(1.0).sub(NdotV), 4.2).mul(0.96));
      const reflSky = mix(
        this.uSkyColor.mul(0.7),
        this.uSkyColor.mul(1.2),
        clamp(N.y, 0.0, 1.0)
      );
      let col: any = mix(baseWater, reflSky, clamp(fresnel.mul(0.92), 0.0, 0.94));

      // Dual-lobe GGX-inspired sun specular glitter trail
      const H = normalize(L.add(V));
      const NdotH = max(dot(N, H), 0.0);
      const specBroad = safePow(NdotH, 46.0).mul(0.36);
      const specSharp = safePow(NdotH, 380.0).mul(2.8);
      col = col.add(this.uSunColor.mul(specBroad.add(specSharp)));

      // Shoreline breaking waves & crest foam
      const waveBreak = sin(
        shoreDist.mul(0.65).sub(this.uTime.mul(2.6)).add(sin(wp.z.mul(0.08)).mul(3.0))
      );
      const shoreFoam = invSmoothstep(0.0, 14.0, shoreDist).mul(
        float(0.48).add(smoothstep(0.1, 0.85, waveBreak).mul(0.52))
      );
      const crestFoam = smoothstep(0.25, 0.52, vWaveHeight).mul(0.42);
      const foam = clamp(shoreFoam.add(crestFoam), 0.0, 0.88);
      col = mix(col, vec3(0.92, 0.96, 1.0), foam.mul(0.82));

      // Exponential height-fog blend
      const dist = length(cameraPosition.sub(wp));
      const fd = this.uFogDensity.mul(dist);
      const fogFactor = float(1.0).sub(exp(fd.mul(fd).negate()));
      col = mix(col, this.uFogColor, clamp(fogFactor, 0.0, 1.0));

      return vec4(col, 1.0);
    })();

    this.waterMesh = new THREE.Mesh(geo, this.material);
    this.waterMesh.position.set(BAY_SHORELINE_X + 680, WATER_LEVEL, 0);
    this.mesh.add(this.waterMesh);

    // Alcatraz Island + Rotating Lighthouse Beam out in SF Bay
    this.lighthouseBeam = this.buildAlcatrazAndHeadlands();

    // Animated Bay Ferries cruising parallel to Embarcadero
    this.spawnBayBoats();
  }

  private buildAlcatrazAndHeadlands(): THREE.Mesh {
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x5c625e, roughness: 0.94, flatShading: false });
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xc9c3b6, roughness: 0.84 });

    // Organic sculpted Alcatraz rock island (displaced cliff silhouette, not a bare cylinder!)
    const islandGeo = new THREE.CylinderGeometry(42, 66, 22, 24, 4);
    const iPos = islandGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < iPos.count; i++) {
      const vx = iPos.getX(i);
      const vy = iPos.getY(i);
      const vz = iPos.getZ(i);
      const ang = Math.atan2(vz, vx);
      const ridge = Math.sin(ang * 3.0) * 6.5 + Math.cos(ang * 5.0 + 1.2) * 3.8 + Math.sin(ang * 9.0) * 1.8;
      const rScale = 1 + (ridge / 58) * (vy < 9 ? 1.0 : 0.45);
      iPos.setXYZ(i, vx * rScale, vy + (vy > 8 ? Math.sin(vx * 0.08 + vz * 0.07) * 1.6 : 0), vz * rScale);
    }
    islandGeo.computeVertexNormals();
    const island = new THREE.Mesh(islandGeo, rockMat);
    island.scale.set(1.42, 1, 0.86);
    island.position.set(BAY_SHORELINE_X + 340, 5.5, -240);
    this.mesh.add(island);

    // Cellhouse silhouette & Lighthouse tower
    const cellhouse = new THREE.Mesh(new THREE.BoxGeometry(58, 12, 18), wallMat);
    cellhouse.position.set(BAY_SHORELINE_X + 340, 21, -240);
    this.mesh.add(cellhouse);

    const lighthouse = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 3.6, 26, 10), wallMat);
    lighthouse.position.set(BAY_SHORELINE_X + 362, 27, -232);
    this.mesh.add(lighthouse);

    const beamGeo = new THREE.ConeGeometry(16, 120, 12, 1, true);
    beamGeo.translate(0, -60, 0);
    beamGeo.rotateX(Math.PI / 2);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffe9a6,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(BAY_SHORELINE_X + 362, 39, -232);
    this.mesh.add(beam);

    // Sculpted continuous Marin Headlands coastal mountain range across the Golden Gate (1 draw call!)
    const ridgeW = 1520;
    const ridgeD = 380;
    const ridgeGeo = new THREE.PlaneGeometry(ridgeW, ridgeD, 84, 24);
    ridgeGeo.rotateX(-Math.PI / 2);
    const rPos = ridgeGeo.attributes.position as THREE.BufferAttribute;

    for (let i = 0; i < rPos.count; i++) {
      const lx = rPos.getX(i); // -760..760
      const lz = rPos.getZ(i); // -190..190
      const nx = lx / (ridgeW * 0.5);
      const nz = lz / (ridgeD * 0.5);
      // Smooth coastal bluff falloff to water on front (+Z), back (-Z), and far ends
      const envX = Math.max(0, 1 - nx * nx * 0.88);
      const envZ = Math.max(0, Math.cos(nz * Math.PI * 0.5));
      const envelope = Math.pow(envX, 0.75) * Math.pow(envZ, 1.15);

      // Multi-octave organic coastal mountain peaks (Hawk Hill + Slacker Hill + Wolf Ridge)
      const h1 = 0.55 + 0.45 * Math.sin(lx * 0.0052 + 0.9);
      const h2 = 0.5 + 0.5 * Math.cos(lx * 0.0115 - lz * 0.009 + 0.4);
      const h3 = 0.5 + 0.5 * Math.sin(lx * 0.024 + lz * 0.021);
      const ravine = 1.0 - Math.abs(Math.sin(lx * 0.018 - lz * 0.014)) * 0.28;
      const height = Math.max(-4, envelope * (62 + 78 * h1 * h2 + 22 * h3) * ravine - 3.5);
      rPos.setY(i, height);
    }
    ridgeGeo.computeVertexNormals();

    // Marin Headlands TSL NodeMaterial with EON rough diffuse (coastal basalt, cypress/chaparral, golden ridge grass & Pacific mist)
    const headlandMat = new MeshPhysicalNodeMaterial({
      roughness: 0.94,
      metalness: 0.02,
      diffuseRoughness: 0.88,
      envMapIntensity: 0.55,
    });
    headlandMat.colorNode = Fn(() => {
      const wp = positionWorld;
      const hn = normalize(normalWorldGeometry);
      const slope = float(1.0).sub(clamp(hn.y, 0.0, 1.0));
      const nMacro = mhNoise(wp.xz.mul(0.018));
      const nMid = mhNoise(wp.xz.mul(0.065).add(vec2(3.1, 7.4)));
      const nStrata = mhNoise(vec2(wp.x.mul(0.03), wp.y.mul(0.16)));
      const elev = clamp(wp.y.add(4.0).div(115.0), 0.0, 1.0);

      // California Marin Headlands biomes: dark coastal basalt cliff, olive cypress/chaparral, sun-baked golden ridge grass
      const rockCol = mix(vec3(0.06, 0.06, 0.07), vec3(0.15, 0.12, 0.1), nStrata);
      const scrubCol = mix(vec3(0.05, 0.09, 0.05), vec3(0.12, 0.16, 0.08), nMid);
      const grassCol = mix(vec3(0.24, 0.19, 0.11), vec3(0.35, 0.27, 0.15), nMacro);
      let bio: any = mix(
        scrubCol,
        grassCol,
        smoothstep(0.32, 0.78, elev.add(nMacro.sub(0.5).mul(0.35)))
      );
      const cliffMask = smoothstep(0.12, 0.36, slope.add(nStrata.sub(0.5).mul(0.16)));
      bio = mix(bio, rockCol, cliffMask);

      // Crisp shadowed ravine crevices + soft Pacific marine-layer mist near waterline
      const crevice = mix(0.62, 1.16, nMid.mul(0.55).add(nStrata.mul(0.45)));
      bio = bio.mul(crevice);
      const coastalMist = invSmoothstep(-2.0, 38.0, wp.y).mul(0.32);
      const mistCol = vec3(0.46, 0.44, 0.45);
      return vec4(mix(bio, mistCol, coastalMist), 1.0);
    })();

    const headlands = new THREE.Mesh(ridgeGeo, headlandMat);
    headlands.position.set(160, WATER_LEVEL, -840);
    this.mesh.add(headlands);

    return beam;
  }

  private spawnBayBoats(): void {
    const hullMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.4 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.45 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.15, metalness: 0.5 });

    const coords: Array<[number, number, number]> = [
      [BAY_SHORELINE_X + 105, -180, 5.2],
      [BAY_SHORELINE_X + 170, 160, -4.4],
    ];
    coords.forEach(([bx, bz, spd], idx) => {
      const g = new THREE.Group();
      const hull = new THREE.Mesh(new THREE.BoxGeometry(8, 3.2, 26), hullMat);
      hull.position.y = 1.2;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.4, 18), stripeMat);
      deck.position.set(0, 3.6, -1);
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(6.2, 2.0, 9), glassMat);
      bridge.position.set(0, 5.4, 1.5);
      g.add(hull, deck, bridge);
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

    // Rotate Alcatraz Lighthouse beam
    this.lighthouseBeam.rotation.y = time * 0.7;

    // Bob Bay Ferries on waves
    for (const b of this.boats) {
      b.baseZ += b.speed * 0.016;
      if (b.baseZ > 420) b.baseZ = -420;
      if (b.baseZ < -420) b.baseZ = 420;
      b.group.position.set(
        b.baseX,
        WATER_LEVEL + Math.sin(time * 1.5 + b.phase) * 0.35,
        b.baseZ
      );
      b.group.rotation.z = Math.sin(time * 1.3 + b.phase) * 0.04;
      b.group.rotation.x = Math.cos(time * 1.1 + b.phase) * 0.03;
    }
  }
}
