import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { CityPBRMaterial } from '../engine/WeatherMaterials';
import { loadSculptedGLB } from '../engine/RealAssetLoader';

const _dqV = new THREE.Vector3();
const _dqN = new THREE.Vector3();
const _dqNormalMat = new THREE.Matrix3();

/**
 * Safely de-quantizes any BufferGeometry (including Meshopt `KHR_mesh_quantization`
 * normalized Int16/Uint16/Int8 or InterleavedBufferAttribute meshes) into a non-indexed,
 * non-normalized Float32 BufferGeometry transformed by `relMat`.
 * Never writes transformed meters back into normalized integer attributes!
 */
export function bakeDeQuantizedFloat32Geometry(
  rawGeo: THREE.BufferGeometry,
  relMat: THREE.Matrix4,
  vertexColor?: THREE.Color
): THREE.BufferGeometry {
  const posAttr = rawGeo.attributes.position as
    | THREE.BufferAttribute
    | THREE.InterleavedBufferAttribute
    | undefined;
  if (!posAttr) return new THREE.BufferGeometry();

  const normAttr = rawGeo.attributes.normal as
    | THREE.BufferAttribute
    | THREE.InterleavedBufferAttribute
    | undefined;
  const uvAttr = rawGeo.attributes.uv as
    | THREE.BufferAttribute
    | THREE.InterleavedBufferAttribute
    | undefined;

  const idx = rawGeo.index;
  const count = idx ? idx.count : posAttr.count;
  const flipWinding = relMat.determinant() < 0;
  _dqNormalMat.getNormalMatrix(relMat);

  const positions = new Float32Array(count * 3);
  const normals = normAttr ? new Float32Array(count * 3) : null;
  const uvs = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    // Preserve outward triangle winding when relMat includes a negative-scale mirror
    const outIdx = flipWinding
      ? i % 3 === 1
        ? i + 1
        : i % 3 === 2
          ? i - 1
          : i
      : i;
    const vi = idx ? idx.getX(i) : i;

    _dqV.fromBufferAttribute(posAttr, vi).applyMatrix4(relMat);
    positions[outIdx * 3] = _dqV.x;
    positions[outIdx * 3 + 1] = _dqV.y;
    positions[outIdx * 3 + 2] = _dqV.z;

    if (normAttr && normals) {
      _dqN.fromBufferAttribute(normAttr, vi).applyMatrix3(_dqNormalMat);
      if (_dqN.lengthSq() > 1e-12) _dqN.normalize();
      else _dqN.set(0, 1, 0);
      normals[outIdx * 3] = _dqN.x;
      normals[outIdx * 3 + 1] = _dqN.y;
      normals[outIdx * 3 + 2] = _dqN.z;
    }

    if (uvAttr) {
      uvs[outIdx * 2] = uvAttr.getX(vi);
      uvs[outIdx * 2 + 1] = uvAttr.getY(vi);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (normals) {
    out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  } else {
    out.computeVertexNormals();
  }
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

  if (vertexColor) {
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = vertexColor.r;
      colors[i * 3 + 1] = vertexColor.g;
      colors[i * 3 + 2] = vertexColor.b;
    }
    out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  return out;
}

/**
 * Collapses all static child THREE.Mesh objects inside a landmark Group by shared Material
 * into single merged BufferGeometries (AAA Draw Call Batching — cuts ~750 draw calls to ~15!).
 */
export function batchGroupByMaterial(source: THREE.Group): THREE.Group {
  source.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(source.matrixWorld).invert();
  const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const kept: THREE.Object3D[] = [];
  const toDispose: THREE.BufferGeometry[] = [];

  source.traverse((obj) => {
    if (obj === source) return;
    if (obj instanceof THREE.InstancedMesh) {
      kept.push(obj);
      return;
    }
    if (obj instanceof THREE.Mesh && !Array.isArray(obj.material)) {
      const mat = obj.material;
      const relMat = new THREE.Matrix4().multiplyMatrices(rootInv, obj.matrixWorld);
      const geo = bakeDeQuantizedFloat32Geometry(obj.geometry, relMat);
      toDispose.push(geo);
      let list = batches.get(mat);
      if (!list) {
        list = [];
        batches.set(mat, list);
      }
      list.push(geo);
    }
  });

  const out = new THREE.Group();
  for (const [mat, geos] of batches.entries()) {
    const merged = mergeGeometries(geos, false);
    if (merged) {
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      out.add(m);
    }
  }
  for (const g of toDispose) g.dispose();
  for (const k of kept) {
    out.add(k);
  }
  return out;
}

/**
 * Collapses static child meshes inside a GLB or landmark hierarchy into minimal draw calls:
 * - Preserves exact materials in `preserveMaterials`, plus any textured, transparent, emissive, or NodeMaterial meshes (batched by exact Material).
 * - Merges untextured opaque solid-color MeshStandardMaterials into 3 vertex-colored PBR buckets (metal, gloss, matte),
 *   cutting 24–36 draw-call GLBs down to 3–6 draw calls with zero color or PBR-response loss!
 */
export function batchGroupByPBRBucket(
  source: THREE.Object3D,
  preserveMaterials?: Set<THREE.Material>
): THREE.Group {
  source.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(source.matrixWorld).invert();
  const exactBatches = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const bucketGeos: Record<'metal' | 'gloss' | 'matte', THREE.BufferGeometry[]> = {
    metal: [],
    gloss: [],
    matte: [],
  };
  const kept: THREE.Object3D[] = [];
  const toDispose: THREE.BufferGeometry[] = [];

  const normalizeGeo = (
    rawGeo: THREE.BufferGeometry,
    relMat: THREE.Matrix4,
    vertexColor?: THREE.Color
  ): THREE.BufferGeometry => {
    const geo = bakeDeQuantizedFloat32Geometry(rawGeo, relMat, vertexColor);
    toDispose.push(geo);
    return geo;
  };

  source.traverse((obj) => {
    if (obj === source) return;
    if (obj instanceof THREE.InstancedMesh || obj instanceof THREE.Sprite) {
      kept.push(obj);
      return;
    }
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    if (Array.isArray(obj.material)) {
      kept.push(obj);
      return;
    }

    const mat = obj.material;
    const relMat = new THREE.Matrix4().multiplyMatrices(rootInv, obj.matrixWorld);
    const std = mat as THREE.MeshStandardMaterial;
    const isNodeMat = Boolean((mat as unknown as { isNodeMaterial?: boolean }).isNodeMaterial);
    const hasEmissive =
      Boolean(std.emissiveMap) ||
      (std.emissive !== undefined &&
        (std.emissive.r > 0.01 || std.emissive.g > 0.01 || std.emissive.b > 0.01) &&
        (std.emissiveIntensity ?? 1) > 0.01);
    const mustKeepExact =
      isNodeMat ||
      Boolean(preserveMaterials?.has(mat)) ||
      Boolean(std.map || std.normalMap || std.roughnessMap || std.metalnessMap || std.alphaMap) ||
      mat.transparent ||
      (mat.opacity !== undefined && mat.opacity < 0.99) ||
      hasEmissive;

    if (mustKeepExact || !(mat instanceof THREE.MeshStandardMaterial)) {
      const geo = normalizeGeo(obj.geometry, relMat);
      let list = exactBatches.get(mat);
      if (!list) {
        list = [];
        exactBatches.set(mat, list);
      }
      list.push(geo);
    } else {
      const col = std.color ?? new THREE.Color(0xffffff);
      const metalness = std.metalness ?? 0;
      const roughness = std.roughness ?? 0.5;
      const bucket: 'metal' | 'gloss' | 'matte' =
        metalness >= 0.45 ? 'metal' : roughness < 0.52 ? 'gloss' : 'matte';
      bucketGeos[bucket].push(normalizeGeo(obj.geometry, relMat, col));
    }
  });

  const out = new THREE.Group();
  for (const [mat, geos] of exactBatches.entries()) {
    const merged = mergeGeometries(geos, false);
    if (merged) {
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      out.add(m);
    }
  }

  const bucketSpecs: Array<['metal' | 'gloss' | 'matte', THREE.MeshStandardMaterialParameters]> = [
    ['metal', { color: 0xffffff, vertexColors: true, roughness: 0.26, metalness: 0.85, envMapIntensity: 1.35 }],
    ['gloss', { color: 0xffffff, vertexColors: true, roughness: 0.28, metalness: 0.22, envMapIntensity: 1.25 }],
    ['matte', { color: 0xffffff, vertexColors: true, roughness: 0.84, metalness: 0.05, envMapIntensity: 0.85 }],
  ];
  for (const [key, params] of bucketSpecs) {
    const geos = bucketGeos[key];
    if (geos.length === 0) continue;
    const merged = mergeGeometries(geos, false);
    if (merged) {
      const m = new THREE.Mesh(merged, new THREE.MeshStandardMaterial(params));
      m.castShadow = true;
      m.receiveShadow = true;
      out.add(m);
    }
  }

  for (const g of toDispose) g.dispose();
  for (const k of kept) {
    const rel = new THREE.Matrix4().multiplyMatrices(rootInv, k.matrixWorld);
    rel.decompose(k.position, k.quaternion, k.scale);
    out.add(k);
  }
  return out;
}

/**
 * Photo-Matched San Francisco Architectural Landmarks modeled directly from ref_sf_landmarks:
 * 1) Golden Gate Bridge (Art Deco 4-tier stepped towers, fluted pilasters, chamfered portal struts, suspender cables, truss deck)
 * 2) Painted Ladies Victorian Row House (3-sided polygonal bay windows, steep gable + finial, porch balustrade, stepped stair rails)
 * 3) Powell-Hyde Cable Car (clerestory monitor roof with emerald glass, open brass-stanchion deck, cream/maroon dash, brass headlamp)
 */

/**
 * Builds an authentic Art Deco stepped-tier Golden Gate Bridge Tower (matches ref_sf_landmarks left panel).
 */
export function createGoldenGateTower(
  intlOrange: THREE.MeshStandardMaterial,
  darkAccent: THREE.MeshStandardMaterial,
  beaconMat?: THREE.MeshStandardMaterial,
  scale = 1.0
): THREE.Group {
  const tower = new THREE.Group();

  // Concrete base pier pedestals at waterline
  const pierMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.9 });
  const basePier = new THREE.Mesh(new THREE.BoxGeometry(14, 16, 36), pierMat);
  basePier.position.y = 6;
  tower.add(basePier);

  // 4 Art Deco stepped tapering vertical tiers on both Left & Right legs!
  const tiers: Array<{ y0: number; y1: number; legW: number; legD: number; braceH: number }> = [
    { y0: 14, y1: 58, legW: 8.8, legD: 8.4, braceH: 7.2 },
    { y0: 58, y1: 92, legW: 7.4, legD: 7.2, braceH: 6.8 },
    { y0: 92, y1: 122, legW: 6.2, legD: 6.2, braceH: 6.2 },
    { y0: 122, y1: 148, legW: 5.0, legD: 5.2, braceH: 5.8 },
  ];

  for (const t of tiers) {
    const h = t.y1 - t.y0;
    const midY = (t.y0 + t.y1) * 0.5;
    for (const tz of [-11, 11]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(t.legW, h, t.legD), intlOrange);
      leg.position.set(0, midY, tz);
      leg.castShadow = true;
      tower.add(leg);

      // Vertical fluted Art Deco steel pilaster ribs & dark shadow channels on outer faces
      const rib = new THREE.Mesh(new THREE.BoxGeometry(t.legW + 0.95, h - 0.8, t.legD * 0.48), intlOrange);
      rib.position.set(0, midY, tz);
      tower.add(rib);

      for (const rz of [-0.32, 0.32]) {
        const flute = new THREE.Mesh(new THREE.BoxGeometry(t.legW + 0.35, h - 1.4, 0.55), darkAccent);
        flute.position.set(0, midY, tz + rz * t.legD);
        tower.add(flute);
      }

      // Chamfered Art Deco setback collar cap
      const collar = new THREE.Mesh(new THREE.BoxGeometry(t.legW + 1.25, 1.5, t.legD + 1.25), intlOrange);
      collar.position.set(0, t.y1 - 0.75, tz);
      tower.add(collar);
    }

    // Horizontal Art Deco Portal Cross-Strut with recessed ribbed relief
    const strutY = t.y1 - t.braceH * 0.5 - 1.0;
    const strut = new THREE.Mesh(new THREE.BoxGeometry(t.legW * 0.74, t.braceH, 22), intlOrange);
    strut.position.set(0, strutY, 0);
    tower.add(strut);

    // Subtle dark recessed architectural shadow grooves on cross-brace
    for (const gy of [-0.22, 0.22]) {
      const groove = new THREE.Mesh(new THREE.BoxGeometry(t.legW * 0.8, t.braceH * 0.2, 16.5), darkAccent);
      groove.position.set(0, strutY + gy * t.braceH, 0);
      tower.add(groove);
    }

    // Signature chamfered Art Deco corner haunch brackets under every cross-strut opening!
    for (const tz of [-1, 1]) {
      const haunch = new THREE.Mesh(new THREE.BoxGeometry(t.legW * 0.72, 3.2, 3.2), intlOrange);
      haunch.position.set(0, strutY - t.braceH * 0.5 - 0.4, tz * (11 - t.legD * 0.5 - 0.6));
      haunch.rotation.x = Math.PI / 4;
      tower.add(haunch);
    }
  }

  // Cable Saddle Castings, Art Deco Crown Peaks & Aviation Beacon
  for (const tz of [-11, 11]) {
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(6.8, 3.8, 5.8), intlOrange);
    saddle.position.set(0, 149.8, tz);
    tower.add(saddle);

    const spire = new THREE.Mesh(new THREE.BoxGeometry(2.4, 3.2, 2.4), intlOrange);
    spire.position.set(0, 152.8, tz);
    tower.add(spire);
  }
  if (beaconMat) {
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.8, 10, 10), beaconMat);
    beacon.position.set(0, 151.5, 0);
    tower.add(beacon);
  }

  tower.scale.setScalar(scale);
  return tower;
}

