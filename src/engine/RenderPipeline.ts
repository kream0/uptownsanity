import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  builtinAOContext,
  clamp,
  convertToTexture,
  dot,
  emissive,
  float,
  fract,
  length,
  max,
  metalness,
  mix,
  mrt,
  normalView,
  output,
  pass,
  renderOutput,
  roughness,
  screenUV,
  smoothstep,
  step,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  velocity,
} from 'three/tsl';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { LightingSystem, kelvinToColor } from './LightingSystem';
import { initAssetLoaders, loadRealHDRITexture } from './RealAssetLoader';

export type TimeOfDay = 'golden' | 'noon' | 'dusk' | 'night';
export type WeatherMode = 'clear' | 'foggy' | 'rain';
export type ToneMapMode = 'agx' | 'aces' | 'reinhard';
export type ShadowQuality = 'high' | 'med' | 'off';
export type ColorGradePreset = 'standard' | 'bullitt68' | 'caligold' | 'baynoir';
export type AAMode = 'smaa' | 'fxaa' | 'traa' | 'off';
export type RendererBackend = 'webgpu' | 'webgl2';
export type QualityTier = 'ultra' | 'high' | 'medium' | 'low';
export type QualityPreset = 'auto' | QualityTier;

export interface HardwareProfile {
  tier: QualityTier;
  gpuName: string;
  isSoftwareGPU: boolean;
  isMobile: boolean;
  cores: number;
  memoryGB: number;
  rawDpr: number;
}

export interface TierSpec {
  tier: QualityTier;
  dprCap: number;
  maxPixels: number;
  renderScale: number;
  shadows: ShadowQuality;
  shadowMapSize: number;
  shadowFar: number;
  bloom: boolean;
  ssrMode: 'rain-only' | 'off';
  lensFx: boolean;
  aaMode: AAMode;
  maxLamps: number;
  atmosphere: boolean;
  cameraFar: number;
  anisotropy: number;
}

export const TIER_SPECS: Record<QualityTier, TierSpec> = {
  ultra: {
    tier: 'ultra',
    dprCap: 1.5,
    maxPixels: 2_600_000,
    renderScale: 1.0,
    shadows: 'high',
    shadowMapSize: 1536,
    shadowFar: 150,
    bloom: true,
    ssrMode: 'rain-only',
    lensFx: true,
    aaMode: 'fxaa',
    maxLamps: 10,
    atmosphere: true,
    cameraFar: 1400,
    anisotropy: 8,
  },
  high: {
    tier: 'high',
    dprCap: 1.25,
    maxPixels: 1_850_000,
    renderScale: 1.0,
    shadows: 'med',
    shadowMapSize: 1024,
    shadowFar: 115,
    bloom: true,
    ssrMode: 'off',
    lensFx: false,
    aaMode: 'fxaa',
    maxLamps: 6,
    atmosphere: true,
    cameraFar: 1350,
    anisotropy: 4,
  },
  medium: {
    tier: 'medium',
    dprCap: 1.0,
    maxPixels: 1_250_000,
    renderScale: 0.85,
    shadows: 'med',
    shadowMapSize: 1024,
    shadowFar: 90,
    bloom: false,
    ssrMode: 'off',
    lensFx: false,
    aaMode: 'off',
    maxLamps: 4,
    atmosphere: false,
    cameraFar: 1200,
    anisotropy: 2,
  },
  low: {
    tier: 'low',
    dprCap: 1.0,
    maxPixels: 780_000,
    renderScale: 0.72,
    shadows: 'off',
    shadowMapSize: 1024,
    shadowFar: 80,
    bloom: false,
    ssrMode: 'off',
    lensFx: false,
    aaMode: 'off',
    maxLamps: 0,
    atmosphere: false,
    cameraFar: 950,
    anisotropy: 1,
  },
};

export interface GraphicsSettings {
  qualityPreset?: QualityPreset;
  tod: TimeOfDay;
  weather: WeatherMode;
  fogDensity: number; // 0..100
  toneMap: ToneMapMode;
  exposure: number; // 0.6..1.6
  autoExposure: boolean;
  colorGrade: ColorGradePreset;
  bloom: boolean;
  gtao: boolean;
  ssr?: boolean;
  dof: boolean;
  focalLengthMm: number; // 24..85mm physical lens
  lensFx: boolean;
  aaMode: AAMode;
  shadows: ShadowQuality;
  giProbes: boolean;
  practicalLights: boolean;
  lensflare: boolean;
  renderScale: number; // 0.6..1.0
}

export interface FrameStats {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  kelvin: number;
  lux: number;
  ev100: number;
}

export interface LuminanceMetrics {
  meanLuminance: number;
  pctClipped98: number;
}

interface TodConfig {
  elevation: number;
  azimuth: number;
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
  kelvin: number;
  lux: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogColor: number;
  fogBaseDensity: number;
  tint: [number, number, number];
  emissiveIntensity: number;
  starsOpacity: number;
  sunVisible: boolean;
}

const TOD_PRESETS: Record<TimeOfDay, TodConfig> = {
  golden: {
    elevation: 18.5,
    azimuth: -124,
    turbidity: 5.8,
    rayleigh: 2.3,
    mieCoefficient: 0.0045,
    mieDirectionalG: 0.82,
    kelvin: 3650,
    lux: 56000,
    sunIntensity: 2.68,
    hemiSky: 0x548cd0,
    hemiGround: 0x11151d,
    hemiIntensity: 0.21,
    fogColor: 0xc49a74,
    fogBaseDensity: 0.0008,
    tint: [1.03, 1.0, 0.94],
    emissiveIntensity: 0.24,
    starsOpacity: 0.0,
    sunVisible: true,
  },
  noon: {
    elevation: 50,
    azimuth: -146,
    turbidity: 2.8,
    rayleigh: 1.25,
    mieCoefficient: 0.0028,
    mieDirectionalG: 0.74,
    kelvin: 5750,
    lux: 98000,
    sunIntensity: 2.38,
    hemiSky: 0x8ec2f6,
    hemiGround: 0x1a2029,
    hemiIntensity: 0.24,
    fogColor: 0xb8cfe6,
    fogBaseDensity: 0.00092,
    tint: [1.0, 1.0, 1.01],
    emissiveIntensity: 0.05,
    starsOpacity: 0.0,
    sunVisible: true,
  },
  dusk: {
    elevation: 4.5,
    azimuth: -115,
    turbidity: 8.5,
    rayleigh: 3.0,
    mieCoefficient: 0.006,
    mieDirectionalG: 0.82,
    kelvin: 3250,
    lux: 8500,
    sunIntensity: 1.08,
    hemiSky: 0x35487a,
    hemiGround: 0x12101a,
    hemiIntensity: 0.23,
    fogColor: 0x463d52,
    fogBaseDensity: 0.00185,
    tint: [1.02, 0.98, 1.03],
    emissiveIntensity: 1.12,
    starsOpacity: 0.45,
    sunVisible: true,
  },
  night: {
    elevation: -2.0,
    azimuth: -110,
    turbidity: 8,
    rayleigh: 0.4,
    mieCoefficient: 0.003,
    mieDirectionalG: 0.65,
    kelvin: 7600,
    lux: 140,
    sunIntensity: 0.48,
    hemiSky: 0x20355c,
    hemiGround: 0x0d1016,
    hemiIntensity: 0.3,
    fogColor: 0x0e1522,
    fogBaseDensity: 0.0025,
    tint: [0.95, 0.98, 1.05],
    emissiveIntensity: 1.22,
    starsOpacity: 0.9,
    sunVisible: false,
  },
};

