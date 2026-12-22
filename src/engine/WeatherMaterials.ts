import * as THREE from 'three';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  materialColor,
  materialEmissive,
  materialRoughness,
  max,
  min,
  mix,
  mod,
  normalize,
  normalWorldGeometry,
  positionWorld,
  pow,
  reference,
  select,
  sin,
  smoothstep,
  step,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

export type WeatherNodeMaterial = MeshStandardNodeMaterial | MeshPhysicalNodeMaterial;
export type CityPBRMaterial = THREE.MeshStandardMaterial | WeatherNodeMaterial;

export interface WeatherShaderUniforms {
  uTime: { value: number };
  uWetness: { value: number };
  uCloudShadowStrength: { value: number };
}

// Helper: bind either a TSL UniformNode or a plain { value: number } object cleanly for per-frame updates
function bindFloatUniform(holder: { value: number }): any {
  if ((holder as unknown as { isNode?: boolean }).isNode) {
    return float(holder as any);
  }
  return reference('value', 'float', holder);
}

// WGSL & GLSL ES 3.0 safe inverted smoothstep (low < high always enforced!)
function invSmoothstep(low: any, high: any, x: any): any {
  return float(1.0).sub(smoothstep(low, high, x));
}

// WGSL-safe pow (avoids NaN when base <= 0)
function safePow(base: any, exponent: any): any {
  return pow(max(base, 0.0001), exponent);
}

// Procedural value hash & smooth 2D noise in TSL
const wHash = Fn(([p]: [any]) => {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
});

