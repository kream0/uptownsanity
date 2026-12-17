import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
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
  getTerrainHeight,
} from './Terrain';
import {
  createBuildingTextureSet,
  createIntersectionTextureSet,
  createRoadTextureSet,
  createSidewalkTextureSet,
} from '../engine/ProceduralTextures';

export interface CityBuildResult {
  group: THREE.Group;
  colliders: BuildingCollider[];
  roadMaterials: THREE.MeshStandardMaterial[];
  emissiveMaterials: THREE.MeshStandardMaterial[];
  streetLampMaterials: THREE.MeshStandardMaterial[];
  foliageUniforms: Array<{ uTime: { value: number } }>;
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
  const group = new THREE.Group();
  const colliders: BuildingCollider[] = [];
  const roadMaterials: THREE.MeshStandardMaterial[] = [];
  const emissiveMaterials: THREE.MeshStandardMaterial[] = [];
  const streetLampMaterials: THREE.MeshStandardMaterial[] = [];
  const foliageUniforms: Array<{ uTime: { value: number } }> = [];
  const rng = seededRng(1968);

  // 1. Base terrain mesh covering city + hills outside perimeter + waterfront dropoff
  const terrainGeo = new THREE.PlaneGeometry(920, 920, 72, 72);
  terrainGeo.rotateX(-Math.PI / 2);
  conformPlaneToTerrain(terrainGeo, -40, 0, -0.06);
  const sidewalkTex = createSidewalkTextureSet();
  sidewalkTex.map.repeat.set(60, 60);
  sidewalkTex.normalMap.repeat.set(60, 60);
  sidewalkTex.roughnessMap.repeat.set(60, 60);

  const terrainMat = new THREE.MeshStandardMaterial({
    map: sidewalkTex.map,
    normalMap: sidewalkTex.normalMap,
    roughnessMap: sidewalkTex.roughnessMap,
    color: 0x9aa2a8,
    roughness: 0.88,
    metalness: 0.05,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.position.set(-40, 0, 0);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // 2. Road Network (batched into 3 merged meshes for low draw-call budget!)
  const roadTex = createRoadTextureSet();
  const interTex = createIntersectionTextureSet();

  const roadMatNS = new THREE.MeshStandardMaterial({
    map: roadTex.map,
    normalMap: roadTex.normalMap,
    roughnessMap: roadTex.roughnessMap,
    roughness: 0.82,
    metalness: 0.08,
  });

  const roadTexEW = createRoadTextureSet();
  roadTexEW.map.rotation = Math.PI / 2;
  roadTexEW.map.center.set(0.5, 0.5);
  roadTexEW.normalMap.rotation = Math.PI / 2;
  roadTexEW.normalMap.center.set(0.5, 0.5);
  roadTexEW.roughnessMap.rotation = Math.PI / 2;
  roadTexEW.roughnessMap.center.set(0.5, 0.5);

  const roadMatEW = new THREE.MeshStandardMaterial({
    map: roadTexEW.map,
    normalMap: roadTexEW.normalMap,
    roughnessMap: roadTexEW.roughnessMap,
    roughness: 0.82,
    metalness: 0.08,
  });

  const interMat = new THREE.MeshStandardMaterial({
    map: interTex.map,
    normalMap: interTex.normalMap,
    roughnessMap: interTex.roughnessMap,
    roughness: 0.82,
    metalness: 0.08,
  });
  roadMaterials.push(roadMatNS, roadMatEW, interMat);

  const segLength = BLOCK_STRIDE - ROAD_WIDTH;
  const nsGeos: THREE.BufferGeometry[] = [];
  const ewGeos: THREE.BufferGeometry[] = [];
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
      nsGeos.push(geo);
    }
  }

