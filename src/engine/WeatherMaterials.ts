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
           // Natural world-space asphalt roughness variation + polished tire-track specular paths + glossy bitumen tar seams!
           float macroWear = wNoise(vWeatherWorldPos.xz * 0.045) * 0.6 + wNoise(vWeatherWorldPos.xz * 0.14) * 0.4;
           float laneU = abs(fract(vRoadUv.x) - 0.5) * 2.0;
           // Twin tire-wear tracks in both right and left driving lanes catch low-angle sunset sky reflections!
           float trackA = exp(-pow((laneU - 0.36) * 8.5, 2.0));
           float trackB = exp(-pow((laneU - 0.68) * 8.5, 2.0));
           float tirePolish = clamp(trackA + trackB, 0.0, 1.0) * 0.34;
           // Authentic SF bitumen tar-sealant cracks (smooth glossy dark seams across weathered asphalt!)
           float crackN = wNoise(vWeatherWorldPos.xz * 0.36 + vec2(wNoise(vWeatherWorldPos.xz * 0.14) * 1.8));
           float tarCrack = smoothstep(0.026, 0.005, abs(crackN - 0.5)) * smoothstep(0.42, 0.68, macroWear);
           roughnessFactor = clamp(roughnessFactor * mix(0.76, 1.10, macroWear) - tirePolish - tarCrack * 0.42, 0.14, 0.96);

           float puddleNoise = wNoise(vWeatherWorldPos.xz * 0.065) * 0.65 + wNoise(vWeatherWorldPos.xz * 0.19) * 0.35;
           float puddleMask = smoothstep(0.56 - uWetness * 0.22, 0.72 - uWetness * 0.16, puddleNoise) * uWetness;
           float ripple = rainRipple(vWeatherWorldPos.xz, uWeatherTime) * puddleMask;
           roughnessFactor = mix(roughnessFactor, 0.045, puddleMask * 0.92);
           roughnessFactor = clamp(roughnessFactor + ripple * 0.14, 0.03, 1.0);`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           // Subtle resurfaced asphalt patches, bitumen tar seams, curb-gutter AO & drifting cloud shadows
           float patchN = wNoise(vWeatherWorldPos.xz * 0.032);
           float fineN = wNoise(vWeatherWorldPos.xz * 0.22);
           float wearTint = mix(0.84, 1.08, patchN * 0.65 + fineN * 0.35);
           float crackN2 = wNoise(vWeatherWorldPos.xz * 0.36 + vec2(wNoise(vWeatherWorldPos.xz * 0.14) * 1.8));
           float tarDark = 1.0 - smoothstep(0.026, 0.005, abs(crackN2 - 0.5)) * 0.42;
           float curbEdge = smoothstep(0.41, 0.50, abs(fract(vRoadUv.x) - 0.5));
           float curbAO = mix(1.0, 0.62, curbEdge);
           // Authentic city center-of-lane motor-oil drip darkening between the two polished tire tracks!
           float oilCenter = exp(-pow((abs(fract(vRoadUv.x) - 0.5) * 2.0 - 0.52) * 13.5, 2.0));
           float oilMottle = 0.65 + 0.35 * wNoise(vWeatherWorldPos.xz * 0.16);
           float oilDark = 1.0 - oilCenter * oilMottle * 0.18;
            float cShadow = wNoise(vWeatherWorldPos.xz * 0.0085 + vec2(uWeatherTime * 0.035, -uWeatherTime * 0.018));
            float cloudDim = 1.0 - smoothstep(0.45, 0.78, cShadow) * uCloudShadowStrength;
            diffuseColor.rgb *= wearTint * tarDark * oilDark * curbAO * mix(1.0, 0.62, uWetness * 0.75) * cloudDim;
            // Subtle grazing golden-hour specular road sheen + shimmering wet-puddle urban reflection streaks in Rain!
            vec3 viewRoad = normalize(cameraPosition - vWeatherWorldPos);
            float roadGrazing = pow(1.0 - clamp(viewRoad.y, 0.0, 1.0), 3.4);
            float wetN = wNoise(vWeatherWorldPos.xz * 0.065) * 0.65 + wNoise(vWeatherWorldPos.xz * 0.19) * 0.35;
            float wetMask = smoothstep(0.56 - uWetness * 0.22, 0.72 - uWetness * 0.16, wetN) * uWetness;
            float streak = wNoise(vec2(vWeatherWorldPos.x * 0.38, vWeatherWorldPos.z * 0.07 + uWeatherTime * 0.12));
            vec3 puddleBounce = mix(vec3(0.48, 0.62, 0.84), vec3(1.15, 0.80, 0.42), smoothstep(0.42, 0.76, streak));
            diffuseColor.rgb += puddleBounce * wetMask * roadGrazing * 0.55;
            diffuseColor.rgb += vec3(0.24, 0.19, 0.13) * roadGrazing * (1.0 - curbEdge) * 0.14;
            // Fine asphalt silica mineral micro-sparkle & reflective California Botts' dots lane studs!
            float distCam = length(cameraPosition - vWeatherWorldPos);
            float nearFade = smoothstep(42.0, 8.0, distCam);
            float silica = smoothstep(0.91, 0.99, wHash(floor(vWeatherWorldPos.xz * 26.0)));
            diffuseColor.rgb += vec3(0.22, 0.20, 0.17) * silica * nearFade * (0.4 + roadGrazing * 0.9);
            float laneDist = abs(abs(fract(vRoadUv.x) - 0.5) - 0.25);
            float dotSpacing = abs(fract(vRoadUv.y * 2.0) - 0.5);
            float bottsDot = smoothstep(0.008, 0.002, laneDist) * smoothstep(0.032, 0.008, dotSpacing) * nearFade;
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.88, 0.68), bottsDot * 0.78);`
         );
   };
   mat.needsUpdate = true;
 }

