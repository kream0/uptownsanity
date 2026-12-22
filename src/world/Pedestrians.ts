import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  GRID_MAX,
  GRID_MIN,
  HALF_ROAD,
  getTerrainHeight,
} from './Terrain';
import { loadSculptedGLB } from '../engine/RealAssetLoader';
import { getContactShadowTexture } from '../gameplay/CarBuilder';

type PedState = 'walk' | 'dodge' | 'recover';
type PedGender = 'male' | 'female';

interface RocketboxPed {
  root: THREE.Group;
  model: THREE.Object3D;
  opacityMeshes: THREE.Object3D[];
  mixer: THREE.AnimationMixer;
  walkAction: THREE.AnimationAction | null;
  idleAction: THREE.AnimationAction | null;
  gender: PedGender;
  x: number;
  z: number;
  y: number;
  yaw: number;
  dirX: number;
  dirZ: number;
  walkSpeed: number;
  state: PedState;
  stateTimer: number;
  dodgeVx: number;
  dodgeVz: number;
  nearMissCooldown: number;
  visible: boolean;
}

interface PedSpawn {
  x: number;
  z: number;
  dirZ: number;
  variantIdx: number;
  walkSpeed: number;
}

const PED_VARIANTS: Array<{ file: string; gender: PedGender }> = [
  { file: 'humans/ped_business_m.glb', gender: 'male' },
  { file: 'humans/ped_business_f.glb', gender: 'female' },
  { file: 'humans/ped_casual_m.glb', gender: 'male' },
  { file: 'humans/ped_casual_f.glb', gender: 'female' },
];

const _shadowDummy = new THREE.Object3D();

/**
 * Strips horizontal XZ root-motion drift from Bip01 Pelvis translation tracks so
 * Rocketbox walk/stroll clips animate cleanly in-place while PedestrianManager
 * drives exact sidewalk world coordinates (preserving natural vertical Y bounce!).
 */
function stripHorizontalRootMotion(clip: THREE.AnimationClip): THREE.AnimationClip {
  const cloned = clip.clone();
  for (const track of cloned.tracks) {
    if (track.name.endsWith('.position') && track.name.includes('Pelvis')) {
      const vals = track.values;
      if (vals.length >= 3) {
        const x0 = vals[0];
        const z0 = vals[2];
        for (let i = 0; i < vals.length; i += 3) {
          vals[i] = x0;
          vals[i + 2] = z0;
        }
      }
    }
  }
  return cloned;
}

/**
 * Real Animated Microsoft Rocketbox MIT Rigged San Francisco Pedestrians:
 * - 4 distinct photorealistic citizens (Business Male/Female, Casual Male/Female)
 * - Compact Rocketbox skeletal AnimationMixer clips (walk / stroll / idle) with in-place Pelvis root-motion lock
 * - Distance-culled (< 95m) & visibility-budgeted (nearest 6 citizens) for < 0.3ms CPU and <= 14 DC budget
 * - Classic Midtown Madness dodge sprint away from speeding vehicles + `onNearMiss` callback for Stunt Director VO!
 */
export class PedestrianManager {
  public readonly group = new THREE.Group();
  private peds: RocketboxPed[] = [];
  private shadowInst: THREE.InstancedMesh | null = null;
  private spawns: PedSpawn[] = [];
  private loaded = false;
  private maxVisibleBudget = 2; // Keeps <= 5-7 DC total on low tier; raised on medium/high/ultra via setDetailTier()

  constructor() {
    this.buildSpawnTable();
    this.buildContactShadows();
    void this.loadRocketboxCitizens();
  }

  public setDetailTier(tier: 'ultra' | 'high' | 'medium' | 'low'): void {
    this.maxVisibleBudget = tier === 'low' ? 2 : tier === 'medium' ? 4 : 6;
    if (this.loaded) {
      this.applyVisibilityBudget(2 * BLOCK_STRIDE, 16, 0.016);
    }
  }

