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
  root: THREE.Group;
  pelvis: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  x: number;
  z: number;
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

/**
 * Articulated Hierarchical Pedestrians with Procedural Animation State Machines:
 * - Walk cycle blend space (counter-swinging arms, legs, torso lean on SF hills)
 * - Anticipation & head look-at when a fast car approaches
 * - Acrobatic dive-roll dodge (classic Midtown Madness invulnerable pedestrians!)
 */
export class PedestrianManager {
  public readonly group = new THREE.Group();
  private peds: ArticulatedPed[] = [];

  constructor() {
    this.spawnPedestrians();
  }

  private spawnPedestrians(): void {
    const jacketColors = [0xd97706, 0x2563eb, 0x059669, 0xb91c1c, 0x475569, 0x0f766e, 0xbe123c];
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xe6bc9a, roughness: 0.72 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x261d17, roughness: 0.85 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.7 });

    const headGeo = new THREE.SphereGeometry(0.17, 8, 8);
    const hairGeo = new THREE.SphereGeometry(0.178, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.55);
    const torsoGeo = new THREE.BoxGeometry(0.38, 0.56, 0.22);
    const armGeo = new THREE.BoxGeometry(0.11, 0.54, 0.11);
    const legGeo = new THREE.BoxGeometry(0.14, 0.66, 0.15);
    const shoeGeo = new THREE.BoxGeometry(0.15, 0.1, 0.24);

    let count = 0;
    for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
      for (let iz = GRID_MIN; iz < GRID_MAX; iz++) {
        if ((ix + iz) % 2 !== 0) continue;
        const side = count % 2 === 0 ? 1 : -1;
        const x = ix * BLOCK_STRIDE + side * (HALF_ROAD + 1.85);
        const z = (iz + 0.5) * BLOCK_STRIDE + ((count % 3) - 1) * 14;
        if (x > BAY_SHORELINE_X - 3) continue;

        const jacketMat = new THREE.MeshStandardMaterial({
          color: jacketColors[count % jacketColors.length],
          roughness: 0.75,
        });

        const root = new THREE.Group();
        const pelvis = new THREE.Group();
        pelvis.position.y = 0.76;
        root.add(pelvis);

        const torso = new THREE.Group();
        const torsoMesh = new THREE.Mesh(torsoGeo, jacketMat);
        torsoMesh.position.y = 0.28;
        torsoMesh.castShadow = true;
        torso.add(torsoMesh);
        pelvis.add(torso);

        const head = new THREE.Group();
        head.position.y = 0.64;
        const headMesh = new THREE.Mesh(headGeo, skinMat);
        const hairMesh = new THREE.Mesh(hairGeo, hairMat);
        hairMesh.position.y = 0.02;
        head.add(headMesh, hairMesh);
        torso.add(head);

        const makeArm = (sx: number) => {
          const pivot = new THREE.Group();
          pivot.position.set(sx * 0.25, 0.5, 0);
          const m = new THREE.Mesh(armGeo, jacketMat);
          m.position.y = -0.24;
          pivot.add(m);
          torso.add(pivot);
          return pivot;
        };
        const leftArm = makeArm(-1);
        const rightArm = makeArm(1);

        const makeLeg = (sx: number) => {
          const pivot = new THREE.Group();
          pivot.position.set(sx * 0.11, 0, 0);
          const m = new THREE.Mesh(legGeo, pantsMat);
          m.position.y = -0.33;
          const shoe = new THREE.Mesh(shoeGeo, shoeMat);
          shoe.position.set(0, -0.68, 0.05);
          pivot.add(m, shoe);
          pelvis.add(pivot);
          return pivot;
        };
        const leftLeg = makeLeg(-1);
        const rightLeg = makeLeg(1);

        root.position.set(x, getTerrainHeight(x, z), z);
        this.group.add(root);

        this.peds.push({
          root,
          pelvis,
          torso,
          head,
          leftArm,
          rightArm,
          leftLeg,
          rightLeg,
          x,
          z,
          dirX: 0,
          dirZ: count % 2 === 0 ? 1 : -1,
          walkSpeed: 1.55 + (count % 4) * 0.24,
          phase: count * 1.1,
          state: 'walk',
          stateTimer: 0,
          dodgeVx: 0,
          dodgeVz: 0,
        });
        count++;
      }
    }
  }

  public update(dt: number, threatPositions: Array<{ pos: THREE.Vector3; vel: THREE.Vector3 }>): void {
    for (const p of this.peds) {
      if (p.state === 'walk' || p.state === 'anticipation') {
        let closestDistSq = Infinity;
        let threatDx = 0;
        let threatDz = 0;

        for (const t of threatPositions) {
          const spd = t.vel.length();
          if (spd < 3.5) continue;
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
          // Head turns to look toward oncoming speeding car!
          const lookAngle = Math.atan2(-threatDx, -threatDz) - p.root.rotation.y;
          p.head.rotation.y = THREE.MathUtils.clamp(lookAngle, -1.1, 1.1);
        } else {
          p.state = 'walk';
          p.head.rotation.y = THREE.MathUtils.lerp(p.head.rotation.y, 0, Math.min(1, dt * 6));
        }
      }

      if (p.state === 'dodge') {
        p.stateTimer -= dt;
        p.x += p.dodgeVx * dt;
        p.z += p.dodgeVz * dt;
        const u = 1 - Math.max(0, p.stateTimer / 0.78);
        const arc = Math.sin(u * Math.PI) * 1.45;
        p.root.position.set(p.x, getTerrainHeight(p.x, p.z) + arc, p.z);
        p.pelvis.rotation.z = Math.sin(u * Math.PI) * 0.95;
        // Arms thrown up in classic Midtown Madness panic leap!
        p.leftArm.rotation.x = -2.4;
        p.rightArm.rotation.x = -2.4;
        p.leftLeg.rotation.x = 0.75;
        p.rightLeg.rotation.x = -0.65;
        if (p.stateTimer <= 0) {
          p.state = 'recover';
          p.stateTimer = 0.35;
        }
      } else if (p.state === 'recover') {
        p.stateTimer -= dt;
        p.pelvis.rotation.z = THREE.MathUtils.lerp(p.pelvis.rotation.z, 0, Math.min(1, dt * 12));
        p.leftArm.rotation.x = THREE.MathUtils.lerp(p.leftArm.rotation.x, 0, Math.min(1, dt * 10));
        p.rightArm.rotation.x = THREE.MathUtils.lerp(p.rightArm.rotation.x, 0, Math.min(1, dt * 10));
        p.root.position.set(p.x, getTerrainHeight(p.x, p.z), p.z);
        if (p.stateTimer <= 0) {
          p.state = 'walk';
        }
      } else {
        // Walk state with hill-slope IK torso lean & counter-swinging limbs
        p.phase += dt * p.walkSpeed * 4.2;
        p.x += p.dirX * p.walkSpeed * dt;
        p.z += p.dirZ * p.walkSpeed * dt;
        if (Math.abs(p.z) > 248) p.dirZ *= -1;

        const y = getTerrainHeight(p.x, p.z);
        getSurfaceNormal(p.x, p.z, _slopeN);
        const bob = Math.abs(Math.sin(p.phase)) * 0.055;
        p.root.position.set(p.x, y + bob, p.z);
        p.root.rotation.y = Math.atan2(p.dirX, p.dirZ);
        p.pelvis.rotation.z = 0;

        // Forward pitch IK adaptation when walking up/down San Francisco hills
        const slopeDot = _slopeN.x * p.dirX + _slopeN.z * p.dirZ;
        p.torso.rotation.x = THREE.MathUtils.clamp(-slopeDot * 0.45, -0.25, 0.25);

        const swing = Math.sin(p.phase) * 0.55;
        p.leftLeg.rotation.x = swing;
        p.rightLeg.rotation.x = -swing;
        p.leftArm.rotation.x = -swing * 0.72;
        p.rightArm.rotation.x = swing * 0.72;
      }
    }
  }
}
