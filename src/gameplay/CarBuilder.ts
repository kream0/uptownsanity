import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  Fn,
  abs,
  clamp,
  dot,
  float,
  length,
  materialColor,
  materialMetalness,
  materialRoughness,
  max,
  min,
  mix,
  normalize,
  normalGeometry,
  positionGeometry,
  smoothstep,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { loadSculptedGLB } from '../engine/RealAssetLoader';
import { batchGroupByPBRBucket } from '../world/PhotoLandmarks';

export type VehiclePresetId =
  | 'mustang'
  | 'interceptor'
  | 'bus'
  | 'panoz'
  | 'cab'
  | 'target'
  | 'traffic';

export interface VehicleSpec {
  id: VehiclePresetId;
  name: string;
  mass: number;
  accel: number;
  maxSpeed: number;
  brakeForce: number;
  turnRate: number;
  grip: number;
  driftGrip: number;
  length: number;
  width: number;
  height: number;
  maxHp: number;
  ramMultiplier: number;
}

export const VEHICLE_SPECS: Record<VehiclePresetId, VehicleSpec> = {
  mustang: {
    id: 'mustang',
    name: "'68 Fastback GT",
    mass: 1550,
    accel: 34,
    maxSpeed: 54,
    brakeForce: 46,
    turnRate: 2.55,
    grip: 9.2,
    driftGrip: 2.6,
    length: 4.66,
    width: 1.88,
    height: 1.31,
    maxHp: 100,
    ramMultiplier: 1.15,
  },
  interceptor: {
    id: 'interceptor',
    name: 'SFPD Interceptor',
    mass: 1920,
    accel: 35,
    maxSpeed: 56,
    brakeForce: 50,
    turnRate: 2.7,
    grip: 10.0,
    driftGrip: 3.1,
    length: 4.95,
    width: 1.94,
    height: 1.42,
    maxHp: 130,
    ramMultiplier: 1.35,
  },
  bus: {
    id: 'bus',
    name: 'Muni City Bus',
    mass: 6400,
    accel: 24,
    maxSpeed: 42,
    brakeForce: 34,
    turnRate: 1.95,
    grip: 8.2,
    driftGrip: 3.6,
    length: 8.8,
    width: 2.48,
    height: 2.85,
    maxHp: 220,
    ramMultiplier: 1.85,
  },
  panoz: {
    id: 'panoz',
    name: 'Panoz GTR-1',
    mass: 1280,
    accel: 46,
    maxSpeed: 65,
    brakeForce: 58,
    turnRate: 3.0,
    grip: 11.2,
    driftGrip: 3.4,
    length: 4.72,
    width: 2.02,
    height: 1.14,
    maxHp: 75,
    ramMultiplier: 0.95,
  },
  cab: {
    id: 'cab',
    name: 'SF Yellow Cab',
    mass: 1640,
    accel: 31,
    maxSpeed: 49,
    brakeForce: 46,
    turnRate: 2.85,
    grip: 9.8,
    driftGrip: 2.5,
    length: 4.74,
    width: 1.88,
    height: 1.42,
    maxHp: 110,
    ramMultiplier: 1.1,
  },
  target: {
    id: 'target',
    name: "'68 Charger R/T",
    mass: 1680,
    accel: 31,
    maxSpeed: 46,
    brakeForce: 42,
    turnRate: 2.5,
    grip: 8.8,
    driftGrip: 3.0,
    length: 5.08,
    width: 1.95,
    height: 1.33,
    maxHp: 100,
    ramMultiplier: 0.75,
  },
  traffic: {
    id: 'traffic',
    name: 'SF Civilian Car',
    mass: 1400,
    accel: 18,
    maxSpeed: 19,
    brakeForce: 32,
    turnRate: 2.2,
    grip: 9.0,
    driftGrip: 4.0,
    length: 4.5,
    width: 1.82,
    height: 1.4,
    maxHp: 60,
    ramMultiplier: 0.6,
  },
};

export interface BuiltVehicleMesh {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  frontWheels: THREE.Group[];
  rearWheels: THREE.Object3D[];
  brakeLightMat: THREE.MeshStandardMaterial;
  headlightMat: THREE.MeshStandardMaterial;
  headlightSpot?: THREE.SpotLight;
  sirenRed?: THREE.MeshStandardMaterial;
  sirenBlue?: THREE.MeshStandardMaterial;
  targetBeacon?: THREE.Group;
  paintMaterial: THREE.MeshStandardMaterial;
  hoodMesh?: THREE.Mesh;
  brakeHalos?: THREE.Sprite[];
}

let _contactShadowTex: THREE.CanvasTexture | null = null;
export function getContactShadowTexture(): THREE.CanvasTexture {
  if (_contactShadowTex) return _contactShadowTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  // Soft outer ambient penumbra
  const outer = ctx.createRadialGradient(128, 128, 30, 128, 128, 122);
  outer.addColorStop(0, 'rgba(0, 0, 0, 0.88)');
  outer.addColorStop(0.58, 'rgba(0, 0, 0, 0.56)');
  outer.addColorStop(0.84, 'rgba(0, 0, 0, 0.16)');
  outer.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = outer;
  ctx.fillRect(0, 0, 256, 256);

  // Tighter dark chassis underbody core (for realistic grounded silhouette!)
  ctx.save();
  ctx.filter = 'blur(12px)';
  ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
  ctx.beginPath();
  ctx.roundRect(54, 34, 148, 188, 34);
  ctx.fill();
  ctx.restore();

  // Four deep tire contact-patch AO pockets
  const wheelPts: Array<[number, number]> = [
    [60, 68],
    [196, 68],
    [60, 188],
    [196, 188],
  ];
  for (const [wx, wy] of wheelPts) {
    const wg = ctx.createRadialGradient(wx, wy, 4, wx, wy, 26);
    wg.addColorStop(0, 'rgba(0, 0, 0, 0.92)');
    wg.addColorStop(0.55, 'rgba(0, 0, 0, 0.42)');
    wg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = wg;
    ctx.fillRect(wx - 28, wy - 28, 56, 56);
  }

  _contactShadowTex = new THREE.CanvasTexture(c);
  return _contactShadowTex;
}

function createLicensePlateTexture(text: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0e1014';
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = '#e5b318';
  ctx.lineWidth = 7;
  ctx.strokeRect(7, 7, 242, 114);
  ctx.fillStyle = '#e5b318';
  ctx.font = 'bold 22px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('CALIFORNIA', 128, 34);
  ctx.font = 'bold 54px monospace';
  ctx.fillText(text, 128, 96);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createHoneycombGrilleTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#090b0d';
  ctx.fillRect(0, 0, 128, 64);
  ctx.strokeStyle = '#242930';
  ctx.lineWidth = 2;
  for (let y = 0; y < 64; y += 8) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(128, y);
    ctx.stroke();
  }
  for (let x = 0; x < 128; x += 10) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 64);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  return tex;
}

let _grilleTex: THREE.CanvasTexture | null = null;
function getGrilleTex(): THREE.CanvasTexture {
  if (!_grilleTex) _grilleTex = createHoneycombGrilleTexture();
  return _grilleTex;
}

/**
 * Extrudes a 2D side-profile THREE.Shape (Z horizontal, Y vertical) symmetrically across X width.
 * Note: bevelSize expands the outer profile by +bevelSize in Z and Y!
 */
function extrudeShapeSide(
  shape: THREE.Shape,
  width: number,
  bevelSize = 0.045,
  bevelThickness = 0.065,
  tumblehomeTopScale = 1.0,
  lowerTuck = 0.0
): THREE.BufferGeometry {
  const innerW = Math.max(0.08, width - bevelThickness * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: innerW,
    bevelEnabled: bevelSize > 0,
    bevelSegments: 4,
    curveSegments: 14,
    steps: 1,
    bevelSize,
    bevelThickness,
  });
  geo.translate(0, 0, -innerW * 0.5);
  geo.rotateY(-Math.PI / 2);

  // Sculpt realistic curved automotive tumblehome (inward roof taper) & lower rocker tuck!
  if (tumblehomeTopScale !== 1.0 || lowerTuck !== 0.0) {
    geo.computeBoundingBox();
    const bb = geo.boundingBox!;
    const minY = bb.min.y;
    const spanY = Math.max(0.01, bb.max.y - minY);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const t = THREE.MathUtils.clamp((y - minY) / spanY, 0, 1);
      // Smooth curved automotive cross-section (tucked bottom rocker -> full hip beltline -> tapered greenhouse crown)
      const topScale = THREE.MathUtils.lerp(1.0, tumblehomeTopScale, t * t);
      const botScale = 1.0 - lowerTuck * (1.0 - Math.min(1, t * 2.8)) * (1.0 - Math.min(1, t * 2.8));
      pos.setX(i, x * topScale * botScale);
    }
  }

  geo.computeVertexNormals();
  return geo;
}

function extrudePointsSide(
  points: Array<[number, number]>,
  width: number,
  bevelSize = 0.045,
  bevelThickness = 0.065
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], points[i][1]);
  }
  shape.closePath();
  return extrudeShapeSide(shape, width, bevelSize, bevelThickness);
}

/**
 * Builds a photo-accurate hollow-barrel 5-spoke Torq-Thrust / Magnum 500 wheel:
 * - Curved rubber tire made from LatheGeometry with real concave inner rim well (NOT a solid cylinder!)
 * - Gleaming deep-dish polished chrome outer barrel lip
 * - 5 clearly visible sculpted spokes recessed slightly inside the chrome lip
 * - Center chrome spinner hub cap & inner dark brake rotor
 * - Optional classic 1968 redline tire accent on Magnum 500 (Charger R/T)!
 */
const _wheelTemplateCache = new Map<string, THREE.Mesh>();

