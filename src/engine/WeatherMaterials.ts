import * as THREE from 'three';

export interface WeatherShaderUniforms {
  uTime: { value: number };
  uWetness: { value: number };
  uCloudShadowStrength: { value: number };
}

/**
 * Enhances photoscanned road asphalt PBR materials via onBeforeCompile with:
 * - Multi-scale world-space anti-tiling asphalt wear & oil-sheen breakup (kills uniform repetition!)
 * - Procedural world-space rainwater puddle masks (mirror-smooth low roughness)
 * - Animated expanding concentric raindrop ripple rings in puddles
 * - Drifting overhead Volumetric Cloud Shadows across Market Street!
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
      `varying vec3 vWeatherWorldPos;
       varying vec2 vRoadUv;\n` +
      shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vWeatherWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
         vRoadUv = uv;`
      );

    shader.fragmentShader =
      `uniform float uWeatherTime;
       uniform float uWetness;
       uniform float uCloudShadowStrength;
       varying vec3 vWeatherWorldPos;
       varying vec2 vRoadUv;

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
           // Natural world-space asphalt roughness variation + polished tire-track specular paths along lanes!
           float macroWear = wNoise(vWeatherWorldPos.xz * 0.045) * 0.6 + wNoise(vWeatherWorldPos.xz * 0.14) * 0.4;
           float laneU = abs(fract(vRoadUv.x) - 0.5) * 2.0;
           // Twin tire-wear tracks in both right and left driving lanes catch low-angle sunset sky reflections!
           float trackA = exp(-pow((laneU - 0.36) * 8.5, 2.0));
           float trackB = exp(-pow((laneU - 0.68) * 8.5, 2.0));
           float tirePolish = clamp(trackA + trackB, 0.0, 1.0) * 0.34;
           roughnessFactor = clamp(roughnessFactor * mix(0.76, 1.10, macroWear) - tirePolish, 0.16, 0.96);

           float puddleNoise = wNoise(vWeatherWorldPos.xz * 0.065) * 0.65 + wNoise(vWeatherWorldPos.xz * 0.19) * 0.35;
           float puddleMask = smoothstep(0.56 - uWetness * 0.22, 0.72 - uWetness * 0.16, puddleNoise) * uWetness;
           float ripple = rainRipple(vWeatherWorldPos.xz, uWeatherTime) * puddleMask;
           roughnessFactor = mix(roughnessFactor, 0.045, puddleMask * 0.92);
           roughnessFactor = clamp(roughnessFactor + ripple * 0.14, 0.03, 1.0);`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           // Subtle resurfaced asphalt patches, dark tire-track oil sheen, curb-gutter AO & drifting cloud shadows
           float patchN = wNoise(vWeatherWorldPos.xz * 0.032);
           float fineN = wNoise(vWeatherWorldPos.xz * 0.22);
           float wearTint = mix(0.84, 1.08, patchN * 0.65 + fineN * 0.35);
           float curbEdge = smoothstep(0.41, 0.50, abs(fract(vRoadUv.x) - 0.5));
           float curbAO = mix(1.0, 0.64, curbEdge);
           float cShadow = wNoise(vWeatherWorldPos.xz * 0.0085 + vec2(uWeatherTime * 0.035, -uWeatherTime * 0.018));
           float cloudDim = 1.0 - smoothstep(0.45, 0.78, cShadow) * uCloudShadowStrength;
           diffuseColor.rgb *= wearTint * curbAO * mix(1.0, 0.62, uWetness * 0.75) * cloudDim;`
        );
  };
  mat.needsUpdate = true;
}

/**
 * Enhances San Francisco skyscraper & mid-rise PBR materials via onBeforeCompile with:
 * - Real-time 3D Parallax Interior Mapping behind reflective window glass (true shifting 3D office depth!)
 * - Urban canyon ground-level Ambient Occlusion & grime gradient (anchors buildings solidly to sidewalks!)
 * - World-space macro weathering & subtle per-building tone variation (breaks up tiled facade repetition!)
 */
