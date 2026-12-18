import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';
import { LightingSystem, kelvinToColor } from './LightingSystem';
import { loadRealHDRITexture } from './RealAssetLoader';

export type TimeOfDay = 'golden' | 'noon' | 'dusk' | 'night';
export type WeatherMode = 'clear' | 'foggy' | 'rain';
export type ToneMapMode = 'agx' | 'aces' | 'reinhard';
export type ShadowQuality = 'high' | 'med' | 'off';
export type ColorGradePreset = 'standard' | 'bullitt68' | 'caligold' | 'baynoir';
export type AAMode = 'smaa' | 'fxaa' | 'off';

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

const CinematicLensShader = {
  uniforms: {
    tDiffuse: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uSpeed: { value: 0.0 },
    uImpact: { value: 0.0 },
    uTime: { value: 0.0 },
    uVignette: { value: 0.34 },
    uGrain: { value: 0.028 },
    uSharpen: { value: 0.22 },
    uTint: { value: new THREE.Vector3(1.02, 1.0, 0.96) },
    uGradeMode: { value: 0 }, // 0=standard, 1=bullitt68, 2=caligold, 3=baynoir
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uSpeed;
    uniform float uImpact;
    uniform float uTime;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uSharpen;
    uniform vec3 uTint;
    uniform int uGradeMode;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec3 applyColorGrade(vec3 c, int mode) {
      float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      if (mode == 1) {
        // Bullitt '68 Film LUT: cool cyan shadows, warm tungsten highlights, filmic contrast
        vec3 shadows = vec3(0.92, 0.99, 1.04);
        vec3 highs = vec3(1.08, 1.01, 0.91);
        c *= mix(shadows, highs, smoothstep(0.15, 0.8, lum));
        c = mix(vec3(lum), c, 1.08);
      } else if (mode == 2) {
        // California Gold LUT: rich amber warmth & lifted golden midtones
        c *= vec3(1.08, 1.02, 0.88);
        c = mix(vec3(lum), c, 1.18);
      } else if (mode == 3) {
        // Bay Noir LUT: moody desaturated steel-blue shadows + punchy crimson/amber highlights
        vec3 mono = vec3(lum) * vec3(0.92, 0.96, 1.06);
        float hotMask = smoothstep(0.35, 0.85, c.r - max(c.g, c.b) * 0.65);
        c = mix(mono, c * 1.15, 0.25 + hotMask * 0.75);
      }
      return c;
    }

    void main() {
      vec2 center = vec2(0.5, 0.48);
      vec2 dir = vUv - center;
      float dist = length(dir);

      // Speed-reactive radial motion blur
      float blurAmt = clamp(uSpeed * 0.011, 0.0, 0.015) * smoothstep(0.18, 0.85, dist);
      vec3 col = texture2D(tDiffuse, vUv).rgb;
      if (blurAmt > 0.0005) {
        vec3 acc = col * 0.40;
        acc += texture2D(tDiffuse, vUv - dir * blurAmt * 0.45).rgb * 0.25;
        acc += texture2D(tDiffuse, vUv - dir * blurAmt * 0.90).rgb * 0.20;
        acc += texture2D(tDiffuse, vUv - dir * blurAmt * 1.40).rgb * 0.15;
        col = acc;
      } else if (uSharpen > 0.01) {
        // Contrast Adaptive Sharpening (CAS-style unsharp mask)
        vec2 px = 1.0 / uResolution;
        vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, px.y)).rgb;
        vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, px.y)).rgb;
        vec3 e = texture2D(tDiffuse, vUv + vec2(px.x, 0.0)).rgb;
        vec3 w = texture2D(tDiffuse, vUv - vec2(px.x, 0.0)).rgb;
        vec3 avg = (n + s + e + w) * 0.25;
        col += (col - avg) * uSharpen;
      }

      // Subtle Chromatic Aberration (amplified on speed & collision impact)
      float ca = (0.0008 + uSpeed * 0.0018 + uImpact * 0.009) * smoothstep(0.25, 0.9, dist);
      if (ca > 0.0003) {
        float r = texture2D(tDiffuse, vUv + dir * ca).r;
        float b = texture2D(tDiffuse, vUv - dir * ca).b;
        col.r = mix(col.r, r, 0.65);
        col.b = mix(col.b, b, 0.65);
      }

      // Subtle clamped horizontal anamorphic sheen on bright highlights (never blinding white bars!)
      vec2 pxStep = vec2(4.0 / uResolution.x, 0.0);
      vec3 hL = clamp(texture2D(tDiffuse, vUv - pxStep * 2.0).rgb - vec3(1.45), vec3(0.0), vec3(0.45));
      vec3 hR = clamp(texture2D(tDiffuse, vUv + pxStep * 2.0).rgb - vec3(1.45), vec3(0.0), vec3(0.45));
      col += (hL + hR) * vec3(0.04, 0.05, 0.08);

      // White balance + selectable Color Grading LUT
      col *= uTint;
      col = applyColorGrade(col, uGradeMode);

      // Vignette
      float vig = smoothstep(0.95, 0.34, dist);
      col *= mix(1.0 - uVignette, 1.0, vig);

      // Fine film grain
      float grain = (hash12(vUv * 800.0 + fract(uTime) * 71.0) - 0.5) * uGrain;
      col += grain;

      gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
    }
  `,
};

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
    sunIntensity: 2.35,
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
    sunIntensity: 2.1,
    hemiSky: 0x9bc8f5,
    hemiGround: 0x20252c,
    hemiIntensity: 0.3,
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
    sunIntensity: 1.35,
    hemiSky: 0x4b5c8a,
    hemiGround: 0x241e26,
    hemiIntensity: 0.42,
    fogColor: 0x705e6e,
    fogBaseDensity: 0.0024,
    tint: [1.02, 0.98, 1.01],
    emissiveIntensity: 0.85,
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

export class RenderPipeline {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly sky: Sky;
  public readonly lighting: LightingSystem;
  public readonly sunDirection = new THREE.Vector3();
  public readonly sunColor = new THREE.Color(0xffc88a);
  public readonly isSoftwareGPU: boolean;

  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private gtaoPass: GTAOPass | null = null;
  private bokehPass: BokehPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private lensPass: ShaderPass | null = null;
  private outputPass: OutputPass | null = null;
  private smaaPass: SMAAPass | null = null;
  private fxaaPass: ShaderPass | null = null;

  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private vehicleCubeRT: THREE.WebGLCubeRenderTarget | null = null;
  private vehicleCubeCam: THREE.CubeCamera | null = null;
  private probeFrameCounter = 0;
  private lastProbePos = new THREE.Vector3(1e9, 1e9, 1e9);
  private stars: THREE.Points;
  private rainMesh: THREE.LineSegments;
  private rainPositions: Float32Array;
  private rainEnabled = false;
  private adaptedExposure = 0.9;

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
  private onEnvironmentChangedCallbacks: Array<(emissiveMult: number, wetness: number) => void> = [];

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

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !this.isSoftwareGPU,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.info.autoReset = false;

    if (this.isSoftwareGPU) {
      this.settings.shadows = 'off';
      this.settings.renderScale = 0.55;
      this.settings.bloom = false;
      this.settings.lensFx = false;
      this.settings.gtao = false;
    } else {
      // Real hardware GPU: 2048px High CSM shadows, HDR bloom, 4x WebGL2 MSAA, and cinematic lens FX (GTAO opt-in in [G] ENGINE)
      this.settings.shadows = 'high';
      this.settings.gtao = false;
      this.settings.bloom = true;
      this.settings.lensFx = true;
    }

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5) * this.settings.renderScale);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = this.settings.exposure;
    this.renderer.shadowMap.enabled = !this.isSoftwareGPU;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xd9b38c, 0.0014);

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.35,
      1400
    );

    // Physical Sky Atmosphere (Rayleigh + Mie scattering)
    this.sky = new Sky();
    this.sky.scale.setScalar(2200);
    this.scene.add(this.sky);

    // Night Star Field Dome
    this.stars = this.createStarField();
    this.scene.add(this.stars);

    // Fast AAA LightingSystem: 2-Split CSM + Analytical SH GI + Pooled Lamps + Sun Lensflare
    const initShadowSize = this.settings.shadows === 'high' ? 2048 : 1024;
    this.lighting = new LightingSystem(this.scene, this.camera, initShadowSize, this.isSoftwareGPU);

    // Rain particle system
    const { lines, positions } = this.createRainSystem();
    this.rainMesh = lines;
    this.rainPositions = positions;
    this.rainMesh.visible = false;
    this.scene.add(this.rainMesh);

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmrem.compileEquirectangularShader();

    // Real-time dynamic San Francisco skyscraper/sky reflection probe for hero vehicle paint & smoked glass (hardware GPUs only!)
    if (!this.isSoftwareGPU) {
      this.vehicleCubeRT = new THREE.WebGLCubeRenderTarget(128, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        type: THREE.HalfFloatType,
      });
      this.vehicleCubeCam = new THREE.CubeCamera(0.7, 360, this.vehicleCubeRT);
      this.scene.add(this.vehicleCubeCam);
    }

    this.applySettings(this.settings);
    window.addEventListener('resize', this.handleResize);
  }

  /**
   * Lazily allocates EffectComposer & post-processing passes ONLY when the player enables
   * Bloom, GTAO, Bokeh DoF, LUTs, Lens FX, or SMAA/FXAA in [G] — zero startup freeze!
   */
  private ensureComposer(): void {
    if (this.composer) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const hdrTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: this.isSoftwareGPU ? 0 : 4,
    });
    this.composer = new EffectComposer(this.renderer, hdrTarget);

    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2))),
      0.11,
      0.32,
      1.45
    );
    this.bloomPass.enabled = this.settings.bloom;
    this.composer.addPass(this.bloomPass);

    this.lensPass = new ShaderPass(CinematicLensShader);
    this.lensPass.uniforms['uResolution'].value.set(width, height);
    this.lensPass.enabled = this.settings.lensFx || this.settings.colorGrade !== 'standard';
    this.composer.addPass(this.lensPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    this.fxaaPass = new ShaderPass(FXAAShader);
    const pr = Math.min(window.devicePixelRatio, 1.5) * this.settings.renderScale;
    this.fxaaPass.uniforms['resolution'].value.set(1 / (width * pr), 1 / (height * pr));
    this.fxaaPass.enabled = this.settings.aaMode === 'fxaa';
    this.composer.addPass(this.fxaaPass);
  }

  private ensureOptionalHeavyPass(kind: 'gtao' | 'dof' | 'smaa'): void {
    this.ensureComposer();
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (kind === 'gtao' && !this.gtaoPass) {
      this.gtaoPass = new GTAOPass(this.scene, this.camera, width, height);
      this.gtaoPass.output = GTAOPass.OUTPUT.Default;
      this.gtaoPass.blendIntensity = 0.62;
      this.gtaoPass.updateGtaoMaterial({ radius: 0.42, distanceExponent: 1.5, thickness: 1.1, samples: 12 });
      this.composer!.insertPass(this.gtaoPass, 1);
    } else if (kind === 'dof' && !this.bokehPass) {
      this.bokehPass = new BokehPass(this.scene, this.camera, {
        focus: 10.5,
        aperture: 0.00018,
        maxblur: 0.007,
      });
      this.composer!.insertPass(this.bokehPass, 1);
    } else if (kind === 'smaa' && !this.smaaPass) {
      this.smaaPass = new SMAAPass();
      this.composer!.addPass(this.smaaPass);
    }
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
    const mat = new THREE.PointsMaterial({
      color: 0xdbeafe,
      size: 2.6,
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
    const mat = new THREE.LineBasicMaterial({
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

    // Post-Processing Passes (lazily constructed ONLY when turned on!)
    const needsPost =
      this.settings.bloom ||
      this.settings.gtao ||
      this.settings.dof ||
      this.settings.lensFx ||
      this.settings.colorGrade !== 'standard' ||
      this.settings.aaMode !== 'off';

    if (needsPost) {
      this.ensureComposer();
      if (this.settings.gtao) this.ensureOptionalHeavyPass('gtao');
      if (this.settings.dof) this.ensureOptionalHeavyPass('dof');
      if (this.settings.aaMode === 'smaa') this.ensureOptionalHeavyPass('smaa');
    }

    if (this.bloomPass) this.bloomPass.enabled = this.settings.bloom;
    if (this.gtaoPass) this.gtaoPass.enabled = this.settings.gtao;
    if (this.bokehPass) this.bokehPass.enabled = this.settings.dof;
    if (this.lensPass) {
      this.lensPass.enabled = this.settings.lensFx || this.settings.colorGrade !== 'standard';
      const gradeMap: Record<ColorGradePreset, number> = {
        standard: 0,
        bullitt68: 1,
        caligold: 2,
        baynoir: 3,
      };
      this.lensPass.uniforms['uGradeMode'].value = gradeMap[this.settings.colorGrade];
    }
    if (this.smaaPass) this.smaaPass.enabled = this.settings.aaMode === 'smaa';
    if (this.fxaaPass) this.fxaaPass.enabled = this.settings.aaMode === 'fxaa';

    // Shadows (CSM)
    if (partial.shadows !== undefined && partial.shadows !== prevShadows) {
      this.renderer.shadowMap.enabled = this.settings.shadows !== 'off';
      this.lighting.setShadowQuality(this.settings.shadows);
    }

    // Atmosphere, Sky & IBL
    const preset = TOD_PRESETS[this.settings.tod];
    const skyUniforms = this.sky.material.uniforms;
    skyUniforms['turbidity'].value = preset.turbidity;
    skyUniforms['rayleigh'].value = preset.rayleigh;
    skyUniforms['mieCoefficient'].value = preset.mieCoefficient;
    skyUniforms['mieDirectionalG'].value = preset.mieDirectionalG;

    const phi = THREE.MathUtils.degToRad(90 - preset.elevation);
    const theta = THREE.MathUtils.degToRad(preset.azimuth);
    this.sunDirection.setFromSphericalCoords(1, phi, theta);
    skyUniforms['sunPosition'].value.copy(this.sunDirection);

    if (this.settings.tod === 'night') {
      this.sunDirection.set(-0.4, 0.72, -0.56).normalize();
    }

    this.sunColor.copy(kelvinToColor(preset.kelvin));
    const weatherSunMult =
      this.settings.weather === 'rain' ? 0.55 : this.settings.weather === 'foggy' ? 0.75 : 1.0;

    this.lighting.setGIEnabled(this.settings.giProbes);
    this.lighting.setPracticalLightsEnabled(this.settings.practicalLights, preset.emissiveIntensity);
    this.lighting.setLensflareEnabled(this.settings.lensflare, preset.sunVisible && this.settings.weather === 'clear');
    this.lighting.configureAtmosphere({
      sunDir: this.sunDirection,
      kelvin: preset.kelvin,
      sunIntensity: preset.sunIntensity * weatherSunMult,
      lux: Math.round(preset.lux * weatherSunMult),
      hemiSky: preset.hemiSky,
      hemiGround: preset.hemiGround,
      hemiIntensity: preset.hemiIntensity,
      emissiveMult: preset.emissiveIntensity,
      sunVisible: preset.sunVisible && this.settings.weather === 'clear',
    });

    // Fog density combined with weather preset
    const fogMult =
      this.settings.weather === 'foggy' ? 2.4 : this.settings.weather === 'rain' ? 1.65 : 1.0;
    const sliderFactor = this.settings.fogDensity / 28;
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.setHex(
      this.settings.weather === 'rain' && this.settings.tod !== 'night'
        ? 0x7b8896
        : preset.fogColor
    );
    fog.density = preset.fogBaseDensity * fogMult * sliderFactor;

    (this.stars.material as THREE.PointsMaterial).opacity = preset.starsOpacity;
    if (this.lensPass) {
      this.lensPass.uniforms['uTint'].value.set(...preset.tint);
    }

    this.rainEnabled = this.settings.weather === 'rain';
    this.rainMesh.visible = this.rainEnabled;

    if (!this.envRT || prevTod !== this.settings.tod) {
      this.rebuildEnvironmentIBL();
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

  private realHdriCache = new Map<TimeOfDay, { envRT: THREE.WebGLRenderTarget; bgTex: THREE.DataTexture }>();
  private hdriRequestId = 0;

  /**
   * Builds an instant 2ms fallback IBL on Frame 0, then asynchronously upgrades both
   * scene.environment AND scene.background to a real 16-bit unclipped CC0 Poly Haven San Francisco HDRI!
   */
  private rebuildEnvironmentIBL(): void {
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
      skyGrad.addColorStop(0.0, '#1e2c54');
      skyGrad.addColorStop(0.49, '#f29f6d');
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
    this.scene.environmentIntensity = tod === 'night' ? 0.65 : 1.15;
    eqTex.dispose();

    // 3. Stream real 16-bit unclipped Poly Haven San Francisco HDRI asynchronously
    loadRealHDRITexture(tod)
      .then((hdrTex) => {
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
    envRT: THREE.WebGLRenderTarget,
    bgTex: THREE.DataTexture
  ): void {
    this.scene.environment = envRT.texture;
    // Calibrated IBL fill: vivid car reflections without blowing out highlights or sky!
    this.scene.environmentIntensity = tod === 'night' ? 0.28 : tod === 'dusk' ? 0.42 : 0.52;
    this.scene.background = bgTex;
    this.scene.backgroundBlurriness = 0.012;
    this.scene.backgroundIntensity = tod === 'night' ? 0.34 : tod === 'dusk' ? 0.58 : 0.76;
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

    // Real-time dynamic CubeCamera reflection probe around hero vehicle (real San Francisco skyscrapers & sunset gliding across paint & glass!)
    if (!this.isSoftwareGPU && this.vehicleCubeCam && this.vehicleCubeRT && heroCarRoot) {
      this.probeFrameCounter++;
      const movedFar = this.lastProbePos.distanceToSquared(targetPos) > 12;
      const shouldCapture = this.probeFrameCounter <= 2 || (this.probeFrameCounter % 12 === 0 && (movedFar || speedNorm > 0.05));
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
      // Bind live cubemap texture to hero car reflective materials (handles async GLB mount cleanly!)
      const cubeTex = this.vehicleCubeRT.texture;
      heroCarRoot.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (
            (m instanceof THREE.MeshPhysicalMaterial || m.userData?.useDynamicProbe) &&
            m.envMap !== cubeTex
          ) {
            m.envMap = cubeTex;
            m.needsUpdate = true;
          }
        }
      });
    }

    // Physical Auto-Exposure / Eye Adaptation (EV100) driven by live BVH Sun-Ray Occlusion Query!
    if (this.settings.autoExposure) {
      const targetExp = this.settings.exposure * (bvhInShadow ? 1.05 : 0.94);
      this.adaptedExposure = THREE.MathUtils.lerp(
        this.adaptedExposure,
        targetExp,
        Math.min(1, dt * 1.6)
      );
      this.renderer.toneMappingExposure = this.adaptedExposure;
    }

    // Update Bokeh Depth-of-Field physical focus distance to hero vehicle
    if (this.settings.dof && this.bokehPass) {
      const dist = this.camera.position.distanceTo(targetPos);
      const uniforms = this.bokehPass.uniforms as Record<string, { value: number }>;
      uniforms['focus'].value = THREE.MathUtils.clamp(dist, 3, 60);
    }

    // Update lens shader uniforms if active
    if (this.lensPass && this.lensPass.enabled) {
      this.lensPass.uniforms['uSpeed'].value = THREE.MathUtils.lerp(
        this.lensPass.uniforms['uSpeed'].value,
        speedNorm,
        Math.min(1, dt * 8)
      );
      this.lensPass.uniforms['uImpact'].value = impactAmount;
      this.lensPass.uniforms['uTime'].value += dt;
    }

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

  public render(dtMs: number): FrameStats {
    this.smoothedFrameMs = this.smoothedFrameMs * 0.92 + dtMs * 0.08;
    this.renderer.info.reset();

    const usePost =
      this.composer !== null &&
      (this.settings.bloom ||
        this.settings.gtao ||
        this.settings.dof ||
        this.settings.lensFx ||
        this.settings.colorGrade !== 'standard' ||
        this.settings.aaMode !== 'off');

    if (usePost) {
      this.composer!.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    const info = this.renderer.info.render;
    const ev100 = Math.log2(Math.max(1, this.lighting.currentLux) / 2.5);
    return {
      fps: Math.round(1000 / Math.max(1, this.smoothedFrameMs)),
      frameMs: Number(this.smoothedFrameMs.toFixed(1)),
      drawCalls: info.calls,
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
    if (this.composer) {
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);
    }
    if (this.lensPass) {
      this.lensPass.uniforms['uResolution'].value.set(w, h);
    }
    if (this.fxaaPass) {
      this.fxaaPass.uniforms['resolution'].value.set(1 / (w * pr), 1 / (h * pr));
    }
  };
}