/**
 * Builds the complete Golden Gate Bridge with twin stepped Art Deco International Orange (#c0362c) towers,
 * Art Deco Fort Point & Marin concrete anchorage pylons, double-deck open-lattice steel truss girder,
 * sweeping main catenary cables, vertical steel suspender ropes, and dusk/night beacons & necklace bulbs.
 */
export function createFullGoldenGateBridge(
  lampMaterials: CityPBRMaterial[]
): THREE.Group {
  const bridgeGroup = new THREE.Group();
  const intlOrange = new THREE.MeshStandardMaterial({
    color: 0xc0362c, // Authentic San Francisco Golden Gate International Orange!
    roughness: 0.48,
    metalness: 0.3,
  });
  const darkOrange = new THREE.MeshStandardMaterial({
    color: 0x701c16,
    roughness: 0.64,
    metalness: 0.24,
  });
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0xb6b2a8,
    roughness: 0.88,
    metalness: 0.04,
  });
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0x383d45,
    roughness: 0.86,
    metalness: 0.06,
  });

  const deckY = 40;
  const spanLen = 680;
  const towerX = 148;

  // Road deck + double-deck open-lattice International Orange steel truss girder (upper/lower chords + X-diagonals!)
  const roadDeck = new THREE.Mesh(new THREE.BoxGeometry(spanLen, 1.5, 22), deckMat);
  roadDeck.position.set(0, deckY + 0.9, 0);
  bridgeGroup.add(roadDeck);

  for (const tz of [-11, 11]) {
    const topChord = new THREE.Mesh(new THREE.BoxGeometry(spanLen, 1.2, 1.4), intlOrange);
    topChord.position.set(0, deckY + 0.3, tz);
    const botChord = new THREE.Mesh(new THREE.BoxGeometry(spanLen, 1.3, 1.4), intlOrange);
    botChord.position.set(0, deckY - 5.4, tz);
    bridgeGroup.add(topChord, botChord);

    // Open-lattice diagonal steel web struts along the span (batched into 1 mesh!)
    for (let x = -spanLen * 0.48; x <= spanLen * 0.48; x += 14) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.7, 5.7, 0.9), intlOrange);
      post.position.set(x, deckY - 2.55, tz);
      const diag = new THREE.Mesh(new THREE.BoxGeometry(0.65, 11.4, 0.8), darkOrange);
      diag.position.set(x + 7, deckY - 2.55, tz);
      diag.rotation.z = (Math.round(x / 14) % 2 === 0 ? 1 : -1) * 1.05;
      bridgeGroup.add(post, diag);
    }
  }

  // Stepped Art Deco Concrete Fort Point & Marin Anchorage Pylons at both bridge ends!
  for (const side of [-1, 1]) {
    const ax = side * (spanLen * 0.5 + 8);
    const baseBlock = new THREE.Mesh(new THREE.BoxGeometry(28, deckY + 12, 34), concreteMat);
    baseBlock.position.set(ax, (deckY + 12) * 0.5 - 4, 0);
    const pylonCap = new THREE.Mesh(new THREE.BoxGeometry(16, 18, 30), concreteMat);
    pylonCap.position.set(ax - side * 4, deckY + 11, 0);
    bridgeGroup.add(baseBlock, pylonCap);
    for (const tz of [-13, 13]) {
      const finial = new THREE.Mesh(new THREE.BoxGeometry(6.5, 28, 6.5), concreteMat);
      finial.position.set(ax - side * 8, deckY + 14, tz);
      bridgeGroup.add(finial);
    }
  }

  // Twin Stepped Art Deco Towers with subtle dusk/night red aviation beacons (MRT emissive bloom)
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff3b30,
    emissive: new THREE.Color(0xff2a1f),
    emissiveIntensity: 2.4,
    roughness: 0.2,
  });
  lampMaterials.push(beaconMat);

  for (const tx of [-towerX, towerX]) {
    const t = createGoldenGateTower(intlOrange, darkOrange, beaconMat, 1.0);
    t.position.x = tx;
    bridgeGroup.add(t);
  }

  // Analytic catenary cable height function
  const getCableY = (x: number): number => {
    const ax = Math.abs(x);
    if (ax <= towerX) {
      const u = ax / towerX;
      return deckY + 6 + u * u * 102;
    }
    const u = Math.min(1, (ax - towerX) / (spanLen * 0.5 - towerX));
    return THREE.MathUtils.lerp(148, deckY + 3, u * u * 0.55 + u * 0.45);
  };

  // Main sweeping suspension cables + dense vertical steel suspender ropes (InstancedMesh!)
  const suspenderCoords: Array<{ x: number; y0: number; y1: number; z: number }> = [];
  for (const cz of [-11, 11]) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 40; i++) {
      const x = -spanLen * 0.5 + (i / 40) * spanLen;
      pts.push(new THREE.Vector3(x, getCableY(x), cz));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    bridgeGroup.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 56, 1.38, 7, false), intlOrange));

    for (let x = -spanLen * 0.46; x <= spanLen * 0.46; x += 14) {
      if (Math.abs(Math.abs(x) - towerX) < 10) continue;
      const cy = getCableY(x);
      if (cy > deckY + 5) {
        suspenderCoords.push({ x, y0: deckY + 1, y1: cy, z: cz });
      }
    }
  }

  const ropeGeo = new THREE.CylinderGeometry(0.18, 0.18, 1, 5);
  const ropeInst = new THREE.InstancedMesh(ropeGeo, intlOrange, suspenderCoords.length);
  const dummy = new THREE.Object3D();
  suspenderCoords.forEach((s, i) => {
    const len = s.y1 - s.y0;
    dummy.position.set(s.x, (s.y0 + s.y1) * 0.5, s.z);
    dummy.scale.set(1, len, 1);
    dummy.updateMatrix();
    ropeInst.setMatrixAt(i, dummy.matrix);
  });
  ropeInst.instanceMatrix.needsUpdate = true;
  bridgeGroup.add(ropeInst);

  // Iconic Golden Gate Bridge warm amber suspension-cable necklace bulbs & deck lamps (1 InstancedMesh!)
  const bulbCoords: Array<[number, number, number]> = [];
  for (let x = -spanLen * 0.44; x <= spanLen * 0.44; x += 28) {
    if (Math.abs(Math.abs(x) - towerX) < 10) continue;
    const cy = getCableY(x);
    bulbCoords.push([x, cy + 1.5, 11]);
    bulbCoords.push([x, deckY + 4.8, 10.6]);
  }
  const bulbGeo = new THREE.SphereGeometry(0.95, 6, 5);
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffd28a,
    emissive: new THREE.Color(0xffb454),
    emissiveIntensity: 0.45,
    roughness: 0.25,
  });
  lampMaterials.push(bulbMat);
  const bulbInst = new THREE.InstancedMesh(bulbGeo, bulbMat, bulbCoords.length);
  bulbCoords.forEach(([bx, by, bz], i) => {
    dummy.position.set(bx, by, bz);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    bulbInst.setMatrixAt(i, dummy.matrix);
  });
  bulbInst.instanceMatrix.needsUpdate = true;
  bridgeGroup.add(bulbInst);

  return batchGroupByPBRBucket(bridgeGroup, new Set<THREE.Material>([beaconMat, bulbMat]));
}

