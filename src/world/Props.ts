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

export type PropKind =
  | 'hydrant'
  | 'crate'
  | 'cone'
  | 'mailbox'
  | 'lamp'
  | 'signal'
  | 'meter'
  | 'bench'
  | 'bike_dock'
  | 'bus_sign'
  | 'trash_can'
  | 'speed_sign';

export interface CityBreakawayMeshBinding {
  mesh: THREE.InstancedMesh;
  /** Optional local Y offset for sub-parts positioned above base (e.g., red signal lens +0.66m) */
  offsetY?: (index: number) => number;
}

export interface CityBreakawayGroup {
  kind: PropKind;
  radius: number;
  massKg: number;
  spots: Array<{ x: number; y: number; z: number; yaw: number }>;
  bindings: CityBreakawayMeshBinding[];
  /** Invoked by CityBuilder if async GLBs replace bindings after attachCityBreakaways() */
  onBindingsChanged?: () => void;
}

export interface DestructibleProp {
  kind: PropKind;
  instIdx: number;
  homePos: THREE.Vector3;
  homeYaw: number;
  pos: THREE.Vector3;
  rot: THREE.Euler;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  radius: number;
  massKg: number;
  knocked: boolean;
  settled: boolean;
  geyserTimer: number;
  cityGroup?: CityBreakawayGroup;
}

const _dummy = new THREE.Object3D();
const _offsetVec = new THREE.Vector3();
const _propQuat = new THREE.Quaternion();

/**
 * GPU-Instanced Knockable Midtown Madness 2 Street Props & City Breakaway Physics Engine:
 * - Own full-PBR props: Fire Hydrants (pressurized geysers), USPS Mailboxes, Safety Cones, Stunt Crates
 * - Attached CityBuilder breakaway props (0 extra draw calls!): Streetlamps, Traffic Signals,
 *   Parking Meters, Park Benches, Bike-Share Docks, Bus Stop Signs, Trash Cans, and Speed Limit Signs!
 * - Fast O(1) 24m spatial grid for checking 350+ knockable props per vehicle with zero per-frame allocations!
 */
export class DestructiblePropsManager {
  public readonly group = new THREE.Group();
  public readonly props: DestructibleProp[] = [];

  private hydrantInsts: THREE.InstancedMesh[] = [];
  private mailboxInsts: THREE.InstancedMesh[] = [];
  private coneInsts: THREE.InstancedMesh[] = [];
  private crateInst!: THREE.InstancedMesh;
  private cityGroups: CityBreakawayGroup[] = [];

  private hydrantCount = 1;
  private mailboxCount = 1;
  private coneCount = 1;

  // Fast 24m spatial grid for O(1) breakaway prop lookups
  private readonly cellSize = 24;
  private readonly minCoord = -360;
  private readonly gridDim = 34;
  private readonly cells: number[][];

  constructor(cityBreakaways?: CityBreakawayGroup[]) {
    const total = this.gridDim * this.gridDim;
    this.cells = new Array(total);
    for (let i = 0; i < total; i++) this.cells[i] = [];

    this.spawnCityProps();
    if (cityBreakaways && cityBreakaways.length > 0) {
      this.attachCityBreakaways(cityBreakaways);
    }
  }

  private toCell(coord: number): number {
    const c = Math.floor((coord - this.minCoord) / this.cellSize);
    return c < 0 ? 0 : c >= this.gridDim ? this.gridDim - 1 : c;
  }

  private indexPropInGrid(propIdx: number): void {
    const p = this.props[propIdx];
    const cx = this.toCell(p.homePos.x);
    const cz = this.toCell(p.homePos.z);
    this.cells[cz * this.gridDim + cx].push(propIdx);
  }

