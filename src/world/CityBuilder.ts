import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Fn,
  clamp,
  cos,
  instanceColor,
  materialColor,
  materialEmissive,
  max,
  mix,
  positionGeometry,
  positionLocal,
  sin,
  uniform,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  BuildingCollider,
  CITY_MAX,
  CITY_MIN,
  GRID_MAX,
  GRID_MIN,
  HALF_ROAD,
  ROAD_WIDTH,
  SIDEWALK_WIDTH,
  STUNT_RAMPS,
  SpatialColliderGrid,
  getTerrainHeight,
} from './Terrain';
import type { CityBreakawayGroup } from './Props';
import {
  MaterialBucketPart,
  extractBakedFloat32Geometry,
  extractInstancedPropParts,
  extractMergedPropGeometry,
  loadModularArchKit,
  loadRealPBRSet,
  loadSculptedGLB,
} from '../engine/RealAssetLoader';
import {
  CityPBRMaterial,
  enhanceBuildingWithParallaxInteriorAndAO,
  enhanceMasonryWithMicroRelief,
  enhanceModularGlassWithParallax,
} from '../engine/WeatherMaterials';
import {
  batchGroupByMaterial,
  createCoitTower,
  createFerryBuilding,
  createFullGoldenGateBridge,
  createPaintedLadyVictorian,
  createTransamericaPyramid,
} from './PhotoLandmarks';
import { getContactShadowTexture } from '../gameplay/CarBuilder';

export type CityDetailTier = 'ultra' | 'high' | 'medium' | 'low';

export interface CityBuildResult {
  group: THREE.Group;
  colliders: BuildingCollider[];
  colliderGrid: SpatialColliderGrid;
  breakawayGroups: CityBreakawayGroup[];
  roadMaterials: MeshPhysicalNodeMaterial[];
  emissiveMaterials: CityPBRMaterial[];
  streetLampMaterials: CityPBRMaterial[];
  foliageUniforms: Array<{ uTime: { value: number } }>;
  setDetailTier: (tier: CityDetailTier) => void;
}

export type CityWorld = CityBuildResult;

interface CityDetailRegistry {
  currentTier: CityDetailTier;
  fireEscapes: THREE.Object3D[];
  aircons: THREE.Object3D[];
  lowTierHideProps: THREE.Object3D[];
  parkedCars: Array<{ inst: THREE.InstancedMesh; fullCount: number }>;
  parkedCarColliders: BuildingCollider[];
  applyTier: (tier: CityDetailTier) => void;
}

function createCityDetailRegistry(): CityDetailRegistry {
  const reg: CityDetailRegistry = {
    currentTier: 'high',
    fireEscapes: [],
    aircons: [],
    lowTierHideProps: [],
    parkedCars: [],
    parkedCarColliders: [],
    applyTier(tier: CityDetailTier) {
      reg.currentTier = tier;
      const showUpperDecor = tier === 'ultra' || tier === 'high';
      const showLowTierProps = tier !== 'low';
      for (const o of reg.fireEscapes) o.visible = showUpperDecor;
      for (const o of reg.aircons) o.visible = showUpperDecor;
      for (const o of reg.lowTierHideProps) o.visible = showLowTierProps;

      let activeParkedCount = reg.parkedCarColliders.length;
      if (tier === 'medium') {
        activeParkedCount = Math.max(1, Math.ceil(reg.parkedCarColliders.length * 0.5));
      } else if (tier === 'low') {
        activeParkedCount = 0;
      }

      for (const entry of reg.parkedCars) {
        if (tier === 'ultra' || tier === 'high') {
          entry.inst.count = entry.fullCount;
          entry.inst.visible = true;
        } else if (tier === 'medium') {
          entry.inst.count = Math.max(1, Math.ceil(entry.fullCount * 0.5));
          entry.inst.visible = true;
        } else {
          entry.inst.count = 0;
          entry.inst.visible = false;
        }
      }

      // Sync parked-car colliders with visible instance count so zero invisible walls exist on medium/low tiers!
      for (let i = 0; i < reg.parkedCarColliders.length; i++) {
        reg.parkedCarColliders[i].disabled = i >= activeParkedCount;
      }
    },
  };
  return reg;
}

function yieldNextFrame(): Promise<void> {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  return Promise.resolve();
}

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Conforms a horizontal PlaneGeometry to the San Francisco terrain heightfield.
 */
function conformPlaneToTerrain(
  geo: THREE.PlaneGeometry,
  offsetX: number,
  offsetZ: number,
  yBias: number
): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i) + offsetX;
    const vz = pos.getZ(i) + offsetZ;
    pos.setY(i, getTerrainHeight(vx, vz) + yBias);
  }
  geo.computeVertexNormals();
}

export function buildSanFranciscoCity(): CityBuildResult {
  const { result, stages } = createCityBuildStages();
  for (const s of stages) s.run();
  return result;
}

/**
 * Non-blocking chunked San Francisco city builder yielding a browser animation frame
 * between terrain/roads, downtown architecture, waterfront/landmarks, foliage/lamps,
 * and street props so the boot loading progress bar animates at a smooth 60 FPS!
 */
export async function buildSanFranciscoCityAsync(
  onProgress?: (pct: number, label: string) => void
): Promise<CityBuildResult> {
  const { result, stages } = createCityBuildStages();
  for (const s of stages) {
    onProgress?.(s.pct, s.label);
    await yieldNextFrame();
    s.run();
  }
  onProgress?.(100, 'San Francisco Ready');
  return result;
}

