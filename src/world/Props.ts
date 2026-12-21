import * as THREE from 'three';
import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  GRID_MAX,
  GRID_MIN,
  HALF_ROAD,
  getTerrainHeight,
} from './Terrain';
import {
  InstancedPropPart,
  extractInstancedPropParts,
  loadSculptedGLB,
} from '../engine/RealAssetLoader';

export type PropKind = 'hydrant' | 'crate' | 'cone' | 'mailbox';

export interface DestructibleProp {
  kind: PropKind;
  instIdx: number;
  homePos: THREE.Vector3;
  pos: THREE.Vector3;
  rot: THREE.Euler;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  radius: number;
  knocked: boolean;
  geyserTimer: number;
}

const _dummy = new THREE.Object3D();

/**
 * GPU-Instanced Knockable Midtown Madness Street Props with Full-PBR Material Buckets & Decals:
 * - Clearcoat red enamel & steel-bolt Fire Hydrants (with erupting water geysers)
 * - Glossy reflective-collar Safety Cones
 * - Powder-blue USPS Mailboxes with crisp embedded `"LETTERS"` WebP decals
 * - Wooden stunt crates with rigid-body tumbling physics
 */
export class DestructiblePropsManager {
  public readonly group = new THREE.Group();
  public readonly props: DestructibleProp[] = [];

  private hydrantInsts: THREE.InstancedMesh[] = [];
  private mailboxInsts: THREE.InstancedMesh[] = [];
  private coneInsts: THREE.InstancedMesh[] = [];
  private crateInst!: THREE.InstancedMesh;

  private hydrantCount = 1;
  private mailboxCount = 1;
  private coneCount = 1;

  constructor() {
    this.spawnCityProps();
  }

