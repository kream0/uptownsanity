import * as THREE from 'three';
import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  GRID_MAX,
  GRID_MIN,
  HALF_ROAD,
  getSurfaceNormal,
  getTerrainHeight,
} from './Terrain';

type PedState = 'walk' | 'anticipation' | 'dodge' | 'recover';

interface ArticulatedPed {
  x: number;
  z: number;
  y: number;
  yaw: number;
  pelvisRoll: number;
  torsoPitch: number;
  headYaw: number;
  leftArmPitch: number;
  rightArmPitch: number;
  leftLegPitch: number;
  rightLegPitch: number;
  dirX: number;
  dirZ: number;
  walkSpeed: number;
  phase: number;
  state: PedState;
  stateTimer: number;
  dodgeVx: number;
  dodgeVz: number;
}

const _slopeN = new THREE.Vector3();
const _mRoot = new THREE.Matrix4();
const _mPelvis = new THREE.Matrix4();
const _mTorso = new THREE.Matrix4();
const _mPart = new THREE.Matrix4();
const _mLocal = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _vPos = new THREE.Vector3();
const _vScale = new THREE.Vector3(1, 1, 1);
const _eul = new THREE.Euler();

/**
 * GPU-Instanced Articulated Pedestrians (5 draw calls total for all 21 animated SF citizens, down from 189!):
 * - Full walk cycle blend space (counter-swinging arms, legs, hill-slope IK torso lean)
 * - Anticipation & head look-at when a fast car approaches
 * - Acrobatic dive-roll dodge (classic Midtown Madness invulnerable pedestrians!)
 */
export class PedestrianManager {
  public readonly group = new THREE.Group();
  private peds: ArticulatedPed[] = [];

  private torsoInst!: THREE.InstancedMesh;
  private headInst!: THREE.InstancedMesh;
  private hairInst!: THREE.InstancedMesh;
  private armInst!: THREE.InstancedMesh;
  private legInst!: THREE.InstancedMesh;

  constructor() {
    this.spawnPedestrians();
  }

  private spawnPedestrians(): void {
    const jacketColors = [0x1e293b, 0x334155, 0x7c2d12, 0x1e3a5f, 0x3f4f3c, 0x4b3832, 0x8a3b2c];

    const spawns: Array<{ x: number; z: number; color: number; count: number }> = [];
    let count = 0;
    for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
      for (let iz = GRID_MIN; iz < GRID_MAX; iz++) {
        // Include Market Street (ix === 2) plus alternating downtown blocks for authentic SF foot traffic!
        if (ix !== 2 && (ix + iz) % 2 !== 0) continue;
        const side = count % 2 === 0 ? 1 : -1;
        const x = ix * BLOCK_STRIDE + side * (HALF_ROAD + 2.05);
        const z = (iz + 0.5) * BLOCK_STRIDE + ((count % 3) - 1) * 14;
        if (x > BAY_SHORELINE_X - 3) continue;
        spawns.push({ x, z, color: jacketColors[count % jacketColors.length], count });
        count++;
      }
    }