function buildDetailedWheel(
  radius: number,
  width: number,
  style: 'torqthrust' | 'magnum500' | 'steel' | 'bus'
): THREE.Mesh {
  const cacheKey = `${radius.toFixed(2)}_${width.toFixed(2)}_${style}`;
  const cached = _wheelTemplateCache.get(cacheKey);
  if (cached) {
    return cached.clone(true);
  }

  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x17191d,
    roughness: 0.82,
    metalness: 0.06,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xedf2f7,
    metalness: 0.96,
    roughness: 0.08,
  });
  const spokeMat = new THREE.MeshStandardMaterial({
    color: style === 'torqthrust' ? 0x626a75 : style === 'magnum500' ? 0xd0d7df : 0xb8c0c8,
    metalness: 0.82,
    roughness: 0.22,
  });
  const darkBarrelMat = new THREE.MeshStandardMaterial({
    color: 0x0e1014,
    metalness: 0.5,
    roughness: 0.45,
  });

  // Hollow Tire Profile via LatheGeometry (rotated so axis is X) — leaves open wheel rim dish!
  const hw = width * 0.5;
  const rimR = radius * 0.63;
  const profile = [
    new THREE.Vector2(rimR, -hw * 0.88),
    new THREE.Vector2(radius * 0.86, -hw),
    new THREE.Vector2(radius, -hw * 0.78),
    new THREE.Vector2(radius, hw * 0.78),
    new THREE.Vector2(radius * 0.86, hw),
    new THREE.Vector2(rimR, hw * 0.88),
    new THREE.Vector2(rimR * 0.96, 0),
    new THREE.Vector2(rimR, -hw * 0.88),
  ];
  const tireGeo = new THREE.LatheGeometry(profile, 28);
  tireGeo.rotateZ(-Math.PI / 2);
  const wheelMesh = new THREE.Mesh(tireGeo, tireMat);
  wheelMesh.castShadow = true;

  // Inner dark recessed barrel wall (set inward so spokes pop in 3D!)
  const backingGeo = new THREE.CylinderGeometry(rimR * 0.94, rimR * 0.94, width * 0.28, 20);
  backingGeo.rotateZ(Math.PI / 2);
  const backing = new THREE.Mesh(backingGeo, darkBarrelMat);
  wheelMesh.add(backing);

  // Gleaming deep-dish polished chrome rim lips on both outer faces
  const lipGeo = new THREE.TorusGeometry(rimR * 0.98, radius * 0.068, 10, 28);
  lipGeo.rotateY(Math.PI / 2);
  for (const sx of [-1, 1]) {
    const lip = new THREE.Mesh(lipGeo, chromeMat);
    lip.position.x = sx * (hw * 0.78);
    wheelMesh.add(lip);
  }

  // Optional 1968 Redline sidewall stripe on Dodge Charger R/T Magnum 500!
  if (style === 'magnum500') {
    const rlMat = new THREE.MeshBasicMaterial({ color: 0xc81e1e });
    const rlGeo = new THREE.TorusGeometry(radius * 0.76, 0.011, 6, 28);
    rlGeo.rotateY(Math.PI / 2);
    for (const sx of [-1, 1]) {
      const rl = new THREE.Mesh(rlGeo, rlMat);
      rl.position.x = sx * (hw * 0.94);
      wheelMesh.add(rl);
    }
  }

  // 5 Bold Sculpted Spokes (clearly visible inside the chrome dish!)
  if (style === 'torqthrust' || style === 'magnum500') {
    const spokeGeo = new THREE.BoxGeometry(0.045, rimR * 0.82, rimR * 0.28);
    for (const sx of [-1, 1]) {
      const faceX = sx * (hw * 0.52);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        const spoke = new THREE.Mesh(spokeGeo, spokeMat);
        spoke.position.set(faceX, Math.cos(a) * rimR * 0.44, Math.sin(a) * rimR * 0.44);
        spoke.rotation.x = a;
        wheelMesh.add(spoke);
      }
      // Chrome center knock-off dome cap
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(rimR * 0.22, rimR * 0.28, 0.07, 14),
        chromeMat
      );
      cap.rotation.z = Math.PI / 2;
      cap.position.x = sx * (hw * 0.62);
      wheelMesh.add(cap);
    }
  } else {
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(rimR * 0.78, rimR * 0.86, width * 0.72, 18),
      chromeMat
    );
    cap.rotation.z = Math.PI / 2;
    wheelMesh.add(cap);
  }

  batchStaticChildren(wheelMesh);
  _wheelTemplateCache.set(cacheKey, wheelMesh);
  return wheelMesh.clone(true);
}

function batchStaticChildren(parent: THREE.Object3D, exclude = new Set<THREE.Object3D>()): void {
  parent.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(parent.matrixWorld).invert();
  const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const toRemove: THREE.Object3D[] = [];
  const tempGeos: THREE.BufferGeometry[] = [];

  for (const child of [...parent.children]) {
    if (exclude.has(child)) continue;
    if (child instanceof THREE.Mesh && child.children.length === 0 && !Array.isArray(child.material)) {
      const mat = child.material;
      let g = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry.clone();
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) {
        g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      }
      for (const attr of Object.keys(g.attributes)) {
        if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
          g.deleteAttribute(attr);
        }
      }
      const rel = new THREE.Matrix4().multiplyMatrices(invRoot, child.matrixWorld);
      g.applyMatrix4(rel);
      tempGeos.push(g);
      let arr = batches.get(mat);
      if (!arr) {
        arr = [];
        batches.set(mat, arr);
      }
      arr.push(g);
      toRemove.push(child);
    }
  }

  for (const r of toRemove) parent.remove(r);
  for (const [mat, geos] of batches.entries()) {
    const merged = mergeGeometries(geos, false);
    if (merged) {
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
    }
  }
  for (const g of tempGeos) g.dispose();
}

/**
 * Helper to create a properly oriented dark wheel-well arch pocket tucked cleanly INSIDE the fender!
 */
function addWheelWellArches(
  bodyGroup: THREE.Group,
  width: number,
  frontZ: number,
  rearZ: number,
  archRadius: number,
  darkMat: THREE.MeshStandardMaterial,
  chromeMat?: THREE.MeshStandardMaterial
): void {
  // Semi-circular dark fender liner facing outward on left/right sides (in YZ plane, upper half y >= 0)
  const wellGeo = new THREE.CircleGeometry(archRadius, 18, 0, Math.PI);
  const lipGeo = new THREE.TorusGeometry(archRadius + 0.015, 0.016, 6, 18, Math.PI);

  for (const wz of [frontZ, rearZ]) {
    for (const sx of [-1, 1]) {
      const well = new THREE.Mesh(wellGeo, darkMat);
      well.position.set(sx * (width * 0.5 + 0.002), 0.37, wz);
      well.rotation.y = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
      bodyGroup.add(well);

      if (chromeMat) {
        const lip = new THREE.Mesh(lipGeo, chromeMat);
        lip.position.set(sx * (width * 0.5 + 0.004), 0.37, wz);
        lip.rotation.y = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
        bodyGroup.add(lip);
      }
    }
  }
}

/**
 * Photo-Matched 1968 Ford Mustang GT 390 Fastback (Bullitt Dark Highland Green):
 * Iterated against ref_mustang_68.jpg:
 * - Smooth Bezier curved fastback roofline & hood slope
 * - Forward-canted shark nose with proud recessed black honeycomb grille + chrome surround
 * - Twin circular 7" sealed-beam headlights in gleaming chrome buckets
 * - Subtle body-colored side C-scoop panel with crisp rear intake slot (NO ugly black box!)
 * - Chrome side window perimeter molding & 6 angled C-pillar fastback louvers
 * - Blacked-out concave rear tail fascia with TRIPLE VERTICAL CHROME-BEZEL RED TAILLIGHTS & round center Bullitt gas cap
 * - Curved wrap-around chrome front/rear bumpers, JJZ 109 plate, dual exhausts, 5-spoke Torq-Thrust mags!
 */