export function enhanceBuildingWithParallaxInteriorAndAO(
  mat: THREE.MeshStandardMaterial,
  glassStrength = 0.75
): void {
  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);
    shader.uniforms.uGlassStrength = { value: glassStrength };

    shader.vertexShader =
      `varying vec3 vBldgWorldPos;
       varying vec3 vBldgWorldNorm;\n` +
      shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vBldgWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
         vBldgWorldNorm = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader =
      `uniform float uGlassStrength;
       varying vec3 vBldgWorldPos;
       varying vec3 vBldgWorldNorm;

       float bHash(vec2 p) {
         return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
       }
       float bNoise(vec2 p) {
         vec2 i = floor(p);
         vec2 f = fract(p);
         vec2 u = f * f * (3.0 - 2.0 * f);
         return mix(
           mix(bHash(i), bHash(i + vec2(1.0, 0.0)), u.x),
           mix(bHash(i + vec2(0.0, 1.0)), bHash(i + vec2(1.0, 1.0)), u.x),
           u.y
         );
       }\n` +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           // 1. Macro weathering & subtle architectural block variation (anti-tiling!)
           float bldgVar = bNoise(vBldgWorldPos.xz * 0.038 + vBldgWorldPos.y * 0.015);
           float vertWeather = smoothstep(0.0, 7.5, max(0.0, vBldgWorldPos.y));
           float streetAO = mix(0.66, 1.0, vertWeather);
           diffuseColor.rgb *= mix(0.86, 1.09, bldgVar) * streetAO;

           // 2. Real-time 3D Parallax Interior Mapping behind vertical glass facade panes!
           vec3 absN = abs(vBldgWorldNorm);
           float isWall = 1.0 - step(0.65, absN.y);
           if (isWall > 0.5 && uGlassStrength > 0.05) {
             vec3 viewW = normalize(vBldgWorldPos - cameraPosition);
             // Project onto wall plane (3.2m floor height, 4.0m office bay width)
             vec2 roomCoord = absN.x > absN.z
               ? vec2(vBldgWorldPos.z * 0.25, vBldgWorldPos.y * 0.3125)
               : vec2(vBldgWorldPos.x * 0.25, vBldgWorldPos.y * 0.3125);
             vec2 roomId = floor(roomCoord);
             vec2 roomUv = fract(roomCoord);
             vec2 vTangent = absN.x > absN.z
               ? vec2(viewW.z, viewW.y) / max(0.25, abs(viewW.x))
               : vec2(viewW.x, viewW.y) / max(0.25, abs(viewW.z));

             // Ray-box depth intersection to office ceiling / floor / back wall
             vec2 tEdge = (step(vec2(0.0), vTangent) - roomUv) / (vTangent + vec2(1e-4));
             float tMin = min(min(tEdge.x, tEdge.y), 0.72);
             vec2 hitUv = clamp(roomUv + vTangent * tMin, 0.0, 1.0);

             float roomSeed = bHash(roomId + floor(vBldgWorldPos.xz * 0.05));
             float isCeiling = step(0.86, hitUv.y);
             float isFloor = step(hitUv.y, 0.14);
             float hasLights = step(0.42, roomSeed);

             vec3 warmRoom = mix(vec3(0.24, 0.27, 0.32), vec3(0.68, 0.56, 0.38), hasLights);
             vec3 interiorCol = warmRoom * (isCeiling > 0.5 ? 1.35 : isFloor > 0.5 ? 0.55 : (0.72 + 0.28 * hitUv.y));

             // Only blend inside darker reflective window glass areas (preserving mullions & masonry!)
             float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
             float glassMask = smoothstep(0.48, 0.16, lum) * uGlassStrength;

             // Grazing Fresnel architectural glass reflection of warm sunset horizon & cool Pacific sky
             float ndv = clamp(abs(dot(normalize(vBldgWorldNorm), -viewW)), 0.0, 1.0);
             float fresnel = pow(1.0 - ndv, 2.8);
             float heightGrad = clamp((vBldgWorldPos.y - 4.0) / 52.0, 0.0, 1.0);
             vec3 skyRefl = mix(vec3(0.95, 0.68, 0.44), vec3(0.56, 0.72, 0.92), heightGrad);
             float glassTint = glassMask * (0.28 + fresnel * 0.58);

             vec3 glassCol = diffuseColor.rgb * 0.42 + interiorCol * 0.58 + skyRefl * (0.18 + fresnel * 0.52);
             diffuseColor.rgb = mix(diffuseColor.rgb, glassCol, clamp(glassTint, 0.0, 0.82));
           }`
        );
  };
  mat.needsUpdate = true;
}