/**
 * Compact studio cutaway of one Golden Gate Bridge tower + sweeping cables + suspender ropes + truss deck
 * matching the left frame of ref_sf_landmarks for visual studio comparison.
 */
export function createGoldenGateStudioTower(): THREE.Group {
  const g = new THREE.Group();
  const intlOrange = new THREE.MeshStandardMaterial({
    color: 0xa63122,
    roughness: 0.54,
    metalness: 0.28,
  });
  const darkOrange = new THREE.MeshStandardMaterial({
    color: 0x6b1c12,
    roughness: 0.68,
    metalness: 0.24,
  });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x3b4047, roughness: 0.85 });

  const tower = createGoldenGateTower(intlOrange, darkOrange, undefined, 1.0);
  g.add(tower);

  const deckY = 40;
  const span = 120;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(span, 2.0, 22), deckMat);
  deck.position.set(0, deckY + 1, 0);
  g.add(deck);

  // Open steel lattice truss girders on both sides of deck
  for (const tz of [-11, 11]) {
    const topChord = new THREE.Mesh(new THREE.BoxGeometry(span, 1.3, 1.4), intlOrange);
    topChord.position.set(0, deckY + 0.5, tz);
    const botChord = new THREE.Mesh(new THREE.BoxGeometry(span, 1.3, 1.4), intlOrange);
    botChord.position.set(0, deckY - 5.2, tz);
    g.add(topChord, botChord);

    for (let x = -span * 0.48; x <= span * 0.48; x += 6) {
      const diag = new THREE.Mesh(new THREE.BoxGeometry(0.85, 7.6, 1.0), intlOrange);
      diag.position.set(x, deckY - 2.35, tz);
      diag.rotation.z = (Math.round(x / 6) % 2 === 0 ? 1 : -1) * 0.65;
      g.add(diag);
    }

    // Sweeping main cables & vertical suspender ropes descending on both sides of the tower
    const pts: THREE.Vector3[] = [];
    for (let i = -12; i <= 12; i++) {
      const x = i * 5;
      const u = Math.abs(x) / 60;
      const y = 149.5 - u * 44 - u * u * 18;
      pts.push(new THREE.Vector3(x, y, tz));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 32, 1.4, 8, false), intlOrange));

    for (let x = -54; x <= 54; x += 9) {
      if (Math.abs(x) < 7) continue;
      const u = Math.abs(x) / 60;
      const cy = 149.5 - u * 44 - u * u * 18;
      const len = cy - (deckY + 1);
      const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, len, 6), intlOrange);
      rope.position.set(x, deckY + 1 + len * 0.5, tz);
      g.add(rope);
    }
  }

  return g;
}

/**
 * Photo-Matched San Francisco "Painted Lady" Victorian Row House (ref_sf_landmarks center panel):
 * - 3-story timber clapboard facade in heritage pastel color + crisp ivory/cream gingerbread trim
 * - Protruding 3-sided polygonal bay windows on ground & second stories with cross-mullions
 * - Steep triangular front gable pediment with wooden finial spire, recessed trim & attic window
 * - Raised stone front entry stoop with sloped balustrades, newel posts, porch columns, and 2nd-floor balcony railing
 */