const GRADE_MODE_MAP: Record<ColorGradePreset, number> = {
  standard: 0,
  bullitt68: 1,
  caligold: 2,
  baynoir: 3,
};

const LUM_SAMPLE_W = 64;
const LUM_SAMPLE_H = 36;

interface DisposableNode {
  dispose?: () => void;
}

function classifyHardwareTier(
  rawGpuName: string,
  isSoftwareGPU: boolean,
  isMobile: boolean,
  cores: number,
  memoryGB: number
): QualityTier {
  if (isSoftwareGPU) return 'low';
  const g = rawGpuName.toLowerCase();

  // Explicit Ultra-class discrete GPUs and Apple Pro/Max/Ultra workstation silicon
  if (
    /rtx\s*[3-5]\d{3}|rx\s*[6-9]\d{3}|radeon\s*pro\s*w[6-7]|quadro\s*rtx\s*[5-8]|apple\s*m[2-5]\s*(pro|max|ultra)/i.test(
      g
    )
  ) {
    return 'ultra';
  }

  // Low-end integrated / legacy Intel HD/UHD / budget mobile GPUs
  if (
    /intel.*(hd|uhd)\s*(graphics)?\s*([2-6]\d{2}|4\d{3}|5\d{3})|intel.*hd\s*graphics\b|mali-t|mali-g[3-6]\d|adreno\s*[3-5]\d{2}|powervr|geforce\s*(gt|mx)\s*[1-9]\d{2}/i.test(
      g
    ) ||
    (isMobile && memoryGB > 0 && memoryGB <= 4) ||
    (cores > 0 && cores <= 2)
  ) {
    return 'low';
  }

  // High-tier: Apple M1/M2/M3/M4 base Silicon (Safari/Chrome often report "Apple M4" or "Apple GPU"),
  // GTX 16xx / RTX 20xx, RX 5000, Radeon 780M/890M, Intel Arc
  if (/apple\s*m[2-5]\b/i.test(g)) {
    return 'high';
  }
  if (/apple\s*m1\b/i.test(g)) {
    return memoryGB > 0 && memoryGB <= 8 ? 'medium' : 'high';
  }
  if (/apple\s*gpu\b/i.test(g)) {
    if (isMobile) return 'medium';
    return memoryGB > 0 && memoryGB <= 8 && cores <= 8 ? 'medium' : 'high';
  }
  if (
    /rtx\s*20\d{2}|gtx\s*16\d{2}|rx\s*5\d{3}|radeon\s*(780m|880m|890m)|intel.*arc/i.test(g)
  ) {
    return 'high';
  }

  // Medium-tier: Intel Iris Xe / Iris Plus, GTX 9xx/10xx, AMD Vega, mid-range laptops
  if (/iris|gtx\s*(9|10)\d{2}|vega\s*[6-9]|rx\s*[4-5]\d{2}|adreno\s*[6-8]\d{2}/i.test(g)) {
    return 'medium';
  }

  // Heuristic fallback when browser masks GPU strings
  if (isMobile) return 'medium';
  if (cores >= 10 && memoryGB >= 16) return 'high';
  return 'medium';
}

function cleanGpuDisplayName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Unknown GPU';

  // ANGLE Vulkan: "ANGLE (Vendor, Vulkan 1.3.x (Actual Device Name (0x...)), driver)"
  const vulkanMatch = trimmed.match(/Vulkan\s+[\d.]+\s*\(([^()]+)/i);
  if (vulkanMatch && vulkanMatch[1].trim()) {
    return vulkanMatch[1].trim();
  }

  // ANGLE Metal: "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)"
  const metalMatch = trimmed.match(/ANGLE\s+Metal\s+Renderer:\s*([^,)]+)/i);
  if (metalMatch && metalMatch[1].trim()) {
    return metalMatch[1].trim();
  }

  // Generic ANGLE (D3D11 / OpenGL): "ANGLE (Vendor, Renderer Direct3D11 ..., ...)"
  const angleMatch = trimmed.match(/ANGLE\s*\([^,]*,\s*([^,]+)/i);
  if (angleMatch && angleMatch[1].trim()) {
    return angleMatch[1]
      .replace(/\s*Direct3D\d*.*$/i, '')
      .replace(/\s*\(0x[0-9a-f]+\)/gi, '')
      .replace(/\)+$/, '')
      .trim();
  }

  return trimmed.replace(/\s*\(0x[0-9a-f]+\)/gi, '').trim();
}

