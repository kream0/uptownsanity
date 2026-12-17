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

      // Subtle horizontal anamorphic streak on super-bright HDR highlights (sun / headlights / sparks)
      vec2 pxStep = vec2(5.0 / uResolution.x, 0.0);
      vec3 hL = max(texture2D(tDiffuse, vUv - pxStep * 2.5).rgb - vec3(1.15), vec3(0.0));
      vec3 hR = max(texture2D(tDiffuse, vUv + pxStep * 2.5).rgb - vec3(1.15), vec3(0.0));
      col += (hL + hR) * vec3(0.18, 0.22, 0.34);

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
    elevation: 16,
    azimuth: -132,
    turbidity: 6.2,
    rayleigh: 2.4,
    mieCoefficient: 0.0065,
    mieDirectionalG: 0.86,
    kelvin: 3700,
    lux: 54000,
    sunIntensity: 4.3,
    hemiSky: 0x7ba8d6,
    hemiGround: 0x1d2128,
    hemiIntensity: 0.44,
    fogColor: 0xd9b38c,
    fogBaseDensity: 0.0014,
    tint: [1.05, 1.0, 0.93],
    emissiveIntensity: 0.35,
    starsOpacity: 0.0,
    sunVisible: true,
  },
  noon: {
    elevation: 52,
    azimuth: -148,
    turbidity: 3.0,
    rayleigh: 1.25,
    mieCoefficient: 0.004,
    mieDirectionalG: 0.78,
    kelvin: 5800,
    lux: 105000,
    sunIntensity: 4.1,
    hemiSky: 0x9bc8f5,
    hemiGround: 0x262b33,
    hemiIntensity: 0.54,
    fogColor: 0xb8cfe6,
    fogBaseDensity: 0.0011,
    tint: [1.0, 1.0, 1.01],
    emissiveIntensity: 0.06,
    starsOpacity: 0.0,
    sunVisible: true,
  },
  dusk: {
    elevation: 3.2,
    azimuth: -115,
    turbidity: 9.5,
    rayleigh: 3.4,
    mieCoefficient: 0.011,
    mieDirectionalG: 0.88,
    kelvin: 3100,
    lux: 9500,
    sunIntensity: 2.0,
    hemiSky: 0x4b5c8a,
    hemiGround: 0x2c242b,
    hemiIntensity: 0.56,
    fogColor: 0x7c6878,
    fogBaseDensity: 0.0026,
    tint: [1.03, 0.97, 1.02],
    emissiveIntensity: 1.45,
    starsOpacity: 0.45,
    sunVisible: true,
  },
  night: {
    elevation: -2.0,
    azimuth: -110,
    turbidity: 10,
    rayleigh: 0.5,
    mieCoefficient: 0.005,
    mieDirectionalG: 0.7,
    kelvin: 7800,
    lux: 180,
    sunIntensity: 0.85,
    hemiSky: 0x223352,
    hemiGround: 0x111419,
    hemiIntensity: 0.44,
    fogColor: 0x111927,
    fogBaseDensity: 0.0028,
    tint: [0.94, 0.98, 1.07],
    emissiveIntensity: 2.4,
    starsOpacity: 0.95,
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

  private composer: EffectComposer;
  private renderPass: RenderPass;
  private gtaoPass: GTAOPass;
  private bokehPass: BokehPass;
  private bloomPass: UnrealBloomPass;
  private lensPass: ShaderPass;
  private outputPass: OutputPass;
  private smaaPass: SMAAPass;
  private fxaaPass: ShaderPass;

  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private stars: THREE.Points;
  private rainMesh: THREE.LineSegments;
  private rainPositions: Float32Array;
  private rainEnabled = false;
  private adaptedExposure = 1.08;

  public settings: GraphicsSettings = {
    tod: 'golden',
    weather: 'clear',
    fogDensity: 28,
    toneMap: 'agx',
    exposure: 1.08,
    autoExposure: true,
    colorGrade: 'standard',
    bloom: true,
    gtao: false,
    dof: false,
    focalLengthMm: 28,
    lensFx: true,
    aaMode: 'smaa',
    shadows: 'high',
    giProbes: true,
    practicalLights: true,
    lensflare: true,
    renderScale: 1.0,
  };

  private smoothedFrameMs = 16.6;
  private onEnvironmentChangedCallbacks: Array<(emissiveMult: number, wetness: number) => void> = [];

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.info.autoReset = false;

    const gl = this.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    this.isSoftwareGPU = /swiftshader|llvmpipe|software|mesa offscreen|basic render/i.test(rendererStr);

    if (this.isSoftwareGPU) {
      this.settings.bloom = false;
      this.settings.lensFx = false;
      this.settings.aaMode = 'off';
      this.settings.shadows = 'off';
      this.settings.renderScale = 0.55;
    }

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * this.settings.renderScale);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = this.settings.exposure;
    this.renderer.shadowMap.enabled = !this.isSoftwareGPU;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xd8b493, 0.0017);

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

    // AAA LightingSystem: CSM + SH LightProbe GI + Reflection Probe + LTC Area Lights + Practical Lamps + Sun Lensflare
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

    // HDR EffectComposer Pipeline
    const width = window.innerWidth;
    const height = window.innerHeight;
    const hdrTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: 0,
    });
    this.composer = new EffectComposer(this.renderer, hdrTarget);

    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    this.gtaoPass = new GTAOPass(this.scene, this.camera, width, height);
    this.gtaoPass.output = GTAOPass.OUTPUT.Default;
    this.gtaoPass.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.5, thickness: 1.2, samples: 12 });
    this.gtaoPass.enabled = this.settings.gtao;
    this.composer.addPass(this.gtaoPass);

    this.bokehPass = new BokehPass(this.scene, this.camera, {
      focus: 10.5,
      aperture: 0.00018,
      maxblur: 0.007,
    });
    this.bokehPass.enabled = this.settings.dof;
    this.composer.addPass(this.bokehPass);

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.32,
      0.55,
      1.05
    );
    this.bloomPass.enabled = this.settings.bloom;
    this.composer.addPass(this.bloomPass);

    this.lensPass = new ShaderPass(CinematicLensShader);
    this.lensPass.uniforms['uResolution'].value.set(width, height);
    this.lensPass.enabled = this.settings.lensFx;
    this.composer.addPass(this.lensPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    this.smaaPass = new SMAAPass(width, height);
    this.smaaPass.enabled = this.settings.aaMode === 'smaa';
    this.composer.addPass(this.smaaPass);

    this.fxaaPass = new ShaderPass(FXAAShader);
    this.fxaaPass.uniforms['resolution'].value.set(1 / width, 1 / height);
    this.fxaaPass.enabled = this.settings.aaMode === 'fxaa';
    this.composer.addPass(this.fxaaPass);

    this.applySettings(this.settings);
    window.addEventListener('resize', this.handleResize);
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

    // Post-Processing Passes
    this.bloomPass.enabled = this.settings.bloom;
    this.gtaoPass.enabled = this.settings.gtao;
    this.bokehPass.enabled = this.settings.dof;
    this.lensPass.enabled = this.settings.lensFx || this.settings.colorGrade !== 'standard';
    this.smaaPass.enabled = this.settings.aaMode === 'smaa';
    this.fxaaPass.enabled = this.settings.aaMode === 'fxaa';

    const gradeMap: Record<ColorGradePreset, number> = {
      standard: 0,
      bullitt68: 1,
      caligold: 2,
      baynoir: 3,
    };
    this.lensPass.uniforms['uGradeMode'].value = gradeMap[this.settings.colorGrade];

    // Shadows (CSM)
    if (partial.shadows !== undefined && partial.shadows !== prevShadows) {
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
    this.lensPass.uniforms['uTint'].value.set(...preset.tint);

    this.rainEnabled = this.settings.weather === 'rain';
    this.rainMesh.visible = this.rainEnabled;

    if (!this.envRT || partial.tod !== undefined || prevTod !== this.settings.tod) {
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

  private rebuildEnvironmentIBL(): void {
    const tempScene = new THREE.Scene();
    const skyClone = new Sky();
    skyClone.scale.setScalar(400);
    const u = skyClone.material.uniforms;
    const srcU = this.sky.material.uniforms;
    u['turbidity'].value = srcU['turbidity'].value;
    u['rayleigh'].value = srcU['rayleigh'].value;
    u['mieCoefficient'].value = srcU['mieCoefficient'].value;
    u['mieDirectionalG'].value = srcU['mieDirectionalG'].value;
    u['sunPosition'].value.copy(srcU['sunPosition'].value);
    tempScene.add(skyClone);

    // Dark asphalt lower hemisphere (essential for realistic automotive horizon reflection lines!)
    const groundGeo = new THREE.CircleGeometry(380, 32);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshBasicMaterial({ color: 0x101318 });
    const groundDisc = new THREE.Mesh(groundGeo, groundMat);
    groundDisc.position.y = -2;
    tempScene.add(groundDisc);

    // Silhouetted San Francisco urban skyline ring along the horizon for crisp clearcoat reflections
    const buildingRingMat = new THREE.MeshBasicMaterial({
      color: this.settings.tod === 'night' ? 0x0b1018 : 0x202630,
    });
    const litWindowMat = new THREE.MeshBasicMaterial({ color: 0xffd28a });
    const disposables: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material }> = [
      { geometry: groundGeo, material: groundMat },
    ];
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2;
      const dist = 140;
      const bh = 22 + ((i * 37) % 52);
      const bw = 18 + ((i * 19) % 14);
      const bg = new THREE.BoxGeometry(bw, bh, 8);
      const bm = new THREE.Mesh(bg, buildingRingMat);
      bm.position.set(Math.cos(a) * dist, bh * 0.5 - 2, Math.sin(a) * dist);
      bm.lookAt(0, bh * 0.5 - 2, 0);
      tempScene.add(bm);
      disposables.push({ geometry: bg, material: buildingRingMat });

      if (i % 3 === 0) {
        const wg = new THREE.PlaneGeometry(bw * 0.5, bh * 0.35);
        const wm = new THREE.Mesh(wg, litWindowMat);
        wm.position.set(Math.cos(a) * (dist - 5), bh * 0.55, Math.sin(a) * (dist - 5));
        wm.lookAt(0, bh * 0.55, 0);
        tempScene.add(wm);
        disposables.push({ geometry: wg, material: litWindowMat });
      }
    }

    // Bright HDR solar specular hotspot so car paint & chrome catch crisp golden highlights!
    if (this.settings.tod !== 'night') {
      const sunDiskGeo = new THREE.SphereGeometry(22, 12, 12);
      const sunDiskMat = new THREE.MeshBasicMaterial({
        color: this.sunColor.clone().multiplyScalar(6.5),
      });
      const sunDisk = new THREE.Mesh(sunDiskGeo, sunDiskMat);
      sunDisk.position.copy(this.sunDirection).multiplyScalar(280);
      tempScene.add(sunDisk);
      disposables.push({ geometry: sunDiskGeo, material: sunDiskMat });
    }

    if (this.envRT) {
      this.envRT.dispose();
    }
    this.envRT = this.pmrem.fromScene(tempScene, 0.025);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = this.settings.tod === 'night' ? 0.65 : 1.15;

    skyClone.geometry.dispose();
    skyClone.material.dispose();
    for (const d of disposables) d.geometry.dispose();
    buildingRingMat.dispose();
    litWindowMat.dispose();
  }

  public updateFocusTarget(
    targetPos: THREE.Vector3,
    dt: number,
    speedNorm: number,
    impactAmount: number,
    heroCarRoot?: THREE.Object3D,
    bvhInShadow = false
  ): void {
    // Update CSM, Pooled Streetlamps, Lensflare, and periodic live Reflection/GI Probe
    this.lighting.update(
      dt,
      this.renderer,
      targetPos,
      this.sunDirection,
      heroCarRoot,
      !this.isSoftwareGPU
    );

    // Physical Auto-Exposure / Eye Adaptation (EV100) driven by live BVH Sun-Ray Occlusion Query!
    if (this.settings.autoExposure) {
      const targetExp = this.settings.exposure * (bvhInShadow ? 1.15 : 0.98);
      this.adaptedExposure = THREE.MathUtils.lerp(
        this.adaptedExposure,
        targetExp,
        Math.min(1, dt * 1.6)
      );
      this.renderer.toneMappingExposure = this.adaptedExposure;
    }

    // Update Bokeh Depth-of-Field physical focus distance to hero vehicle
    if (this.settings.dof) {
      const dist = this.camera.position.distanceTo(targetPos);
      const uniforms = this.bokehPass.uniforms as Record<string, { value: number }>;
      uniforms['focus'].value = THREE.MathUtils.clamp(dist, 3, 60);
    }

    // Update lens shader uniforms
    this.lensPass.uniforms['uSpeed'].value = THREE.MathUtils.lerp(
      this.lensPass.uniforms['uSpeed'].value,
      speedNorm,
      Math.min(1, dt * 8)
    );
    this.lensPass.uniforms['uImpact'].value = impactAmount;
    this.lensPass.uniforms['uTime'].value += dt;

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
      this.settings.bloom ||
      this.settings.gtao ||
      this.settings.dof ||
      this.settings.lensFx ||
      this.settings.colorGrade !== 'standard' ||
      this.settings.aaMode !== 'off';

    if (usePost) {
      this.composer.render();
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

    const pr = Math.min(window.devicePixelRatio, 2) * scale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);

    this.lensPass.uniforms['uResolution'].value.set(w, h);
    this.fxaaPass.uniforms['resolution'].value.set(1 / (w * pr), 1 / (h * pr));
  };
}