  /**
   * Attaches CityBuilder's instanced street furniture (streetlamps, traffic signals,
   * parking meters, park benches, bike docks, bus stop signs, trash cans, speed signs)
   * as live knockable rigid-body breakaway props with ZERO extra draw calls!
   */
  public attachCityBreakaways(groups: CityBreakawayGroup[]): void {
    for (const grp of groups) {
      if (this.cityGroups.includes(grp)) continue;
      this.cityGroups.push(grp);

      const startIdx = this.props.length;
      for (let i = 0; i < grp.spots.length; i++) {
        const s = grp.spots[i];
        const prop: DestructibleProp = {
          kind: grp.kind,
          instIdx: i,
          homePos: new THREE.Vector3(s.x, s.y, s.z),
          homeYaw: s.yaw,
          pos: new THREE.Vector3(s.x, s.y, s.z),
          rot: new THREE.Euler(0, s.yaw, 0),
          vel: new THREE.Vector3(),
          angVel: new THREE.Vector3(),
          radius: grp.radius,
          massKg: grp.massKg,
          knocked: false,
          settled: false,
          geyserTimer: 0,
          cityGroup: grp,
        };
        const pIdx = this.props.length;
        this.props.push(prop);
        this.indexPropInGrid(pIdx);
      }

      const endIdx = this.props.length;
      grp.onBindingsChanged = () => {
        for (let k = startIdx; k < endIdx; k++) {
          this.writePropMatrix(this.props[k]);
        }
        for (const b of grp.bindings) {
          b.mesh.instanceMatrix.needsUpdate = true;
        }
      };
    }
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
        let massKg = 80;
        if (kind === 'hydrant') {
          instIdx = hydrants.length;
          hydrants.push(pos);
          massKg = 92;
        } else if (kind === 'mailbox') {
          instIdx = mailboxes.length;
          mailboxes.push(pos);
          massKg = 74;
        } else {
          instIdx = crates.length;
          crates.push(pos);
          radius = 0.8;
          massKg = 42;
        }

        const pIdx = this.props.length;
        this.props.push({
          kind,
          instIdx,
          homePos: pos.clone(),
          homeYaw: 0,
          pos: pos.clone(),
          rot: new THREE.Euler(),
          vel: new THREE.Vector3(),
          angVel: new THREE.Vector3(),
          radius,
          massKg,
          knocked: false,
          settled: false,
          geyserTimer: 0,
        });
        this.indexPropInGrid(pIdx);

        if ((ix === 2 || ix === 0) && Math.abs(iz) <= 1) {
          for (let c = 0; c < 3; c++) {
            const kx = cx - HALF_ROAD + 1.5;
            const kz = cz + 14 + c * 4.5;
            const ky = getTerrainHeight(kx, kz);
            const cPos = new THREE.Vector3(kx, ky, kz);
            const cIdx = cones.length;
            cones.push(cPos);
            const cpIdx = this.props.length;
            this.props.push({
              kind: 'cone',
              instIdx: cIdx,
              homePos: cPos.clone(),
              homeYaw: 0,
              pos: cPos.clone(),
              rot: new THREE.Euler(),
              vel: new THREE.Vector3(),
              angVel: new THREE.Vector3(),
              radius: 0.55,
              massKg: 8,
              knocked: false,
              settled: false,
              geyserTimer: 0,
            });
            this.indexPropInGrid(cpIdx);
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
      im.castShadow = false;
      im.receiveShadow = true;
      this.group.add(im);
    }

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
      inst.castShadow = false;
      inst.receiveShadow = true;
      this.group.add(inst);
      nextArr.push(inst);
    }

    if (kind === 'hydrant') this.hydrantInsts = nextArr;
    else if (kind === 'mailbox') this.mailboxInsts = nextArr;
    else this.coneInsts = nextArr;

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
    loadSculptedGLB('traffic-cone.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 0.78, { maxOpaqueBuckets: 2 });
        this.replaceKindWithPBRParts('cone', parts);
      })
      .catch(() => {});