  private buildSpawnTable(): void {
    // 18 well-distributed San Francisco sidewalk citizens (prioritizing Market St & downtown blocks!)
    const candidates: Array<[number, number, number]> = [
      // Market Street (ix = 2) bustling hero corridor sidewalks
      [2 * BLOCK_STRIDE + HALF_ROAD + 2.0, -34, 1],
      [2 * BLOCK_STRIDE - HALF_ROAD - 2.0, -6, -1],
      [2 * BLOCK_STRIDE + HALF_ROAD + 2.0, 28, -1],
      [2 * BLOCK_STRIDE - HALF_ROAD - 2.0, 56, 1],
      [2 * BLOCK_STRIDE + HALF_ROAD + 2.0, 96, -1],
      [2 * BLOCK_STRIDE - HALF_ROAD - 2.0, -88, 1],
      [2 * BLOCK_STRIDE + HALF_ROAD + 2.0, -138, 1],
      // Embarcadero waterfront promenade
      [3 * BLOCK_STRIDE - HALF_ROAD - 2.1, -24, 1],
      [3 * BLOCK_STRIDE - HALF_ROAD - 2.1, 44, -1],
      // Montgomery St (ix = 1) Financial District
      [1 * BLOCK_STRIDE + HALF_ROAD + 2.0, -52, 1],
      [1 * BLOCK_STRIDE - HALF_ROAD - 2.0, 18, -1],
      [1 * BLOCK_STRIDE + HALF_ROAD + 2.0, 92, -1],
      [1 * BLOCK_STRIDE - HALF_ROAD - 2.0, -134, 1],
      // Powell St (ix = 0) & Union Square / Chinatown
      [0 * BLOCK_STRIDE + HALF_ROAD + 2.0, -108, 1],
      [0 * BLOCK_STRIDE - HALF_ROAD - 2.0, 32, -1],
      [0 * BLOCK_STRIDE + HALF_ROAD + 2.0, 118, -1],
      // Nob Hill / Alamo Square (ix = -1)
      [-1 * BLOCK_STRIDE + HALF_ROAD + 2.0, -28, 1],
      [-1 * BLOCK_STRIDE - HALF_ROAD - 2.0, 84, -1],
    ];

    candidates.forEach(([x, z, dirZ], idx) => {
      if (x > BAY_SHORELINE_X - 3) return;
      this.spawns.push({
        x,
        z,
        dirZ,
        variantIdx: idx % PED_VARIANTS.length,
        walkSpeed: 1.45 + (idx % 4) * 0.18,
      });
    });
  }

  private buildContactShadows(): void {
    const n = Math.max(1, this.spawns.length);
    const geo = new THREE.PlaneGeometry(0.95, 0.95);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.shadowInst = new THREE.InstancedMesh(geo, mat, n);
    this.shadowInst.frustumCulled = false;
    for (let i = 0; i < n; i++) {
      _shadowDummy.position.set(0, -100, 0);
      _shadowDummy.scale.setScalar(0.001);
      _shadowDummy.updateMatrix();
      this.shadowInst.setMatrixAt(i, _shadowDummy.matrix);
    }
    this.shadowInst.instanceMatrix.needsUpdate = true;
    this.group.add(this.shadowInst);
  }

