import * as THREE from 'three';

export interface WeatherShaderUniforms {
  uTime: { value: number };
  uWetness: { value: number };
  uCloudShadowStrength: { value: number };
}

/**
 * Enhances road asphalt PBR materials via onBeforeCompile with:
 * - Procedural world-space rainwater puddle masks (mirror-smooth low roughness)
 * - Animated expanding concentric raindrop ripple rings in puddles
 * - Drifting overhead Volumetric Cloud Shadows across the streets!
 */
export function enhanceRoadMaterialWithWeather(
  mat: THREE.MeshStandardMaterial,
  sharedUniforms: WeatherShaderUniforms
): void {
  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);
    shader.uniforms.uWeatherTime = sharedUniforms.uTime;
    shader.uniforms.uWetness = sharedUniforms.uWetness;
    shader.uniforms.uCloudShadowStrength = sharedUniforms.uCloudShadowStrength;

    shader.vertexShader =
      `varying vec3 vWeatherWorldPos;\n` +
      shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vWeatherWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );

    shader.fragmentShader =
      `uniform float uWeatherTime;
       uniform float uWetness;
       uniform float uCloudShadowStrength;
       varying vec3 vWeatherWorldPos;

       float wHash(vec2 p) {
         return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
       }
       float wNoise(vec2 p) {
         vec2 i = floor(p);
         vec2 f = fract(p);
         vec2 u = f * f * (3.0 - 2.0 * f);
         return mix(
           mix(wHash(i), wHash(i + vec2(1.0, 0.0)), u.x),
           mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), u.x),
           u.y
         );
       }
       float rainRipple(vec2 wp, float t) {
         vec2 cell = floor(wp * 0.75);
         vec2 local = fract(wp * 0.75) - 0.5;
         float rnd = wHash(cell);
         float phase = fract(t * 0.95 + rnd);
         float dist = length(local);
         float ring = smoothstep(0.06, 0.0, abs(dist - phase * 0.45)) * (1.0 - phase);
         return ring;
       }\n` +
      shader.fragmentShader
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           float puddleNoise = wNoise(vWeatherWorldPos.xz * 0.065) * 0.65 + wNoise(vWeatherWorldPos.xz * 0.19) * 0.35;
           float puddleMask = smoothstep(0.56 - uWetness * 0.22, 0.72 - uWetness * 0.16, puddleNoise) * uWetness;
           float ripple = rainRipple(vWeatherWorldPos.xz, uWeatherTime) * puddleMask;
           roughnessFactor = mix(roughnessFactor, 0.045, puddleMask * 0.92);
           roughnessFactor = clamp(roughnessFactor + ripple * 0.14, 0.03, 1.0);`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           // Wet asphalt darkens due to total internal reflection + moving overhead cloud shadows
           float cShadow = wNoise(vWeatherWorldPos.xz * 0.0085 + vec2(uWeatherTime * 0.035, -uWeatherTime * 0.018));
           float cloudDim = 1.0 - smoothstep(0.45, 0.78, cShadow) * uCloudShadowStrength;
           diffuseColor.rgb *= mix(1.0, 0.62, uWetness * 0.75) * cloudDim;`
        );
  };
  mat.needsUpdate = true;
}