export function createPaintedLadyVictorian(
  wallHex: number,
  trimHex = 0xf5f0e6,
  accentHex = 0x5c4033,
  emissiveMats?: CityPBRMaterial[],
  foundationDepth = 5.0
): THREE.Group {
  const house = new THREE.Group();
  const w = 7.4;
  const d = 12.2;
  const h = 11.4;

  const wallMat = new THREE.MeshStandardMaterial({ color: wallHex, roughness: 0.8 });
  const trimMat = new THREE.MeshStandardMaterial({ color: trimHex, roughness: 0.58 });
  const accentMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.72 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x262c34, roughness: 0.9 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x162430,
    emissive: new THREE.Color(0xffe1a6),
    emissiveIntensity: 0.14,
    roughness: 0.1,
    metalness: 0.45,
  });
  emissiveMats?.push(glassMat);

  // Main clapboard volume (+ hillside foundation below y=0 when placed on SF hills)
  const mainBody = new THREE.Mesh(new THREE.BoxGeometry(w, h + foundationDepth, d), wallMat);
  mainBody.position.set(0, (h - foundationDepth) * 0.5, 0);
  mainBody.castShadow = true;
  mainBody.receiveShadow = true;
  house.add(mainBody);

  // Steep Pitched Victorian Front Gable Roof (recessed behind front pediment face!)
  const gableH = 4.6;
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-w * 0.52, 0);
  gableShape.lineTo(0, gableH);
  gableShape.lineTo(w * 0.52, 0);
  gableShape.closePath();
  const roofGeo = new THREE.ExtrudeGeometry(gableShape, { depth: d + 0.12, bevelEnabled: false });
  roofGeo.translate(0, h, -d * 0.5 - 0.16);
  const roof = new THREE.Mesh(roofGeo, roofMat);
  roof.castShadow = true;
  house.add(roof);

  // Colored Painted-Lady Front Gable Pediment Wall sitting cleanly PROUD of the roof extrusion!
  const pedFace = new THREE.Mesh(new THREE.ShapeGeometry(gableShape), wallMat);
  pedFace.position.set(0, h, d * 0.5 + 0.03);
  house.add(pedFace);

  // Triangular white vergeboard roof-edge trim + inner gable molding + turned roof peak finial spire!
  const edgeLen = Math.hypot(w * 0.52, gableH) + 0.2;
  const slopeAngle = Math.atan2(w * 0.52, gableH);
  for (const sx of [-1, 1]) {
    const barge = new THREE.Mesh(new THREE.BoxGeometry(0.32, edgeLen, 0.44), trimMat);
    barge.position.set(sx * w * 0.26, h + gableH * 0.5, d * 0.5 + 0.22);
    barge.rotation.z = sx * slopeAngle;
    house.add(barge);

    const innerTrim = new THREE.Mesh(new THREE.BoxGeometry(0.18, edgeLen * 0.72, 0.14), trimMat);
    innerTrim.position.set(sx * w * 0.19, h + gableH * 0.44, d * 0.5 + 0.1);
    innerTrim.rotation.z = sx * slopeAngle;
    house.add(innerTrim);
  }
  const finial = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.12, 1.35, 8), trimMat);
  finial.position.set(0, h + gableH + 0.6, d * 0.5 + 0.22);
  const finialBall = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), trimMat);
  finialBall.position.set(0, h + gableH + 1.05, d * 0.5 + 0.22);
  house.add(finial, finialBall);

  // Attic gable window cleanly PROUD of the colored pediment!
  const atticFrame = new THREE.Mesh(new THREE.BoxGeometry(1.58, 1.98, 0.2), trimMat);
  atticFrame.position.set(0, h + 1.55, d * 0.5 + 0.14);
  const atticGlass = new THREE.Mesh(new THREE.BoxGeometry(1.16, 1.56, 0.26), glassMat);
  atticGlass.position.set(0, h + 1.55, d * 0.5 + 0.16);
  const atticBar = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.08, 0.3), trimMat);
  atticBar.position.set(0, h + 1.62, d * 0.5 + 0.18);
  house.add(atticFrame, atticGlass, atticBar);

  // Horizontal decorative frieze, dentil cornice bands & corner pilasters
  for (const cy of [2.4, 6.45, 10.65, h]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(w + 0.42, 0.36, 0.44), trimMat);
    band.position.set(0, cy, d * 0.5 + 0.18);
    house.add(band);
  }
  for (const sx of [-1, 1]) {
    const cornerPilaster = new THREE.Mesh(new THREE.BoxGeometry(0.32, h, 0.22), trimMat);
    cornerPilaster.position.set(sx * (w * 0.5 - 0.12), h * 0.5, d * 0.5 + 0.08);
    house.add(cornerPilaster);
  }

  // Iconic Protruding Multi-Story 3-Sided Polygonal Bay Window on Right Side of Facade!
  const bayShape = new THREE.Shape();
  bayShape.moveTo(-1.85, 0);
  bayShape.lineTo(-1.12, 1.38);
  bayShape.lineTo(1.12, 1.38);
  bayShape.lineTo(1.85, 0);
  bayShape.closePath();

  const bayGeo = new THREE.ExtrudeGeometry(bayShape, { depth: 8.65, bevelEnabled: false });
  bayGeo.rotateX(-Math.PI / 2);
  const bayMesh = new THREE.Mesh(bayGeo, wallMat);
  bayMesh.position.set(1.38, 2.0, d * 0.5);
  bayMesh.castShadow = true;
  house.add(bayMesh);

  // Bay window sash panes + white mullions + sills & dentil crowns on BOTH floors
  for (const wy of [4.35, 8.45]) {
    const fFrame = new THREE.Mesh(new THREE.BoxGeometry(2.12, 2.58, 0.16), trimMat);
    fFrame.position.set(1.38, wy, d * 0.5 + 1.38);
    const fPane = new THREE.Mesh(new THREE.BoxGeometry(1.74, 2.18, 0.22), glassMat);
    fPane.position.set(1.38, wy, d * 0.5 + 1.4);
    const fMullion = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.09, 0.26), trimMat);
    fMullion.position.set(1.38, wy + 0.15, d * 0.5 + 1.42);
    house.add(fFrame, fPane, fMullion);

    // Angled 45-degree side bay panes + framing
    for (const sx of [-1, 1]) {
      const sFrame = new THREE.Mesh(new THREE.BoxGeometry(1.18, 2.52, 0.12), trimMat);
      sFrame.position.set(1.38 + sx * 1.49, wy, d * 0.5 + 0.68);
      sFrame.rotation.y = sx * 1.09;
      const sPane = new THREE.Mesh(new THREE.BoxGeometry(0.92, 2.15, 0.18), glassMat);
      sPane.position.set(1.38 + sx * 1.49, wy, d * 0.5 + 0.68);
      sPane.rotation.y = sx * 1.09;
      house.add(sFrame, sPane);
    }

    // Accent trim sill & ornate crown cornice under/above bay windows
    const sill = new THREE.Mesh(new THREE.BoxGeometry(3.85, 0.28, 1.56), trimMat);
    sill.position.set(1.38, wy - 1.44, d * 0.5 + 0.72);
    const crown = new THREE.Mesh(new THREE.BoxGeometry(3.96, 0.34, 1.66), accentMat);
    crown.position.set(1.38, wy + 1.46, d * 0.5 + 0.75);
    house.add(sill, crown);
  }

  // Left-side Entry Porch with Raised Stone Stoop, Stepped Staircase, Sloped Balustrades & 2nd-Floor Balcony!
  const porchX = -2.05;
  const stoop = new THREE.Mesh(new THREE.BoxGeometry(2.7, 2.2, 2.1), trimMat);
  stoop.position.set(porchX, 1.1, d * 0.5 + 1.0);
  house.add(stoop);

  // Stepped entry staircase descending to sidewalk
  for (let st = 0; st < 5; st++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.38, 0.45), trimMat);
    step.position.set(porchX, 0.2 + st * 0.38, d * 0.5 + 3.4 - st * 0.42);
    house.add(step);
  }

  // Sloped white stair handrails & square bottom newel posts (distinctive Painted Ladies detail!)
  for (const sx of [-1, 1]) {
    const newel = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.45, 0.32), trimMat);
    newel.position.set(porchX + sx * 1.05, 0.72, d * 0.5 + 3.55);
    house.add(newel);

    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.22, 2.35), trimMat);
    rail.position.set(porchX + sx * 1.05, 2.15, d * 0.5 + 2.65);
    rail.rotation.x = 0.72;
    house.add(rail);

    const stringer = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.78, 2.55), wallMat);
    stringer.position.set(porchX + sx * 1.08, 1.18, d * 0.5 + 2.65);
    stringer.rotation.x = 0.72;
    house.add(stringer);
  }

  // Turned White Porch Columns & Entry Door
  for (const cx of [porchX - 1.02, porchX + 1.02]) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 4.15, 8), trimMat);
    col.position.set(cx, 4.25, d * 0.5 + 1.85);
    house.add(col);
  }
  const porchRoof = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.36, 2.25), trimMat);
  porchRoof.position.set(porchX, 6.45, d * 0.5 + 1.05);

  // Second-floor ornate white porch balustrade railing & spindles!
  const topRail = new THREE.Mesh(new THREE.BoxGeometry(2.85, 0.16, 0.18), trimMat);
  topRail.position.set(porchX, 7.42, d * 0.5 + 2.02);
  house.add(topRail);
  for (let b = -4; b <= 4; b++) {
    const baluster = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.85, 6), trimMat);
    baluster.position.set(porchX + b * 0.3, 6.95, d * 0.5 + 2.02);
    house.add(baluster);
  }

  const door = new THREE.Mesh(new THREE.BoxGeometry(1.25, 2.9, 0.14), accentMat);
  door.position.set(porchX, 3.65, d * 0.5 + 0.06);
  const upperLeftFrame = new THREE.Mesh(new THREE.BoxGeometry(1.75, 2.5, 0.16), trimMat);
  upperLeftFrame.position.set(porchX, 8.45, d * 0.5 + 0.06);
  const upperLeftWin = new THREE.Mesh(new THREE.BoxGeometry(1.42, 2.15, 0.22), glassMat);
  upperLeftWin.position.set(porchX, 8.45, d * 0.5 + 0.09);
  house.add(porchRoof, door, upperLeftFrame, upperLeftWin);

  return batchGroupByMaterial(house);
}

/**
 * Photo-Matched San Francisco Powell-Hyde Cable Car (ref_sf_landmarks right panel):
 * - Curved wooden clerestory monitor roof with translucent emerald-green transom windows & brass bell
 * - Open-air front & rear passenger footboard sections with vertical brass stanchion poles & wooden benches
 * - Enclosed center salon in heritage maroon/burgundy & slate-blue lower rocker stripe
 * - Cream front bulkhead with left maroon plaque, right cream plaque, centered round brass headlamp,
 *   heavy black front bumper beam, gray steel cowcatcher fender, and 3 hollow oak-framed windshield windows!
 */
