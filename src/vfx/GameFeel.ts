import * as THREE from 'three';
import { getSurfaceHeight } from '../world/Terrain';
import { Vehicle } from '../gameplay/VehiclePhysics';

export type CameraMode = 'chase' | 'hood' | 'cinematic';

/**
 * Game Feel & Camera Rig:
 * - Spring-lagged Chase / Stunt Hood / Low Action cameras with look-ahead
 * - Speed-reactive dynamic FOV
 * - Directional damped screen shake & impact chromatic aberration pulse
 * - Hit-stop micro-freeze on heavy takedown rams
 * - Classic Midtown Madness 3D overhead directional arrow pointing to the Target Car
 */
export class GameFeelRig {
  public mode: CameraMode = 'chase';
  public hitStopTimer = 0;
  public impactPulse = 0;

  private shakeTrauma = 0;
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private initialized = false;
  private smoothYaw = 0;

  public readonly compassArrow: THREE.Group;

  constructor() {
    this.compassArrow = this.createCompassArrow();
  }

  private createCompassArrow(): THREE.Group {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: new THREE.Color(0xf59e0b),
      emissiveIntensity: 1.6,
      roughness: 0.2,
      metalness: 0.5,
      transparent: true,
      opacity: 0.68,
    });
    const wingGeo = new THREE.BoxGeometry(0.065, 0.045, 0.42);
    const leftWing = new THREE.Mesh(wingGeo, mat);
    leftWing.position.set(-0.11, 0, 0.08);
    leftWing.rotation.y = 0.54;
    const rightWing = new THREE.Mesh(wingGeo, mat);
    rightWing.position.set(0.11, 0, 0.08);
    rightWing.rotation.y = -0.54;
    g.add(leftWing, rightWing);
    return g;
  }

  public triggerImpact(severity: number, withHitStop = false): void {
    this.shakeTrauma = Math.min(1.0, this.shakeTrauma + severity);
    this.impactPulse = Math.min(1.0, this.impactPulse + severity * 1.1);
    if (withHitStop && severity > 0.45) {
      this.hitStopTimer = 0.042; // Crisp 42ms impact freeze
    }
  }

  public snapToVehicle(player: Vehicle, camera: THREE.PerspectiveCamera): void {
    this.smoothYaw = player.yaw;
    const dist = player.spec.id === 'bus' ? 12.5 : 8.5;
    const h = player.spec.id === 'bus' ? 4.8 : 3.2;
    this.camPos.set(
      player.pos.x - Math.sin(player.yaw) * dist,
      player.pos.y + h,
      player.pos.z - Math.cos(player.yaw) * dist
    );
    this.camLook.copy(player.pos).add(new THREE.Vector3(0, 1.4, 0));
    camera.position.copy(this.camPos);
    camera.lookAt(this.camLook);
    this.initialized = true;
  }

  public updateCamera(
    dt: number,
    player: Vehicle,
    objectivePos: THREE.Vector3 | null,
    camera: THREE.PerspectiveCamera,
    isMenuOrbit: boolean
  ): void {
    // Decay shake & impact chromatic aberration pulse
    this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.4);
    this.impactPulse = Math.max(0, this.impactPulse - dt * 3.8);

    if (isMenuOrbit) {
      // Dramatic low 3/4 automotive hero sweep (telephoto compression, framed cleanly right of the menu card!)
      const sweep = Math.sin(performance.now() * 0.00028) * 0.34;
      const baseAngle = player.yaw + 0.58 + sweep; // Front-left 3/4 angle showcasing fastback hood & Market St canyon
      const rad = player.spec.id === 'bus' ? 10.6 : 5.75;
      const camX = player.pos.x + Math.sin(baseAngle) * rad;
      const camZ = player.pos.z + Math.cos(baseAngle) * rad;
      const camY = player.pos.y + (player.spec.id === 'bus' ? 2.15 : 1.24) + Math.cos(performance.now() * 0.00035) * 0.08;
      camera.position.set(camX, camY, camZ);
      // Offset look target slightly to camera-left so the hero car sits cleanly in the open right 60% of the viewport
      const rightX = Math.cos(baseAngle);
      const rightZ = -Math.sin(baseAngle);
      const sideOffset = player.spec.id === 'bus' ? 1.35 : 0.92;
      camera.lookAt(
        player.pos.x - rightX * sideOffset,
        player.pos.y + (player.spec.id === 'bus' ? 1.25 : 0.72),
        player.pos.z - rightZ * sideOffset
      );
      camera.fov = THREE.MathUtils.lerp(camera.fov, 35, Math.min(1, dt * 6));
      camera.updateProjectionMatrix();
      this.compassArrow.visible = false;
      return;
    }

    if (!this.initialized) {
      this.snapToVehicle(player, camera);
    }

    // During a Spacebar drift, blend camera target yaw toward actual travel velocity so you see the car sliding sideways!
    let targetCamYaw = player.yaw;
    if (this.mode !== 'hood' && player.speedMps > 6.5 && (player.isDrifting || Math.abs(player.driftAngleDeg) > 10)) {
      const velYaw = Math.atan2(player.vel.x, player.vel.z);
      let dVel = velYaw - player.yaw;
      while (dVel > Math.PI) dVel -= Math.PI * 2;
      while (dVel < -Math.PI) dVel += Math.PI * 2;
      if (Math.abs(dVel) < Math.PI * 0.65) {
        targetCamYaw = player.yaw + dVel * 0.48;
      }
    }

    // Shortest angle interpolation for smooth camera lag behind drifts
    let dyaw = targetCamYaw - this.smoothYaw;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    const lagSpeed = this.mode === 'hood' ? 18 : player.isDrifting ? 4.4 : 6.2;
    this.smoothYaw += dyaw * Math.min(1, dt * lagSpeed);

    const sinY = Math.sin(this.smoothYaw);
    const cosY = Math.cos(this.smoothYaw);
    const speedNorm = THREE.MathUtils.clamp(player.speedMps / 52, 0, 1.25);

    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();

    if (this.mode === 'hood') {
      const hoodY = player.spec.id === 'bus' ? 2.4 : 1.48;
      desiredPos.set(
        player.pos.x + Math.sin(player.yaw) * 0.6,
        player.pos.y + hoodY,
        player.pos.z + Math.cos(player.yaw) * 0.6
      );
      desiredLook.set(
        player.pos.x + Math.sin(player.yaw) * 24,
        player.pos.y + hoodY - 0.25,
        player.pos.z + Math.cos(player.yaw) * 24
      );
      this.camPos.copy(desiredPos);
      this.camLook.lerp(desiredLook, Math.min(1, dt * 20));
    } else if (this.mode === 'cinematic') {
      const dist = (player.spec.id === 'bus' ? 11.5 : 7.0) + speedNorm * 1.4;
      desiredPos.set(
        player.pos.x - sinY * dist + cosY * 1.6,
        player.pos.y + 1.95,
        player.pos.z - cosY * dist - sinY * 1.6
      );
      desiredLook.set(
        player.pos.x + sinY * 10,
        player.pos.y + 1.25,
        player.pos.z + cosY * 10
      );
      this.camPos.lerp(desiredPos, Math.min(1, dt * 8.5));
      this.camLook.lerp(desiredLook, Math.min(1, dt * 11));
    } else {
      // Classic Midtown Madness Chase Cam with look-ahead
      const baseDist = player.spec.id === 'bus' ? 12.2 : 8.2;
      const dist = baseDist + speedNorm * 1.8;
      const height = (player.spec.id === 'bus' ? 4.8 : 3.25) + speedNorm * 0.35;
      desiredPos.set(
        player.pos.x - sinY * dist,
        player.pos.y + height,
        player.pos.z - cosY * dist
      );
      desiredLook.set(
        player.pos.x + sinY * (8 + speedNorm * 7),
        player.pos.y + (player.spec.id === 'bus' ? 2.1 : 1.35),
        player.pos.z + cosY * (8 + speedNorm * 7)
      );
      this.camPos.lerp(desiredPos, Math.min(1, dt * 9.5));
      this.camLook.lerp(desiredLook, Math.min(1, dt * 12));
    }

    // Keep camera smoothly above San Francisco hills
    const minTerrainY = getSurfaceHeight(this.camPos.x, this.camPos.z) + 1.15;
    if (this.camPos.y < minTerrainY) {
      this.camPos.y = minTerrainY;
    }

    // Apply trauma camera shake
    const shake = this.shakeTrauma * this.shakeTrauma * 0.65;
    camera.position.set(
      this.camPos.x + (Math.random() - 0.5) * shake,
      this.camPos.y + (Math.random() - 0.5) * shake,
      this.camPos.z + (Math.random() - 0.5) * shake
    );
    camera.lookAt(this.camLook);

    // Speed-reactive dynamic FOV (sensational sense of speed!)
    const targetFov = (this.mode === 'hood' ? 68 : 60) + speedNorm * 15;
    camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, Math.min(1, dt * 6));
    camera.updateProjectionMatrix();

    // Update Midtown Madness overhead 3D directional arrow above player pointing toward current objective!
    if (objectivePos) {
      this.compassArrow.visible = true;
      const arrowY = player.spec.id === 'bus' ? 4.9 : 3.55;
      this.compassArrow.position.set(player.pos.x, player.pos.y + arrowY, player.pos.z);
      const angle = Math.atan2(objectivePos.x - player.pos.x, objectivePos.z - player.pos.z);
      this.compassArrow.rotation.y = angle;
    } else {
      this.compassArrow.visible = false;
    }
  }
}
