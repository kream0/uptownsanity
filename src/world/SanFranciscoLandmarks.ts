import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Fn,
  clamp,
  float,
  length,
  max,
  positionGeometry,
  positionLocal,
  sin,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';
import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  CylinderCollider,
  DynamicBoxCollider,
  GRID_MAX,
  GRID_MIN,
  HALF_ROAD,
  ROAD_WIDTH,
  SIDEWALK_WIDTH,
  SpatialColliderGrid,
  WATER_LEVEL,
  getTerrainHeight,
} from './Terrain';
import {
  batchGroupByMaterial,
  batchGroupByPBRBucket,
  createBayBridge,
  createPowellCableCar,
} from './PhotoLandmarks';
import { extractBakedFloat32Geometry, loadSculptedGLB } from '../engine/RealAssetLoader';
import type { CityPBRMaterial } from '../engine/WeatherMaterials';

export interface CableCar {
  group: THREE.Group;
  x: number;
  z: number;
  dir: number;
  speed: number;
  collider: DynamicBoxCollider;
}

/**
 * Iconic San Francisco World-Building & Nature Set Dressing:
 * - Chinatown Dragon Gate with pagoda eaves, glowing red lanterns & solid flanking pillar colliders
 * - Animated San Francisco Cable Cars gliding up & down hilly central avenues with dynamic solid colliders
 * - Embarcadero waterfront palm trees (solid trunk colliders) & silver-steel SF-Oakland Bay Bridge span
 * - Interactive GPU-instanced Park Grass Field with coastal wind + car-tire bending (TSL positionNode)!
 * - Street-level storefront awnings & glowing neon signs for scale & storytelling
 */
export class SanFranciscoLandmarks {
  public readonly group = new THREE.Group();
  public readonly cableCars: CableCar[] = [];
  public readonly emissiveMaterials: CityPBRMaterial[] = [];

  private readonly staticCylinders: CylinderCollider[] = [];
  private registeredGrids = new WeakSet<SpatialColliderGrid>();
  private uGrassTime = uniform(0);
  private uCarPos = uniform(new THREE.Vector3(0, -100, 0));

  constructor(colliderGrid?: SpatialColliderGrid) {
    this.buildChinatownGate();
    this.buildBayBridge();
    this.buildCableCars();
    this.buildEmbarcaderoPalms();
    this.buildInteractiveParkGrass();
    this.buildStorefrontAwningsAndNeon();
    this.buildMuniCatenaryWires();
    if (colliderGrid) {
      this.registerColliders(colliderGrid);
    }
  }

  /**
   * Registers Chinatown Dragon Gate pillars, Embarcadero palm trunks, and moving Powell St Cable Cars
   * into the city's O(1) SpatialColliderGrid (idempotent).
   */
  public registerColliders(grid: SpatialColliderGrid): void {
    if (this.registeredGrids.has(grid)) return;
    this.registeredGrids.add(grid);
    for (const cyl of this.staticCylinders) {
      grid.addCylinder(cyl);
    }
    for (const cc of this.cableCars) {
      grid.addDynamicBox(cc.collider);
    }
  }

  private buildBayBridge(): void {
    const bayBridge = createBayBridge(this.emissiveMaterials);
    bayBridge.position.set(BAY_SHORELINE_X + 340, WATER_LEVEL, 345);
    bayBridge.rotation.y = -0.16;
    this.group.add(bayBridge);
  }

  private buildChinatownGate(): void {
    const gx = 0;
    const gz = -1.5 * BLOCK_STRIDE;
    const baseY = getTerrainHeight(gx, gz);

    const gate = new THREE.Group();
    const jadeMat = new THREE.MeshStandardMaterial({ color: 0x157a55, roughness: 0.42, metalness: 0.2 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.48, metalness: 0.15 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.28, metalness: 0.72 });
    const lanternMat = new THREE.MeshStandardMaterial({
      color: 0xff453a,
      emissive: new THREE.Color(0xff3b1f),
      emissiveIntensity: 2.2,
      roughness: 0.3,
    });
    this.emissiveMaterials.push(lanternMat);

    // Flanking crimson columns outside the 18m roadway (solid cylinder colliders!)
    const span = ROAD_WIDTH + 3.2;
    for (const sx of [-1, 1]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.8, 10.5, 10), redMat);
      col.position.set(sx * (span * 0.5), 5.25, 0);
      col.castShadow = true;
      gate.add(col);

