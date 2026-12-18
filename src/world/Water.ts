import * as THREE from 'three';
import { BAY_SHORELINE_X, WATER_LEVEL } from './Terrain';

interface BayBoat {
  group: THREE.Group;
  baseX: number;
  baseZ: number;
  phase: number;
  speed: number;
}

/**
 * Upgraded San Francisco Bay Water System:
 * - Multi-octave Gerstner + FFT-style capillary spectrum waves
 * - Shallow-water animated underwater Caustics near Embarcadero piers
 * - Depth-based refraction/absorption tint, Fresnel sky/city reflections & shoreline foam
 * - Alcatraz Island with rotating lighthouse beam, Marin Headlands, and bobbing Bay Ferries
 */
export class BayWater {
  public readonly mesh: THREE.Group;
  private waterMesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;
  private boats: BayBoat[] = [];
  private lighthouseBeam: THREE.Mesh;

  constructor() {
    this.mesh = new THREE.Group();

    const geo = new THREE.PlaneGeometry(1400, 1800, 36, 36);
    geo.rotateX(-Math.PI / 2);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(-0.6, 0.35, -0.5).normalize() },
        uSunColor: { value: new THREE.Color(0xffcfa0) },
        uSkyColor: { value: new THREE.Color(0x6b9ac4) },
        uDeepColor: { value: new THREE.Color(0x072133) },
        uShallowColor: { value: new THREE.Color(0x166b78) },
        uFogColor: { value: new THREE.Color(0xd8b493) },
        uFogDensity: { value: 0.0017 },
        uShoreX: { value: BAY_SHORELINE_X },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vWaveHeight;

        vec3 gerstner(vec2 pos, vec2 dir, float steepness, float wavelength, float t, inout vec3 tangent, inout vec3 binormal) {
          float k = 6.2831853 / wavelength;
          float c = sqrt(9.8 / k);
          vec2 d = normalize(dir);
          float f = k * (dot(d, pos) - c * t);
          float a = steepness / k;

          tangent += vec3(
            -d.x * d.x * (steepness * sin(f)),
            d.x * (steepness * cos(f)),
            -d.x * d.y * (steepness * sin(f))
          );
          binormal += vec3(
            -d.x * d.y * (steepness * sin(f)),
            d.y * (steepness * cos(f)),
            -d.y * d.y * (steepness * sin(f))
          );

          return vec3(d.x * (a * cos(f)), a * sin(f), d.y * (a * cos(f)));
        }

        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vec3 tangent = vec3(1.0, 0.0, 0.0);
          vec3 binormal = vec3(0.0, 0.0, 1.0);
          vec3 disp = vec3(0.0);

          disp += gerstner(world.xz, vec2(-0.85, 0.35), 0.14, 30.0, uTime * 0.9, tangent, binormal);
          disp += gerstner(world.xz, vec2(-0.4, -0.8), 0.10, 16.0, uTime * 1.15, tangent, binormal);
          disp += gerstner(world.xz, vec2(0.35, -0.88), 0.07, 9.0, uTime * 1.38, tangent, binormal);
          disp += gerstner(world.xz, vec2(-0.6, 0.72), 0.05, 5.2, uTime * 1.65, tangent, binormal);

          world.xyz += disp;
          vWorldPos = world.xyz;
          vWaveHeight = disp.y;
          vNormal = normalize(cross(binormal, tangent));

          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        uniform vec3 uDeepColor;
        uniform vec3 uShallowColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uShoreX;

        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vWaveHeight;

        // Animated shallow-water Voronoi/interference caustics
        float caustics(vec2 p, float t) {
          float c1 = sin(p.x * 0.8 + t * 1.4 + sin(p.y * 0.7 - t));
          float c2 = cos(p.y * 0.9 - t * 1.2 + cos(p.x * 0.65 + t * 0.8));
          float c3 = sin((p.x + p.y) * 0.55 + t * 1.6);
          return pow(clamp((c1 * c2 + c3 * 0.5) * 0.5 + 0.5, 0.0, 1.0), 4.0);
        }

