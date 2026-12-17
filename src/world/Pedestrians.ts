import * as THREE from 'three';
import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  GRID_MAX,
  GRID_MIN,
  HALF_ROAD,
  getTerrainHeight,
} from './Terrain';

interface Pedestrian {
  group: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  walkSpeed: number;
  phase: number;
  dodgeTimer: number;
  dodgeVx: number;
  dodgeVz: number;
}

/**
 * Classic Midtown Madness invulnerable pedestrians: stroll SF sidewalks and
 * acrobatically dive away whenever a speeding vehicle approaches!
 */
export class PedestrianManager {
  public readonly group = new THREE.Group();
  private peds: Pedestrian[] = [];

  constructor() {
    this.spawnPedestrians();
  }

  private spawnPedestrians(): void {
    const jacketColors = [0xd97706, 0x2563eb, 0x059669, 0xb91c1c, 0x475569, 0x9333ea];
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xe8be9e, roughness: 0.75 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85 });

    const headGeo = new THREE.SphereGeometry(0.19, 8, 8);
    const torsoGeo = new THREE.BoxGeometry(0.42, 0.62, 0.24);
    const legGeo = new THREE.BoxGeometry(0.15, 0.68, 0.16);

    let count = 0;
    for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
      for (let iz = GRID_MIN; iz < GRID_MAX; iz++) {
        if ((ix + iz) % 2 !== 0) continue;
        const side = count % 2 === 0 ? 1 : -1;
        const x = ix * BLOCK_STRIDE + side * (HALF_ROAD + 1.8);
        const z = (iz + 0.5) * BLOCK_STRIDE + (count % 3 - 1) * 14;
        if (x > BAY_SHORELINE_X - 3) continue;

        const g = new THREE.Group();
        const jacketMat = new THREE.MeshStandardMaterial({
          color: jacketColors[count % jacketColors.length],
          roughness: 0.78,
        });

        const torso = new THREE.Mesh(torsoGeo, jacketMat);
        torso.position.y = 1.05;
        torso.castShadow = true;

        const head = new THREE.Mesh(headGeo, skinMat);
        head.position.y = 1.54;

        const leftLeg = new THREE.Mesh(legGeo, pantsMat);
        leftLeg.position.set(-0.11, 0.36, 0);

        const rightLeg = new THREE.Mesh(legGeo, pantsMat);
        rightLeg.position.set(0.11, 0.36, 0);

        g.add(torso, head, leftLeg, rightLeg);
        const y = getTerrainHeight(x, z);
        g.position.set(x, y, z);
        this.group.add(g);

        this.peds.push({
          group: g,
          leftLeg,
          rightLeg,
          x,
          z,
          dirX: 0,
          dirZ: count % 2 === 0 ? 1 : -1,
          walkSpeed: 1.5 + (count % 4) * 0.25,
          phase: count * 1.1,
          dodgeTimer: 0,
          dodgeVx: 0,
          dodgeVz: 0,
        });
        count++;
      }
    }
  }

  public update(dt: number, threatPositions: Array<{ pos: THREE.Vector3; vel: THREE.Vector3 }>): void {
    for (const p of this.peds) {
      // Check approaching cars for Midtown Madness dodge jump!
      if (p.dodgeTimer <= 0) {
        for (const t of threatPositions) {
          const speed = t.vel.length();
          if (speed < 4) continue;
          const dx = p.x - t.pos.x;
          const dz = p.z - t.pos.z;
          const distSq = dx * dx + dz * dz;
          if (distSq < 13 * 13) {
            const inv = 1 / Math.max(0.1, Math.sqrt(distSq));
            p.dodgeTimer = 0.75;
            p.dodgeVx = dx * inv * 11.5;
            p.dodgeVz = dz * inv * 11.5;
            break;
          }
        }
      }

      if (p.dodgeTimer > 0) {
        p.dodgeTimer -= dt;
        p.x += p.dodgeVx * dt;
        p.z += p.dodgeVz * dt;
        const arc = Math.sin(Math.max(0, p.dodgeTimer / 0.75) * Math.PI) * 1.35;
        p.group.position.set(p.x, getTerrainHeight(p.x, p.z) + arc, p.z);
        p.group.rotation.z = Math.sin(p.dodgeTimer * 9) * 0.45;
      } else {
        p.phase += dt * p.walkSpeed * 3.8;
        p.x += p.dirX * p.walkSpeed * dt;
        p.z += p.dirZ * p.walkSpeed * dt;

        // Patrol along city block
        if (Math.abs(p.z) > 250) {
          p.dirZ *= -1;
        }
        p.group.position.set(p.x, getTerrainHeight(p.x, p.z), p.z);
        p.group.rotation.y = Math.atan2(p.dirX, p.dirZ);
        p.group.rotation.z = 0;

        const swing = Math.sin(p.phase) * 0.45;
        p.leftLeg.rotation.x = swing;
        p.rightLeg.rotation.x = -swing;
      }
    }
  }
}