      const base = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.4, 2.1), jadeMat);
      base.position.set(sx * (span * 0.5), 0.7, 0);
      gate.add(base);

      this.staticCylinders.push({
        x: gx + sx * (span * 0.5),
        z: gz,
        radius: 1.15,
        minY: baseY - 1,
        maxY: baseY + 11.0,
        tag: 'column',
      });
    }

    // Main ornate crossbeam & gold plaque
    const beam = new THREE.Mesh(new THREE.BoxGeometry(span + 2.4, 1.8, 1.5), redMat);
    beam.position.set(0, 9.6, 0);
    beam.castShadow = true;
    gate.add(beam);

    const plaque = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.35, 1.7), goldMat);
    plaque.position.set(0, 9.6, 0);
    gate.add(plaque);

    // Stepped Pagoda Jade Roof
    const lowerRoof = new THREE.Mesh(new THREE.BoxGeometry(span + 5.2, 0.9, 3.8), jadeMat);
    lowerRoof.position.set(0, 11.1, 0);
    gate.add(lowerRoof);

    const upperRoof = new THREE.Mesh(new THREE.ConeGeometry(8.5, 2.8, 4), jadeMat);
    upperRoof.rotation.y = Math.PI / 4;
    upperRoof.scale.set(1.6, 1, 0.45);
    upperRoof.position.set(0, 13.0, 0);
    gate.add(upperRoof);

    // Hanging glowing red lanterns across the arch
    const lanternGeo = new THREE.SphereGeometry(0.45, 8, 8);
    for (let i = -3; i <= 3; i++) {
      const l = new THREE.Mesh(lanternGeo, lanternMat);
      l.position.set(i * 2.5, 8.2, 0);
      gate.add(l);
    }

    const batchedGate = batchGroupByMaterial(gate);
    batchedGate.position.set(gx, baseY, gz);
    this.group.add(batchedGate);
  }

  private buildCableCars(): void {
    const routes: Array<[number, number, number]> = [
      [0, -140, 1],
      [BLOCK_STRIDE, 120, -1],
    ];

    routes.forEach(([rx, rz, dir], idx) => {
      const g = createPowellCableCar(this.emissiveMaterials);
      const y = getTerrainHeight(rx, rz);
      g.position.set(rx, y, rz);
      this.group.add(g);
      const collider: DynamicBoxCollider = {
        id: `cable_car_${idx}`,
        minX: rx - 1.3,
        maxX: rx + 1.3,
        minZ: rz - 4.25,
        maxZ: rz + 4.25,
        minY: y - 0.5,
        maxY: y + 3.6,
        velX: 0,
        velZ: dir * 7.4,
        tag: 'cable_car',
      };
      this.cableCars.push({ group: g, x: rx, z: rz, dir, speed: 7.4, collider });
    });

    // Upgrade both moving SF Cable Cars to the real 5,510-tri CC0 Powell Street Cable Car GLB
    // Batched once by PBR bucket (31 meshes / 24 mats -> ~4-5 draw calls per cable car, cutting ~52 DC!)
    loadSculptedGLB('sf-cable-car.glb')
      .then((gltf) => {
        const template = gltf.scene.clone(true);
        template.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(template);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        if (size.x > size.z * 1.15) {
          template.rotation.y = Math.PI * 0.5;
          template.updateMatrixWorld(true);
          box.setFromObject(template);
          box.getSize(size);
        }
        box.getCenter(center);
        const s = 8.4 / Math.max(size.z, 0.1);
        template.scale.setScalar(s);
        template.position.set(-center.x * s, -box.min.y * s, -center.z * s);
        const wrapper = new THREE.Group();
        wrapper.add(template);
        const batchedTemplate = batchGroupByPBRBucket(wrapper);

        for (const cc of this.cableCars) {
          cc.group.clear();
          cc.group.add(batchedTemplate.clone(true));
        }
      })
      .catch(() => {});
  }

  private buildEmbarcaderoPalms(): void {
    const coords: Array<{ x: number; y: number; z: number }> = [];
    for (let z = -230; z <= 230; z += 26) {
      if (Math.abs(z) < 28) continue; // Keep Ferry Building entrance open
      const px = BAY_SHORELINE_X - 4.6;
      const py = getTerrainHeight(px, z);
      coords.push({ x: px, y: py, z });
      this.staticCylinders.push({
        x: px,
        z,
        radius: 0.42,
        minY: py - 1,
        maxY: py + 10.5,
        tag: 'tree',
      });
    }

    const trunkGeo = new THREE.CylinderGeometry(0.2, 0.36, 9.4, 7);
    trunkGeo.translate(0, 4.7, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b5745, roughness: 0.94 });

    // 8 realistic arching fanned Embarcadero palm fronds!
    const frondParts: THREE.BufferGeometry[] = [];
    for (let f = 0; f < 8; f++) {
      const ang = (f / 8) * Math.PI * 2;
      const blade = new THREE.PlaneGeometry(0.75, 3.4, 1, 3);
      const pos = blade.attributes.position as THREE.BufferAttribute;
      for (let v = 0; v < pos.count; v++) {
        const py = pos.getY(v) + 1.7; // 0..3.4 from stem to tip
        const t = py / 3.4;
        // Arch upward then droop gracefully at tip
        pos.setZ(v, Math.sin(t * Math.PI * 0.85) * 0.55 - t * t * 0.72);
        // Taper frond tip to a point
        pos.setX(v, pos.getX(v) * (1 - t * 0.75));
      }
      blade.computeVertexNormals();
      blade.rotateX(Math.PI * 0.42);
      blade.translate(0, 0, 1.55);
      blade.rotateY(ang);
      blade.translate(0, 9.25, 0);
      frondParts.push(blade);
    }
    const frondGeo = mergeGeometries(frondParts, false)!;
    frondParts.forEach((g) => g.dispose());
    const frondMat = new THREE.MeshStandardMaterial({
      color: 0x356235,
      roughness: 0.82,
      side: THREE.DoubleSide,
    });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, coords.length);
    const fronds = new THREE.InstancedMesh(frondGeo, frondMat, coords.length);
    trunks.castShadow = true;

    const dummy = new THREE.Object3D();
    coords.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, i * 0.9, (i % 2 === 0 ? 1 : -1) * 0.05);
      dummy.scale.setScalar(0.92 + (i % 3) * 0.1);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      fronds.setMatrixAt(i, dummy.matrix);
    });
    this.group.add(trunks, fronds);

    // Upgrade Embarcadero waterfront palms to real sculpted 3D Royal Palm GLB (1 GPU InstancedMesh!)
    loadSculptedGLB('palm_royal.glb')
      .then((gltf) => {
        let palmMesh: THREE.Mesh | null = null;
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((obj) => {
          if (!palmMesh && obj instanceof THREE.Mesh) palmMesh = obj;
        });
        if (!palmMesh) return;
        const m = palmMesh as THREE.Mesh;
        const geo = extractBakedFloat32Geometry(m);
        const box = new THREE.Box3().setFromBufferAttribute(geo.attributes.position as THREE.BufferAttribute);
        const h = Math.max(0.1, box.max.y - box.min.y);
        const targetH = 11.5;
        const s = targetH / h;
        geo.translate(-(box.min.x + box.max.x) * 0.5, -box.min.y, -(box.min.z + box.max.z) * 0.5);
        geo.scale(s, s, s);

        const rawMat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
        const mat = rawMat.clone();
        mat.color.setHex(0xd2dcc8);
        mat.roughness = 0.86;
        mat.envMapIntensity = 0.8;
        const inst = new THREE.InstancedMesh(geo, mat, coords.length);
        inst.castShadow = true;
        coords.forEach((p, i) => {
          dummy.position.set(p.x, p.y - 0.1, p.z);
          dummy.rotation.set(0, i * 1.15, (i % 2 === 0 ? 1 : -1) * 0.04);
          dummy.scale.setScalar(0.9 + (i % 3) * 0.12);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);
        });
        this.group.remove(trunks, fronds);
        this.group.add(inst);
      })
      .catch(() => {});
  }

  /**
   * GPU-Instanced Grass Blades across Union Sq & Yerba Buena parks with
   * real-time wind animation AND interactive bending away from the player's car!
   */
  private buildInteractiveParkGrass(): void {
    const parks: Array<[number, number]> = [
      [-1, 1],
      [1, -2],
    ];
    const span = BLOCK_STRIDE - ROAD_WIDTH - SIDEWALK_WIDTH * 2;
    const perPark = 1100;
    const total = parks.length * perPark;

    const bladeGeo = new THREE.ConeGeometry(0.14, 0.72, 3);
    bladeGeo.translate(0, 0.36, 0);

    const grassMat = new MeshStandardNodeMaterial({
      color: 0x45803d,
      roughness: 0.82,
      metalness: 0.0,
    });

    grassMat.positionNode = Fn(() => {
      const hFactor = clamp(positionGeometry.y.div(0.72), 0.0, 1.0);
      // Coastal wind wave across park grass field (positionLocal already has instanceMatrix applied in r187 TSL)
      const gust = sin(
        this.uGrassTime
          .mul(2.4)
          .add(positionLocal.x.mul(0.28))
          .add(positionLocal.z.mul(0.21))
      )
        .mul(0.22)
        .mul(hFactor)
        .mul(hFactor);

      // Dynamic vehicle tire flatten/bend interaction (branchless & WGSL-safe!)
      const toBlade = positionLocal.xz.sub(this.uCarPos.xz);
      const d = length(toBlade);
      const push = float(1.0).sub(smoothstep(0.4, 3.4, d)).mul(hFactor);
      const safeD = max(d, 0.001);
      const dir = toBlade.div(safeD);

      const bendX = gust.add(dir.x.mul(push).mul(0.58));
      const bendZ = dir.y.mul(push).mul(0.58);
      const flattenY = positionGeometry.y.mul(push).mul(0.65).negate();

      return positionLocal.add(vec3(bendX, flattenY, bendZ));
    })();

    const inst = new THREE.InstancedMesh(bladeGeo, grassMat, total);
    inst.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    let idx = 0;
    let seed = 8841;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (const [bx, bz] of parks) {
      const cx = (bx + 0.5) * BLOCK_STRIDE;
      const cz = (bz + 0.5) * BLOCK_STRIDE;
      for (let i = 0; i < perPark; i++) {
        let gx = cx + (rnd() - 0.5) * (span - 3);
        let gz = cz + (rnd() - 0.5) * (span - 3);
        // Keep central stone fountain clear
        if (Math.hypot(gx - cx, gz - cz) < 10.2) {
          gx += 12;
        }
        const gy = getTerrainHeight(gx, gz);
        dummy.position.set(gx, gy + 0.04, gz);
        dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
        dummy.scale.set(0.8 + rnd() * 0.7, 0.7 + rnd() * 0.8, 0.8 + rnd() * 0.7);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);

        col.setHSL(0.28 + rnd() * 0.07, 0.46, 0.3 + rnd() * 0.14);
        inst.setColorAt(idx, col);
        idx++;
      }
    }

    this.group.add(inst);
  }

  private buildStorefrontAwningsAndNeon(): void {
    // Crisp high-contrast San Francisco street-level illuminated storefront signage texture
    const sc = document.createElement('canvas');
    sc.width = 512;
    sc.height = 128;
    const sctx = sc.getContext('2d')!;
    sctx.fillStyle = '#0f172a';
    sctx.fillRect(0, 0, 512, 128);
    sctx.strokeStyle = '#f59e0b';
    sctx.lineWidth = 6;
    sctx.strokeRect(8, 8, 496, 112);
    sctx.fillStyle = '#fef3c7';
    sctx.font = 'bold 46px system-ui, sans-serif';
    sctx.textAlign = 'center';
    sctx.textBaseline = 'middle';
    sctx.fillText('MARKET ST · CAFE', 256, 52);
    sctx.fillStyle = '#38bdf8';
    sctx.font = 'bold 24px monospace';
    sctx.fillText('SAN FRANCISCO  •  OPEN 24H', 256, 95);
    const signTex = new THREE.CanvasTexture(sc);
    signTex.colorSpace = THREE.SRGBColorSpace;

    // Sloped architectural storefront awning geometry
    const awningGeo = new THREE.BoxGeometry(7.2, 0.32, 2.3);
    awningGeo.rotateX(0.24);
    const signGeo = new THREE.BoxGeometry(4.8, 1.15, 0.24);

    const coords: Array<{ x: number; y: number; z: number; yaw: number }> = [];
    for (let ix = GRID_MIN + 1; ix <= GRID_MAX - 1; ix++) {
      // Market Street (ix === 2) now showcases real 3D recessed sf_market_storefront.glb modules from CityBuilder!
      if (ix === 2) continue;
      for (let iz = GRID_MIN + 1; iz <= GRID_MAX - 1; iz++) {
        // Place ground-floor storefront accents along side avenues outside the Market St 3D modular corridor
        const faceOffset = HALF_ROAD + SIDEWALK_WIDTH + 0.55;
        const sxR = ix * BLOCK_STRIDE + faceOffset;
        const szR = iz * BLOCK_STRIDE + 22;
        if (sxR < BAY_SHORELINE_X - 4) {
          coords.push({ x: sxR, y: getTerrainHeight(sxR, szR), z: szR, yaw: -Math.PI / 2 });
        }
        const sxL = ix * BLOCK_STRIDE - faceOffset;
        const szL = iz * BLOCK_STRIDE + 18;
        if (sxL < BAY_SHORELINE_X - 4) {
          coords.push({ x: sxL, y: getTerrainHeight(sxL, szL), z: szL, yaw: Math.PI / 2 });
        }
      }
    }
    if (coords.length === 0) return;

    const awningColors = [0x7f1d1d, 0x1e3a5f, 0x14532d, 0x78350f, 0x3b2f2f];
    const awningMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 });
    const signMat = new THREE.MeshStandardMaterial({
      map: signTex,
      emissiveMap: signTex,
      color: 0xffffff,
      emissive: new THREE.Color(0xfff4d6),
      emissiveIntensity: 0.9,
      roughness: 0.28,
    });
    // Photorealistic illuminated San Francisco café/bistro storefront display window texture (bronze mullions, Edison lamps, interior booths, glass streak & granite kickplate!)
    const wc = document.createElement('canvas');
    wc.width = 512;
    wc.height = 256;
    const wctx = wc.getContext('2d')!;
    // Warm amber interior café depth gradient
    const ig = wctx.createLinearGradient(0, 0, 0, 210);
    ig.addColorStop(0, '#1e1612');
    ig.addColorStop(0.28, '#4a3320');
    ig.addColorStop(0.68, '#7a522a');
    ig.addColorStop(1, '#261d17');
    wctx.fillStyle = ig;
    wctx.fillRect(0, 0, 512, 256);
    // Warm hanging Edison pendant light pools across 3 bays
    for (const px of [90, 256, 422]) {
      wctx.fillStyle = '#181412';
      wctx.fillRect(px - 2, 0, 4, 46);
      const pg = wctx.createRadialGradient(px, 52, 4, px, 64, 68);
      pg.addColorStop(0, 'rgba(255, 240, 195, 0.96)');
      pg.addColorStop(0.28, 'rgba(255, 192, 105, 0.52)');
      pg.addColorStop(1, 'rgba(255, 160, 60, 0)');
      wctx.fillStyle = pg;
      wctx.fillRect(px - 70, 0, 140, 140);
    }
    // Subtle dark interior counter & café chair silhouettes
    wctx.fillStyle = 'rgba(20, 14, 10, 0.65)';
    wctx.fillRect(24, 146, 464, 64);
    for (let sx = 46; sx < 470; sx += 58) {
      wctx.fillRect(sx, 118, 28, 34);
    }
    // Diagonal golden-hour glass sky reflection streak
    wctx.fillStyle = 'rgba(220, 232, 255, 0.14)';
    wctx.beginPath();
    wctx.moveTo(40, 0);
    wctx.lineTo(135, 0);
    wctx.lineTo(55, 210);
    wctx.lineTo(0, 210);
    wctx.closePath();
    wctx.fill();
    wctx.beginPath();
    wctx.moveTo(290, 0);
    wctx.lineTo(350, 0);
    wctx.lineTo(270, 210);
    wctx.lineTo(215, 210);
    wctx.closePath();
    wctx.fill();
    // Dark anodized bronze architectural mullions & transom bar
    wctx.fillStyle = '#1a1d22';
    wctx.fillRect(0, 0, 512, 14);
    wctx.fillRect(0, 54, 512, 8);
    for (const mx of [0, 166, 338, 500]) {
      wctx.fillRect(mx, 0, 12, 256);
    }
    // Dark granite storefront kickplate along sidewalk base
    wctx.fillStyle = '#2d3138';
    wctx.fillRect(0, 208, 512, 48);
    wctx.fillStyle = '#404650';
    wctx.fillRect(0, 208, 512, 5);
    const shopWinTex = new THREE.CanvasTexture(wc);
    shopWinTex.colorSpace = THREE.SRGBColorSpace;

    const shopWinMat = new THREE.MeshStandardMaterial({
      map: shopWinTex,
      emissiveMap: shopWinTex,
      color: 0xffffff,
      emissive: new THREE.Color(0xffd298),
      emissiveIntensity: 0.42,
      roughness: 0.14,
      metalness: 0.35,
      envMapIntensity: 1.35,
    });
    this.emissiveMaterials.push(signMat, shopWinMat);

    const shopWinGeo = new THREE.BoxGeometry(6.8, 2.75, 0.42);
    const awnings = new THREE.InstancedMesh(awningGeo, awningMat, coords.length);
    const signs = new THREE.InstancedMesh(signGeo, signMat, coords.length);
    const shopWins = new THREE.InstancedMesh(shopWinGeo, shopWinMat, coords.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    coords.forEach((c, i) => {
      const outDir = c.yaw < 0 ? -1 : 1; // points toward street center
      dummy.position.set(c.x + outDir * 1.05, c.y + 3.45, c.z);
      dummy.rotation.set(0, c.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      awnings.setMatrixAt(i, dummy.matrix);
      col.setHex(awningColors[i % awningColors.length]);
      awnings.setColorAt(i, col);

      dummy.position.set(c.x + outDir * 0.36, c.y + 4.45, c.z);
      dummy.updateMatrix();
      signs.setMatrixAt(i, dummy.matrix);

      dummy.position.set(c.x + outDir * 0.24, c.y + 1.85, c.z);
      dummy.updateMatrix();
      shopWins.setMatrixAt(i, dummy.matrix);
    });
    this.group.add(awnings, signs, shopWins);
  }

  /**
   * Iconic San Francisco overhead Muni trolleybus & historic F-Market catenary wires
   * silhouetted against the golden-hour sky (1 lightweight LineSegments draw call!).
   */
  private buildMuniCatenaryWires(): void {
    const pts: number[] = [];
    const pushSeg = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) => {
      pts.push(x1, y1, z1, x2, y2, z2);
    };

    const avenues = [0, 1, 2]; // Powell, Montgomery, Market St
    const zMin = GRID_MIN * BLOCK_STRIDE;
    const zMax = GRID_MAX * BLOCK_STRIDE;
    const stepZ = 22;

    for (const ix of avenues) {
      const cx = ix * BLOCK_STRIDE;
      // Dual parallel contact wires per direction (authentic twin trolleybus overhead lines!)
      for (const laneOff of [-3.4, -2.8, 2.8, 3.4]) {
        for (let z = zMin; z < zMax; z += stepZ) {
          const zNext = Math.min(zMax, z + stepZ);
          const y1 = getTerrainHeight(cx + laneOff, z) + 6.95;
          const y2 = getTerrainHeight(cx + laneOff, zNext) + 6.95;
          pushSeg(cx + laneOff, y1, z, cx + laneOff, y2, zNext);
        }
      }
      // Cross-street transverse span wires anchoring overhead catenaries to building facades / poles
      for (let z = zMin + 12; z < zMax; z += 36) {
        const yL = getTerrainHeight(cx - HALF_ROAD - 1.5, z) + 7.25;
        const yM = getTerrainHeight(cx, z) + 6.95;
        const yR = getTerrainHeight(cx + HALF_ROAD + 1.5, z) + 7.25;
        pushSeg(cx - HALF_ROAD - 1.5, yL, z, cx, yM, z);
        pushSeg(cx, yM, z, cx + HALF_ROAD + 1.5, yR, z);
      }
    }

    const wireGeo = new THREE.BufferGeometry();
    wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x1e2228,
      transparent: true,
      opacity: 0.72,
    });
    const wires = new THREE.LineSegments(wireGeo, wireMat);
    this.group.add(wires);
  }

  public update(dt: number, time: number, playerPos: THREE.Vector3): void {
    this.uGrassTime.value = time;
    this.uCarPos.value.copy(playerPos);

    // Move San Francisco Cable Cars up and down the hills smoothly & sync their dynamic solid colliders!
    const limit = GRID_MAX * BLOCK_STRIDE - 18;
    for (const cc of this.cableCars) {
      cc.z += cc.dir * cc.speed * dt;
      if (cc.z > limit) cc.dir = -1;
      if (cc.z < -limit) cc.dir = 1;

      const y = getTerrainHeight(cc.x, cc.z);
      const yAhead = getTerrainHeight(cc.x, cc.z + cc.dir * 3.0);
      cc.group.position.set(cc.x, y, cc.z);
      cc.group.rotation.y = cc.dir > 0 ? 0 : Math.PI;
      cc.group.rotation.x = -Math.atan2(yAhead - y, 3.0);

      cc.collider.minX = cc.x - 1.3;
      cc.collider.maxX = cc.x + 1.3;
      cc.collider.minZ = cc.z - 4.25;
      cc.collider.maxZ = cc.z + 4.25;
      cc.collider.minY = y - 0.5;
      cc.collider.maxY = y + 3.6;
      cc.collider.velX = 0;
      cc.collider.velZ = cc.dir * cc.speed;
    }
  }
}