/**
 * Enhances San Francisco skyscraper & mid-rise PBR materials via onBeforeCompile with:
 * - Real-time 3D Parallax Interior Mapping behind reflective window glass (office depth, per-room Venetian blinds, warm desk-lamp pools & recessed mullion AO!)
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
             float blindSeed = bHash(roomId * 1.7 + vec2(13.4, 7.1));
             float isCeiling = step(0.86, hitUv.y);
             float isFloor = step(hitUv.y, 0.14);
             float hasLights = step(0.44, roomSeed);

             // Warm architectural office interior + desk-lamp pools + subtle recessed mullion frame AO
             vec3 warmRoom = mix(vec3(0.20, 0.24, 0.31), vec3(0.76, 0.60, 0.38), hasLights);
             float lampGlow = exp(-pow((hitUv.x - 0.5) * 2.8, 2.0)) * hasLights * 0.32;
             vec3 interiorCol = warmRoom * (isCeiling > 0.5 ? 1.42 : isFloor > 0.5 ? 0.52 : (0.68 + 0.32 * hitUv.y)) + vec3(0.85, 0.64, 0.36) * lampGlow;

             // Per-window drawn Venetian blinds (realistic horizontal slats near top of ~45% of office bays!)
             float blindDrop = mix(0.98, 0.42, step(0.55, blindSeed) * fract(blindSeed * 7.3));
             float inBlind = step(blindDrop, roomUv.y);
             float slat = 0.84 + 0.16 * sin(roomUv.y * 95.0);
             vec3 blindCol = mix(vec3(0.46, 0.48, 0.52), vec3(0.74, 0.71, 0.64), hasLights * 0.5) * slat;
             interiorCol = mix(interiorCol, blindCol, inBlind * 0.82);

             // Subtle recessed mullion corner AO around each window bay
             float edgeAO = smoothstep(0.0, 0.08, roomUv.x) * smoothstep(1.0, 0.92, roomUv.x) * smoothstep(0.0, 0.08, roomUv.y);
             interiorCol *= mix(0.62, 1.0, edgeAO);

             // Only blend inside darker reflective window glass areas (preserving mullions & masonry!)
             float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
             float glassMask = smoothstep(0.48, 0.16, lum) * uGlassStrength;

             // Grazing Fresnel architectural glass reflection of warm sunset horizon & cool Pacific sky
             // + subtle per-pane glass pillowing (real skyscraper curtain-wall panes vary by ±0.6° thermal tilt!)
             float paneTilt = (bHash(roomId * 2.3 + vec2(4.7, 9.2)) - 0.5) * 0.24;
             float ndv = clamp(abs(dot(normalize(vBldgWorldNorm), -viewW)) + paneTilt, 0.0, 1.0);
             float fresnel = pow(1.0 - ndv, 2.7);
             float heightGrad = clamp((vBldgWorldPos.y - 4.0) / 52.0, 0.0, 1.0);
             float paneSparkle = 0.86 + 0.28 * bHash(roomId * 3.1 + floor(vBldgWorldPos.xz * 0.04));
             vec3 skyRefl = mix(vec3(0.98, 0.69, 0.44), vec3(0.54, 0.72, 0.94), heightGrad) * paneSparkle;
             float glassTint = glassMask * (0.30 + fresnel * 0.60);

             vec3 glassCol = diffuseColor.rgb * 0.38 + interiorCol * 0.62 + skyRefl * (0.18 + fresnel * 0.56);
             diffuseColor.rgb = mix(diffuseColor.rgb, glassCol, clamp(glassTint, 0.0, 0.86));
           }`
        );
  };
  mat.needsUpdate = true;
}

/**
 * Enhances San Francisco granite pilasters, curbs, plinths, and brick masonry via onBeforeCompile with:
 * - Subtle stone-course / mortar-joint crevice micro-AO & architectural block weathering
 * - Street-level contact grime gradient anchoring vertical masonry cleanly into sidewalks
 */