    loadSculptedGLB('fire-hydrant.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 0.96, { maxOpaqueBuckets: 2 });
        this.replaceKindWithPBRParts('hydrant', parts);
      })
      .catch(() => {});

    loadSculptedGLB('street-mailbox.glb')
      .then((gltf) => {
        const parts = extractInstancedPropParts(gltf.scene, 1.22, { maxOpaqueBuckets: 1 });
        this.replaceKindWithPBRParts('mailbox', parts);
      })
      .catch(() => {});
  }

  private writePropMatrix(p: DestructibleProp): void {
    if (p.cityGroup) {
      const bindings = p.cityGroup.bindings;
      if (bindings.length === 0) return;
      _propQuat.setFromEuler(p.rot);
      for (let i = 0; i < bindings.length; i++) {
        const b = bindings[i];
        const oy = b.offsetY ? b.offsetY(p.instIdx) : 0;
        if (oy !== 0) {
          _offsetVec.set(0, oy, 0).applyQuaternion(_propQuat);
          _dummy.position.set(
            p.pos.x + _offsetVec.x,
            p.pos.y + _offsetVec.y,
            p.pos.z + _offsetVec.z
          );
        } else {
          _dummy.position.copy(p.pos);
        }
        _dummy.quaternion.copy(_propQuat);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        b.mesh.setMatrixAt(p.instIdx, _dummy.matrix);
      }
      return;
    }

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
    for (const grp of this.cityGroups) {
      for (const b of grp.bindings) {
        b.mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  public reset(): void {
    for (const p of this.props) {
      p.knocked = false;
      p.settled = false;
      p.geyserTimer = 0;
      p.pos.copy(p.homePos);
      p.rot.set(0, p.homeYaw, 0);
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
    onSmash: (prop: DestructibleProp, speed: number) => void,
    carMassKg = 1550
  ): void {
    const speed = Math.hypot(carVel.x, carVel.z);
    if (speed < 1.8) return;

    const searchR = carRadius + 1.4;
    const cx0 = this.toCell(carPos.x - searchR);
    const cx1 = this.toCell(carPos.x + searchR);
    const cz0 = this.toCell(carPos.z - searchR);
    const cz1 = this.toCell(carPos.z + searchR);

    for (let cz = cz0; cz <= cz1; cz++) {
      const row = cz * this.gridDim;
      for (let cx = cx0; cx <= cx1; cx++) {
        const bucket = this.cells[row + cx];
        for (let bi = 0; bi < bucket.length; bi++) {
          const p = this.props[bucket[bi]];
          if (p.knocked) continue;

          // Never collide with props currently hidden on 'low' detail tier!
          if (p.cityGroup) {
            if (p.cityGroup.bindings.length === 0) continue;
            if (!p.cityGroup.bindings[0].mesh.visible) continue;
          }

          const dx = p.pos.x - carPos.x;
          const dz = p.pos.z - carPos.z;
          const hitDist = carRadius + p.radius;
          if (dx * dx + dz * dz < hitDist * hitDist && Math.abs(p.pos.y - carPos.y) < 2.6) {
            p.knocked = true;
            p.settled = false;

            const inv = 1 / Math.max(0.1, Math.hypot(dx, dz));
            const isTallPole = p.kind === 'lamp' || p.kind === 'signal';
            const launch = isTallPole
              ? Math.max(6.5, speed * 0.72)
              : Math.max(9.5, speed * 1.25);

            // Realistic mass-ratio slowdown of the hitting car (cones barely felt; heavy lamps/signals slow ~9-13%!)
            const slowRatio = THREE.MathUtils.clamp(
              p.massKg / (carMassKg + p.massKg),
              0.004,
              0.14
            );
            carVel.x *= 1 - slowRatio;
            carVel.z *= 1 - slowRatio;

            p.vel.set(
              carVel.x * (isTallPole ? 0.75 : 1.08) + dx * inv * launch * 0.42,
              isTallPole
                ? 3.8 + Math.min(7.5, speed * 0.2)
                : 5.5 + Math.min(12.0, speed * 0.34),
              carVel.z * (isTallPole ? 0.75 : 1.08) + dz * inv * launch * 0.42
            );

            // Tall poles pitch/topple cleanly away from impact direction; smaller props spin wildly!
            if (isTallPole) {
              const impactYaw = Math.atan2(carVel.x, carVel.z);
              p.angVel.set(
                Math.cos(impactYaw) * (3.6 + Math.min(4.0, speed * 0.1)),
                (Math.random() - 0.5) * 3.5,
                -Math.sin(impactYaw) * (3.6 + Math.min(4.0, speed * 0.1))
              );
            } else {
              p.angVel.set(
                (Math.random() - 0.5) * 14,
                (Math.random() - 0.5) * 10,
                (Math.random() - 0.5) * 14
              );
            }

            if (p.kind === 'hydrant') {
              p.geyserTimer = 14.0;
            }
            onSmash(p, speed);
          }
        }
      }
    }
  }

  public update(
    dt: number,
    emitWaterGeyser: (origin: THREE.Vector3) => void
  ): void {
    const safeDt = Math.min(dt, 0.05);
    let anyMoved = false;
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      if (!p.knocked) continue;

      if (p.geyserTimer > 0) {
        p.geyserTimer -= safeDt;
        emitWaterGeyser(p.homePos);
      }

      if (p.settled) continue;

      const ground = getTerrainHeight(p.pos.x, p.pos.z) + 0.18;
      if (p.vel.lengthSq() > 0.06 || p.pos.y > ground + 0.04 || p.angVel.lengthSq() > 0.08) {
        p.vel.y -= 24 * safeDt;
        p.pos.addScaledVector(p.vel, safeDt);

        if (p.pos.y < ground) {
          p.pos.y = ground;
          const isTallPole = p.kind === 'lamp' || p.kind === 'signal';
          p.vel.y = Math.abs(p.vel.y) * (isTallPole ? 0.24 : 0.36);
          if (p.vel.y < 0.7) p.vel.y = 0;
          p.vel.x *= isTallPole ? 0.64 : 0.72;
          p.vel.z *= isTallPole ? 0.64 : 0.72;
          p.angVel.multiplyScalar(isTallPole ? 0.62 : 0.75);
        }

        p.rot.x += p.angVel.x * safeDt;
        p.rot.y += p.angVel.y * safeDt;
        p.rot.z += p.angVel.z * safeDt;
        this.writePropMatrix(p);
        anyMoved = true;
      } else {
        p.vel.set(0, 0, 0);
        p.angVel.set(0, 0, 0);
        p.settled = true;
      }
    }
    if (anyMoved) {
      this.markAllDirty();
    }
  }
}