function createCityBuildStages(): {
  result: CityBuildResult;
  stages: Array<{ pct: number; label: string; run: () => void }>;
} {
  const group = new THREE.Group();
  const colliders: BuildingCollider[] = [];
  const colliderGrid = new SpatialColliderGrid();
  const breakawayGroups: CityBreakawayGroup[] = [];
  const roadMaterials: MeshPhysicalNodeMaterial[] = [];
  const emissiveMaterials: CityPBRMaterial[] = [];
  const streetLampMaterials: CityPBRMaterial[] = [];
  const foliageUniforms: Array<{ uTime: { value: number } }> = [];
  const detailRegistry = createCityDetailRegistry();
  const rng = seededRng(1968);

  const castIronGeos: THREE.BufferGeometry[] = [];
  const treePositions: Array<{ x: number; y: number; z: number; scale: number }> = [];
  const beaconCoords: Array<{ x: number; y: number; z: number }> = [];
  const buildingBatches = new Map<CityPBRMaterial, THREE.BufferGeometry[]>();
  const roofGeos: THREE.BufferGeometry[] = [];
  const capGeos: THREE.BufferGeometry[] = [];
  const parkGrassGeos: THREE.BufferGeometry[] = [];
  const parkWaterGeos: THREE.BufferGeometry[] = [];
  const archPlacements: ModularArchPlacements = {
    fidi: [],
    beauxArts: [],
    victorian: [],
    storefront: [],
    fireEscape: [],
    aircon: [],
  };

  let roofMat!: THREE.MeshStandardMaterial;
  let curbMat!: MeshPhysicalNodeMaterial;
  let graniteTex!: { map: THREE.Texture; normalMap?: THREE.Texture; roughnessMap?: THREE.Texture };
  let plasterTex!: { map: THREE.Texture; normalMap?: THREE.Texture; roughnessMap?: THREE.Texture };

  const stageTerrainAndRoads = () => {

  // 1. Base terrain mesh using real photoscanned Poly Haven worn concrete sidewalk PBR maps
  const terrainGeo = new THREE.PlaneGeometry(920, 920, 72, 72);
  terrainGeo.rotateX(-Math.PI / 2);
  conformPlaneToTerrain(terrainGeo, -40, 0, -0.06);
  const sidewalkTex = loadRealPBRSet('sidewalk', { repeatX: 74, repeatY: 74 });

  const terrainMat = new THREE.MeshStandardMaterial({
    map: sidewalkTex.map,
    normalMap: sidewalkTex.normalMap,
    roughnessMap: sidewalkTex.roughnessMap,
    color: 0xc8ccd0,
    roughness: 0.92,
    metalness: 0.04,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.position.set(-40, 0, 0);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // 2. Road Network using real photoscanned ambientCG Road007 & Asphalt033 PBR maps (unified NS+EW road material, -1 DC!)
  const roadNS = loadRealPBRSet('road');
  const interTex = loadRealPBRSet('asphalt', { repeatX: 1, repeatY: 1 });

  const roadMatNS = new MeshPhysicalNodeMaterial({
    color: 0xb6bdc6,
    map: roadNS.map,
    normalMap: roadNS.normalMap,
    normalScale: new THREE.Vector2(1.55, 1.55),
    roughnessMap: roadNS.roughnessMap,
    roughness: 0.84,
    metalness: 0.06,
    diffuseRoughness: 0.78,
    envMapIntensity: 0.92,
  });

  const interMat = new MeshPhysicalNodeMaterial({
    color: 0xb2b9c2,
    map: interTex.map,
    normalMap: interTex.normalMap,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: interTex.roughnessMap,
    roughness: 0.84,
    metalness: 0.06,
    diffuseRoughness: 0.78,
    envMapIntensity: 0.92,
  });
  roadMaterials.push(roadMatNS, interMat);

  const segLength = BLOCK_STRIDE - ROAD_WIDTH;
  const roadGeos: THREE.BufferGeometry[] = [];
  const interGeos: THREE.BufferGeometry[] = [];

  // North-South avenue segments
  for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
    const cx = ix * BLOCK_STRIDE;
    for (let iz = GRID_MIN; iz < GRID_MAX; iz++) {
      const cz = (iz + 0.5) * BLOCK_STRIDE;
      const geo = new THREE.PlaneGeometry(ROAD_WIDTH, segLength, 2, 10);
      geo.rotateX(-Math.PI / 2);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        uv.setY(i, uv.getY(i) * 3.0);
      }
      conformPlaneToTerrain(geo, cx, cz, 0.02);
      geo.translate(cx, 0, cz);
      roadGeos.push(geo);
    }
  }

  // East-West street segments (rotated 90° around Y so lane UVs, gutters & Botts' dots share roadMatNS cleanly!)
  for (let iz = GRID_MIN; iz <= GRID_MAX; iz++) {
    const cz = iz * BLOCK_STRIDE;
    for (let ix = GRID_MIN; ix < GRID_MAX; ix++) {
      const cx = (ix + 0.5) * BLOCK_STRIDE;
      const geo = new THREE.PlaneGeometry(ROAD_WIDTH, segLength, 2, 10);
      geo.rotateX(-Math.PI / 2);
      geo.rotateY(Math.PI / 2);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        uv.setY(i, uv.getY(i) * 3.0);
      }
      conformPlaneToTerrain(geo, cx, cz, 0.02);
      geo.translate(cx, 0, cz);
      roadGeos.push(geo);
    }
  }

  // Intersections with real dark asphalt
  for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
    for (let iz = GRID_MIN; iz <= GRID_MAX; iz++) {
      const cx = ix * BLOCK_STRIDE;
      const cz = iz * BLOCK_STRIDE;
      const geo = new THREE.PlaneGeometry(ROAD_WIDTH + 0.2, ROAD_WIDTH + 0.2, 2, 2);
      geo.rotateX(-Math.PI / 2);
      conformPlaneToTerrain(geo, cx, cz, 0.035);
      geo.translate(cx, 0, cz);
      interGeos.push(geo);
    }
  }

  const mergedRoads = mergeGeometries(roadGeos, false);
  const mergedInter = mergeGeometries(interGeos, false);
  for (const [g, mat] of [
    [mergedRoads, roadMatNS],
    [mergedInter, interMat],
  ] as const) {
    if (g) {
      const m = new THREE.Mesh(g, mat);
      m.receiveShadow = true;
      group.add(m);
    }
  }
  roadGeos.forEach((g) => g.dispose());
  interGeos.forEach((g) => g.dispose());

  // Shared cast-iron street hardware collector (manholes + storm grates + tree grates + speed-limit U-posts = 1 merged DC, saving -3 DC!)
  for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
    const cx = ix * BLOCK_STRIDE;
    for (let iz = GRID_MIN; iz < GRID_MAX; iz++) {
      const cz = (iz + 0.5) * BLOCK_STRIDE;
      const mx = cx + ((ix + iz) % 2 === 0 ? 2.6 : -2.6);
      const mh = new THREE.CylinderGeometry(0.42, 0.44, 0.025, 12);
      mh.translate(mx, getTerrainHeight(mx, cz) + 0.032, cz);
      castIronGeos.push(mh.index ? mh.toNonIndexed() : mh);
      if (mh.index) mh.dispose();

      for (const side of [-1, 1]) {
        const gx = cx + side * (HALF_ROAD - 0.68);
        const gz = cz + side * 14;
        const gr = new THREE.BoxGeometry(0.56, 0.025, 1.15);
        gr.translate(gx, getTerrainHeight(gx, gz) + 0.032, gz);
        castIronGeos.push(gr.index ? gr.toNonIndexed() : gr);
        if (gr.index) gr.dispose();
      }
    }
  }
  };

  const stageBuildingsAndBlocks = () => {
  // 3. Real Photoscanned CC0 San Francisco Architectural PBR Materials (ambientCG + Poly Haven!)
  const fg1 = loadRealPBRSet('facade_glass_1', { hasMetal: true, hasEmissive: true });
  const fg2 = loadRealPBRSet('facade_glass_2', { hasMetal: true, hasEmissive: true });
  const ft1 = loadRealPBRSet('facade_tower_1', { hasMetal: true, hasEmissive: true });
  const brickTex = loadRealPBRSet('brick', { repeatX: 2, repeatY: 2 });
  plasterTex = loadRealPBRSet('plaster', { repeatX: 2, repeatY: 2 });

  // Consolidated distant background box materials (-4 DC; downtown blocks within 180m use 3D modular GLB bays!)
  const financialMats: MeshStandardNodeMaterial[] = [
    new MeshStandardNodeMaterial({
      map: fg1.map,
      normalMap: fg1.normalMap,
      roughnessMap: fg1.roughnessMap,
      metalnessMap: fg1.metalnessMap,
      emissiveMap: fg1.emissiveMap,
      emissive: new THREE.Color(0xffe6b8),
      emissiveIntensity: 0.35,
      roughness: 0.35,
      metalness: 0.65,
      envMapIntensity: 1.9,
    }),
    new MeshStandardNodeMaterial({
      map: fg2.map,
      normalMap: fg2.normalMap,
      roughnessMap: fg2.roughnessMap,
      metalnessMap: fg2.metalnessMap,
      emissiveMap: fg2.emissiveMap,
      color: new THREE.Color(0x7d92a8),
      emissive: new THREE.Color(0xffdfa6),
      emissiveIntensity: 0.45,
      roughness: 0.24,
      metalness: 0.78,
      envMapIntensity: 2.1,
    }),
  ];
  emissiveMaterials.push(financialMats[0], financialMats[1]);

  const victorianMats: MeshStandardNodeMaterial[] = [
    new MeshStandardNodeMaterial({
      color: 0xf4eadc,
      map: ft1.map,
      normalMap: ft1.normalMap,
      roughnessMap: ft1.roughnessMap,
      metalnessMap: ft1.metalnessMap,
      ...(ft1.emissiveMap ? { emissiveMap: ft1.emissiveMap } : {}),
      emissive: new THREE.Color(0xffe0a8),
      emissiveIntensity: ft1.emissiveMap ? 0.3 : 0.0,
      roughness: 0.72,
      metalness: 0.22,
      envMapIntensity: 1.35,
    }),
  ];
  if (ft1.emissiveMap) emissiveMaterials.push(victorianMats[0]);

  const brickMats: MeshPhysicalNodeMaterial[] = [
    new MeshPhysicalNodeMaterial({
      map: ft1.map,
      normalMap: ft1.normalMap,
      roughnessMap: ft1.roughnessMap,
      emissiveMap: ft1.emissiveMap,
      color: 0xe6c8ba,
      emissive: new THREE.Color(0xffd28a),
      emissiveIntensity: 0.3,
      roughness: 0.78,
      metalness: 0.14,
      diffuseRoughness: 0.72,
      envMapIntensity: 1.25,
    }),
    new MeshPhysicalNodeMaterial({
      map: brickTex.map,
      normalMap: brickTex.normalMap,
      roughnessMap: brickTex.roughnessMap,
      roughness: 0.88,
      metalness: 0.05,
      diffuseRoughness: 0.82,
    }),
  ];
  emissiveMaterials.push(brickMats[0]);

  for (const m of financialMats) {
    enhanceBuildingWithParallaxInteriorAndAO(m, 0.85);
  }
  for (const m of victorianMats) {
    enhanceBuildingWithParallaxInteriorAndAO(m, 0.45);
  }
  for (const m of brickMats) {
    enhanceBuildingWithParallaxInteriorAndAO(m, 0.15);
  }

  const roofTex = loadRealPBRSet('roof', { repeatX: 2, repeatY: 2 });
  roofMat = new THREE.MeshStandardMaterial({
    map: roofTex.map,
    normalMap: roofTex.normalMap,
    roughnessMap: roofTex.roughnessMap,
    color: 0x6e737a,
    roughness: 0.9,
    metalness: 0.1,
  });

  graniteTex = loadRealPBRSet('granite', { repeatX: 2, repeatY: 1 });
  curbMat = new MeshPhysicalNodeMaterial({
    map: graniteTex.map,
    normalMap: graniteTex.normalMap,
    roughnessMap: graniteTex.roughnessMap,
    color: 0xd0d4d8,
    roughness: 0.78,
    metalness: 0.08,
    diffuseRoughness: 0.82,
  });
  enhanceMasonryWithMicroRelief(curbMat, 0.72);
  enhanceMasonryWithMicroRelief(brickMats[1], 0.42);

  const MARKET_ST_X = 2 * BLOCK_STRIDE;
  const fidiPalette = [0x8c9aa8, 0x768596, 0x9aa4ae, 0x86817a, 0x6f7f91];
  const beauxArtsPalette = [0xe8dcc8, 0xd8d9dc, 0xe2d4bc, 0xddc9ba, 0xd4cfc4];
  const victorianPalette = [0x8ea682, 0xc4948c, 0xc8a26a, 0x86a6bc, 0xc9a882, 0xa499b4, 0xded7c8];
  const awningPalette = [0x7c2020, 0x1c3a5e, 0x1b4d32, 0x8c441e, 0x2f2d2e, 0x6b2d44];

  const pushBoxBatch = (
    mat: CityPBRMaterial,
    w: number,
    h: number,
    d: number,
    px: number,
    py: number,
    pz: number,
    tileW = 14,
    tileH = 18
  ) => {
    const g = new THREE.BoxGeometry(w, h, d);
    // Scale UVs per face to real-world meters so every skyscraper floor is an authentic ~3.2m human story!
    const uv = g.attributes.uv as THREE.BufferAttribute;
    const faceDims: Array<[number, number]> = [
      [d, h], // +X
      [d, h], // -X
      [w, d], // +Y
      [w, d], // -Y
      [w, h], // +Z
      [w, h], // -Z
    ];
    for (let f = 0; f < 6; f++) {
      const repU = Math.max(1, Math.round(faceDims[f][0] / tileW));
      const repV = Math.max(1, Math.round(faceDims[f][1] / tileH));
      for (let v = 0; v < 4; v++) {
        const idx = f * 4 + v;
        uv.setXY(idx, uv.getX(idx) * repU, uv.getY(idx) * repV);
      }
    }
    g.translate(px, py, pz);
    let arr = buildingBatches.get(mat);
    if (!arr) {
      arr = [];
      buildingBatches.set(mat, arr);
    }
    arr.push(g);
  };

  // 4. Populate the 6×6 City Blocks with distinct SF districts
  for (let bx = GRID_MIN; bx < GRID_MAX; bx++) {
    for (let bz = GRID_MIN; bz < GRID_MAX; bz++) {
      const centerX = (bx + 0.5) * BLOCK_STRIDE;
      const centerZ = (bz + 0.5) * BLOCK_STRIDE;
      const blockSpan = BLOCK_STRIDE - ROAD_WIDTH - SIDEWALK_WIDTH * 2;

      // Raised San Francisco granite sidewalk curb perimeter around every city block!
      const curbSpan = BLOCK_STRIDE - ROAD_WIDTH - 0.3;
      const curbY = getTerrainHeight(centerX, centerZ) + 0.14;
      const curbThick = 0.55;
      const curbH = 0.34;
      const cN = new THREE.BoxGeometry(curbSpan, curbH, curbThick);
      cN.translate(centerX, curbY, centerZ - curbSpan * 0.5);
      const cS = new THREE.BoxGeometry(curbSpan, curbH, curbThick);
      cS.translate(centerX, curbY, centerZ + curbSpan * 0.5);
      const cW = new THREE.BoxGeometry(curbThick, curbH, curbSpan);
      cW.translate(centerX - curbSpan * 0.5, curbY, centerZ);
      const cE = new THREE.BoxGeometry(curbThick, curbH, curbSpan);
      cE.translate(centerX + curbSpan * 0.5, curbY, centerZ);
      capGeos.push(cN, cS, cW, cE);

      // Keep (bx=-1, bz=1) & (bx=1, bz=-2) as open San Francisco Parks (Union Sq / Yerba Buena)
      const isPark = (bx === -1 && bz === 1) || (bx === 1 && bz === -2);
      // Iconic Painted Ladies Victorian Row directly facing Union Square Park!
      const isPaintedLadiesBlock = bx === -1 && bz === 0;
      // Iconic Transamerica Pyramid block in Financial District
      const isPyramidBlock = bx === 1 && bz === -1;
      // Telegraph Hill Coit Tower block
      const isCoitBlock = bx === 0 && bz === -3;

      if (isPark) {
        collectParkBlock(
          parkGrassGeos,
          capGeos,
          parkWaterGeos,
          centerX,
          centerZ,
          blockSpan,
          treePositions,
          colliderGrid,
          rng
        );
        continue;
      }

      if (isPaintedLadiesBlock) {
        buildPaintedLadiesBlock(group, centerX, centerZ, blockSpan, colliders, emissiveMaterials);
        continue;
      }

      if (isPyramidBlock) {
        buildTransamericaPyramid(group, centerX, centerZ, blockSpan, colliders, emissiveMaterials, beaconCoords);
        continue;
      }

      if (isCoitBlock) {
        buildCoitTowerBlock(group, centerX, centerZ, blockSpan, colliders, treePositions, emissiveMaterials, rng);
        continue;
      }

      // District flavor
      const isFinancial = bx >= 1 && bz >= -1 && bz <= 1;
      const isWaterfront = bx === 2;

      // Subdivide each city block into 2x2 or 3x2 distinct buildings for rich SF skyline silhouettes
      const subX = isFinancial ? 2 : 3;
      const subZ = 2;
      const cellW = blockSpan / subX;
      const cellD = blockSpan / subZ;

      for (let sx = 0; sx < subX; sx++) {
        for (let sz = 0; sz < subZ; sz++) {
          const pad = 1.4;
          const bw = cellW - pad * 2;
          const bd = cellD - pad * 2;
          const x = centerX - blockSpan * 0.5 + (sx + 0.5) * cellW;
          const z = centerZ - blockSpan * 0.5 + (sz + 0.5) * cellD;

          const baseY = getTerrainHeight(x, z);
          let bh: number;
          let mat: CityPBRMaterial;

          if (isFinancial) {
            bh = 36 + rng() * 60;
            mat = financialMats[Math.floor(rng() * financialMats.length)];
          } else if (isWaterfront) {
            bh = 12 + rng() * 18;
            mat = brickMats[Math.floor(rng() * brickMats.length)];
          } else {
            bh = 11 + rng() * 19;
            mat =
              rng() > 0.25
                ? victorianMats[Math.floor(rng() * victorianMats.length)]
                : brickMats[Math.floor(rng() * brickMats.length)];
          }

          // Pass 2 Modular 3D SF Architecture within 180m of Market Street!
          const distToMarket = Math.abs(x - MARKET_ST_X);
          const isModularZone = distToMarket <= 180 && bz >= -2 && bz <= 1;

          // Street-facing outer walls of this block
          const faceE = sx === subX - 1;
          const faceW = sx === 0;
          const faceS = sz === subZ - 1;
          const faceN = sz === 0;
          const isMarketAdjacent = (bx === 1 && faceE) || (bx === 2 && faceW);

          if (isModularZone && (faceE || faceW || faceS || faceN)) {
            type ArchStyle = 'fidi' | 'beaux_arts' | 'victorian';
            let style: ArchStyle;
            if (isFinancial) {
              // Authentic Market Street architectural rhythm: alternating Beaux-Arts granite & sleek FiDi curtain-wall towers!
              style = ((bx + bz + sz) & 1) === 0 ? 'beaux_arts' : 'fidi';
            } else if (bx === 0) {
              // Nob Hill / Russian Hill: authentic SF Victorian bay windows & Beaux-Arts brick apartments
              style = (sx + sz + bx + bz) % 3 === 0 ? 'beaux_arts' : 'victorian';
            } else {
              // North Market St / Waterfront mid-rises: Beaux-Arts & Victorian bay mix
              style = (sx + sz) % 2 === 0 ? 'beaux_arts' : 'victorian';
            }

            const hasGroundStorefront =
              isMarketAdjacent || (isFinancial && (faceN || faceS)) || (bx === 2 && bz === -2 && faceW);

            const storyH = style === 'victorian' ? 4.2 : 4.0;
            const groundH = hasGroundStorefront ? 4.6 : 0;

            // Snap building height to clean architectural story counts (authentic 1968 SF skyline silhouette!)
            let dressedH: number;
            if (style === 'beaux_arts') {
              const stories = isFinancial ? 4 + ((Math.abs(bx * 7 + bz * 3 + sz) + sx) % 2) : 3;
              bh = groundH + stories * storyH;
              dressedH = bh;
            } else if (style === 'fidi') {
              const totalStories = 9 + Math.floor(rng() * 7);
              bh = groundH + totalStories * storyH;
              // Dress lower/mid 7 stories (32.6m) with 3D curtain-wall bays; upper stories form a sleek stepped skyscraper crown!
              dressedH = Math.min(bh, groundH + 7 * storyH);
            } else {
              const stories = 2 + (Math.abs(bx * 5 + bz * 2 + sx + sz) % 2);
              bh = groundH + stories * storyH;
              dressedH = bh;
            }

            // Dress high-impact street-facing walls along Market St corridor, intersections, Waterfront & Nob Hill!
            const dressE = faceE && (bx === 1 || bx === 0);
            const dressW = faceW && (bx === 2 || (bx === 1 && bz >= 0));
            const dressN = faceN && isMarketAdjacent;
            const dressS = faceS && (isMarketAdjacent || (bx === 2 && bz === -2 && faceW));

            const anyDressed = dressE || dressW || dressN || dressS;

            if (anyDressed) {
              const buildingTint =
                style === 'fidi'
                  ? fidiPalette[Math.abs(bx * 5 + bz * 3 + sx + sz) % fidiPalette.length]
                  : style === 'beaux_arts'
                    ? beauxArtsPalette[Math.abs(bx * 3 + bz * 7 + sx + sz) % beauxArtsPalette.length]
                    : victorianPalette[Math.abs(bx * 7 + bz * 11 + sx * 3 + sz) % victorianPalette.length];

              // Inset structural backing core strictly behind -1.50m storefront rooms & -0.85m window recesses (ZERO z-fighting!)
              const sfInset = 1.68;
              const bayInset = 1.02;
              const inE = dressE ? (hasGroundStorefront ? sfInset : bayInset) : 0;
              const inW = dressW ? (hasGroundStorefront ? sfInset : bayInset) : 0;
              const inN = dressN ? (hasGroundStorefront ? sfInset : bayInset) : 0;
              const inS = dressS ? (hasGroundStorefront ? sfInset : bayInset) : 0;

              const coreMinX = x - bw * 0.5 + inW;
              const coreMaxX = x + bw * 0.5 - inE;
              const coreMinZ = z - bd * 0.5 + inN;
              const coreMaxZ = z + bd * 0.5 - inS;
              const coreW = Math.max(4.0, coreMaxX - coreMinX);
              const coreD = Math.max(4.0, coreMaxZ - coreMinZ);
              const coreCX = (coreMinX + coreMaxX) * 0.5;
              const coreCZ = (coreMinZ + coreMaxZ) * 0.5;

              const tileW = isFinancial ? 18 : 13;
              const tileH = isFinancial ? 32 : 17;
              pushBoxBatch(mat, coreW, dressedH, coreD, coreCX, baseY + dressedH * 0.5, coreCZ, tileW, tileH);

              // Solid hillside foundation skirt at full footprint from baseY - 9m up to baseY + 0.04m (zero floating gaps!)
              const foundation = 9.0;
              const skirt = new THREE.BoxGeometry(bw + 0.12, foundation + 0.04, bd + 0.12);
              skirt.translate(x, baseY - foundation * 0.5 + 0.02, z);
              capGeos.push(skirt);

              // Airtight granite corner pilasters (1.76m square bridging outer building corner straight back into recessed core!)
              const pilW = isFinancial ? 1.76 : 1.32;
              for (const pxS of [-1, 1]) {
                for (const pzS of [-1, 1]) {
                  const pil = new THREE.BoxGeometry(pilW, dressedH + 0.4, pilW);
                  pil.translate(
                    x + pxS * (bw * 0.5 - pilW * 0.5),
                    baseY + dressedH * 0.5,
                    z + pzS * (bd * 0.5 - pilW * 0.5)
                  );
                  capGeos.push(pil);
                }
              }

              // Helper to tile modular ground storefronts & upper 3D architectural bays cleanly edge-to-edge between pilasters!
              const dressWall = (
                wcx: number,
                wcz: number,
                wallLen: number,
                yaw: number,
                wallHasStorefront: boolean,
                allowFireEscape: boolean
              ) => {
                const tx = Math.cos(yaw);
                const tz = -Math.sin(yaw);
                const nx = Math.sin(yaw);
                const nz = Math.cos(yaw);
                const usableW = Math.max(4.5, wallLen - pilW * 1.85);

                // Ground floor recessed 3D Market St storefronts (8.0m W × 4.6m H × -1.5m deep!)
                if (wallHasStorefront) {
                  const sCols = Math.max(1, Math.round(usableW / 8.0));
                  const sScaleX = usableW / (sCols * 8.0);
                  for (let c = 0; c < sCols; c++) {
                    const off = ((c + 0.5) / sCols - 0.5) * usableW;
                    const awningHex =
                      awningPalette[Math.abs(bx * 5 + bz * 3 + sx * 7 + sz * 2 + c) % awningPalette.length];
                    archPlacements.storefront.push({
                      x: wcx + tx * off,
                      y: baseY,
                      z: wcz + tz * off,
                      yaw,
                      sx: sScaleX,
                      sy: 1.0,
                      sz: 1.0,
                      colorHex: awningHex,
                    });
                  }
                }

                // Upper stories: FiDi curtain-wall bays / Beaux-Arts fluted granite bays / SF Victorian 3-sided bay windows!
                const yStart = wallHasStorefront ? baseY + 4.6 : baseY;
                const upperH = dressedH - (wallHasStorefront ? 4.6 : 0);
                if (upperH >= 3.0) {
                  const bCols = Math.max(1, Math.round(usableW / 6.0));
                  const bScaleX = usableW / (bCols * 6.0);
                  const rows = Math.max(1, Math.round(upperH / storyH));
                  const bScaleY = upperH / (rows * storyH);
                  const targetArr =
                    style === 'fidi'
                      ? archPlacements.fidi
                      : style === 'beaux_arts'
                        ? archPlacements.beauxArts
                        : archPlacements.victorian;

                  for (let r = 0; r < rows; r++) {
                    const rowY = yStart + r * (upperH / rows);
                    for (let c = 0; c < bCols; c++) {
                      const off = ((c + 0.5) / bCols - 0.5) * usableW;
                      targetArr.push({
                        x: wcx + tx * off,
                        y: rowY,
                        z: wcz + tz * off,
                        yaw,
                        sx: bScaleX,
                        sy: bScaleY,
                        sz: 1.0,
                        colorHex: buildingTint,
                      });
                    }
                  }

                  // Mount authentic wrought-iron SF fire escapes on select Beaux-Arts & Victorian mid-rise facades!
                  if (allowFireEscape && style !== 'fidi' && rows >= 2 && archPlacements.fireEscape.length < 14) {
                    const outDist = style === 'victorian' ? 0.96 : 0.42;
                    const feStack = Math.min(2, rows - 1);
                    for (let fr = 0; fr < feStack; fr++) {
                      archPlacements.fireEscape.push({
                        x: wcx + nx * outDist,
                        y: yStart + 0.65 + fr * 4.0,
                        z: wcz + nz * outDist,
                        yaw,
                        sx: 1.0,
                        sy: 1.0,
                        sz: 1.0,
                      });
                    }
                  }
                }
              };

              if (dressE) {
                dressWall(x + bw * 0.5, z, bd, Math.PI * 0.5, hasGroundStorefront, bx === 0 && bz >= -1 && bz <= 0);
              }
              if (dressW) {
                dressWall(x - bw * 0.5, z, bd, -Math.PI * 0.5, hasGroundStorefront, bx === 2 && bz === -2);
              }
              if (dressN) {
                dressWall(
                  x,
                  z - bd * 0.5,
                  bw,
                  Math.PI,
                  hasGroundStorefront,
                  style === 'beaux_arts' && bz === 0
                );
              }
              if (dressS) {
                dressWall(
                  x,
                  z + bd * 0.5,
                  bw,
                  0,
                  hasGroundStorefront,
                  style === 'beaux_arts' && bz === -1
                );
              }

              // Roof slab & projecting architectural crown cornice capping the 3D modular bay stack cleanly!
              const rGeo = new THREE.BoxGeometry(bw - 0.1, 0.45, bd - 0.1);
              rGeo.translate(x, baseY + dressedH + 0.22, z);
              roofGeos.push(rGeo);

              const capGeo = new THREE.BoxGeometry(bw + 0.78, 1.05, bd + 0.78);
              capGeo.translate(x, baseY + dressedH + 0.52, z);
              capGeos.push(capGeo);

              // Tall FiDi skyscraper stepped setback crown tower + rooftop spire/aviation beacon!
              if (bh > dressedH + 2.5) {
                const topW = bw * 0.72;
                const topD = bd * 0.72;
                const topH = bh - dressedH;
                pushBoxBatch(mat, topW, topH, topD, x, baseY + dressedH + topH * 0.5, z, tileW, tileH);
                const upperCap = new THREE.BoxGeometry(topW + 0.65, 0.85, topD + 0.65);
                upperCap.translate(x, baseY + bh + 0.42, z);
                capGeos.push(upperCap);
                const spire = new THREE.BoxGeometry(0.32, 7.5, 0.32);
                spire.translate(x, baseY + bh + 3.75, z);
                capGeos.push(spire);
                beaconCoords.push({ x, y: baseY + bh + 7.6, z });
              }

              // Mount real Poly Haven CC0 rooftop HVAC condenser units on low/mid-rise roofs & podium setbacks!
              if (dressedH <= 36 && archPlacements.aircon.length < 16 && (bx + bz + sx + sz) % 2 === 0) {
                const roofY = baseY + dressedH + 0.44;
                const acYaw = (sx + sz) % 2 === 0 ? 0 : Math.PI * 0.5;
                archPlacements.aircon.push({
                  x: x + (sx === 0 ? -bw * 0.22 : bw * 0.22),
                  y: roofY,
                  z: z - bd * 0.24,
                  yaw: acYaw,
                  sx: 1.5,
                  sy: 1.5,
                  sz: 1.5,
                });
                if (archPlacements.aircon.length < 16) {
                  archPlacements.aircon.push({
                    x: x + (sx === 0 ? -bw * 0.22 + 1.55 : bw * 0.22 - 1.55),
                    y: roofY,
                    z: z - bd * 0.24,
                    yaw: acYaw,
                    sx: 1.5,
                    sy: 1.5,
                    sz: 1.5,
                  });
                }
              }

              colliders.push({
                minX: x - bw * 0.5,
                maxX: x + bw * 0.5,
                minZ: z - bd * 0.5,
                maxZ: z + bd * 0.5,
                maxY: baseY + bh,
              });
              continue;
            }
          }

          // Distant perimeter blocks (>180m from Market Street): batched PBR + parallax box silhouettes
          const foundation = 9.0;
          const totalH = bh + foundation;
          const tileW = isFinancial ? 18 : 13;
          const tileH = isFinancial ? 32 : 17;
          pushBoxBatch(mat, bw, totalH, bd, x, baseY + bh * 0.5 - foundation * 0.5, z, tileW, tileH);

          // Grounded granite architectural base trim (merged into EON ashlar capGeos, -1 DC!)
          const plinthH = 1.25;
          const plinthGeo = new THREE.BoxGeometry(bw + 0.2, plinthH, bd + 0.2);
          plinthGeo.translate(x, baseY + 0.55, z);
          capGeos.push(plinthGeo);

          // Batched roof slab + rooftop mechanical bulkheads
          const rGeo = new THREE.BoxGeometry(bw - 0.2, 0.4, bd - 0.2);
          rGeo.translate(x, baseY + bh + 0.2, z);
          roofGeos.push(rGeo);
          if (rng() > 0.32) {
            const hvacW = 2.2 + rng() * 2.8;
            const hvacH = 1.4 + rng() * 1.8;
            const hvacD = 2.0 + rng() * 2.6;
            const hGeo = new THREE.BoxGeometry(hvacW, hvacH, hvacD);
            hGeo.translate(
              x + (rng() - 0.5) * (bw * 0.45),
              baseY + bh + hvacH * 0.5 + 0.2,
              z + (rng() - 0.5) * (bd * 0.45)
            );
            roofGeos.push(hGeo);
          }

          // Projecting cornice + corner pilasters (0 extra draw calls)
          const lobbyCornice = new THREE.BoxGeometry(bw + 0.65, 0.55, bd + 0.65);
          lobbyCornice.translate(x, baseY + 4.5, z);
          capGeos.push(lobbyCornice);

          const pilW = isFinancial ? 1.15 : 0.72;
          for (const pxS of [-1, 1]) {
            for (const pzS of [-1, 1]) {
              const pil = new THREE.BoxGeometry(pilW, bh + 0.6, pilW);
              pil.translate(
                x + pxS * (bw * 0.5 - pilW * 0.25),
                baseY + bh * 0.5,
                z + pzS * (bd * 0.5 - pilW * 0.25)
              );
              capGeos.push(pil);
            }
          }

          if (isFinancial && bh > 44) {
            const topW = bw * 0.62;
            const topD = bd * 0.62;
            const topH = 8 + rng() * 14;
            pushBoxBatch(mat, topW, topH, topD, x, baseY + bh + topH * 0.5, z, tileW, tileH);
            const crownCap = new THREE.BoxGeometry(bw + 0.8, 0.9, bd + 0.8);
            crownCap.translate(x, baseY + bh + 0.45, z);
            capGeos.push(crownCap);
            const spire = new THREE.BoxGeometry(0.32, 7.5, 0.32);
            spire.translate(x, baseY + bh + topH + 3.75, z);
            capGeos.push(spire);
            beaconCoords.push({ x, y: baseY + bh + topH + 7.6, z });
          } else {
            const capGeo = new THREE.BoxGeometry(bw + 0.75, 1.05, bd + 0.75);
            capGeo.translate(x, baseY + bh + 0.52, z);
            capGeos.push(capGeo);
          }

          colliders.push({
            minX: x - bw * 0.5,
            maxX: x + bw * 0.5,
            minZ: z - bd * 0.5,
            maxZ: z + bd * 0.5,
            maxY: baseY + bh,
          });
        }
      }

      // Add corner street trees on sidewalks
      for (const cxOff of [-1, 1]) {
        for (const czOff of [-1, 1]) {
          if (rng() > 0.52) {
            const tx = centerX + cxOff * (blockSpan * 0.5 + 1.4);
            const tz = centerZ + czOff * (blockSpan * 0.5 + 1.4);
            treePositions.push({ x: tx, y: getTerrainHeight(tx, tz), z: tz, scale: 0.8 + rng() * 0.4 });
          }
        }
      }
    }
  }
  };

  const stageMergeAndStreamArch = () => {
  // Merge both SF parks (Union Sq + Yerba Buena) into 3 shared meshes instead of 6 (-3 DC!)
  if (parkGrassGeos.length > 0) {
    const mergedGrass = mergeGeometries(parkGrassGeos, false);
    if (mergedGrass) {
      const grassTex = loadRealPBRSet('grass', { repeatX: 8, repeatY: 8 });
      const grassMat = new THREE.MeshStandardMaterial({
        map: grassTex.map,
        normalMap: grassTex.normalMap,
        roughnessMap: grassTex.roughnessMap,
        roughness: 0.94,
        metalness: 0.0,
      });
      const m = new THREE.Mesh(mergedGrass, grassMat);
      m.receiveShadow = true;
      group.add(m);
    }
    parkGrassGeos.forEach((g) => g.dispose());
  }
  if (parkWaterGeos.length > 0) {
    const mergedWater = mergeGeometries(parkWaterGeos, false);
    if (mergedWater) {
      group.add(
        new THREE.Mesh(
          mergedWater,
          new THREE.MeshStandardMaterial({ color: 0x257c94, roughness: 0.12, metalness: 0.2 })
        )
      );
    }
    parkWaterGeos.forEach((g) => g.dispose());
  }

  // Merge each architectural material batch into a single draw call (main building shells keep castShadow = true!)
  for (const [mat, geos] of buildingBatches.entries()) {
    const merged = mergeGeometries(geos, false);
    if (merged) {
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    }
    geos.forEach((g) => g.dispose());
  }
  if (roofGeos.length > 0) {
    const mergedRoofs = mergeGeometries(roofGeos, false);
    if (mergedRoofs) {
      const m = new THREE.Mesh(mergedRoofs, roofMat);
      m.receiveShadow = true;
      group.add(m);
    }
    roofGeos.forEach((g) => g.dispose());
  }
  if (capGeos.length > 0) {
    // Normalize every BoxGeometry in capGeos to world-space meter UVs so tall corner pilasters & curbs show crisp 1024px granite stonework!
    for (const g of capGeos) {
      g.computeBoundingBox();
      const bb = g.boundingBox;
      const uv = g.attributes.uv as THREE.BufferAttribute | undefined;
      if (bb && uv && uv.count === 24) {
        const w = Math.max(0.2, bb.max.x - bb.min.x);
        const h = Math.max(0.2, bb.max.y - bb.min.y);
        const d = Math.max(0.2, bb.max.z - bb.min.z);
        const dims: Array<[number, number]> = [
          [d, h],
          [d, h],
          [w, d],
          [w, d],
          [w, h],
          [w, h],
        ];
        for (let f = 0; f < 6; f++) {
          const repU = Math.max(0.25, dims[f][0] / 3.8);
          const repV = Math.max(0.25, dims[f][1] / 3.8);
          for (let v = 0; v < 4; v++) {
            const idx = f * 4 + v;
            uv.setXY(idx, uv.getX(idx) * repU, uv.getY(idx) * repV);
          }
        }
      }
    }
    const mergedCaps = mergeGeometries(capGeos, false);
    if (mergedCaps) {
      const m = new THREE.Mesh(mergedCaps, curbMat);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    }
    capGeos.forEach((g) => g.dispose());
  }
  if (beaconCoords.length > 0) {
    const beaconGeo = new THREE.SphereGeometry(0.45, 8, 6);
    const beaconMat = new THREE.MeshStandardMaterial({
      color: 0xff2222,
      emissive: new THREE.Color(0xff1e1e),
      emissiveIntensity: 1.6,
      roughness: 0.2,
    });
    streetLampMaterials.push(beaconMat);
    const beaconInst = new THREE.InstancedMesh(beaconGeo, beaconMat, beaconCoords.length);
    const bDummy = new THREE.Object3D();
    beaconCoords.forEach((b, i) => {
      bDummy.position.set(b.x, b.y, b.z);
      bDummy.updateMatrix();
      beaconInst.setMatrixAt(i, bDummy.matrix);
    });
    group.add(beaconInst);
  }

  // 4b. Stream Pass 2 Modular 3D San Francisco Architectural GLB Kits (14 instanced draw calls max citywide!)
  streamModularSFArchitecture(
    group,
    archPlacements,
    emissiveMaterials,
    graniteTex,
    plasterTex,
    detailRegistry
  );
  };

  const stageLandmarksAndTrees = () => {
  // 5. Embarcadero Seawall, Waterfront Pier, Guard Bollards & Ferry Clocktower Silhouette
  buildEmbarcaderoWaterfront(group, colliders, colliderGrid, emissiveMaterials);

  // 6. Golden Gate Bridge Iconic Landmark across the Northern Bay!
  buildGoldenGateLandmark(group, streetLampMaterials);

  // 7. Stunt Ramps (Midtown Madness signature — solid back/side walls enforced by Terrain.resolveRampSolidWalls!)
  buildStuntRamps(group);

  // 8. Instanced Wind-Animated Trees (GPU vertex wind sway + solid trunk cylinder colliders!)
  buildInstancedTrees(group, treePositions, foliageUniforms, castIronGeos, colliderGrid);

  // 9. Street Lamps, Full-PBR Parking Meters, SF Teak Park Benches & Bike-Share Docks (all knockable breakaway props!)
  buildStreetLamps(group, streetLampMaterials, detailRegistry, breakawayGroups);
  };

  const stageSignalsAndProps = () => {
  // 9b. San Francisco Cantilevered Traffic Signals & Speed Limit Signs (all knockable breakaway props!)
  buildSFStreetInfrastructure(group, streetLampMaterials, breakawayGroups);

  // 9c. Flush consolidated static cast-iron street hardware (manholes + storm grates + tree grates = 1 DC!)
  if (castIronGeos.length > 0) {
    const mergedIron = mergeGeometries(castIronGeos, false);
    if (mergedIron) {
      const ironMat = new THREE.MeshStandardMaterial({
        color: 0x262a30,
        roughness: 0.44,
        metalness: 0.76,
        envMapIntensity: 1.12,
      });
      const ironMesh = new THREE.Mesh(mergedIron, ironMat);
      ironMesh.castShadow = false;
      ironMesh.receiveShadow = true;
      group.add(ironMesh);
    }
    castIronGeos.forEach((g) => g.dispose());
  }

  // 10. Perimeter guardrails + Muni Glass Shelters + Static Parked Cars (all solid colliders) + Breakaway Bus Signs & Trash Cans
  buildPerimeterWalls(group, colliders, colliderGrid, detailRegistry, breakawayGroups);

  // 11. Index all static box colliders (buildings, landmarks, barriers, shelters, parked cars) into O(1) SpatialColliderGrid!
  for (let i = 0; i < colliders.length; i++) {
    colliderGrid.addBox(colliders[i]);
  }
  };

  const result: CityBuildResult = {
    group,
    colliders,
    colliderGrid,
    breakawayGroups,
    roadMaterials,
    emissiveMaterials,
    streetLampMaterials,
    foliageUniforms,
    setDetailTier: (tier: CityDetailTier) => detailRegistry.applyTier(tier),
  };

  return {
    result,
    stages: [
      { pct: 12, label: 'Sculpting San Francisco Hills & Asphalt', run: stageTerrainAndRoads },
      { pct: 34, label: 'Raising Downtown Skyline & Market St', run: stageBuildingsAndBlocks },
      { pct: 58, label: 'Batching 3D Beaux-Arts & FiDi Towers', run: stageMergeAndStreamArch },
      { pct: 76, label: 'Building Golden Gate, Bayfront & Trees', run: stageLandmarksAndTrees },
      { pct: 92, label: 'Dressing Signals, Shelters & Street Props', run: stageSignalsAndProps },
    ],
  };
}