function buildMustang68Fastback(
  bodyGroup: THREE.Group,
  spec: VehicleSpec,
  paintMat: THREE.MeshStandardMaterial,
  chromeMat: THREE.MeshStandardMaterial,
  darkTrimMat: THREE.MeshStandardMaterial,
  glassMat: THREE.MeshStandardMaterial,
  headlightMat: THREE.MeshStandardMaterial,
  brakeLightMat: THREE.MeshStandardMaterial
): THREE.Mesh {
  const bevel = 0.04;

  // 1. Smoothly Curved Main Body Lower Profile (inner bounds [-2.22..+2.24], outer after bevel [-2.26..+2.28])
  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-2.18, 0.36);
  bodyShape.lineTo(-2.22, 0.56);
  bodyShape.lineTo(-2.16, 0.86); // Concave rear deck top lip
  bodyShape.quadraticCurveTo(-1.55, 0.93, -0.85, 0.90); // Muscular rear quarter haunch!
  bodyShape.lineTo(0.75, 0.89); // Crisp waist beltline
  bodyShape.quadraticCurveTo(1.55, 0.90, 2.15, 0.83); // Long sculpted Mustang hood slope
  bodyShape.lineTo(2.24, 0.74); // Iconic forward-leaning Mustang nose brow!
  bodyShape.lineTo(2.16, 0.44); // Front chin valance tuck
  bodyShape.lineTo(1.80, 0.32);
  bodyShape.lineTo(-1.82, 0.32);
  bodyShape.closePath();

  const mainBody = new THREE.Mesh(
    extrudeShapeSide(bodyShape, spec.width, bevel, 0.07, 0.96, 0.08),
    paintMat
  );
  mainBody.castShadow = true;
  mainBody.receiveShadow = true;
  bodyGroup.add(mainBody);

  // 2. Smooth Continuous Sweeping Fastback Greenhouse with real inward tumblehome taper!
  const roofShape = new THREE.Shape();
  roofShape.moveTo(-2.06, 0.88);
  roofShape.quadraticCurveTo(-1.18, 1.19, -0.45, 1.31); // Iconic smooth fastback sweep!
  roofShape.quadraticCurveTo(0.0, 1.34, 0.36, 1.30);     // Gently domed roof crown
  roofShape.lineTo(0.82, 0.89);                          // Raked A-pillar windshield base
  roofShape.closePath();

  const cabinRoof = new THREE.Mesh(
    extrudeShapeSide(roofShape, spec.width * 0.82, 0.035, 0.06, 0.78, 0.0),
    paintMat
  );
  cabinRoof.castShadow = true;
  bodyGroup.add(cabinRoof);

  // Wheel-well pockets with thin chrome fender eyebrow trim!
  addWheelWellArches(bodyGroup, spec.width, 1.44, -1.36, 0.42, darkTrimMat, chromeMat);

  // 3. Side Detailing: Body-colored sculpted side cove, chrome drip rail & side window molding, 6 C-pillar louvers
  for (const sx of [-1, 1]) {
    const sideX = sx * (spec.width * 0.5);

    // Subtle sculpted side C-scoop body crease (body-colored ridge + thin dark vertical rear intake slot!)
    const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.03, 1.15), paintMat);
    ridge.position.set(sideX + sx * 0.008, 0.72, -0.32);
    const intakeSlot = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.2, 0.07), darkTrimMat);
    intakeSlot.position.set(sideX + sx * 0.004, 0.62, -0.84);
    bodyGroup.add(ridge, intakeSlot);

    // Lower chrome rocker sill molding
    const rocker = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.045, 1.82), chromeMat);
    rocker.position.set(sideX + sx * 0.005, 0.34, 0.04);
    bodyGroup.add(rocker);

    // Side window glass framed in bright chrome molding (matches ref_mustang_68!)
    const winShape = new THREE.Shape();
    winShape.moveTo(-0.56, 0.94);
    winShape.lineTo(-0.46, 1.24);
    winShape.quadraticCurveTo(-0.08, 1.27, 0.28, 1.23);
    winShape.lineTo(0.70, 0.94);
    winShape.closePath();
    const wGeo = new THREE.ShapeGeometry(winShape, 10);
    wGeo.rotateY(-Math.PI / 2);
    const sideWin = new THREE.Mesh(wGeo, glassMat);
    sideWin.position.x = sx * (spec.width * 0.394);
    bodyGroup.add(sideWin);

    // Bright chrome window drip-rail & sill trim
    const sillChrome = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.022, 1.28), chromeMat);
    sillChrome.position.set(sx * (spec.width * 0.392), 0.935, 0.07);
    const topChrome = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.022, 0.78), chromeMat);
    topChrome.position.set(sx * (spec.width * 0.392), 1.255, -0.09);
    const aPillarChrome = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.44, 0.025), chromeMat);
    aPillarChrome.position.set(sx * (spec.width * 0.392), 1.09, 0.50);
    aPillarChrome.rotation.x = -0.82;
    bodyGroup.add(sillChrome, topChrome, aPillarChrome);

    // 6 Angled C-pillar Fastback Louver Slats (recessed dark slots)
    for (let lv = 0; lv < 6; lv++) {
      const t = lv / 5;
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16 - t * 0.06, 0.036), darkTrimMat);
      slat.position.set(sx * (spec.width * 0.386), 1.15 - t * 0.095, -0.75 - t * 0.40);
      slat.rotation.x = 0.26;
      bodyGroup.add(slat);
    }

    // Chrome mirror & door handle
    const mStem = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.03, 0.04), chromeMat);
    mStem.position.set(sx * (spec.width * 0.48), 0.95, 0.48);
    const mHead = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.075, 0.09), chromeMat);
    mHead.position.set(sx * (spec.width * 0.54), 0.98, 0.46);
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.03, 0.14), chromeMat);
    handle.position.set(sideX + sx * 0.01, 0.84, -0.32);
    bodyGroup.add(mStem, mHead, handle);

    // 1968 Side Markers (Amber front, Red rear)
    const fMark = new THREE.Mesh(
      new THREE.BoxGeometry(0.022, 0.045, 0.13),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: new THREE.Color(0xd97706), emissiveIntensity: 0.7 })
    );
    fMark.position.set(sideX + sx * 0.008, 0.56, 1.96);
    const rMark = new THREE.Mesh(
      new THREE.BoxGeometry(0.022, 0.045, 0.13),
      new THREE.MeshStandardMaterial({ color: 0xdc2626, emissive: new THREE.Color(0xb91c1c), emissiveIntensity: 0.7 })
    );
    rMark.position.set(sideX + sx * 0.008, 0.56, -1.96);
    bodyGroup.add(fMark, rMark);
  }

  // 4. Curved Front Windshield & Sloped Fastback Rear Window (proud of roof bevel!)
  const windF = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.70, 0.52, 0.04), glassMat);
  windF.position.set(0, 1.11, 0.61);
  windF.rotation.x = -0.82;
  const windChromeTop = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.72, 0.028, 0.05), chromeMat);
  windChromeTop.position.set(0, 1.31, 0.39);
  const rearGlass = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.64, 0.96, 0.04), glassMat);
  rearGlass.position.set(0, 1.09, -1.35);
  rearGlass.rotation.x = 1.24;
  bodyGroup.add(windF, windChromeTop, rearGlass);

  // 5. Sculpted Hood with Twin Bullitt Louvers (positioned cleanly at y = 0.925 above body bevel!)
  const hoodMesh = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.68, 0.045, 1.28), paintMat);
  hoodMesh.position.set(0, 0.925, 1.44);
  hoodMesh.rotation.x = 0.042;
  bodyGroup.add(hoodMesh);
  for (const sx of [-0.36, 0.36]) {
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.035, 0.42), darkTrimMat);
    vent.position.set(sx, 0.955, 1.42);
    vent.rotation.x = 0.042;
    bodyGroup.add(vent);
  }

  // 6. PROUD 1968 Bullitt Front Fascia (z = +2.29..+2.36 — cleanly OUTSIDE body nose bevel!)
  const grilleMat = new THREE.MeshStandardMaterial({
    map: getGrilleTex(),
    color: 0x181c22,
    roughness: 0.92,
    metalness: 0.1,
  });
  const grilleMouth = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.28, 0.08), grilleMat);
  grilleMouth.position.set(0, 0.67, 2.27);
  bodyGroup.add(grilleMouth);

  // Bright chrome grille outer bezel frame
  const gTop = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.028, 0.06), chromeMat);
  gTop.position.set(0, 0.81, 2.30);
  const gBot = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.028, 0.06), chromeMat);
  gBot.position.set(0, 0.53, 2.30);
  const gL = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.30, 0.06), chromeMat);
  gL.position.set(-0.61, 0.67, 2.30);
  const gR = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.30, 0.06), chromeMat);
  gR.position.set(0.61, 0.67, 2.30);
  bodyGroup.add(gTop, gBot, gL, gR);

  // Twin Proud 7-Inch Circular Sealed-Beam Headlights in Gleaming Chrome Buckets!
  const hlBucketGeo = new THREE.TorusGeometry(0.115, 0.022, 10, 20);
  const hlLensGeo = new THREE.CylinderGeometry(0.108, 0.108, 0.05, 18);
  hlLensGeo.rotateX(Math.PI / 2);
  for (const sx of [-0.75, 0.75]) {
    const bucket = new THREE.Mesh(hlBucketGeo, chromeMat);
    bucket.position.set(sx, 0.68, 2.31);
    const lens = new THREE.Mesh(hlLensGeo, headlightMat);
    lens.position.set(sx, 0.68, 2.295);
    bodyGroup.add(bucket, lens);
  }

  // Wrap-Around Chrome Front Bumper + Vertical Overriders + Lower Amber Turn Signals
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.08, 0.11, 0.14), chromeMat);
  frontBumper.position.set(0, 0.44, 2.35);
  bodyGroup.add(frontBumper);
  for (const sx of [-0.52, 0.52]) {
    const overrider = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.17, 0.16), chromeMat);
    overrider.position.set(sx, 0.45, 2.36);
    bodyGroup.add(overrider);
  }

  // 7. PROUD 1968 Mustang Concave Rear Tail Panel (z = -2.27..-2.34 — cleanly OUTSIDE rear bevel!)
  const tailPanel = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.90, 0.28, 0.06), darkTrimMat);
  tailPanel.position.set(0, 0.65, -2.255);
  bodyGroup.add(tailPanel);

  // TRIPLE VERTICAL CHROME-BEZEL RED TAILLIGHT BARS ON EACH SIDE (Iconic 1968 Mustang signature!)
  const barGeo = new THREE.BoxGeometry(0.072, 0.21, 0.04);
  const bezelGeo = new THREE.BoxGeometry(0.095, 0.24, 0.03);
  for (const side of [-1, 1]) {
    for (let b = 0; b < 3; b++) {
      const bx = side * (0.48 + b * 0.135);
      const bezel = new THREE.Mesh(bezelGeo, chromeMat);
      bezel.position.set(bx, 0.65, -2.285);
      const lamp = new THREE.Mesh(barGeo, brakeLightMat);
      lamp.position.set(bx, 0.65, -2.296);
      bodyGroup.add(bezel, lamp);
    }
  }

  // Big Gleaming Centered Round Pop-Open Chrome Fuel Cap Medallion!
  const gasCapRing = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.10, 0.055, 18), chromeMat);
  gasCapRing.rotation.x = Math.PI / 2;
  gasCapRing.position.set(0, 0.65, -2.29);
  const gasCapCenter = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.062, 16), darkTrimMat);
  gasCapCenter.rotation.x = Math.PI / 2;
  gasCapCenter.position.set(0, 0.65, -2.292);
  bodyGroup.add(gasCapRing, gasCapCenter);

  // Wrap-Around Chrome Rear Bumper, California Black-Plate "JJZ 109" & Dual Exhausts
  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.08, 0.115, 0.14), chromeMat);
  rearBumper.position.set(0, 0.43, -2.33);
  bodyGroup.add(rearBumper);

  const plate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.36, 0.17),
    new THREE.MeshBasicMaterial({ map: createLicensePlateTexture('JJZ 109') })
  );
  plate.position.set(0, 0.34, -2.335);
  plate.rotation.y = Math.PI;
  bodyGroup.add(plate);

  for (const sx of [-0.52, 0.52]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.34, 10), chromeMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(sx, 0.27, -2.26);
    bodyGroup.add(pipe);
  }

  return hoodMesh;
}

/**
 * Photo-Matched 1968 Dodge Charger R/T 440 Getaway Muscle Car
 * Iterated against ref_charger_68.jpg:
 * - Long sleek Coke-bottle body profile (5.08m)
 * - Flying-buttress C-pillar sail panels framing recessed vertical rear glass
 * - Cream R/T Bumblebee dual wrap-around rear tail stripe
 * - Full-width blacked-out hidden-headlight grille framed in chrome
 * - Proud blacked-out tail fascia with FOUR circular chrome-ringed red taillights!
 */
