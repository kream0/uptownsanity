import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export type TimeOfDay = 'golden' | 'noon' | 'dusk' | 'night';
export type WeatherMode = 'clear' | 'foggy' | 'rain';
export type ToneMapMode = 'agx' | 'aces' | 'reinhard';
export type ShadowQuality = 'high' | 'med' | 'off';

export interface GraphicsSettings {
  tod: TimeOfDay;
  weather: WeatherMode;
  fogDensity: number; // 0..100
  toneMap: ToneMapMode;
  exposure: number; // 0.6..1.6
  bloom: boolean;
  gtao: boolean;
  lensFx: boolean;
  smaa: boolean;
  shadows: ShadowQuality;
  renderScale: number; // 0.7..1.0
}

export interface FrameStats {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
}

const CinematicLensShader = {
  uniforms: {
    tDiffuse: { value: null },
    uSpeed: { value: 0.0 },
    uImpact: { value: 0.0 },
    uTime: { value: 0.0 },
    uVignette: { value: 0.34 },
    uGrain: { value: 0.032 },
    uTint: { value: new THREE.Vector3(1.02, 1.0, 0.96) },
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
    uniform float uSpeed;
    uniform float uImpact;
    uniform float uTime;
    uniform float uVignette;
    uniform float uGrain;
    uniform vec3 uTint;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 center = vec2(0.5, 0.48);
      vec2 dir = vUv - center;
      float dist = length(dir);

      // Speed-reactive radial motion blur (edges streak at high speed)
      float blurAmt = clamp(uSpeed * 0.011, 0.0, 0.014) * smoothstep(0.18, 0.85, dist);
      vec3 col = texture2D(tDiffuse, vUv).rgb;
      if (blurAmt > 0.0005) {
        vec3 acc = col * 0.40;
        acc += texture2D(tDiffuse, vUv - dir * blurAmt * 0.45).rgb * 0.25;
        acc += texture2D(tDiffuse, vUv - dir * blurAmt * 0.90).rgb * 0.20;
        acc += texture2D(tDiffuse, vUv - dir * blurAmt * 1.40).rgb * 0.15;
        col = acc;
      }

      // Subtle Chromatic Aberration (amplified on speed & collision impact)
      float ca = (0.0009 + uSpeed * 0.0018 + uImpact * 0.008) * smoothstep(0.25, 0.9, dist);
      if (ca > 0.0003) {
        float r = texture2D(tDiffuse, vUv + dir * ca).r;
        float b = texture2D(tDiffuse, vUv - dir * ca).b;
        col.r = mix(col.r, r, 0.65);
        col.b = mix(col.b, b, 0.65);
      }

      // White balance / color grading tint
      col *= uTint;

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
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogColor: number;
  fogBaseDensity: number;
  tint: [number, number, number];
  emissiveIntensity: number;
  starsOpacity: number;
}

const TOD_PRESETS: Record<TimeOfDay, TodConfig> = {
  golden: {
    elevation: 13,
    azimuth: -125,
    turbidity: 6.5,
    rayleigh: 2.3,
    mieCoefficient: 0.006,
    mieDirectionalG: 0.84,
    sunColor: 0xffc88a,
    sunIntensity: 3.4,
    hemiSky: 0x87b4e0,
    hemiGround: 0x5c4b3c,
    hemiIntensity: 0.72,
    fogColor: 0xd8b493,
    fogBaseDensity: 0.0018,
    tint: [1.04, 1.0, 0.94],
    emissiveIntensity: 0.35,
    starsOpacity: 0.0,
  },
  noon: {
    elevation: 54,
    azimuth: -155,
    turbidity: 3.2,
    rayleigh: 1.25,
    mieCoefficient: 0.004,
    mieDirectionalG: 0.78,
    sunColor: 0xfff6e8,
    sunIntensity: 3.8,
    hemiSky: 0xaad4ff,
    hemiGround: 0x5f6368,
    hemiIntensity: 0.85,
    fogColor: 0xb8cfe6,
    fogBaseDensity: 0.0012,
    tint: [1.0, 1.0, 1.01],
    emissiveIntensity: 0.05,
    starsOpacity: 0.0,
  },
  dusk: {
    elevation: 3.2,
    azimuth: -115,
    turbidity: 9.5,
    rayleigh: 3.4,
    mieCoefficient: 0.011,
    mieDirectionalG: 0.88,
    sunColor: 0xff8552,
    sunIntensity: 2.1,
    hemiSky: 0x4b5c8a,
    hemiGround: 0x2c242b,
    hemiIntensity: 0.55,
    fogColor: 0x7c6878,
    fogBaseDensity: 0.0028,
    tint: [1.03, 0.97, 1.02],
    emissiveIntensity: 1.35,
    starsOpacity: 0.45,
  },
  night: {
    elevation: -2.0,
    azimuth: -110,
    turbidity: 10,
    rayleigh: 0.5,
    mieCoefficient: 0.005,
    mieDirectionalG: 0.7,
    sunColor: 0x8cb4f5,
    sunIntensity: 0.85,
    hemiSky: 0x223352,
    hemiGround: 0x111419,
    hemiIntensity: 0.42,
    fogColor: 0x111927,
    fogBaseDensity: 0.0029,
    tint: [0.94, 0.98, 1.07],
    emissiveIntensity: 2.2,
    starsOpacity: 0.95,
  },
};

export class RenderPipeline {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly sky: Sky;
  public readonly sunDirection = new THREE.Vector3();

  private composer: EffectComposer;
  private renderPass: RenderPass;
  private gtaoPass: GTAOPass;
  private bloomPass: UnrealBloomPass;
  private lensPass: ShaderPass;
  private outputPass: OutputPass;
  private smaaPass: SMAAPass;

  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private stars: THREE.Points;
  private rainMesh: THREE.LineSegments;
  private rainPositions: Float32Array;
  private rainEnabled = false;

  public settings: GraphicsSettings = {
    tod: 'golden',
    weather: 'clear',
    fogDensity: 28,
    toneMap: 'agx',
    exposure: 1.08,
    bloom: true,
    gtao: false,
    lensFx: true,
    smaa: true,
    shadows: 'high',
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

    // Detect software WebGL rasterizers (e.g. SwiftShader / llvmpipe) to use responsive Render Graph defaults
    const gl = this.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    if (/swiftshader|llvmpipe|software|mesa offscreen|basic render/i.test(rendererStr)) {
      this.settings.bloom = false;
      this.settings.lensFx = false;
      this.settings.smaa = false;
      this.settings.shadows = 'med';
      this.settings.renderScale = 0.7;
    }

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * this.settings.renderScale);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = this.settings.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xd8b493, 0.0018);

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

    // Sky Light / Spherical Harmonics Hemisphere Fill
    this.hemiLight = new THREE.HemisphereLight(0x87b4e0, 0x5c4b3c, 0.72);
    this.scene.add(this.hemiLight);

    // Primary Shadow-Casting Sun / Moon Light
    this.sunLight = new THREE.DirectionalLight(0xffc88a, 3.4);
    this.sunLight.castShadow = this.settings.shadows !== 'off';
    const initShadowSize = this.settings.shadows === 'high' ? 2048 : 1024;
    this.sunLight.shadow.mapSize.set(initShadowSize, initShadowSize);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 420;
    const d = 115;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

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

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.34,
      0.55,
      1.05
    );
    this.bloomPass.enabled = this.settings.bloom;
    this.composer.addPass(this.bloomPass);

    this.lensPass = new ShaderPass(CinematicLensShader);
    this.lensPass.enabled = this.settings.lensFx;
    this.composer.addPass(this.lensPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    this.smaaPass = new SMAAPass(width, height);
    this.smaaPass.enabled = this.settings.smaa;
    this.composer.addPass(this.smaaPass);

    this.applySettings(this.settings);
    window.addEventListener('resize', this.handleResize);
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
    this.renderer.toneMappingExposure = this.settings.exposure;

    // Passes
    this.bloomPass.enabled = this.settings.bloom;
    this.gtaoPass.enabled = this.settings.gtao;
    this.lensPass.enabled = this.settings.lensFx;
    this.smaaPass.enabled = this.settings.smaa;

    // Shadows
    if (partial.shadows && partial.shadows !== prevShadows) {
      if (this.settings.shadows === 'off') {
        this.sunLight.castShadow = false;
      } else {
        this.sunLight.castShadow = true;
        const size = this.settings.shadows === 'high' ? 2048 : 1024;
        this.sunLight.shadow.mapSize.set(size, size);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
      }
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

    // At night, position moon high in sky for moonlight shadows
    if (this.settings.tod === 'night') {
      this.sunDirection.set(-0.4, 0.72, -0.56).normalize();
    }

    this.sunLight.color.setHex(preset.sunColor);
    const weatherSunMult =
      this.settings.weather === 'rain' ? 0.55 : this.settings.weather === 'foggy' ? 0.75 : 1.0;
    this.sunLight.intensity = preset.sunIntensity * weatherSunMult;

    this.hemiLight.color.setHex(preset.hemiSky);
    this.hemiLight.groundColor.setHex(preset.hemiGround);
    this.hemiLight.intensity = preset.hemiIntensity;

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

    // Stars & Lens tint
    (this.stars.material as THREE.PointsMaterial).opacity = preset.starsOpacity;
    this.lensPass.uniforms['uTint'].value.set(...preset.tint);

    // Rain visibility & road wetness
    this.rainEnabled = this.settings.weather === 'rain';
    this.rainMesh.visible = this.rainEnabled;

    // Regenerate PMREM HDRI IBL environment when TOD changes or first initialized
    if (!this.envRT || partial.tod !== undefined || prevTod !== this.settings.tod) {
      this.rebuildEnvironmentIBL();
    }

    if (partial.renderScale !== undefined && partial.renderScale !== prevScale) {
      this.handleResize();
    }

    const wetness = this.settings.weather === 'rain' ? 1.0 : this.settings.weather === 'foggy' ? 0.25 : 0.0;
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

    if (this.envRT) {
      this.envRT.dispose();
    }
    this.envRT = this.pmrem.fromScene(tempScene, 0.04);
    this.scene.environment = this.envRT.texture;
    skyClone.geometry.dispose();
    skyClone.material.dispose();
  }

  public updateFocusTarget(targetPos: THREE.Vector3, dt: number, speedNorm: number, impactAmount: number): void {
    // Snap shadow frustum center to 2m world grid to eliminate shadow edge shimmer
    const snap = 2.0;
    const sx = Math.round(targetPos.x / snap) * snap;
    const sy = Math.round(targetPos.y / snap) * snap;
    const sz = Math.round(targetPos.z / snap) * snap;

    this.sunLight.target.position.set(sx, sy, sz);
    this.sunLight.position.set(
      sx + this.sunDirection.x * 165,
      sy + Math.max(this.sunDirection.y, 0.22) * 165,
      sz + this.sunDirection.z * 165
    );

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
      this.settings.bloom || this.settings.gtao || this.settings.lensFx || this.settings.smaa;
    if (usePost) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    const info = this.renderer.info.render;
    return {
      fps: Math.round(1000 / Math.max(1, this.smoothedFrameMs)),
      frameMs: Number(this.smoothedFrameMs.toFixed(1)),
      drawCalls: info.calls,
      triangles: info.triangles,
    };
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const scale = this.settings.renderScale;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    const pr = Math.min(window.devicePixelRatio, 2) * scale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
  };
}