interface ArchPlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  sz: number;
  colorHex?: number;
}

interface ModularArchPlacements {
  fidi: ArchPlacement[];
  beauxArts: ArchPlacement[];
  victorian: ArchPlacement[];
  storefront: ArchPlacement[];
  fireEscape: ArchPlacement[];
  aircon: ArchPlacement[];
}

function mergeArchPartsWithVertexColors(
  entries: Array<{ part: MaterialBucketPart | undefined; colorHex: number }>
): THREE.BufferGeometry | null {
  const geos: THREE.BufferGeometry[] = [];
  const tmpCol = new THREE.Color();
  for (const { part, colorHex } of entries) {
    if (!part) continue;
    const raw = part.geometry;
    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    for (const attr of Object.keys(g.attributes)) {
      if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
        g.deleteAttribute(attr);
      }
    }
    tmpCol.setHex(colorHex);
    const count = g.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geos.push(g);
  }
  if (geos.length === 0) return null;
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  return merged;
}

function createArchInstancedMesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  placements: ArchPlacement[],
  opts: { tint?: boolean; castShadow?: boolean; receiveShadow?: boolean } = {}
): THREE.InstancedMesh {
  const inst = new THREE.InstancedMesh(geo, mat, placements.length);
  // Facade trim/bay overlays sit on shadow-casting solid building shells: skip shadow-pass vertices (~75% CSM savings)!
  inst.castShadow = opts.castShadow ?? false;
  inst.receiveShadow = opts.receiveShadow ?? true;
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();

  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, p.yaw, 0);
    dummy.scale.set(p.sx, p.sy, p.sz);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    if (opts.tint && p.colorHex !== undefined) {
      col.setHex(p.colorHex);
      inst.setColorAt(i, col);
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();
  return inst;
}

