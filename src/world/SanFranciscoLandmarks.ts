import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  GRID_MAX,
  GRID_MIN,
  HALF_ROAD,
  ROAD_WIDTH,
  SIDEWALK_WIDTH,
  getTerrainHeight,
} from './Terrain';
import { createPowellCableCar } from './PhotoLandmarks';
import { extractBakedFloat32Geometry, loadSculptedGLB } from '../engine/RealAssetLoader';

export interface CableCar {
  group: THREE.Group;
  x: number;
  z: number;
  dir: number;
  speed: number;
}

/**
 * Iconic San Francisco World-Building & Nature Set Dressing:
 * - Chinatown Dragon Gate with pagoda eaves & glowing red lanterns
 * - Animated San Francisco Cable Cars gliding up & down hilly central avenues
 * - Embarcadero waterfront palm trees
 * - Interactive GPU-instanced Park Grass Field with coastal wind + car-tire bending!
 * - Street-level storefront awnings & glowing neon signs for scale & storytelling
 */
export class SanFranciscoLandmarks {
  public readonly group = new THREE.Group();
  public readonly cableCars: CableCar[] = [];
  public readonly emissiveMaterials: THREE.MeshStandardMaterial[] = [];

  private grassUniforms = {
    uTime: { value: 0 },
    uCarPos: { value: new THREE.Vector3(0, -100, 0) },
  };

  constructor() {
    this.buildChinatownGate();
    this.buildCableCars();
    this.buildEmbarcaderoPalms();
    this.buildInteractiveParkGrass();
    this.buildStorefrontAwningsAndNeon();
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

    // Flanking crimson columns outside the 18m roadway
    const span = ROAD_WIDTH + 3.2;
    for (const sx of [-1, 1]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.8, 10.5, 10), redMat);
      col.position.set(sx * (span * 0.5), 5.25, 0);
      col.castShadow = true;
      gate.add(col);

      const base = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.4, 2.1), jadeMat);
      base.position.set(sx * (span * 0.5), 0.7, 0);
      gate.add(base);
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

    gate.position.set(gx, baseY, gz);
    this.group.add(gate);
  }

  private buildCableCars(): void {
    const routes: Array<[number, number, number]> = [
      [0, -140, 1],
      [BLOCK_STRIDE, 120, -1],
    ];

    for (const [rx, rz, dir] of routes) {
      const g = createPowellCableCar(this.emissiveMaterials);
      g.position.set(rx, getTerrainHeight(rx, rz), rz);
      this.group.add(g);
      this.cableCars.push({ group: g, x: rx, z: rz, dir, speed: 7.4 });
    }

    // Upgrade both moving SF Cable Cars to the real 5,510-tri CC0 Powell Street Cable Car GLB!
    loadSculptedGLB('sf-cable-car.glb')
      .then((gltf) => {
        for (const cc of this.cableCars) {
          const model = gltf.scene.clone(true);
          model.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(model);
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          box.getSize(size);
          if (size.x > size.z * 1.15) {
            model.rotation.y = Math.PI * 0.5;
            model.updateMatrixWorld(true);
            box.setFromObject(model);
            box.getSize(size);
          }
          box.getCenter(center);
          const s = 8.4 / Math.max(size.z, 0.1);
          model.scale.setScalar(s);
          model.position.set(-center.x * s, -box.min.y * s, -center.z * s);
          model.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
              obj.castShadow = true;
              obj.receiveShadow = true;
            }
          });
          cc.group.clear();
          cc.group.add(model);
        }
      })
      .catch(() => {});
  }

  private buildEmbarcaderoPalms(): void {
    const coords: Array<{ x: number; y: number; z: number }> = [];
    for (let z = -230; z <= 230; z += 26) {
      if (Math.abs(z) < 28) continue; // Keep Ferry Building entrance open
      const px = BAY_SHORELINE_X - 4.6;
      coords.push({ x: px, y: getTerrainHeight(px, z), z });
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

    const grassMat = new THREE.MeshStandardMaterial({
      color: 0x45803d,
      roughness: 0.82,
      metalness: 0.0,
    });

    grassMat.onBeforeCompile = (shader) => {
      shader.uniforms.uGrassTime = this.grassUniforms.uTime;
      shader.uniforms.uCarPos = this.grassUniforms.uCarPos;
      shader.vertexShader =
        `uniform float uGrassTime;
         uniform vec3 uCarPos;\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           float hFactor = clamp(position.y / 0.72, 0.0, 1.0);
           vec3 instPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
           // Coastal wind wave
           float gust = sin(uGrassTime * 2.4 + instPos.x * 0.28 + instPos.z * 0.21) * 0.22;
           transformed.x += gust * hFactor * hFactor;
           // Dynamic vehicle tire flatten/bend interaction!
           vec2 toBlade = instPos.xz - uCarPos.xz;
           float d = length(toBlade);
           float push = smoothstep(3.4, 0.4, d) * hFactor;
           if (push > 0.01 && d > 0.01) {
             vec2 dir = toBlade / d;
             transformed.x += dir.x * push * 0.58;
             transformed.z += dir.y * push * 0.58;
             transformed.y *= (1.0 - push * 0.65);
           }`
        );
    };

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
      for (let iz = GRID_MIN + 1; iz <= GRID_MAX - 1; iz++) {
        if ((ix + iz) % 2 !== 0) continue;
        const sx = ix * BLOCK_STRIDE + HALF_ROAD + 2.8;
        const sz = iz * BLOCK_STRIDE + 24;
        if (sx < BAY_SHORELINE_X - 4) {
          coords.push({ x: sx, y: getTerrainHeight(sx, sz), z: sz, yaw: -Math.PI / 2 });
        }
        const sxL = ix * BLOCK_STRIDE - HALF_ROAD - 2.8;
        const szL = iz * BLOCK_STRIDE - 22;
        if (sxL < BAY_SHORELINE_X - 4) {
          coords.push({ x: sxL, y: getTerrainHeight(sxL, szL), z: szL, yaw: Math.PI / 2 });
        }
      }
    }
    if (coords.length === 0) return;

    const awningColors = [0x7f1d1d, 0x1e3a5f, 0x14532d, 0x78350f];
    const awningMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 });
    const signMat = new THREE.MeshStandardMaterial({
      map: signTex,
      emissiveMap: signTex,
      color: 0xffffff,
      emissive: new THREE.Color(0xfff4d6),
      emissiveIntensity: 0.85,
      roughness: 0.28,
    });
    this.emissiveMaterials.push(signMat);

    const awnings = new THREE.InstancedMesh(awningGeo, awningMat, coords.length);
    const signs = new THREE.InstancedMesh(signGeo, signMat, coords.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    coords.forEach((c, i) => {
      dummy.position.set(c.x, c.y + 3.55, c.z);
      dummy.rotation.set(0, c.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      awnings.setMatrixAt(i, dummy.matrix);
      col.setHex(awningColors[i % awningColors.length]);
      awnings.setColorAt(i, col);

      const signOff = c.yaw < 0 ? -0.6 : 0.6;
      dummy.position.set(c.x + signOff, c.y + 4.85, c.z);
      dummy.updateMatrix();
      signs.setMatrixAt(i, dummy.matrix);
    });
    this.group.add(awnings, signs);
  }

  public update(dt: number, time: number, playerPos: THREE.Vector3): void {
    this.grassUniforms.uTime.value = time;
    this.grassUniforms.uCarPos.value.copy(playerPos);

    // Move San Francisco Cable Cars up and down the hills smoothly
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
    }
  }
}