  // East-West street segments
  for (let iz = GRID_MIN; iz <= GRID_MAX; iz++) {
    const cz = iz * BLOCK_STRIDE;
    for (let ix = GRID_MIN; ix < GRID_MAX; ix++) {
      const cx = (ix + 0.5) * BLOCK_STRIDE;
      const geo = new THREE.PlaneGeometry(segLength, ROAD_WIDTH, 10, 2);
      geo.rotateX(-Math.PI / 2);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        uv.setX(i, uv.getX(i) * 3.0);
      }
      conformPlaneToTerrain(geo, cx, cz, 0.02);
      geo.translate(cx, 0, cz);
      ewGeos.push(geo);
    }
  }

  // Intersections with SF crosswalks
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

  const mergedNS = mergeGeometries(nsGeos, false);
  const mergedEW = mergeGeometries(ewGeos, false);
  const mergedInter = mergeGeometries(interGeos, false);
  for (const [g, mat] of [
    [mergedNS, roadMatNS],
    [mergedEW, roadMatEW],
    [mergedInter, interMat],
  ] as const) {
    if (g) {
      const m = new THREE.Mesh(g, mat);
      m.receiveShadow = true;
      group.add(m);
    }
  }
  nsGeos.forEach((g) => g.dispose());
  ewGeos.forEach((g) => g.dispose());
  interGeos.forEach((g) => g.dispose());

  // 3. Modular San Francisco Architectural Materials
  const paletteVictorian = ['#d9c7ad', '#c9937e', '#9cb0a4', '#97a7ba', '#d8b989'];
  const paletteFinancial = ['#8996a3', '#a3a8ad', '#6c7c8c', '#c2b9ac'];
  const paletteBrick = ['#8f4739', '#783c32', '#9e5c45'];

  const victorianMats = paletteVictorian.map((hex, i) => {
    const t = createBuildingTextureSet('victorian', hex, 100 + i * 17);
    const mat = new THREE.MeshStandardMaterial({
      map: t.map,
      normalMap: t.normalMap,
      roughnessMap: t.roughnessMap,
      emissiveMap: t.emissiveMap,
      emissive: new THREE.Color(0xffdfa8),
      emissiveIntensity: 0.35,
      roughness: 0.8,
      metalness: 0.08,
    });
    emissiveMaterials.push(mat);
    return mat;
  });

  const financialMats = paletteFinancial.map((hex, i) => {
    const t = createBuildingTextureSet('financial', hex, 200 + i * 23);
    const mat = new THREE.MeshStandardMaterial({
      map: t.map,
      normalMap: t.normalMap,
      roughnessMap: t.roughnessMap,
      emissiveMap: t.emissiveMap,
      emissive: new THREE.Color(0xffe9c2),
      emissiveIntensity: 0.35,
      roughness: 0.36,
      metalness: 0.42,
    });
    emissiveMaterials.push(mat);
    return mat;
  });

  const brickMats = paletteBrick.map((hex, i) => {
    const t = createBuildingTextureSet('brick', hex, 300 + i * 31);
    const mat = new THREE.MeshStandardMaterial({
      map: t.map,
      normalMap: t.normalMap,
      roughnessMap: t.roughnessMap,
      emissiveMap: t.emissiveMap,
      emissive: new THREE.Color(0xffd28a),
      emissiveIntensity: 0.35,
      roughness: 0.85,
      metalness: 0.06,
    });
    emissiveMaterials.push(mat);
    return mat;
  });

  const roofMat = new THREE.MeshStandardMaterial({
    color: 0x3b4048,
    roughness: 0.9,
    metalness: 0.1,
  });

  const curbMat = new THREE.MeshStandardMaterial({
    color: 0xb7bcc2,
    roughness: 0.85,
  });

  const treePositions: Array<{ x: number; y: number; z: number; scale: number }> = [];
  const buildingBatches = new Map<THREE.MeshStandardMaterial, THREE.BufferGeometry[]>();
  const roofGeos: THREE.BufferGeometry[] = [];
  const capGeos: THREE.BufferGeometry[] = [];

  const pushBoxBatch = (
    mat: THREE.MeshStandardMaterial,
    w: number,
    h: number,
    d: number,
    px: number,
    py: number,
    pz: number
  ) => {
    const g = new THREE.BoxGeometry(w, h, d);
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

      // Keep (bx=-1, bz=1) & (bx=1, bz=-2) as open San Francisco Parks (Union Sq / Yerba Buena)
      const isPark = (bx === -1 && bz === 1) || (bx === 1 && bz === -2);
      // Iconic Transamerica Pyramid block in Financial District
      const isPyramidBlock = bx === 1 && bz === -1;
      // Telegraph Hill Coit Tower block
      const isCoitBlock = bx === 0 && bz === -3;

      if (isPark) {
        buildParkBlock(group, centerX, centerZ, blockSpan, treePositions, rng);
        continue;
      }

      if (isPyramidBlock) {
        buildTransamericaPyramid(group, centerX, centerZ, blockSpan, colliders, emissiveMaterials);
        continue;
      }

      if (isCoitBlock) {
        buildCoitTowerBlock(group, centerX, centerZ, blockSpan, colliders, treePositions, rng);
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
          let mat: THREE.MeshStandardMaterial;

          if (isFinancial) {
            bh = 34 + rng() * 58;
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

          // Extend foundation 9m below baseY so hillsides never expose gaps under buildings!
          const foundation = 9.0;
          const totalH = bh + foundation;
          pushBoxBatch(mat, bw, totalH, bd, x, baseY + bh * 0.5 - foundation * 0.5, z);

          // Batched roof slab
          const rGeo = new THREE.BoxGeometry(bw - 0.2, 0.4, bd - 0.2);
          rGeo.translate(x, baseY + bh + 0.2, z);
          roofGeos.push(rGeo);

          // Architectural silhouette detail: penthouse setback or cornice parapet
          if (isFinancial && bh > 44) {
            const topW = bw * 0.62;
            const topD = bd * 0.62;
            const topH = 8 + rng() * 14;
            pushBoxBatch(mat, topW, topH, topD, x, baseY + bh + topH * 0.5, z);
          } else if (!isFinancial && rng() > 0.45) {
            const capGeo = new THREE.BoxGeometry(bw + 0.6, 1.1, bd + 0.6);
            capGeo.translate(x, baseY + bh + 0.55, z);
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

  // Merge each architectural material batch into a single draw call!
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
    const mergedCaps = mergeGeometries(capGeos, false);
    if (mergedCaps) {
      group.add(new THREE.Mesh(mergedCaps, curbMat));
    }
    capGeos.forEach((g) => g.dispose());
  }

  // 5. Embarcadero Seawall, Waterfront Pier & Ferry Clocktower Silhouette
  buildEmbarcaderoWaterfront(group, colliders, emissiveMaterials);

  // 6. Golden Gate Bridge Iconic Landmark across the Northern Bay!
  buildGoldenGateLandmark(group, streetLampMaterials);

  // 7. Stunt Ramps (Midtown Madness signature!)
  buildStuntRamps(group);

  // 8. Instanced Wind-Animated Trees (GPU vertex wind sway + low draw calls)
  buildInstancedTrees(group, treePositions, foliageUniforms);

  // 9. Street Lamps around main avenues (instanced poles + emissive glow globes)
  buildStreetLamps(group, streetLampMaterials);

  // 10. Perimeter guardrails on West/North/South city boundaries (leaving East Bay open for "Sleep with the fishes!")
  buildPerimeterWalls(group, colliders);

  return {
    group,
    colliders,
    roadMaterials,
    emissiveMaterials,
    streetLampMaterials,
    foliageUniforms,
  };
}

function buildParkBlock(
  group: THREE.Group,
  cx: number,
  cz: number,
  span: number,
  trees: Array<{ x: number; y: number; z: number; scale: number }>,
  rng: () => number
): void {
  const geo = new THREE.PlaneGeometry(span + 4, span + 4, 12, 12);
  geo.rotateX(-Math.PI / 2);
  conformPlaneToTerrain(geo, cx, cz, 0.08);
  const grassMat = new THREE.MeshStandardMaterial({
    color: 0x3b6e3a,
    roughness: 0.94,
    metalness: 0.0,
  });
  const grass = new THREE.Mesh(geo, grassMat);
  grass.position.set(cx, 0, cz);
  grass.receiveShadow = true;
  group.add(grass);

  // Central plaza stone ring & fountain
  const fy = getTerrainHeight(cx, cz);
  const plaza = new THREE.Mesh(
    new THREE.CylinderGeometry(9, 9.6, 0.5, 20),
    new THREE.MeshStandardMaterial({ color: 0xc5bfb4, roughness: 0.85 })
  );
  plaza.position.set(cx, fy + 0.25, cz);
  plaza.receiveShadow = true;
  group.add(plaza);

  const waterPool = new THREE.Mesh(
    new THREE.CylinderGeometry(5.5, 5.5, 0.65, 20),
    new THREE.MeshStandardMaterial({ color: 0x257c94, roughness: 0.12, metalness: 0.2 })
  );
  waterPool.position.set(cx, fy + 0.45, cz);
  group.add(waterPool);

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
  emissiveMaterials: THREE.MeshStandardMaterial[]
): void {
  const baseY = getTerrainHeight(cx, cz);
  const pyramidTex = createBuildingTextureSet('financial', '#d5d8dc', 777);
  pyramidTex.map.repeat.set(2, 5);
  pyramidTex.emissiveMap!.repeat.set(2, 5);
  const mat = new THREE.MeshStandardMaterial({
    map: pyramidTex.map,
    normalMap: pyramidTex.normalMap,
    roughnessMap: pyramidTex.roughnessMap,
    emissiveMap: pyramidTex.emissiveMap,
    emissive: new THREE.Color(0xfff0d4),
    emissiveIntensity: 0.35,
    roughness: 0.4,
    metalness: 0.28,
  });
  emissiveMaterials.push(mat);

  // Tapered 4-sided pyramid shaft
  const shaft = new THREE.Mesh(new THREE.ConeGeometry(span * 0.46, 155, 4), mat);
  shaft.rotation.y = Math.PI / 4;
  shaft.position.set(cx, baseY + 77.5 - 4, cz);
  shaft.castShadow = true;
  shaft.receiveShadow = true;
  group.add(shaft);

  // Signature twin elevator wings
  const wingGeo = new THREE.BoxGeometry(8, 86, 10);
  const wingL = new THREE.Mesh(wingGeo, mat);
  wingL.position.set(cx - 15, baseY + 43, cz);
  wingL.castShadow = true;
  group.add(wingL);

  const wingR = new THREE.Mesh(wingGeo, mat);
  wingR.position.set(cx + 15, baseY + 43, cz);
  wingR.castShadow = true;
  group.add(wingR);

  // Spire beacon
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: new THREE.Color(0xffd080),
    emissiveIntensity: 3.0,
  });
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.6, 12, 12), beaconMat);
  beacon.position.set(cx, baseY + 153, cz);
  group.add(beacon);

  const half = span * 0.34;
  colliders.push({
    minX: cx - half,
    maxX: cx + half,
    minZ: cz - half,
    maxZ: cz + half,
    maxY: baseY + 150,
  });
}