/**
 * Streams all 6 Pass 2 Meshopt-optimized 3D San Francisco architectural GLB kits asynchronously
 * and binds real Poly Haven CC0 PBR maps, r187 EON rough diffuse, and TSL 3D parallax glass.
 */
function streamModularSFArchitecture(
  group: THREE.Group,
  placements: ModularArchPlacements,
  emissiveMaterials: CityPBRMaterial[],
  graniteTex: { map: THREE.Texture; normalMap?: THREE.Texture; roughnessMap?: THREE.Texture },
  plasterTex: { map: THREE.Texture; normalMap?: THREE.Texture; roughnessMap?: THREE.Texture },
  detailRegistry: CityDetailRegistry
): void {
  // 1. Financial District Curtain-Wall Bays (2 DC: anodized mullion+spandrel metal & TSL parallax glass!)
  if (placements.fidi.length > 0) {
    loadModularArchKit('arch/sf_fidi_curtain_bay.glb')
      .then((kit) => {
        const frameGeo = mergeArchPartsWithVertexColors([
          { part: kit.byMaterial.get('fidi_mullion_metal'), colorHex: 0x3b4450 },
          { part: kit.byMaterial.get('fidi_spandrel_panel'), colorHex: 0xc8d2dc },
        ]);
        if (frameGeo) {
          const frameMat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            vertexColors: true,
            roughness: 0.3,
            metalness: 0.72,
            envMapIntensity: 1.4,
          });
          group.add(createArchInstancedMesh(frameGeo, frameMat, placements.fidi, { tint: true }));
        }

        const glassPart = kit.byMaterial.get('fidi_curtain_glass');
        if (glassPart) {
          const glassMat = new MeshStandardNodeMaterial({
            color: 0x203040,
            emissive: new THREE.Color(0xffd28c),
            emissiveIntensity: 0.35,
            roughness: 0.1,
            metalness: 0.42,
            envMapIntensity: 1.85,
          });
          enhanceModularGlassWithParallax(glassMat, 'fidi');
          emissiveMaterials.push(glassMat);
          group.add(
            createArchInstancedMesh(glassPart.geometry, glassMat, placements.fidi, {
              castShadow: false,
              receiveShadow: true,
            })
          );
        }
      })
      .catch(() => {});
  }

  // 2. Historic SF Beaux-Arts / Art Deco Granite Bays (2 DC: vertex-colored EON granite+trim+dark sashes & TSL parallax glass!)
  if (placements.beauxArts.length > 0) {
    loadModularArchKit('arch/sf_beaux_arts_bay.glb')
      .then((kit) => {
        const stoneGeo = mergeArchPartsWithVertexColors([
          { part: kit.byMaterial.get('granite_ashlar'), colorHex: 0xe4ddd2 },
          { part: kit.byMaterial.get('granite_trim'), colorHex: 0xffffff },
          { part: kit.byMaterial.get('window_frame_dark'), colorHex: 0x221d1a },
        ]);
        if (stoneGeo) {
          const stoneMat = new MeshPhysicalNodeMaterial({
            map: graniteTex.map,
            normalMap: graniteTex.normalMap,
            roughnessMap: graniteTex.roughnessMap,
            color: 0xffffff,
            vertexColors: true,
            roughness: 0.84,
            metalness: 0.06,
            diffuseRoughness: 0.84,
            envMapIntensity: 0.9,
          });
          enhanceMasonryWithMicroRelief(stoneMat, 0.55);
          group.add(createArchInstancedMesh(stoneGeo, stoneMat, placements.beauxArts, { tint: true }));
        }

        const glassPart = kit.byMaterial.get('window_glass');
        if (glassPart) {
          const glassMat = new MeshStandardNodeMaterial({
            color: 0x1c2834,
            emissive: new THREE.Color(0xffd088),
            emissiveIntensity: 0.35,
            roughness: 0.12,
            metalness: 0.32,
            envMapIntensity: 1.65,
          });
          enhanceModularGlassWithParallax(glassMat, 'beaux_arts');
          emissiveMaterials.push(glassMat);
          group.add(
            createArchInstancedMesh(glassPart.geometry, glassMat, placements.beauxArts, {
              castShadow: false,
              receiveShadow: true,
            })
          );
        }
      })
      .catch(() => {});
  }

  // 3. Nob Hill / Russian Hill SF Victorian 3-Sided Bay Windows (3 DC: EON Painted Ladies clapboard, ivory trim, TSL parallax glass!)
  if (placements.victorian.length > 0) {
    loadModularArchKit('arch/sf_victorian_bay.glb')
      .then((kit) => {
        const showVic = detailRegistry.currentTier !== 'low';
        const bodyPart = kit.byMaterial.get('victorian_body');
        if (bodyPart) {
          const bodyMat = new MeshPhysicalNodeMaterial({
            map: plasterTex.map,
            normalMap: plasterTex.normalMap,
            roughnessMap: plasterTex.roughnessMap,
            color: 0xffffff,
            roughness: 0.84,
            metalness: 0.02,
            diffuseRoughness: 0.8,
            envMapIntensity: 0.85,
          });
          const inst = createArchInstancedMesh(bodyPart.geometry, bodyMat, placements.victorian, { tint: true });
          inst.visible = showVic;
          detailRegistry.lowTierHideProps.push(inst);
          group.add(inst);
        }

        const trimPart = kit.byMaterial.get('victorian_trim');
        if (trimPart) {
          const trimMat = new MeshPhysicalNodeMaterial({
            color: 0xf2ede2,
            roughness: 0.72,
            metalness: 0.04,
            diffuseRoughness: 0.7,
            envMapIntensity: 0.9,
          });
          const inst = createArchInstancedMesh(trimPart.geometry, trimMat, placements.victorian);
          inst.visible = showVic;
          detailRegistry.lowTierHideProps.push(inst);
          group.add(inst);
        }

        const glassPart = kit.byMaterial.get('window_glass');
        if (glassPart) {
          const glassMat = new MeshStandardNodeMaterial({
            color: 0x1d2732,
            emissive: new THREE.Color(0xffcb7a),
            emissiveIntensity: 0.38,
            roughness: 0.12,
            metalness: 0.25,
            envMapIntensity: 1.5,
          });
          enhanceModularGlassWithParallax(glassMat, 'victorian');
          emissiveMaterials.push(glassMat);
          const inst = createArchInstancedMesh(glassPart.geometry, glassMat, placements.victorian, {
            castShadow: false,
            receiveShadow: true,
          });
          inst.visible = showVic;
          detailRegistry.lowTierHideProps.push(inst);
          group.add(inst);
        }
      })
      .catch(() => {});
  }

  // 4. Market Street Recessed 3D Storefronts (4 DC: vertex-colored stone+bronze+brass surround, tinted canvas awnings, physical -1.5m lit interior, reflective plate glass!)
  if (placements.storefront.length > 0) {
    loadModularArchKit('arch/sf_market_storefront.glb')
      .then((kit) => {
        const facadeGeo = mergeArchPartsWithVertexColors([
          { part: kit.byMaterial.get('storefront_stone'), colorHex: 0xd0cac0 },
          { part: kit.byMaterial.get('storefront_bronze'), colorHex: 0x261d17 },
          { part: kit.byMaterial.get('storefront_brass'), colorHex: 0xf0c65c },
        ]);
        if (facadeGeo) {
          const facadeMat = new MeshPhysicalNodeMaterial({
            color: 0xffffff,
            vertexColors: true,
            roughness: 0.44,
            metalness: 0.38,
            diffuseRoughness: 0.62,
            envMapIntensity: 1.25,
          });
          enhanceMasonryWithMicroRelief(facadeMat, 0.5);
          group.add(createArchInstancedMesh(facadeGeo, facadeMat, placements.storefront));
        }

        const awningPart = kit.byMaterial.get('storefront_awning');
        if (awningPart) {
          const awningMat = new MeshPhysicalNodeMaterial({
            color: 0xffffff,
            roughness: 0.9,
            metalness: 0.0,
            diffuseRoughness: 0.86,
            envMapIntensity: 0.65,
          });
          group.add(createArchInstancedMesh(awningPart.geometry, awningMat, placements.storefront, { tint: true }));
        }

        const interiorPart = kit.byMaterial.get('storefront_interior');
        if (interiorPart) {
          const interiorMat = new THREE.MeshStandardMaterial({
            color: 0xd8b282,
            emissive: new THREE.Color(0xffc978),
            emissiveIntensity: 0.48,
            roughness: 0.82,
            metalness: 0.04,
          });
          emissiveMaterials.push(interiorMat);
          group.add(
            createArchInstancedMesh(interiorPart.geometry, interiorMat, placements.storefront, {
              castShadow: false,
              receiveShadow: true,
            })
          );
        }

        const glassPart = kit.byMaterial.get('storefront_glass');
        if (glassPart) {
          const glassMat = new THREE.MeshStandardMaterial({
            color: 0xc2ddf0,
            transparent: true,
            opacity: 0.3,
            depthWrite: false,
            roughness: 0.06,
            metalness: 0.08,
            envMapIntensity: 1.55,
          });
          group.add(
            createArchInstancedMesh(glassPart.geometry, glassMat, placements.storefront, {
              castShadow: false,
              receiveShadow: false,
            })
          );
        }
      })
      .catch(() => {});
  }

  // 5. Poly Haven CC0 Wrought-Iron San Francisco Fire Escapes (2 DC w/ embedded PBR maps!)
  if (placements.fireEscape.length > 0) {
    loadModularArchKit('arch/sf_fire_escape_unit.glb')
      .then((kit) => {
        const showDecor =
          detailRegistry.currentTier === 'ultra' || detailRegistry.currentTier === 'high';
        for (const part of kit.parts) {
          part.material.envMapIntensity = 1.1;
          const inst = createArchInstancedMesh(part.geometry, part.material, placements.fireEscape);
          inst.visible = showDecor;
          detailRegistry.fireEscapes.push(inst);
          group.add(inst);
        }
      })
      .catch(() => {});
  }

  // 6. Poly Haven CC0 Rooftop Exterior HVAC Condenser Units (1 DC w/ embedded PBR maps!)
  if (placements.aircon.length > 0) {
    loadModularArchKit('arch/sf_aircon_unit.glb')
      .then((kit) => {
        const mainPart = kit.byMaterial.get('exterior_aircon_unit_01') ?? kit.parts[0];
        if (mainPart) {
          mainPart.material.envMapIntensity = 1.05;
          const inst = createArchInstancedMesh(mainPart.geometry, mainPart.material, placements.aircon);
          inst.visible =
            detailRegistry.currentTier === 'ultra' || detailRegistry.currentTier === 'high';
          detailRegistry.aircons.push(inst);
          group.add(inst);
        }
      })
      .catch(() => {});
  }
}

