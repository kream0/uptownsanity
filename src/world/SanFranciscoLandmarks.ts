import * as THREE from 'three';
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
    const burgundy = new THREE.MeshPhysicalMaterial({
      color: 0x7f1d1d,
      roughness: 0.3,
      metalness: 0.25,
      clearcoat: 0.8,
    });
    const cream = new THREE.MeshStandardMaterial({ color: 0xf4ecd8, roughness: 0.55 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.25, metalness: 0.85 });
    const warmWindow = new THREE.MeshStandardMaterial({
      color: 0xfff3c4,
      emissive: new THREE.Color(0xffcf70),
      emissiveIntensity: 1.2,
      roughness: 0.2,
    });
    this.emissiveMaterials.push(warmWindow);

    const routes: Array<[number, number, number]> = [
      [0, -140, 1],
      [BLOCK_STRIDE, 120, -1],
    ];

    for (const [rx, rz, dir] of routes) {
      const g = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(2.35, 1.1, 8.4), burgundy);
      base.position.y = 0.85;
      base.castShadow = true;
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.25, 1.45, 6.2), warmWindow);
      cabin.position.y = 2.05;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.34, 8.6), cream);
      roof.position.y = 2.92;
      const bell = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.26, 8), brass);
      bell.position.set(0, 3.22, 3.4);

      g.add(base, cabin, roof, bell);
      g.position.set(rx, getTerrainHeight(rx, rz), rz);
      this.group.add(g);
      this.cableCars.push({ group: g, x: rx, z: rz, dir, speed: 7.4 });
    }
  }

  private buildEmbarcaderoPalms(): void {
    const coords: Array<{ x: number; y: number; z: number }> = [];
    for (let z = -230; z <= 230; z += 26) {
      if (Math.abs(z) < 28) continue; // Keep Ferry Building entrance open
      const px = BAY_SHORELINE_X - 4.6;
      coords.push({ x: px, y: getTerrainHeight(px, z), z });
    }

    const trunkGeo = new THREE.CylinderGeometry(0.22, 0.36, 9.2, 6);
    trunkGeo.translate(0, 4.6, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x735b46, roughness: 0.92 });

    const frondGeo = new THREE.ConeGeometry(2.8, 1.5, 7);
    frondGeo.scale(1, 0.65, 1);
    frondGeo.translate(0, 9.4, 0);
    const frondMat = new THREE.MeshStandardMaterial({
      color: 0x2f7039,
      roughness: 0.78,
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
    const neonColors = [0xff4d4d, 0xf59e0b, 0x38bdf8, 0x34d399];
    const awningGeo = new THREE.BoxGeometry(6.5, 0.35, 2.2);
    const signGeo = new THREE.BoxGeometry(4.2, 1.05, 0.25);

    const coords: Array<{ x: number; y: number; z: number }> = [];
    for (let ix = GRID_MIN + 1; ix <= GRID_MAX - 1; ix++) {
      for (let iz = GRID_MIN + 1; iz <= GRID_MAX - 1; iz++) {
        if ((ix + iz) % 2 !== 0) continue;
        const sx = ix * BLOCK_STRIDE + HALF_ROAD + 2.8;
        const sz = iz * BLOCK_STRIDE + 24;
        coords.push({ x: sx, y: getTerrainHeight(sx, sz), z: sz });
      }
    }
    if (coords.length === 0) return;

    const awningMat = new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.85 });
    const signMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0xffb86b),
      emissiveIntensity: 1.5,
      roughness: 0.25,
    });
    this.emissiveMaterials.push(signMat);

    const awnings = new THREE.InstancedMesh(awningGeo, awningMat, coords.length);
    const signs = new THREE.InstancedMesh(signGeo, signMat, coords.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    coords.forEach((c, i) => {
      dummy.position.set(c.x, c.y + 3.4, c.z);
      dummy.rotation.set(0, Math.PI / 2, 0);
      dummy.updateMatrix();
      awnings.setMatrixAt(i, dummy.matrix);

      dummy.position.set(c.x - 0.9, c.y + 4.8, c.z);
      dummy.updateMatrix();
      signs.setMatrixAt(i, dummy.matrix);
      col.setHex(neonColors[i % neonColors.length]);
      signs.setColorAt(i, col);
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