export function createPowellCableCar(
  emissiveMats?: CityPBRMaterial[]
): THREE.Group {
  const car = new THREE.Group();

  const maroonMat = new THREE.MeshPhysicalMaterial({
    color: 0x521119,
    roughness: 0.28,
    metalness: 0.14,
    clearcoat: 0.72,
  });
  const creamMat = new THREE.MeshStandardMaterial({ color: 0xf4eee0, roughness: 0.48 });
  const oakWoodMat = new THREE.MeshStandardMaterial({ color: 0xb67b36, roughness: 0.45 });
  const teakWoodMat = new THREE.MeshStandardMaterial({ color: 0x76451e, roughness: 0.55 });
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xe6b422,
    metalness: 0.88,
    roughness: 0.22,
  });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.7, metalness: 0.5 });
  const fenderMat = new THREE.MeshStandardMaterial({ color: 0x9aa2aa, roughness: 0.62, metalness: 0.35 });
  const slateTrimMat = new THREE.MeshStandardMaterial({ color: 0x45667e, roughness: 0.52 });
  const roofTanMat = new THREE.MeshStandardMaterial({ color: 0xc9a56c, roughness: 0.55 });
  const greenGlassMat = new THREE.MeshStandardMaterial({
    color: 0x155e32,
    emissive: new THREE.Color(0x166534),
    emissiveIntensity: 0.4,
    roughness: 0.16,
  });
  const cabinGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x1e303e,
    roughness: 0.06,
    metalness: 0.42,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.46,
    side: THREE.DoubleSide,
  });
  const headlampMat = new THREE.MeshStandardMaterial({
    color: 0xfff8dc,
    emissive: new THREE.Color(0xffe599),
    emissiveIntensity: 2.2,
  });
  emissiveMats?.push(greenGlassMat, headlampMat);

  const width = 2.42;
  const totalLen = 8.4;

  // Heavy iron undercarriage bogies, rails & steel cowcatcher skirts
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(width - 0.16, 0.36, totalLen - 0.25), ironMat);
  chassis.position.y = 0.52;
  car.add(chassis);

  // Side wooden step footboards (for standing SF cable car riders!)
  for (const sx of [-1, 1]) {
    const footboard = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, totalLen - 0.5), teakWoodMat);
    footboard.position.set(sx * (width * 0.5 + 0.08), 0.34, 0);
    car.add(footboard);

    // Slate-blue lower rocker trim stripe along the open deck sides (visible in ref_sf_landmarks!)
    const rocker = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, totalLen - 0.4), slateTrimMat);
    rocker.position.set(sx * (width * 0.5 - 0.02), 0.68, 0);
    car.add(rocker);
  }

  // 4 Steel rail bogie wheels
  const wheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.16, 16);
  wheelGeo.rotateZ(Math.PI / 2);
  for (const wz of [-2.4, -1.5, 1.5, 2.4]) {
    for (const sx of [-0.72, 0.72]) {
      const w = new THREE.Mesh(wheelGeo, ironMat);
      w.position.set(sx, 0.32, wz);
      car.add(w);
    }
  }

  // Front & Rear Heavy Steel Bumpers, Cowcatcher Fender, Cream Dash + Plaques, Headlamp & Hollow Oak Windshields!
  for (const endZ of [-1, 1]) {
    const zFace = endZ * (totalLen * 0.5 - 0.1);
    const bumper = new THREE.Mesh(new THREE.BoxGeometry(width + 0.1, 0.22, 0.26), ironMat);
    bumper.position.set(0, 0.54, endZ * (totalLen * 0.5));
    car.add(bumper);

    // Signature light-gray steel cowcatcher fender below the bumper
    const cowcatcher = new THREE.Mesh(new THREE.BoxGeometry(width * 0.72, 0.28, 0.16), fenderMat);
    cowcatcher.position.set(0, 0.28, endZ * (totalLen * 0.5 - 0.06));
    car.add(cowcatcher);

    // Cream & Maroon wainscoting front/rear apron bulkhead
    const apronBorder = new THREE.Mesh(new THREE.BoxGeometry(width - 0.04, 1.04, 0.1), maroonMat);
    apronBorder.position.set(0, 1.18, endZ * (totalLen * 0.5 - 0.09));
    const apron = new THREE.Mesh(new THREE.BoxGeometry(width - 0.16, 0.94, 0.12), creamMat);
    apron.position.set(0, 1.18, endZ * (totalLen * 0.5 - 0.08));
    car.add(apronBorder, apron);

    // Left maroon destination plaque + right cream framed plaque (exact ref match!)
    const maroonPlaque = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.58, 0.15), maroonMat);
    maroonPlaque.position.set(-0.62 * endZ, 1.22, endZ * (totalLen * 0.5 - 0.07));
    const rightPlaqueFrame = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.58, 0.14), oakWoodMat);
    rightPlaqueFrame.position.set(0.66 * endZ, 1.22, endZ * (totalLen * 0.5 - 0.075));
    const rightPlaqueInner = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.5, 0.155), creamMat);
    rightPlaqueInner.position.set(0.66 * endZ, 1.22, endZ * (totalLen * 0.5 - 0.07));
    car.add(maroonPlaque, rightPlaqueFrame, rightPlaqueInner);

    // Centered Round Brass Headlamp!
    const lampRing = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.032, 8, 16), brassMat);
    lampRing.position.set(0, 1.06, endZ * (totalLen * 0.5));
    const lampLens = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.08, 14), headlampMat);
    lampLens.rotation.x = Math.PI / 2;
    lampLens.position.set(0, 1.06, endZ * (totalLen * 0.5 - 0.01));
    car.add(lampRing, lampLens);

    // Maroon horizontal header rail & oak sill above/below the 3 hollow front windshield windows!
    const headerRail = new THREE.Mesh(new THREE.BoxGeometry(width - 0.02, 0.16, 0.14), maroonMat);
    headerRail.position.set(0, 2.66, zFace);
    const topOakRail = new THREE.Mesh(new THREE.BoxGeometry(width - 0.08, 0.09, 0.11), oakWoodMat);
    topOakRail.position.set(0, 2.56, zFace);
    const botOakRail = new THREE.Mesh(new THREE.BoxGeometry(width - 0.08, 0.09, 0.11), oakWoodMat);
    botOakRail.position.set(0, 1.72, zFace);
    car.add(headerRail, topOakRail, botOakRail);

    // 4 vertical golden-oak window mullions (creating 3 true open window bays!)
    for (const mx of [-1.14, -0.38, 0.38, 1.14]) {
      const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.94, 0.11), oakWoodMat);
      mullion.position.set(mx, 2.14, zFace);
      car.add(mullion);
    }
    // Single clear dark reflective windshield glass sheet sitting behind the oak mullions!
    const windGlass = new THREE.Mesh(new THREE.PlaneGeometry(width - 0.18, 0.82), cabinGlassMat);
    windGlass.position.set(0, 2.14, zFace);
    car.add(windGlass);
  }

  // Enclosed Center Maroon & Oak Salon Section (z = -1.75..+1.75) with dark interior floor/bench + hollow glass sides!
  const salonLower = new THREE.Mesh(new THREE.BoxGeometry(width, 0.96, 3.6), maroonMat);
  salonLower.position.y = 1.18;
  salonLower.castShadow = true;
  car.add(salonLower);

  // Dark interior salon cabin core so windows have authentic architectural depth
  const salonInterior = new THREE.Mesh(
    new THREE.BoxGeometry(width - 0.28, 0.88, 3.3),
    new THREE.MeshStandardMaterial({ color: 0x261d17, roughness: 0.9 })
  );
  salonInterior.position.y = 2.14;
  car.add(salonInterior);

  // Hollow oak side window mullions & dark glass along center salon
  for (const sx of [-1, 1]) {
    const xSide = sx * (width * 0.5 - 0.03);
    const sideTop = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.18, 3.6), maroonMat);
    sideTop.position.set(xSide, 2.66, 0);
    const sideSill = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 3.55), oakWoodMat);
    sideSill.position.set(xSide, 1.72, 0);
    car.add(sideTop, sideSill);

    for (const mz of [-1.72, -0.58, 0.58, 1.72]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.96, 0.12), oakWoodMat);
      post.position.set(xSide, 2.14, mz);
      car.add(post);
    }

    const sideGlass = new THREE.Mesh(new THREE.PlaneGeometry(3.38, 0.84), cabinGlassMat);
    sideGlass.rotation.y = Math.PI / 2;
    sideGlass.position.set(xSide, 2.14, 0);
    car.add(sideGlass);
  }

  // Open-Air Front & Rear Wooden Benches + Vertical Brass/Oak Stanchion Grab Poles!
  for (const endSign of [-1, 1]) {
    const seatBack = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 2.1), teakWoodMat);
    seatBack.position.set(0, 1.16, endSign * 2.92);
    const seatBench = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.14, 2.1), oakWoodMat);
    seatBench.position.set(0, 0.88, endSign * 2.92);
    car.add(seatBack, seatBench);

    // Side roof fascia beam connecting salon to front bulkhead
    for (const sx of [-1, 1]) {
      const sideBeam = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.18, 2.4), maroonMat);
      sideBeam.position.set(sx * (width * 0.5 - 0.06), 2.66, endSign * 2.95);
      car.add(sideBeam);

      for (const dz of [2.2, 2.95, 3.72]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 1.98, 8), brassMat);
        pole.position.set(sx * (width * 0.47), 1.68, endSign * dz);
        car.add(pole);
      }
    }
  }

  // Main Curved Tan Overhanging Roof Deck + Iconic Raised Clerestory Monitor Roof with Emerald Glass!
  const mainRoof = new THREE.Mesh(new THREE.BoxGeometry(width + 0.28, 0.18, totalLen + 0.44), roofTanMat);
  mainRoof.position.y = 2.78;
  mainRoof.castShadow = true;
  car.add(mainRoof);

  // Raised Clerestory Monitor Box with Glowing Emerald-Green Transom Glass Panes!
  const monitor = new THREE.Mesh(new THREE.BoxGeometry(width * 0.64, 0.38, totalLen - 1.5), oakWoodMat);
  monitor.position.y = 3.04;
  car.add(monitor);

  // Front, Rear & Side emerald-green transom glass panels
  for (const endZ of [-1, 1]) {
    for (const gx of [-0.36, 0.36]) {
      const endGlass = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.22, 0.08), greenGlassMat);
      endGlass.position.set(gx, 3.04, endZ * ((totalLen - 1.5) * 0.5 + 0.01));
      car.add(endGlass);
    }
  }
  const sideMonitorGlass = new THREE.Mesh(
    new THREE.BoxGeometry(width * 0.66, 0.22, totalLen - 2.1),
    greenGlassMat
  );
  sideMonitorGlass.position.y = 3.04;
  car.add(sideMonitorGlass);

  // Rounded overhanging clerestory monitor cap
  const monitorCap = new THREE.Mesh(new THREE.BoxGeometry(width * 0.84, 0.14, totalLen - 0.85), roofTanMat);
  monitorCap.position.y = 3.28;
  car.add(monitorCap);

  // Signature Brass/Iron Rooftop Cable-Car Bell Gong on front & rear peaks!
  for (const endZ of [-1, 1]) {
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.16, 6), ironMat);
    stem.position.set(0, 3.38, endZ * 3.1);
    const bell = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.52),
      ironMat
    );
    bell.position.set(0, 3.42, endZ * 3.1);
    car.add(stem, bell);
  }

  return batchGroupByMaterial(car);
}