function collectParkBlock(
  grassGeos: THREE.BufferGeometry[],
  plazaGeos: THREE.BufferGeometry[],
  waterGeos: THREE.BufferGeometry[],
  cx: number,
  cz: number,
  span: number,
  trees: Array<{ x: number; y: number; z: number; scale: number }>,
  colliderGrid: SpatialColliderGrid,
  rng: () => number
): void {
  const geo = new THREE.PlaneGeometry(span + 4, span + 4, 12, 12);
  geo.rotateX(-Math.PI / 2);
  conformPlaneToTerrain(geo, cx, cz, 0.08);
  geo.translate(cx, 0, cz);
  grassGeos.push(geo);

  // Central plaza stone ring & fountain (merged into EON ashlar capGeos, -1 DC + solid cylinder collider!)
  const fy = getTerrainHeight(cx, cz);
  const plaza = new THREE.CylinderGeometry(9, 9.6, 0.5, 20);
  plaza.translate(cx, fy + 0.25, cz);
  plazaGeos.push(plaza);

  const waterPool = new THREE.CylinderGeometry(5.5, 5.5, 0.65, 20);
  waterPool.translate(cx, fy + 0.45, cz);
  waterGeos.push(waterPool);

  colliderGrid.addCylinder({
    x: cx,
    z: cz,
    radius: 5.8,
    minY: fy - 1,
    maxY: fy + 4.5,
    tag: 'landmark',
  });

  for (let i = 0; i < 14; i++) {
    const angle = (i / 14) * Math.PI * 2 + rng() * 0.2;
    const rad = 14 + rng() * (span * 0.3);
    const tx = cx + Math.cos(angle) * rad;
    const tz = cz + Math.sin(angle) * rad;
    trees.push({ x: tx, y: getTerrainHeight(tx, tz), z: tz, scale: 0.9 + rng() * 0.55 });
  }
}

function buildTransamericaPyramid(
  group: THREE.Group,
  cx: number,
  cz: number,
  span: number,
  colliders: BuildingCollider[],
  emissiveMaterials: CityPBRMaterial[],
  beaconCoords: Array<{ x: number; y: number; z: number }>
): void {
  const baseY = getTerrainHeight(cx, cz);
  const pyramid = createTransamericaPyramid(span, emissiveMaterials);
  pyramid.position.set(cx, baseY, cz);
  group.add(pyramid);

  // Share aviation spire beacon with batched beaconInst (-1 DC!)
  beaconCoords.push({ x: cx, y: baseY + 163, z: cz });

  const half = span * 0.34;
  colliders.push({
    minX: cx - half,
    maxX: cx + half,
    minZ: cz - half,
    maxZ: cz + half,
    maxY: baseY + 162,
    tag: 'landmark',
  });
}

function buildCoitTowerBlock(
  group: THREE.Group,
  cx: number,
  cz: number,
  span: number,
  colliders: BuildingCollider[],
  trees: Array<{ x: number; y: number; z: number; scale: number }>,
  emissiveMaterials: CityPBRMaterial[],
  rng: () => number
): void {
  const baseY = getTerrainHeight(cx, cz);
  const coit = createCoitTower(emissiveMaterials);
  coit.position.set(cx, baseY, cz);
  group.add(coit);

  colliders.push({
    minX: cx - 11,
    maxX: cx + 11,
    minZ: cz - 11,
    maxZ: cz + 11,
    maxY: baseY + 67,
    tag: 'landmark',
  });

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const tx = cx + Math.cos(a) * (span * 0.36);
    const tz = cz + Math.sin(a) * (span * 0.36);
    trees.push({ x: tx, y: getTerrainHeight(tx, tz), z: tz, scale: 0.95 + rng() * 0.45 });
  }
}

function buildEmbarcaderoWaterfront(
  group: THREE.Group,
  colliders: BuildingCollider[],
  colliderGrid: SpatialColliderGrid,
  emissiveMaterials: CityPBRMaterial[]
): void {
  const seawallMat = new THREE.MeshStandardMaterial({ color: 0x7d8288, roughness: 0.88 });
  const length = CITY_MAX - CITY_MIN + 80;
  const waterfrontGroup = new THREE.Group();

  // Concrete seawall edge along Embarcadero (low enough to jump into the Bay!)
  const seawall = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.6, length), seawallMat);
  seawall.position.set(BAY_SHORELINE_X - 1.2, -1.4, 0);
  waterfrontGroup.add(seawall);

  // Wooden Piers jutting into SF Bay + cast-iron mooring bollards along pier sides (East ends stay open for Bay jumps!)
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b5340, roughness: 0.9 });
  const bollardMat = new THREE.MeshStandardMaterial({ color: 0x262b31, roughness: 0.48, metalness: 0.72 });
  for (const pz of [-170, 0, 170]) {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(44, 1.2, 24), woodMat);
    pier.position.set(BAY_SHORELINE_X + 21, -0.35, pz);
    waterfrontGroup.add(pier);

    if (pz !== 0) {
      for (const sideZ of [-10.8, 10.8]) {
        for (const bxOff of [8, 22, 36]) {
          const bx = BAY_SHORELINE_X + bxOff;
          const bz = pz + sideZ;
          const bMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.95, 8), bollardMat);
          bMesh.position.set(bx, 0.7, bz);
          waterfrontGroup.add(bMesh);
          colliderGrid.addCylinder({
            x: bx,
            z: bz,
            radius: 0.4,
            minY: -1,
            maxY: 2.2,
            tag: 'bollard',
          });
        }
      }
    }
  }
  group.add(batchGroupByMaterial(waterfrontGroup));

  // Iconic Beaux-Arts Embarcadero Ferry Building (arched colonnade Grand Nave + stepped Seville Giralda clock tower + 4 glowing Roman clock faces!)
  // Mounted in its own named holder group so `upgradeFerryBuildingWithGLB()` can swap in a TRELLIS.2 GLB cleanly later.
  const ferryHolder = new THREE.Group();
  ferryHolder.name = 'sf_ferry_building_holder';
  ferryHolder.position.set(BAY_SHORELINE_X + 18, 0.25, 0);
  ferryHolder.add(createFerryBuilding(emissiveMaterials));
  group.add(ferryHolder);

  colliders.push({
    minX: BAY_SHORELINE_X + 10,
    maxX: BAY_SHORELINE_X + 26,
    minZ: -38,
    maxZ: 38,
    maxY: 74,
    tag: 'landmark',
  });
}

function buildPaintedLadiesBlock(
  group: THREE.Group,
  cx: number,
  cz: number,
  span: number,
  colliders: BuildingCollider[],
  emissiveMaterials: CityPBRMaterial[]
): void {
  // Authentic Alamo Square "Postcard Row" pastel palette (Sage, Dusty Rose, Butterscotch, Powder Blue, Warm Apricot, Soft Lavender)
  const palette: Array<[number, number, number]> = [
    [0x93a886, 0xf6f2e9, 0x4b5c42],
    [0xc79990, 0xf6f2e9, 0x74453f],
    [0xc8a36c, 0xf6f2e9, 0x6b4e2b],
    [0x8baac0, 0xf6f2e9, 0x3a5469],
    [0xc9a984, 0xf7f3eb, 0x634733],
    [0xa89db8, 0xf6f2e9, 0x504463],
  ];

  const count = 6;
  const houseW = 7.6;
  const startX = cx - ((count - 1) * houseW) * 0.5;
  const blockGroup = new THREE.Group();

  // Front row facing South (+Z) onto Union Square Park + Rear row facing North (-Z) onto the avenue
  for (const rowSign of [1, -1]) {
    const rz = cz + rowSign * (span * 0.5 - 8.8);
    for (let i = 0; i < count; i++) {
      const [wall, trim, accent] = palette[(i + (rowSign < 0 ? 3 : 0)) % palette.length];
      const hx = startX + i * houseW;
      const hy = getTerrainHeight(hx, rz);
      const house = createPaintedLadyVictorian(wall, trim, accent, emissiveMaterials, 7.0);
      house.position.set(hx, hy, rz);
      house.rotation.y = rowSign > 0 ? 0 : Math.PI;
      blockGroup.add(house);
    }

    colliders.push({
      minX: startX - 4.2,
      maxX: startX + (count - 1) * houseW + 4.2,
      minZ: rz - 7.5,
      maxZ: rz + 7.5,
      maxY: getTerrainHeight(cx, rz) + 16,
    });
  }
  group.add(batchGroupByMaterial(blockGroup));
}

function buildGoldenGateLandmark(
  group: THREE.Group,
  lampMaterials: CityPBRMaterial[]
): void {
  const bridgeGroup = createFullGoldenGateBridge(lampMaterials);
  // Framed across the Northern Bay cleanly below the top TARGET INTEGRITY HUD bar!
  bridgeGroup.position.set(232, -4, -640);
  bridgeGroup.scale.setScalar(0.84);
  bridgeGroup.rotation.y = -0.22;
  group.add(bridgeGroup);
}

function buildStuntRamps(group: THREE.Group): void {
  const rampMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    roughness: 0.65,
    metalness: 0.25,
  });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0xfef08a,
    emissive: new THREE.Color(0xf59e0b),
    emissiveIntensity: 0.45,
    roughness: 0.5,
  });

  const rampGroup = new THREE.Group();
  for (const r of STUNT_RAMPS) {
    // Wedge geometry
    const shape = new THREE.Shape();
    shape.moveTo(-r.length * 0.5, 0);
    shape.lineTo(r.length * 0.5, 0);
    shape.lineTo(r.length * 0.5, r.height);
    shape.closePath();

    const extrude = new THREE.ExtrudeGeometry(shape, {
      depth: r.width,
      bevelEnabled: false,
    });
    extrude.translate(0, 0, -r.width * 0.5);

    const rampMesh = new THREE.Mesh(extrude, rampMat);
    const baseY = getTerrainHeight(r.x, r.z);
    rampMesh.position.set(r.x, baseY, r.z);
    rampMesh.rotation.y = Math.atan2(-r.dirZ, r.dirX);
    rampGroup.add(rampMesh);

    // Bright hazard lip bar at jump edge
    const lip = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.35, r.width + 0.1), stripeMat);
    lip.position.set(r.length * 0.5 - 0.2, r.height - 0.1, 0);
    rampMesh.add(lip);
  }
  group.add(batchGroupByMaterial(rampGroup));
}