export function enhanceMasonryWithMicroRelief(
  mat: THREE.MeshStandardMaterial,
  courseHeight = 0.65
): void {
  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);
    shader.uniforms.uCourseHeight = { value: courseHeight };

    shader.vertexShader =
      `varying vec3 vMasWorldPos;
       varying vec3 vMasWorldNorm;\n` +
      shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vMasWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
         vMasWorldNorm = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader =
      `uniform float uCourseHeight;
       varying vec3 vMasWorldPos;
       varying vec3 vMasWorldNorm;
       float mHash(vec2 p) {
         return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
       }
       float mNoise(vec2 p) {
         vec2 i = floor(p);
         vec2 f = fract(p);
         vec2 u = f * f * (3.0 - 2.0 * f);
         return mix(
           mix(mHash(i), mHash(i + vec2(1.0, 0.0)), u.x),
           mix(mHash(i + vec2(0.0, 1.0)), mHash(i + vec2(1.0, 1.0)), u.x),
           u.y
         );
       }\n` +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         vec3 mn = abs(normalize(vMasWorldNorm));
         float isVert = 1.0 - step(0.65, mn.y);
         // Architectural ashlar stone-block horizontal & staggered vertical joint relief AO
         float rowF = vMasWorldPos.y / max(0.15, uCourseHeight);
         float rowIdx = floor(rowF);
         float rowFrac = fract(rowF);
         float horizCoord = (mn.x > mn.z ? vMasWorldPos.z : vMasWorldPos.x) / (uCourseHeight * 2.2) + mod(rowIdx, 2.0) * 0.5;
         float colFrac = fract(horizCoord);
         float hSeam = smoothstep(0.055, 0.0, min(rowFrac, 1.0 - rowFrac));
         float vSeam = smoothstep(0.035, 0.0, min(colFrac, 1.0 - colFrac));
         float jointAO = 1.0 - max(hSeam, vSeam) * 0.24 * isVert;
         // Subtle per-block tonal stone variation + street-level sidewalk contact grime
         float blockVar = 0.92 + 0.14 * mHash(vec2(floor(horizCoord), rowIdx));
         float grime = mix(0.76, 1.0, smoothstep(0.0, 2.4, max(0.0, vMasWorldPos.y)));
         float weather = mix(0.90, 1.08, mNoise(vMasWorldPos.xz * 0.09 + vMasWorldPos.y * 0.06));
         diffuseColor.rgb *= jointAO * mix(1.0, blockVar, isVert) * grime * weather;`
      );
  };
  mat.needsUpdate = true;
}
