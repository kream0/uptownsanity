import * as THREE from 'three';
import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  GRID_MAX,
  GRID_MIN,
  HALF_ROAD,
  getTerrainHeight,
} from './Terrain';

export type PropKind = 'hydrant' | 'crate' | 'cone' | 'mailbox';

export interface DestructibleProp {
  kind: PropKind;
  mesh: THREE.Object3D;
  homePos: THREE.Vector3;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  radius: number;
  knocked: boolean;
  geyserTimer: number;
}

/**
 * Manages knockable Midtown Madness street props (fire hydrants that erupt with water,
 * traffic cones, blue mailboxes, and stunt crates) with rigid-body tumbling physics.
 */
export class DestructiblePropsManager {
  public readonly group = new THREE.Group();
  public readonly props: DestructibleProp[] = [];

  constructor() {
    this.spawnCityProps();
  }

  private spawnCityProps(): void {
    const hydrantRed = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      roughness: 0.4,
      metalness: 0.4,
    });
    const hydrantCap = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.35,
      metalness: 0.7,
    });
    const coneOrange = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      roughness: 0.5,
    });
    const mailboxBlue = new THREE.MeshStandardMaterial({
      color: 0x1d4ed8,
      roughness: 0.45,
      metalness: 0.45,
    });
    const crateWood = new THREE.MeshStandardMaterial({
      color: 0xb48453,
      roughness: 0.85,
    });

    const hydrantBodyGeo = new THREE.CylinderGeometry(0.24, 0.28, 0.95, 8);
    const hydrantTopGeo = new THREE.SphereGeometry(0.24, 8, 6);
    const coneGeo = new THREE.ConeGeometry(0.32, 0.85, 8);
    const mailboxGeo = new THREE.BoxGeometry(0.58, 1.15, 0.52);
    const crateGeo = new THREE.BoxGeometry(1.05, 1.05, 1.05);

    let idx = 0;
    for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
      for (let iz = GRID_MIN; iz <= GRID_MAX; iz++) {
        const cx = ix * BLOCK_STRIDE;
        const cz = iz * BLOCK_STRIDE;
        const px = cx + HALF_ROAD + 1.05;
        const pz = cz - HALF_ROAD - 1.05;
        if (px > BAY_SHORELINE_X - 2) continue;

        idx++;
        const kind: PropKind =
          idx % 3 === 0 ? 'hydrant' : idx % 3 === 1 ? 'mailbox' : 'crate';
        const py = getTerrainHeight(px, pz);

        let obj: THREE.Object3D;
        let radius = 0.65;
        if (kind === 'hydrant') {
          const g = new THREE.Group();
          const body = new THREE.Mesh(hydrantBodyGeo, hydrantRed);
          body.position.y = 0.48;
          body.castShadow = true;
          const cap = new THREE.Mesh(hydrantTopGeo, hydrantCap);
          cap.position.y = 0.95;
          g.add(body, cap);
          obj = g;
        } else if (kind === 'mailbox') {
          const m = new THREE.Mesh(mailboxGeo, mailboxBlue);
          m.position.y = 0.58;
          m.castShadow = true;
          const g = new THREE.Group();
          g.add(m);
          obj = g;
        } else {
          const m = new THREE.Mesh(crateGeo, crateWood);
          m.position.y = 0.53;
          m.castShadow = true;
          const g = new THREE.Group();
          g.add(m);
          obj = g;
          radius = 0.8;
        }

        obj.position.set(px, py, pz);
        this.group.add(obj);
        this.props.push({
          kind,
          mesh: obj,
          homePos: new THREE.Vector3(px, py, pz),
          pos: new THREE.Vector3(px, py, pz),
          vel: new THREE.Vector3(),
          angVel: new THREE.Vector3(),
          radius,
          knocked: false,
          geyserTimer: 0,
        });

        // Add row of 3 realistic safety cones with dark rubber base & white reflective collar
        if ((ix === 2 || ix === 0) && Math.abs(iz) <= 1) {
          const coneBaseMat = new THREE.MeshStandardMaterial({ color: 0x181b20, roughness: 0.9 });
          const coneStripeMat = new THREE.MeshStandardMaterial({
            color: 0xf8fafc,
            emissive: new THREE.Color(0xffffff),
            emissiveIntensity: 0.2,
            roughness: 0.25,
          });
          const coneBaseGeo = new THREE.BoxGeometry(0.46, 0.06, 0.46);
          const coneBodyGeo = new THREE.CylinderGeometry(0.055, 0.21, 0.72, 10);
          const coneStripeGeo = new THREE.CylinderGeometry(0.11, 0.155, 0.14, 10);
          for (let c = 0; c < 3; c++) {
            const kx = cx - HALF_ROAD + 1.5;
            const kz = cz + 14 + c * 4.5;
            const ky = getTerrainHeight(kx, kz);
            const g = new THREE.Group();
            const base = new THREE.Mesh(coneBaseGeo, coneBaseMat);
            base.position.y = 0.03;
            const cone = new THREE.Mesh(coneBodyGeo, coneOrange);
            cone.position.y = 0.39;
            const stripe = new THREE.Mesh(coneStripeGeo, coneStripeMat);
            stripe.position.y = 0.5;
            g.add(base, cone, stripe);
            g.position.set(kx, ky, kz);
            this.group.add(g);
            this.props.push({
              kind: 'cone',
              mesh: g,
              homePos: new THREE.Vector3(kx, ky, kz),
              pos: new THREE.Vector3(kx, ky, kz),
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
  }

  public reset(): void {
    for (const p of this.props) {
      p.knocked = false;
      p.geyserTimer = 0;
      p.pos.copy(p.homePos);
      p.vel.set(0, 0, 0);
      p.angVel.set(0, 0, 0);
      p.mesh.position.copy(p.homePos);
      p.mesh.rotation.set(0, 0, 0);
    }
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

        p.mesh.position.copy(p.pos);
        p.mesh.rotation.x += p.angVel.x * dt;
        p.mesh.rotation.y += p.angVel.y * dt;
        p.mesh.rotation.z += p.angVel.z * dt;
      }
    }
  }
}