function buildCharger68RT(
  bodyGroup: THREE.Group,
  spec: VehicleSpec,
  paintMat: THREE.MeshStandardMaterial,
  chromeMat: THREE.MeshStandardMaterial,
  darkTrimMat: THREE.MeshStandardMaterial,
  glassMat: THREE.MeshStandardMaterial,
  headlightMat: THREE.MeshStandardMaterial,
  brakeLightMat: THREE.MeshStandardMaterial
): THREE.Mesh {
  const bevel = 0.04;
  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-2.44, 0.36);
  bodyShape.lineTo(-2.48, 0.58);
  bodyShape.lineTo(-2.44, 0.88);
  bodyShape.quadraticCurveTo(-1.45, 0.94, -0.75, 0.90);
  bodyShape.lineTo(0.88, 0.89);
  bodyShape.quadraticCurveTo(1.78, 0.90, 2.40, 0.84);
  bodyShape.lineTo(2.48, 0.70);
  bodyShape.lineTo(2.40, 0.42);
  bodyShape.lineTo(1.94, 0.32);
  bodyShape.lineTo(-1.94, 0.32);
  bodyShape.closePath();

  const body = new THREE.Mesh(extrudeShapeSide(bodyShape, spec.width, bevel, 0.07), paintMat);
  body.castShadow = true;
  body.receiveShadow = true;
  bodyGroup.add(body);

  // Smooth Roof Crown + Twin Flying-Buttress C-Pillar Sail Panels!
  const roofShape = new THREE.Shape();
  roofShape.moveTo(-0.92, 0.89);
  roofShape.lineTo(-0.88, 1.30);
  roofShape.quadraticCurveTo(-0.22, 1.34, 0.36, 1.30);
  roofShape.lineTo(0.90, 0.89);
  roofShape.closePath();
  const cabin = new THREE.Mesh(extrudeShapeSide(roofShape, spec.width * 0.76, 0.035, 0.055), paintMat);
  cabin.castShadow = true;
  bodyGroup.add(cabin);

  const buttressShape = new THREE.Shape();
  buttressShape.moveTo(-1.90, 0.90);
  buttressShape.quadraticCurveTo(-1.35, 1.18, -0.82, 1.31);
  buttressShape.lineTo(-0.76, 1.24);
  buttressShape.lineTo(-1.35, 0.90);
  buttressShape.closePath();
  for (const sx of [-1, 1]) {
    const sail = new THREE.Mesh(extrudeShapeSide(buttressShape, 0.16, 0.02, 0.025), paintMat);
    sail.position.x = sx * (spec.width * 0.355);
    sail.castShadow = true;
    bodyGroup.add(sail);
  }

  // Wheel-well pockets + chrome wheel arch trim
  addWheelWellArches(bodyGroup, spec.width, 1.56, -1.48, 0.42, darkTrimMat, chromeMat);

  // Tunneled vertical rear window, raked windshield & chrome-framed side glass
  const rearWin = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.60, 0.38, 0.04), glassMat);
  rearWin.position.set(0, 1.10, -0.92);
  rearWin.rotation.x = 0.24;
  const windF = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.72, 0.50, 0.04), glassMat);
  windF.position.set(0, 1.11, 0.65);
  windF.rotation.x = -0.82;
  bodyGroup.add(rearWin, windF);

  for (const sx of [-1, 1]) {
    const winShape = new THREE.Shape();
    winShape.moveTo(-0.78, 0.94);
    winShape.lineTo(-0.72, 1.24);
    winShape.quadraticCurveTo(-0.18, 1.27, 0.30, 1.24);
    winShape.lineTo(0.76, 0.94);
    winShape.closePath();
    const wGeo = new THREE.ShapeGeometry(winShape, 10);
    wGeo.rotateY(-Math.PI / 2);
    const sg = new THREE.Mesh(wGeo, glassMat);
    // Offset outside cabin width + bevel so smoked glass is cleanly proud of paint!
    sg.position.x = sx * (spec.width * 0.398);
    bodyGroup.add(sg);

    const sill = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.022, 1.54), chromeMat);
    sill.position.set(sx * (spec.width * 0.402), 0.935, 0.0);
    const topTrim = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.022, 1.06), chromeMat);
    topTrim.position.set(sx * (spec.width * 0.402), 1.255, -0.20);
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.1), chromeMat);
    mirror.position.set(sx * (spec.width * 0.53), 0.97, 0.54);
    bodyGroup.add(sill, topTrim, mirror);
  }

  // Cream R/T Bumblebee Dual Wrap-Around Tail Stripe (wraps cleanly over rear deck!)
  const stripeMat = new THREE.MeshPhysicalMaterial({ color: 0xf4ebd0, roughness: 0.2, clearcoat: 0.85 });
  for (const dz of [-2.06, -2.26]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.024, 0.64, 0.12), stripeMat);
    band.position.set(0, 0.645, dz);
    bodyGroup.add(band);
  }

  // Twin-Scallop Long Hood
  const hoodMesh = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.72, 0.045, 1.48), paintMat);
  hoodMesh.position.set(0, 0.925, 1.64);
  bodyGroup.add(hoodMesh);

  // PROUD Full-Width Blacked-Out Hidden-Headlight Grille framed in Chrome (z = +2.50..+2.56)
  const grilleMat = new THREE.MeshStandardMaterial({
    map: getGrilleTex(),
    color: 0x14171c,
    roughness: 0.92,
    metalness: 0.1,
  });
  const fullGrille = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.92, 0.25, 0.07), grilleMat);
  fullGrille.position.set(0, 0.67, 2.50);
  bodyGroup.add(fullGrille);
  for (const sx of [-0.66, 0.66]) {
    const slit = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.09, 0.03), headlightMat);
    slit.position.set(sx, 0.67, 2.54);
    bodyGroup.add(slit);
  }
  const gTop = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.95, 0.03, 0.07), chromeMat);
  gTop.position.set(0, 0.80, 2.52);
  const gBot = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.95, 0.03, 0.07), chromeMat);
  gBot.position.set(0, 0.54, 2.52);
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.08, 0.11, 0.15), chromeMat);
  frontBumper.position.set(0, 0.43, 2.56);
  bodyGroup.add(gTop, gBot, frontBumper);

  // PROUD Blacked-Out Rear Tail Panel + FOUR Circular Chrome-Ringed Red Taillights (z = -2.51..-2.56)!
  const tailPanel = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.92, 0.26, 0.07), darkTrimMat);
  tailPanel.position.set(0, 0.66, -2.505);
  bodyGroup.add(tailPanel);

  const ringGeo = new THREE.TorusGeometry(0.088, 0.018, 10, 20);
  const lampGeo = new THREE.CylinderGeometry(0.078, 0.078, 0.045, 18);
  lampGeo.rotateX(Math.PI / 2);
  for (const tx of [-0.74, -0.50, 0.50, 0.74]) {
    const ring = new THREE.Mesh(ringGeo, chromeMat);
    ring.position.set(tx, 0.66, -2.55);
    const lamp = new THREE.Mesh(lampGeo, brakeLightMat);
    lamp.position.set(tx, 0.66, -2.542);
    bodyGroup.add(ring, lamp);
  }

  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.08, 0.12, 0.15), chromeMat);
  rearBumper.position.set(0, 0.43, -2.56);
  bodyGroup.add(rearBumper);

  const plate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.36, 0.17),
    new THREE.MeshBasicMaterial({ map: createLicensePlateTexture('R/T 440') })
  );
  plate.position.set(0, 0.34, -2.565);
  plate.rotation.y = Math.PI;
  bodyGroup.add(plate);

  for (const sx of [-0.56, 0.56]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.34, 10), chromeMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(sx, 0.27, -2.48);
    bodyGroup.add(pipe);
  }

  return hoodMesh;
}

