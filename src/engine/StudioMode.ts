import * as THREE from 'three/webgpu';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { initAssetLoaders } from './RealAssetLoader';
import { VehiclePresetId, buildVehicleMesh } from '../gameplay/CarBuilder';
import {
  createGoldenGateStudioTower,
  createPaintedLadyVictorian,
  createPowellCableCar,
} from '../world/PhotoLandmarks';

/**
 * Fast 3-Angle Cyclorama Photo-Comparison Studio (`?studio=mustang`, `?studio=charger`, `?studio=landmarks`).
 * Displays hero assets side-by-side matching our real-life reference sheets so we can visually inspect & iterate!
 */
export async function launchModelStudio(assetId: string): Promise<void> {
  // Hide all game HUD/menu overlays for clean studio photography
  for (const id of ['hud', 'menu-overlay', 'result-overlay', 'gfx-drawer', 'photo-overlay']) {
    document.getElementById(id)?.classList.add('hidden');
  }

  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(1);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  await renderer.init();
  initAssetLoaders(renderer);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(assetId === 'landmarks' ? 0xb9d0e8 : 0xdce0e5);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envTarget.texture;

  const camera = new THREE.PerspectiveCamera(26, window.innerWidth / window.innerHeight, 0.2, 240);

  // Studio Cyclorama Floor
  const floorGeo = new THREE.PlaneGeometry(120, 60);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0xd0d4da, roughness: 0.76, metalness: 0.04 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  // Crisp 3-Point Daylight Studio Lighting
  const key = new THREE.DirectionalLight(0xfffaf2, 2.8);
  key.position.set(10, 18, 12);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -16;
  key.shadow.camera.right = 16;
  key.shadow.camera.top = 12;
  key.shadow.camera.bottom = -12;
  scene.add(key);

  const fill = new THREE.DirectionalLight(0xdbeafe, 1.25);
  fill.position.set(-12, 10, 8);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xffffff, 1.0);
  rim.position.set(0, 10, -14);
  scene.add(rim);

  if (assetId === 'landmarks') {
    camera.position.set(0, 4.1, 25.5);
    camera.lookAt(0, 2.85, 0);

    // Left: Golden Gate Bridge Tower Cutaway (scaled to 6.8m studio display height)
    const ggTower = createGoldenGateStudioTower();
    ggTower.scale.setScalar(0.046);
    ggTower.position.set(-6.9, -0.5, 0);
    ggTower.rotation.y = Math.PI * 0.5 - 0.38;
    scene.add(ggTower);

    // Center: Painted Ladies Victorian Row (3 heritage pastel Victorians stepped in 3/4 view!)
    const rowGroup = new THREE.Group();
    const rowColors: Array<[number, number, number]> = [
      [0x93a886, 0xf6f2e9, 0x4b5c42], // Sage Green
      [0xc79990, 0xf6f2e9, 0x74453f], // Dusty Rose
      [0xc8a36c, 0xf6f2e9, 0x6b4e2b], // Butterscotch Gold
    ];
    rowColors.forEach(([wall, trim, accent], i) => {
      const h = createPaintedLadyVictorian(wall, trim, accent, undefined, 0.2);
      h.position.set((i - 1) * 7.5, i * 0.45, 0);
      rowGroup.add(h);
    });
    rowGroup.scale.setScalar(0.28);
    rowGroup.position.set(-0.3, 0, 0.5);
    rowGroup.rotation.y = -0.52;
    scene.add(rowGroup);

    // Right: Powell-Hyde Cable Car in Front-3/4 view!
    const cableCar = createPowellCableCar();
    cableCar.scale.setScalar(1.12);
    cableCar.position.set(6.5, 0, 1.6);
    cableCar.rotation.y = -0.52;
    scene.add(cableCar);
  } else {
    camera.position.set(0, 2.35, 19.5);
    camera.lookAt(0, 0.65, 0);

    const presetMap: Record<string, VehiclePresetId> = {
      mustang: 'mustang',
      charger: 'target',
      target: 'target',
      interceptor: 'interceptor',
      panoz: 'panoz',
      cab: 'cab',
      bus: 'bus',
    };
    const preset = presetMap[assetId] ?? 'mustang';

    // Arrange 3 identical copies side-by-side: Front 3/4 (Left), Exact Side Profile (Center), Rear 3/4 (Right)
    const poses: Array<{ x: number; yaw: number }> = [
      { x: -5.3, yaw: -0.58 }, // Front 3/4
      { x: 0.0, yaw: Math.PI * 0.5 }, // Exact Side Profile
      { x: 5.3, yaw: -Math.PI + 0.62 }, // Rear 3/4
    ];

    for (const p of poses) {
      const built = buildVehicleMesh(preset);
      if (built.targetBeacon) built.targetBeacon.visible = false;
      built.root.position.set(p.x, 0, 0);
      built.root.rotation.y = p.yaw;
      scene.add(built.root);
    }
  }

  const renderOnce = () => {
    renderer.render(scene, camera);
  };
  renderOnce();

  // Re-render periodically during the first few seconds so async GLB hero assets appear cleanly
  let settleFrames = 0;
  const settleTimer = window.setInterval(() => {
    renderOnce();
    if (++settleFrames >= 16) {
      window.clearInterval(settleTimer);
    }
  }, 250);

  const onResize = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderOnce();
  };
  window.addEventListener('resize', onResize);

  window.addEventListener('beforeunload', () => {
    window.clearInterval(settleTimer);
    window.removeEventListener('resize', onResize);
    envTarget.dispose();
    pmrem.dispose();
    floorGeo.dispose();
    floorMat.dispose();
    renderer.dispose();
  });
}