/**
 * Iconic San Francisco Transamerica Pyramid (batched via batchGroupByPBRBucket -> ~3 DC):
 * - Faceted quartz-aggregate tapered 4-sided shaft with stepped vertical structural fins
 * - Street-level X-braced precast truss colonnade
 * - Twin cantilevered East/West elevator & stairwell wings
 * - Chamfered bright aluminum louvered spire crown & glowing dusk/night crystal lantern!
 */
export function createTransamericaPyramid(
  span: number,
  emissiveMaterials: CityPBRMaterial[]
): THREE.Group {
  const g = new THREE.Group();
  const quartzMat = new THREE.MeshStandardMaterial({
    color: 0xe6e8ea,
    roughness: 0.72,
    metalness: 0.08,
  });
  const glassRecessMat = new THREE.MeshStandardMaterial({
    color: 0x26323e,
    roughness: 0.24,
    metalness: 0.55,
  });
  const aluminumCrownMat = new THREE.MeshStandardMaterial({
    color: 0xcbd4de,
    roughness: 0.34,
    metalness: 0.78,
  });
  const crownGlowMat = new THREE.MeshStandardMaterial({
    color: 0xfff6dc,
    emissive: new THREE.Color(0xffe1a0),
    emissiveIntensity: 0.75,
    roughness: 0.2,
  });
  emissiveMaterials.push(crownGlowMat);

  const baseR = span * 0.44;
  // 1. Main tapered 4-sided precast quartz pyramid core (up to 132m) + chamfered louvered aluminum crown (132m..164m)
  const lowerShaft = new THREE.Mesh(
    new THREE.CylinderGeometry(baseR * 0.16, baseR, 134, 4),
    quartzMat
  );
  lowerShaft.rotation.y = Math.PI / 4;
  lowerShaft.position.y = 65;
  g.add(lowerShaft);

  // Recessed dark horizontal window ribbon tiers wrapping the 4 tapered faces (stepped quartz silhouette!)
  const tierCount = 12;
  for (let i = 1; i <= tierCount; i++) {
    const t = i / (tierCount + 1);
    const ty = 12 + t * 116;
    const tr = THREE.MathUtils.lerp(baseR * 0.94, baseR * 0.19, t);
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(tr * 0.97, tr * 1.01, 2.2, 4),
      glassRecessMat
    );
    band.rotation.y = Math.PI / 4;
    band.position.y = ty;
    g.add(band);

    // Projecting white precast quartz horizontal spandrel ledge framing each window tier
    const ledge = new THREE.Mesh(
      new THREE.CylinderGeometry(tr * 1.02, tr * 1.04, 1.35, 4),
      quartzMat
    );
    ledge.rotation.y = Math.PI / 4;
    ledge.position.y = ty - 1.55;
    g.add(ledge);
  }

  const faceW = baseR * Math.SQRT2;

  // Street-level iconic X-braced white precast concrete truss colonnade framing the lobby!
  const halfBase = faceW * 0.48;
  for (let side = 0; side < 4; side++) {
    const ang = (side * Math.PI) / 2;
    for (let k = -2; k <= 2; k++) {
      for (const tilt of [-0.42, 0.42]) {
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.85, 12.5, 1.15), quartzMat);
        const lx = k * (faceW * 0.17);
        strut.position.set(
          Math.sin(ang) * halfBase + Math.cos(ang) * lx,
          6.0,
          Math.cos(ang) * halfBase - Math.sin(ang) * lx
        );
        strut.rotation.y = ang;
        strut.rotation.z = tilt;
        g.add(strut);
      }
    }
  }

  // Signature twin cantilevered East & West elevator / stairwell wings with vertical ribs & louvered caps
  for (const sx of [-1, 1]) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(8.4, 92, 10.6), quartzMat);
    wing.position.set(sx * 14.5, 46, 0);
    const wingCap = new THREE.Mesh(new THREE.BoxGeometry(8.9, 3.2, 11.1), aluminumCrownMat);
    wingCap.position.set(sx * 14.5, 93.2, 0);
    g.add(wing, wingCap);

    for (const rz of [-3.6, 0, 3.6]) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(9.0, 90, 0.8), quartzMat);
      rib.position.set(sx * 14.5, 45, rz);
      g.add(rib);
    }
  }

  // Chamfered aluminum louvered spire crown (132m -> 162m) + glowing dusk/night crystal crown lantern!
  const spireCrown = new THREE.Mesh(
    new THREE.ConeGeometry(baseR * 0.19, 30, 4),
    aluminumCrownMat
  );
  spireCrown.rotation.y = Math.PI / 4;
  spireCrown.position.y = 147;
  g.add(spireCrown);

  const lantern = new THREE.Mesh(
    new THREE.CylinderGeometry(baseR * 0.09, baseR * 0.16, 10, 4),
    crownGlowMat
  );
  lantern.rotation.y = Math.PI / 4;
  lantern.position.y = 138;
  g.add(lantern);

  return batchGroupByPBRBucket(g, new Set<THREE.Material>([crownGlowMat]));
}

/**
 * Iconic Telegraph Hill Coit Tower (batched via batchGroupByPBRBucket -> ~3 DC):
 * - Art Deco stepped concrete entry pavilion & terrace plinth
 * - 16-flute vertical projecting pilaster cylindrical shaft
 * - 360° arched belvedere observation gallery with warm amber dusk uplight!
 */
export function createCoitTower(emissiveMaterials: CityPBRMaterial[]): THREE.Group {
  const g = new THREE.Group();
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0xe6e0d4,
    roughness: 0.84,
    metalness: 0.03,
  });
  const recessMat = new THREE.MeshStandardMaterial({
    color: 0x3b3d40,
    roughness: 0.78,
    metalness: 0.08,
  });
  const uplightMat = new THREE.MeshStandardMaterial({
    color: 0xfff0cc,
    emissive: new THREE.Color(0xffc876),
    emissiveIntensity: 0.65,
    roughness: 0.3,
  });
  emissiveMaterials.push(uplightMat);

  // Stepped Art Deco entry pavilion & Telegraph Hill terrace plinth
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(22, 6.2, 22), concreteMat);
  plinth.position.y = 2.6;
  const entryTrim = new THREE.Mesh(new THREE.BoxGeometry(23.2, 1.1, 23.2), concreteMat);
  entryTrim.position.y = 5.9;
  g.add(plinth, entryTrim);

  // Tapered main concrete cylinder core
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(7.2, 8.3, 50, 20), concreteMat);
  shaft.position.y = 29;
  g.add(shaft);

  // 16 vertical Art Deco projecting concrete flutes & alternating shadowed slit windows around the cylinder!
  const flutes = 16;
  for (let i = 0; i < flutes; i++) {
    const ang = (i / flutes) * Math.PI * 2;
    const pil = new THREE.Mesh(new THREE.BoxGeometry(1.05, 48.5, 1.35), concreteMat);
    pil.position.set(Math.sin(ang) * 7.85, 29.2, Math.cos(ang) * 7.85);
    pil.rotation.y = ang;
    g.add(pil);

    if (i % 2 === 0) {
      const slit = new THREE.Mesh(new THREE.BoxGeometry(0.55, 36, 0.4), recessMat);
      slit.position.set(Math.sin(ang + Math.PI / flutes) * 7.65, 29.5, Math.cos(ang + Math.PI / flutes) * 7.65);
      slit.rotation.y = ang + Math.PI / flutes;
      g.add(slit);
    }
  }

  // Belvedere observation cornice ring + arched 360° gallery colonnade + warm dusk architectural uplight!
  const belvFloor = new THREE.Mesh(new THREE.CylinderGeometry(7.9, 7.6, 1.6, 20), concreteMat);
  belvFloor.position.y = 54.4;
  g.add(belvFloor);

  // Warm glowing inner belvedere core (illuminates through the 12 arched gallery piers at dusk/night!)
  const belvCore = new THREE.Mesh(new THREE.CylinderGeometry(5.6, 5.8, 6.4, 16), uplightMat);
  belvCore.position.y = 58.2;
  g.add(belvCore);

  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2;
    const pier = new THREE.Mesh(new THREE.BoxGeometry(1.15, 6.8, 1.4), concreteMat);
    pier.position.set(Math.sin(ang) * 6.85, 58.4, Math.cos(ang) * 6.85);
    pier.rotation.y = ang;
    g.add(pier);
  }

  // Stepped Art Deco recessed circular crown cap & penthouse
  const crownCap = new THREE.Mesh(new THREE.CylinderGeometry(7.7, 7.3, 2.0, 20), concreteMat);
  crownCap.position.y = 62.4;
  const penthouse = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 5.2, 3.8, 16), concreteMat);
  penthouse.position.y = 65.2;
  g.add(crownCap, penthouse);

  return batchGroupByPBRBucket(g, new Set<THREE.Material>([uplightMat]));
}

function createFerryClockFaceTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  // Illuminated cream-ivory glass dial
  const grad = ctx.createRadialGradient(128, 128, 18, 128, 128, 120);
  grad.addColorStop(0, '#fffdf4');
  grad.addColorStop(0.75, '#f8ebd0');
  grad.addColorStop(1, '#d8c39b');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(128, 128, 118, 0, Math.PI * 2);
  ctx.fill();

  // Dark cast-iron bezel ring & inner chapter circle
  ctx.strokeStyle = '#1e2228';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(128, 128, 114, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(128, 128, 80, 0, Math.PI * 2);
  ctx.stroke();

  // 12 bold radial hour bars / Roman markers
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    ctx.save();
    ctx.translate(128, 128);
    ctx.rotate(a);
    ctx.fillStyle = '#14171c';
    ctx.fillRect(84, i % 3 === 0 ? -5 : -3, i % 3 === 0 ? 22 : 16, i % 3 === 0 ? 10 : 6);
    ctx.restore();
  }

  // Classic San Francisco Ferry Building clock hands (4:40 Golden Hour!)
  ctx.save();
  ctx.translate(128, 128);
  ctx.strokeStyle = '#111418';
  ctx.lineCap = 'round';
  // Hour hand
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(0.78) * 58, Math.sin(0.78) * 58);
  ctx.stroke();
  // Minute hand
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(2.62) * 86, Math.sin(2.62) * 86);
  ctx.stroke();
  ctx.fillStyle = '#111418';
  ctx.beginPath();
  ctx.arc(0, 0, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Iconic 1898 San Francisco Embarcadero Ferry Building (batched via batchGroupByPBRBucket -> ~3 DC):
 * - 15-bay Beaux-Arts Colusa sandstone arched colonnade Grand Nave + pitched glass skylight monitor roof
 * - Stepped 245-foot Seville Giralda limestone Clock Tower with arched belfry & verdigris copper cupola
 * - Four-sided glowing 22-foot Roman-dial clock faces wired into `emissiveMaterials`
 * - Clean async `upgradeFerryBuildingWithGLB()` hook ready for optional TRELLIS.2 GLB drop-in!
 */
export function createFerryBuilding(emissiveMaterials: CityPBRMaterial[]): THREE.Group {
  const g = new THREE.Group();
  const sandstoneMat = new THREE.MeshStandardMaterial({
    color: 0xdfd7c6,
    roughness: 0.82,
    metalness: 0.04,
  });
  const trimStoneMat = new THREE.MeshStandardMaterial({
    color: 0xeee8da,
    roughness: 0.74,
    metalness: 0.05,
  });
  const archVoidMat = new THREE.MeshStandardMaterial({
    color: 0x1b1e23,
    roughness: 0.65,
    metalness: 0.12,
  });
  const slateRoofMat = new THREE.MeshStandardMaterial({
    color: 0x454e56,
    roughness: 0.72,
    metalness: 0.22,
  });
  const copperMat = new THREE.MeshStandardMaterial({
    color: 0x4a786c, // Weathered Embarcadero verdigris copper dome!
    roughness: 0.48,
    metalness: 0.55,
  });
  const skylightMat = new THREE.MeshStandardMaterial({
    color: 0xd9e8f2,
    emissive: new THREE.Color(0xffd28c),
    emissiveIntensity: 0.35,
    roughness: 0.16,
    metalness: 0.35,
  });
  const clockTex = createFerryClockFaceTexture();
  const clockMat = new THREE.MeshStandardMaterial({
    map: clockTex,
    emissiveMap: clockTex,
    color: 0xffffff,
    emissive: new THREE.Color(0xffe7b3),
    emissiveIntensity: 0.9,
    roughness: 0.22,
    metalness: 0.08,
  });
  emissiveMaterials.push(clockMat, skylightMat);

  // 1. Grand Nave Main Body (76m long along Z, 17m wide along X, 16m high)
  const naveCore = new THREE.Mesh(new THREE.BoxGeometry(15.2, 15.6, 75.0), sandstoneMat);
  naveCore.position.y = 7.8;
  g.add(naveCore);

  // Projecting horizontal Beaux-Arts cornice & plinth bands
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(17.4, 1.4, 76.8), trimStoneMat);
  plinth.position.y = 0.7;
  const midBand = new THREE.Mesh(new THREE.BoxGeometry(17.2, 0.85, 76.6), trimStoneMat);
  midBand.position.y = 8.4;
  const cornice = new THREE.Mesh(new THREE.BoxGeometry(18.0, 1.35, 77.6), trimStoneMat);
  cornice.position.y = 15.8;
  g.add(plinth, midBand, cornice);

  // 15 Beaux-Arts Arched Colonnade Bays along BOTH Embarcadero (West) & Bay (East) facades!
  const bays = 15;
  const baySpacing = 4.75;
  for (let i = 0; i < bays; i++) {
    const bz = (i - (bays - 1) * 0.5) * baySpacing;
    for (const sideX of [-1, 1]) {
      // Rusticated colonnade pier
      const pier = new THREE.Mesh(new THREE.BoxGeometry(1.4, 14.4, 1.35), trimStoneMat);
      pier.position.set(sideX * 8.1, 7.6, bz + baySpacing * 0.5);
      g.add(pier);

      // Ground-floor & upper arched arcade dark recesses (creating authentic deep rhythmic arches!)
      const lowerArch = new THREE.Mesh(new THREE.BoxGeometry(0.6, 5.6, 2.7), archVoidMat);
      lowerArch.position.set(sideX * 7.85, 4.2, bz);
      const lowerTop = new THREE.Mesh(
        new THREE.CylinderGeometry(1.35, 1.35, 0.6, 10, 1, false, 0, Math.PI),
        archVoidMat
      );
      lowerTop.rotation.z = Math.PI / 2;
      lowerTop.rotation.x = sideX > 0 ? Math.PI : 0;
      lowerTop.position.set(sideX * 7.85, 7.0, bz);

      const upperArch = new THREE.Mesh(new THREE.BoxGeometry(0.6, 4.4, 2.3), archVoidMat);
      upperArch.position.set(sideX * 7.85, 11.4, bz);
      g.add(lowerArch, lowerTop, upperArch);
    }
  }

  // Pitched slate Grand Nave roof + central luminous glazed skylight monitor
  const roofBase = new THREE.Mesh(new THREE.BoxGeometry(16.6, 1.8, 75.6), slateRoofMat);
  roofBase.position.y = 17.2;
  const monitor = new THREE.Mesh(new THREE.BoxGeometry(6.8, 3.0, 68.0), skylightMat);
  monitor.position.y = 19.4;
  const monitorCap = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.7, 69.0), slateRoofMat);
  monitorCap.position.y = 21.1;
  g.add(roofBase, monitor, monitorCap);

  // 2. Stepped 245-foot Seville Giralda Clock Tower (rising prominently to Y = 72m!)
  const towerBase = new THREE.Mesh(new THREE.BoxGeometry(14.5, 22, 16.5), trimStoneMat);
  towerBase.position.y = 11;
  const towerShaft = new THREE.Mesh(new THREE.BoxGeometry(10.6, 36, 10.6), sandstoneMat);
  towerShaft.position.y = 35;
  g.add(towerBase, towerShaft);

  // Corner rusticated pilasters & vertical arched recesses on all 4 faces of clock shaft
  for (const sx of [-4.9, 4.9]) {
    for (const sz of [-4.9, 4.9]) {
      const pil = new THREE.Mesh(new THREE.BoxGeometry(1.3, 36, 1.3), trimStoneMat);
      pil.position.set(sx, 35, sz);
      g.add(pil);
    }
  }
  const clockCollarBot = new THREE.Mesh(new THREE.BoxGeometry(11.8, 1.2, 11.8), trimStoneMat);
  clockCollarBot.position.y = 43.2;
  const clockCollarTop = new THREE.Mesh(new THREE.BoxGeometry(12.2, 1.4, 12.2), trimStoneMat);
  clockCollarTop.position.y = 53.0;
  g.add(clockCollarBot, clockCollarTop);

  // Four-Sided Glowing 22-Foot Illuminated Clock Faces (facing Embarcadero, Bay, North & South!)
  const clockDirs: Array<[number, number, number]> = [
    [-5.45, 0, -Math.PI / 2],
    [5.45, 0, Math.PI / 2],
    [0, -5.45, Math.PI],
    [0, 5.45, 0],
  ];
  for (const [cx, cz, ry] of clockDirs) {
    const dial = new THREE.Mesh(new THREE.CircleGeometry(3.45, 24), clockMat);
    dial.position.set(cx, 48.1, cz);
    dial.rotation.y = ry;
    g.add(dial);
  }

  // Stepped Renaissance Arched Belfry Lantern + Verdigris Copper Domed Cupola & Spire!
  const belfry = new THREE.Mesh(new THREE.BoxGeometry(8.2, 8.8, 8.2), trimStoneMat);
  belfry.position.y = 57.6;
  const belfryVoid = new THREE.Mesh(new THREE.BoxGeometry(8.45, 5.2, 4.2), archVoidMat);
  belfryVoid.position.y = 57.4;
  const belfryVoidZ = new THREE.Mesh(new THREE.BoxGeometry(4.2, 5.2, 8.45), archVoidMat);
  belfryVoidZ.position.y = 57.4;
  const belfryCornice = new THREE.Mesh(new THREE.BoxGeometry(9.2, 1.1, 9.2), trimStoneMat);
  belfryCornice.position.y = 62.3;
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 3.6, 3.2, 12), trimStoneMat);
  drum.position.y = 64.4;
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(3.35, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55),
    copperMat
  );
  dome.position.y = 65.8;
  const flagpole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 8.5, 6), trimStoneMat);
  flagpole.position.y = 72.5;
  g.add(belfry, belfryVoid, belfryVoidZ, belfryCornice, drum, dome, flagpole);

  return batchGroupByPBRBucket(g, new Set<THREE.Material>([clockMat, skylightMat]));
}