export function buildVehicleMesh(
  preset: VehiclePresetId,
  colorOverride?: number,
  enableHeadlightSpot = false
): BuiltVehicleMesh {
  const spec = VEHICLE_SPECS[preset];
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  // Grounded Contact Shadow
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(spec.width * 1.4, spec.length * 1.18),
    new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.03;
  root.add(shadowPlane);

  let primaryColor = 0x0b3a22; // Rich unmistakable 1968 Bullitt Dark Highland Green lacquer
  if (preset === 'interceptor') primaryColor = 0x0e1218;
  if (preset === 'bus') primaryColor = 0xa81919;
  if (preset === 'panoz') primaryColor = 0x10286b;
  if (preset === 'cab') primaryColor = 0xd9a106;
  if (preset === 'target') primaryColor = 0x820c10; // Deep gloss crimson Charger R/T
  if (preset === 'traffic') primaryColor = colorOverride ?? 0xd9a106;
  if (colorOverride !== undefined && preset !== 'traffic') primaryColor = colorOverride;

  const isHero = preset !== 'traffic';
  const paintMaterial: THREE.MeshStandardMaterial = isHero
    ? new THREE.MeshPhysicalMaterial({
        color: primaryColor,
        metalness: preset === 'bus' ? 0.24 : preset === 'panoz' ? 0.8 : 0.6,
        roughness: preset === 'bus' ? 0.28 : preset === 'panoz' ? 0.1 : 0.14,
        clearcoat: 1.0,
        clearcoatRoughness: 0.035,
        iridescence: preset === 'panoz' ? 0.55 : 0,
        iridescenceIOR: 1.35,
        envMapIntensity: 1.55,
      })
    : new THREE.MeshStandardMaterial({
        color: primaryColor,
        metalness: 0.48,
        roughness: 0.24,
        envMapIntensity: 1.25,
      });

  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xaeb8c4,
    metalness: 0.96,
    roughness: 0.06,
    envMapIntensity: 1.85,
  });

  const darkTrimMat = new THREE.MeshStandardMaterial({
    color: 0x0c0e12,
    roughness: 0.55,
    metalness: 0.3,
  });

  const glassMat = isHero
    ? new THREE.MeshPhysicalMaterial({
        color: 0x050910,
        metalness: 0.25,
        roughness: 0.03,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        envMapIntensity: 1.6,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
      })
    : new THREE.MeshStandardMaterial({
        color: 0x0a121c,
        metalness: 0.35,
        roughness: 0.08,
        envMapIntensity: 1.3,
      });

  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xfff4d6,
    emissive: new THREE.Color(0xffe1a0),
    emissiveIntensity: 1.4,
    roughness: 0.1,
  });

  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0x9e0404,
    emissive: new THREE.Color(0xd90404),
    emissiveIntensity: 0.38,
    roughness: 0.16,
  });

  let hoodMesh: THREE.Mesh | undefined;
  let sirenRed: THREE.MeshStandardMaterial | undefined;
  let sirenBlue: THREE.MeshStandardMaterial | undefined;
  let targetBeacon: THREE.Group | undefined;

  if (preset === 'mustang') {
    hoodMesh = buildMustang68Fastback(
      bodyGroup,
      spec,
      paintMaterial,
      chromeMat,
      darkTrimMat,
      glassMat,
      headlightMat,
      brakeLightMat
    );
  } else if (preset === 'target') {
    hoodMesh = buildCharger68RT(
      bodyGroup,
      spec,
      paintMaterial,
      chromeMat,
      darkTrimMat,
      glassMat,
      headlightMat,
      brakeLightMat
    );
    targetBeacon = new THREE.Group();
    const arrowMat = new THREE.MeshStandardMaterial({
      color: 0xff2a2a,
      emissive: new THREE.Color(0xff2020),
      emissiveIntensity: 2.6,
      roughness: 0.2,
      transparent: true,
      opacity: 0.82,
    });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.58, 4), arrowMat);
    cone.rotation.x = Math.PI;
    cone.position.y = 2.55;
    targetBeacon.add(cone);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.36, 0.035, 8, 20),
      arrowMat
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 2.95;
    targetBeacon.add(ring);
    root.add(targetBeacon);
  } else if (preset === 'bus') {
    const busLowerProfile: Array<[number, number]> = [
      [-4.32, 0.42],
      [-4.34, 1.55],
      [4.28, 1.55],
      [4.36, 0.65],
      [4.24, 0.40],
    ];
    const lower = new THREE.Mesh(extrudePointsSide(busLowerProfile, spec.width, 0.05, 0.07), paintMaterial);
    lower.castShadow = true;
    lower.receiveShadow = true;
    bodyGroup.add(lower);

    const creamMat = new THREE.MeshPhysicalMaterial({
      color: 0xf1ece1,
      roughness: 0.3,
      metalness: 0.14,
      clearcoat: 0.75,
    });
    const upper = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width - 0.06, 1.26, spec.length - 0.16),
      creamMat
    );
    upper.position.y = 2.18;
    upper.castShadow = true;
    bodyGroup.add(upper);

    const sideGlass = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width - 0.02, 0.84, spec.length - 1.0),
      glassMat
    );
    sideGlass.position.set(0, 2.1, -0.15);
    const frontGlass = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width - 0.24, 0.94, 0.12),
      glassMat
    );
    frontGlass.position.set(0, 2.08, spec.length * 0.5 - 0.04);
    bodyGroup.add(sideGlass, frontGlass);

    const destBoard = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.24, 0.1),
      new THREE.MeshStandardMaterial({
        color: 0x111111,
        emissive: new THREE.Color(0xf59e0b),
        emissiveIntensity: 1.8,
      })
    );
    destBoard.position.set(0, 2.68, spec.length * 0.5 - 0.02);
    bodyGroup.add(destBoard);

    const fBump = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.08, 0.3, 0.24), chromeMat);
    fBump.position.set(0, 0.52, spec.length * 0.5 + 0.08);
    const rBump = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.08, 0.3, 0.24), chromeMat);
    rBump.position.set(0, 0.52, -spec.length * 0.5 - 0.08);
    bodyGroup.add(fBump, rBump);

    for (const sx of [-0.9, 0.9]) {
      const hl = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.06, 12), headlightMat);
      hl.rotation.x = Math.PI / 2;
      hl.position.set(sx, 0.95, spec.length * 0.5 + 0.04);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.18, 0.06), brakeLightMat);
      tl.position.set(sx, 0.95, -spec.length * 0.5 - 0.04);
      bodyGroup.add(hl, tl);
    }
  } else if (preset === 'panoz') {
    const wedgeProfile: Array<[number, number]> = [
      [-2.26, 0.34],
      [-2.30, 0.88],
      [-1.05, 0.94],
      [0.65, 0.84],
      [2.24, 0.66],
      [2.30, 0.42],
      [2.16, 0.26],
      [-2.06, 0.26],
    ];
    const body = new THREE.Mesh(extrudePointsSide(wedgeProfile, spec.width, 0.045, 0.07), paintMaterial);
    body.castShadow = true;
    bodyGroup.add(body);
    addWheelWellArches(bodyGroup, spec.width, 1.46, -1.42, 0.42, darkTrimMat);

    const canopyProfile: Array<[number, number]> = [
      [-1.55, 0.88],
      [-0.65, 1.16],
      [0.18, 1.14],
      [0.72, 0.82],
    ];
    const canopy = new THREE.Mesh(extrudePointsSide(canopyProfile, spec.width * 0.66, 0.04, 0.06), glassMat);
    bodyGroup.add(canopy);

    const wingBlade = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 1.0, 0.07, 0.44), darkTrimMat);
    wingBlade.position.set(0, 1.24, -2.08);
    wingBlade.rotation.x = 0.14;
    bodyGroup.add(wingBlade);
    for (const sx of [-0.58, 0.58]) {
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.38, 0.28), darkTrimMat);
      pylon.position.set(sx, 1.02, -2.06);
      bodyGroup.add(pylon);
    }
    const splitter = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.06, 0.06, 0.35), darkTrimMat);
    splitter.position.set(0, 0.26, 2.26);
    bodyGroup.add(splitter);

    for (const sx of [-0.68, 0.68]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.12, 0.08), headlightMat);
      hl.position.set(sx, 0.62, 2.34);
      const tl = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 12), brakeLightMat);
      tl.rotation.x = Math.PI / 2;
      tl.position.set(sx, 0.72, -2.35);
      bodyGroup.add(hl, tl);
    }
  } else {
    const hl = spec.length * 0.5 - 0.04;
    const sedanProfile: Array<[number, number]> = [
      [-hl + 0.04, 0.36],
      [-hl, 0.60],
      [-hl + 0.08, 0.88],
      [-hl * 0.55, 0.90],
      [hl * 0.36, 0.90],
      [hl - 0.1, 0.84],
      [hl, 0.64],
      [hl - 0.08, 0.36],
    ];
    const body = new THREE.Mesh(extrudePointsSide(sedanProfile, spec.width, 0.04, 0.07), paintMaterial);
    body.castShadow = true;
    body.receiveShadow = true;
    bodyGroup.add(body);
    addWheelWellArches(bodyGroup, spec.width, spec.length * 0.31, -spec.length * 0.31, 0.41, darkTrimMat);

    const cabinMat =
      preset === 'interceptor'
        ? new THREE.MeshPhysicalMaterial({ color: 0xf4f6f8, roughness: 0.2, clearcoat: 0.95 })
        : paintMaterial;
    const cabProfile: Array<[number, number]> = [
      [-hl * 0.56, 0.88],
      [-hl * 0.32, 1.36],
      [hl * 0.14, 1.36],
      [hl * 0.38, 0.88],
    ];
    const cabin = new THREE.Mesh(extrudePointsSide(cabProfile, spec.width * 0.78, 0.035, 0.055), cabinMat);
    cabin.castShadow = true;
    bodyGroup.add(cabin);

    const windF = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.72, 0.44, 0.04), glassMat);
    windF.position.set(0, 1.14, hl * 0.27);
    windF.rotation.x = -0.68;
    const windR = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.72, 0.42, 0.04), glassMat);
    windR.position.set(0, 1.14, -hl * 0.45);
    windR.rotation.x = 0.68;
    const sideWin = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.79, 0.34, hl * 0.72), glassMat);
    sideWin.position.set(0, 1.14, -hl * 0.09);
    bodyGroup.add(windF, windR, sideWin);

    const fBump = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.06, 0.13, 0.15), chromeMat);
    fBump.position.set(0, 0.43, hl + 0.08);
    const rBump = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.06, 0.13, 0.15), chromeMat);
    rBump.position.set(0, 0.43, -hl - 0.08);
    const grille = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.56, 0.22, 0.07), darkTrimMat);
    grille.position.set(0, 0.66, hl + 0.05);
    bodyGroup.add(fBump, rBump, grille);

    for (const sx of [-spec.width * 0.36, spec.width * 0.36]) {
      const hlMesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.14, 0.06), headlightMat);
      hlMesh.position.set(sx, 0.68, hl + 0.05);
      const tlMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.15, 0.06), brakeLightMat);
      tlMesh.position.set(sx, 0.68, -hl - 0.05);
      bodyGroup.add(hlMesh, tlMesh);
    }

    if (preset === 'interceptor') {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.44, 0.2), darkTrimMat);
      bar.position.set(0, 0.62, hl + 0.19);
      bodyGroup.add(bar);

      sirenRed = new THREE.MeshStandardMaterial({
        color: 0xef4444,
        emissive: new THREE.Color(0xff1111),
        emissiveIntensity: 3.8,
      });
      sirenBlue = new THREE.MeshStandardMaterial({
        color: 0x3b82f6,
        emissive: new THREE.Color(0x1d8cff),
        emissiveIntensity: 0.4,
      });
      const sL = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.15, 0.24), sirenRed);
      sL.position.set(-0.28, 1.46, -0.18);
      const sR = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.15, 0.24), sirenBlue);
      sR.position.set(0.28, 1.46, -0.18);
      bodyGroup.add(sL, sR);
    }

    if (preset === 'cab' || (preset === 'traffic' && primaryColor === 0xeab308)) {
      const sign = new THREE.Mesh(
        new THREE.BoxGeometry(0.62, 0.2, 0.28),
        new THREE.MeshStandardMaterial({
          color: 0xfef08a,
          emissive: new THREE.Color(0xfacc15),
          emissiveIntensity: 1.6,
        })
      );
      sign.position.set(0, 1.47, -0.1);
      bodyGroup.add(sign);
    }
  }

  let headlightSpot: THREE.SpotLight | undefined;
  if (enableHeadlightSpot) {
    headlightSpot = new THREE.SpotLight(0xfff0cc, 0, 68, Math.PI * 0.28, 0.55, 1.4);
    headlightSpot.position.set(0, 1.0, spec.length * 0.45);
    headlightSpot.target.position.set(0, 0.2, spec.length * 0.5 + 26);
    bodyGroup.add(headlightSpot);
    bodyGroup.add(headlightSpot.target);
  }

  // 4 Detailed 5-Spoke Muscle / Transit Wheels
  const wheelRadius = preset === 'bus' ? 0.5 : 0.37;
  const wheelWidth = preset === 'bus' ? 0.32 : 0.26;
  const wheelStyle =
    preset === 'mustang' || preset === 'panoz'
      ? 'torqthrust'
      : preset === 'target'
        ? 'magnum500'
        : preset === 'bus'
          ? 'bus'
          : 'steel';

  const frontAxleZ = preset === 'mustang' ? 1.44 : preset === 'target' ? 1.56 : spec.length * 0.31;
  const rearAxleZ = preset === 'mustang' ? -1.36 : preset === 'target' ? -1.48 : -spec.length * 0.31;
  const axleX = spec.width * 0.5 - 0.06;

  const frontWheels: THREE.Group[] = [];
  const rearWheels: THREE.Mesh[] = [];

  for (const sx of [-1, 1]) {
    const steerPivot = new THREE.Group();
    steerPivot.position.set(sx * axleX, wheelRadius, frontAxleZ);
    const wheel = buildDetailedWheel(wheelRadius, wheelWidth, wheelStyle);
    steerPivot.add(wheel);
    root.add(steerPivot);
    frontWheels.push(steerPivot);

    const rWheel = buildDetailedWheel(wheelRadius, wheelWidth, wheelStyle);
    rWheel.position.set(sx * axleX, wheelRadius, rearAxleZ);
    root.add(rWheel);
    rearWheels.push(rWheel);
  }

  // Batch static chassis trims/panels by material (cuts ~500 draw calls across city traffic + hero fleet!)
  const keepSeparate = new Set<THREE.Object3D>();
  if (hoodMesh) keepSeparate.add(hoodMesh);
  if (targetBeacon) keepSeparate.add(targetBeacon);
  if (headlightSpot) {
    keepSeparate.add(headlightSpot);
    keepSeparate.add(headlightSpot.target);
  }
  batchStaticChildren(bodyGroup, keepSeparate);

  const built: BuiltVehicleMesh = {
    root,
    bodyGroup,
    frontWheels,
    rearWheels,
    brakeLightMat,
    headlightMat,
    headlightSpot,
    sirenRed,
    sirenBlue,
    targetBeacon,
    paintMaterial,
    hoodMesh,
  };

  // Stream artist-sculpted Meshopt GLB vehicle asynchronously and swap out procedural fallback cleanly!
  upgradeVehicleWithSculptedGLB(
    built,
    preset,
    spec,
    paintMaterial,
    chromeMat,
    glassMat,
    headlightMat,
    brakeLightMat,
    colorOverride
  );

  return built;
}