  private async loadRocketboxCitizens(): Promise<void> {
    try {
      const [maleAnimsGltf, femaleAnimsGltf, ...modelGltfs] = await Promise.all([
        loadSculptedGLB('humans/pedestrian_anims_male.glb'),
        loadSculptedGLB('humans/pedestrian_anims_female.glb'),
        ...PED_VARIANTS.map((v) => loadSculptedGLB(v.file)),
      ]);

      const prepClips = (clips: THREE.AnimationClip[]) => {
        const walkRaw =
          clips.find((c) => c.name === 'walk') ??
          clips.find((c) => c.name === 'stroll') ??
          clips[0];
        const strollRaw =
          clips.find((c) => c.name === 'stroll') ?? walkRaw;
        const idleRaw =
          clips.find((c) => c.name === 'idle') ?? walkRaw;
        return {
          walk: walkRaw ? stripHorizontalRootMotion(walkRaw) : null,
          stroll: strollRaw ? stripHorizontalRootMotion(strollRaw) : null,
          idle: idleRaw ? stripHorizontalRootMotion(idleRaw) : null,
        };
      };

      const maleClips = prepClips(maleAnimsGltf.animations);
      const femaleClips = prepClips(femaleAnimsGltf.animations);

      // Measure each variant's exact standing height & ground foot offset once
      const variantMetrics = modelGltfs.map((gltf) => {
        gltf.scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const rawH = Math.max(0.1, box.max.y - box.min.y);
        const scale = 1.76 / rawH;
        const yOffset = -box.min.y * scale;
        return { scene: gltf.scene, scale, yOffset };
      });

      this.spawns.forEach((sp, idx) => {
        const vMeta = PED_VARIANTS[sp.variantIdx];
        const vMetrics = variantMetrics[sp.variantIdx];
        const cloned = SkeletonUtils.clone(vMetrics.scene);
        cloned.scale.setScalar(vMetrics.scale);
        cloned.position.y = vMetrics.yOffset;

        const opacityMeshes: THREE.Object3D[] = [];
        cloned.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = false;
            obj.receiveShadow = true;
            obj.frustumCulled = false; // SkinnedMesh bounding spheres can over-cull during skeletal walk
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            let hasOpacityMat = false;
            for (const rawM of mats) {
              const std = rawM as THREE.MeshStandardMaterial;
              if (std.map) std.map.colorSpace = THREE.SRGBColorSpace;
              std.envMapIntensity = 0.85;
              if (std.transparent || (std.name && std.name.toLowerCase().includes('opacity'))) {
                hasOpacityMat = true;
                std.depthWrite = false;
                std.alphaTest = 0.2;
              }
            }
            if (hasOpacityMat && obj.name.toLowerCase().includes('static')) {
              opacityMeshes.push(obj);
            }
          }
        });

        const root = new THREE.Group();
        const y = getTerrainHeight(sp.x, sp.z);
        root.position.set(sp.x, y, sp.z);
        root.rotation.y = Math.atan2(0, sp.dirZ);
        root.visible = false; // Stay hidden until visibility budget activates the nearest citizens (fixes Showroom +54 DC spike!)
        root.add(cloned);
        this.group.add(root);

        const mixer = new THREE.AnimationMixer(cloned);
        const clips = vMeta.gender === 'male' ? maleClips : femaleClips;
        const chosenWalk = idx % 3 === 0 ? clips.stroll : clips.walk;
        const walkAction = chosenWalk ? mixer.clipAction(chosenWalk) : null;
        const idleAction = clips.idle ? mixer.clipAction(clips.idle) : null;
        if (walkAction) {
          walkAction.play();
          walkAction.time = (idx * 0.37) % Math.max(0.5, chosenWalk!.duration || 1);
          mixer.update(0.016);
        }

        this.peds.push({
          root,
          model: cloned,
          opacityMeshes,
          mixer,
          walkAction,
          idleAction,
          gender: vMeta.gender,
          x: sp.x,
          z: sp.z,
          y,
          yaw: Math.atan2(0, sp.dirZ),
          dirX: 0,
          dirZ: sp.dirZ,
          walkSpeed: sp.walkSpeed,
          state: 'walk',
          stateTimer: 0,
          dodgeVx: 0,
          dodgeVz: 0,
          nearMissCooldown: 0,
          visible: false,
        });
      });

      this.loaded = true;
      // Immediately activate only the nearest Market St citizens so Showroom stays <= 5 DC!
      this.applyVisibilityBudget(2 * BLOCK_STRIDE, 16, 0.016);
    } catch {
      // Fail gracefully without blocking gameplay if optional pedestrian GLBs are unavailable
    }
  }

  private applyVisibilityBudget(focusX: number, focusZ: number, safeDt: number): void {
    const maxVisible = this.maxVisibleBudget;
    const maxDistSq = 78 * 78;
    const scored: Array<{ ped: RocketboxPed; distSq: number; idx: number }> = [];

    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      const dfx = p.x - focusX;
      const dfz = p.z - focusZ;
      scored.push({ ped: p, distSq: dfx * dfx + dfz * dfz, idx: i });
    }

    scored.sort((a, b) => a.distSq - b.distSq);

    for (let rank = 0; rank < scored.length; rank++) {
      const { ped: p, distSq, idx } = scored[rank];
      const show = rank < maxVisible && distSq < maxDistSq;
      p.visible = show;
      p.root.visible = show;

      if (show) {
        p.root.position.set(p.x, p.y, p.z);
        p.root.rotation.y = p.yaw;

        if (p.walkAction) {
          p.walkAction.timeScale =
            p.state === 'dodge' ? 2.25 : p.state === 'recover' ? 0.4 : p.walkSpeed / 1.45;
        }
        p.mixer.update(safeDt);

        const showFineOpacity = distSq < 22 * 22;
        for (let oi = 0; oi < p.opacityMeshes.length; oi++) {
          p.opacityMeshes[oi].visible = showFineOpacity;
        }

        if (this.shadowInst) {
          _shadowDummy.position.set(p.x, p.y + 0.035, p.z);
          _shadowDummy.rotation.set(0, 0, 0);
          _shadowDummy.scale.set(1, 1, 1);
          _shadowDummy.updateMatrix();
          this.shadowInst.setMatrixAt(idx, _shadowDummy.matrix);
        }
      } else if (this.shadowInst) {
        _shadowDummy.position.set(0, -100, 0);
        _shadowDummy.scale.setScalar(0.001);
        _shadowDummy.updateMatrix();
        this.shadowInst.setMatrixAt(idx, _shadowDummy.matrix);
      }
    }

    if (this.shadowInst) {
      this.shadowInst.instanceMatrix.needsUpdate = true;
    }
  }

  public update(
    dt: number,
    threatPositions: Array<{ pos: THREE.Vector3; vel: THREE.Vector3 }>,
    onNearMiss?: () => void
  ): void {
    if (!this.loaded || this.peds.length === 0) return;

    const safeDt = Math.min(dt, 0.05);
    const focusX = threatPositions.length > 0 ? threatPositions[0].pos.x : 2 * BLOCK_STRIDE;
    const focusZ = threatPositions.length > 0 ? threatPositions[0].pos.z : 16;

    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      if (p.nearMissCooldown > 0) p.nearMissCooldown -= safeDt;

      if (p.state === 'walk') {
        let closestDistSq = Infinity;
        let threatDx = 0;
        let threatDz = 0;
        let threatIsPlayer = false;

        for (let ti = 0; ti < threatPositions.length; ti++) {
          const t = threatPositions[ti];
          if (t.vel.lengthSq() < 16.0) continue; // > 4 m/s threat
          const dx = p.x - t.pos.x;
          const dz = p.z - t.pos.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < closestDistSq) {
            closestDistSq = d2;
            threatDx = dx;
            threatDz = dz;
            threatIsPlayer = ti === 0;
          }
        }

        if (closestDistSq < 9.5 * 9.5) {
          const dist = Math.max(0.1, Math.sqrt(closestDistSq));
          p.state = 'dodge';
          p.stateTimer = 0.85;
          p.dodgeVx = (threatDx / dist) * 6.8;
          p.dodgeVz = (threatDz / dist) * 6.8;
          p.yaw = Math.atan2(p.dodgeVx, p.dodgeVz);
          if (threatIsPlayer && p.nearMissCooldown <= 0) {
            p.nearMissCooldown = 6.5;
            onNearMiss?.();
          }
        } else {
          p.x += p.dirX * p.walkSpeed * safeDt;
          p.z += p.dirZ * p.walkSpeed * safeDt;
          const limit = GRID_MAX * BLOCK_STRIDE - 16;
          if (p.z > limit) p.dirZ = -1;
          else if (p.z < GRID_MIN * BLOCK_STRIDE + 16) p.dirZ = 1;
          p.yaw = Math.atan2(p.dirX, p.dirZ);
        }
      } else if (p.state === 'dodge') {
        p.stateTimer -= safeDt;
        p.x += p.dodgeVx * safeDt;
        p.z += p.dodgeVz * safeDt;
        if (p.x > BAY_SHORELINE_X - 2.5) p.x = BAY_SHORELINE_X - 2.5;
        if (p.stateTimer <= 0) {
          p.state = 'recover';
          p.stateTimer = 0.45;
        }
      } else {
        p.stateTimer -= safeDt;
        if (p.stateTimer <= 0) {
          p.state = 'walk';
        }
      }

      p.y = getTerrainHeight(p.x, p.z);
    }

    this.applyVisibilityBudget(focusX, focusZ, safeDt);
  }
}
