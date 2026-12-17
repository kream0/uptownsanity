import * as THREE from 'three';
import { BAY_SHORELINE_X, WATER_LEVEL } from './Terrain';

/**
 * Animated Gerstner Wave San Francisco Bay water with Fresnel sky reflections,
 * depth-based teal/navy tint, shoreline foam, and specular sun highlights.
 */
export class BayWater {
  public readonly mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;

  constructor() {
    const geo = new THREE.PlaneGeometry(1400, 1800, 48, 48);
    geo.rotateX(-Math.PI / 2);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(-0.6, 0.35, -0.5).normalize() },
        uSunColor: { value: new THREE.Color(0xffcfa0) },
        uSkyColor: { value: new THREE.Color(0x6b9ac4) },
        uDeepColor: { value: new THREE.Color(0x0b2a3d) },
        uShallowColor: { value: new THREE.Color(0x1b6273) },
        uFogColor: { value: new THREE.Color(0xd8b493) },
        uFogDensity: { value: 0.0018 },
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

          disp += gerstner(world.xz, vec2(-0.85, 0.35), 0.14, 28.0, uTime * 0.9, tangent, binormal);
          disp += gerstner(world.xz, vec2(-0.4, -0.8), 0.10, 15.0, uTime * 1.15, tangent, binormal);
          disp += gerstner(world.xz, vec2(0.3, -0.9), 0.07, 8.5, uTime * 1.4, tangent, binormal);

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

        void main() {
          vec3 V = normalize(cameraPosition - vWorldPos);

          // Fine animated micro-ripples
          float r1 = sin(vWorldPos.x * 0.65 + uTime * 1.8) * cos(vWorldPos.z * 0.55 - uTime * 1.3);
          float r2 = sin(vWorldPos.x * 1.45 - uTime * 2.2 + vWorldPos.z * 0.95);
          vec3 N = normalize(vNormal + vec3(r1 * 0.08 + r2 * 0.05, 0.0, r2 * 0.07));

          // Depth-based water tint near Embarcadero shoreline
          float shoreDist = max(0.0, vWorldPos.x - uShoreX);
          float depthFactor = smoothstep(0.0, 65.0, shoreDist);
          vec3 baseWater = mix(uShallowColor, uDeepColor, depthFactor);

          // Fresnel reflection (Schlick)
          float NdotV = max(dot(N, V), 0.001);
          float fresnel = 0.04 + 0.96 * pow(1.0 - NdotV, 4.2);
          vec3 reflSky = mix(uSkyColor * 0.72, uSkyColor * 1.18, clamp(N.y, 0.0, 1.0));
          vec3 color = mix(baseWater, reflSky, clamp(fresnel * 0.9, 0.0, 0.92));

          // Sun specular glitter
          vec3 L = normalize(uSunDir);
          vec3 H = normalize(L + V);
          float specBroad = pow(max(dot(N, H), 0.0), 42.0) * 0.35;
          float specSharp = pow(max(dot(N, H), 0.0), 340.0) * 2.4;
          color += uSunColor * (specBroad + specSharp);

          // Shoreline & wave-crest foam
          float shoreFoam = (1.0 - smoothstep(0.0, 12.0, shoreDist)) *
            (0.55 + 0.45 * sin(vWorldPos.z * 0.45 + uTime * 2.4 + shoreDist * 0.7));
          float crestFoam = smoothstep(0.26, 0.55, vWaveHeight) * 0.4;
          float foam = clamp(shoreFoam + crestFoam, 0.0, 0.85);
          color = mix(color, vec3(0.92, 0.96, 0.99), foam * 0.78);

          // Match scene FogExp2
          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.position.set(BAY_SHORELINE_X + 680, WATER_LEVEL, 0);
    this.mesh.receiveShadow = false;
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
  }
}