function buildInstancedTrees(
  group: THREE.Group,
  trees: Array<{ x: number; y: number; z: number; scale: number }>,
  foliageUniforms: Array<{ uTime: { value: number } }>,
  castIronGeos: THREE.BufferGeometry[],
  colliderGrid: SpatialColliderGrid
): void {
  if (trees.length === 0) return;

  // 1. Organic flared London Plane / Sycamore trunk + 6 angled primary/secondary boughs (Poly Haven bark_platanus PBR)
  const trunkParts: THREE.BufferGeometry[] = [];
  const mainTrunk = new THREE.CylinderGeometry(0.16, 0.34, 4.3, 8);
  mainTrunk.translate(0, 2.15, 0);
  trunkParts.push(mainTrunk);

  const boughConfigs: Array<[number, number, number, number]> = [
    [0.52, 0.0, 2.6, 2.9],
    [0.56, 1.15, 2.4, 3.1],
    [0.48, 2.25, 2.5, 2.85],
    [0.54, 3.35, 2.4, 3.2],
    [0.5, 4.5, 2.5, 3.0],
    [0.46, 5.55, 2.2, 3.35],
  ];
  for (const [tilt, yaw, len, startY] of boughConfigs) {
    const b = new THREE.CylinderGeometry(0.06, 0.13, len, 6);
    b.translate(0, len * 0.5, 0);
    b.rotateZ(tilt);
    b.rotateY(yaw);
    b.translate(0, startY, 0);
    trunkParts.push(b);
  }
  const trunkGeo = mergeGeometries(trunkParts, false)!;
  trunkParts.forEach((g) => g.dispose());

  const barkTex = loadRealPBRSet('bark', { repeatX: 1, repeatY: 3 });
  const trunkMat = new THREE.MeshStandardMaterial({
    map: barkTex.map,
    normalMap: barkTex.normalMap,
    roughnessMap: barkTex.roughnessMap,
    color: 0xc2b8ac,
    roughness: 0.92,
    metalness: 0.02,
  });

  // 2. SpeedTree-grade 14-Card Layered Foliage Canopy using real studio-scanned ambientCG LeafSet030 PBR + Transferred Spherical Normals!
  const leafCards: THREE.BufferGeometry[] = [];
  const cardCenters: Array<[number, number, number, number, number, number, number]> = [
    // Inner volumetric core cards
    [0.0, 5.45, 0.0, 3.55, 0.14, 0.0, 0.0],
    [0.0, 5.4, 0.0, 3.55, -0.14, Math.PI * 0.5, 0.0],
    [0.0, 5.55, 0.0, 3.4, 0.22, Math.PI * 0.25, 0.0],
    [0.0, 5.55, 0.0, 3.4, -0.22, -Math.PI * 0.25, 0.0],
    // Outer branching bough dome (6 radial sprays + 4 upper crown puffs)
    [1.15, 4.95, 0.25, 2.55, 0.36, 0.2, 0.15],
    [-1.12, 5.05, -0.2, 2.55, -0.34, 1.75, -0.15],
    [0.3, 4.88, 1.15, 2.55, 0.38, 0.95, 0.12],
    [-0.25, 4.98, -1.12, 2.55, -0.36, 2.5, -0.12],
    [0.85, 5.85, -0.82, 2.45, 0.28, -0.65, 0.1],
    [-0.85, 5.9, 0.82, 2.45, -0.28, 2.15, -0.1],
    [0.0, 6.45, 0.0, 2.65, 1.25, 0.4, 0.0],
    [0.0, 6.5, 0.0, 2.55, -1.25, 1.9, 0.0],
    [0.65, 6.15, 0.55, 2.25, 0.55, 1.1, 0.2],
    [-0.65, 6.15, -0.55, 2.25, -0.55, 2.65, -0.2],
  ];
  for (const [cx, cy, cz, sz, rx, ry, rz] of cardCenters) {
    const p = new THREE.PlaneGeometry(sz, sz);
    p.rotateX(rx);
    p.rotateY(ry);
    p.rotateZ(rz);
    p.translate(cx, cy, cz);
    leafCards.push(p);
  }
  const crownGeo = mergeGeometries(leafCards, false)!;
  leafCards.forEach((g) => g.dispose());

  // Transfer spherical canopy normals outward from (0, 5.0, 0) so light wraps smoothly across the 3D crown (zero flat card seams!)
  const cPos = crownGeo.attributes.position as THREE.BufferAttribute;
  const cNorm = crownGeo.attributes.normal as THREE.BufferAttribute;
  const tmpN = new THREE.Vector3();
  for (let i = 0; i < cPos.count; i++) {
    tmpN.set(cPos.getX(i), (cPos.getY(i) - 5.0) * 1.15 + 0.55, cPos.getZ(i)).normalize();
    cNorm.setXYZ(i, tmpN.x, tmpN.y, tmpN.z);
  }

  const uWindTime = uniform(0);
  foliageUniforms.push({ uTime: uWindTime });

  const foliageTex = loadRealPBRSet('foliage');
  const crownMat = new MeshStandardNodeMaterial({
    map: foliageTex.map,
    normalMap: foliageTex.normalMap,
    normalScale: new THREE.Vector2(0.45, 0.45),
    color: 0x6a804f,
    alphaTest: 0.44,
    side: THREE.DoubleSide,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.16,
  });

  // GPU Coastal Wind Sway + Canopy Interior AO Gradient via r187 TSL (physically accurate PBR leaf albedo under AgX!)
  const vCanopyHeight = varying(
    clamp(positionGeometry.y.sub(3.6).div(3.6), 0.0, 1.0),
    'vCanopyHeight'
  );

  crownMat.positionNode = Fn(() => {
    const sway = max(0.0, positionGeometry.y.sub(2.8).mul(0.085));
    // positionLocal already includes instanceMatrix translation in r187 TSL InstancedMesh
    const phase = positionLocal.x.mul(0.2).add(positionLocal.z.mul(0.17));
    const dx = sin(uWindTime.mul(1.85).add(phase)).mul(sway);
    const dz = cos(uWindTime.mul(1.45).add(phase.mul(1.3))).mul(sway).mul(0.7);
    return positionLocal.add(vec3(dx, 0.0, dz));
  })();

  crownMat.colorNode = Fn(() => {
    const baseCol = vec4(materialColor as any);
    // Physically-based leaf reflectance: deep shaded core -> rich sunlit olive-emerald crown
    const canopyShade = mix(vec3(0.32, 0.4, 0.26), vec3(0.68, 0.78, 0.5), vCanopyHeight);
    return vec4(baseCol.rgb.mul(canopyShade), baseCol.a);
  })();

  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
  const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, trees.length);
  trunkInst.castShadow = true;
  crownInst.castShadow = true;
  crownInst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  trees.forEach((t, i) => {
    dummy.position.set(t.x, t.y - 0.15, t.z);
    dummy.rotation.set(0, (i * 2.39996) % (Math.PI * 2), 0);
    const s = t.scale * (0.86 + (i % 4) * 0.075);
    dummy.scale.set(
      s * (0.94 + (i % 3) * 0.06),
      s * (0.95 + (i % 2) * 0.1),
      s * (0.94 + ((i + 1) % 3) * 0.06)
    );
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    crownInst.setMatrixAt(i, dummy.matrix);

    // Register solid cylindrical trunk collider for every tree (zero ghosting through trees!)
    colliderGrid.addCylinder({
      x: t.x,
      z: t.z,
      radius: Math.max(0.28, 0.36 * s),
      minY: t.y - 1.0,
      maxY: t.y + 5.2 * s,
      tag: 'tree',
    });

    // Flush cast-iron tree grate merged into consolidated castIronGeos (-1 DC!)
    const grate = new THREE.BoxGeometry(1.75, 0.05, 1.75);
    grate.translate(t.x, t.y + 0.04, t.z);
    castIronGeos.push(grate.index ? grate.toNonIndexed() : grate);
    if (grate.index) grate.dispose();

    // Rich organic SF olive-oak / cypress foliage tonal variation per tree
    color.setHSL(0.26 + ((i * 29) % 8) * 0.008, 0.34, 0.48 + ((i * 13) % 6) * 0.03);
    crownInst.setColorAt(i, color);
  });

  group.add(trunkInst, crownInst);
}

/**
 * Adds authentic San Francisco street-level infrastructure:
 * - Knockable breakaway cantilevered steel traffic signal gantries with glowing green/red lenses
 * - Knockable breakaway California MUTCD "SPEED LIMIT 35" signs
 * - Overhead Muni trolley catenary power wires spanning avenues
 */