let _trafficModelCounter = 0;

function pickGlbForPreset(preset: VehiclePresetId): string {
  switch (preset) {
    case 'mustang':
      return 'mustang_trellis.glb';
    case 'target':
      return 'retro_coupe.glb';
    case 'panoz':
      return 'grand_tourer.glb';
    case 'interceptor':
      return 'police_sedan.glb';
    case 'cab':
      return 'taxi_sedan.glb';
    case 'bus':
      return 'city_bus.glb';
    case 'traffic': {
      const pool = ['fancy_sedan.glb', 'wedge_coupe.glb', 'muscle_coupe.glb', 'delivery_van.glb', 'taxi_sedan.glb'];
      return pool[_trafficModelCounter++ % pool.length];
    }
  }
}

function upgradeVehicleWithSculptedGLB(
  built: BuiltVehicleMesh,
  preset: VehiclePresetId,
  spec: VehicleSpec,
  paintMat: THREE.MeshStandardMaterial,
  chromeMat: THREE.MeshStandardMaterial,
  glassMat: THREE.MeshStandardMaterial,
  headlightMat: THREE.MeshStandardMaterial,
  brakeLightMat: THREE.MeshStandardMaterial,
  colorOverride?: number
): void {
  const filename = pickGlbForPreset(preset);
  const preserveLivery =
    filename === 'police_sedan.glb' ||
    filename === 'taxi_sedan.glb' ||
    filename === 'city_bus.glb' ||
    filename === 'delivery_van.glb' ||
    filename === 'mustang_trellis.glb';

  loadSculptedGLB(filename)
    .then((gltf) => {
      const model = gltf.scene.clone(true);
      model.updateMatrixWorld(true);

      // Measure raw bounding box and scale uniformly to match real-world VehicleSpec length, sitting flush on y=0
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      // If model was authored lengthwise along X instead of Z, rotate 90 deg so front faces +Z
      if (size.x > size.z * 1.15) {
        model.rotation.y = Math.PI * 0.5;
        model.updateMatrixWorld(true);
        box.setFromObject(model);
        box.getSize(size);
        box.getCenter(center);
      }

      const scale = spec.length / Math.max(size.z, 0.1);
      const wrapper = new THREE.Group();
      model.scale.setScalar(scale);
      model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
      wrapper.add(model);

      // Enhance materials for photorealistic clearcoat HDRI reflections & working brake/headlights
      // Deduplicate cloned materials per GLB so shared-material sub-meshes batch cleanly!
      const matCache = new Map<THREE.Material, THREE.Material>();
      const preserveMats = new Set<THREE.Material>([
        paintMat,
        glassMat,
        chromeMat,
        brakeLightMat,
        headlightMat,
      ]);

      model.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        // Critical for hardware GPU MeshPhysicalMaterial / GTAO / shadowNormalBias: guarantee valid smooth normals!
        if (!obj.geometry.attributes.normal) {
          obj.geometry.computeVertexNormals();
        }
        obj.castShadow = true;
        obj.receiveShadow = true;

        const origMats = Array.isArray(obj.material) ? obj.material : [obj.material];
        const nextMats = origMats.map((rawMat) => {
          const cached = matCache.get(rawMat);
          if (cached) return cached;

          const m = rawMat as THREE.MeshStandardMaterial;
          const mName = (m.name || '').toLowerCase();

          // Photo-to-3D TRELLIS multi-view Bullitt Mustang: per-pixel 3D PBR separation via r187 TSL MeshPhysicalNodeMaterial
          // (deep obsidian smoked glass, carbon-black rubber tires, 5-spoke alloys, dark front grille, chrome bumpers & Bullitt Dark Highland Green lacquer!)
          if (filename === 'mustang_trellis.glb' && m.map) {
            m.map.colorSpace = THREE.SRGBColorSpace;
            m.map.needsUpdate = true;
            const trellisMat = new MeshPhysicalNodeMaterial({
              map: m.map,
              color: 0x7a9e84,
              roughness: 0.22,
              metalness: 0.46,
              clearcoat: 1.0,
              clearcoatRoughness: 0.055,
              envMapIntensity: 0.92,
            });
            trellisMat.userData.useDynamicProbe = true;

            const cCenterX = center.x;
            const cCenterZ = center.z;
            const cMinY = box.min.y;
            const cScale = scale;

            const invSS = (low: number, high: number, x: any) =>
              float(1.0).sub(smoothstep(low, high, x));

            const vCarPos = varying(
              vec3(
                positionGeometry.x.sub(cCenterX).mul(cScale),
                positionGeometry.y.sub(cMinY).mul(cScale),
                positionGeometry.z.sub(cCenterZ).mul(cScale)
              ),
              'vCarPos'
            );
            const vCarNorm = varying(normalize(normalGeometry), 'vCarNorm');

            const mustangGlassMask = (p: any, n: any) => {
              // Windshield (sloped forward & up)
              const ws = smoothstep(0.93, 1.01, p.y)
                .mul(invSS(1.32, 1.38, p.y))
                .mul(smoothstep(0.18, 0.28, p.z))
                .mul(invSS(0.76, 0.88, p.z))
                .mul(invSS(0.61, 0.71, abs(p.x)))
                .mul(smoothstep(0.24, 0.44, n.z))
                .mul(smoothstep(0.22, 0.42, n.y));
              // Fastback rear window (sloped back & up, tucked inside C-pillar sails)
              const rw = smoothstep(1.0, 1.08, p.y)
                .mul(invSS(1.31, 1.37, p.y))
                .mul(smoothstep(-1.64, -1.5, p.z))
                .mul(invSS(-0.62, -0.5, p.z))
                .mul(invSS(0.5, 0.61, abs(p.x)))
                .mul(invSS(-0.28, -0.12, n.z))
                .mul(smoothstep(0.34, 0.52, n.y));
              // Side door & quarter glass
              const sw = smoothstep(0.95, 1.02, p.y)
                .mul(invSS(1.29, 1.35, p.y))
                .mul(smoothstep(-0.7, -0.58, p.z))
                .mul(invSS(0.32, 0.44, p.z))
                .mul(smoothstep(0.51, 0.61, abs(p.x)))
                .mul(smoothstep(0.54, 0.74, abs(n.x)));
              return clamp(max(ws, max(rw, sw)), 0.0, 1.0);
            };

            const mustangWheelZone = (p: any) => {
              const fD = length(vec2(p.z.sub(1.35), p.y.sub(0.34)));
              const rD = length(vec2(p.z.add(1.28), p.y.sub(0.34)));
              return invSS(0.32, 0.42, min(fD, rD)).mul(smoothstep(0.55, 0.68, abs(p.x)));
            };

            const mustangGrilleMask = (p: any, n: any) =>
              smoothstep(1.92, 2.08, p.z)
                .mul(smoothstep(0.42, 0.5, p.y))
                .mul(invSS(0.76, 0.86, p.y))
                .mul(invSS(0.54, 0.7, abs(p.x)))
                .mul(smoothstep(0.28, 0.55, n.z));

            const mustangBumperMask = (p: any) =>
              clamp(
                smoothstep(2.14, 2.24, p.z)
                  .add(invSS(-2.24, -2.14, p.z))
                  .mul(smoothstep(0.26, 0.34, p.y))
                  .mul(invSS(0.44, 0.54, p.y)),
                0.0,
                1.0
              );

            // 1. Albedo Color Node (obsidian smoked glass, carbon-black tires, bright 5-spoke alloys, dark grille, deep Bullitt Dark Highland Green lacquer)
            trellisMat.colorNode = Fn(() => {
              const baseCol = vec4(materialColor as any);
              const cNorm = normalize(vCarNorm);
              const gMask = mustangGlassMask(vCarPos, cNorm);
              const wZone = mustangWheelZone(vCarPos);
              const grille = mustangGrilleMask(vCarPos, cNorm);
              const bumper = mustangBumperMask(vCarPos);

              const lum = dot(baseCol.rgb, vec3(0.299, 0.587, 0.114));
              const maxC = max(baseCol.r, max(baseCol.g, baseCol.b));
              const minC = min(baseCol.r, min(baseCol.g, baseCol.b));
              const sat = maxC.sub(minC).div(max(maxC, 0.001));

              let rgb: any = baseCol.rgb;
              // Deep obsidian smoked automotive glass (eliminates cloudy pale studio reflection baked into scan)
              rgb = mix(rgb, vec3(0.008, 0.014, 0.018), gMask.mul(0.97));
              // Matte carbon-black rubber tires & deep wheelwell arch shadow (preserves bright 5-spoke Torq-Thrust rims)
              const isRim = wZone
                .mul(smoothstep(0.22, 0.4, lum))
                .mul(smoothstep(0.68, 0.78, abs(vCarPos.x)));
              const isRubber = wZone.mul(float(1.0).sub(isRim));
              rgb = mix(rgb, rgb.mul(0.24), isRubber.mul(0.9));
              // Deepen recessed front honeycomb grille cavity ('68 shark-nose scoop)
              rgb = mix(rgb, vec3(0.01, 0.012, 0.015), grille.mul(0.94));
              // Authentic 1968 Bullitt Dark Highland Green metallic lacquer across all painted panels (including sunlit hood & roof!)
              const isChromeTrim = clamp(
                bumper.add(smoothstep(0.76, 0.9, lum).mul(invSS(0.04, 0.12, sat))),
                0.0,
                1.0
              );
              const isBody = float(1.0)
                .sub(gMask)
                .mul(float(1.0).sub(wZone))
                .mul(float(1.0).sub(grille))
                .mul(float(1.0).sub(isChromeTrim));
              const highlandGreen = rgb
                .mul(vec3(0.26, 0.54, 0.38))
                .add(vec3(0.008, 0.022, 0.014));
              rgb = mix(rgb, highlandGreen, isBody.mul(0.9));

              return vec4(rgb, baseCol.a);
            })();

            // 2. Roughness Node (0.07 smoked glass, 0.90 rubber tires, 0.16 alloy rims, 0.07 chrome bumpers, 0.62 grille, 0.22 Highland Green basecoat)
            trellisMat.roughnessNode = Fn(() => {
              const rawRgb = materialColor.rgb;
              const rNorm = normalize(vCarNorm);
              const gMask = mustangGlassMask(vCarPos, rNorm);
              const wZone = mustangWheelZone(vCarPos);
              const grille = mustangGrilleMask(vCarPos, rNorm);
              const bumper = mustangBumperMask(vCarPos);

              const rLum = dot(rawRgb, vec3(0.299, 0.587, 0.114));
              const isRim = wZone
                .mul(smoothstep(0.22, 0.4, rLum))
                .mul(smoothstep(0.68, 0.78, abs(vCarPos.x)));
              const isRubber = wZone.mul(float(1.0).sub(isRim));

              let r: any = materialRoughness;
              r = mix(r, 0.07, gMask);
              r = mix(r, 0.9, isRubber);
              r = mix(r, 0.16, isRim);
              r = mix(r, 0.62, grille);
              r = mix(r, 0.07, bumper);
              return r;
            })();

            // 3. Metalness Node (0.0 dielectric glass!, 0.0 rubber tires, 0.88 alloy rims, 0.94 chrome bumpers, 0.08 grille, 0.46 metallic body)
            trellisMat.metalnessNode = Fn(() => {
              const rawRgb = materialColor.rgb;
              const mNorm = normalize(vCarNorm);
              const gMask = mustangGlassMask(vCarPos, mNorm);
              const wZone = mustangWheelZone(vCarPos);
              const grille = mustangGrilleMask(vCarPos, mNorm);
              const bumper = mustangBumperMask(vCarPos);

              const mLum = dot(rawRgb, vec3(0.299, 0.587, 0.114));
              const isRim = wZone
                .mul(smoothstep(0.22, 0.4, mLum))
                .mul(smoothstep(0.68, 0.78, abs(vCarPos.x)));
              const isRubber = wZone.mul(float(1.0).sub(isRim));

              let met: any = materialMetalness;
              met = mix(met, 0.0, gMask);
              met = mix(met, 0.0, isRubber);
              met = mix(met, 0.88, isRim);
              met = mix(met, 0.08, grille);
              met = mix(met, 0.94, bumper);
              return met;
            })();

            // 4. Clearcoat Node (1.0 wet lacquer on Highland Green paint & chrome; 0.32 single-layer glint on dark glass; 0.0 matte on rubber & grille)
            trellisMat.clearcoatNode = Fn(() => {
              const rawRgb = materialColor.rgb;
              const ccNorm = normalize(vCarNorm);
              const gMask = mustangGlassMask(vCarPos, ccNorm);
              const wZone = mustangWheelZone(vCarPos);
              const grille = mustangGrilleMask(vCarPos, ccNorm);

              const ccLum = dot(rawRgb, vec3(0.299, 0.587, 0.114));
              const isRim = wZone
                .mul(smoothstep(0.22, 0.4, ccLum))
                .mul(smoothstep(0.68, 0.78, abs(vCarPos.x)));
              const isRubber = wZone.mul(float(1.0).sub(isRim));

              let cc: any = clamp(float(1.0).sub(isRubber).sub(grille.mul(0.95)), 0.0, 1.0);
              cc = mix(cc, 0.32, gMask);
              return cc;
            })();

            matCache.set(rawMat, trellisMat);
            preserveMats.add(trellisMat);
            return trellisMat;
          }

          // Textured vehicles (SFPD, Taxi, Muni Bus, Fancy Sedan, Muscle Coupe): preserve baked livery + boost clearcoat sheen
          if (m.map) {
            m.map.colorSpace = THREE.SRGBColorSpace;
            const cloned = m.clone();
            cloned.envMapIntensity = 1.35;
            if (preserveLivery) {
              cloned.roughness = Math.min(cloned.roughness ?? 0.5, 0.34);
              cloned.metalness = Math.max(cloned.metalness ?? 0.1, 0.22);
            } else {
              cloned.roughness = 0.24;
              cloned.metalness = 0.38;
              if (preset === 'traffic' && colorOverride !== undefined) {
                cloned.color.setHex(colorOverride).lerp(new THREE.Color(0xffffff), 0.35);
              }
            }
            matCache.set(rawMat, cloned);
            return cloned;
          }

          // Multi-material untextured sculpted cars (classic_muscle, retro_coupe, grand_tourer, wedge_coupe)
          if (mName.includes('glass') || mName.includes('window') || mName === 'material.003') {
            matCache.set(rawMat, glassMat);
            return glassMat;
          }
          if (
            mName.includes('brake') ||
            mName.includes('redlight') ||
            mName.includes('red_light') ||
            mName.includes('tailight') ||
            mName === 'material.008' ||
            (filename === 'classic_muscle.glb' && mName === 'material.004')
          ) {
            matCache.set(rawMat, brakeLightMat);
            return brakeLightMat;
          }
          if (mName.includes('headlight') || mName === 'light' || mName.includes('yellow_light')) {
            matCache.set(rawMat, headlightMat);
            return headlightMat;
          }
          if (
            mName.includes('chrome') ||
            mName.includes('rim') ||
            mName.startsWith('trim') ||
            mName === 'material.001'
          ) {
            matCache.set(rawMat, chromeMat);
            return chromeMat;
          }
          if (
            mName === 'chasis' ||
            mName === 'chasis_none' ||
            mName === 'body' ||
            mName === 'body.001' ||
            (filename === 'classic_muscle.glb' && mName === 'material')
          ) {
            matCache.set(rawMat, paintMat);
            return paintMat;
          }
          if (mName.includes('tire') || mName.includes('tyre')) {
            const tireM = m.clone();
            tireM.color.setHex(0x16181d);
            tireM.roughness = 0.85;
            tireM.metalness = 0.05;
            matCache.set(rawMat, tireM);
            return tireM;
          }

          const cloned = m.clone();
          cloned.envMapIntensity = 1.25;
          matCache.set(rawMat, cloned);
          return cloned;
        });

        obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0];
      });

      // Hide procedural fallback body meshes & procedural wheels (preserving beacons, lights & contact shadow!)
      const keepVisible = new Set<THREE.Object3D>();
      if (built.targetBeacon) keepVisible.add(built.targetBeacon);
      if (built.headlightSpot) {
        keepVisible.add(built.headlightSpot);
        keepVisible.add(built.headlightSpot.target);
      }
      for (const child of built.bodyGroup.children) {
        if (!keepVisible.has(child)) {
          child.visible = false;
        }
      }
      for (const fw of built.frontWheels) fw.visible = false;
      for (const rw of built.rearWheels) rw.visible = false;

      // Mount the sculpted GLB inside bodyGroup so pitch/roll suspension physics animate it naturally!
      built.bodyGroup.add(wrapper);

      // 1. Detach & bind real sculpted GLB wheel nodes into VehiclePhysics spin/steer BEFORE batching static body!
      bindSculptedGLBWheels(built, wrapper, model, filename, preserveMats);

      // 2. Collapse all remaining static body/trim/glass/light meshes in `model` into minimal PBR-bucketed draw calls!
      if (filename !== 'mustang_trellis.glb') {
        wrapper.updateMatrixWorld(true);
        const bodyContainer = new THREE.Group();
        bodyContainer.add(model);
        const batchedBody = batchGroupByPBRBucket(bodyContainer, preserveMats);
        wrapper.add(batchedBody);
      }

      // Authentic hero rear details: merged by material (4 DC instead of 14 DC!) + glowing taillight halos!
      if (preset === 'mustang' || preset === 'target') {
        const rearZ = -spec.length * 0.495;
        if (filename === 'mustang_trellis.glb') {
          // Iconic 1968 Mustang recessed triple-bar crimson taillight lenses (merged into 1 draw call!)
          const barParts: THREE.BufferGeometry[] = [];
          for (const side of [-1, 1]) {
            for (const barIdx of [-1, 0, 1]) {
              const g = new THREE.BoxGeometry(0.055, 0.145, 0.04);
              g.translate(side * (0.58 + barIdx * 0.115), 0.655, rearZ + 0.025);
              barParts.push(g);
            }
          }
          const mergedBars = mergeGeometries(barParts, false);
          barParts.forEach((g) => g.dispose());
          if (mergedBars) wrapper.add(new THREE.Mesh(mergedBars, brakeLightMat));

          // Twin polished chrome exhaust tips + license plate chrome bezel + twin headlight bezels (merged into 1 draw call!)
          const chromeParts: THREE.BufferGeometry[] = [];
          for (const sx of [-0.47, 0.47]) {
            const tip = new THREE.CylinderGeometry(0.036, 0.04, 0.16, 12);
            tip.rotateX(Math.PI / 2);
            tip.translate(sx, 0.255, rearZ + 0.08);
            chromeParts.push(tip.index ? tip.toNonIndexed() : tip);
            if (tip.index) tip.dispose();
          }
          const frameGeo = new THREE.BoxGeometry(0.35, 0.175, 0.016);
          frameGeo.translate(0, 0.435, rearZ + 0.032);
          chromeParts.push(frameGeo.index ? frameGeo.toNonIndexed() : frameGeo);
          if (frameGeo.index) frameGeo.dispose();

          const frontZ = spec.length * 0.464;
          for (const sx of [-0.635, 0.635]) {
            const bezel = new THREE.TorusGeometry(0.072, 0.011, 8, 18);
            bezel.translate(sx, 0.655, frontZ);
            chromeParts.push(bezel.index ? bezel.toNonIndexed() : bezel);
            if (bezel.index) bezel.dispose();
          }
          const mergedChrome = mergeGeometries(chromeParts, false);
          chromeParts.forEach((g) => g.dispose());
          if (mergedChrome) wrapper.add(new THREE.Mesh(mergedChrome, chromeMat));

          // Movie-accurate 1968 Bullitt Mustang California black-and-gold "JJZ 109" plate
          const plate = new THREE.Mesh(
            new THREE.PlaneGeometry(0.32, 0.15),
            new THREE.MeshStandardMaterial({
              map: createLicensePlateTexture('JJZ 109'),
              roughness: 0.36,
              metalness: 0.25,
            })
          );
          plate.position.set(0, 0.435, rearZ + 0.022);
          plate.rotation.y = Math.PI;
          wrapper.add(plate);

          // Twin round glass headlight lenses (merged into 1 draw call!)
          const lensParts: THREE.BufferGeometry[] = [];
          for (const sx of [-0.635, 0.635]) {
            const lens = new THREE.CircleGeometry(0.068, 16);
            lens.translate(sx, 0.655, frontZ - 0.006);
            lensParts.push(lens);
          }
          const mergedLenses = mergeGeometries(lensParts, false);
          lensParts.forEach((g) => g.dispose());
          if (mergedLenses) wrapper.add(new THREE.Mesh(mergedLenses, headlightMat));
        } else {
          const plateText = preset === 'mustang' ? 'JJZ 109' : 'R/T 440';
          const plate = new THREE.Mesh(
            new THREE.PlaneGeometry(0.34, 0.16),
            new THREE.MeshBasicMaterial({ map: createLicensePlateTexture(plateText) })
          );
          plate.position.set(0, 0.48, rearZ + 0.03);
          plate.rotation.y = Math.PI;
          wrapper.add(plate);

          const pipeParts: THREE.BufferGeometry[] = [];
          for (const sx of [-0.46, 0.46]) {
            const pipe = new THREE.CylinderGeometry(0.036, 0.04, 0.18, 10);
            pipe.rotateX(Math.PI / 2);
            pipe.translate(sx, 0.28, rearZ + 0.12);
            pipeParts.push(pipe);
          }
          const mergedPipes = mergeGeometries(pipeParts, false);
          pipeParts.forEach((g) => g.dispose());
          if (mergedPipes) wrapper.add(new THREE.Mesh(mergedPipes, chromeMat));
        }

        // Soft glowing ruby taillight halo sprites (flare brighter on Brake / Spacebar Handbrake!)
        const glowCanvas = document.createElement('canvas');
        glowCanvas.width = 64;
        glowCanvas.height = 64;
        const gctx = glowCanvas.getContext('2d')!;
        const rg = gctx.createRadialGradient(32, 32, 2, 32, 32, 30);
        rg.addColorStop(0, 'rgba(255, 50, 35, 0.78)');
        rg.addColorStop(0.42, 'rgba(220, 20, 15, 0.30)');
        rg.addColorStop(1, 'rgba(180, 0, 0, 0)');
        gctx.fillStyle = rg;
        gctx.fillRect(0, 0, 64, 64);
        const glowTex = new THREE.CanvasTexture(glowCanvas);
        const halos: THREE.Sprite[] = [];
        for (const sx of [-0.6, 0.6]) {
          const haloMat = new THREE.SpriteMaterial({
            map: glowTex,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            transparent: true,
            opacity: 0.48,
          });
          const halo = new THREE.Sprite(haloMat);
          halo.position.set(sx, 0.655, rearZ - 0.025);
          halo.scale.set(0.62, 0.3, 1);
          wrapper.add(halo);
          halos.push(halo);
        }
        built.brakeHalos = halos;
      }
    })
    .catch(() => {
      // Retain procedural fallback silently if model fails to fetch
    });
}

