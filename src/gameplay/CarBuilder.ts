import * as THREE from 'three';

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
  maxSpeed: number; // m/s (1 m/s ≈ 2.237 mph)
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
    maxSpeed: 54, // ~121 MPH
    brakeForce: 46,
    turnRate: 2.55,
    grip: 9.2,
    driftGrip: 2.6,
    length: 4.65,
    width: 1.92,
    height: 1.32,
    maxHp: 100,
    ramMultiplier: 1.15,
  },
  interceptor: {
    id: 'interceptor',
    name: 'SFPD Interceptor',
    mass: 1920,
    accel: 35,
    maxSpeed: 56, // ~125 MPH
    brakeForce: 50,
    turnRate: 2.7,
    grip: 10.0,
    driftGrip: 3.1,
    length: 4.9,
    width: 1.98,
    height: 1.44,
    maxHp: 130,
    ramMultiplier: 1.35,
  },
  bus: {
    id: 'bus',
    name: 'Muni City Bus',
    mass: 6400,
    accel: 24,
    maxSpeed: 42, // ~94 MPH (arcade madness!)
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
    maxSpeed: 65, // ~145 MPH classic MM2 fragile speedster!
    brakeForce: 58,
    turnRate: 3.0,
    grip: 11.2,
    driftGrip: 3.4,
    length: 4.72,
    width: 2.04,
    height: 1.16,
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
    length: 4.6,
    width: 1.88,
    height: 1.44,
    maxHp: 110,
    ramMultiplier: 1.1,
  },
  target: {
    id: 'target',
    name: 'Getaway Muscle Coupe',
    mass: 1620,
    accel: 31,
    maxSpeed: 46,
    brakeForce: 42,
    turnRate: 2.5,
    grip: 8.8,
    driftGrip: 3.0,
    length: 4.75,
    width: 1.94,
    height: 1.38,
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
    length: 4.35,
    width: 1.82,
    height: 1.42,
    maxHp: 60,
    ramMultiplier: 0.6,
  },
};

export interface BuiltVehicleMesh {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  frontWheels: THREE.Group[];
  rearWheels: THREE.Mesh[];
  brakeLightMat: THREE.MeshStandardMaterial;
  headlightMat: THREE.MeshStandardMaterial;
  headlightSpot?: THREE.SpotLight;
  sirenRed?: THREE.MeshStandardMaterial;
  sirenBlue?: THREE.MeshStandardMaterial;
  targetBeacon?: THREE.Group;
  paintMaterial: THREE.MeshPhysicalMaterial;
  hoodMesh?: THREE.Mesh;
}

let _contactShadowTex: THREE.CanvasTexture | null = null;
function getContactShadowTexture(): THREE.CanvasTexture {
  if (_contactShadowTex) return _contactShadowTex;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 14, 64, 64, 62);
  g.addColorStop(0, 'rgba(0, 0, 0, 0.78)');
  g.addColorStop(0.62, 'rgba(0, 0, 0, 0.45)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  _contactShadowTex = new THREE.CanvasTexture(c);
  return _contactShadowTex;
}