function buildSFStreetInfrastructure(
  group: THREE.Group,
  lampMaterials: CityPBRMaterial[],
  breakawayGroups: CityBreakawayGroup[]
): void {
  const signalCoords: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  const wireVerts: number[] = [];

  for (let ix = GRID_MIN + 1; ix <= GRID_MAX - 1; ix++) {
    for (let iz = GRID_MIN + 1; iz <= GRID_MAX - 1; iz++) {
      const cx = ix * BLOCK_STRIDE;
      const cz = iz * BLOCK_STRIDE;
      if (cx >= BAY_SHORELINE_X - 8) continue;

      // Two opposite-corner traffic signal gantries per intersection
      const c1x = cx + HALF_ROAD + 1.1;
      const c1z = cz - HALF_ROAD - 1.1;
      signalCoords.push({ x: c1x, y: getTerrainHeight(c1x, c1z), z: c1z, yaw: Math.PI });

      const c2x = cx - HALF_ROAD - 1.1;
      const c2z = cz + HALF_ROAD + 1.1;
      signalCoords.push({ x: c2x, y: getTerrainHeight(c2x, c2z), z: c2z, yaw: 0 });

      // Overhead Muni trolley power wires running along North-South central avenues
      if (ix >= -1 && ix <= 2 && iz < GRID_MAX - 1) {
        const nz = (iz + 1) * BLOCK_STRIDE;
        const y0 = getTerrainHeight(cx, cz) + 6.8;
        const y1 = getTerrainHeight(cx, nz) + 6.8;
        for (const wOff of [-2.4, 2.4]) {
          wireVerts.push(cx + wOff, y0, cz, cx + wOff, y1, nz);
        }
        // Cross-span guy wire holding the trolley cable
        const midZ = (cz + nz) * 0.5;
        const ym = getTerrainHeight(cx, midZ) + 7.1;
        wireVerts.push(cx - HALF_ROAD - 1.2, ym + 0.4, midZ, cx + HALF_ROAD + 1.2, ym + 0.4, midZ);
      }
    }
  }

  // Batched Overhead Muni Wires (1 draw call total!)
  if (wireVerts.length > 0) {
    const wireGeo = new THREE.BufferGeometry();
    wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wireVerts, 3));
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x1a1e24,
      transparent: true,
      opacity: 0.72,
    });
    group.add(new THREE.LineSegments(wireGeo, wireMat));
  }

  if (signalCoords.length === 0) return;

  // Vertex-colored Cantilevered Steel Signal Mast + Hooded Housing + MUTCD Yellow Backplate Border (1 DC instead of 2!)
  const pushColoredGeo = (
    target: THREE.BufferGeometry[],
    raw: THREE.BufferGeometry,
    colorHex: number
  ) => {
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g !== raw) raw.dispose();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      const cnt = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(cnt * 2), 2));
    }
    const c = new THREE.Color(colorHex);
    const cnt = g.attributes.position.count;
    const cols = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt; i++) {
      cols[i * 3] = c.r;
      cols[i * 3 + 1] = c.g;
      cols[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    target.push(g);
  };

  const mastParts: THREE.BufferGeometry[] = [];
  const flange = new THREE.CylinderGeometry(0.28, 0.34, 0.38, 8);
  flange.translate(0, 0.19, 0);
  pushColoredGeo(mastParts, flange, 0x222931);

  const pole = new THREE.CylinderGeometry(0.14, 0.2, 6.7, 8);
  pole.translate(0, 3.35, 0);
  pushColoredGeo(mastParts, pole, 0x222931);

  const arm = new THREE.CylinderGeometry(0.08, 0.13, 6.4, 8);
  arm.rotateZ(Math.PI / 2);
  arm.translate(3.2, 6.32, 0);
  pushColoredGeo(mastParts, arm, 0x222931);

  const backplate = new THREE.BoxGeometry(0.66, 1.36, 0.08);
  backplate.translate(5.2, 5.75, 0);
  pushColoredGeo(mastParts, backplate, 0x1a2028);

  const housing = new THREE.BoxGeometry(0.46, 1.18, 0.44);
  housing.translate(5.2, 5.75, 0);
  pushColoredGeo(mastParts, housing, 0x222931);

  for (const vy of [5.42, 5.75, 6.08]) {
    const visorF = new THREE.CylinderGeometry(0.155, 0.155, 0.26, 8, 1, true, -Math.PI * 0.5, Math.PI);
    visorF.rotateX(Math.PI / 2);
    visorF.translate(5.2, vy + 0.04, 0.32);
    pushColoredGeo(mastParts, visorF, 0x1e242c);

    const visorB = new THREE.CylinderGeometry(0.155, 0.155, 0.26, 8, 1, true, -Math.PI * 0.5, Math.PI);
    visorB.rotateX(Math.PI / 2);
    visorB.rotateY(Math.PI);
    visorB.translate(5.2, vy + 0.04, -0.32);
    pushColoredGeo(mastParts, visorB, 0x1e242c);
  }

  // Authentic California MUTCD retroreflective yellow signal backplate border baked into mast mesh!
  const topBar = new THREE.BoxGeometry(0.74, 0.055, 0.1);
  topBar.translate(5.2, 5.75 + 0.68, 0);
  pushColoredGeo(mastParts, topBar, 0xeab308);
  const botBar = new THREE.BoxGeometry(0.74, 0.055, 0.1);
  botBar.translate(5.2, 5.75 - 0.68, 0);
  pushColoredGeo(mastParts, botBar, 0xeab308);
  const leftBar = new THREE.BoxGeometry(0.055, 1.42, 0.1);
  leftBar.translate(5.2 - 0.345, 5.75, 0);
  pushColoredGeo(mastParts, leftBar, 0xeab308);
  const rightBar = new THREE.BoxGeometry(0.055, 1.42, 0.1);
  rightBar.translate(5.2 + 0.345, 5.75, 0);
  pushColoredGeo(mastParts, rightBar, 0xeab308);

  const mastGeo = mergeGeometries(mastParts, false)!;
  mastParts.forEach((g) => g.dispose());

  const mastMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.46,
    metalness: 0.62,
    envMapIntensity: 1.15,
  });

  // Authentic San Francisco Overhead Green Reflective Street Name Blade ("MARKET ST")
  const bladeCanvas = document.createElement('canvas');
  bladeCanvas.width = 512;
  bladeCanvas.height = 128;
  const bctx = bladeCanvas.getContext('2d')!;
  bctx.fillStyle = '#0b5d3b';
  bctx.fillRect(0, 0, 512, 128);
  bctx.strokeStyle = '#f8fafc';
  bctx.lineWidth = 8;
  bctx.strokeRect(10, 10, 492, 108);
  bctx.fillStyle = '#ffffff';
  bctx.font = 'bold 62px system-ui, sans-serif';
  bctx.textAlign = 'center';
  bctx.textBaseline = 'middle';
  bctx.fillText('MARKET ST', 256, 66);
  const bladeTex = new THREE.CanvasTexture(bladeCanvas);
  bladeTex.colorSpace = THREE.SRGBColorSpace;
  bladeTex.anisotropy = 4;

  const bladeGeo = new THREE.BoxGeometry(2.35, 0.54, 0.08);
  bladeGeo.translate(2.55, 6.34, 0.12);
  const bladeMat = new THREE.MeshStandardMaterial({
    map: bladeTex,
    roughness: 0.34,
    metalness: 0.18,
    envMapIntensity: 0.9,
  });

  // Single-DC Dual-Sided Glowing Emerald Green + Crimson Red Signal Lenses via TSL `instanceColor.mul(materialEmissive)` (-1 DC!)
  const fLens = new THREE.CircleGeometry(0.132, 10);
  fLens.translate(5.2, 5.42, 0.235);
  const bLens = new THREE.CircleGeometry(0.132, 10);
  bLens.rotateY(Math.PI);
  bLens.translate(5.2, 5.42, -0.235);
  const lensGeo = mergeGeometries([fLens, bLens], false)!;
  fLens.dispose();
  bLens.dispose();

  const lensMat = new MeshStandardNodeMaterial({
    color: 0xffffff,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.9,
    roughness: 0.2,
  });
  lensMat.emissiveNode = instanceColor.mul(materialEmissive);
  lampMaterials.push(lensMat);

  const mastInst = new THREE.InstancedMesh(mastGeo, mastMat, signalCoords.length);
  const bladeInst = new THREE.InstancedMesh(bladeGeo, bladeMat, signalCoords.length);
  const lensInst = new THREE.InstancedMesh(lensGeo, lensMat, signalCoords.length);
  mastInst.frustumCulled = false;
  bladeInst.frustumCulled = false;
  lensInst.frustumCulled = false;

  const dummy = new THREE.Object3D();
  const greenCol = new THREE.Color(0x22c55e);
  const redCol = new THREE.Color(0xef4444);
  signalCoords.forEach((s, i) => {
    dummy.position.set(s.x, s.y, s.z);
    dummy.rotation.set(0, s.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    mastInst.setMatrixAt(i, dummy.matrix);
    bladeInst.setMatrixAt(i, dummy.matrix);

    // Even signals light bottom emerald green socket (5.42m); odd signals light top crimson red socket (+0.66m = 6.08m)!
    if (i % 2 === 1) {
      dummy.position.y = s.y + 0.66;
      dummy.updateMatrix();
    }
    lensInst.setMatrixAt(i, dummy.matrix);
    lensInst.setColorAt(i, i % 2 === 0 ? greenCol : redCol);
  });
  if (lensInst.instanceColor) lensInst.instanceColor.needsUpdate = true;

  group.add(mastInst, bladeInst, lensInst);

  breakawayGroups.push({
    kind: 'signal',
    radius: 0.48,
    massKg: 235,
    spots: signalCoords,
    bindings: [
      { mesh: mastInst },
      { mesh: bladeInst },
      { mesh: lensInst, offsetY: (idx) => (idx % 2 === 1 ? 0.66 : 0) },
    ],
  });

  // Authentic California MUTCD "SPEED LIMIT 35" Reflective Steel Street Signs (knockable board + U-post together!)
  const centralSignals = signalCoords.filter((s) => s.x >= -20 && s.x <= 210 && Math.abs(s.z) <= 170);
  if (centralSignals.length > 0) {
    const sc = document.createElement('canvas');
    sc.width = 256;
    sc.height = 320;
    const sctx = sc.getContext('2d')!;
    sctx.fillStyle = '#e8ecf0';
    sctx.fillRect(0, 0, 256, 320);
    sctx.strokeStyle = '#111827';
    sctx.lineWidth = 10;
    sctx.strokeRect(12, 12, 232, 296);
    sctx.fillStyle = '#111827';
    sctx.font = 'bold 42px system-ui, sans-serif';
    sctx.textAlign = 'center';
    sctx.fillText('SPEED', 128, 76);
    sctx.fillText('LIMIT', 128, 126);
    sctx.font = 'bold 124px system-ui, sans-serif';
    sctx.fillText('35', 128, 256);
    sctx.fillStyle = '#64748b';
    sctx.beginPath();
    sctx.arc(128, 26, 4.5, 0, Math.PI * 2);
    sctx.arc(128, 294, 4.5, 0, Math.PI * 2);
    sctx.fill();
    const signTex = new THREE.CanvasTexture(sc);
    signTex.colorSpace = THREE.SRGBColorSpace;
    signTex.anisotropy = 4;

    const signBoardGeo = new THREE.BoxGeometry(0.68, 0.86, 0.035);
    signBoardGeo.translate(0, 2.55, 0.03);
    const signFaceMat = new THREE.MeshStandardMaterial({
      map: signTex,
      roughness: 0.34,
      metalness: 0.14,
      envMapIntensity: 0.9,
    });
    const postGeo = new THREE.CylinderGeometry(0.045, 0.055, 3.1, 6);
    postGeo.translate(0, 1.55, 0);
    const postMat = new THREE.MeshStandardMaterial({
      color: 0x3a4048,
      roughness: 0.48,
      metalness: 0.72,
    });

    const signInst = new THREE.InstancedMesh(signBoardGeo, signFaceMat, centralSignals.length);
    const postInst = new THREE.InstancedMesh(postGeo, postMat, centralSignals.length);
    signInst.castShadow = false;
    postInst.castShadow = false;
    signInst.frustumCulled = false;
    postInst.frustumCulled = false;

    const signSpots: Array<{ x: number; y: number; z: number; yaw: number }> = [];
    centralSignals.forEach((s, i) => {
      const sx = s.x + (s.yaw === 0 ? -1.1 : 1.1);
      const sz = s.z + (s.yaw === 0 ? 1.4 : -1.4);
      const sy = getTerrainHeight(sx, sz);
      signSpots.push({ x: sx, y: sy, z: sz, yaw: s.yaw });
      dummy.position.set(sx, sy, sz);
      dummy.rotation.set(0, s.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      signInst.setMatrixAt(i, dummy.matrix);
      postInst.setMatrixAt(i, dummy.matrix);
    });
    group.add(signInst, postInst);

    breakawayGroups.push({
      kind: 'speed_sign',
      radius: 0.32,
      massKg: 28,
      spots: signSpots,
      bindings: [{ mesh: signInst }, { mesh: postInst }],
    });
  }
}

function buildStreetLamps(
  group: THREE.Group,
  lampMaterials: CityPBRMaterial[],
  detailRegistry: CityDetailRegistry,
  breakawayGroups: CityBreakawayGroup[]
): void {
  const positions: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
    for (let iz = GRID_MIN; iz <= GRID_MAX; iz++) {
      const cx = ix * BLOCK_STRIDE;
      const cz = iz * BLOCK_STRIDE;
      // Place two diagonal corner lamps per intersection, angled toward the avenue
      const corners: Array<[number, number, number]> = [
        [cx + HALF_ROAD + 1.4, cz + HALF_ROAD + 1.4, -Math.PI * 0.5],
        [cx - HALF_ROAD - 1.4, cz - HALF_ROAD - 1.4, Math.PI * 0.5],
      ];
      for (const [lx, lz, yaw] of corners) {
        if (lx < BAY_SHORELINE_X - 2) {
          positions.push({ x: lx, y: getTerrainHeight(lx, lz), z: lz, yaw });
        }
      }
    }
  }

  const poleGeo = new THREE.CylinderGeometry(0.14, 0.22, 7.6, 6);
  poleGeo.translate(0, 3.8, 0);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x26333d, roughness: 0.55, metalness: 0.7 });

  const globeGeo = new THREE.SphereGeometry(0.46, 8, 8);
  globeGeo.translate(0, 7.8, 0);
  const globeMat = new THREE.MeshStandardMaterial({
    color: 0xfff5d6,
    emissive: new THREE.Color(0xffbe6b),
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });
  lampMaterials.push(globeMat);

  // Soft warm sodium-vapor ground light-pool decals under every SF cobra-head streetlamp (dusk/night only — 0 daytime washout!)
  const poolCanvas = document.createElement('canvas');
  poolCanvas.width = 128;
  poolCanvas.height = 128;
  const pctx = poolCanvas.getContext('2d')!;
  const pg = pctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  pg.addColorStop(0, 'rgba(255, 198, 120, 0.24)');
  pg.addColorStop(0.38, 'rgba(255, 174, 88, 0.09)');
  pg.addColorStop(0.72, 'rgba(255, 150, 60, 0.02)');
  pg.addColorStop(1, 'rgba(255, 140, 50, 0)');
  pctx.fillStyle = pg;
  pctx.fillRect(0, 0, 128, 128);
  const poolTex = new THREE.CanvasTexture(poolCanvas);
  poolTex.colorSpace = THREE.SRGBColorSpace;
  const poolGeo = new THREE.PlaneGeometry(10.5, 10.5);
  poolGeo.rotateX(-Math.PI / 2);
  const poolMat = new THREE.MeshStandardMaterial({
    color: 0x000000,
    emissiveMap: poolTex,
    emissive: new THREE.Color(0xffbe72),
    emissiveIntensity: 0.0,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  poolMat.userData.nightOnlyPool = true;
  lampMaterials.push(poolMat);

  const poles = new THREE.InstancedMesh(poleGeo, poleMat, positions.length);
  const globes = new THREE.InstancedMesh(globeGeo, globeMat, positions.length);
  const pools = new THREE.InstancedMesh(poolGeo, poolMat, positions.length);
  poles.castShadow = true;

  const dummy = new THREE.Object3D();
  positions.forEach((p, i) => {
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, p.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    globes.setMatrixAt(i, dummy.matrix);

    // Offset pool slightly into the roadway beneath the overhanging cobra-head arm
    const armDirX = Math.sin(p.yaw);
    const armDirZ = Math.cos(p.yaw);
    const px = p.x + armDirX * 2.2;
    const pz = p.z + armDirZ * 2.2;
    dummy.position.set(px, getTerrainHeight(px, pz) + 0.045, pz);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    pools.setMatrixAt(i, dummy.matrix);
  });

  poles.frustumCulled = false;
  globes.frustumCulled = false;
  group.add(poles, globes, pools);

  const lampBreakaway: CityBreakawayGroup = {
    kind: 'lamp',
    radius: 0.42,
    massKg: 185,
    spots: positions,
    bindings: [{ mesh: poles }, { mesh: globes }],
  };
  breakawayGroups.push(lampBreakaway);

  // Async upgrade all 98 SF streetlamps to decimated full-PBR street-lamp.glb (2 DC, stays knockable!)
  loadSculptedGLB('street-lamp.glb')
    .then((gltf) => {
      const bodyParts = extractInstancedPropParts(gltf.scene, 8.2, {
        skipMatSubstr: ['polycarbonate', 'photocell'],
        rotateY: Math.PI,
        maxOpaqueBuckets: 1,
      });
      const lensGeo = extractMergedPropGeometry(gltf.scene, 8.2, {
        onlyMatSubstr: ['polycarbonate'],
        rotateY: Math.PI,
      });
      if (bodyParts.length === 0) return;

      const bodyMeshes = bodyParts.map((part) => {
        const inst = new THREE.InstancedMesh(part.geometry, part.material, positions.length);
        inst.castShadow = true;
        inst.receiveShadow = true;
        inst.frustumCulled = false;
        return inst;
      });
      const lensInst = lensGeo ? new THREE.InstancedMesh(lensGeo, globeMat, positions.length) : null;
      if (lensInst) lensInst.frustumCulled = false;

      positions.forEach((p, i) => {
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        for (const bm of bodyMeshes) bm.setMatrixAt(i, dummy.matrix);
        lensInst?.setMatrixAt(i, dummy.matrix);
      });
      for (const bm of bodyMeshes) {
        bm.instanceMatrix.needsUpdate = true;
        bm.computeBoundingSphere();
      }
      if (lensInst) {
        lensInst.instanceMatrix.needsUpdate = true;
        lensInst.computeBoundingSphere();
      }

      group.remove(poles, globes);
      poleGeo.dispose();
      globeGeo.dispose();
      for (const bm of bodyMeshes) group.add(bm);
      if (lensInst) group.add(lensInst);

      lampBreakaway.bindings = [
        ...bodyMeshes.map((mesh) => ({ mesh })),
        ...(lensInst ? [{ mesh: lensInst }] : []),
      ];
      lampBreakaway.onBindingsChanged?.();
    })
    .catch(() => {});

  // Full-PBR Decimated San Francisco Parking Meters (brushed steel + clearcoat LCD glass, knockable breakaway!)
  const meterSpots: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (let ix = 0; ix <= 2; ix++) {
    for (let iz = -2; iz <= 1; iz++) {
      for (const side of [-1, 1]) {
        const mx = ix * BLOCK_STRIDE + side * (HALF_ROAD + 0.85);
        if (mx > BAY_SHORELINE_X - 4) continue;
        const mz = (iz + 0.5) * BLOCK_STRIDE + 12;
        meterSpots.push({ x: mx, y: getTerrainHeight(mx, mz), z: mz, yaw: side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5 });
      }
    }
  }
  if (meterSpots.length > 0) {
    const meterBreakaway: CityBreakawayGroup = {
      kind: 'meter',
      radius: 0.32,
      massKg: 55,
      spots: meterSpots,
      bindings: [],
    };
    breakawayGroups.push(meterBreakaway);
    loadSculptedGLB('parking-meter.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 1.38, { maxOpaqueBuckets: 2 });
        const showMeter = detailRegistry.currentTier !== 'low';
        const nextBindings: CityBreakawayGroup['bindings'] = [];
        for (const part of parts) {
          const inst = new THREE.InstancedMesh(part.geometry, part.material, meterSpots.length);
          inst.castShadow = false;
          inst.receiveShadow = true;
          inst.frustumCulled = false;
          inst.visible = showMeter;
          meterSpots.forEach((m, i) => {
            dummy.position.set(m.x, m.y, m.z);
            dummy.rotation.set(0, m.yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            inst.setMatrixAt(i, dummy.matrix);
          });
          inst.instanceMatrix.needsUpdate = true;
          inst.computeBoundingSphere();
          detailRegistry.lowTierHideProps.push(inst);
          nextBindings.push({ mesh: inst });
          group.add(inst);
        }
        meterBreakaway.bindings = nextBindings;
        meterBreakaway.onBindingsChanged?.();
      })
      .catch(() => {});
  }

  // Full-PBR Clearcoat Teak & Cast-Iron San Francisco Park Benches (knockable breakaway!)
  const benchSpots: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (const iz of [-1, 0, 1]) {
    const bx = 2 * BLOCK_STRIDE - HALF_ROAD - 1.95;
    for (const zOff of [-16, 26]) {
      const bz = (iz + 0.5) * BLOCK_STRIDE + zOff;
      benchSpots.push({ x: bx, y: getTerrainHeight(bx, bz), z: bz, yaw: Math.PI * 0.5 });
    }
  }
  for (const [pcx, pcz] of [
    [-0.5 * BLOCK_STRIDE, 1.5 * BLOCK_STRIDE],
    [1.5 * BLOCK_STRIDE, -1.5 * BLOCK_STRIDE],
  ]) {
    for (let k = 0; k < 4; k++) {
      const ang = (k / 4) * Math.PI * 2 + Math.PI * 0.25;
      const bx = pcx + Math.cos(ang) * 11.4;
      const bz = pcz + Math.sin(ang) * 11.4;
      benchSpots.push({
        x: bx,
        y: getTerrainHeight(bx, bz),
        z: bz,
        yaw: Math.atan2(pcx - bx, pcz - bz),
      });
    }
  }
  if (benchSpots.length > 0) {
    const benchBreakaway: CityBreakawayGroup = {
      kind: 'bench',
      radius: 0.85,
      massKg: 115,
      spots: benchSpots,
      bindings: [],
    };
    breakawayGroups.push(benchBreakaway);
    loadSculptedGLB('park-bench.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 0.86, { maxOpaqueBuckets: 1 });
        const showBench = detailRegistry.currentTier !== 'low';
        const nextBindings: CityBreakawayGroup['bindings'] = [];
        for (const part of parts) {
          const inst = new THREE.InstancedMesh(part.geometry, part.material, benchSpots.length);
          inst.castShadow = false;
          inst.receiveShadow = true;
          inst.frustumCulled = false;
          inst.visible = showBench;
          benchSpots.forEach((b, i) => {
            dummy.position.set(b.x, b.y, b.z);
            dummy.rotation.set(0, b.yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            inst.setMatrixAt(i, dummy.matrix);
          });
          inst.instanceMatrix.needsUpdate = true;
          inst.computeBoundingSphere();
          detailRegistry.lowTierHideProps.push(inst);
          nextBindings.push({ mesh: inst });
          group.add(inst);
        }
        benchBreakaway.bindings = nextBindings;
        benchBreakaway.onBindingsChanged?.();
      })
      .catch(() => {});
  }

  // Full-PBR San Francisco Bike-Share Docks clustered at Market St & Embarcadero transit nodes (knockable breakaway!)
  const dockSpots: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  const dockHubs: Array<[number, number, number]> = [
    [2 * BLOCK_STRIDE + HALF_ROAD + 1.45, 24.5, -Math.PI * 0.5],
    [2 * BLOCK_STRIDE + HALF_ROAD + 1.45, 108.5, -Math.PI * 0.5],
    [2 * BLOCK_STRIDE + HALF_ROAD + 1.45, -57.5, -Math.PI * 0.5],
    [1 * BLOCK_STRIDE + HALF_ROAD + 1.45, 24.5, -Math.PI * 0.5],
  ];
  for (const [hx, hz, yaw] of dockHubs) {
    for (let k = 0; k < 3; k++) {
      const dz = hz + k * 1.45;
      dockSpots.push({ x: hx, y: getTerrainHeight(hx, dz), z: dz, yaw });
    }
  }
  if (dockSpots.length > 0) {
    const dockBreakaway: CityBreakawayGroup = {
      kind: 'bike_dock',
      radius: 0.55,
      massKg: 90,
      spots: dockSpots,
      bindings: [],
    };
    breakawayGroups.push(dockBreakaway);
    loadSculptedGLB('bike-share-dock.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 1.12, { maxOpaqueBuckets: 1 });
        const showDock = detailRegistry.currentTier !== 'low';
        const nextBindings: CityBreakawayGroup['bindings'] = [];
        for (const part of parts) {
          const inst = new THREE.InstancedMesh(part.geometry, part.material, dockSpots.length);
          inst.castShadow = false;
          inst.receiveShadow = true;
          inst.frustumCulled = false;
          inst.visible = showDock;
          dockSpots.forEach((d, i) => {
            dummy.position.set(d.x, d.y, d.z);
            dummy.rotation.set(0, d.yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            inst.setMatrixAt(i, dummy.matrix);
          });
          inst.instanceMatrix.needsUpdate = true;
          inst.computeBoundingSphere();
          detailRegistry.lowTierHideProps.push(inst);
          nextBindings.push({ mesh: inst });
          group.add(inst);
        }
        dockBreakaway.bindings = nextBindings;
        dockBreakaway.onBindingsChanged?.();
      })
      .catch(() => {});
  }
}

function buildPerimeterWalls(
  group: THREE.Group,
  colliders: BuildingCollider[],
  colliderGrid: SpatialColliderGrid,
  detailRegistry: CityDetailRegistry,
  breakawayGroups: CityBreakawayGroup[]
): void {
  const barrierTex = loadRealPBRSet('granite', { repeatX: 40, repeatY: 1 });
  const wallMat = new THREE.MeshStandardMaterial({
    map: barrierTex.map,
    normalMap: barrierTex.normalMap,
    roughnessMap: barrierTex.roughnessMap,
    color: 0x9ca3af,
    roughness: 0.86,
  });
  const span = CITY_MAX - CITY_MIN + 24;
  // Realistic 1.15m San Francisco concrete highway Jersey barriers (keeps the sunset HDRI horizon wide open!)
  const barrierH = 1.15;

  const barrierGeos: THREE.BufferGeometry[] = [];

  // West boundary
  const westX = CITY_MIN - 12;
  const wGeo = new THREE.BoxGeometry(1.1, barrierH, span);
  wGeo.translate(westX, getTerrainHeight(westX, 0) + barrierH * 0.5, 0);
  barrierGeos.push(wGeo);
  colliders.push({
    minX: westX - 4,
    maxX: westX + 1.5,
    minZ: CITY_MIN - 20,
    maxZ: CITY_MAX + 20,
    maxY: 60,
    tag: 'barrier',
  });

  // North boundary
  const northZ = CITY_MIN - 12;
  const nGeo = new THREE.BoxGeometry(span, barrierH, 1.1);
  nGeo.translate(0, getTerrainHeight(0, northZ) + barrierH * 0.5, northZ);
  barrierGeos.push(nGeo);
  colliders.push({
    minX: CITY_MIN - 20,
    maxX: BAY_SHORELINE_X + 30,
    minZ: northZ - 4,
    maxZ: northZ + 1.5,
    maxY: 60,
    tag: 'barrier',
  });

  // South boundary
  const southZ = CITY_MAX + 12;
  const sGeo = new THREE.BoxGeometry(span, barrierH, 1.1);
  sGeo.translate(0, getTerrainHeight(0, southZ) + barrierH * 0.5, southZ);
  barrierGeos.push(sGeo);
  colliders.push({
    minX: CITY_MIN - 20,
    maxX: BAY_SHORELINE_X + 30,
    minZ: southZ - 1.5,
    maxZ: southZ + 4,
    maxY: 60,
    tag: 'barrier',
  });

  const mergedBarrier = mergeGeometries(barrierGeos, false);
  barrierGeos.forEach((g) => g.dispose());
  if (mergedBarrier) {
    group.add(new THREE.Mesh(mergedBarrier, wallMat));
  }

  // Lived-in San Francisco street dressing: Solid Muni Glass Transit Shelters + Solid Parked Cars + Knockable Bus Signs & Trash Cans!
  buildMuniSheltersAndParkedCars(group, colliders, colliderGrid, detailRegistry, breakawayGroups);
}

function buildMuniSheltersAndParkedCars(
  group: THREE.Group,
  colliders: BuildingCollider[],
  colliderGrid: SpatialColliderGrid,
  detailRegistry: CityDetailRegistry,
  breakawayGroups: CityBreakawayGroup[]
): void {
  // 1. Muni Glass Bus Stop Shelters with illuminated ad kiosks (3 InstancedMesh draw calls + solid colliders!)
  const shelterSpots: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (let ix = GRID_MIN + 1; ix <= GRID_MAX - 1; ix++) {
    for (let iz = GRID_MIN + 1; iz < GRID_MAX - 1; iz++) {
      if ((ix + iz) % 2 !== 0) continue;
      const sx = ix * BLOCK_STRIDE + HALF_ROAD + 2.15;
      const sz = (iz + 0.5) * BLOCK_STRIDE + 8;
      if (sx > BAY_SHORELINE_X - 4) continue;
      const sy = getTerrainHeight(sx, sz);
      shelterSpots.push({ x: sx, y: sy, z: sz, yaw: -Math.PI / 2 });
      // Shelter is rotated -PI/2, so local X(4.2m) runs along world Z and local Z(1.75m) runs along world X!
      colliders.push({
        minX: sx - 0.9,
        maxX: sx + 0.9,
        minZ: sz - 2.15,
        maxZ: sz + 2.15,
        minY: sy - 0.5,
        maxY: sy + 2.75,
        tag: 'shelter',
      });
    }
  }

  if (shelterSpots.length > 0) {
    const frameParts: THREE.BufferGeometry[] = [];
    const roof = new THREE.BoxGeometry(4.2, 0.14, 1.75);
    roof.translate(0, 2.55, 0);
    frameParts.push(roof);
    for (const px of [-1.95, 1.95]) {
      for (const pz of [-0.72, 0.72]) {
        const post = new THREE.CylinderGeometry(0.055, 0.055, 2.55, 6);
        post.translate(px, 1.275, pz);
        frameParts.push(post);
      }
    }
    const bench = new THREE.BoxGeometry(2.4, 0.12, 0.45);
    bench.translate(-0.4, 0.52, -0.38);
    frameParts.push(bench);
    const frameGeo = mergeGeometries(frameParts, false)!;
    frameParts.forEach((g) => g.dispose());

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x1e242c,
      roughness: 0.42,
      metalness: 0.75,
    });
    const glassGeo = new THREE.BoxGeometry(3.8, 2.0, 0.06);
    glassGeo.translate(0, 1.45, -0.72);
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x9ec5dc,
      roughness: 0.08,
      metalness: 0.15,
      transparent: true,
      opacity: 0.42,
      envMapIntensity: 1.6,
    });
    const kioskGeo = new THREE.BoxGeometry(0.18, 1.85, 1.25);
    kioskGeo.translate(1.85, 1.38, 0);
    const kioskMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: new THREE.Color(0xfbbf24),
      emissiveIntensity: 0.85,
      roughness: 0.25,
    });

    const fInst = new THREE.InstancedMesh(frameGeo, frameMat, shelterSpots.length);
    const gInst = new THREE.InstancedMesh(glassGeo, glassMat, shelterSpots.length);
    const kInst = new THREE.InstancedMesh(kioskGeo, kioskMat, shelterSpots.length);
    const dummy = new THREE.Object3D();
    shelterSpots.forEach((s, i) => {
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, s.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      fInst.setMatrixAt(i, dummy.matrix);
      gInst.setMatrixAt(i, dummy.matrix);
      kInst.setMatrixAt(i, dummy.matrix);
    });
    group.add(fInst, gInst, kInst);

    // Full-PBR Decimated Bus Stop Signs standing beside each Muni shelter (knockable breakaway!)
    const busSignSpots = shelterSpots.map((s) => ({
      x: s.x - 0.55,
      y: getTerrainHeight(s.x - 0.55, s.z - 2.65),
      z: s.z - 2.65,
      yaw: s.yaw,
    }));
    const busSignBreakaway: CityBreakawayGroup = {
      kind: 'bus_sign',
      radius: 0.34,
      massKg: 32,
      spots: busSignSpots,
      bindings: [],
    };
    breakawayGroups.push(busSignBreakaway);
    loadSculptedGLB('bus-stop-sign.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 2.85, { maxOpaqueBuckets: 1 });
        const nextBindings: CityBreakawayGroup['bindings'] = [];
        for (const part of parts) {
          const signInst = new THREE.InstancedMesh(part.geometry, part.material, busSignSpots.length);
          signInst.castShadow = false;
          signInst.receiveShadow = true;
          signInst.frustumCulled = false;
          busSignSpots.forEach((s, i) => {
            dummy.position.set(s.x, s.y, s.z);
            dummy.rotation.set(0, s.yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            signInst.setMatrixAt(i, dummy.matrix);
          });
          signInst.instanceMatrix.needsUpdate = true;
          signInst.computeBoundingSphere();
          nextBindings.push({ mesh: signInst });
          group.add(signInst);
        }
        busSignBreakaway.bindings = nextBindings;
        busSignBreakaway.onBindingsChanged?.();
      })
      .catch(() => {});

    // Full-PBR Decimated Perforated Steel Public Sidewalk Trash Bins at downtown corners (knockable breakaway!)
    const binSpots = shelterSpots.slice(0, 14).map((s) => ({
      x: s.x - 0.45,
      y: getTerrainHeight(s.x - 0.45, s.z + 2.75),
      z: s.z + 2.75,
      yaw: s.yaw,
    }));
    const binBreakaway: CityBreakawayGroup = {
      kind: 'trash_can',
      radius: 0.45,
      massKg: 65,
      spots: binSpots,
      bindings: [],
    };
    breakawayGroups.push(binBreakaway);
    loadSculptedGLB('public-trash-can.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 1.12, { maxOpaqueBuckets: 1 });
        const showBin = detailRegistry.currentTier !== 'low';
        const nextBindings: CityBreakawayGroup['bindings'] = [];
        for (const part of parts) {
          const binInst = new THREE.InstancedMesh(part.geometry, part.material, binSpots.length);
          binInst.castShadow = false;
          binInst.receiveShadow = true;
          binInst.frustumCulled = false;
          binInst.visible = showBin;
          binSpots.forEach((s, i) => {
            dummy.position.set(s.x, s.y, s.z);
            dummy.rotation.set(0, s.yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            binInst.setMatrixAt(i, dummy.matrix);
          });
          binInst.instanceMatrix.needsUpdate = true;
          binInst.computeBoundingSphere();
          detailRegistry.lowTierHideProps.push(binInst);
          nextBindings.push({ mesh: binInst });
          group.add(binInst);
        }
        binBreakaway.bindings = nextBindings;
        binBreakaway.onBindingsChanged?.();
      })
      .catch(() => {});
  }

  // 2. GPU-Instanced Curbside Parked Sculpted Cars (1 DC + grounded contact AO + tier-synced solid colliders!)
  const parkedSpots: Array<{ x: number; y: number; z: number; yaw: number; color: number }> = [];
  const carPalette = [0xcbd5e1, 0x334155, 0x991b1b, 0x1e3a8a, 0xd97706, 0x475569, 0xe2e8f0, 0x065f46];
  let idx = 0;
  for (let ix = GRID_MIN + 1; ix <= GRID_MAX - 1; ix++) {
    for (let iz = GRID_MIN + 1; iz < GRID_MAX - 1; iz++) {
      // Keep Market Street launch block (ix === 2 && iz === 1) wide open for dramatic hero chase!
      if (ix === 2 && (iz === 0 || iz === 1)) continue;
      const side = idx % 2 === 0 ? 1 : -1;
      const px = ix * BLOCK_STRIDE + side * (HALF_ROAD - 1.35);
      const pz = (iz + 0.5) * BLOCK_STRIDE - 10 + (idx % 3) * 9;
      if (px > BAY_SHORELINE_X - 4) continue;
      const py = getTerrainHeight(px, pz);
      parkedSpots.push({
        x: px,
        y: py,
        z: pz,
        yaw: side > 0 ? 0 : Math.PI,
        color: carPalette[idx % carPalette.length],
      });
      // Register solid collider in colliderGrid ONLY (kept separate from `colliders` so BVH lighting ignores small cars),
      // and sync its `disabled` flag with `detailRegistry` so hidden low-tier cars leave ZERO invisible walls!
      const pCol: BuildingCollider = {
        minX: px - 0.96,
        maxX: px + 0.96,
        minZ: pz - 2.24,
        maxZ: pz + 2.24,
        minY: py - 0.4,
        maxY: py + 1.65,
        tag: 'parked_car',
      };
      colliderGrid.addBox(pCol);
      detailRegistry.parkedCarColliders.push(pCol);
      idx++;
    }
  }
  detailRegistry.applyTier(detailRegistry.currentTier);

  if (parkedSpots.length > 0) {
    loadSculptedGLB('fancy_sedan.glb')
      .then((gltf) => {
        let carMesh: THREE.Mesh | null = null;
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((obj) => {
          if (!carMesh && obj instanceof THREE.Mesh) carMesh = obj;
        });
        if (!carMesh) return;
        const m = carMesh as THREE.Mesh;
        const geo = extractBakedFloat32Geometry(m);
        let box = new THREE.Box3().setFromBufferAttribute(geo.attributes.position as THREE.BufferAttribute);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        if (size.x > size.z * 1.15) {
          geo.rotateY(Math.PI * 0.5);
          box = new THREE.Box3().setFromBufferAttribute(geo.attributes.position as THREE.BufferAttribute);
          box.getSize(size);
        }
        box.getCenter(center);
        const s = 4.45 / Math.max(size.z, 0.1);
        geo.translate(-center.x, -box.min.y, -center.z);
        geo.scale(s, s, s);

        const rawMat = Array.isArray(m.material) ? m.material[0] : m.material;
        const mat = (rawMat as THREE.MeshStandardMaterial).clone();
        mat.roughness = 0.28;
        mat.metalness = 0.35;
        mat.envMapIntensity = 1.4;

        // Grounded by aoInst contact shadow decal right underneath: skip static parked-car shadow-map cost!
        const inst = new THREE.InstancedMesh(geo, mat, parkedSpots.length);
        inst.castShadow = false;
        inst.receiveShadow = true;

        const aoGeo = new THREE.PlaneGeometry(2.55, 5.25);
        aoGeo.rotateX(-Math.PI / 2);
        const aoMat = new THREE.MeshBasicMaterial({
          map: getContactShadowTexture(),
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
        });
        const aoInst = new THREE.InstancedMesh(aoGeo, aoMat, parkedSpots.length);

        const dummy = new THREE.Object3D();
        const col = new THREE.Color();
        parkedSpots.forEach((p, i) => {
          dummy.position.set(p.x, p.y, p.z);
          dummy.rotation.set(0, p.yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);
          col.setHex(p.color).lerp(new THREE.Color(0xffffff), 0.35);
          inst.setColorAt(i, col);

          dummy.position.set(p.x, p.y + 0.04, p.z);
          dummy.updateMatrix();
          aoInst.setMatrixAt(i, dummy.matrix);
        });
        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        aoInst.instanceMatrix.needsUpdate = true;
        detailRegistry.parkedCars.push(
          { inst, fullCount: parkedSpots.length },
          { inst: aoInst, fullCount: parkedSpots.length }
        );
        detailRegistry.applyTier(detailRegistry.currentTier);
        group.add(inst, aoInst);
      })
      .catch(() => {});
  }
}