function buildCoitTowerBlock(
  group: THREE.Group,
  cx: number,
  cz: number,
  span: number,
  colliders: BuildingCollider[],
  trees: Array<{ x: number; y: number; z: number; scale: number }>,
  rng: () => number
): void {
  const baseY = getTerrainHeight(cx, cz);
  const concrete = new THREE.MeshStandardMaterial({
    color: 0xe6e1d8,
    roughness: 0.78,
    metalness: 0.05,
  });
  const tower = new THREE.Mesh(new THREE.CylinderGeometry(7.2, 8.6, 56, 16), concrete);
  tower.position.set(cx, baseY + 26, cz);
  tower.castShadow = true;
  tower.receiveShadow = true;
  group.add(tower);

  const lantern = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 6.4, 8, 16), concrete);
  lantern.position.set(cx, baseY + 58, cz);
  group.add(lantern);

  colliders.push({
    minX: cx - 9,
    maxX: cx + 9,
    minZ: cz - 9,
    maxZ: cz + 9,
    maxY: baseY + 62,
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
  emissiveMaterials: THREE.MeshStandardMaterial[]
): void {
  const seawallMat = new THREE.MeshStandardMaterial({ color: 0x7d8288, roughness: 0.88 });
  const length = CITY_MAX - CITY_MIN + 80;

  // Concrete seawall edge along Embarcadero (low enough to jump into the Bay!)
  const seawall = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.6, length), seawallMat);
  seawall.position.set(BAY_SHORELINE_X - 1.2, -1.4, 0);
  seawall.receiveShadow = true;
  group.add(seawall);

  // Wooden Piers jutting into SF Bay
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b5340, roughness: 0.9 });
  for (const pz of [-170, 0, 170]) {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(44, 1.2, 24), woodMat);
    pier.position.set(BAY_SHORELINE_X + 21, -0.35, pz);
    pier.receiveShadow = true;
    group.add(pier);
  }

  // Ferry Building Clocktower on central pier
  const ferryTex = createBuildingTextureSet('victorian', '#d8d2c5', 555);
  const ferryMat = new THREE.MeshStandardMaterial({
    map: ferryTex.map,
    normalMap: ferryTex.normalMap,
    emissiveMap: ferryTex.emissiveMap,
    emissive: new THREE.Color(0xffe1a6),
    emissiveIntensity: 0.35,
    roughness: 0.72,
  });
  emissiveMaterials.push(ferryMat);

  const terminal = new THREE.Mesh(new THREE.BoxGeometry(16, 16, 72), ferryMat);
  terminal.position.set(BAY_SHORELINE_X + 18, 7.6, 0);
  terminal.castShadow = true;
  group.add(terminal);

  const clockTower = new THREE.Mesh(new THREE.BoxGeometry(10, 56, 10), ferryMat);
  clockTower.position.set(BAY_SHORELINE_X + 18, 28, 0);
  clockTower.castShadow = true;
  group.add(clockTower);

  // Clockface glowing disc
  const clockFace = new THREE.Mesh(
    new THREE.CircleGeometry(3.2, 16),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0xfff1c9),
      emissiveIntensity: 1.8,
    })
  );
  clockFace.position.set(BAY_SHORELINE_X + 12.9, 44, 0);
  clockFace.rotation.y = -Math.PI / 2;
  group.add(clockFace);

  colliders.push({
    minX: BAY_SHORELINE_X + 10,
    maxX: BAY_SHORELINE_X + 26,
    minZ: -36,
    maxZ: 36,
    maxY: 56,
  });
}

