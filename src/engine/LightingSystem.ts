import * as THREE from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { LightProbeGenerator } from 'three/examples/jsm/lights/LightProbeGenerator.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { Lensflare, LensflareElement } from 'three/examples/jsm/objects/Lensflare.js';
import { BLOCK_STRIDE, GRID_MAX, GRID_MIN, HALF_ROAD, BAY_SHORELINE_X, getTerrainHeight } from '../world/Terrain';

/**
 * Physically based Kelvin color temperature to sRGB THREE.Color (Tanner Helland curve).
 */
export function kelvinToColor(kelvin: number): THREE.Color {
  const temp = THREE.MathUtils.clamp(kelvin, 1500, 15000) / 100;
  let r: number;
  let g: number;
  let b: number;

  if (temp <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(temp) - 161.1195681661;
    b = temp <= 19 ? 0 : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(temp - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(temp - 60, -0.0755148492);
    b = 255;
  }

  return new THREE.Color(
    THREE.MathUtils.clamp(r / 255, 0, 1),
    THREE.MathUtils.clamp(g / 255, 0, 1),
    THREE.MathUtils.clamp(b / 255, 0, 1)
  );
}

function createFlareTexture(size: number, kind: 'main' | 'ring' | 'hex'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const h = size / 2;

  if (kind === 'main') {
    const g = ctx.createRadialGradient(h, h, 0, h, h, h);
    g.addColorStop(0, 'rgba(255,252,240,1)');
    g.addColorStop(0.18, 'rgba(255,220,165,0.85)');
    g.addColorStop(0.45, 'rgba(255,165,85,0.22)');
    g.addColorStop(1, 'rgba(255,120,40,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    // Anamorphic horizontal streak
    const streak = ctx.createLinearGradient(0, h, size, h);
    streak.addColorStop(0, 'rgba(255,200,130,0)');
    streak.addColorStop(0.5, 'rgba(255,235,190,0.62)');
    streak.addColorStop(1, 'rgba(255,200,130,0)');
    ctx.fillStyle = streak;
    ctx.fillRect(0, h - 3, size, 6);
  } else if (kind === 'ring') {
    ctx.strokeStyle = 'rgba(255,205,140,0.28)';
    ctx.lineWidth = size * 0.06;
    ctx.beginPath();
    ctx.arc(h, h, h * 0.68, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(180,220,255,0.22)';
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const px = h + Math.cos(a) * h * 0.72;
      const py = h + Math.sin(a) * h * 0.72;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * AAA Urban Lighting & Global Illumination System:
 * - 3-Split Cascaded Shadow Maps (CSM) with smooth Cascade Blending
 * - Live Dynamic Reflection Probe (CubeCamera) + Spherical Harmonics (SH) LightProbe GI
 * - District Irradiance Bounce Fill (color bleeding from SF Financial/Nob Hill/Embarcadero)
 * - LTC Area Lights (RectAreaLight) for Embarcadero & downtown architectural facades
 * - Pooled / Streamed Practical Streetlamp PointLights (Many-Light urban streaming)
 * - Physical Sun Lensflare with Anamorphic Streak
 */
export class LightingSystem {
  public readonly csm: CSM;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly shLightProbe: THREE.LightProbe;
  public readonly bounceFillLight: THREE.DirectionalLight;
  public readonly lensflareLight: THREE.PointLight;
  public readonly lensflare: Lensflare;

  private cubeRT: THREE.WebGLCubeRenderTarget;
  private cubeCamera: THREE.CubeCamera;
  private scene: THREE.Scene;

  // Pooled practical streetlamps streamed to nearest intersections (Many-Light Clustering)
  private lampCoords: THREE.Vector3[] = [];
  private pooledLamps: THREE.PointLight[] = [];
  private areaLights: THREE.RectAreaLight[] = [];
  private lastProbePos = new THREE.Vector3(9999, 0, 9999);
  private probeTimer = 0;

  public csmEnabled = true;
  public giProbeEnabled = true;
  public practicalLightsEnabled = true;
  public lensflareEnabled = true;

  public currentKelvin = 3800;
  public currentLux = 65000;

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    initialShadowSize: number,
    isSoftwareGPU: boolean
  ) {
    this.scene = scene;
    RectAreaLightUniformsLib.init();

    // 1. 3-Cascade Shadow Maps (CSM) with cascade fade blending!
    this.csm = new CSM({
      maxFar: 260,
      cascades: isSoftwareGPU ? 2 : 3,
      mode: 'practical',
      parent: scene,
      shadowMapSize: initialShadowSize,
      lightDirection: new THREE.Vector3(0.55, -0.35, 0.5).normalize(),
      lightIntensity: 3.2,
      shadowBias: -0.00035,
      camera,
    });
    this.csm.fade = true;
    const initSunCol = kelvinToColor(3800);
    for (const light of this.csm.lights) {
      light.color.copy(initSunCol);
      light.shadow.normalBias = 0.035;
    }

    // 2. Sky Light / Hemisphere SH ambient fill
    this.hemiLight = new THREE.HemisphereLight(0x87b4e0, 0x5c4b3c, 0.72);
    scene.add(this.hemiLight);

    // 3. Real-Time Spherical Harmonics LightProbe (baked/updated dynamically from Reflection Probe!)
    this.shLightProbe = new THREE.LightProbe();
    this.shLightProbe.intensity = 0.65;
    scene.add(this.shLightProbe);

    // 4. Multi-Bounce Ground / Canyon Color Bleeding Fill Light (Rim + Indirect Sun Bounce)
    this.bounceFillLight = new THREE.DirectionalLight(0xffb478, 0.55);
    this.bounceFillLight.position.set(80, 45, 95);
    scene.add(this.bounceFillLight);

    // 5. Dynamic CubeCamera Reflection Probe (for glossy car clearcoat & SH GI updates)
    this.cubeRT = new THREE.WebGLCubeRenderTarget(isSoftwareGPU ? 64 : 128, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      type: THREE.HalfFloatType,
    });
    this.cubeCamera = new THREE.CubeCamera(1.8, 700, this.cubeRT);
    scene.add(this.cubeCamera);

    // 6. Physical Sun Lensflare with Anamorphic Streak
    this.lensflareLight = new THREE.PointLight(0xfff1d6, 0, 0);
    this.lensflare = new Lensflare();
    const tMain = createFlareTexture(128, 'main');
    const tRing = createFlareTexture(128, 'ring');
    const tHex = createFlareTexture(64, 'hex');
    this.lensflare.addElement(new LensflareElement(tMain, 240, 0, new THREE.Color(0xffdfa8)));
    this.lensflare.addElement(new LensflareElement(tRing, 75, 0.35, new THREE.Color(0xffb86b)));
    this.lensflare.addElement(new LensflareElement(tHex, 52, 0.62, new THREE.Color(0x93c5fd)));
    this.lensflare.addElement(new LensflareElement(tHex, 34, 0.85, new THREE.Color(0xfde68a)));
    this.lensflareLight.add(this.lensflare);
    scene.add(this.lensflareLight);

    // 7. Build list of intersection lamp coordinates & stream 6 pooled dynamic PointLights
    for (let ix = GRID_MIN; ix <= GRID_MAX; ix++) {
      for (let iz = GRID_MIN; iz <= GRID_MAX; iz++) {
        const cx = ix * BLOCK_STRIDE;
        const cz = iz * BLOCK_STRIDE;
        const lx = cx + HALF_ROAD + 1.4;
        const lz = cz + HALF_ROAD + 1.4;
        if (lx < BAY_SHORELINE_X - 2) {
          this.lampCoords.push(new THREE.Vector3(lx, getTerrainHeight(lx, lz) + 7.4, lz));
        }
      }
    }

    const poolSize = isSoftwareGPU ? 3 : 6;
    for (let i = 0; i < poolSize; i++) {
      const pt = new THREE.PointLight(kelvinToColor(2700), 0, 42, 1.7);
      pt.position.set(0, -100, 0);
      scene.add(pt);
      this.pooledLamps.push(pt);
    }

    // 8. LTC RectAreaLights along Embarcadero Ferry Building & Downtown Financial Plazas
    const ltcConfigs: Array<[number, number, number, number, number, number, number]> = [
      [BAY_SHORELINE_X + 8.5, 8.5, 0, 0xffd28a, 4.5, 18, 8],
      [1 * BLOCK_STRIDE + 12, getTerrainHeight(84, -84) + 8, -1 * BLOCK_STRIDE, 0x93c5fd, 3.8, 16, 6],
      [2 * BLOCK_STRIDE - 12, getTerrainHeight(168, 0) + 8, 0, 0xfbbf24, 3.8, 14, 6],
    ];
    for (const [x, y, z, col, intensity, w, h] of ltcConfigs) {
      const rect = new THREE.RectAreaLight(col, intensity, w, h);
      rect.position.set(x, y, z);
      rect.lookAt(x - 18, y - 4, z);
      scene.add(rect);
      this.areaLights.push(rect);
    }
  }

  public get reflectionTexture(): THREE.CubeTexture {
    return this.cubeRT.texture;
  }

  public setupMaterialForCSM(mat: THREE.Material): void {
    this.csm.setupMaterial(mat);
  }

  public configureAtmosphere(params: {
    sunDir: THREE.Vector3;
    kelvin: number;
    sunIntensity: number;
    lux: number;
    hemiSky: number;
    hemiGround: number;
    hemiIntensity: number;
    emissiveMult: number;
    sunVisible: boolean;
  }): void {
    this.currentKelvin = params.kelvin;
    this.currentLux = params.lux;

    const sunCol = kelvinToColor(params.kelvin);
    // CSM expects lightDirection pointing FROM light TO target (opposite of sun position vector)
    this.csm.lightDirection.copy(params.sunDir).negate().normalize();
    this.csm.lightIntensity = params.sunIntensity;
    for (const l of this.csm.lights) {
      l.color.copy(sunCol);
      l.intensity = params.sunIntensity;
    }

    this.hemiLight.color.setHex(params.hemiSky);
    this.hemiLight.groundColor.setHex(params.hemiGround);
    this.hemiLight.intensity = params.hemiIntensity;

    // Opposite-angle multi-bounce color bleed fill light
    this.bounceFillLight.position.set(
      -params.sunDir.x * 120,
      36,
      -params.sunDir.z * 120
    );
    this.bounceFillLight.color.copy(sunCol).lerp(new THREE.Color(params.hemiGround), 0.45);
    this.bounceFillLight.intensity = params.sunIntensity * 0.16;

    // Practical streetlamp intensity at dusk/night
    const lampStrength =
      this.practicalLightsEnabled && params.emissiveMult > 0.9
        ? params.emissiveMult * 32
        : 0;
    for (const pt of this.pooledLamps) {
      pt.intensity = lampStrength;
    }

    const areaStrength = params.emissiveMult > 0.9 ? params.emissiveMult * 4.5 : 1.2;
    for (const a of this.areaLights) {
      a.intensity = areaStrength;
    }

    this.lensflare.visible = this.lensflareEnabled && params.sunVisible;
  }

  public setShadowQuality(mode: 'high' | 'med' | 'off'): void {
    this.csmEnabled = mode !== 'off';
    const size = mode === 'high' ? 2048 : 1024;
    for (const light of this.csm.lights) {
      light.castShadow = this.csmEnabled;
      if (this.csmEnabled && light.shadow.mapSize.x !== size) {
        light.shadow.mapSize.set(size, size);
        light.shadow.map?.dispose();
        light.shadow.map = null;
      }
    }
  }

  public setGIEnabled(enabled: boolean): void {
    this.giProbeEnabled = enabled;
    this.shLightProbe.visible = enabled;
    this.bounceFillLight.visible = enabled;
  }

  public setPracticalLightsEnabled(enabled: boolean, emissiveMult: number): void {
    this.practicalLightsEnabled = enabled;
    const strength = enabled && emissiveMult > 0.9 ? emissiveMult * 32 : 0;
    for (const pt of this.pooledLamps) {
      pt.intensity = strength;
    }
  }

  public setLensflareEnabled(enabled: boolean, sunVisible: boolean): void {
    this.lensflareEnabled = enabled;
    this.lensflare.visible = enabled && sunVisible;
  }

  /**
   * Captures a live local 360° Reflection Probe cubemap around the player and
   * extracts Spherical Harmonics (SH) irradiance coefficients into shLightProbe!
   */
  public captureReflectionAndGIProbe(
    renderer: THREE.WebGLRenderer,
    center: THREE.Vector3,
    hiddenObject?: THREE.Object3D
  ): void {
    const prevVis = hiddenObject ? hiddenObject.visible : true;
    if (hiddenObject) hiddenObject.visible = false;

    this.cubeCamera.position.set(center.x, center.y + 2.2, center.z);
    this.cubeCamera.update(renderer, this.scene);

    if (hiddenObject) hiddenObject.visible = prevVis;

    if (this.giProbeEnabled) {
      void Promise.resolve(LightProbeGenerator.fromCubeRenderTarget(renderer, this.cubeRT))
        .then((probe) => {
          this.shLightProbe.sh.copy(probe.sh);
          this.shLightProbe.intensity = 0.62;
        })
        .catch(() => {
          // Fallback gracefully if readRenderTargetPixels is unsupported on a context
        });
    }
    this.lastProbePos.copy(center);
  }

  public update(
    dt: number,
    renderer: THREE.WebGLRenderer,
    focusPos: THREE.Vector3,
    sunDir: THREE.Vector3,
    heroCarRoot?: THREE.Object3D,
    allowLiveProbeUpdate = true
  ): void {
    this.csm.update();

    // Keep physical sun lens flare positioned along the sun direction far from camera
    this.lensflareLight.position.set(
      focusPos.x + sunDir.x * 760,
      focusPos.y + sunDir.y * 760,
      focusPos.z + sunDir.z * 760
    );

    // Stream pooled PointLights onto the nearest SF intersection streetlamps (Many-Light Clustering!)
    if (this.pooledLamps.length > 0 && this.pooledLamps[0].intensity > 0.01) {
      const scored = this.lampCoords
        .map((pos) => ({
          pos,
          d2:
            (pos.x - focusPos.x) * (pos.x - focusPos.x) +
            (pos.z - focusPos.z) * (pos.z - focusPos.z),
        }))
        .sort((a, b) => a.d2 - b.d2);

      for (let i = 0; i < this.pooledLamps.length && i < scored.length; i++) {
        this.pooledLamps[i].position.copy(scored[i].pos);
      }
    }

    // Periodically refresh local Reflection Probe & SH GI Light Probe when driving into a new block
    this.probeTimer += dt;
    if (
      allowLiveProbeUpdate &&
      this.probeTimer > 1.8 &&
      focusPos.distanceToSquared(this.lastProbePos) > 48 * 48
    ) {
      this.probeTimer = 0;
      this.captureReflectionAndGIProbe(renderer, focusPos, heroCarRoot);
    }
  }

  public updateFrustums(): void {
    this.csm.updateFrustums();
  }
}
