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
  pow,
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

export interface GraphicsSettings {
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
  renderScale: number; // 0.7..1.0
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
    elevation: 20.5,
    azimuth: -124,
    turbidity: 6.0,
    rayleigh: 2.2,
    mieCoefficient: 0.0045,
    mieDirectionalG: 0.82,
    kelvin: 3800,
    lux: 52000,
    sunIntensity: 2.25,
    hemiSky: 0x5e90c9,
    hemiGround: 0x141820,
    hemiIntensity: 0.24,
    fogColor: 0xc49a74,
    fogBaseDensity: 0.00085,
    tint: [1.03, 1.0, 0.95],
    emissiveIntensity: 0.24,
    starsOpacity: 0.0,
    sunVisible: true,
  },
  noon: {
    elevation: 52,
    azimuth: -148,
    turbidity: 3.0,
    rayleigh: 1.2,
    mieCoefficient: 0.003,
    mieDirectionalG: 0.74,
    kelvin: 5800,
    lux: 95000,
    sunIntensity: 2.0,
    hemiSky: 0x9bc8f5,
    hemiGround: 0x20252c,
    hemiIntensity: 0.28,
    fogColor: 0xb8cfe6,
    fogBaseDensity: 0.001,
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
    kelvin: 3300,
    lux: 8500,
    sunIntensity: 0.95,
    hemiSky: 0x3b4a76,
    hemiGround: 0x16131c,
    hemiIntensity: 0.26,
    fogColor: 0x4b4254,
    fogBaseDensity: 0.0019,
    tint: [1.02, 0.98, 1.02],
    emissiveIntensity: 1.05,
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
    sunIntensity: 0.42,
    hemiSky: 0x223352,
    hemiGround: 0x101318,
    hemiIntensity: 0.34,
    fogColor: 0x101724,
    fogBaseDensity: 0.0026,
    tint: [0.95, 0.98, 1.05],
    emissiveIntensity: 1.15,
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

export class RenderPipeline {
  public readonly renderer: THREE.WebGPURenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly sky: SkyMesh;
  public readonly lighting: LightingSystem;
  public readonly sunDirection = new THREE.Vector3();
  public readonly sunColor = new THREE.Color(0xffc88a);
  public readonly isSoftwareGPU: boolean;

  public backend: RendererBackend = 'webgl2';
  public initialized = false;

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
  private vehicleCubeRT: THREE.CubeRenderTarget | null = null;
  private vehicleCubeCam: THREE.CubeCamera | null = null;
  private probeFrameCounter = 0;
  private lastProbePos = new THREE.Vector3(1e9, 1e9, 1e9);

  private stars: THREE.Points;
  private rainMesh: THREE.LineSegments;
  private rainPositions: Float32Array;
  private rainEnabled = false;
  private adaptedExposure = 0.9;

  // Persistent tiny 64x36 2D canvas for zero-stall WebGPU/WebGL2 luminance QA telemetry
  private readonly lumCanvas: HTMLCanvasElement;
  private readonly lumCtx: CanvasRenderingContext2D | null;
  private lastLuminance: LuminanceMetrics = { meanLuminance: 0, pctClipped98: 0 };

  private realHdriCache = new Map<
    TimeOfDay,
    { envRT: THREE.RenderTarget; bgTex: THREE.DataTexture }
  >();
  private hdriRequestId = 0;

  public settings: GraphicsSettings = {
    tod: 'golden',
    weather: 'clear',
    fogDensity: 28,
    toneMap: 'agx',
    exposure: 0.9,
    autoExposure: true,
    colorGrade: 'standard',
    bloom: false,
    gtao: false,
    ssr: false,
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

  private static detectSoftwareGPU(): boolean {
    try {
      const probe = document.createElement('canvas');
      probe.width = 1;
      probe.height = 1;
      const gl = probe.getContext('webgl2') || probe.getContext('webgl');
      if (!gl) return false;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererStr = dbg
        ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
        : String(gl.getParameter(gl.RENDERER));
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      return /swiftshader|llvmpipe|software|mesa offscreen|basic render/i.test(rendererStr);
    } catch {
      return false;
    }
  }

  constructor(canvas: HTMLCanvasElement) {
    this.isSoftwareGPU = RenderPipeline.detectSoftwareGPU();

    this.renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: !this.isSoftwareGPU,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.info.autoReset = false;

    if (this.isSoftwareGPU) {
      // Safe fast path on software GPUs (headless Chrome SwiftShader) so frames never stall
      this.settings.shadows = 'off';
      this.settings.renderScale = 0.65;
      this.settings.bloom = false;
      this.settings.ssr = false;
      this.settings.lensFx = false;
      this.settings.gtao = false;
      this.settings.dof = false;
      this.settings.aaMode = 'off';
    } else {
      // Hardware GPU: r187 SunLight 2-cascade CSM, MRT selective bloom, half-res SSR, TSL filmic grade & AgX
      this.settings.shadows = 'high';
      this.settings.gtao = false;
      this.settings.bloom = true;
      this.settings.ssr = true;
      this.settings.lensFx = true;
      this.settings.aaMode = 'smaa';
    }

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5) * this.settings.renderScale);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = this.settings.exposure;
    this.renderer.shadowMap.enabled = !this.isSoftwareGPU;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xd9b38c, 0.0014);

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.35,
      1400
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
    const initShadowSize = this.settings.shadows === 'high' ? 2048 : 1024;
    this.lighting = new LightingSystem(this.scene, this.camera, initShadowSize, this.isSoftwareGPU);

    // Rain particle system
    const { lines, positions } = this.createRainSystem();
    this.rainMesh = lines;
    this.rainPositions = positions;
    this.rainMesh.visible = false;
    this.scene.add(this.rainMesh);

    // Real-time dynamic SF skyscraper/sky reflection probe for hero vehicle paint & smoked glass (hardware GPUs only)
    if (!this.isSoftwareGPU) {
      this.vehicleCubeRT = new THREE.CubeRenderTarget(128, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        type: THREE.HalfFloatType,
      });
      this.vehicleCubeCam = new THREE.CubeCamera(0.7, 360, this.vehicleCubeRT);
      this.scene.add(this.vehicleCubeCam);
    }

    // Persistent 64x36 offscreen 2D canvas for zero-stall luminance/clipping metrics
    this.lumCanvas = document.createElement('canvas');
    this.lumCanvas.width = LUM_SAMPLE_W;
    this.lumCanvas.height = LUM_SAMPLE_H;
    this.lumCtx = this.lumCanvas.getContext('2d', { willReadFrequently: true });

    window.addEventListener('resize', this.handleResize);
  }

  /**
   * Initializes WebGPURenderer (with automatic WebGL2 fallback), wires KTX2/asset loaders,
   * sets up PMREMGenerator + TSL RenderPipeline, and builds initial atmosphere/IBL.
   * Must be awaited before starting the animation loop!
   */
  public async init(): Promise<RendererBackend> {
    if (this.initialized) return this.backend;

    await this.renderer.init();

    const backendObj = this.renderer.backend as {
      isWebGPUBackend?: boolean;
      isWebGLBackend?: boolean;
    };
    this.backend = backendObj?.isWebGPUBackend ? 'webgpu' : 'webgl2';

    initAssetLoaders(this.renderer);

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmrem.compileEquirectangularShader();

    this.postPipeline = new THREE.RenderPipeline(this.renderer);
    this.initialized = true;

    this.applySettings(this.settings);
    return this.backend;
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

  /**
   * Builds (or updates) the r187 TSL THREE.RenderPipeline post-processing node graph:
   * - Single-pass MRT ({ output, emissive, normalView, metalrough [, velocity] })
   * - Half-res GTAONode wired via builtinAOContext (darkens indirect lighting only)
   * - Half-res SSRNode ({ reflectNonMetals: true }) for wet roads & glass
   * - Selective half-res BloomNode on MRT `emissive` only (sky/sun NEVER whiteout)
   * - Optional DepthOfFieldNode
   * - TSL filmic color grading (standard / bullitt68 / caligold / baynoir), speed radial blur,
   *   subtle chromatic aberration, vignette & fine film grain
   * - TRAA / SMAA / FXAA + AgX tone mapping
   */
  private rebuildPostGraph(): void {
    if (!this.initialized || !this.postPipeline) return;

    const useBloom = this.settings.bloom;
    const useGtao = this.settings.gtao;
    const useSsr = Boolean(this.settings.ssr) && !this.isSoftwareGPU;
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

    // Single-pass MRT: output, emissive (selective bloom), normalView + metalrough (SSR)
    const mrtTargets: Record<string, ReturnType<typeof vec2> | typeof output | typeof emissive | typeof normalView | typeof velocity> = {
      output,
      emissive,
      normalView,
      metalrough: vec2(metalness, roughness),
    };
    if (aaMode === 'traa') {
      mrtTargets.velocity = velocity;
    }
    scenePass.setMRT(mrt(mrtTargets));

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

    // Half-res SSR for wet roads, puddles, car clearcoat & smoked glass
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
      ssrPass.resolutionScale = 0.5;
      ssrPass.maxDistance.value = 40;
      ssrPass.thickness.value = 0.28;
      ssrPass.quality.value = 0.45;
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
      this.lighting.setShadowQuality(this.settings.shadows);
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
      const baseEnv = tod === 'night' ? 0.24 : tod === 'dusk' ? 0.3 : 0.48;
      const baseBg = tod === 'night' ? 0.3 : tod === 'dusk' ? 0.42 : 0.72;
      this.scene.environmentIntensity = baseEnv * weatherEnvMult;
      this.scene.backgroundIntensity = baseBg * weatherBgMult;
    } else {
      const baseEnv = tod === 'night' ? 0.32 : tod === 'dusk' ? 0.44 : 0.75;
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
    loadRealHDRITexture(tod)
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
    this.lastProbePos.set(1e9, 1e9, 1e9);
  }

  public updateFocusTarget(
    targetPos: THREE.Vector3,
    dt: number,
    speedNorm: number,
    impactAmount: number,
    heroCarRoot?: THREE.Object3D,
    bvhInShadow = false
  ): void {
    this.lighting.update(dt, targetPos, this.sunDirection);

    // Real-time dynamic CubeCamera reflection probe around hero vehicle (hardware GPUs only)
    if (
      this.initialized &&
      !this.isSoftwareGPU &&
      this.vehicleCubeCam &&
      this.vehicleCubeRT &&
      heroCarRoot
    ) {
      this.probeFrameCounter++;
      const movedFar = this.lastProbePos.distanceToSquared(targetPos) > 12;
      const shouldCapture =
        this.probeFrameCounter <= 2 ||
        (this.probeFrameCounter % 12 === 0 && (movedFar || speedNorm > 0.05));
      if (shouldCapture) {
        const prevShadow = this.renderer.shadowMap.enabled;
        this.renderer.shadowMap.enabled = false;
        heroCarRoot.visible = false;
        this.vehicleCubeCam.position.set(targetPos.x, targetPos.y + 1.18, targetPos.z);
        this.vehicleCubeCam.update(this.renderer, this.scene);
        heroCarRoot.visible = true;
        this.renderer.shadowMap.enabled = prevShadow;
        this.lastProbePos.copy(targetPos);
      }

      // Bind live cubemap texture to hero car reflective materials (supports both MeshPhysicalMaterial & MeshPhysicalNodeMaterial)
      const cubeTex = this.vehicleCubeRT.texture;
      heroCarRoot.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          const mat = m as THREE.Material & {
            isMeshPhysicalMaterial?: boolean;
            envMap?: THREE.Texture | null;
          };
          if (
            (mat.isMeshPhysicalMaterial || mat.userData?.useDynamicProbe) &&
            mat.envMap !== cubeTex
          ) {
            mat.envMap = cubeTex;
            mat.needsUpdate = true;
          }
        }
      });
    }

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
   * 64x36 2D canvas draw of the renderer canvas — zero WebGL readPixels stall, works on WebGPU & WebGL2!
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
    const scale = this.settings.renderScale;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.lighting.updateFrustums();

    const pr = Math.min(window.devicePixelRatio, 1.5) * scale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
  };

  public dispose(): void {
    window.removeEventListener('resize', this.handleResize);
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
    this.vehicleCubeRT?.dispose();
    this.vehicleCubeRT = null;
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