function bindSculptedGLBWheels(
  built: BuiltVehicleMesh,
  wrapper: THREE.Group,
  model: THREE.Object3D,
  filename: string,
  preserveMats?: Set<THREE.Material>
): void {
  const wheelSet = new Set<THREE.Object3D>();
  model.traverse((obj) => {
    const n = obj.name || '';
    const nl = n.toLowerCase();
    if (filename === 'classic_muscle.glb') {
      if (n === 'Cube.001_3' || n === 'Cube.002_4' || n === 'Cube.004_5' || n === 'Cube.005_6') {
        wheelSet.add(obj);
      }
    } else if (filename === 'retro_coupe.glb') {
      if (nl.startsWith('wheel_') && nl.endsWith('_tyre') && obj.parent) {
        wheelSet.add(obj.parent);
      }
    } else if (filename === 'grand_tourer.glb') {
      if ((nl === 'wheel_fl' || nl === 'wheel_fr' || nl === 'wheel_rl' || nl === 'wheel_rr') && obj.parent) {
        wheelSet.add(obj.parent);
      }
    } else if (filename === 'wedge_coupe.glb') {
      if (n.startsWith('Wheel_')) {
        wheelSet.add(obj);
      }
    } else if (filename === 'muscle_coupe.glb') {
      if (
        n === 'LowPolyMuscle.001' ||
        n === 'LowPolyMuscle.002' ||
        n === 'LowPolyMuscle.003' ||
        n === 'LowPolyMuscle.004'
      ) {
        wheelSet.add(obj);
      }
    } else if (filename === 'delivery_van.glb') {
      if (n === 'wheel_01' || n === 'wheel_02' || n === 'wheel_003' || n === 'wheel_004') {
        wheelSet.add(obj);
      }
    }
  });

  if (wheelSet.size < 4) return;

  built.root.updateMatrixWorld(true);
  const invWrapper = new THREE.Matrix4().copy(wrapper.matrixWorld).invert();
  const newFront: THREE.Group[] = [];
  const newRear: THREE.Object3D[] = [];
  const localBox = new THREE.Box3();
  const tmpV = new THREE.Vector3();

  for (const wNode of wheelSet) {
    // Compute exact wheel bounding box in wrapper-local car coordinates (+Z forward, +Y up)
    localBox.makeEmpty();
    wNode.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const posAttr = child.geometry.attributes.position as THREE.BufferAttribute | undefined;
      if (!posAttr) return;
      const relMat = new THREE.Matrix4().multiplyMatrices(invWrapper, child.matrixWorld);
      for (let i = 0; i < posAttr.count; i++) {
        tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(relMat);
        localBox.expandByPoint(tmpV);
      }
    });
    if (localBox.isEmpty()) continue;

    const center = localBox.getCenter(new THREE.Vector3());
    const steerPivot = new THREE.Group();
    steerPivot.position.copy(center);
    const spinGroup = new THREE.Group();
    steerPivot.add(spinGroup);
    wrapper.add(steerPivot);
    wrapper.updateMatrixWorld(true);

    // Reparent sculpted wheel cleanly around its exact geometric axle center (zero offset wobble!)
    spinGroup.attach(wNode);

    // Collapse multi-mesh wheel hierarchy (tyre + rim + brake disc) into minimal draw calls while preserving axle pivot!
    let wheelMeshCount = 0;
    wNode.traverse((c) => {
      if (c instanceof THREE.Mesh) wheelMeshCount++;
    });
    if (wheelMeshCount > 1) {
      const batchedWheel = batchGroupByPBRBucket(spinGroup, preserveMats);
      spinGroup.clear();
      spinGroup.add(batchedWheel);
    }

    if (center.z > 0) {
      newFront.push(steerPivot);
    } else {
      newRear.push(spinGroup);
    }
  }

  if (newFront.length > 0 && newRear.length > 0) {
    built.frontWheels.length = 0;
    built.frontWheels.push(...newFront);
    built.rearWheels.length = 0;
    built.rearWheels.push(...newRear);
  }
}

