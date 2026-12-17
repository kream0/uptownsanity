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

    const geo = new THREE.PlaneGeometry(1400, 1800, 56, 56);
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
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x5c6361, roughness: 0.92 });
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xc9c3b6, roughness: 0.84 });

    // Alcatraz rock island
    const island = new THREE.Mesh(new THREE.CylinderGeometry(42, 62, 22, 12), rockMat);
    island.scale.set(1.4, 1, 0.85);
    island.position.set(BAY_SHORELINE_X + 340, 6, -240);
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

    // Marin Headlands coastal ridges across the Golden Gate
    const headlandMat = new THREE.MeshStandardMaterial({ color: 0x4b5c4d, roughness: 0.95 });
    const ridges: Array<[number, number, number, number, number]> = [
      [-120, 48, -740, 240, 120],
      [180, 62, -790, 280, 150],
      [480, 42, -720, 220, 110],
    ];
    for (const [rx, ry, rz, rad, h] of ridges) {
      const hill = new THREE.Mesh(new THREE.ConeGeometry(rad, h, 8), headlandMat);
      hill.scale.set(1.3, 1, 0.7);
      hill.position.set(rx, ry - h * 0.25, rz);
      this.mesh.add(hill);
    }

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