        void main() {
          vec3 V = normalize(cameraPosition - vWorldPos);

          // Multi-frequency animated capillary ripples (flow map feel)
          float r1 = sin(vWorldPos.x * 0.62 + uTime * 1.8) * cos(vWorldPos.z * 0.54 - uTime * 1.3);
          float r2 = sin(vWorldPos.x * 1.45 - uTime * 2.2 + vWorldPos.z * 0.95);
          float r3 = cos(vWorldPos.x * 2.7 + vWorldPos.z * 2.1 - uTime * 3.1);
          vec3 N = normalize(vNormal + vec3(r1 * 0.075 + r2 * 0.045 + r3 * 0.025, 0.0, r2 * 0.065 - r3 * 0.025));

          // Depth-based water refraction/absorption tint near Embarcadero seawall
          float shoreDist = max(0.0, vWorldPos.x - uShoreX);
          float depthFactor = smoothstep(0.0, 68.0, shoreDist);
          vec3 baseWater = mix(uShallowColor, uDeepColor, depthFactor);

          // Underwater caustics shimmering in shallow Embarcadero bayfront
          float shallowMask = 1.0 - smoothstep(0.0, 42.0, shoreDist);
          float caust = caustics(vWorldPos.xz * 0.38, uTime) * shallowMask;
          baseWater += vec3(0.28, 0.68, 0.75) * caust * 0.55;

          // Subsurface wave-crest teal translucency when backlit by sun
          vec3 L = normalize(uSunDir);
          float sss = pow(max(dot(V, -L + N * 0.45), 0.0), 3.0) * smoothstep(0.0, 0.5, vWaveHeight);
          baseWater += vec3(0.08, 0.42, 0.45) * sss * 0.6;

          // Schlick Fresnel reflection of physical sky
          float NdotV = max(dot(N, V), 0.001);
          float fresnel = 0.04 + 0.96 * pow(1.0 - NdotV, 4.2);
          vec3 reflSky = mix(uSkyColor * 0.7, uSkyColor * 1.2, clamp(N.y, 0.0, 1.0));
          vec3 color = mix(baseWater, reflSky, clamp(fresnel * 0.92, 0.0, 0.94));

          // Dual-lobe GGX-inspired sun specular glitter trail
          vec3 H = normalize(L + V);
          float specBroad = pow(max(dot(N, H), 0.0), 46.0) * 0.36;
          float specSharp = pow(max(dot(N, H), 0.0), 380.0) * 2.8;
          color += uSunColor * (specBroad + specSharp);

          // Shoreline breaking waves & crest foam
          float waveBreak = sin(shoreDist * 0.65 - uTime * 2.6 + sin(vWorldPos.z * 0.08) * 3.0);
          float shoreFoam = (1.0 - smoothstep(0.0, 14.0, shoreDist)) * (0.48 + 0.52 * smoothstep(0.1, 0.85, waveBreak));
          float crestFoam = smoothstep(0.25, 0.52, vWaveHeight) * 0.42;
          float foam = clamp(shoreFoam + crestFoam, 0.0, 0.88);
          color = mix(color, vec3(0.92, 0.96, 1.0), foam * 0.82);

          // Exponential height-fog blend
          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });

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
    const rColors = new Float32Array(rPos.count * 3);
    const colLow = new THREE.Color(0x475244);   // Coastal bluff & dark cypress ravines
    const colMid = new THREE.Color(0x6e6c4e);   // Golden California coastal chaparral grass
    const colPeak = new THREE.Color(0x887d66);  // Sun-bleached Marin ridge crests
    const tmpCol = new THREE.Color();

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

      // Vertex-colored elevation & ravine shading
      const elev = THREE.MathUtils.clamp(height / 115, 0, 1);
      if (elev < 0.5) {
        tmpCol.copy(colLow).lerp(colMid, elev * 2);
      } else {
        tmpCol.copy(colMid).lerp(colPeak, (elev - 0.5) * 2);
      }
      tmpCol.multiplyScalar(0.84 + 0.26 * ravine);
      rColors[i * 3] = tmpCol.r;
      rColors[i * 3 + 1] = tmpCol.g;
      rColors[i * 3 + 2] = tmpCol.b;
    }
    ridgeGeo.setAttribute('color', new THREE.BufferAttribute(rColors, 3));
    ridgeGeo.computeVertexNormals();

    const headlandMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02,
      envMapIntensity: 0.55,
    });
    headlandMat.onBeforeCompile = (shader) => {
      shader.vertexShader =
        `varying vec3 vHeadWorldPos;
         varying vec3 vHeadNorm;\n` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vHeadWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vHeadNorm = normalize(mat3(modelMatrix) * objectNormal);`
        );
      shader.fragmentShader =
        `varying vec3 vHeadWorldPos;
         varying vec3 vHeadNorm;
         float mhHash(vec2 p) {
           return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
         }
         float mhNoise(vec2 p) {
           vec2 i = floor(p);
           vec2 f = fract(p);
           vec2 u = f * f * (3.0 - 2.0 * f);
           return mix(
             mix(mhHash(i), mhHash(i + vec2(1.0, 0.0)), u.x),
             mix(mhHash(i + vec2(0.0, 1.0)), mhHash(i + vec2(1.0, 1.0)), u.x),
             u.y
           );
         }\n` +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           vec3 hn = normalize(vHeadNorm);
           float slope = 1.0 - clamp(hn.y, 0.0, 1.0);
           float nMacro = mhNoise(vHeadWorldPos.xz * 0.018);
           float nMid = mhNoise(vHeadWorldPos.xz * 0.065 + vec2(3.1, 7.4));
           float nStrata = mhNoise(vec2(vHeadWorldPos.x * 0.03, vHeadWorldPos.y * 0.16));
           float elev = clamp((vHeadWorldPos.y + 4.0) / 115.0, 0.0, 1.0);
           // California Marin Headlands biomes: deep dark coastal basalt cliff, rich olive cypress/chaparral, sun-baked golden ridge grass
           vec3 rockCol = mix(vec3(0.06, 0.06, 0.07), vec3(0.15, 0.12, 0.10), nStrata);
           vec3 scrubCol = mix(vec3(0.05, 0.09, 0.05), vec3(0.12, 0.16, 0.08), nMid);
           vec3 grassCol = mix(vec3(0.24, 0.19, 0.11), vec3(0.35, 0.27, 0.15), nMacro);
           vec3 bio = mix(scrubCol, grassCol, smoothstep(0.32, 0.78, elev + (nMacro - 0.5) * 0.35));
           float cliffMask = smoothstep(0.12, 0.36, slope + (nStrata - 0.5) * 0.16);
           bio = mix(bio, rockCol, cliffMask);
           // Crisp shadowed ravine crevices + soft Pacific marine-layer mist near waterline
           float crevice = mix(0.62, 1.16, nMid * 0.55 + nStrata * 0.45);
           bio *= crevice;
           float coastalMist = smoothstep(38.0, -2.0, vHeadWorldPos.y) * 0.32;
           vec3 mistCol = vec3(0.46, 0.44, 0.45);
           diffuseColor.rgb = mix(bio, mistCol, coastalMist);`
        );
    };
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
    this.material.uniforms['uTime'].value = time;
    this.material.uniforms['uSunDir'].value.copy(sunDir);
    this.material.uniforms['uSunColor'].value.copy(sunColor);
    this.material.uniforms['uSkyColor'].value.copy(skyColor);
    this.material.uniforms['uFogColor'].value.copy(fogColor);
    this.material.uniforms['uFogDensity'].value = fogDensity;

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