const wNoise = Fn(([p]: [any]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3.0).sub(f.mul(2.0)));
  const a = wHash(i);
  const b = wHash(i.add(vec2(1.0, 0.0)));
  const c = wHash(i.add(vec2(0.0, 1.0)));
  const d = wHash(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const rainRipple = Fn(([wp, t]: [any, any]) => {
  const scaled = wp.mul(0.75);
  const cell = floor(scaled);
  const local = fract(scaled).sub(0.5);
  const rnd = wHash(cell);
  const phase = fract(t.mul(0.95).add(rnd));
  const dist = length(local);
  const ring = invSmoothstep(0.0, 0.06, abs(dist.sub(phase.mul(0.45)))).mul(float(1.0).sub(phase));
  return ring;
});

/**
 * Enhances photoscanned road asphalt PBR materials via Three.js r187 TSL NodeMaterial with:
 * - Multi-scale world-space anti-tiling asphalt wear, polished twin tire tracks, motor-oil drip & bitumen tar seams
 * - r187 EON rough diffuse (diffuseRoughnessNode) on dry weathered asphalt transitioning smoothly into wet puddles
 * - Fast-path dry-weather TSL `If(uWetness > 0.01)` guards skipping puddle FBM & raindrop ripples in clear weather
 * - Drifting overhead Volumetric Cloud Shadows across Market Street
 * - Near-field silica mineral micro-sparkle & retroreflective California Botts' dots lane studs
 */
export function enhanceRoadMaterialWithWeather(
  mat: WeatherNodeMaterial,
  sharedUniforms: WeatherShaderUniforms
): void {
  const uTime = bindFloatUniform(sharedUniforms.uTime);
  const uWetness = bindFloatUniform(sharedUniforms.uWetness);
  const uCloudShadowStrength = bindFloatUniform(sharedUniforms.uCloudShadowStrength);

  const prevColorNode = mat.colorNode ? vec4(mat.colorNode as any) : vec4(materialColor as any);
  const prevRoughnessNode = mat.roughnessNode ? float(mat.roughnessNode as any) : materialRoughness;

  // Shared procedural road mask helper evaluated only when uWetness > 0.01
  const computePuddleMask = (wpXZ: any) => {
    const puddleNoise = wNoise(wpXZ.mul(0.065)).mul(0.65).add(wNoise(wpXZ.mul(0.19)).mul(0.35));
    const lowEdge = float(0.56).sub(uWetness.mul(0.22));
    const highEdge = float(0.72).sub(uWetness.mul(0.16));
    return smoothstep(lowEdge, highEdge, puddleNoise).mul(uWetness);
  };

  const computeBottsDot = (wp: any, roadUv: any) => {
    const distCam = length(cameraPosition.sub(wp));
    const nearFade = invSmoothstep(8.0, 42.0, distCam);
    const laneDist = abs(abs(fract(roadUv.x).sub(0.5)).sub(0.25));
    const dotSpacing = abs(fract(roadUv.y.mul(2.0)).sub(0.5));
    return invSmoothstep(0.002, 0.008, laneDist)
      .mul(invSmoothstep(0.008, 0.032, dotSpacing))
      .mul(nearFade);
  };

  // 1. Dynamic Roughness Node (matte-satin dry asphalt + tire tracks + tar cracks; fast-path skips puddles & ripples when dry!)
  mat.roughnessNode = Fn(() => {
    const wp = positionWorld;
    const roadUv = uv();

    const macroWear = wNoise(wp.xz.mul(0.045)).mul(0.6).add(wNoise(wp.xz.mul(0.14)).mul(0.4));
    const laneU = abs(fract(roadUv.x).sub(0.5)).mul(2.0);

    // Subtle satin tire-wear tracks in both driving lanes (matte-satin on dry road; never mirror chrome!)
    const dA = laneU.sub(0.36).mul(8.5);
    const dB = laneU.sub(0.68).mul(8.5);
    const trackA = exp(dA.mul(dA).negate());
    const trackB = exp(dB.mul(dB).negate());
    const tirePolish = clamp(trackA.add(trackB), 0.0, 1.0).mul(0.12);

    // Authentic SF bitumen tar-sealant cracks (slightly smoother dark seams across coarse asphalt)
    const crackWarp = wNoise(wp.xz.mul(0.14)).mul(1.8);
    const crackN = wNoise(wp.xz.mul(0.36).add(vec2(crackWarp, crackWarp)));
    const tarCrack = invSmoothstep(0.005, 0.026, abs(crackN.sub(0.5))).mul(
      smoothstep(0.42, 0.68, macroWear)
    );

    // Keep dry asphalt firmly matte-satin (>= 0.54); only wet rainwater puddles drop to mirror roughness!
    const dryFloor = mix(0.54, 0.24, uWetness);
    const baseR = clamp(
      prevRoughnessNode
        .mul(mix(0.86, 1.08, macroWear))
        .sub(tirePolish)
        .sub(tarCrack.mul(0.18)),
      dryFloor,
      0.96
    );

    const outR = baseR.toVar();
    If(uWetness.greaterThan(0.01), () => {
      const puddleMask = computePuddleMask(wp.xz);
      const ripple = rainRipple(wp.xz, uTime).mul(puddleMask);
      const wetR = mix(baseR, 0.065, puddleMask.mul(0.88));
      outR.assign(clamp(wetR.add(ripple.mul(0.14)), 0.05, 1.0));
    });

    return outR;
  })();

  // 2. r187 EON Rough Diffuse + Retroreflective Botts' Dots on MeshPhysicalNodeMaterial
  if (mat instanceof MeshPhysicalNodeMaterial || (mat as any).isMeshPhysicalNodeMaterial) {
    const physMat = mat as MeshPhysicalNodeMaterial;
    physMat.diffuseRoughness = 0.86;
    physMat.diffuseRoughnessNode = Fn(() => {
      const wp = positionWorld;
      const roadUv = uv();
      const laneU = abs(fract(roadUv.x).sub(0.5)).mul(2.0);
      const dA = laneU.sub(0.36).mul(8.5);
      const dB = laneU.sub(0.68).mul(8.5);
      const tirePolish = clamp(exp(dA.mul(dA).negate()).add(exp(dB.mul(dB).negate())), 0.0, 1.0);
      // Dry porous asphalt exhibits strong EON rough-diffuse backscatter; skip puddle noise completely when dry!
      const dryEon = float(0.86).sub(tirePolish.mul(0.16));
      const outEon = clamp(dryEon, 0.05, 0.95).toVar();
      If(uWetness.greaterThan(0.01), () => {
        const puddleMask = computePuddleMask(wp.xz);
        outEon.assign(clamp(mix(dryEon, 0.06, puddleMask.mul(0.9)), 0.05, 0.95));
      });
      return outEon;
    })();

    // Authentic California Botts' dots raised retroreflective lane studs
    physMat.retroreflectivityNode = Fn(() => {
      const bottsDot = computeBottsDot(positionWorld, uv());
      return bottsDot.mul(0.34);
    })();
  }

  // 3. Road Albedo Color Node (asphalt patches, tar cracks, brake rubber, crosswalk abrasion, curb grime, fallen sycamore leaves, cloud shadows, puddle streaks, Botts' dots)
  mat.colorNode = Fn(() => {
    const wp = positionWorld;
    const roadUv = uv();
    const baseCol = prevColorNode;

    const patchN = wNoise(wp.xz.mul(0.032));
    const fineN = wNoise(wp.xz.mul(0.22));
    const wearTint = mix(0.84, 1.08, patchN.mul(0.65).add(fineN.mul(0.35)));

    const crackWarp = wNoise(wp.xz.mul(0.14)).mul(1.8);
    const crackN2 = wNoise(wp.xz.mul(0.36).add(vec2(crackWarp, crackWarp)));
    const tarDark = float(1.0).sub(invSmoothstep(0.005, 0.026, abs(crackN2.sub(0.5))).mul(0.42));

    // World-space San Francisco 84m grid intersection & lane geometry (works identically on NS, EW & intersection meshes!)
    const ixDist = abs(mod(wp.x.add(42.0), 84.0).sub(42.0));
    const izDist = abs(mod(wp.z.add(42.0), 84.0).sub(42.0));
    const axisMax = max(ixDist, izDist);
    const axisMin = min(ixDist, izDist);
    const wLaneU = clamp(axisMin.div(9.0), 0.0, 1.0);

    const trA = wLaneU.sub(0.36).mul(8.0);
    const trB = wLaneU.sub(0.68).mul(8.0);
    const tireMask = clamp(exp(trA.mul(trA).negate()).add(exp(trB.mul(trB).negate())), 0.0, 1.0);

    // 3a. Intersection approach brake-rubber darkening right before crosswalks (9.5m..22m from intersection center)
    const approachZone = smoothstep(9.0, 12.2, axisMax).mul(invSmoothstep(14.5, 23.0, axisMax));
    const brakeNoise = float(0.55).add(wNoise(wp.xz.mul(0.45)).mul(0.45));
    const brakeRubberDark = float(1.0).sub(approachZone.mul(tireMask).mul(brakeNoise).mul(0.22));

    // 3b. World-space curb-gutter AO + damp storm-runoff gutter grime along straight road edges (tile-independent!)
    const inRoadSeg = smoothstep(9.0, 10.6, axisMax);
    const curbEdge = smoothstep(0.83, 0.99, wLaneU).mul(inRoadSeg);
    const gutterNoise = float(0.62).add(wNoise(wp.xz.mul(0.38)).mul(0.38));
    const curbAO = mix(1.0, 0.58, curbEdge.mul(gutterNoise));

    // Authentic city center-of-lane motor-oil drip darkening between twin tire tracks
    const oilDelta = wLaneU.sub(0.52).mul(13.5);
    const oilCenter = exp(oilDelta.mul(oilDelta).negate()).mul(inRoadSeg);
    const oilMottle = float(0.65).add(wNoise(wp.xz.mul(0.16)).mul(0.35));
    const oilDark = float(1.0).sub(oilCenter.mul(oilMottle).mul(0.18));

    // Drifting overhead Volumetric Cloud Shadows
    const cShadow = wNoise(
      wp.xz.mul(0.0085).add(vec2(uTime.mul(0.035), uTime.mul(-0.018)))
    );
    const cloudDim = float(1.0).sub(smoothstep(0.45, 0.78, cShadow).mul(uCloudShadowStrength));

    const wetDark = mix(1.0, 0.56, uWetness.mul(0.82));

    // 3c. Crisp world-space San Francisco street markings over real Poly Haven v6/asphalt_02!
    const paintWearNoise = float(0.52).add(wNoise(wp.xz.mul(1.45)).mul(0.48));
    const markingBase = baseCol.rgb.toVar();

    // Twin steel cable-car rails flanking the centerline on straight blocks
    const railStripe = invSmoothstep(0.035, 0.07, abs(axisMin.sub(0.95))).mul(inRoadSeg);
    markingBase.assign(mix(markingBase, vec3(0.34, 0.37, 0.41), railStripe.mul(0.75)));

    // Double-yellow SF centerline (0.17m either side of road axis)
    const dblYellow = invSmoothstep(0.065, 0.115, abs(axisMin.sub(0.17))).mul(inRoadSeg);
    const yellowWear = float(0.78).add(paintWearNoise.mul(0.22));
    markingBase.assign(mix(markingBase, vec3(0.76, 0.56, 0.11), dblYellow.mul(yellowWear).mul(0.92)));

    // Dashed white multi-lane divider (4.4m from centerline) + solid outer shoulder line (8.2m)
    const dashCycle = step(0.46, fract(axisMax.mul(0.135)));
    const dashedLane = invSmoothstep(0.055, 0.095, abs(axisMin.sub(4.4))).mul(dashCycle).mul(inRoadSeg);
    const shoulderLine = invSmoothstep(0.055, 0.1, abs(axisMin.sub(8.22))).mul(inRoadSeg);
    const whiteRoadLines = clamp(dashedLane.add(shoulderLine.mul(0.72)), 0.0, 1.0);
    markingBase.assign(mix(markingBase, vec3(0.76, 0.77, 0.79), whiteRoadLines.mul(paintWearNoise).mul(0.84)));

    // Continental white crosswalk zebra bars + stop limit bars at every 84m intersection (abraded by twin tire tracks!)
    const crosswalkBand = smoothstep(5.9, 6.25, axisMax).mul(invSmoothstep(8.55, 8.9, axisMax));
    const zebraBars = smoothstep(0.38, 0.48, fract(axisMin.mul(0.72))).mul(invSmoothstep(7.7, 8.1, axisMin));
    const stopBar = smoothstep(9.15, 9.3, axisMax)
      .mul(invSmoothstep(9.65, 9.8, axisMax))
      .mul(invSmoothstep(7.8, 8.2, axisMin));
    const crosswalkMask = clamp(crosswalkBand.mul(zebraBars).add(stopBar), 0.0, 1.0);
    const tireWearFactor = float(1.0).sub(tireMask.mul(paintWearNoise).mul(0.44));
    markingBase.assign(mix(markingBase, vec3(0.78, 0.8, 0.82), crosswalkMask.mul(tireWearFactor).mul(0.84)));

    const darkened = markingBase.mul(
      wearTint.mul(tarDark).mul(oilDark).mul(brakeRubberDark).mul(curbAO).mul(wetDark).mul(cloudDim)
    );

    // Subtle grazing golden-hour warmth; fast-path skips puddle FBM + reflection streaks when dry!
    const viewRoad = normalize(cameraPosition.sub(wp));
    const roadGrazing = safePow(float(1.0).sub(clamp(viewRoad.y, 0.0, 1.0)), 3.6);

    const rgb = darkened
      .add(vec3(0.18, 0.14, 0.1).mul(roadGrazing).mul(float(1.0).sub(curbEdge)).mul(0.045))
      .toVar();

    If(uWetness.greaterThan(0.01), () => {
      const wetMask = computePuddleMask(wp.xz);
      const streak = wNoise(vec2(wp.x.mul(0.38), wp.z.mul(0.07).add(uTime.mul(0.12))));
      const puddleBounce = mix(
        vec3(0.32, 0.44, 0.64),
        vec3(0.95, 0.64, 0.34),
        smoothstep(0.42, 0.76, streak)
      );
      rgb.addAssign(puddleBounce.mul(wetMask).mul(roadGrazing).mul(0.42));
    });

    // 3d. Near-field fallen autumn amber sycamore leaf scatter & fine asphalt silica mineral micro-glint (skipped >28m!)
    const distCam = length(cameraPosition.sub(wp));
    If(distCam.lessThan(28.0), () => {
      const nearFade = invSmoothstep(6.0, 26.0, distCam);
      const leafScaled = wp.xz.mul(4.6);
      const leafCell = floor(leafScaled);
      const leafLocal = fract(leafScaled).sub(0.5);
      const leafRnd = wHash(leafCell);
      const leafCluster = smoothstep(0.38, 0.72, wNoise(wp.xz.mul(0.15)));
      const leafDist = length(vec2(leafLocal.x.mul(1.55), leafLocal.y.mul(0.95)));
      const leafShape = invSmoothstep(0.11, 0.24, leafDist)
        .mul(step(0.76, leafRnd))
        .mul(leafCluster)
        .mul(curbEdge)
        .mul(nearFade);
      const leafCol = mix(vec3(0.42, 0.23, 0.07), vec3(0.62, 0.38, 0.11), fract(leafRnd.mul(13.7))).mul(
        wetDark
      );
      rgb.assign(mix(rgb, leafCol, leafShape.mul(0.78)));

      const silica = smoothstep(0.955, 0.995, wHash(floor(wp.xz.mul(52.0))));
      rgb.addAssign(
        vec3(0.032, 0.03, 0.026).mul(silica).mul(nearFade).mul(float(0.35).add(roadGrazing.mul(0.85)))
      );
    });

    const bottsDot = computeBottsDot(wp, roadUv);
    rgb.assign(mix(rgb, vec3(0.86, 0.8, 0.64), bottsDot.mul(0.62)));

    return vec4(rgb, baseCol.a);
  })();

  mat.needsUpdate = true;
}

/**
 * Enhances San Francisco skyscraper & mid-rise PBR materials via Three.js r187 TSL NodeMaterial with:
 * - Real-time 3D Parallax Interior Mapping behind reflective window glass (office depth, per-room Venetian blinds, warm desk-lamp pools & recessed mullion AO)
 * - Per-pane curtain-wall thermal glass pillowing Fresnel sky reflections
 * - Urban canyon ground-level Ambient Occlusion & grime gradient (anchors buildings solidly to sidewalks)
 * - World-space macro weathering & subtle per-building tone variation (breaks up tiled facade repetition)
 */
export function enhanceBuildingWithParallaxInteriorAndAO(
  mat: WeatherNodeMaterial,
  glassStrength = 0.75
): void {
  const prevColorNode = mat.colorNode ? vec4(mat.colorNode as any) : vec4(materialColor as any);
  const gStrength = float(glassStrength);

  mat.colorNode = Fn(() => {
    const wp = positionWorld;
    const wn = normalize(normalWorldGeometry);
    const baseCol = prevColorNode;

    // 1. Macro weathering & subtle architectural block variation (anti-tiling)
    const bldgVar = wNoise(wp.xz.mul(0.038).add(wp.y.mul(0.015)));
    const vertWeather = smoothstep(0.0, 7.5, max(0.0, wp.y));
    const streetAO = mix(0.66, 1.0, vertWeather);
    const weatheredRgb = baseCol.rgb.mul(mix(0.86, 1.09, bldgVar)).mul(streetAO);

    // 2. Real-time 3D Parallax Interior Mapping behind vertical glass facade panes
    const absN = abs(wn);
    const isWall = float(1.0).sub(step(0.65, absN.y));
    const isXWall = absN.x.greaterThan(absN.z);

    const viewW = normalize(wp.sub(cameraPosition));

    // Project onto wall plane (3.2m floor height, 4.0m office bay width)
    const roomCoord = select(
      isXWall,
      vec2(wp.z.mul(0.25), wp.y.mul(0.3125)),
      vec2(wp.x.mul(0.25), wp.y.mul(0.3125))
    );
    const roomId = floor(roomCoord);
    const roomUv = fract(roomCoord);

    const vTangent = select(
      isXWall,
      vec2(viewW.z, viewW.y).div(max(0.25, abs(viewW.x))),
      vec2(viewW.x, viewW.y).div(max(0.25, abs(viewW.z)))
    );

    // Safe zero-free denominator for ray-box depth intersection
    const safeTanX = select(abs(vTangent.x).lessThan(0.0005), float(0.0005), vTangent.x);
    const safeTanY = select(abs(vTangent.y).lessThan(0.0005), float(0.0005), vTangent.y);
    const tEdge = step(vec2(0.0, 0.0), vTangent).sub(roomUv).div(vec2(safeTanX, safeTanY));
    const tMin = min(min(tEdge.x, tEdge.y), 0.72);
    const hitUv = clamp(roomUv.add(vTangent.mul(tMin)), 0.0, 1.0);

    const roomSeed = wHash(roomId.add(floor(wp.xz.mul(0.05))));
    const blindSeed = wHash(roomId.mul(1.7).add(vec2(13.4, 7.1)));
    const isCeiling = step(0.86, hitUv.y);
    const isFloor = step(hitUv.y, 0.14);
    const hasLights = step(0.44, roomSeed);

    // Warm architectural office interior + desk-lamp pools + subtle recessed mullion frame AO
    const warmRoom = mix(vec3(0.2, 0.24, 0.31), vec3(0.76, 0.6, 0.38), hasLights);
    const lampDelta = hitUv.x.sub(0.5).mul(2.8);
    const lampGlow = exp(lampDelta.mul(lampDelta).negate()).mul(hasLights).mul(0.32);
    const roomShade = select(
      isCeiling.greaterThan(0.5),
      float(1.42),
      select(isFloor.greaterThan(0.5), float(0.52), float(0.68).add(hitUv.y.mul(0.32)))
    );
    const rawInterior = warmRoom.mul(roomShade).add(vec3(0.85, 0.64, 0.36).mul(lampGlow));

    // Per-window drawn Venetian blinds (realistic horizontal slats near top of ~45% of office bays)
    const blindDrop = mix(0.98, 0.42, step(0.55, blindSeed).mul(fract(blindSeed.mul(7.3))));
    const inBlind = step(blindDrop, roomUv.y);
    const slat = float(0.84).add(sin(roomUv.y.mul(95.0)).mul(0.16));
    const blindCol = mix(vec3(0.46, 0.48, 0.52), vec3(0.74, 0.71, 0.64), hasLights.mul(0.5)).mul(
      slat
    );
    let interiorCol: any = mix(rawInterior, blindCol, inBlind.mul(0.82));

    // Subtle recessed mullion corner AO around each window bay
    const edgeAO = smoothstep(0.0, 0.08, roomUv.x)
      .mul(invSmoothstep(0.92, 1.0, roomUv.x))
      .mul(smoothstep(0.0, 0.08, roomUv.y));
    interiorCol = interiorCol.mul(mix(0.62, 1.0, edgeAO));

    // Only blend inside darker reflective window glass areas (preserving mullions & masonry)
    const lum = dot(weatheredRgb, vec3(0.299, 0.587, 0.114));
    const glassMask = invSmoothstep(0.16, 0.48, lum).mul(gStrength).mul(isWall);

    // Grazing Fresnel architectural glass reflection of warm sunset horizon & cool Pacific sky
    // + subtle per-pane glass pillowing (curtain-wall panes vary by ±0.6° thermal tilt)
    const paneTilt = wHash(roomId.mul(2.3).add(vec2(4.7, 9.2))).sub(0.5).mul(0.24);
    const ndv = clamp(abs(dot(wn, viewW.negate())).add(paneTilt), 0.0, 1.0);
    const fresnel = safePow(float(1.0).sub(ndv), 2.7);
    const heightGrad = clamp(wp.y.sub(4.0).div(52.0), 0.0, 1.0);
    const paneSparkle = float(0.86).add(
      wHash(roomId.mul(3.1).add(floor(wp.xz.mul(0.04)))).mul(0.28)
    );
    const skyRefl = mix(vec3(0.98, 0.69, 0.44), vec3(0.54, 0.72, 0.94), heightGrad).mul(
      paneSparkle
    );

    const glassTint = glassMask.mul(float(0.3).add(fresnel.mul(0.6)));
    const glassCol = weatheredRgb
      .mul(0.38)
      .add(interiorCol.mul(0.62))
      .add(skyRefl.mul(float(0.18).add(fresnel.mul(0.56))));

    const finalRgb = mix(weatheredRgb, glassCol, clamp(glassTint, 0.0, 0.86));
    return vec4(finalRgb, baseCol.a);
  })();

  mat.needsUpdate = true;
}

/**
 * Enhances San Francisco granite pilasters, curbs, plinths, and brick masonry via Three.js r187 TSL NodeMaterial with:
 * - r187 EON rough diffuse (diffuseRoughness) on MeshPhysicalNodeMaterial for matte stone/brick backscatter
 * - Coursed ashlar stone-block horizontal & staggered vertical joint relief micro-AO & per-block tonal variation
 * - Street-level sidewalk splash grime gradient anchoring vertical masonry cleanly into sidewalks
 */
export function enhanceMasonryWithMicroRelief(
  mat: WeatherNodeMaterial,
  courseHeight = 0.65
): void {
  const prevColorNode = mat.colorNode ? vec4(mat.colorNode as any) : vec4(materialColor as any);
  const safeCourseH = float(Math.max(0.15, courseHeight));

  if (mat instanceof MeshPhysicalNodeMaterial || (mat as any).isMeshPhysicalNodeMaterial) {
    (mat as MeshPhysicalNodeMaterial).diffuseRoughness = 0.82;
  }

  mat.colorNode = Fn(() => {
    const wp = positionWorld;
    const mn = abs(normalize(normalWorldGeometry));
    const baseCol = prevColorNode;

    const isVert = float(1.0).sub(step(0.65, mn.y));

    // Architectural ashlar stone-block horizontal & staggered vertical joint relief AO
    const rowF = wp.y.div(safeCourseH);
    const rowIdx = floor(rowF);
    const rowFrac = fract(rowF);
    const horizAxis = select(mn.x.greaterThan(mn.z), wp.z, wp.x);
    const horizCoord = horizAxis.div(safeCourseH.mul(2.2)).add(mod(rowIdx, 2.0).mul(0.5));
    const colFrac = fract(horizCoord);

    const hSeam = invSmoothstep(0.0, 0.055, min(rowFrac, float(1.0).sub(rowFrac)));
    const vSeam = invSmoothstep(0.0, 0.035, min(colFrac, float(1.0).sub(colFrac)));
    const jointAO = float(1.0).sub(max(hSeam, vSeam).mul(0.24).mul(isVert));

    // Subtle per-block tonal stone variation + street-level sidewalk contact grime + weathering
    const blockVar = float(0.92).add(wHash(vec2(floor(horizCoord), rowIdx)).mul(0.14));
    const grime = mix(0.76, 1.0, smoothstep(0.0, 2.4, max(0.0, wp.y)));
    const weather = mix(0.9, 1.08, wNoise(wp.xz.mul(0.09).add(wp.y.mul(0.06))));

    const finalRgb = baseCol.rgb
      .mul(jointAO)
      .mul(mix(1.0, blockVar, isVert))
      .mul(grime)
      .mul(weather);

    return vec4(finalRgb, baseCol.a);
  })();

  mat.needsUpdate = true;
}

/**
 * Enhances dedicated 3D modular window-glass panes (FiDi curtain walls, Beaux-Arts recessed sashes,
 * SF Victorian 3-sided bay windows) via r187 TSL with:
 * - True 3D ray-box Parallax Interior Mapping (depth-projected ceiling/floor/back-wall & warm desk lamps)
 * - Per-window drawn horizontal Venetian blinds & recessed frame AO
 * - Per-pane ±0.6° thermal glass pillowing Fresnel reflection of SF sunset & Pacific sky
 * - Per-room selective `emissiveNode` driven by `materialEmissive` so ~52% of rooms glow warm amber at dusk/night!
 */
export function enhanceModularGlassWithParallax(
  mat: WeatherNodeMaterial,
  style: 'fidi' | 'beaux_arts' | 'victorian' = 'fidi'
): void {
  const bayWidthInv = float(style === 'fidi' ? 0.34 : 0.33);
  const floorHeightInv = float(style === 'victorian' ? 1.0 / 4.2 : 0.25);
  const lightCutoff = float(style === 'victorian' ? 0.42 : 0.46);
  const blindChance = float(style === 'victorian' ? 0.48 : 0.54);
  const warmTint =
    style === 'victorian'
      ? vec3(0.86, 0.64, 0.36)
      : style === 'beaux_arts'
        ? vec3(0.8, 0.62, 0.4)
        : vec3(0.76, 0.64, 0.44);

  const computeRoomState = (wp: any, wn: any) => {
    const absN: any = abs(wn);
    const isXWall = absN.x.greaterThan(absN.z);
    const viewW: any = normalize(wp.sub(cameraPosition));

    const roomCoord = select(
      isXWall,
      vec2(wp.z.mul(bayWidthInv), wp.y.mul(floorHeightInv)),
      vec2(wp.x.mul(bayWidthInv), wp.y.mul(floorHeightInv))
    );
    const roomId = floor(roomCoord);
    const roomUv = fract(roomCoord);

    const vTangent = select(
      isXWall,
      vec2(viewW.z, viewW.y).div(max(0.28, abs(viewW.x))),
      vec2(viewW.x, viewW.y).div(max(0.28, abs(viewW.z)))
    );

    const safeTanX = select(abs(vTangent.x).lessThan(0.0005), float(0.0005), vTangent.x);
    const safeTanY = select(abs(vTangent.y).lessThan(0.0005), float(0.0005), vTangent.y);
    const tEdge = step(vec2(0.0, 0.0), vTangent).sub(roomUv).div(vec2(safeTanX, safeTanY));
    const tMin = min(min(tEdge.x, tEdge.y), 0.78);
    const hitUv = clamp(roomUv.add(vTangent.mul(tMin)), 0.0, 1.0);

    const roomSeed = wHash(roomId.add(floor(wp.xz.mul(0.06))));
    const blindSeed = wHash(roomId.mul(1.73).add(vec2(13.4, 7.1)));
    const isCeiling = step(0.84, hitUv.y);
    const isFloor = step(hitUv.y, 0.16);
    const hasLights = step(lightCutoff, roomSeed);

    const blindDrop = mix(0.98, 0.44, step(blindChance, blindSeed).mul(fract(blindSeed.mul(7.3))));
    const inBlind = step(blindDrop, roomUv.y);
    const slat = float(0.84).add(sin(roomUv.y.mul(88.0)).mul(0.16));

    const lampDelta = hitUv.x.sub(0.5).mul(2.6);
    const lampGlow = exp(lampDelta.mul(lampDelta).negate()).mul(hasLights).mul(0.42);
    const edgeAO = smoothstep(0.0, 0.09, roomUv.x)
      .mul(invSmoothstep(0.91, 1.0, roomUv.x))
      .mul(smoothstep(0.0, 0.09, roomUv.y));

    return {
      viewW,
      roomId,
      hitUv,
      isCeiling,
      isFloor,
      hasLights,
      inBlind,
      slat,
      lampGlow,
      edgeAO,
    };
  };

  mat.colorNode = Fn(() => {
    const wp = positionWorld;
    const wn = normalize(normalWorldGeometry);
    const baseCol = vec4(materialColor as any);
    const r = computeRoomState(wp, wn);

    const coolRoom = vec3(0.08, 0.11, 0.16);
    const roomCol = mix(coolRoom, warmTint, r.hasLights);
    const roomShade = select(
      r.isCeiling.greaterThan(0.5),
      float(1.38),
      select(r.isFloor.greaterThan(0.5), float(0.46), float(0.62).add(r.hitUv.y.mul(0.36)))
    );
    const rawInterior = roomCol.mul(roomShade).add(vec3(0.88, 0.68, 0.38).mul(r.lampGlow));

    const blindCol = mix(vec3(0.36, 0.39, 0.44), vec3(0.72, 0.68, 0.6), r.hasLights.mul(0.6)).mul(
      r.slat
    );
    const interiorCol = mix(rawInterior, blindCol, r.inBlind.mul(0.82)).mul(
      mix(0.58, 1.0, r.edgeAO)
    );

    // Subtle per-pane ±0.6° thermal glass pillowing & horizon-to-sky Fresnel reflection
    const paneTilt = wHash(r.roomId.mul(2.3).add(vec2(4.7, 9.2))).sub(0.5).mul(0.2);
    const ndv = clamp(abs(dot(wn, r.viewW.negate())).add(paneTilt), 0.0, 1.0);
    const fresnel = safePow(float(1.0).sub(ndv), 2.8);
    const heightGrad = clamp(wp.y.sub(4.0).div(50.0), 0.0, 1.0);
    const paneSparkle = float(0.86).add(
      wHash(r.roomId.mul(3.1).add(floor(wp.xz.mul(0.04)))).mul(0.24)
    );
    const skyRefl = mix(vec3(0.84, 0.6, 0.4), vec3(0.42, 0.58, 0.78), heightGrad).mul(paneSparkle);

    const finalRgb = baseCol.rgb
      .mul(0.22)
      .add(interiorCol.mul(0.72))
      .add(skyRefl.mul(float(0.12).add(fresnel.mul(0.46))));

    return vec4(finalRgb, baseCol.a);
  })();

  // Selective per-room warm interior glow driven by `materialEmissive` (scales automatically at dusk/night!)
  mat.emissiveNode = Fn(() => {
    const wp = positionWorld;
    const wn = normalize(normalWorldGeometry);
    const r = computeRoomState(wp, wn);
    const blindTransmission = float(1.0).sub(r.inBlind.mul(0.72));
    const roomRadiance = r.hasLights
      .mul(blindTransmission)
      .mul(float(0.55).add(r.isCeiling.mul(0.45)).add(r.lampGlow.mul(0.8)))
      .mul(mix(0.5, 1.0, r.edgeAO));
    return materialEmissive.mul(roomRadiance);
  })();

  mat.needsUpdate = true;
}