function createLicensePlateTexture(text: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 128, 64);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(4, 4, 120, 12);
  ctx.fillStyle = '#1e3a8a';
  ctx.font = 'bold 26px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(text, 64, 48);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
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

  // Grounded Contact Shadow / Undercarriage AO micro-shadowing
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(spec.width * 1.42, spec.length * 1.24),
    new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.05;
  root.add(shadowPlane);

  let primaryColor = 0x183d2c; // Bullitt Highland Green
  if (preset === 'interceptor') primaryColor = 0x161b22;
  if (preset === 'bus') primaryColor = 0xb91c1c;
  if (preset === 'panoz') primaryColor = 0x1e3a8a;
  if (preset === 'cab') primaryColor = 0xeab308;
  if (preset === 'target') primaryColor = 0xc81e1e;
  if (preset === 'traffic') primaryColor = colorOverride ?? 0xeab308;
  if (colorOverride !== undefined && preset !== 'traffic') primaryColor = colorOverride;

  const paintMaterial = new THREE.MeshPhysicalMaterial({
    color: primaryColor,
    metalness: preset === 'bus' ? 0.25 : preset === 'panoz' ? 0.78 : 0.68,
    roughness: preset === 'bus' ? 0.34 : preset === 'panoz' ? 0.14 : 0.19,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    iridescence: preset === 'panoz' ? 0.55 : 0.12,
    iridescenceIOR: 1.35,
    envMapIntensity: 1.5,
  });

  const trimMat = new THREE.MeshStandardMaterial({
    color: 0xd4dbe3,
    metalness: 0.88,
    roughness: 0.18,
  });

  const darkTrimMat = new THREE.MeshStandardMaterial({
    color: 0x171a1f,
    roughness: 0.65,
    metalness: 0.3,
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x121c26,
    metalness: 0.15,
    roughness: 0.06,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.88,
  });

  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xfff8e7,
    emissive: new THREE.Color(0xffe9b5),
    emissiveIntensity: 2.2,
    roughness: 0.1,
  });

  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0x991b1b,
    emissive: new THREE.Color(0xff1e1e),
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });

  let hoodMesh: THREE.Mesh | undefined;
  let sirenRed: THREE.MeshStandardMaterial | undefined;
  let sirenBlue: THREE.MeshStandardMaterial | undefined;
  let targetBeacon: THREE.Group | undefined;

  if (preset === 'bus') {
    // Classic Midtown Madness SF Muni Bus
    const lower = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width, 1.25, spec.length),
      paintMaterial
    );
    lower.position.y = 0.98;
    lower.castShadow = true;
    lower.receiveShadow = true;
    bodyGroup.add(lower);

    const creamMat = new THREE.MeshPhysicalMaterial({
      color: 0xf1ece1,
      roughness: 0.32,
      metalness: 0.15,
      clearcoat: 0.7,
    });
    const upper = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width - 0.04, 1.35, spec.length - 0.15),
      creamMat
    );
    upper.position.y = 2.15;
    upper.castShadow = true;
    bodyGroup.add(upper);

    // Side & front panoramic windows
    const sideGlass = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width + 0.02, 0.85, spec.length - 1.1),
      glassMat
    );
    sideGlass.position.set(0, 2.05, -0.15);
    bodyGroup.add(sideGlass);

    const frontGlass = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width - 0.26, 0.95, 0.12),
      glassMat
    );
    frontGlass.position.set(0, 2.05, spec.length * 0.5 - 0.05);
    bodyGroup.add(frontGlass);

    // Orange route header strip
    const destBoard = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.26, 0.1),
      new THREE.MeshStandardMaterial({
        color: 0x111111,
        emissive: new THREE.Color(0xf59e0b),
        emissiveIntensity: 1.6,
      })
    );
    destBoard.position.set(0, 2.66, spec.length * 0.5 - 0.04);
    bodyGroup.add(destBoard);

    // Heavy chrome bumpers
    const fBump = new THREE.Mesh(new THREE.BoxGeometry(spec.width + 0.08, 0.34, 0.26), trimMat);
    fBump.position.set(0, 0.55, spec.length * 0.5 + 0.08);
    bodyGroup.add(fBump);
  } else {
    // Muscle Car / Interceptor / Sedan chassis
    const lowerH = 0.56;
    const lower = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width, lowerH, spec.length),
      paintMaterial
    );
    lower.position.y = 0.62;
    lower.castShadow = true;
    lower.receiveShadow = true;
    bodyGroup.add(lower);

    // Sculpted hood (deforms slightly with damage!)
    hoodMesh = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width - 0.12, 0.14, spec.length * 0.36),
      paintMaterial
    );
    hoodMesh.position.set(0, 0.92, spec.length * 0.27);
    hoodMesh.castShadow = true;
    bodyGroup.add(hoodMesh);

    // Fastback / Sedan greenhouse cabin
    const cabinLen = preset === 'mustang' ? spec.length * 0.44 : spec.length * 0.48;
    const cabinMat =
      preset === 'interceptor'
        ? new THREE.MeshPhysicalMaterial({
            color: 0xf4f6f8,
            roughness: 0.22,
            metalness: 0.2,
            clearcoat: 0.9,
          })
        : paintMaterial;

    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width * 0.82, 0.52, cabinLen),
      cabinMat
    );
    cabin.position.set(0, 1.15, -spec.length * 0.06);
    cabin.castShadow = true;
    bodyGroup.add(cabin);

    // Sloped front windshield & fastback rear glass
    const windF = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width * 0.78, 0.44, 0.55),
      glassMat
    );
    windF.position.set(0, 1.12, cabinLen * 0.5 - spec.length * 0.06 + 0.12);
    windF.rotation.x = -0.58;
    bodyGroup.add(windF);

    const windR = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width * 0.78, 0.42, preset === 'mustang' ? 0.95 : 0.55),
      glassMat
    );
    windR.position.set(0, 1.1, -cabinLen * 0.5 - spec.length * 0.06 - (preset === 'mustang' ? 0.28 : 0.12));
    windR.rotation.x = preset === 'mustang' ? 0.92 : 0.55;
    bodyGroup.add(windR);

    // Side windows strip
    const sideWin = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width * 0.84, 0.36, cabinLen * 0.86),
      glassMat
    );
    sideWin.position.set(0, 1.15, -spec.length * 0.06);
    bodyGroup.add(sideWin);

    // Grille & Chrome Bumpers
    const grille = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width * 0.62, 0.28, 0.12),
      darkTrimMat
    );
    grille.position.set(0, 0.66, spec.length * 0.5 + 0.01);
    bodyGroup.add(grille);

    const frontBumper = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width + 0.08, 0.18, 0.2),
      trimMat
    );
    frontBumper.position.set(0, 0.42, spec.length * 0.5 + 0.08);
    bodyGroup.add(frontBumper);

    const rearBumper = new THREE.Mesh(
      new THREE.BoxGeometry(spec.width + 0.08, 0.18, 0.2),
      trimMat
    );
    rearBumper.position.set(0, 0.42, -spec.length * 0.5 - 0.08);
    bodyGroup.add(rearBumper);

    // Racing stripes for Target Getaway Car
    if (preset === 'target') {
      const stripeMat = new THREE.MeshPhysicalMaterial({
        color: 0xfef3c7,
        roughness: 0.25,
        clearcoat: 0.9,
      });
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 0.03, spec.length - 0.06),
        stripeMat
      );
      stripe.position.set(0, 0.995, 0);
      bodyGroup.add(stripe);

      // Floating animated overhead Target Chevron Beacon (spotted across SF hills!)
      targetBeacon = new THREE.Group();
      const arrowMat = new THREE.MeshStandardMaterial({
        color: 0xff2a2a,
        emissive: new THREE.Color(0xff2020),
        emissiveIntensity: 3.2,
        roughness: 0.2,
      });
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.7, 1.4, 4), arrowMat);
      cone.rotation.x = Math.PI;
      cone.position.y = 3.8;
      targetBeacon.add(cone);

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.85, 0.1, 8, 20),
        new THREE.MeshStandardMaterial({
          color: 0xfbbf24,
          emissive: new THREE.Color(0xf59e0b),
          emissiveIntensity: 2.5,
        })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 4.65;
      targetBeacon.add(ring);
      root.add(targetBeacon);
    }

    // Interceptor SFPD Pushbar + Siren Bar
    if (preset === 'interceptor') {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.42, 0.22), darkTrimMat);
      bar.position.set(0, 0.62, spec.length * 0.5 + 0.18);
      bodyGroup.add(bar);

      sirenRed = new THREE.MeshStandardMaterial({
        color: 0xef4444,
        emissive: new THREE.Color(0xff1111),
        emissiveIntensity: 3.5,
      });
      sirenBlue = new THREE.MeshStandardMaterial({
        color: 0x3b82f6,
        emissive: new THREE.Color(0x1d8cff),
        emissiveIntensity: 0.4,
      });
      const sL = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.24), sirenRed);
      sL.position.set(-0.28, 1.48, -0.2);
      const sR = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.24), sirenBlue);
      sR.position.set(0.28, 1.48, -0.2);
      bodyGroup.add(sL, sR);
    }

    // Yellow Cab roof sign for cab & yellow traffic
    if (preset === 'cab' || (preset === 'traffic' && primaryColor === 0xeab308)) {
      const sign = new THREE.Mesh(
        new THREE.BoxGeometry(0.62, 0.2, 0.28),
        new THREE.MeshStandardMaterial({
          color: 0xfef08a,
          emissive: new THREE.Color(0xfacc15),
          emissiveIntensity: 1.6,
        })
      );
      sign.position.set(0, 1.5, -0.1);
      bodyGroup.add(sign);
    }

    // Panoz GTR-1 Aerodynamic GT Rear Wing & Racing Hood Scoop
    if (preset === 'panoz') {
      const wingBlade = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.98, 0.08, 0.42), darkTrimMat);
      wingBlade.position.set(0, 1.24, -spec.length * 0.44);
      wingBlade.rotation.x = 0.12;
      bodyGroup.add(wingBlade);
      for (const sx of [-0.55, 0.55]) {
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.34, 0.26), darkTrimMat);
        pylon.position.set(sx, 1.04, -spec.length * 0.43);
        bodyGroup.add(pylon);
      }
    } else if (preset === 'mustang' || preset === 'target') {
      // Classic muscle car ducktail lip spoiler
      const lip = new THREE.Mesh(new THREE.BoxGeometry(spec.width * 0.88, 0.12, 0.22), paintMaterial);
      lip.position.set(0, 0.96, -spec.length * 0.46);
      bodyGroup.add(lip);
    }

    // Side Rear-View Mirrors & Dual Chrome Exhaust Pipes
    const mirrorGeo = new THREE.BoxGeometry(0.22, 0.11, 0.14);
    for (const sx of [-1, 1]) {
      const mirror = new THREE.Mesh(mirrorGeo, paintMaterial);
      mirror.position.set(sx * (spec.width * 0.52), 1.0, spec.length * 0.08);
      bodyGroup.add(mirror);

      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.36, 8), trimMat);
      pipe.rotation.x = Math.PI / 2;
      pipe.position.set(sx * 0.56, 0.32, -spec.length * 0.5 - 0.08);
      bodyGroup.add(pipe);
    }

    // California License Plate on rear fascia
    if (preset !== 'traffic') {
      const plateText =
        preset === 'mustang'
          ? 'BULLITT'
          : preset === 'interceptor'
            ? 'SFPD-06'
            : preset === 'panoz'
              ? 'GTR-1'
              : preset === 'cab'
                ? 'SF-CAB'
                : 'BONNIE';
      const plate = new THREE.Mesh(
        new THREE.PlaneGeometry(0.46, 0.22),
        new THREE.MeshBasicMaterial({ map: createLicensePlateTexture(plateText) })
      );
      plate.position.set(0, 0.62, -spec.length * 0.5 - 0.025);
      plate.rotation.y = Math.PI;
      bodyGroup.add(plate);
    }
  }

  // Headlights & Taillights
  const hlY = preset === 'bus' ? 0.92 : 0.68;
  const hlX = spec.width * 0.36;
  const hlGeo = new THREE.BoxGeometry(0.32, 0.16, 0.08);
  const hlL = new THREE.Mesh(hlGeo, headlightMat);
  hlL.position.set(-hlX, hlY, spec.length * 0.5 + 0.02);
  const hlR = new THREE.Mesh(hlGeo, headlightMat);
  hlR.position.set(hlX, hlY, spec.length * 0.5 + 0.02);
  bodyGroup.add(hlL, hlR);

  const tlGeo = new THREE.BoxGeometry(0.42, 0.16, 0.08);
  const tlL = new THREE.Mesh(tlGeo, brakeLightMat);
  tlL.position.set(-hlX, hlY, -spec.length * 0.5 - 0.02);
  const tlR = new THREE.Mesh(tlGeo, brakeLightMat);
  tlR.position.set(hlX, hlY, -spec.length * 0.5 - 0.02);
  bodyGroup.add(tlL, tlR);

  // Practical SpotLight headlight beam for player vehicle (illuminates night & fog streets!)
  let headlightSpot: THREE.SpotLight | undefined;
  if (enableHeadlightSpot) {
    headlightSpot = new THREE.SpotLight(0xfff0cc, 0, 68, Math.PI * 0.28, 0.55, 1.4);
    headlightSpot.position.set(0, 1.0, spec.length * 0.45);
    headlightSpot.target.position.set(0, 0.2, spec.length * 0.5 + 26);
    bodyGroup.add(headlightSpot);
    bodyGroup.add(headlightSpot.target);
  }

  // 4 Spinning & Steering 3D Wheels
  const wheelRadius = preset === 'bus' ? 0.5 : 0.38;
  const wheelWidth = preset === 'bus' ? 0.32 : 0.26;
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.86 });
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xd0d7de,
    metalness: 0.85,
    roughness: 0.22,
  });

  const tireGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 16);
  tireGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(wheelRadius * 0.62, wheelRadius * 0.62, wheelWidth + 0.03, 12);
  rimGeo.rotateZ(Math.PI / 2);

  const axleZ = spec.length * 0.31;
  const axleX = spec.width * 0.5 - 0.04;

  const frontWheels: THREE.Group[] = [];
  const rearWheels: THREE.Mesh[] = [];

  for (const sx of [-1, 1]) {
    const steerPivot = new THREE.Group();
    steerPivot.position.set(sx * axleX, wheelRadius, axleZ);
    const wheel = new THREE.Mesh(tireGeo, tireMat);
    wheel.castShadow = true;
    const rim = new THREE.Mesh(rimGeo, rimMat);
    wheel.add(rim);
    steerPivot.add(wheel);
    root.add(steerPivot);
    frontWheels.push(steerPivot);

    const rWheel = new THREE.Mesh(tireGeo, tireMat);
    rWheel.position.set(sx * axleX, wheelRadius, -axleZ);
    rWheel.castShadow = true;
    const rRim = new THREE.Mesh(rimGeo, rimMat);
    rWheel.add(rRim);
    root.add(rWheel);
    rearWheels.push(rWheel);
  }

  return {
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
}