  private spawnCityProps(): void {
    const hydrantRed = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4, metalness: 0.4 });
    const hydrantCap = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35, metalness: 0.7 });
    const coneOrange = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.5 });
    const coneBaseMat = new THREE.MeshStandardMaterial({ color: 0x181b20, roughness: 0.9 });
    const coneStripeMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.2,
      roughness: 0.25,
    });
    const mailboxBlue = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.45, metalness: 0.45 });
    const crateWood = new THREE.MeshStandardMaterial({ color: 0xb48453, roughness: 0.85 });

    const hydrantBodyGeo = new THREE.CylinderGeometry(0.24, 0.28, 0.95, 8);
    hydrantBodyGeo.translate(0, 0.48, 0);
    const hydrantTopGeo = new THREE.SphereGeometry(0.24, 8, 6);
    hydrantTopGeo.translate(0, 0.95, 0);
    const mailboxGeo = new THREE.BoxGeometry(0.58, 1.15, 0.52);
    mailboxGeo.translate(0, 0.58, 0);
    const crateGeo = new THREE.BoxGeometry(1.05, 1.05, 1.05);
    crateGeo.translate(0, 0.53, 0);
    const coneBaseGeo = new THREE.BoxGeometry(0.46, 0.06, 0.46);
    coneBaseGeo.translate(0, 0.03, 0);
    const coneBodyGeo = new THREE.CylinderGeometry(0.055, 0.21, 0.72, 10);
    coneBodyGeo.translate(0, 0.39, 0);
    const coneStripeGeo = new THREE.CylinderGeometry(0.11, 0.155, 0.14, 10);
    coneStripeGeo.translate(0, 0.5, 0);

    const hydrants: THREE.Vector3[] = [];
    const mailboxes: THREE.Vector3[] = [];
    const crates: THREE.Vector3[] = [];
    const cones: THREE.Vector3[] = [];

    let idx = 0;
    for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
      for (let iz = GRID_MIN; iz <= GRID_MAX; iz++) {
        const cx = ix * BLOCK_STRIDE;
        const cz = iz * BLOCK_STRIDE;
        const px = cx + HALF_ROAD + 1.05;
        const pz = cz - HALF_ROAD - 1.05;
        if (px > BAY_SHORELINE_X - 2) continue;

        idx++;
        const kind: PropKind = idx % 3 === 0 ? 'hydrant' : idx % 3 === 1 ? 'mailbox' : 'crate';
        const py = getTerrainHeight(px, pz);
        const pos = new THREE.Vector3(px, py, pz);

        let instIdx = 0;
        let radius = 0.65;
        if (kind === 'hydrant') {
          instIdx = hydrants.length;
          hydrants.push(pos);
        } else if (kind === 'mailbox') {
          instIdx = mailboxes.length;
          mailboxes.push(pos);
        } else {
          instIdx = crates.length;
          crates.push(pos);
          radius = 0.8;
        }

        this.props.push({
          kind,
          instIdx,
          homePos: pos.clone(),
          pos: pos.clone(),
          rot: new THREE.Euler(),
          vel: new THREE.Vector3(),
          angVel: new THREE.Vector3(),
          radius,
          knocked: false,
          geyserTimer: 0,
        });

        if ((ix === 2 || ix === 0) && Math.abs(iz) <= 1) {
          for (let c = 0; c < 3; c++) {
            const kx = cx - HALF_ROAD + 1.5;
            const kz = cz + 14 + c * 4.5;
            const ky = getTerrainHeight(kx, kz);
            const cPos = new THREE.Vector3(kx, ky, kz);
            const cIdx = cones.length;
            cones.push(cPos);
            this.props.push({
              kind: 'cone',
              instIdx: cIdx,
              homePos: cPos.clone(),
              pos: cPos.clone(),
              rot: new THREE.Euler(),
              vel: new THREE.Vector3(),
              angVel: new THREE.Vector3(),
              radius: 0.55,
              knocked: false,
              geyserTimer: 0,
            });
          }
        }
      }
    }

    this.hydrantCount = Math.max(1, hydrants.length);
    this.mailboxCount = Math.max(1, mailboxes.length);
    this.coneCount = Math.max(1, cones.length);

    const hydrantBodyInst = new THREE.InstancedMesh(hydrantBodyGeo, hydrantRed, this.hydrantCount);
    const hydrantCapInst = new THREE.InstancedMesh(hydrantTopGeo, hydrantCap, this.hydrantCount);
    const mailboxInst = new THREE.InstancedMesh(mailboxGeo, mailboxBlue, this.mailboxCount);
    this.crateInst = new THREE.InstancedMesh(crateGeo, crateWood, Math.max(1, crates.length));
    const coneBaseInst = new THREE.InstancedMesh(coneBaseGeo, coneBaseMat, this.coneCount);
    const coneBodyInst = new THREE.InstancedMesh(coneBodyGeo, coneOrange, this.coneCount);
    const coneStripeInst = new THREE.InstancedMesh(coneStripeGeo, coneStripeMat, this.coneCount);

    this.hydrantInsts = [hydrantBodyInst, hydrantCapInst];
    this.mailboxInsts = [mailboxInst];
    this.coneInsts = [coneBaseInst, coneBodyInst, coneStripeInst];

    const allInst = [
      ...this.hydrantInsts,
      ...this.mailboxInsts,
      this.crateInst,
      ...this.coneInsts,
    ];
    for (const im of allInst) {
      im.frustumCulled = false;
      this.group.add(im);
    }
    hydrantBodyInst.castShadow = true;
    mailboxInst.castShadow = true;
    this.crateInst.castShadow = true;

    this.reset();
    this.upgradeWithSculptedProps();
  }

  private replaceKindWithPBRParts(
    kind: 'hydrant' | 'mailbox' | 'cone',
    parts: InstancedPropPart[]
  ): void {
    if (parts.length === 0) return;

    const oldArr =
      kind === 'hydrant'
        ? this.hydrantInsts
        : kind === 'mailbox'
          ? this.mailboxInsts
          : this.coneInsts;
    const count =
      kind === 'hydrant'
        ? this.hydrantCount
        : kind === 'mailbox'
          ? this.mailboxCount
          : this.coneCount;

    for (const oldMesh of oldArr) {
      this.group.remove(oldMesh);
      oldMesh.geometry.dispose();
    }

    const nextArr: THREE.InstancedMesh[] = [];
    for (const part of parts) {
      const inst = new THREE.InstancedMesh(part.geometry, part.material, count);
      inst.frustumCulled = false;
      inst.castShadow = part.kind !== 'decal';
      inst.receiveShadow = true;
      this.group.add(inst);
      nextArr.push(inst);
    }

    if (kind === 'hydrant') this.hydrantInsts = nextArr;
    else if (kind === 'mailbox') this.mailboxInsts = nextArr;
    else this.coneInsts = nextArr;

    // Immediately sync all current prop transforms (including any already-knocked props!)
    for (const p of this.props) {
      if (p.kind === kind) {
        this.writePropMatrix(p);
      }
    }
    for (const inst of nextArr) {
      inst.instanceMatrix.needsUpdate = true;
    }
  }

  private upgradeWithSculptedProps(): void {
    // 1. Full-PBR Decimated Traffic Cones (glossy reflective white collar + matte orange/rubber base, 2 DC!)
    loadSculptedGLB('traffic-cone.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 0.78, { maxOpaqueBuckets: 2 });
        this.replaceKindWithPBRParts('cone', parts);
      })
      .catch(() => {});

    // 2. Full-PBR Decimated Fire Hydrants (clearcoat red enamel + metallic steel bolts/cast iron, 2 DC!)
    loadSculptedGLB('fire-hydrant.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 0.96, { maxOpaqueBuckets: 2 });
        this.replaceKindWithPBRParts('hydrant', parts);
      })
      .catch(() => {});

    // 3. Full-PBR Decimated USPS Blue Mailboxes (powder-blue/black body + crisp "LETTERS" WebP decal, 2 DC!)
    loadSculptedGLB('street-mailbox.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 1.22, { maxOpaqueBuckets: 1 });
        this.replaceKindWithPBRParts('mailbox', parts);
      })
      .catch(() => {});
  }

  private writePropMatrix(p: DestructibleProp): void {
    _dummy.position.copy(p.pos);
    _dummy.rotation.copy(p.rot);
    _dummy.scale.set(1, 1, 1);
    _dummy.updateMatrix();
    if (p.kind === 'hydrant') {
      for (const inst of this.hydrantInsts) inst.setMatrixAt(p.instIdx, _dummy.matrix);
    } else if (p.kind === 'mailbox') {
      for (const inst of this.mailboxInsts) inst.setMatrixAt(p.instIdx, _dummy.matrix);
    } else if (p.kind === 'crate') {
      this.crateInst.setMatrixAt(p.instIdx, _dummy.matrix);
    } else {
      for (const inst of this.coneInsts) inst.setMatrixAt(p.instIdx, _dummy.matrix);
    }
  }

  private markAllDirty(): void {
    for (const inst of this.hydrantInsts) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.mailboxInsts) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.coneInsts) inst.instanceMatrix.needsUpdate = true;
    this.crateInst.instanceMatrix.needsUpdate = true;
  }

  public reset(): void {
    for (const p of this.props) {
      p.knocked = false;
      p.geyserTimer = 0;
      p.pos.copy(p.homePos);
      p.rot.set(0, 0, 0);
      p.vel.set(0, 0, 0);
      p.angVel.set(0, 0, 0);
      this.writePropMatrix(p);
    }
    this.markAllDirty();
  }

  public checkVehicleCollision(
    carPos: THREE.Vector3,
    carVel: THREE.Vector3,
    carRadius: number,
    onSmash: (prop: DestructibleProp, speed: number) => void
  ): void {
    const speed = carVel.length();
    if (speed < 1.5) return;

    for (const p of this.props) {
      if (p.knocked) continue;
      const dx = p.pos.x - carPos.x;
      const dz = p.pos.z - carPos.z;
      const hitDist = carRadius + p.radius;
      if (dx * dx + dz * dz < hitDist * hitDist && Math.abs(p.pos.y - carPos.y) < 2.2) {
        p.knocked = true;
        const inv = 1 / Math.max(0.1, Math.hypot(dx, dz));
        const launch = Math.max(10, speed * 1.35);
        p.vel.set(
          carVel.x * 1.1 + dx * inv * launch * 0.45,
          5.5 + Math.min(12, speed * 0.35),
          carVel.z * 1.1 + dz * inv * launch * 0.45
        );
        p.angVel.set(
          (Math.random() - 0.5) * 14,
          (Math.random() - 0.5) * 10,
          (Math.random() - 0.5) * 14
        );
        if (p.kind === 'hydrant') {
          p.geyserTimer = 14.0;
        }
        onSmash(p, speed);
      }
    }
  }

  public update(
    dt: number,
    emitWaterGeyser: (origin: THREE.Vector3) => void
  ): void {
    let anyMoved = false;
    for (const p of this.props) {
      if (!p.knocked) continue;

      if (p.geyserTimer > 0) {
        p.geyserTimer -= dt;
        emitWaterGeyser(p.homePos);
      }

      if (p.vel.lengthSq() > 0.04 || p.pos.y > getTerrainHeight(p.pos.x, p.pos.z) + 0.1) {
        p.vel.y -= 24 * dt;
        p.pos.addScaledVector(p.vel, dt);

        const ground = getTerrainHeight(p.pos.x, p.pos.z) + 0.2;
        if (p.pos.y < ground) {
          p.pos.y = ground;
          p.vel.y = Math.abs(p.vel.y) * 0.38;
          p.vel.x *= 0.72;
          p.vel.z *= 0.72;
          p.angVel.multiplyScalar(0.75);
        }

        p.rot.x += p.angVel.x * dt;
        p.rot.y += p.angVel.y * dt;
        p.rot.z += p.angVel.z * dt;
        this.writePropMatrix(p);
        anyMoved = true;
      }
    }
    if (anyMoved) {
      this.markAllDirty();
    }
  }
}