export function detectHardwareProfile(extraGpuName?: string): HardwareProfile {
  let rawGpuStr = extraGpuName?.trim() || '';
  if (!rawGpuStr) {
    try {
      const probe = document.createElement('canvas');
      probe.width = 1;
      probe.height = 1;
      const gl = probe.getContext('webgl2') || probe.getContext('webgl');
      if (gl) {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        rawGpuStr = dbg
          ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
          : String(gl.getParameter(gl.RENDERER));
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
    } catch {
      rawGpuStr = 'Unknown GPU';
    }
  }
  if (!rawGpuStr) rawGpuStr = 'Unknown GPU';

  const gpuName = cleanGpuDisplayName(rawGpuStr);
  // Always classify against the FULL raw string so Vulkan/ANGLE wrappers never hide SwiftShader or RTX/Apple GPU names!
  const isSoftwareGPU = /swiftshader|llvmpipe|software|mesa offscreen|basic render/i.test(rawGpuStr);
  const isMobile = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');
  const cores = navigator.hardwareConcurrency || 4;
  const memoryGB = (navigator as unknown as { deviceMemory?: number }).deviceMemory || 8;
  const rawDpr = window.devicePixelRatio || 1;
  const tier = classifyHardwareTier(rawGpuStr, isSoftwareGPU, isMobile, cores, memoryGB);

  return { tier, gpuName, isSoftwareGPU, isMobile, cores, memoryGB, rawDpr };
}

export class RenderPipeline {
  public readonly renderer: THREE.WebGPURenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly sky: SkyMesh;
  public readonly lighting: LightingSystem;
  public readonly sunDirection = new THREE.Vector3();
  public readonly sunColor = new THREE.Color(0xffc88a);
  public readonly isSoftwareGPU: boolean;

  public hardwareProfile: HardwareProfile;
  public activeTier: QualityTier;
  public backend: RendererBackend = 'webgl2';
  public initialized = false;

  private dprCap = 1.25;
  private postPipeline: THREE.RenderPipeline | null = null;
  private usePostPipeline = false;
  private postGraphKey = '';
  private activePostNodes: DisposableNode[] = [];
  private activeSsrNode: ReturnType<typeof ssr> | null = null;

  // Reusable TSL post-processing uniforms (zero shader recompiles on runtime tweaks!)
  private readonly uSpeed = uniform(0.0);
  private readonly uImpact = uniform(0.0);
  private readonly uTime = uniform(0.0);
  private readonly uVignette = uniform(0.32);
  private readonly uGrain = uniform(0.024);
  private readonly uTint = uniform(new THREE.Vector3(1.03, 1.0, 0.95));
  private readonly uGradeMode = uniform(0);
  private readonly uLensActive = uniform(1.0);
  private readonly uDofFocus = uniform(10.5);
  private readonly uDofFocalLength = uniform(8.0);
  private readonly uDofBokehScale = uniform(2.4);

  private pmrem: THREE.PMREMGenerator | null = null;
  private envRT: THREE.RenderTarget | null = null;
  private initialHdriPromise: Promise<void> | null = null;

  private stars: THREE.Points;
  private rainMesh: THREE.LineSegments;
  private rainPositions: Float32Array;
  private rainEnabled = false;
  private adaptedExposure = 0.9;

  // Persistent tiny 64x36 2D canvas for on-demand QA luminance telemetry ONLY (never run in loop()!)
  private readonly lumCanvas: HTMLCanvasElement;
  private readonly lumCtx: CanvasRenderingContext2D | null;
  private lastLuminance: LuminanceMetrics = { meanLuminance: 0, pctClipped98: 0 };

  private realHdriCache = new Map<
    TimeOfDay,
    { envRT: THREE.RenderTarget; bgTex: THREE.DataTexture }
  >();
  private hdriRequestId = 0;

  public settings: GraphicsSettings = {
    qualityPreset: 'auto',
    tod: 'golden',
    weather: 'clear',
    fogDensity: 28,
    toneMap: 'agx',
    exposure: 0.9,
    autoExposure: true,
    colorGrade: 'standard',
    bloom: false,
    gtao: false,
    ssr: undefined,
    dof: false,
    focalLengthMm: 28,
    lensFx: false,
    aaMode: 'off',
    shadows: 'med',
    giProbes: true,
    practicalLights: true,
    lensflare: true,
    renderScale: 1.0,
  };

  private smoothedFrameMs = 16.6;
  private onEnvironmentChangedCallbacks: Array<(emissiveMult: number, wetness: number) => void> =
    [];
  private onTierChangedCallbacks: Array<(tier: QualityTier, spec: TierSpec) => void> = [];

  constructor(canvas: HTMLCanvasElement) {
    this.hardwareProfile = detectHardwareProfile();
    this.isSoftwareGPU = this.hardwareProfile.isSoftwareGPU;
    this.activeTier = this.hardwareProfile.tier;

    const spec = TIER_SPECS[this.activeTier];
    this.dprCap = spec.dprCap;
    this.settings.qualityPreset = 'auto';
    this.settings.shadows = spec.shadows;
    this.settings.renderScale = this.isSoftwareGPU ? 0.65 : spec.renderScale;
    this.settings.bloom = spec.bloom;
    this.settings.ssr = undefined; // Auto (rain-only on ultra, off on high/med/low)
    this.settings.lensFx = spec.lensFx;
    this.settings.gtao = false;
    this.settings.dof = false;
    this.settings.aaMode = spec.aaMode;

    this.renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: !this.isSoftwareGPU,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.info.autoReset = false;

    this.renderer.setPixelRatio(this.getEffectiveDpr());
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = this.settings.exposure;
    this.renderer.shadowMap.enabled = spec.shadows !== 'off' && !this.isSoftwareGPU;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xd9b38c, 0.0014);

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.35,
      spec.cameraFar
    );

    // Physical Sky Atmosphere (Three.js r187 WebGPU/TSL SkyMesh)
    this.sky = new SkyMesh();
    this.sky.scale.setScalar(2200);
    this.sky.showSunDisc.value = 0;
    this.sky.cloudCoverage.value = 0.25;
    this.sky.cloudDensity.value = 0.35;
    this.scene.add(this.sky);

    // Night Star Field Dome
    this.stars = this.createStarField();
    this.scene.add(this.stars);

    // AAA r187 LightingSystem: SunLight 2-cascade CSM + Analytical SH GI + Pooled Lamps + Sun Glare
    this.lighting = new LightingSystem(this.scene, this.camera, spec.shadowMapSize, this.isSoftwareGPU);
    this.lighting.setShadowQuality(spec.shadows, {
      mapSize: spec.shadowMapSize,
      maxFar: spec.shadowFar,
    });
    this.lighting.setMaxPracticalLamps(spec.maxLamps);

    // Rain particle system
    const { lines, positions } = this.createRainSystem();
    this.rainMesh = lines;
    this.rainPositions = positions;
    this.rainMesh.visible = false;
    this.scene.add(this.rainMesh);

    // Persistent 64x36 offscreen 2D canvas for on-demand QA luminance telemetry ONLY
    this.lumCanvas = document.createElement('canvas');
    this.lumCanvas.width = LUM_SAMPLE_W;
    this.lumCanvas.height = LUM_SAMPLE_H;
    this.lumCtx = this.lumCanvas.getContext('2d', { willReadFrequently: true });

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('orientationchange', this.handleResize);
    window.visualViewport?.addEventListener('resize', this.handleResize);
  }

  public getEffectiveDpr(): number {
    const rawDpr = window.devicePixelRatio || 1;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const maxPixels = TIER_SPECS[this.activeTier].maxPixels;
    const pixelBudgetDpr = Math.sqrt(maxPixels / (w * h));
    const capped = Math.min(rawDpr, this.dprCap, pixelBudgetDpr);
    return Number(Math.max(0.5, capped * this.settings.renderScale).toFixed(3));
  }

  public onTierChange(cb: (tier: QualityTier, spec: TierSpec) => void): void {
    this.onTierChangedCallbacks.push(cb);
  }

  /**
   * Initializes WebGPURenderer (with automatic WebGL2 fallback), refines hardware profile via
   * WebGPU adapter.info if available, wires KTX2/asset loaders, sets up PMREMGenerator + TSL
   * RenderPipeline, and builds initial atmosphere/IBL.
   */
  public async init(): Promise<RendererBackend> {
    if (this.initialized) return this.backend;

    await this.renderer.init();

    const backendObj = this.renderer.backend as {
      isWebGPUBackend?: boolean;
      isWebGLBackend?: boolean;
      device?: {
        adapterInfo?: { vendor?: string; architecture?: string; device?: string; description?: string };
      };
      adapter?: {
        info?: { vendor?: string; architecture?: string; device?: string; description?: string };
      };
    };
    this.backend = backendObj?.isWebGPUBackend ? 'webgpu' : 'webgl2';

    // Enrich hardware detection with WebGPU adapter.info (e.g. "Apple M4", "NVIDIA RTX 4080")
    const info = backendObj?.device?.adapterInfo ?? backendObj?.adapter?.info;
    if (info) {
      const adapterLabel = [info.description, info.vendor, info.architecture, info.device]
        .filter((s): s is string => Boolean(s && s.trim()))
        .join(' ')
        .trim();
      if (adapterLabel) {
        const refined = detectHardwareProfile(adapterLabel);
        // Preserve software GPU detection if WebGL probe caught SwiftShader/llvmpipe
        if (this.isSoftwareGPU) {
          refined.isSoftwareGPU = true;
          refined.tier = 'low';
        }
        this.hardwareProfile = refined;
        if (this.settings.qualityPreset === 'auto') {
          this.activeTier = refined.tier;
        }
      }
    }

    initAssetLoaders(this.renderer);

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmrem.compileEquirectangularShader();

    this.postPipeline = new THREE.RenderPipeline(this.renderer);
    this.initialized = true;

    this.applyQualityTier(this.activeTier, this.settings.qualityPreset ?? 'auto');
    return this.backend;
  }

  /**
   * Applies a hardware quality tier cleanly across DPR cap, render scale, CSM shadow size/range,
   * MRT post-processing, practical lights, camera far plane, and notifies world/texture listeners.
   */
  public applyQualityTier(tier: QualityTier, presetMode: QualityPreset = tier): void {
    this.activeTier = tier;
    this.settings.qualityPreset = presetMode;
    const spec = TIER_SPECS[tier];
    this.dprCap = spec.dprCap;

    if (this.camera.far !== spec.cameraFar) {
      this.camera.far = spec.cameraFar;
      this.camera.updateProjectionMatrix();
    }

    this.lighting.setMaxPracticalLamps(spec.maxLamps);
    const shadowsEnabled = spec.shadows !== 'off' && !this.isSoftwareGPU;
    this.renderer.shadowMap.enabled = shadowsEnabled;
    this.lighting.setShadowQuality(spec.shadows, {
      mapSize: spec.shadowMapSize,
      maxFar: spec.shadowFar,
    });

    this.applySettings({
      shadows: spec.shadows,
      renderScale: this.isSoftwareGPU ? 0.65 : spec.renderScale,
      bloom: spec.bloom,
      ssr: undefined, // Reset to tier auto behavior (rain-only on ultra, off otherwise)
      lensFx: spec.lensFx,
      gtao: false,
      dof: false,
      aaMode: spec.aaMode,
    });
    this.handleResize();

    for (const cb of this.onTierChangedCallbacks) {
      cb(tier, spec);
    }
  }

  /**
   * Waits for the initial Poly Haven HDRI to finish loading (capped by timeoutMs so offline/slow
   * networks never stall startup).
   */
  public async waitForInitialHDRI(timeoutMs = 3000): Promise<void> {
    if (!this.initialHdriPromise) return;
    await Promise.race([
      this.initialHdriPromise,
      new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
    ]);
  }

  /**
   * Pre-warms WebGPU/Metal or WebGL2 shader pipelines behind the boot loading screen so
   * first camera rotation / driving frames never hitch on PSO compilation.
   */
  public async prewarmShaders(): Promise<void> {
    if (!this.initialized) return;
    try {
      const compiler = this.renderer as unknown as {
        compileAsync?: (scene: THREE.Scene, camera: THREE.Camera) => Promise<void>;
      };
      if (typeof compiler.compileAsync === 'function') {
        await compiler.compileAsync(this.scene, this.camera);
      }
    } catch {
      // Safe fallback: warm-up renders below still trigger pipeline compilation
    }
    // 2 silent warm-up renders behind #boot-loader to warm MRT/shadow/render-target caches
    this.render(16.6);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    this.render(16.6);
  }

  private disposePostGraph(): void {
    for (const n of this.activePostNodes) {
      if (typeof n.dispose === 'function') {
        n.dispose();
      }
    }
    this.activePostNodes.length = 0;
    this.activeSsrNode = null;
    this.postGraphKey = '';
  }

  private isSsrActive(): boolean {
    if (this.isSoftwareGPU) return false;
    if (typeof this.settings.ssr === 'boolean') return this.settings.ssr;
    const spec = TIER_SPECS[this.activeTier];
    return spec.ssrMode === 'rain-only' && this.settings.weather === 'rain';
  }

  /**
   * Builds (or updates) the r187 TSL THREE.RenderPipeline post-processing node graph:
   * - Strict on-demand MRT: attaches `emissive` ONLY if bloom is enabled, and `normalView` +
   *   `metalrough` ONLY if SSR is active (saving 2-3 full-screen RGBA16F render targets!).
   * - When `needsPost === false` (medium/low tiers or MSAA direct), bypasses THREE.RenderPipeline
   *   completely and renders straight to the native hardware MSAA canvas!
   */
  private rebuildPostGraph(): void {
    if (!this.initialized || !this.postPipeline) return;

    const useBloom = this.settings.bloom;
    const useGtao = this.settings.gtao;
    const useSsr = this.isSsrActive();
    const useDof = this.settings.dof;
    const useLens = this.settings.lensFx || this.settings.colorGrade !== 'standard';
    const aaMode = this.settings.aaMode;

    const needsPost =
      useBloom || useGtao || useSsr || useDof || useLens || aaMode !== 'off';

    if (!needsPost) {
      this.usePostPipeline = false;
      this.disposePostGraph();
      return;
    }

    const key = `${useBloom}|${useGtao}|${useSsr}|${useDof}|${useLens}|${aaMode}`;
    if (this.usePostPipeline && this.postGraphKey === key) {
      return;
    }

    this.disposePostGraph();
    this.postGraphKey = key;
    this.usePostPipeline = true;

    const scenePass = pass(this.scene, this.camera);
    this.activePostNodes.push(scenePass);

    // Strict on-demand MRT: zero wasted full-screen render targets when features are off!
    const mrtTargets: Record<
      string,
      ReturnType<typeof vec2> | typeof output | typeof emissive | typeof normalView | typeof velocity
    > = { output };
    if (useBloom) {
      mrtTargets.emissive = emissive;
    }
    if (useSsr) {
      mrtTargets.normalView = normalView;
      mrtTargets.metalrough = vec2(metalness, roughness);
    }
    if (aaMode === 'traa') {
      mrtTargets.velocity = velocity;
    }
    if (Object.keys(mrtTargets).length > 1) {
      scenePass.setMRT(mrt(mrtTargets));
    }

    // Half-res GTAO wired via builtinAOContext so AO darkens indirect lighting only
    if (useGtao) {
      const prePass = pass(this.scene, this.camera);
      prePass.setMRT(mrt({ output: normalView }));
      const preNormal = prePass.getTextureNode('output');
      const preDepth = prePass.getTextureNode('depth');

      const aoPass = ao(preDepth, preNormal, this.camera);
      aoPass.resolutionScale = 0.5;
      aoPass.samples.value = 12;
      aoPass.radius.value = 0.45;
      aoPass.thickness.value = 1.1;
      aoPass.scale.value = 1.05;

      scenePass.contextNode = builtinAOContext(aoPass.getTextureNode().sample(screenUV).r);
      this.activePostNodes.push(prePass, aoPass);
    }

    const scenePassColor = scenePass.getTextureNode('output');
    let colorNode: THREE.Node<'vec4'> = scenePassColor;

    // Lightweight rain-focused SSR (0.35 scale, 26m range, 0.3 quality) — zero dry-weather cost!
    if (useSsr) {
      const scenePassDepth = scenePass.getTextureNode('depth');
      const scenePassNormal = scenePass.getTextureNode('normalView');
      const scenePassMetalRough = scenePass.getTextureNode('metalrough');

      // Non-PBR materials leave Roughness at 0.0 -> gate with step(0.001, r) so only real PBR surfaces reflect
      const isPbr = step(0.001, scenePassMetalRough.g);
      const dielectricGloss = smoothstep(0.42, 0.04, scenePassMetalRough.g);
      const ssrReflectivity = max(
        scenePassMetalRough.r,
        dielectricGloss.mul(0.28)
      ).mul(isPbr);

      const ssrPass = ssr(
        scenePassColor,
        scenePassDepth,
        scenePassNormal as unknown as THREE.Node<'vec3'>,
        {
          camera: this.camera,
          metalnessNode: ssrReflectivity,
          roughnessNode: scenePassMetalRough.g,
          reflectNonMetals: true,
          stochastic: false,
        }
      );
      ssrPass.resolutionScale = 0.35;
      ssrPass.maxDistance.value = 26;
      ssrPass.thickness.value = 0.28;
      ssrPass.quality.value = 0.3;
      ssrPass.maxLuminance.value = 3.2;
      ssrPass.intensity.value = this.computeSsrIntensity();

      this.activeSsrNode = ssrPass;
      this.activePostNodes.push(ssrPass);

      const ssrTex = ssrPass.getTextureNode();
      colorNode = vec4(colorNode.rgb.add(ssrTex.rgb), colorNode.a);
    }

    // Selective Bloom on MRT `emissive` buffer ONLY — sky/sun/buildings never whiteout!
    if (useBloom) {
      const emissiveTex = scenePass.getTextureNode('emissive');
      const bloomPass = bloom(emissiveTex, 0.23, 0.34, 0.28);
      bloomPass.setResolutionScale(0.5);
      this.activePostNodes.push(bloomPass);
      colorNode = vec4(colorNode.rgb.add(bloomPass.rgb), colorNode.a);
    }

    // Physical Depth-of-Field
    if (useDof) {
      const viewZ = scenePass.getViewZNode();
      const dofPass = dof(
        colorNode,
        viewZ,
        this.uDofFocus,
        this.uDofFocalLength,
        this.uDofBokehScale
      );
      this.activePostNodes.push(dofPass);
      colorNode = dofPass as unknown as THREE.Node<'vec4'>;
    }

    // TSL Filmic Color Grading, Speed Radial Motion Blur, Subtle CA, Vignette & Fine Film Grain
    if (useLens) {
      const sourceTex = convertToTexture(colorNode);
      this.activePostNodes.push(sourceTex);
      colorNode = this.createCinematicGradeNode(sourceTex);
    }

    // Anti-Aliasing + Output Color Transform (AgX / ACES / Reinhard + sRGB)
    if (aaMode === 'traa') {
      const scenePassDepth = scenePass.getTextureNode('depth');
      const velTex = scenePass.getTextureNode('velocity');
      const traaPass = traa(colorNode, scenePassDepth, velTex, this.camera);
      this.activePostNodes.push(traaPass);
      this.postPipeline.outputColorTransform = true;
      this.postPipeline.outputNode = traaPass;
    } else if (aaMode === 'smaa') {
      // SMAA runs in linear space before sRGB/tone mapping transform
      const smaaPass = smaa(colorNode);
      this.activePostNodes.push(smaaPass);
      this.postPipeline.outputColorTransform = true;
      this.postPipeline.outputNode = smaaPass;
    } else if (aaMode === 'fxaa') {
      // FXAA expects tone-mapped sRGB input
      const outputNode = renderOutput(colorNode);
      const fxaaPass = fxaa(outputNode);
      this.activePostNodes.push(fxaaPass);
      this.postPipeline.outputColorTransform = false;
      this.postPipeline.outputNode = fxaaPass;
    } else {
      this.postPipeline.outputColorTransform = true;
      this.postPipeline.outputNode = colorNode;
    }

    this.postPipeline.needsUpdate = true;
  }

  private computeSsrIntensity(): number {
    const isTwilight = this.settings.tod === 'dusk' || this.settings.tod === 'night';
    if (this.settings.weather === 'rain') return isTwilight ? 0.56 : 0.5;
    if (this.settings.weather === 'foggy') return 0.34;
    return 0.24;
  }

  private createCinematicGradeNode(
    sourceTex: ReturnType<typeof convertToTexture>
  ): THREE.Node<'vec4'> {
    const uSpeed = this.uSpeed;
    const uImpact = this.uImpact;
    const uTime = this.uTime;
    const uVignette = this.uVignette;
    const uGrain = this.uGrain;
    const uTint = this.uTint;
    const uGradeMode = this.uGradeMode;
    const uLensActive = this.uLensActive;

    const hash12 = Fn(([p]: [THREE.Node<'vec2'>]) => {
      const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
      p3.addAssign(dot(p3, p3.yzx.add(33.33)));
      return fract(p3.x.add(p3.y).mul(p3.z));
    });

    const cinematicPass = Fn(() => {
      const baseUv = uv();
      const center = vec2(0.5, 0.48);
      const dir = baseUv.sub(center);
      const dist = length(dir);

      const col = sourceTex.sample(baseUv).rgb.toVar();

      // Speed-reactive radial motion blur (active only when lensFx is enabled & car is fast)
      const blurAmt = clamp(uSpeed.mul(0.011), 0.0, 0.015)
        .mul(smoothstep(0.18, 0.85, dist))
        .mul(uLensActive);

      If(blurAmt.greaterThan(0.0005), () => {
        const acc = col.mul(0.4).toVar();
        acc.addAssign(sourceTex.sample(baseUv.sub(dir.mul(blurAmt.mul(0.45)))).rgb.mul(0.25));
        acc.addAssign(sourceTex.sample(baseUv.sub(dir.mul(blurAmt.mul(0.9)))).rgb.mul(0.2));
        acc.addAssign(sourceTex.sample(baseUv.sub(dir.mul(blurAmt.mul(1.4)))).rgb.mul(0.15));
        col.assign(acc);
      });

      // Subtle Chromatic Aberration (amplified on high speed & collision impact)
      const ca = float(0.0007)
        .add(uSpeed.mul(0.0016))
        .add(uImpact.mul(0.0085))
        .mul(smoothstep(0.25, 0.9, dist))
        .mul(uLensActive);

      If(ca.greaterThan(0.0003), () => {
        const rSample = sourceTex.sample(baseUv.add(dir.mul(ca))).r;
        const bSample = sourceTex.sample(baseUv.sub(dir.mul(ca))).b;
        col.r.assign(mix(col.r, rSample, 0.65));
        col.b.assign(mix(col.b, bSample, 0.65));
      });

      // White balance tint
      col.mulAssign(mix(vec3(1.0, 1.0, 1.0), uTint, uLensActive));

      // Filmic Color Grading LUTs: 0=standard, 1=bullitt68, 2=caligold, 3=baynoir
      const lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      If(uGradeMode.greaterThan(0.5).and(uGradeMode.lessThan(1.5)), () => {
        // Bullitt '68 Film LUT: cool cyan shadows, warm tungsten highlights
        const shadows = vec3(0.92, 0.99, 1.04);
        const highs = vec3(1.08, 1.01, 0.91);
        col.mulAssign(mix(shadows, highs, smoothstep(0.15, 0.8, lum)));
        col.assign(mix(vec3(lum), col, 1.08));
      })
        .ElseIf(uGradeMode.greaterThan(1.5).and(uGradeMode.lessThan(2.5)), () => {
          // California Gold LUT: warm amber sunlight & lifted golden midtones
          col.mulAssign(vec3(1.08, 1.02, 0.88));
          col.assign(mix(vec3(lum), col, 1.16));
        })
        .ElseIf(uGradeMode.greaterThan(2.5), () => {
          // Bay Noir LUT: moody desaturated steel-blue shadows + crimson/amber accents
          const mono = vec3(lum).mul(vec3(0.92, 0.96, 1.06));
          const hotMask = smoothstep(0.35, 0.85, col.r.sub(max(col.g, col.b).mul(0.65)));
          col.assign(mix(mono, col.mul(1.14), float(0.25).add(hotMask.mul(0.75))));
        });

      // Subtle cinema vignette
      const vig = smoothstep(0.95, 0.34, dist);
      const vigFactor = mix(float(1.0).sub(uVignette.mul(uLensActive)), float(1.0), vig);
      col.mulAssign(vigFactor);

      // Fine procedural film grain
      const grainSeed = baseUv.mul(800.0).add(fract(uTime).mul(71.0));
      const grain = hash12(grainSeed).sub(0.5).mul(uGrain).mul(uLensActive);
      col.addAssign(grain);

      return vec4(max(col, vec3(0.0)), 1.0);
    });

    return cinematicPass();
  }

  public get hemiLight(): THREE.HemisphereLight {
    return this.lighting.hemiLight;
  }

  public onEnvironmentChange(cb: (emissiveMult: number, wetness: number) => void): void {
    this.onEnvironmentChangedCallbacks.push(cb);
  }

  private createStarField(): THREE.Points {
    const count = 900;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(0.15 + Math.random() * 0.85);
      const r = 980;
      pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      pos[i * 3 + 1] = r * Math.cos(phi);
      pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsNodeMaterial({
      color: 0xdbeafe,
      size: 2.2,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      fog: false,
      depthWrite: false,
    });
    return new THREE.Points(geo, mat);
  }

  private createRainSystem(): { lines: THREE.LineSegments; positions: Float32Array } {
    const dropCount = 900;
    const positions = new Float32Array(dropCount * 6);
    for (let i = 0; i < dropCount; i++) {
      const x = (Math.random() - 0.5) * 90;
      const y = Math.random() * 40;
      const z = (Math.random() - 0.5) * 90;
      positions[i * 6] = x;
      positions[i * 6 + 1] = y;
      positions[i * 6 + 2] = z;
      positions[i * 6 + 3] = x - 0.18;
      positions[i * 6 + 4] = y - 1.3;
      positions[i * 6 + 5] = z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicNodeMaterial({
      color: 0xb8d4f0,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    return { lines, positions };
  }

  public applySettings(partial: Partial<GraphicsSettings>): void {
    // Handle top-level Quality Preset selection cleanly (with or without additional overrides)
    if (partial.qualityPreset !== undefined) {
      const targetTier: QualityTier =
        partial.qualityPreset === 'auto' ? this.hardwareProfile.tier : partial.qualityPreset;
      const { qualityPreset, ...rest } = partial;
      this.applyQualityTier(targetTier, qualityPreset);
      if (Object.keys(rest).length > 0) {
        this.applySettings(rest);
      }
      return;
    }

    const prevTod = this.settings.tod;
    const prevScale = this.settings.renderScale;
    const prevShadows = this.settings.shadows;
    Object.assign(this.settings, partial);

    // Tone mapping & exposure
    if (this.settings.toneMap === 'agx') {
      this.renderer.toneMapping = THREE.AgXToneMapping;
    } else if (this.settings.toneMap === 'aces') {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    } else {
      this.renderer.toneMapping = THREE.ReinhardToneMapping;
    }
    this.adaptedExposure = this.settings.exposure;
    this.renderer.toneMappingExposure = this.settings.exposure;

    // Update TSL post-processing uniforms
    this.uGradeMode.value = GRADE_MODE_MAP[this.settings.colorGrade];
    this.uLensActive.value = this.settings.lensFx ? 1.0 : 0.0;
    this.uDofFocalLength.value = THREE.MathUtils.clamp(
      (this.settings.focalLengthMm / 35) * 8.0,
      4.0,
      24.0
    );

    if (this.initialized) {
      this.rebuildPostGraph();
    }
    if (this.activeSsrNode) {
      this.activeSsrNode.intensity.value = this.computeSsrIntensity();
    }

    // Shadows (r187 SunLight 2-cascade CSM)
    if (partial.shadows !== undefined && partial.shadows !== prevShadows) {
      const enabled = this.settings.shadows !== 'off' && !this.isSoftwareGPU;
      this.renderer.shadowMap.enabled = enabled;
      const spec = TIER_SPECS[this.activeTier];
      this.lighting.setShadowQuality(this.settings.shadows, {
        mapSize: this.settings.shadows === 'high' ? 1536 : 1024,
        maxFar: this.settings.shadows === 'high' ? 150 : Math.min(spec.shadowFar, 115),
      });
    }

    // Atmosphere, SkyMesh & Lighting
    const preset = TOD_PRESETS[this.settings.tod];
    this.sky.turbidity.value = preset.turbidity;
    this.sky.rayleigh.value = preset.rayleigh;
    this.sky.mieCoefficient.value = preset.mieCoefficient;
    this.sky.mieDirectionalG.value = preset.mieDirectionalG;

    const phi = THREE.MathUtils.degToRad(90 - preset.elevation);
    const theta = THREE.MathUtils.degToRad(preset.azimuth);
    this.sunDirection.setFromSphericalCoords(1, phi, theta);
    this.sky.sunPosition.value.copy(this.sunDirection);

    if (this.settings.tod === 'night') {
      this.sunDirection.set(-0.4, 0.72, -0.56).normalize();
    }

    kelvinToColor(preset.kelvin, this.sunColor);
    const weatherSunMult =
      this.settings.weather === 'rain' ? 0.55 : this.settings.weather === 'foggy' ? 0.75 : 1.0;
    const weatherHemiMult =
      this.settings.weather === 'rain' ? 0.68 : this.settings.weather === 'foggy' ? 0.85 : 1.0;

    this.lighting.setGIEnabled(this.settings.giProbes);
    this.lighting.setPracticalLightsEnabled(this.settings.practicalLights, preset.emissiveIntensity);
    this.lighting.setLensflareEnabled(
      this.settings.lensflare,
      preset.sunVisible && this.settings.weather === 'clear'
    );
    this.lighting.configureAtmosphere({
      sunDir: this.sunDirection,
      kelvin: preset.kelvin,
      sunIntensity: preset.sunIntensity * weatherSunMult,
      lux: Math.round(preset.lux * weatherSunMult),
      hemiSky: preset.hemiSky,
      hemiGround: preset.hemiGround,
      hemiIntensity: preset.hemiIntensity * weatherHemiMult,
      emissiveMult: preset.emissiveIntensity,
      sunVisible: preset.sunVisible && this.settings.weather === 'clear',
    });

    // Fog density & TOD-aware rain storm fog color (never wash dusk/night out with daytime grey!)
    const fogMult =
      this.settings.weather === 'foggy' ? 2.2 : this.settings.weather === 'rain' ? 1.45 : 1.0;
    const sliderFactor = this.settings.fogDensity / 28;
    const fog = this.scene.fog as THREE.FogExp2;
    let fogHex = preset.fogColor;
    if (this.settings.weather === 'rain') {
      fogHex =
        this.settings.tod === 'night'
          ? 0x0d1320
          : this.settings.tod === 'dusk'
            ? 0x2a3144
            : this.settings.tod === 'golden'
              ? 0x5a626e
              : 0x6b7785;
    }
    fog.color.setHex(fogHex);
    fog.density = preset.fogBaseDensity * fogMult * sliderFactor;

    (this.stars.material as THREE.PointsNodeMaterial).opacity = preset.starsOpacity;
    this.uTint.value.set(preset.tint[0], preset.tint[1], preset.tint[2]);

    this.rainEnabled = this.settings.weather === 'rain';
    this.rainMesh.visible = this.rainEnabled;

    if (this.initialized) {
      if (!this.envRT || prevTod !== this.settings.tod) {
        this.rebuildEnvironmentIBL();
      } else {
        this.syncEnvironmentIntensities();
      }
    }

    if (partial.renderScale !== undefined && partial.renderScale !== prevScale) {
      this.handleResize();
    }

    const wetness =
      this.settings.weather === 'rain' ? 1.0 : this.settings.weather === 'foggy' ? 0.25 : 0.0;
    for (const cb of this.onEnvironmentChangedCallbacks) {
      cb(preset.emissiveIntensity, wetness);
    }
  }

  private syncEnvironmentIntensities(): void {
    const tod = this.settings.tod;
    const weatherEnvMult =
      this.settings.weather === 'rain' ? 0.62 : this.settings.weather === 'foggy' ? 0.8 : 1.0;
    const weatherBgMult =
      this.settings.weather === 'rain' ? 0.56 : this.settings.weather === 'foggy' ? 0.78 : 1.0;

    const usingRealHdri = this.scene.background instanceof THREE.Texture;
    if (usingRealHdri) {
      const baseEnv = tod === 'night' ? 0.28 : tod === 'dusk' ? 0.36 : 0.58;
      const baseBg = tod === 'night' ? 0.3 : tod === 'dusk' ? 0.42 : 0.72;
      this.scene.environmentIntensity = baseEnv * weatherEnvMult;
      this.scene.backgroundIntensity = baseBg * weatherBgMult;
    } else {
      const baseEnv = tod === 'night' ? 0.34 : tod === 'dusk' ? 0.48 : 0.82;
      this.scene.environmentIntensity = baseEnv * weatherEnvMult;
      if (this.settings.weather === 'rain') {
        const fog = this.scene.fog as THREE.FogExp2;
        this.scene.background = fog.color;
        this.sky.visible = false;
      } else {
        this.scene.background = null;
        this.sky.visible = true;
      }
    }
  }

  /**
   * Builds an instant 2ms fallback IBL on Frame 0, then asynchronously upgrades both
   * scene.environment AND scene.background to a real 16-bit unclipped CC0 Poly Haven San Francisco HDRI.
   * Zero live CubeCamera rendering -> 0.00ms/frame reflections!
   */
  private rebuildEnvironmentIBL(): void {
    if (!this.pmrem) return;
    const tod = this.settings.tod;
    const reqId = ++this.hdriRequestId;

    // 1. Instant cache hit if this real photographic HDRI was already compiled
    const cached = this.realHdriCache.get(tod);
    if (cached) {
      this.applyRealHDRI(tod, cached.envRT, cached.bgTex);
      return;
    }

    // 2. Instant 2ms procedural equirectangular IBL for Frame 0 (zero black-screen stall)
    const w = 256;
    const h = 128;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const skyGrad = ctx.createLinearGradient(0, 0, 0, h);
    if (tod === 'night') {
      skyGrad.addColorStop(0.0, '#070e1c');
      skyGrad.addColorStop(0.5, '#1b2b44');
      skyGrad.addColorStop(1.0, '#07090d');
    } else if (tod === 'dusk') {
      skyGrad.addColorStop(0.0, '#141d38');
      skyGrad.addColorStop(0.49, '#8c5e56');
      skyGrad.addColorStop(1.0, '#0a0c10');
    } else if (tod === 'noon') {
      skyGrad.addColorStop(0.0, '#2e74c4');
      skyGrad.addColorStop(0.49, '#e8f1fa');
      skyGrad.addColorStop(1.0, '#12151a');
    } else {
      skyGrad.addColorStop(0.0, '#2c5a99');
      skyGrad.addColorStop(0.47, '#f7c588');
      skyGrad.addColorStop(1.0, '#0e1116');
    }
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, h);

    const eqTex = new THREE.CanvasTexture(canvas);
    eqTex.mapping = THREE.EquirectangularReflectionMapping;
    eqTex.colorSpace = THREE.SRGBColorSpace;
    if (this.envRT) {
      this.envRT.dispose();
    }
    this.envRT = this.pmrem.fromEquirectangular(eqTex);
    this.scene.environment = this.envRT.texture;
    this.scene.background = null;
    this.syncEnvironmentIntensities();
    eqTex.dispose();

    // 3. Stream real 16-bit unclipped Poly Haven San Francisco HDRI asynchronously
    const hdriPromise = loadRealHDRITexture(tod)
      .then((hdrTex) => {
        if (!this.pmrem) return;
        const compiledRT = this.pmrem.fromEquirectangular(hdrTex);
        this.realHdriCache.set(tod, { envRT: compiledRT, bgTex: hdrTex });
        if (this.hdriRequestId === reqId && this.settings.tod === tod) {
          this.applyRealHDRI(tod, compiledRT, hdrTex);
        }
      })
      .catch(() => {
        // Keep procedural fallback if offline
      });

    if (!this.initialHdriPromise) {
      this.initialHdriPromise = hdriPromise;
    }
  }

  private applyRealHDRI(
    tod: TimeOfDay,
    envRT: THREE.RenderTarget,
    bgTex: THREE.DataTexture
  ): void {
    this.scene.environment = envRT.texture;
    this.scene.background = bgTex;
    this.scene.backgroundBlurriness = 0.012;
    this.syncEnvironmentIntensities();
    // Align dramatic sunset clouds & warm glow directly behind the Golden Gate Bridge horizon
    const rotY = tod === 'golden' ? 1.55 : 0.6;
    this.scene.backgroundRotation.set(0, rotY, 0);
    this.scene.environmentRotation.set(0, rotY, 0);
    this.sky.visible = false;
  }

  public updateFocusTarget(
    targetPos: THREE.Vector3,
    dt: number,
    speedNorm: number,
    impactAmount: number,
    _heroCarRoot?: THREE.Object3D,
    bvhInShadow = false
  ): void {
    this.lighting.update(dt, targetPos, this.sunDirection);

    // Physical Auto-Exposure / Eye Adaptation (EV100) driven by live BVH Sun-Ray Occlusion Query
    if (this.settings.autoExposure) {
      const targetExp = this.settings.exposure * (bvhInShadow ? 1.04 : 0.94);
      this.adaptedExposure = THREE.MathUtils.lerp(
        this.adaptedExposure,
        targetExp,
        Math.min(1, dt * 1.6)
      );
      this.renderer.toneMappingExposure = this.adaptedExposure;
    }

    // Update Depth-of-Field physical focus distance to hero vehicle
    if (this.settings.dof) {
      const dist = this.camera.position.distanceTo(targetPos);
      this.uDofFocus.value = THREE.MathUtils.clamp(dist, 3, 60);
    }

    // Update TSL cinematic lens uniforms
    this.uSpeed.value = THREE.MathUtils.lerp(
      this.uSpeed.value,
      speedNorm,
      Math.min(1, dt * 8)
    );
    this.uImpact.value = impactAmount;
    this.uTime.value += dt;

    // Update rain streaks around player
    if (this.rainEnabled) {
      this.rainMesh.position.set(targetPos.x, targetPos.y, targetPos.z);
      const posAttr = this.rainMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const fall = 52 * dt;
      for (let i = 0; i < this.rainPositions.length; i += 6) {
        this.rainPositions[i + 1] -= fall;
        this.rainPositions[i + 4] -= fall;
        if (this.rainPositions[i + 1] < -4) {
          const ny = 32 + Math.random() * 14;
          const nx = (Math.random() - 0.5) * 90;
          const nz = (Math.random() - 0.5) * 90;
          this.rainPositions[i] = nx;
          this.rainPositions[i + 1] = ny;
          this.rainPositions[i + 2] = nz;
          this.rainPositions[i + 3] = nx - 0.22;
          this.rainPositions[i + 4] = ny - 1.4;
          this.rainPositions[i + 5] = nz;
        }
      }
      posAttr.needsUpdate = true;
    }
  }

  /**
   * Samples mean Rec. 709 luminance and % of clipped highlights (>= 0.98) using a tiny
   * 64x36 2D canvas draw of the renderer canvas — called ONLY on demand by QA getStats(),
   * NEVER inside the live render loop (eliminating GPU->CPU swapchain readback stalls!).
   */
  public sampleLuminance(): LuminanceMetrics {
    const ctx = this.lumCtx;
    const src = this.renderer.domElement;
    if (!ctx || !src || src.width === 0 || src.height === 0) {
      return this.lastLuminance;
    }
    try {
      ctx.drawImage(src, 0, 0, LUM_SAMPLE_W, LUM_SAMPLE_H);
      const data = ctx.getImageData(0, 0, LUM_SAMPLE_W, LUM_SAMPLE_H).data;
      const totalPixels = LUM_SAMPLE_W * LUM_SAMPLE_H;
      let sumLum = 0;
      let clipped = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] / 255;
        const g = data[i + 1] / 255;
        const b = data[i + 2] / 255;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sumLum += lum;
        if (lum >= 0.98) {
          clipped++;
        }
      }
      this.lastLuminance = {
        meanLuminance: Number((sumLum / totalPixels).toFixed(3)),
        pctClipped98: Number(((clipped / totalPixels) * 100).toFixed(2)),
      };
    } catch {
      // Preserve last valid sample if canvas is temporarily unavailable
    }
    return this.lastLuminance;
  }

  public getLastLuminance(): LuminanceMetrics {
    return this.lastLuminance;
  }

  public render(dtMs: number): FrameStats {
    if (!this.initialized) {
      return {
        fps: 0,
        frameMs: 0,
        drawCalls: 0,
        triangles: 0,
        kelvin: this.lighting.currentKelvin,
        lux: this.lighting.currentLux,
        ev100: 0,
      };
    }

    this.smoothedFrameMs = this.smoothedFrameMs * 0.92 + dtMs * 0.08;
    this.renderer.info.reset();

    if (this.usePostPipeline && this.postPipeline) {
      this.postPipeline.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    const info = this.renderer.info.render;
    const drawCalls = typeof info.drawCalls === 'number' ? info.drawCalls : info.calls;
    const ev100 = Math.log2(Math.max(1, this.lighting.currentLux) / 2.5);
    return {
      fps: Math.round(1000 / Math.max(1, this.smoothedFrameMs)),
      frameMs: Number(this.smoothedFrameMs.toFixed(1)),
      drawCalls,
      triangles: info.triangles,
      kelvin: this.lighting.currentKelvin,
      lux: this.lighting.currentLux,
      ev100: Number(ev100.toFixed(1)),
    };
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.lighting.updateFrustums();

    this.renderer.setPixelRatio(this.getEffectiveDpr());
    this.renderer.setSize(w, h, false);
  };

  public dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('orientationchange', this.handleResize);
    window.visualViewport?.removeEventListener('resize', this.handleResize);
    this.disposePostGraph();
    this.postPipeline?.dispose();
    this.postPipeline = null;
    this.envRT?.dispose();
    this.envRT = null;
    for (const entry of this.realHdriCache.values()) {
      entry.envRT.dispose();
      entry.bgTex.dispose();
    }
    this.realHdriCache.clear();
    this.pmrem?.dispose();
    this.pmrem = null;
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.stars.geometry.dispose();
    (this.stars.material as THREE.Material).dispose();
    this.rainMesh.geometry.dispose();
    (this.rainMesh.material as THREE.Material).dispose();
    this.lighting.dispose();
    this.renderer.dispose();
  }
}
