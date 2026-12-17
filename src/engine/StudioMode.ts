import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { VehiclePresetId, buildVehicleMesh } from '../gameplay/CarBuilder';

/**
 * Fast 3-Angle Cyclorama Photo-Comparison Studio (`?studio=mustang`, `?studio=charger`, etc.).
 * Displays Front 3/4, Exact Side Profile, and Rear 3/4 side-by-side on a light studio floor
 * matching our real-life reference sheets so we can visually inspect & iterate until indistinguishable!
 */
export function launchModelStudio(assetId: string): void {
  // Hide all game HUD/menu overlays for clean studio photography
  for (const id of ['hud', 'menu-overlay', 'result-overlay', 'gfx-drawer', 'photo-overlay']) {
    document.getElementById(id)?.classList.add('hidden');
  }

  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdce0e5);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(26, window.innerWidth / window.innerHeight, 0.2, 200);
  camera.position.set(0, 2.35, 19.5);
  camera.lookAt(0, 0.65, 0);

  // Studio Cyclorama Floor
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 40),
    new THREE.MeshStandardMaterial({ color: 0xd0d4da, roughness: 0.72, metalness: 0.05 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  // Crisp 3-Point Automotive Studio Softbox Lighting
  const key = new THREE.DirectionalLight(0xfffaf2, 2.8);
  key.position.set(8, 14, 10);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -12;
  key.shadow.camera.right = 12;
  key.shadow.camera.top = 8;
  key.shadow.camera.bottom = -8;
  scene.add(key);

  const fill = new THREE.DirectionalLight(0xdbeafe, 1.2);
  fill.position.set(-10, 8, 6);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xffffff, 1.1);
  rim.position.set(0, 9, -12);
  scene.add(rim);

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
    { x: -5.3, yaw: -0.58 },          // Front 3/4
    { x: 0.0, yaw: Math.PI * 0.5 },   // Exact Side Profile
    { x: 5.3, yaw: -Math.PI + 0.62 }, // Rear 3/4
  ];

  for (const p of poses) {
    const built = buildVehicleMesh(preset);
    if (built.targetBeacon) built.targetBeacon.visible = false;
    built.root.position.set(p.x, 0, 0);
    built.root.rotation.y = p.yaw;
    scene.add(built.root);
  }

  // Render cleanly (static high-res studio shot + resize support — 0ms idle CPU!)
  const renderOnce = () => {
    renderer.render(scene, camera);
  };
  renderOnce();
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderOnce();
  });
}