    const n = spawns.length;
    const jacketMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xdfb18c, roughness: 0.74 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x261d17, roughness: 0.88 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1a202c, roughness: 0.88 });

    const headGeo = new THREE.SphereGeometry(0.145, 10, 8);
    const hairGeo = new THREE.SphereGeometry(0.153, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.56);
    const torsoGeo = new THREE.CapsuleGeometry(0.165, 0.32, 4, 8);
    torsoGeo.scale(1.18, 1.0, 0.72);
    torsoGeo.translate(0, 0.29, 0);
    const armGeo = new THREE.CapsuleGeometry(0.052, 0.42, 4, 6);
    armGeo.translate(0, -0.24, 0);
    const legGeo = new THREE.CapsuleGeometry(0.068, 0.58, 4, 6);
    legGeo.translate(0, -0.36, 0);

    this.torsoInst = new THREE.InstancedMesh(torsoGeo, jacketMat, n);
    this.headInst = new THREE.InstancedMesh(headGeo, skinMat, n);
    this.hairInst = new THREE.InstancedMesh(hairGeo, hairMat, n);
    this.armInst = new THREE.InstancedMesh(armGeo, jacketMat, n * 2);
    this.legInst = new THREE.InstancedMesh(legGeo, pantsMat, n * 2);

    this.torsoInst.castShadow = true;
    this.torsoInst.receiveShadow = true;
    this.legInst.castShadow = true;
    this.torsoInst.frustumCulled = false;
    this.headInst.frustumCulled = false;
    this.hairInst.frustumCulled = false;
    this.armInst.frustumCulled = false;
    this.legInst.frustumCulled = false;

    const col = new THREE.Color();
    spawns.forEach((s, i) => {
      col.setHex(s.color);
      this.torsoInst.setColorAt(i, col);
      this.armInst.setColorAt(i * 2, col);
      this.armInst.setColorAt(i * 2 + 1, col);

      const dirZ = s.count % 2 === 0 ? 1 : -1;
      this.peds.push({
        x: s.x,
        z: s.z,
        y: getTerrainHeight(s.x, s.z),
        yaw: Math.atan2(0, dirZ),
        pelvisRoll: 0,
        torsoPitch: 0,
        headYaw: 0,
        leftArmPitch: 0,
        rightArmPitch: 0,
        leftLegPitch: 0,
        rightLegPitch: 0,
        dirX: 0,
        dirZ,
        walkSpeed: 1.55 + (s.count % 4) * 0.24,
        phase: s.count * 1.1,
        state: 'walk',
        stateTimer: 0,
        dodgeVx: 0,
        dodgeVz: 0,
      });
    });

    this.group.add(this.torsoInst, this.headInst, this.hairInst, this.armInst, this.legInst);
    this.syncMatrices();
  }

  private syncMatrices(): void {
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];

      // Root world transform
      _eul.set(0, p.yaw, 0);
      _q.setFromEuler(_eul);
      _vPos.set(p.x, p.y, p.z);
      _mRoot.compose(_vPos, _q, _vScale);

      // Pelvis transform (y = 0.76, z roll)
      _eul.set(0, 0, p.pelvisRoll);
      _q.setFromEuler(_eul);
      _vPos.set(0, 0.76, 0);
      _mLocal.compose(_vPos, _q, _vScale);
      _mPelvis.multiplyMatrices(_mRoot, _mLocal);

      // Torso transform (hill pitch)
      _eul.set(p.torsoPitch, 0, 0);
      _q.setFromEuler(_eul);
      _vPos.set(0, 0, 0);
      _mLocal.compose(_vPos, _q, _vScale);
      _mTorso.multiplyMatrices(_mPelvis, _mLocal);
      this.torsoInst.setMatrixAt(i, _mTorso);

      // Head & Hair
      _eul.set(0, p.headYaw, 0);
      _q.setFromEuler(_eul);
      _vPos.set(0, 0.64, 0);
      _mLocal.compose(_vPos, _q, _vScale);
      _mPart.multiplyMatrices(_mTorso, _mLocal);
      this.headInst.setMatrixAt(i, _mPart);

      _vPos.set(0, 0.66, 0);
      _mLocal.compose(_vPos, _q, _vScale);
      _mPart.multiplyMatrices(_mTorso, _mLocal);
      this.hairInst.setMatrixAt(i, _mPart);

      // Left & Right Arms
      _eul.set(p.leftArmPitch, 0, 0);
      _q.setFromEuler(_eul);
      _vPos.set(-0.25, 0.5, 0);
      _mLocal.compose(_vPos, _q, _vScale);
      _mPart.multiplyMatrices(_mTorso, _mLocal);
      this.armInst.setMatrixAt(i * 2, _mPart);

      _eul.set(p.rightArmPitch, 0, 0);
      _q.setFromEuler(_eul);
      _vPos.set(0.25, 0.5, 0);
      _mLocal.compose(_vPos, _q, _vScale);
      _mPart.multiplyMatrices(_mTorso, _mLocal);
      this.armInst.setMatrixAt(i * 2 + 1, _mPart);

      // Left & Right Legs
      _eul.set(p.leftLegPitch, 0, 0);
      _q.setFromEuler(_eul);
      _vPos.set(-0.11, 0, 0);
      _mLocal.compose(_vPos, _q, _vScale);
      _mPart.multiplyMatrices(_mPelvis, _mLocal);
      this.legInst.setMatrixAt(i * 2, _mPart);

      _eul.set(p.rightLegPitch, 0, 0);
      _q.setFromEuler(_eul);
      _vPos.set(0.11, 0, 0);
      _mLocal.compose(_vPos, _q, _vScale);
      _mPart.multiplyMatrices(_mPelvis, _mLocal);
      this.legInst.setMatrixAt(i * 2 + 1, _mPart);
    }

    this.torsoInst.instanceMatrix.needsUpdate = true;
    this.headInst.instanceMatrix.needsUpdate = true;
    this.hairInst.instanceMatrix.needsUpdate = true;
    this.armInst.instanceMatrix.needsUpdate = true;
    this.legInst.instanceMatrix.needsUpdate = true;
  }

  public update(dt: number, threatPositions: Array<{ pos: THREE.Vector3; vel: THREE.Vector3 }>): void {
    for (const p of this.peds) {
      if (p.state === 'walk' || p.state === 'anticipation') {
        let closestDistSq = Infinity;
        let threatDx = 0;
        let threatDz = 0;

        for (const t of threatPositions) {
          const spdSq = t.vel.lengthSq();
          if (spdSq < 12.25) continue;
          const dx = p.x - t.pos.x;
          const dz = p.z - t.pos.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < closestDistSq) {
            closestDistSq = d2;
            threatDx = dx;
            threatDz = dz;
          }
        }

        if (closestDistSq < 12.5 * 12.5) {
          const inv = 1 / Math.max(0.1, Math.sqrt(closestDistSq));
          p.state = 'dodge';
          p.stateTimer = 0.78;
          p.dodgeVx = threatDx * inv * 12.0;
          p.dodgeVz = threatDz * inv * 12.0;
        } else if (closestDistSq < 22 * 22) {
          p.state = 'anticipation';
          const lookAngle = Math.atan2(-threatDx, -threatDz) - p.yaw;
          p.headYaw = THREE.MathUtils.clamp(lookAngle, -1.1, 1.1);
        } else {
          p.state = 'walk';
          p.headYaw = THREE.MathUtils.lerp(p.headYaw, 0, Math.min(1, dt * 6));
        }
      }

      if (p.state === 'dodge') {
        p.stateTimer -= dt;
        p.x += p.dodgeVx * dt;
        p.z += p.dodgeVz * dt;
        const u = 1 - Math.max(0, p.stateTimer / 0.78);
        const arc = Math.sin(u * Math.PI) * 1.45;
        p.y = getTerrainHeight(p.x, p.z) + arc;
        p.pelvisRoll = Math.sin(u * Math.PI) * 0.95;
        p.leftArmPitch = -2.4;
        p.rightArmPitch = -2.4;
        p.leftLegPitch = 0.75;
        p.rightLegPitch = -0.65;
        if (p.stateTimer <= 0) {
          p.state = 'recover';
          p.stateTimer = 0.35;
        }
      } else if (p.state === 'recover') {
        p.stateTimer -= dt;
        p.pelvisRoll = THREE.MathUtils.lerp(p.pelvisRoll, 0, Math.min(1, dt * 12));
        p.leftArmPitch = THREE.MathUtils.lerp(p.leftArmPitch, 0, Math.min(1, dt * 10));
        p.rightArmPitch = THREE.MathUtils.lerp(p.rightArmPitch, 0, Math.min(1, dt * 10));
        p.y = getTerrainHeight(p.x, p.z);
        if (p.stateTimer <= 0) {
          p.state = 'walk';
        }
      } else {
        p.phase += dt * p.walkSpeed * 4.2;
        p.x += p.dirX * p.walkSpeed * dt;
        p.z += p.dirZ * p.walkSpeed * dt;
        if (Math.abs(p.z) > 248) p.dirZ *= -1;

        const y = getTerrainHeight(p.x, p.z);
        getSurfaceNormal(p.x, p.z, _slopeN);
        const bob = Math.abs(Math.sin(p.phase)) * 0.055;
        p.y = y + bob;
        p.yaw = Math.atan2(p.dirX, p.dirZ);
        p.pelvisRoll = 0;

        const slopeDot = _slopeN.x * p.dirX + _slopeN.z * p.dirZ;
        p.torsoPitch = THREE.MathUtils.clamp(-slopeDot * 0.45, -0.25, 0.25);

        const swing = Math.sin(p.phase) * 0.55;
        p.leftLegPitch = swing;
        p.rightLegPitch = -swing;
        p.leftArmPitch = -swing * 0.72;
        p.rightArmPitch = swing * 0.72;
      }
    }

    this.syncMatrices();
  }
}