function buildGoldenGateLandmark(
  group: THREE.Group,
  lampMaterials: THREE.MeshStandardMaterial[]
): void {
  const bridgeGroup = new THREE.Group();
  const intlOrange = new THREE.MeshStandardMaterial({
    color: 0xc0392b,
    roughness: 0.55,
    metalness: 0.35,
  });
  const roadDeckMat = new THREE.MeshStandardMaterial({
    color: 0x3b4046,
    roughness: 0.85,
  });

  const deckY = 38;
  const spanLen = 640;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(spanLen, 3.2, 18), roadDeckMat);
  deck.position.set(0, deckY, 0);
  bridgeGroup.add(deck);

  // Two Art Deco Towers
  for (const tx of [-135, 135]) {
    for (const tz of [-9, 9]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(8, 145, 7), intlOrange);
      leg.position.set(tx, 66, tz);
      bridgeGroup.add(leg);
    }
    for (const cy of [62, 92, 122, 136]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(7, 5, 22), intlOrange);
      strut.position.set(tx, cy, 0);
      bridgeGroup.add(strut);
    }
    // Aviation warning beacon
    const beaconMat = new THREE.MeshStandardMaterial({
      color: 0xff3b30,
      emissive: new THREE.Color(0xff2a1f),
      emissiveIntensity: 2.6,
    });
    lampMaterials.push(beaconMat);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(2.1, 8, 8), beaconMat);
    beacon.position.set(tx, 141, 0);
    bridgeGroup.add(beacon);
  }

  // Main suspension catenary cables
  for (const cz of [-9, 9]) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 32; i++) {
      const x = -spanLen * 0.5 + (i / 32) * spanLen;
      let y: number;
      if (Math.abs(x) <= 135) {
        const u = x / 135;
        y = deckY + 8 + u * u * 92;
      } else {
        const u = (Math.abs(x) - 135) / (spanLen * 0.5 - 135);
        y = THREE.MathUtils.lerp(138, deckY + 4, u * u * 0.6 + u * 0.4);
      }
      pts.push(new THREE.Vector3(x, y, cz));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const cableGeo = new THREE.TubeGeometry(curve, 48, 1.35, 6, false);
    bridgeGroup.add(new THREE.Mesh(cableGeo, intlOrange));
  }

  bridgeGroup.position.set(240, 0, -560);
  bridgeGroup.rotation.y = -0.24;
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
    rampMesh.castShadow = true;
    rampMesh.receiveShadow = true;
    group.add(rampMesh);

    // Bright hazard lip bar at jump edge
    const lip = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.35, r.width + 0.1), stripeMat);
    lip.position.set(r.length * 0.5 - 0.2, r.height - 0.1, 0);
    rampMesh.add(lip);
  }
}