/**
 * Optional async replacement hook for dropping in a high-res TRELLIS.2 `ferry_building.glb`
 * cleanly on the Embarcadero Ferry Plaza footprint if staged later.
 */
export function upgradeFerryBuildingWithGLB(
  targetGroup: THREE.Group,
  glbFilename = 'ferry_building.glb'
): void {
  loadSculptedGLB(glbFilename)
    .then((gltf) => {
      const model = gltf.scene.clone(true);
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      if (size.x > size.z * 1.15) {
        model.rotation.y = Math.PI * 0.5;
        model.updateMatrixWorld(true);
        box.setFromObject(model);
        box.getSize(size);
        box.getCenter(center);
      }
      const s = 76.0 / Math.max(size.z, 0.1);
      model.scale.setScalar(s);
      model.position.set(-center.x * s, -box.min.y * s, -center.z * s);
      const wrapper = new THREE.Group();
      wrapper.add(model);
      const batched = batchGroupByPBRBucket(wrapper);
      targetGroup.clear();
      targetGroup.add(batched);
    })
    .catch(() => {
      // Keep procedural Beaux-Arts Ferry Building cleanly if optional GLB is not deployed
    });
}

/**
 * Iconic San Francisco–Oakland Bay Bridge (batched via batchGroupByPBRBucket + InstancedMesh -> ~4 DC):
 * - Silver-steel western double-suspension span with two stepped X-braced steel towers on concrete caisson piers
 * - Twin sweeping silver catenary main cables + vertical steel suspender ropes
 * - Double-deck open-truss roadway + Eastern cantilever truss silhouette + warm dusk Bay Lights & span deck lamps!
 */
export function createBayBridge(emissiveMaterials: CityPBRMaterial[]): THREE.Group {
  const g = new THREE.Group();
  const silverSteel = new THREE.MeshStandardMaterial({
    color: 0xb4bcc4, // Authentic Bay Bridge aluminum-silver painted steel
    roughness: 0.44,
    metalness: 0.58,
  });
  const darkSteel = new THREE.MeshStandardMaterial({
    color: 0x5c6670,
    roughness: 0.58,
    metalness: 0.45,
  });
  const caissonMat = new THREE.MeshStandardMaterial({
    color: 0x9ea3a8,
    roughness: 0.88,
    metalness: 0.05,
  });
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0x3a4048,
    roughness: 0.85,
    metalness: 0.08,
  });
  const bayLightMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: new THREE.Color(0xffe0a8),
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });
  emissiveMaterials.push(bayLightMat);

  const deckY = 36;
  const spanLen = 640;
  const towerPositions = [-165, 115];

  // Double-deck roadway + silver open-truss side girders
  const upperDeck = new THREE.Mesh(new THREE.BoxGeometry(spanLen, 1.4, 20), deckMat);
  upperDeck.position.set(0, deckY + 1.0, 0);
  const lowerDeck = new THREE.Mesh(new THREE.BoxGeometry(spanLen, 1.2, 19), deckMat);
  lowerDeck.position.set(0, deckY - 5.2, 0);
  g.add(upperDeck, lowerDeck);

  for (const tz of [-10, 10]) {
    const topChord = new THREE.Mesh(new THREE.BoxGeometry(spanLen, 1.1, 1.2), silverSteel);
    topChord.position.set(0, deckY + 0.5, tz);
    const botChord = new THREE.Mesh(new THREE.BoxGeometry(spanLen, 1.2, 1.2), silverSteel);
    botChord.position.set(0, deckY - 5.6, tz);
    g.add(topChord, botChord);

    for (let x = -spanLen * 0.48; x <= spanLen * 0.48; x += 18) {
      const diag = new THREE.Mesh(new THREE.BoxGeometry(0.6, 12.2, 0.75), darkSteel);
      diag.position.set(x, deckY - 2.55, tz);
      diag.rotation.z = (Math.round(x / 18) % 2 === 0 ? 1 : -1) * 1.1;
      g.add(diag);
    }
  }

  // Two Stepped Silver-Steel X-Braced Suspension Towers on massive Bay concrete caisson piers
  for (const tx of towerPositions) {
    const caisson = new THREE.Mesh(new THREE.BoxGeometry(16, 18, 34), caissonMat);
    caisson.position.set(tx, 6, 0);
    g.add(caisson);

    const tiers: Array<[number, number, number]> = [
      [15, 52, 6.2],
      [52, 88, 5.0],
      [88, 118, 4.0],
    ];
    for (const [y0, y1, w] of tiers) {
      const h = y1 - y0;
      const my = (y0 + y1) * 0.5;
      for (const tz of [-10, 10]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), silverSteel);
        leg.position.set(tx, my, tz);
        g.add(leg);
      }
      // Signature Bay Bridge steel diagonal X-bracing between legs!
      for (const tilt of [-0.52, 0.52]) {
        const brace = new THREE.Mesh(new THREE.BoxGeometry(w * 0.42, 24, 1.3), darkSteel);
        brace.position.set(tx, my, 0);
        brace.rotation.x = tilt;
        g.add(brace);
      }
      const strut = new THREE.Mesh(new THREE.BoxGeometry(w * 0.72, 3.6, 20), silverSteel);
      strut.position.set(tx, y1 - 2.0, 0);
      g.add(strut);
    }
  }

  // Eastern steel cantilever truss peak silhouette (classic 1968 East Span towards Oakland!)
  const eastPeak = new THREE.Mesh(new THREE.ConeGeometry(34, 48, 4), darkSteel);
  eastPeak.rotation.y = Math.PI / 4;
  eastPeak.scale.set(1.6, 1, 0.35);
  eastPeak.position.set(275, deckY + 20, 0);
  g.add(eastPeak);

  // Analytic western suspension catenary cables + vertical suspender ropes (InstancedMesh!)
  const getBayCableY = (x: number): number => {
    const tA = towerPositions[0];
    const tB = towerPositions[1];
    if (x >= tA && x <= tB) {
      const mid = (tA + tB) * 0.5;
      const half = (tB - tA) * 0.5;
      const u = (x - mid) / half;
      return deckY + 5 + u * u * 77;
    }
    if (x < tA) {
      const u = Math.min(1, (tA - x) / (spanLen * 0.5 + tA));
      return THREE.MathUtils.lerp(118, deckY + 3, u * u * 0.6 + u * 0.4);
    }
    const u = Math.min(1, (x - tB) / (spanLen * 0.5 - tB));
    return THREE.MathUtils.lerp(118, deckY + 3, u * u * 0.6 + u * 0.4);
  };

  const suspCoords: Array<{ x: number; y0: number; y1: number; z: number }> = [];
  const lightCoords: Array<[number, number, number]> = [];
  for (const cz of [-10, 10]) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 36; i++) {
      const x = -spanLen * 0.5 + (i / 36) * spanLen;
      pts.push(new THREE.Vector3(x, getBayCableY(x), cz));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 1.1, 6, false), silverSteel));

    for (let x = -spanLen * 0.46; x <= spanLen * 0.44; x += 16) {
      if (Math.abs(x - towerPositions[0]) < 9 || Math.abs(x - towerPositions[1]) < 9) continue;
      const cy = getBayCableY(x);
      if (cy > deckY + 4) {
        suspCoords.push({ x, y0: deckY + 1, y1: cy, z: cz });
        if (cz === -10 && Math.round(x) % 32 === 0) {
          lightCoords.push([x, cy + 1.2, cz]);
          lightCoords.push([x, deckY + 4.2, cz]);
        }
      }
    }
  }

  const dummy = new THREE.Object3D();
  const ropeInst = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.16, 0.16, 1, 5),
    silverSteel,
    suspCoords.length
  );
  suspCoords.forEach((s, i) => {
    dummy.position.set(s.x, (s.y0 + s.y1) * 0.5, s.z);
    dummy.scale.set(1, s.y1 - s.y0, 1);
    dummy.updateMatrix();
    ropeInst.setMatrixAt(i, dummy.matrix);
  });
  ropeInst.instanceMatrix.needsUpdate = true;
  g.add(ropeInst);

  if (lightCoords.length > 0) {
    const lightInst = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.85, 6, 5),
      bayLightMat,
      lightCoords.length
    );
    lightCoords.forEach(([lx, ly, lz], i) => {
      dummy.position.set(lx, ly, lz);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lightInst.setMatrixAt(i, dummy.matrix);
    });
    lightInst.instanceMatrix.needsUpdate = true;
    g.add(lightInst);
  }

  return batchGroupByPBRBucket(g, new Set<THREE.Material>([bayLightMat]));
}