function buildInstancedTrees(
  group: THREE.Group,
  trees: Array<{ x: number; y: number; z: number; scale: number }>,
  foliageUniforms: Array<{ uTime: { value: number } }>
): void {
  if (trees.length === 0) return;

  const trunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 3.6, 7);
  trunkGeo.translate(0, 1.8, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4332, roughness: 0.92 });

  const crownGeo = new THREE.DodecahedronGeometry(2.55, 1);
  crownGeo.scale(1, 1.28, 1);
  crownGeo.translate(0, 5.2, 0);

  const windUniform = { uTime: { value: 0 } };
  foliageUniforms.push(windUniform);

  const crownMat = new THREE.MeshStandardMaterial({
    color: 0x2f6b3a,
    roughness: 0.84,
    metalness: 0.0,
  });
  // Vertex Wind shader injection (Foliage Wind Animation)
  crownMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windUniform.uTime;
    shader.vertexShader =
      'uniform float uTime;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         float sway = max(0.0, (position.y - 2.6) * 0.14);
         float phase = instanceMatrix[3][0] * 0.2 + instanceMatrix[3][2] * 0.17;
         transformed.x += sin(uTime * 1.9 + phase) * sway;
         transformed.z += cos(uTime * 1.5 + phase * 1.3) * sway * 0.7;`
      );
  };

  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
  const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, trees.length);
  trunkInst.castShadow = true;
  crownInst.castShadow = true;
  crownInst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  trees.forEach((t, i) => {
    dummy.position.set(t.x, t.y - 0.2, t.z);
    dummy.rotation.y = (i * 1.618) % (Math.PI * 2);
    dummy.scale.setScalar(t.scale);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    crownInst.setMatrixAt(i, dummy.matrix);

    color.setHSL(0.32 + ((i * 37) % 10) * 0.008, 0.42, 0.26 + ((i * 13) % 8) * 0.014);
    crownInst.setColorAt(i, color);
  });

  group.add(trunkInst, crownInst);
}

function buildStreetLamps(
  group: THREE.Group,
  lampMaterials: THREE.MeshStandardMaterial[]
): void {
  const positions: Array<{ x: number; y: number; z: number }> = [];
  for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
    for (let iz = GRID_MIN; iz <= GRID_MAX; iz++) {
      const cx = ix * BLOCK_STRIDE;
      const cz = iz * BLOCK_STRIDE;
      // Place two diagonal corner lamps per intersection
      const corners = [
        [cx + HALF_ROAD + 1.4, cz + HALF_ROAD + 1.4],
        [cx - HALF_ROAD - 1.4, cz - HALF_ROAD - 1.4],
      ];
      for (const [lx, lz] of corners) {
        if (lx < BAY_SHORELINE_X - 2) {
          positions.push({ x: lx, y: getTerrainHeight(lx, lz), z: lz });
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

  const poles = new THREE.InstancedMesh(poleGeo, poleMat, positions.length);
  const globes = new THREE.InstancedMesh(globeGeo, globeMat, positions.length);
  poles.castShadow = true;

  const dummy = new THREE.Object3D();
  positions.forEach((p, i) => {
    dummy.position.set(p.x, p.y, p.z);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    globes.setMatrixAt(i, dummy.matrix);
  });

  group.add(poles, globes);
}

function buildPerimeterWalls(group: THREE.Group, colliders: BuildingCollider[]): void {
  const wallMat = new THREE.MeshStandardMaterial({
    color: 0x626973,
    roughness: 0.85,
  });
  const span = CITY_MAX - CITY_MIN + 24;
  const wallH = 3.2;

  // West boundary
  const westX = CITY_MIN - 12;
  const wMesh = new THREE.Mesh(new THREE.BoxGeometry(2.5, wallH + 25, span), wallMat);
  wMesh.position.set(westX, 10, 0);
  group.add(wMesh);
  colliders.push({
    minX: westX - 4,
    maxX: westX + 1.5,
    minZ: CITY_MIN - 20,
    maxZ: CITY_MAX + 20,
    maxY: 60,
  });

  // North boundary
  const northZ = CITY_MIN - 12;
  const nMesh = new THREE.Mesh(new THREE.BoxGeometry(span, wallH + 25, 2.5), wallMat);
  nMesh.position.set(0, 10, northZ);
  group.add(nMesh);
  colliders.push({
    minX: CITY_MIN - 20,
    maxX: BAY_SHORELINE_X + 30,
    minZ: northZ - 4,
    maxZ: northZ + 1.5,
    maxY: 60,
  });

  // South boundary
  const southZ = CITY_MAX + 12;
  const sMesh = new THREE.Mesh(new THREE.BoxGeometry(span, wallH + 25, 2.5), wallMat);
  sMesh.position.set(0, 10, southZ);
  group.add(sMesh);
  colliders.push({
    minX: CITY_MIN - 20,
    maxX: BAY_SHORELINE_X + 30,
    minZ: southZ - 1.5,
    maxZ: southZ + 4,
    maxY: 60,
  });
}
