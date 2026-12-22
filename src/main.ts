import './styles/main.css';
import * as THREE from 'three';
import {
  FrameStats,
  GraphicsSettings,
  QualityTier,
  RenderPipeline,
  RendererBackend,
  TIER_SPECS,
} from './engine/RenderPipeline';
import {
  getBootAssetProgress,
  setTextureAnisotropy,
  whenBootAssetsReady,
} from './engine/RealAssetLoader';
import { AudioEngine, MusicCue } from './engine/AudioEngine';
import { WeatherShaderUniforms, enhanceRoadMaterialWithWeather } from './engine/WeatherMaterials';
import { BVHPathTracer } from './engine/BVHPathTracer';
import { CityBuildResult, buildSanFranciscoCityAsync } from './world/CityBuilder';
import { BayWater } from './world/Water';
import { VolumetricAtmosphere } from './world/VolumetricAtmosphere';
import { SanFranciscoLandmarks } from './world/SanFranciscoLandmarks';
import { DestructiblePropsManager } from './world/Props';
import { PedestrianManager } from './world/Pedestrians';
import { BLOCK_STRIDE, getDistrictName, getSurfaceHeight } from './world/Terrain';
import { VehiclePresetId, buildVehicleMesh } from './gameplay/CarBuilder';
import { Vehicle, VehicleInput, resolveVehicleCollision } from './gameplay/VehiclePhysics';
import { TargetChaseAI, TrafficCarAI } from './gameplay/TrafficAndTargetAI';
import {
  BLITZ_ROUTE,
  CheckpointBeacon,
  GameModeId,
  HEAT_SAFE_ZONE,
  PolicePursuitAI,
} from './gameplay/GameModes';
import { ParticleSystem } from './vfx/ParticleSystem';
import { CameraMode, GameFeelRig } from './vfx/GameFeel';
import { Minimap } from './ui/Minimap';
import { HUDController, MissionConfig } from './ui/HUDController';
import { TouchControls } from './ui/TouchControls';

type GameState = 'menu' | 'countdown' | 'playing' | 'cruise' | 'paused' | 'ended';
type QAShotId = 'showroom' | 'chase' | 'intersection' | 'dusk_rain' | 'skyline';

interface QAStats {
  backend: RendererBackend;
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  meanLuminance: number;
  pctClipped98: number;
  qualityTier: QualityTier;
  gpuName: string;
  dpr: number;
  bootMs: number;
}

interface UptownQABridge {
  isReady: () => boolean;
  getStats: () => QAStats;
  setShot: (shot: QAShotId) => QAStats;
  clearShot: () => void;
  applySettings: (partial: Partial<GraphicsSettings>) => void;
  setMobileUI: (forced: boolean | null) => void;
}

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

class UptownSanityGame {
  private pipeline: RenderPipeline;
  private audio = new AudioEngine();
  private water!: BayWater;
  private atmosphere!: VolumetricAtmosphere;
  private landmarks!: SanFranciscoLandmarks;
  private props!: DestructiblePropsManager;
  private pedestrians!: PedestrianManager;
  private particles!: ParticleSystem;
  private gameFeel = new GameFeelRig();
  private beacon = new CheckpointBeacon();
  private minimap: Minimap;
  private hud: HUDController;
  private touchControls: TouchControls;
  private qaMobileForced: boolean | null = null;
  private readonly tmpInput: VehicleInput = {
    throttle: 0,
    steer: 0,
    brake: false,
    handbrake: false,
    nitro: false,
  };

  private city!: CityBuildResult;
  private bvh!: BVHPathTracer;
  private photoOverlayEl = document.getElementById('photo-overlay')!;
  private rtCanvasEl = document.getElementById('rt-preview-canvas') as HTMLCanvasElement;
  private photoBvhInfoEl = document.getElementById('photo-bvh-info')!;
  private bootLoaderEl = document.getElementById('boot-loader');
  private bootFillEl = document.getElementById('boot-progress-fill');
  private bootPctEl = document.getElementById('boot-progress-pct');
  private bootStageEl = document.getElementById('boot-stage');
  private bootHwBadgeEl = document.getElementById('boot-hw-badge');
  private prePhotoState: GameState = 'playing';

  private wetness = 0;
  private weatherUniforms: WeatherShaderUniforms = {
    uTime: { value: 0 },
    uWetness: { value: 0 },
    uCloudShadowStrength: { value: 0.14 },
  };

  private player!: Vehicle;
  private target!: Vehicle;
  private targetAI = new TargetChaseAI();
  private cops: Array<{ vehicle: Vehicle; ai: PolicePursuitAI }> = [];
  private traffic: Array<{ vehicle: Vehicle; ai: TrafficCarAI }> = [];

  private state: GameState = 'menu';
  private activeMode: GameModeId = 'bonnie';
  private activeConfig: MissionConfig = {
    mode: 'bonnie',
    vehicle: 'mustang',
    difficulty: 'amateur',
    tod: 'golden',
  };

  private blitzIndex = 0;
  private countdownTimer = 0;
  private lastCountdownStep = 4;
  private remainingTime = 95;
  private elapsedTime = 0;
  private totalHits = 0;
  private peakImpactMph = 0;
  private midCueTriggered = false;
  private lowCueTriggered = false;
  private lowTimeCueTriggered = false;

  // Stunt Big-Air jump tracker
  private airStartPos = new THREE.Vector3();
  private wasGrounded = true;
  private airTime = 0;

  private keys = new Set<string>();
  private timer = new THREE.Timer();
  private simClock = 0;
  private smokeAccum = 0;
  private skidAccum = 0;
  private frameCount = 0;

  // Boot & Closed-Loop 60+ FPS Auto-Governor state
  private bootComplete = false;
  private bootMs = 0;
  private governorRung = 2;
  private governorBaseRung = 2;
  private govWindowMs = 0;
  private govWindowFrames = 0;
  private govLowStreak = 0;
  private govFastStreak = 0;
  private govLastAdjustMs = 0;

  // Reusable scratch vectors (zero per-frame allocations inside stepSimulation/loop!)
  private readonly tmpSunQuery = new THREE.Vector3();
  private readonly tmpObjPos = new THREE.Vector3();
  private readonly tmpRearL = new THREE.Vector3();
  private readonly tmpRearR = new THREE.Vector3();
  private readonly tmpBackDir = new THREE.Vector3();
  private readonly tmpExhaust = new THREE.Vector3();
  private readonly tmpHoodPos = new THREE.Vector3();
  private readonly tmpSparkPos = new THREE.Vector3();
  private readonly tmpToCop = new THREE.Vector3();
  private readonly tmpRelVel = new THREE.Vector3();

  // Deterministic QA camera lock & telemetry state
  private qaCameraLock: {
    pos: THREE.Vector3;
    lookAt: THREE.Vector3;
    fov: number;
  } | null = null;
  private pendingQAShot: QAShotId | null = null;
  private lastStats: FrameStats = {
    fps: 0,
    frameMs: 0,
    drawCalls: 0,
    triangles: 0,
    kelvin: 3800,
    lux: 52000,
    ev100: 14.3,
  };

  constructor() {
    this.timer.connect(document);

    const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.pipeline = new RenderPipeline(canvas);
    this.minimap = new Minimap(document.getElementById('minimap-canvas') as HTMLCanvasElement);

    // Wire HUD & controls immediately (zero blocking world creation in constructor!)
    this.hud = new HUDController({
      onStartMission: (cfg) => this.startMission(cfg),
      onStartCruise: (cfg) => this.startMission({ ...cfg, mode: 'cruise' }),
      onRetry: () => this.startMission(this.activeConfig),
      onBackMenu: () => this.returnToMenu(),
      onPreviewVehicle: (preset) => {
        if (!this.bootComplete) return;
        this.spawnPlayer(preset);
        this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
        this.syncQAShowroomCamera(preset);
      },
      onGraphicsChange: (partial) => {
        this.pipeline.applySettings(partial);
        this.hud.syncGraphicsControls(this.pipeline.settings, this.pipeline.activeTier);
        if (partial.qualityPreset === 'auto') {
          this.syncGovernorFromTier(this.pipeline.activeTier);
        }
      },
      onCameraChange: (mode) => {
        this.gameFeel.mode = mode;
      },
      onToggleAudio: () => {
        this.audio.unlock();
        this.audio.setMuted(!this.audio.muted);
        return this.audio.muted;
      },
      onToggleMusic: () => {
        this.audio.unlock();
        this.audio.musicEnabled = !this.audio.musicEnabled;
        return this.audio.musicEnabled;
      },
      onOpenPhotoMode: () => this.togglePhotoMode(),
    });

    const gameRoot = document.getElementById('game-root')!;
    this.touchControls = new TouchControls(gameRoot, {
      onCam: () => this.cycleCamera(),
      onHorn: () => this.triggerHorn(),
      onReset: () => this.resetCarPosition(),
      onPause: () => this.togglePause(),
      onFirstTouch: () => this.audio.unlock(),
    });

    this.bindPhotoModeUI();
    this.bindKeyboard();
    this.installQABridge();

    (window as unknown as { __UPTOWN_PERF__: Record<string, number | boolean | string> }).__UPTOWN_PERF__ = {
      isSoftwareGPU: this.pipeline.isSoftwareGPU,
      backend: this.pipeline.backend,
      qualityTier: this.pipeline.activeTier,
      gpuName: this.pipeline.hardwareProfile.gpuName,
      lastRenderMs: 0,
      drawCalls: 0,
      triangles: 0,
      startMissionMs: 0,
    };

    window.addEventListener('beforeunload', this.handleUnload);
  }

  private syncTouchControls(): void {
    const photoHidden = this.photoOverlayEl.classList.contains('hidden');
    const liveDriving =
      this.bootComplete &&
      photoHidden &&
      (this.state === 'playing' || this.state === 'cruise' || this.state === 'countdown');
    const qaMobilePreview =
      this.bootComplete &&
      photoHidden &&
      this.qaMobileForced === true &&
      this.state !== 'menu' &&
      this.state !== 'ended';
    const active = liveDriving || qaMobilePreview;

    this.touchControls.setDrivingActive(active);
    if (!active) {
      this.touchControls.resetInputs();
    }
    const visibleNow = active && this.touchControls.isEnabled();
    document.body.classList.toggle('mobile-controls-active', visibleNow);
  }

  private syncQAShowroomCamera(preset: VehiclePresetId): void {
    if (this.state !== 'menu' || !this.qaCameraLock) return;
    const isBus = preset === 'bus';
    const baseAngle = this.player.yaw + (isBus ? 0.68 : 0.58);
    const rad = isBus ? 11.4 : 5.75;
    const rightX = Math.cos(baseAngle);
    const rightZ = -Math.sin(baseAngle);
    const sideOffset = isBus ? 1.55 : 0.92;
    this.qaCameraLock.pos.set(
      this.player.pos.x + Math.sin(baseAngle) * rad,
      this.player.pos.y + (isBus ? 2.45 : 1.24),
      this.player.pos.z + Math.cos(baseAngle) * rad
    );
    this.qaCameraLock.lookAt.set(
      this.player.pos.x - rightX * sideOffset,
      this.player.pos.y + (isBus ? 1.55 : 0.72),
      this.player.pos.z - rightZ * sideOffset
    );
    this.qaCameraLock.fov = isBus ? 38 : 35;
  }

  private setBootProgress(pct: number, stage: string, hwBadge?: string): void {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (this.bootFillEl) this.bootFillEl.style.width = `${clamped}%`;
    if (this.bootPctEl) this.bootPctEl.textContent = `${clamped}%`;
    if (this.bootStageEl) this.bootStageEl.textContent = stage;
    if (hwBadge && this.bootHwBadgeEl) this.bootHwBadgeEl.textContent = hwBadge;
  }

  private syncGovernorFromTier(tier: QualityTier): void {
    const rung = tier === 'ultra' ? 0 : tier === 'high' ? 2 : tier === 'medium' ? 4 : 5;
    this.governorRung = rung;
    this.governorBaseRung = rung;
    this.govWindowMs = 0;
    this.govWindowFrames = 0;
    this.govLowStreak = 0;
    this.govFastStreak = 0;
  }

  private applyWorldDetailForTier(tier: QualityTier): void {
    const spec = TIER_SPECS[tier];
    setTextureAnisotropy(spec.anisotropy);
    if (this.city) {
      this.city.setDetailTier(tier);
    }
    if (this.pedestrians) {
      this.pedestrians.setDetailTier(tier);
    }
    if (this.atmosphere) {
      const wantAtmo = spec.atmosphere && !this.pipeline.isSoftwareGPU;
      if (wantAtmo && !this.atmosphere.group.parent) {
        this.pipeline.scene.add(this.atmosphere.group);
      } else if (!wantAtmo && this.atmosphere.group.parent) {
        this.pipeline.scene.remove(this.atmosphere.group);
      }
      this.atmosphere.group.visible = wantAtmo;
    }
  }

  public async start(): Promise<void> {
    const bootT0 = performance.now();
    this.setBootProgress(6, 'INITIALIZING WEBGPU ENGINE...');
    await nextFrame();

    // 1. Initialize WebGPURenderer (auto WebGL2 fallback) + refine hardware tier
    await this.pipeline.init();
    const hw = this.pipeline.hardwareProfile;
    const shortGpu = hw.gpuName.length > 26 ? `${hw.gpuName.slice(0, 26)}…` : hw.gpuName;
    const hwBadge = `${this.pipeline.backend.toUpperCase()} · ${shortGpu} · ${this.pipeline.activeTier.toUpperCase()}`;
    this.setBootProgress(15, 'BUILDING SAN FRANCISCO STREETS...', hwBadge);
    setTextureAnisotropy(TIER_SPECS[this.pipeline.activeTier].anisotropy);
    this.syncGovernorFromTier(this.pipeline.activeTier);

    const perfObj = (window as unknown as { __UPTOWN_PERF__?: Record<string, number | boolean | string> }).__UPTOWN_PERF__;
    if (perfObj) {
      perfObj.backend = this.pipeline.backend;
      perfObj.qualityTier = this.pipeline.activeTier;
      perfObj.gpuName = hw.gpuName;
    }
    await nextFrame();

    // 2. Non-blocking chunked city build (yields between roads, buildings, trees/lamps & street props)
    this.city = await buildSanFranciscoCityAsync((pct, label) => {
      this.setBootProgress(15 + pct * 0.35, label.toUpperCase());
    });
    this.pipeline.scene.add(this.city.group);
    for (const roadMat of this.city.roadMaterials) {
      enhanceRoadMaterialWithWeather(roadMat, this.weatherUniforms);
    }

    // 3. Assemble Bay Water, Atmosphere, Landmarks, Props, Pedestrians & Particles (chunked yields!)
    this.setBootProgress(54, 'ASSEMBLING BAY WATER & LANDMARKS...');
    await nextFrame();
    this.water = new BayWater();
    this.atmosphere = new VolumetricAtmosphere();
    this.landmarks = new SanFranciscoLandmarks(this.city.colliderGrid);
    this.pipeline.scene.add(this.water.mesh);
    this.pipeline.scene.add(this.landmarks.group);

    await nextFrame();
    this.props = new DestructiblePropsManager(this.city.breakawayGroups);
    this.pedestrians = new PedestrianManager();
    this.particles = new ParticleSystem();
    this.pipeline.scene.add(this.props.group);
    this.pipeline.scene.add(this.pedestrians.group);
    this.pipeline.scene.add(this.particles.group);
    this.pipeline.scene.add(this.beacon.group);
    this.pipeline.scene.add(this.gameFeel.compassArrow);

    // Connect Stunt Director VO live subtitles to the Broadcast Radio banner
    this.audio.setDirectorSubtitleHandler((subtitle, durationMs) => {
      this.hud.showRadio(subtitle, durationMs);
    });

    // Sync world detail & texture anisotropy whenever quality tier changes
    this.pipeline.onTierChange((tier) => {
      this.applyWorldDetailForTier(tier);
      this.hud.syncGraphicsControls(this.pipeline.settings, tier);
      if (perfObj) perfObj.qualityTier = tier;
    });
    this.applyWorldDetailForTier(this.pipeline.activeTier);

    // Sync city emissive windows, streetlamps, neon signs, and wet road roughness when lighting/weather changes
    this.pipeline.onEnvironmentChange((emissiveMult, wetness) => {
      this.wetness = wetness;
      this.weatherUniforms.uWetness.value = wetness;
      this.weatherUniforms.uCloudShadowStrength.value =
        this.pipeline.settings.tod === 'night' ? 0.0 : wetness > 0.5 ? 0.24 : 0.14;
      for (const m of this.city.emissiveMaterials) {
        m.emissiveIntensity = Math.min(1.15, emissiveMult);
      }
      for (const m of this.city.streetLampMaterials) {
        m.emissiveIntensity = Math.min(1.65, Math.max(0.35, emissiveMult * 1.15));
      }
      for (const m of this.landmarks.emissiveMaterials) {
        m.emissiveIntensity = Math.min(1.25, Math.max(0.45, emissiveMult * 0.9));
      }
      for (const m of this.city.roadMaterials) {
        // Asphalt and rainwater are dielectrics — never turn wet roads metallic!
        // Keep base roughness matte-satin while WeatherMaterials puddle TSL drops puddle roughness to mirror gloss.
        m.roughness = THREE.MathUtils.lerp(0.86, 0.48, wetness);
        m.metalness = THREE.MathUtils.lerp(0.04, 0.05, wetness);
      }
      const spot = this.player?.visual.headlightSpot;
      if (spot && this.player) {
        const wantSpot = emissiveMult > 0.75 && !this.pipeline.isSoftwareGPU;
        if (wantSpot && !spot.parent) {
          this.player.visual.bodyGroup.add(spot);
          this.player.visual.bodyGroup.add(spot.target);
        } else if (!wantSpot && spot.parent) {
          this.player.visual.bodyGroup.remove(spot);
          this.player.visual.bodyGroup.remove(spot.target);
        }
        if (wantSpot) {
          spot.color.setHex(0xffe6b8);
          spot.distance = 55;
          spot.angle = 0.62;
          spot.penumbra = 0.52;
          spot.decay = 1.45;
          spot.intensity = this.pipeline.settings.tod === 'night' ? 42 : 34;
        } else {
          spot.intensity = 0;
        }
      }
    });

    // 4. Build spatial BVH & spawn hero/rival/police/traffic vehicles (yielding between steps)
    this.setBootProgress(62, 'INDEXING SPATIAL BVH...');
    await nextFrame();
    this.bvh = new BVHPathTracer(this.city.colliders);

    this.setBootProgress(68, 'SPAWNING 1968 SF FLEET...');
    await nextFrame();
    this.spawnPlayer('mustang');
    this.spawnTarget();
    this.spawnPolice();
    this.spawnTraffic();

    // Apply current atmosphere/environment callbacks once all city/vehicle materials are attached
    this.pipeline.applySettings({
      tod: this.pipeline.settings.tod,
      weather: this.pipeline.settings.weather,
    });
    this.hud.syncGraphicsControls(this.pipeline.settings, this.pipeline.activeTier);

    // 5. Wait for initial HDRI + core boot GLBs/textures with smooth progress polling (6s cap)
    this.setBootProgress(72, 'STREAMING PBR MODELS & HDRI SKY...');
    let assetsDone = false;
    const assetGate = Promise.all([
      this.pipeline.waitForInitialHDRI(3500),
      whenBootAssetsReady(6000),
    ]).finally(() => {
      assetsDone = true;
    });
    while (!assetsDone) {
      const p = getBootAssetProgress();
      const stagePct = 72 + p.ratio * 16;
      const countText = p.total > 0 ? ` (${p.loaded}/${p.total})` : '';
      this.setBootProgress(stagePct, `STREAMING PBR MODELS & HDRI SKY${countText}...`);
      await nextFrame();
    }
    await assetGate;

    // 6. Position Showroom camera & pre-warm WebGPU/WebGL2 shaders behind #boot-loader
    this.setBootProgress(92, 'PRE-WARMING SHADERS & PIPELINE...');
    this.returnToMenu(false);
    this.stepSimulation(0);
    this.gameFeel.updateCamera(0.016, this.player, null, this.pipeline.camera, true);
    await nextFrame();
    await this.pipeline.prewarmShaders();

    // 7. Reveal Showroom & smoothly cross-fade out #boot-loader (350ms)
    this.bootMs = Math.round(performance.now() - bootT0);
    this.setBootProgress(100, `READY · ${this.bootMs}MS`);

    if (this.pendingQAShot) {
      const shot = this.pendingQAShot;
      this.pendingQAShot = null;
      this.setQAShot(shot);
    } else {
      this.hud.showMenu();
    }

    if (this.bootLoaderEl) {
      this.bootLoaderEl.classList.add('fade-out');
      await new Promise<void>((resolve) => window.setTimeout(resolve, 360));
      this.bootLoaderEl.classList.add('hidden');
    }

    this.bootComplete = true;
    this.timer.reset();
    this.loop();
  }

  private handleUnload = (): void => {
    window.removeEventListener('beforeunload', this.handleUnload);
    this.touchControls.dispose();
    this.timer.dispose();
    this.pipeline.dispose();
  };

  private spawnPlayer(preset: VehiclePresetId): void {
    if (this.player) {
      this.pipeline.scene.remove(this.player.visual.root);
    }
    const visual = buildVehicleMesh(preset, undefined, true);
    this.pipeline.lighting.setupMaterialForCSM(visual.paintMaterial);
    this.player = new Vehicle(preset, visual);
    this.pipeline.scene.add(visual.root);

    this.audio.setVehicleProfile(
      preset === 'bus' ? 'bus' : preset === 'panoz' ? 'supercar' : 'muscle'
    );

    const isDark =
      this.pipeline.settings.tod === 'dusk' || this.pipeline.settings.tod === 'night';
    if (visual.headlightSpot) {
      const wantSpot = isDark && !this.pipeline.isSoftwareGPU;
      if (!wantSpot && visual.headlightSpot.parent) {
        visual.bodyGroup.remove(visual.headlightSpot);
        visual.bodyGroup.remove(visual.headlightSpot.target);
      } else if (wantSpot) {
        if (!visual.headlightSpot.parent) {
          visual.bodyGroup.add(visual.headlightSpot);
          visual.bodyGroup.add(visual.headlightSpot.target);
        }
        visual.headlightSpot.color.setHex(0xffe6b8);
        visual.headlightSpot.distance = 55;
        visual.headlightSpot.angle = 0.62;
        visual.headlightSpot.penumbra = 0.52;
        visual.headlightSpot.decay = 1.45;
      }
      visual.headlightSpot.intensity = wantSpot
        ? this.pipeline.settings.tod === 'night'
          ? 42
          : 34
        : 0;
    }
  }

  private spawnTarget(): void {
    const visual = buildVehicleMesh('target', 0xd62828, false);
    this.pipeline.lighting.setupMaterialForCSM(visual.paintMaterial);
    this.target = new Vehicle('target', visual);
    this.pipeline.scene.add(visual.root);
  }

  private spawnPolice(): void {
    for (let i = 0; i < 2; i++) {
      const visual = buildVehicleMesh('interceptor', undefined, false);
      this.pipeline.lighting.setupMaterialForCSM(visual.paintMaterial);
      const v = new Vehicle('interceptor', visual);
      visual.root.visible = false;
      this.pipeline.scene.add(visual.root);
      this.cops.push({ vehicle: v, ai: new PolicePursuitAI() });
    }
  }

  private spawnTraffic(): void {
    const colors = [0xeab308, 0x3b82f6, 0x94a3b8, 0x10b981, 0xf8fafc, 0xeab308, 0x64748b, 0x0ea5e9];
    const spawns: Array<[number, number, number, number]> = [
      [-2, -2, -1, -2],
      [1, -2, 1, -1],
      [-1, 0, -1, 1],
      [0, 2, 1, 2],
      [3, -1, 3, 0],
      [-2, 1, -2, 0],
      [2, 2, 1, 2],
      [0, -1, -1, -1],
    ];
    spawns.forEach(([sx, sz, nx, nz], i) => {
      const vis = buildVehicleMesh('traffic', colors[i % colors.length], false);
      const v = new Vehicle('traffic', vis);
      const yaw = Math.atan2(nx - sx, nz - sz);
      v.reset(sx * BLOCK_STRIDE, sz * BLOCK_STRIDE, yaw);
      this.pipeline.scene.add(vis.root);
      this.traffic.push({
        vehicle: v,
        ai: new TrafficCarAI(sx, sz, nx, nz, 12 + (i % 4) * 2.2),
      });
    });
  }

  private returnToMenu(revealUI = true): void {
    this.qaCameraLock = null;
    this.state = 'menu';
    if (revealUI) {
      this.hud.showMenu();
    }
    this.hud.setCountdown(null);
    this.beacon.hide();
    this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
    this.target.reset(2 * BLOCK_STRIDE, 0 * BLOCK_STRIDE + 34, Math.PI);
    this.target.visual.root.visible = true;
    for (const c of this.cops) c.vehicle.visual.root.visible = false;
    this.audio.setMusicCue('showroom');
    this.audio.updateEngine(0, 0, 0, false);
    this.syncTouchControls();
  }

  private startMission(cfg: MissionConfig): void {
    if (!this.bootComplete) return;
    this.qaCameraLock = null;
    this.audio.unlock();
    this.activeConfig = { ...cfg };
    this.activeMode = cfg.mode;
    const cue: MusicCue =
      cfg.mode === 'cruise'
        ? 'cruise'
        : cfg.mode === 'blitz' || cfg.mode === 'heat'
          ? 'pursuit'
          : 'bonnie';
    this.audio.setMusicCue(cue);
    if (this.pipeline.settings.tod !== cfg.tod) {
      this.pipeline.applySettings({ tod: cfg.tod });
    }
    if (!this.player || this.player.spec.id !== cfg.vehicle) {
      this.spawnPlayer(cfg.vehicle);
    }
    window.setTimeout(() => this.audio.playEngineStart(), 320);
    this.props.reset();
    this.particles.clearSkids();

    this.remainingTime = cfg.difficulty === 'pro' ? 70 : 95;
    this.elapsedTime = 0;
    this.totalHits = 0;
    this.peakImpactMph = 0;
    this.midCueTriggered = false;
    this.lowCueTriggered = false;
    this.lowTimeCueTriggered = false;
    this.blitzIndex = 0;
    this.wasGrounded = true;
    this.airTime = 0;

    // Configure entities per Midtown Madness mode
    this.beacon.hide();
    this.target.visual.root.visible = cfg.mode === 'bonnie';
    for (const c of this.cops) c.vehicle.visual.root.visible = cfg.mode === 'heat';

    if (cfg.mode === 'bonnie') {
      this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 22, Math.PI);
      this.target.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE - 20, Math.PI);
      this.targetAI.reset(2, 1, 2, 0);
    } else if (cfg.mode === 'blitz') {
      this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
      const cp0 = BLITZ_ROUTE[0];
      this.beacon.setPosition(cp0.x, cp0.z, 0xfbbf24);
    } else if (cfg.mode === 'heat') {
      this.player.reset(-2 * BLOCK_STRIDE, 2 * BLOCK_STRIDE, Math.PI * 0.5);
      this.cops[0].vehicle.reset(-2 * BLOCK_STRIDE - 22, 2 * BLOCK_STRIDE, Math.PI * 0.5);
      this.cops[1].vehicle.reset(-2 * BLOCK_STRIDE, 2 * BLOCK_STRIDE + 22, Math.PI);
      this.beacon.setPosition(HEAT_SAFE_ZONE.x, HEAT_SAFE_ZONE.z, 0x10b981);
    } else {
      this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
    }

    this.gameFeel.snapToVehicle(this.player, this.pipeline.camera);
    this.hud.showHUD(cfg.mode);

    if (cfg.mode === 'cruise') {
      this.state = 'cruise';
      this.hud.setCountdown(null);
      this.audio.playDirectorLine('intro_cruise', {
        interrupt: true,
        fallbackSubtitle:
          'Free Cruise SF! Launch off hill crests & stunt ramps for Big Air, smash hydrants, press [F] for BVH Photo Mode or [G] for Engine controls.',
      });
    } else {
      this.state = 'countdown';
      this.countdownTimer = 3.2;
      this.lastCountdownStep = 4;
      const introKey =
        cfg.mode === 'bonnie'
          ? 'intro_bonnie'
          : cfg.mode === 'blitz'
            ? 'intro_blitz'
            : 'intro_heat';
      const introFallback =
        cfg.mode === 'bonnie'
          ? "Our action hero needs to stop a car, so we're gonna let you, the Stunt Driver, do the stopping!"
          : cfg.mode === 'blitz'
            ? 'Golden Gate Blitz! Hit all 6 glowing San Francisco checkpoints before time runs out!'
            : 'The Heat Is On! Outrun both SFPD Interceptors and reach the Embarcadero Safehouse!';
      this.audio.playDirectorLine(introKey, {
        interrupt: true,
        fallbackSubtitle: introFallback,
      });
    }
    this.syncTouchControls();
  }

  private cycleCamera(): void {
    const order: CameraMode[] = ['chase', 'hood', 'cinematic'];
    const next = order[(order.indexOf(this.gameFeel.mode) + 1) % order.length];
    this.gameFeel.mode = next;
    this.hud.syncCameraSelector(next);
    this.hud.showCallout(`CAM: ${next.toUpperCase()}`);
  }

  private triggerHorn(): void {
    if (this.state === 'playing' || this.state === 'cruise') {
      this.audio.unlock();
      this.audio.playHorn();
    }
  }

  private resetCarPosition(): void {
    if (this.state === 'playing' || this.state === 'cruise') {
      const rx = Math.round(this.player.pos.x / BLOCK_STRIDE) * BLOCK_STRIDE;
      const rz = Math.round(this.player.pos.z / BLOCK_STRIDE) * BLOCK_STRIDE;
      this.player.pos.set(rx, this.player.pos.y + 0.5, rz);
      this.player.vel.set(0, 0, 0);
      this.player.yawVel = 0;
      this.hud.showCallout('CAR RESET');
    }
  }

  private togglePause(): void {
    if (this.state !== 'playing' && this.state !== 'cruise' && this.state !== 'paused') {
      return;
    }
    if (!this.photoOverlayEl.classList.contains('hidden')) {
      this.togglePhotoMode();
      return;
    }
    if (this.state === 'paused') {
      this.state = this.activeMode === 'cruise' ? 'cruise' : 'playing';
      this.hud.hideResult();
    } else {
      this.state = 'paused';
      this.audio.updateEngine(0, 0, 0, false);
      this.hud.showResult({
        victory: true,
        badge: 'PAUSED',
        title: 'CAMERAS ON HOLD',
        description: 'Tap outside or press P / ESC to resume driving, or restart the run.',
        elapsedSec: this.elapsedTime,
        hits: this.totalHits,
        peakImpactMph: this.peakImpactMph,
        chassisPct: (this.player.hp / this.player.spec.maxHp) * 100,
      });
    }
    this.syncTouchControls();
  }

  private bindKeyboard(): void {
    // Allow tapping backdrop of PAUSED overlay on mobile to resume immediately
    document.getElementById('result-overlay')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget && this.state === 'paused') {
        this.togglePause();
      }
    });

    // Unlock Showroom audio cleanly on first real pointer interaction inside the menu
    document.getElementById('menu-overlay')?.addEventListener(
      'pointerdown',
      () => {
        this.audio.unlock();
      },
      { once: true }
    );

    window.addEventListener('keydown', (e) => {
      if (!this.bootComplete) return;
      const code = e.code;
      this.keys.add(code);

      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code) &&
        this.state !== 'menu'
      ) {
        e.preventDefault();
      }

      if (this.state === 'menu') {
        if (code === 'Enter') {
          e.preventDefault();
          this.startMission({ ...this.hud.config });
        } else if (code === 'ArrowRight') {
          e.preventDefault();
          this.audio.unlock();
          this.hud.cycleShowroomVehicle(1, (preset) => {
            this.spawnPlayer(preset);
            this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
            this.syncQAShowroomCamera(preset);
          });
        } else if (code === 'ArrowLeft') {
          e.preventDefault();
          this.audio.unlock();
          this.hud.cycleShowroomVehicle(-1, (preset) => {
            this.spawnPlayer(preset);
            this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
            this.syncQAShowroomCamera(preset);
          });
        }
        return;
      }

      if (code === 'KeyG') {
        this.hud.toggleGraphicsDrawer();
      } else if (code === 'KeyF') {
        this.togglePhotoMode();
      } else if (code === 'KeyM') {
        this.hud.toggleMinimapExpanded();
      } else if (code === 'KeyC') {
        this.cycleCamera();
      } else if (code === 'KeyH') {
        this.triggerHorn();
      } else if (code === 'KeyR') {
        this.resetCarPosition();
      } else if (code === 'KeyP' || code === 'Escape') {
        this.togglePause();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  private readPlayerInput(): VehicleInput {
    const up = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const down = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    let throttle = (up ? 1 : 0) - (down ? 1 : 0);
    let steer = (left ? 1 : 0) - (right ? 1 : 0);
    let brake = false;
    let handbrake = this.keys.has('Space');
    let nitro = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    // Merge multi-touch mobile controls (zero per-frame allocations!)
    const touchIn = this.touchControls.getInput();
    if (touchIn.brake) {
      brake = true;
      if (throttle === 0) throttle = touchIn.throttle;
    } else if (touchIn.throttle !== 0 && throttle === 0) {
      throttle = touchIn.throttle;
    }
    if (Math.abs(touchIn.steer) > Math.abs(steer)) {
      steer = touchIn.steer;
    }
    if (touchIn.handbrake) handbrake = true;
    if (touchIn.nitro) nitro = true;

    // Gamepad API support (triggers, left stick, A/B buttons)
    if (navigator.getGamepads) {
      const pad = navigator.getGamepads()[0];
      if (pad) {
        const stickX = Math.abs(pad.axes[0] ?? 0) > 0.12 ? -(pad.axes[0] ?? 0) : 0;
        const rt = pad.buttons[7]?.value ?? 0;
        const lt = pad.buttons[6]?.value ?? 0;
        if (Math.abs(stickX) > Math.abs(steer)) steer = stickX;
        if (rt > 0.08 || lt > 0.08) throttle = rt - lt;
        if (pad.buttons[0]?.pressed) handbrake = true;
        if (pad.buttons[1]?.pressed || pad.buttons[2]?.pressed) nitro = true;
      }
    }

    this.tmpInput.throttle = throttle;
    this.tmpInput.steer = steer;
    this.tmpInput.brake = brake;
    this.tmpInput.handbrake = handbrake;
    this.tmpInput.nitro = nitro;
    return this.tmpInput;
  }

  private finishMission(
    victory: boolean,
    badge: string,
    title: string,
    description: string,
    voOverride?: string
  ): void {
    this.state = 'ended';
    this.syncTouchControls();
    this.audio.updateEngine(0, 0, 0, false);
    if (victory) this.audio.playVictory();
    this.audio.playDirectorLine(voOverride ?? (victory ? 'win' : 'fail'), {
      interrupt: true,
    });
    this.hud.showResult({
      victory,
      badge,
      title,
      description,
      elapsedSec: this.elapsedTime,
      hits: this.totalHits,
      peakImpactMph: this.peakImpactMph,
      chassisPct: (this.player.hp / this.player.spec.maxHp) * 100,
    });
  }

  private stepSimulation(dt: number): void {
    this.simClock += dt;

    // Update animated foliage wind, wet rain ripples, volumetric clouds/god-rays, landmarks & SF Bay waves
    this.weatherUniforms.uTime.value = this.simClock;
    for (const u of this.city.foliageUniforms) {
      u.uTime.value = this.simClock;
    }
    const fog = this.pipeline.scene.fog as THREE.FogExp2;
    this.water.update(
      this.simClock,
      this.pipeline.sunDirection,
      this.pipeline.sunColor,
      this.pipeline.hemiLight.color,
      fog.color,
      fog.density
    );
    this.atmosphere.update(
      dt,
      this.simClock,
      this.pipeline.camera.position,
      this.pipeline.sunDirection,
      this.pipeline.sunColor,
      this.pipeline.settings.tod,
      this.pipeline.settings.weather,
      this.pipeline.settings.lensflare
    );
    this.landmarks.update(dt, this.simClock, this.player.pos);
    this.beacon.update(this.simClock);

    if (this.state === 'menu' || this.state === 'paused') {
      this.particles.update(dt);
      const bayProx = Math.max(
        THREE.MathUtils.clamp((this.player.pos.x - 140) / 135, 0, 1),
        this.pipeline.settings.weather === 'foggy' ? 0.55 : 0
      );
      this.audio.updateSpatialAndMusic(
        dt,
        this.player.pos,
        this.player.yaw,
        false,
        0.15,
        false,
        undefined,
        0,
        this.state === 'menu',
        bayProx
      );
      return;
    }

    if (this.state === 'countdown') {
      this.countdownTimer -= dt;
      const step = Math.ceil(this.countdownTimer);
      if (step < this.lastCountdownStep && step >= 1) {
        this.lastCountdownStep = step;
        this.hud.setCountdown(String(step));
        this.audio.playBeep(false);
      }
      if (this.countdownTimer <= 0) {
        this.state = 'playing';
        this.hud.setCountdown('ACTION!');
        this.audio.playBeep(true);
        window.setTimeout(() => this.hud.setCountdown(null), 700);
      }
      const pIn = this.readPlayerInput();
      this.audio.updateEngine(0.2 + Math.max(0, pIn.throttle) * 0.45, pIn.throttle, 0, true);
      this.particles.update(dt);
      return;
    }

    if (this.gameFeel.hitStopTimer > 0) {
      this.gameFeel.hitStopTimer -= dt;
      this.particles.update(dt * 0.25);
      return;
    }

    const isPlaying = this.state === 'playing';
    const playerInput: VehicleInput =
      this.state === 'ended'
        ? { throttle: 0, steer: 0, brake: true, handbrake: true, nitro: false }
        : this.readPlayerInput();

    // Update player physics against full-city O(1) SpatialColliderGrid (buildings, ramp walls, trees, landmarks, cable cars!)
    this.player.update(dt, playerInput, this.city.colliderGrid, this.wetness, (pt, spd, tag) => {
      this.particles.emitSparks(pt, Math.min(24, Math.max(8, Math.floor(spd * 1.1))), Math.min(1.4, 0.7 + spd / 28));
      this.audio.playCrash(spd / 28, tag === 'cable_car');
      if (spd > 10) {
        this.gameFeel.triggerImpact(Math.min(0.6, spd / 34), false);
      }
      if (tag === 'cable_car') {
        this.hud.showCallout('CABLE CAR CRUNCH!');
        this.audio.playDirectorLine('cablecar');
      } else if (tag === 'ramp' && spd > 9) {
        this.audio.playDirectorLine('crash');
      } else if (spd > 11) {
        this.audio.playDirectorLine('crash');
      }
    });

    // Big Air Stunt Jump Tracker!
    if (this.wasGrounded && !this.player.grounded) {
      this.airStartPos.copy(this.player.pos);
      this.airTime = 0;
    } else if (!this.player.grounded) {
      this.airTime += dt;
    } else if (!this.wasGrounded && this.player.grounded && this.airTime > 0.35) {
      this.audio.playJumpLand(Math.min(1, this.airTime / 1.1));
      if (this.airTime > 0.52) {
        const jumpDist = Math.round(this.player.pos.distanceTo(this.airStartPos));
        if (jumpDist >= 15) {
          this.hud.showCallout(`BIG AIR! ${jumpDist}m JUMP!`);
          this.tmpSparkPos.set(this.player.pos.x, this.player.pos.y + 0.2, this.player.pos.z);
          this.particles.emitSparks(this.tmpSparkPos, 16, 0.85);
          this.audio.playDirectorLine('air');
        }
      }
    }
    this.wasGrounded = this.player.grounded;

    // Update Bonnie & Collide Target Car
    if (this.activeMode === 'bonnie' && (isPlaying || this.state === 'ended')) {
      const tInput = this.targetAI.computeInput(
        dt,
        this.target,
        this.player,
        this.activeConfig.difficulty
      );
      this.target.update(dt, tInput, this.city.colliderGrid, this.wetness, (pt, spd) => {
        this.particles.emitSparks(pt, 10, 0.8);
        if (isPlaying && spd > 9 && this.target.pos.distanceTo(this.player.pos) < 12) {
          this.target.takeDamage(spd * 0.45);
          this.hud.showCallout('WALL CRUSH!');
          this.audio.playDirectorLine('takedown');
        }
      });
    }

    // Update SFPD Pursuit Cops in "The Heat Is On"
    const activeCops: Vehicle[] = [];
    if (this.activeMode === 'heat') {
      for (const c of this.cops) {
        activeCops.push(c.vehicle);
        const ci = c.ai.computeInput(dt, c.vehicle, this.player, this.activeConfig.difficulty);
        c.vehicle.update(dt, ci, this.city.colliderGrid, this.wetness);
        const copHit = resolveVehicleCollision(c.vehicle, this.player);
        if (copHit && c.vehicle.canRegisterHit()) {
          c.vehicle.markHitRegistered();
          this.player.takeDamage(copHit.damageToB * 0.55);
          this.totalHits++;
          this.particles.emitSparks(copHit.point, 22, 1.1);
          this.audio.playCrash(copHit.closingSpeed / 22, true);
          this.gameFeel.triggerImpact(Math.min(0.85, copHit.closingSpeed / 22), false);
          this.hud.flashScreen('damage-flash');
          this.hud.showCallout('SFPD RAM!');
          this.audio.playDirectorLine('crash');
        }
      }
    }

    // Update Civilian SF Traffic
    const allVehicles: Vehicle[] = [
      this.player,
      ...this.traffic.map((t) => t.vehicle),
      ...activeCops,
    ];
    if (this.target.visual.root.visible) allVehicles.push(this.target);

    for (const t of this.traffic) {
      const ti = t.ai.computeInput(t.vehicle, allVehicles);
      t.vehicle.update(dt, ti, this.city.colliderGrid, this.wetness);
    }

    // Bonnie & Collide Player-vs-Target Takedown Collisions
    if (isPlaying && this.activeMode === 'bonnie') {
      const evt = resolveVehicleCollision(this.player, this.target);
      if (evt && this.target.canRegisterHit()) {
        this.target.markHitRegistered();
        this.target.takeDamage(evt.damageToB);
        this.player.takeDamage(evt.damageToA);
        this.totalHits++;
        const hitMph = Math.round(evt.closingSpeed * 2.23694);
        if (hitMph > this.peakImpactMph) this.peakImpactMph = hitMph;

        this.particles.emitSparks(evt.point, 32, 1.35);
        this.audio.playCrash(evt.closingSpeed / 22, true);
        this.gameFeel.triggerImpact(Math.min(1.0, evt.closingSpeed / 20), evt.damageToB >= 18);
        this.hud.flashScreen('hit-flash');
        this.hud.showCallout(`${evt.callout} -${Math.round(evt.damageToB)}%`);

        if (!this.midCueTriggered && this.target.hp < 65 && this.target.hp > 25) {
          this.midCueTriggered = true;
          this.audio.playDirectorLine('takedown_01', {
            interrupt: false,
            cooldownSec: 2.0,
            fallbackSubtitle: 'Beautiful smash! Stay on its bumper and box it into a corner!',
          });
        } else if (!this.lowCueTriggered && this.target.hp <= 28 && this.target.hp > 0) {
          this.lowCueTriggered = true;
          this.audio.playDirectorLine('takedown_02', {
            interrupt: false,
            cooldownSec: 2.0,
            fallbackSubtitle: "It's leaking oil and smoking black — one more heavy ram!",
          });
        } else if (evt.damageToB >= 16) {
          this.audio.playDirectorLine('takedown');
        }
      }
    }

    // Civilian Traffic & Cable Car Collisions + High-Speed Stereo Pass-By Whoosh!
    const pRightX = Math.cos(this.player.yaw);
    const pRightZ = -Math.sin(this.player.yaw);
    for (const t of this.traffic) {
      const pEvt = resolveVehicleCollision(this.player, t.vehicle);
      if (pEvt) {
        this.player.takeDamage(pEvt.damageToA * 0.45);
        this.particles.emitSparks(pEvt.point, 18, 0.95);
        this.audio.playCrash(pEvt.closingSpeed / 28, false);
        this.gameFeel.triggerImpact(Math.min(0.45, pEvt.closingSpeed / 30), false);
        if (pEvt.closingSpeed > 10) {
          this.audio.playDirectorLine('crash');
        }
      } else if (isPlaying && this.player.speedMps > 20) {
        const dx = t.vehicle.pos.x - this.player.pos.x;
        const dz = t.vehicle.pos.z - this.player.pos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < 46 && dSq > 4) {
          const sidePan = (dx * pRightX + dz * pRightZ) / Math.sqrt(dSq);
          this.audio.playPassByWhoosh(sidePan, (this.player.speedMps - 18) / 36);
        }
      }
      if (this.target.visual.root.visible) {
        const tEvt = resolveVehicleCollision(this.target, t.vehicle);
        if (tEvt) this.particles.emitSparks(tEvt.point, 10, 0.7);
      }
    }

    // Iconic San Francisco Cable Car brass bell clang when passing moving Powell St Cable Cars!
    if (isPlaying || this.state === 'cruise') {
      for (const cc of this.landmarks.cableCars) {
        const dx = cc.x - this.player.pos.x;
        const dz = cc.z - this.player.pos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < 784 && dSq > 4) {
          const dist = Math.sqrt(dSq);
          const sidePan = (dx * pRightX + dz * pRightZ) / dist;
          this.audio.playCableCarBell(sidePan, 1 - dist / 28);
          break;
        }
      }
    }

    // 309 Knockable Breakaway SF Street Furniture & Props (lamps, signals, hydrants, meters, mailboxes, benches, docks, trash cans, cones!)
    const activeRamCars = [
      this.player,
      ...(this.target.visual.root.visible ? [this.target] : []),
      ...activeCops,
    ];
    for (const car of activeRamCars) {
      this.props.checkVehicleCollision(
        car.pos,
        car.vel,
        car.radius,
        (prop, spd) => {
          const heavyMetal =
            prop.kind === 'lamp' ||
            prop.kind === 'signal' ||
            prop.kind === 'hydrant' ||
            prop.kind === 'bike_dock' ||
            prop.kind === 'meter';
          if (car === this.player) {
            this.audio.playPropSmash(prop.kind === 'hydrant');
            if (prop.kind === 'hydrant') {
              this.hud.showCallout('HYDRANT BLAST!');
              this.audio.playDirectorLine('prop_01');
            } else if (prop.kind === 'lamp' || prop.kind === 'signal') {
              this.hud.showCallout(prop.kind === 'signal' ? 'SIGNAL SHEARED!' : 'LAMPPOST DOWN!');
              this.audio.playDirectorLine(Math.random() < 0.5 ? 'prop_02' : 'prop_04');
            } else if (prop.kind === 'mailbox') {
              this.hud.showCallout('SPECIAL DELIVERY!');
              this.audio.playDirectorLine('prop_03');
            } else if (heavyMetal && spd > 10) {
              this.audio.playDirectorLine('prop');
            }
            const punch = heavyMetal ? Math.min(0.32, spd / 40) : Math.min(0.18, spd / 60);
            this.gameFeel.triggerImpact(punch, false);
          }
          this.particles.emitSparks(prop.pos, heavyMetal ? 14 : 7, heavyMetal ? 0.9 : 0.6);
        },
        car.spec.mass
      );
    }
    this.props.update(dt, (origin) => {
      if (Math.random() < 0.85) this.particles.emitHydrantWater(origin);
    });

    // Real Animated Microsoft Rocketbox MIT SF Pedestrians (with Stunt Director near-miss scolding!)
    this.pedestrians.update(
      dt,
      activeRamCars.map((c) => ({ pos: c.pos, vel: c.vel })),
      () => {
        this.audio.playDirectorLine('ped');
      }
    );

    // Drift Exit Boost Callout!
    if (this.player.lastCompletedDriftScore >= 120) {
      this.hud.showCallout(`DRIFT BOOST +${this.player.lastCompletedDriftScore}`);
      this.gameFeel.triggerImpact(0.16, false);
    }

    // VFX: Dual-Tire Drift Smoke, Velocity-Aligned Skid Marks, Twin Exhaust Nitro Flames, Oil Slicks & Engine Smoke
    this.smokeAccum += dt;
    this.skidAccum += dt;
    const smokeInterval = this.player.isDrifting ? 0.028 : 0.045;
    if (this.smokeAccum > smokeInterval) {
      this.smokeAccum = 0;
      if (this.player.grounded && (this.player.slipAmount > 0.28 || this.player.isDrifting) && this.player.speedMps > 5.5) {
        const sx = Math.sin(this.player.yaw);
        const cz = Math.cos(this.player.yaw);
        const halfTrack = this.player.spec.width * 0.42;
        const back = this.player.spec.length * 0.32;
        this.tmpRearL.set(
          this.player.pos.x - sx * back + cz * halfTrack,
          this.player.pos.y + 0.22,
          this.player.pos.z - cz * back - sx * halfTrack
        );
        this.tmpRearR.set(
          this.player.pos.x - sx * back - cz * halfTrack,
          this.player.pos.y + 0.22,
          this.player.pos.z - cz * back + sx * halfTrack
        );
        this.particles.emitTireSmoke(this.tmpRearL, this.player.vel);
        this.particles.emitTireSmoke(this.tmpRearR, this.player.vel);
      }
      if (playerInput.nitro && this.player.nitro > 2 && playerInput.throttle > 0.1) {
        this.audio.playNitro();
        this.tmpBackDir.set(-Math.sin(this.player.yaw), 0, -Math.cos(this.player.yaw));
        const rX = Math.cos(this.player.yaw);
        const rZ = -Math.sin(this.player.yaw);
        const tailLen = this.player.spec.length * 0.51;
        for (const side of [-0.46, 0.46]) {
          this.tmpExhaust
            .copy(this.player.pos)
            .addScaledVector(this.tmpBackDir, tailLen);
          this.tmpExhaust.x += rX * side;
          this.tmpExhaust.z += rZ * side;
          this.tmpExhaust.y += 0.3;
          this.particles.emitNitroFlame(this.tmpExhaust, this.tmpBackDir);
        }
      }
      for (const car of activeRamCars) {
        const hpRatio = car.hp / car.spec.maxHp;
        if (hpRatio < 0.75) {
          this.tmpHoodPos.set(
            car.pos.x + Math.sin(car.yaw) * 1.4,
            car.pos.y + 1.15,
            car.pos.z + Math.cos(car.yaw) * 1.4
          );
          this.particles.emitDamagePlume(this.tmpHoodPos, hpRatio);
        }
        if (car === this.target && hpRatio < 0.55 && car.speedMps > 2 && Math.random() < 0.45) {
          this.particles.stampOilSlick(car.pos.x, car.pos.z);
        }
      }
    }

    if (this.skidAccum > 0.036 && this.player.grounded && (this.player.slipAmount > 0.3 || this.player.isDrifting) && this.player.speedMps > 5.5) {
      this.skidAccum = 0;
      const sx = Math.sin(this.player.yaw);
      const cz = Math.cos(this.player.yaw);
      const halfTrack = this.player.spec.width * 0.42;
      const back = this.player.spec.length * 0.31;
      const travelYaw = Math.atan2(this.player.vel.x, this.player.vel.z);
      this.particles.stampSkidMark(
        this.player.pos.x - sx * back + cz * halfTrack,
        this.player.pos.z - cz * back - sx * halfTrack,
        travelYaw
      );
      this.particles.stampSkidMark(
        this.player.pos.x - sx * back - cz * halfTrack,
        this.player.pos.z - cz * back + sx * halfTrack,
        travelYaw
      );
    }

    this.particles.update(dt);

    // Spatial HRTF Audio, Canyon Convolution Reverb, Doppler Siren & Adaptive Chase Music!
    const inCanyon =
      this.player.pos.x > 40 && this.player.pos.x < 195 && Math.abs(this.player.pos.z) < 115;
    let chaseIntensity = 0.25;
    let sirenPos: THREE.Vector3 | undefined;
    let sirenRelVel = 0;

    if (this.activeMode === 'bonnie') {
      const dist = this.player.pos.distanceTo(this.target.pos);
      chaseIntensity = THREE.MathUtils.clamp(1 - dist / 120, 0.2, 1.0);
    } else if (this.activeMode === 'heat' && activeCops.length > 0) {
      const nearest =
        activeCops[0].pos.distanceToSquared(this.player.pos) <
        activeCops[1].pos.distanceToSquared(this.player.pos)
          ? activeCops[0]
          : activeCops[1];
      sirenPos = nearest.pos;
      this.tmpToCop.copy(nearest.pos).sub(this.player.pos).normalize();
      sirenRelVel = this.tmpRelVel.copy(this.player.vel).sub(nearest.vel).dot(this.tmpToCop);
      chaseIntensity = THREE.MathUtils.clamp(1 - nearest.pos.distanceTo(this.player.pos) / 90, 0.4, 1.0);
    } else if (this.activeMode === 'blitz') {
      chaseIntensity = THREE.MathUtils.clamp(this.player.speedMps / 48, 0.35, 1.0);
    }

    const bayProximity = Math.max(
      THREE.MathUtils.clamp((this.player.pos.x - 140) / 135, 0, 1),
      this.pipeline.settings.weather === 'foggy' ? 0.55 : 0
    );

    this.audio.updateEngine(
      this.player.rpm,
      playerInput.throttle,
      this.player.slipAmount,
      this.state === 'playing' || this.state === 'cruise',
      this.player.gear,
      this.wetness,
      this.player.grounded ? this.player.speedMps : 0
    );
    this.audio.updateSpatialAndMusic(
      dt,
      this.player.pos,
      this.player.yaw,
      inCanyon,
      chaseIntensity,
      this.state === 'playing' || this.state === 'cruise',
      sirenPos,
      sirenRelVel,
      false,
      bayProximity
    );

    // Mode Win / Fail Rules
    if (isPlaying) {
      this.elapsedTime += dt;
      this.remainingTime -= dt;

      if (!this.lowTimeCueTriggered && this.remainingTime <= 15 && this.remainingTime > 0) {
        this.lowTimeCueTriggered = true;
        this.audio.playDirectorLine('lowtime_01', { interrupt: false, cooldownSec: 1.0 });
      }

      if (this.player.inWater) {
        this.particles.emitSplash(this.player.pos);
        this.hud.flashScreen('water-flash');
        this.finishMission(
          false,
          'MISSION FAILED',
          'SLEEP WITH THE FISHES!',
          'You plunged off the Embarcadero into San Francisco Bay. Watch the waterfront edge!',
          'water_01'
        );
        return;
      }
      if (this.player.hp <= 0) {
        this.hud.flashScreen('damage-flash');
        this.finishMission(
          false,
          'MISSION FAILED',
          'STUNT CAR TOTALED!',
          'Your chassis took too much punishment across San Francisco.'
        );
        return;
      }
      if (this.remainingTime <= 0) {
        this.remainingTime = 0;
        this.finishMission(
          false,
          'MISSION FAILED',
          "TIME'S UP!",
          'The San Francisco clock hit zero before you finished the objective.'
        );
        return;
      }

      if (this.activeMode === 'bonnie') {
        if (this.target.hp <= 0) {
          this.tmpSparkPos.set(this.target.pos.x, this.target.pos.y + 1, this.target.pos.z);
          this.particles.emitSparks(this.tmpSparkPos, 48, 1.6);
          this.finishMission(
            true,
            'BONNIE & COLLIDE CLEARED',
            'THAT POOR CAR IS LEAKING!',
            'Great work, Stunt Driver! You smashed the getaway car into submission all over San Francisco.'
          );
        } else if (this.target.inWater) {
          this.particles.emitSplash(this.target.pos);
          this.finishMission(
            true,
            'BONNIE & COLLIDE CLEARED',
            'SENT INTO THE BAY!',
            'Unconventional stunt driving — you shoved the getaway car straight into San Francisco Bay!'
          );
        }
      } else if (this.activeMode === 'blitz') {
        const cp = BLITZ_ROUTE[this.blitzIndex];
        const dist = Math.hypot(this.player.pos.x - cp.x, this.player.pos.z - cp.z);
        if (dist < 11.5) {
          this.audio.playCheckpoint();
          this.blitzIndex++;
          this.totalHits++;
          if (this.blitzIndex >= BLITZ_ROUTE.length) {
            this.beacon.hide();
            this.finishMission(
              true,
              'GOLDEN GATE BLITZ CLEARED',
              'RECORD SAN FRANCISCO RUN!',
              `You blasted through all ${BLITZ_ROUTE.length} checkpoints across Chinatown, Russian Hill, and Embarcadero!`
            );
          } else {
            const next = BLITZ_ROUTE[this.blitzIndex];
            this.beacon.setPosition(next.x, next.z, 0xfbbf24);
            this.hud.showCallout(`CHECKPOINT ${this.blitzIndex}/${BLITZ_ROUTE.length}!`);
            this.hud.showRadio(`Next gate: ${next.label}! Keep your foot down!`, 3000);
          }
        }
      } else if (this.activeMode === 'heat') {
        const dist = Math.hypot(
          this.player.pos.x - HEAT_SAFE_ZONE.x,
          this.player.pos.z - HEAT_SAFE_ZONE.z
        );
        if (dist < 13.0) {
          this.audio.playCheckpoint();
          this.beacon.hide();
          this.finishMission(
            true,
            'THE HEAT IS ON CLEARED',
            'ESCAPED SFPD!',
            'Clean getaway! You shook the SFPD Interceptors and reached the Embarcadero Pier Safehouse!'
          );
        }
      }
    } else if (this.state === 'cruise' && this.player.inWater) {
      this.particles.emitSplash(this.player.pos);
      this.hud.flashScreen('water-flash');
      this.hud.showCallout('SLEEP WITH THE FISHES!');
      this.audio.playDirectorLine('water_01', { interrupt: true });
      this.player.reset(3 * BLOCK_STRIDE, this.player.pos.z, Math.PI);
    }
  }

  private getCurrentObjectivePos(): THREE.Vector3 | null {
    if (this.state !== 'playing' && this.state !== 'countdown') return null;
    if (this.activeMode === 'bonnie' && this.target.hp > 0) return this.target.pos;
    if (this.activeMode === 'blitz' && this.blitzIndex < BLITZ_ROUTE.length) {
      const cp = BLITZ_ROUTE[this.blitzIndex];
      return this.tmpObjPos.set(cp.x, 0, cp.z);
    }
    if (this.activeMode === 'heat') {
      return this.tmpObjPos.set(HEAT_SAFE_ZONE.x, 0, HEAT_SAFE_ZONE.z);
    }
    return null;
  }

  private applyLockedQACamera(): void {
    if (!this.qaCameraLock) return;
    const cam = this.pipeline.camera;
    cam.position.copy(this.qaCameraLock.pos);
    cam.lookAt(this.qaCameraLock.lookAt);
    if (Math.abs(cam.fov - this.qaCameraLock.fov) > 0.01) {
      cam.fov = this.qaCameraLock.fov;
      cam.updateProjectionMatrix();
    }
    this.gameFeel.compassArrow.visible = false;
  }

  private installQABridge(): void {
    const bridge: UptownQABridge = {
      isReady: () => this.bootComplete && this.pipeline.initialized && this.frameCount > 0,
      getStats: () => this.getQAStats(),
      setShot: (shot: QAShotId) => this.setQAShot(shot),
      clearShot: () => {
        this.qaCameraLock = null;
      },
      applySettings: (partial: Partial<GraphicsSettings>) => {
        this.pipeline.applySettings(partial);
        this.hud.syncGraphicsControls(this.pipeline.settings, this.pipeline.activeTier);
      },
      setMobileUI: (forced: boolean | null) => {
        this.qaMobileForced = forced;
        this.touchControls.setForcedVisible(forced);
        this.syncTouchControls();
      },
    };
    (window as unknown as { __UPTOWN_QA__: UptownQABridge }).__UPTOWN_QA__ = bridge;
  }

  private getQAStats(): QAStats {
    if (this.pipeline.initialized && this.bootComplete) {
      this.applyLockedQACamera();
      this.lastStats = this.pipeline.render(Math.max(1, this.lastStats.frameMs || 16.6));
    }
    const lum = this.pipeline.sampleLuminance();
    const mem = this.pipeline.renderer.info.memory;
    return {
      backend: this.pipeline.backend,
      fps: this.lastStats.fps,
      frameMs: this.lastStats.frameMs,
      drawCalls: this.lastStats.drawCalls,
      triangles: this.lastStats.triangles,
      geometries: mem.geometries,
      textures: mem.textures,
      meanLuminance: lum.meanLuminance,
      pctClipped98: lum.pctClipped98,
      qualityTier: this.pipeline.activeTier,
      gpuName: this.pipeline.hardwareProfile.gpuName,
      dpr: this.pipeline.getEffectiveDpr(),
      bootMs: this.bootMs,
    };
  }

  private setQAShot(shot: QAShotId): QAStats {
    if (!this.pipeline.initialized || !this.player) {
      this.pendingQAShot = shot;
      return this.getQAStats();
    }

    if (!this.player || this.player.spec.id !== 'mustang') {
      this.spawnPlayer('mustang');
    }
    this.beacon.hide();
    this.hud.hideResult();
    this.hud.setCountdown(null);
    this.photoOverlayEl.classList.add('hidden');
    for (const c of this.cops) c.vehicle.visual.root.visible = false;
    this.audio.updateEngine(0, 0, 0, false);

    if (shot === 'showroom') {
      this.state = 'menu';
      this.hud.showMenu();
      this.pipeline.applySettings({ tod: 'golden', weather: 'clear' });
      this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
      this.target.reset(2 * BLOCK_STRIDE, 0 * BLOCK_STRIDE + 34, Math.PI);
      this.target.visual.root.visible = true;

      const isBus = this.player.spec.id === 'bus';
      const baseAngle = this.player.yaw + (isBus ? 0.68 : 0.58);
      const rad = isBus ? 11.4 : 5.75;
      const camX = this.player.pos.x + Math.sin(baseAngle) * rad;
      const camZ = this.player.pos.z + Math.cos(baseAngle) * rad;
      const camY = this.player.pos.y + (isBus ? 2.45 : 1.24);
      const rightX = Math.cos(baseAngle);
      const rightZ = -Math.sin(baseAngle);
      const sideOffset = isBus ? 1.55 : 0.92;

      this.qaCameraLock = {
        pos: new THREE.Vector3(camX, camY, camZ),
        lookAt: new THREE.Vector3(
          this.player.pos.x - rightX * sideOffset,
          this.player.pos.y + (isBus ? 1.55 : 0.72),
          this.player.pos.z - rightZ * sideOffset
        ),
        fov: isBus ? 38 : 35,
      };
    } else if (shot === 'chase') {
      this.state = 'paused';
      this.activeMode = 'bonnie';
      this.hud.showHUD('bonnie');
      this.hud.hideResult();
      this.pipeline.applySettings({ tod: 'golden', weather: 'clear' });
      this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
      this.target.reset(2 * BLOCK_STRIDE + 2.2, 1 * BLOCK_STRIDE - 14, Math.PI);
      this.target.visual.root.visible = true;

      this.qaCameraLock = {
        pos: new THREE.Vector3(
          this.player.pos.x,
          this.player.pos.y + 3.25,
          this.player.pos.z + 8.4
        ),
        lookAt: new THREE.Vector3(
          this.player.pos.x,
          this.player.pos.y + 1.35,
          this.player.pos.z - 12
        ),
        fov: 62,
      };
    } else if (shot === 'intersection') {
      this.state = 'paused';
      this.activeMode = 'bonnie';
      this.hud.showHUD('bonnie');
      this.hud.hideResult();
      this.pipeline.applySettings({ tod: 'noon', weather: 'clear' });
      this.player.reset(2 * BLOCK_STRIDE - 3.2, 10, Math.PI - 0.16);
      this.target.reset(2 * BLOCK_STRIDE + 3.6, -10, Math.PI + 0.12);
      this.target.visual.root.visible = true;

      const camX = 2 * BLOCK_STRIDE + 6.6;
      const camZ = 21;
      const camY = getSurfaceHeight(camX, camZ) + 1.55;
      const lookY = getSurfaceHeight(2 * BLOCK_STRIDE, 0) + 2.4;

      this.qaCameraLock = {
        pos: new THREE.Vector3(camX, camY, camZ),
        lookAt: new THREE.Vector3(2 * BLOCK_STRIDE - 3.0, lookY, -28),
        fov: 48,
      };
    } else if (shot === 'skyline') {
      // skyline: Elevated Embarcadero / SF Bay overlook framing SF Bay water, Ferry Building,
      // Transamerica Pyramid, Coit Tower, Golden Gate Bridge & Marin Headlands
      this.state = 'paused';
      this.activeMode = 'cruise';
      this.hud.showHUD('cruise');
      this.hud.hideResult();
      this.pipeline.applySettings({ tod: 'golden', weather: 'clear' });
      this.player.reset(3 * BLOCK_STRIDE, 0, Math.PI);
      this.target.visual.root.visible = false;

      this.qaCameraLock = {
        pos: new THREE.Vector3(415, 58, 195),
        lookAt: new THREE.Vector3(230, 24, -220),
        fov: 58,
      };
    } else {
      // dusk_rain: Dusk / Rain Look-Dev with wet asphalt puddles, rain streaks, lamps & emissives
      this.state = 'paused';
      this.activeMode = 'bonnie';
      this.hud.showHUD('bonnie');
      this.hud.hideResult();
      this.pipeline.applySettings({ tod: 'dusk', weather: 'rain' });
      this.player.reset(2 * BLOCK_STRIDE - 2.2, 1 * BLOCK_STRIDE + 10, Math.PI);
      this.target.reset(2 * BLOCK_STRIDE + 2.4, 1 * BLOCK_STRIDE - 15, Math.PI);
      this.target.visual.root.visible = true;

      this.qaCameraLock = {
        pos: new THREE.Vector3(
          this.player.pos.x - 3.4,
          this.player.pos.y + 1.85,
          this.player.pos.z + 7.2
        ),
        lookAt: new THREE.Vector3(
          this.player.pos.x + 1.0,
          this.player.pos.y + 1.2,
          this.player.pos.z - 14
        ),
        fov: 52,
      };
    }

    this.hud.syncGraphicsControls(this.pipeline.settings, this.pipeline.activeTier);
    this.syncTouchControls();
    this.applyLockedQACamera();
    this.stepSimulation(0);

    this.tmpSunQuery.set(this.player.pos.x, this.player.pos.y + 1.6, this.player.pos.z);
    const bvhInShadow = this.bvh.isOccluded(this.tmpSunQuery, this.pipeline.sunDirection, 320);
    this.pipeline.updateFocusTarget(
      this.player.pos,
      0.016,
      0,
      0,
      this.player.visual.root,
      bvhInShadow
    );

    return this.getQAStats();
  }

  /**
   * Closed-loop 60+ FPS dynamic quality governor rung ladder (active ONLY in 'auto' mode on hardware GPUs):
   *   0: ultra (rain-only SSR, lensFx, FXAA, bloom, high shadows, scale 1.0)
   *   1: SSR off
   *   2: high (lensFx off, FXAA, bloom, med shadows, scale 1.0)
   *   3: renderScale 0.85 (with high post)
   *   4: medium (direct forward MSAA, bloom/FXAA off, med shadows, scale 0.85)
   *   5: low (shadows off, scale 0.72, low city detail, 0 practical lamps)
   */
  private applyGovernorRung(rung: number): void {
    if (rung <= 0) {
      this.pipeline.applyQualityTier('ultra', 'auto');
    } else if (rung === 1) {
      this.pipeline.applySettings({ ssr: false });
    } else if (rung === 2) {
      this.pipeline.applyQualityTier('high', 'auto');
    } else if (rung === 3) {
      this.pipeline.applySettings({
        ssr: false,
        lensFx: false,
        renderScale: 0.85,
      });
    } else if (rung === 4) {
      this.pipeline.applyQualityTier('medium', 'auto');
    } else {
      this.pipeline.applyQualityTier('low', 'auto');
    }
    this.hud.syncGraphicsControls(this.pipeline.settings, this.pipeline.activeTier);
  }

  private updateAutoGovernor(rawDtMs: number): void {
    if (
      this.pipeline.isSoftwareGPU ||
      this.qaCameraLock !== null ||
      !this.bootComplete ||
      (this.pipeline.settings.qualityPreset ?? 'auto') !== 'auto'
    ) {
      return;
    }
    // Ignore tab-switch / background pauses (>500ms)
    if (rawDtMs <= 0 || rawDtMs > 500) return;

    this.govWindowMs += rawDtMs;
    this.govWindowFrames++;
    if (this.govWindowMs < 1500) return;

    const avgFrameMs = this.govWindowMs / Math.max(1, this.govWindowFrames);
    const windowFps = 1000 / Math.max(1, avgFrameMs);
    this.govWindowMs = 0;
    this.govWindowFrames = 0;

    const nowMs = performance.now();
    if (windowFps < 52) {
      this.govLowStreak++;
      this.govFastStreak = 0;
      if (this.govLowStreak >= 2 && nowMs - this.govLastAdjustMs >= 4000 && this.governorRung < 5) {
        this.govLowStreak = 0;
        this.govLastAdjustMs = nowMs;
        this.governorRung++;
        this.applyGovernorRung(this.governorRung);
      }
    } else if (avgFrameMs < 11.5) {
      this.govFastStreak++;
      this.govLowStreak = 0;
      if (
        this.govFastStreak >= 4 &&
        nowMs - this.govLastAdjustMs >= 6000 &&
        this.governorRung > this.governorBaseRung
      ) {
        this.govFastStreak = 0;
        this.govLastAdjustMs = nowMs;
        this.governorRung--;
        this.applyGovernorRung(this.governorRung);
      }
    } else {
      this.govLowStreak = 0;
      this.govFastStreak = 0;
    }
  }

  private loop = (): void => {
    this.timer.update();
    const rawDtSec = this.timer.getDelta();
    const rawDtMs = rawDtSec > 0 ? rawDtSec * 1000 : 16.6;
    const dt = Math.min(0.05, rawDtSec);

    this.stepSimulation(dt);

    if (this.qaCameraLock) {
      this.applyLockedQACamera();
    } else {
      const objPos = this.getCurrentObjectivePos();
      this.gameFeel.updateCamera(
        dt,
        this.player,
        objPos,
        this.pipeline.camera,
        this.state === 'menu'
      );
    }

    const speedNorm = THREE.MathUtils.clamp((this.player.speedMps - 14) / 42, 0, 1.1);
    this.tmpSunQuery.set(this.player.pos.x, this.player.pos.y + 1.6, this.player.pos.z);
    const bvhInShadow = this.bvh.isOccluded(this.tmpSunQuery, this.pipeline.sunDirection, 320);

    this.pipeline.updateFocusTarget(
      this.player.pos,
      dt,
      this.state === 'menu' || this.qaCameraLock ? 0 : speedNorm,
      this.gameFeel.impactPulse,
      this.player.visual.root,
      bvhInShadow
    );

    const tRender0 = performance.now();
    const stats = this.pipeline.render(rawDtMs);
    const renderMs = performance.now() - tRender0;
    this.lastStats = stats;
    this.frameCount++;

    const perfObj = (window as unknown as { __UPTOWN_PERF__?: Record<string, number | boolean | string> }).__UPTOWN_PERF__;
    if (perfObj) {
      perfObj.backend = this.pipeline.backend;
      perfObj.qualityTier = this.pipeline.activeTier;
      perfObj.lastRenderMs = Math.round(renderMs * 10) / 10;
      perfObj.drawCalls = stats.drawCalls;
      perfObj.triangles = stats.triangles;
    }

    // Closed-loop 60+ FPS dynamic Auto-Governor (zero GPU readbacks, smooth 1.5s windows!)
    this.updateAutoGovernor(rawDtMs);

    if (this.state !== 'menu') {
      const cpMapPos =
        this.activeMode === 'blitz' && this.blitzIndex < BLITZ_ROUTE.length
          ? BLITZ_ROUTE[this.blitzIndex]
          : this.activeMode === 'heat'
            ? HEAT_SAFE_ZONE
            : null;
      const activeCops = this.activeMode === 'heat' ? this.cops.map((c) => c.vehicle) : [];

      this.minimap.render(
        this.player,
        this.activeMode === 'bonnie' ? this.target : null,
        this.traffic.map((t) => t.vehicle),
        activeCops,
        cpMapPos
      );

      let objPct = (this.target.hp / this.target.spec.maxHp) * 100;
      let objDist = this.player.pos.distanceTo(this.target.pos);
      let objLeft: string | undefined;
      let objRight: string | undefined;

      if (this.activeMode === 'blitz') {
        objPct = (this.blitzIndex / BLITZ_ROUTE.length) * 100;
        const cp = BLITZ_ROUTE[Math.min(this.blitzIndex, BLITZ_ROUTE.length - 1)];
        objDist = Math.hypot(this.player.pos.x - cp.x, this.player.pos.z - cp.z);
        objLeft = `CP ${this.blitzIndex}/${BLITZ_ROUTE.length}`;
        objRight = cp.label;
      } else if (this.activeMode === 'heat') {
        objDist = Math.hypot(
          this.player.pos.x - HEAT_SAFE_ZONE.x,
          this.player.pos.z - HEAT_SAFE_ZONE.z
        );
        objPct = THREE.MathUtils.clamp((1 - objDist / 560) * 100, 5, 100);
        objLeft = 'PURSUIT ACTIVE';
        objRight = '2 SFPD UNITS';
      }

      this.hud.updateTelemetry({
        remainingSec: this.remainingTime,
        targetHpPct: objPct,
        targetDistM: objDist,
        hits: this.totalHits,
        objLeftText: objLeft,
        objRightText: objRight,
        mph: this.player.mph,
        gear: this.player.gear,
        rpm: this.player.rpm,
        nitroPct: this.player.nitro,
        playerHpPct: (this.player.hp / this.player.spec.maxHp) * 100,
        driftScore: this.player.isDrifting ? this.player.driftScore : 0,
        driftAngleDeg: this.player.driftAngleDeg,
        district: getDistrictName(this.player.pos.x, this.player.pos.z),
        stats,
      });
    }

    // Throttle ONLY on software GPUs (SwiftShader); hardware GPUs run full uncapped rAF!
    if (this.pipeline.isSoftwareGPU) {
      window.setTimeout(() => requestAnimationFrame(this.loop), 140);
    } else {
      requestAnimationFrame(this.loop);
    }
  };

  private bindPhotoModeUI(): void {
    document.getElementById('btn-close-photo')!.addEventListener('click', () => {
      this.togglePhotoMode();
    });
    document.getElementById('btn-run-pathtrace')!.addEventListener('click', () => {
      this.runBVHPathTrace();
    });
    document.getElementById('btn-save-png')!.addEventListener('click', () => {
      this.pipeline.render(16);
      const url = this.pipeline.renderer.domElement.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `uptownsanity-sf-${Date.now()}.png`;
      a.click();
    });
  }

  private togglePhotoMode(): void {
    const isOpen = !this.photoOverlayEl.classList.contains('hidden');
    if (isOpen) {
      this.photoOverlayEl.classList.add('hidden');
      this.state = this.prePhotoState;
    } else {
      if (this.state === 'playing' || this.state === 'cruise') {
        this.prePhotoState = this.state;
        this.state = 'paused';
        this.audio.updateEngine(0, 0, 0, false);
        this.photoOverlayEl.classList.remove('hidden');
        this.runBVHPathTrace();
      }
    }
    this.syncTouchControls();
  }

  private runBVHPathTrace(): void {
    const dynCars = [
      this.player,
      ...(this.target.visual.root.visible ? [this.target] : []),
      ...(this.activeMode === 'heat' ? this.cops.map((c) => c.vehicle) : []),
    ];
    this.bvh.setDynamicBoxes(
      dynCars.map((v) => {
        const col = v.visual.paintMaterial.color;
        const hw = v.spec.width * 0.55;
        const hl = v.spec.length * 0.52;
        return {
          minX: v.pos.x - hw,
          minY: v.pos.y,
          minZ: v.pos.z - hl,
          maxX: v.pos.x + hw,
          maxY: v.pos.y + v.spec.height,
          maxZ: v.pos.z + hl,
          color: [col.r, col.g, col.b],
          roughness: 0.12,
          metallic: 0.65,
        };
      })
    );

    const t0 = performance.now();
    this.bvh.renderPathTracedPreview(
      this.rtCanvasEl,
      this.pipeline.camera,
      this.pipeline.sunDirection,
      this.pipeline.sunColor,
      this.pipeline.hemiLight.color,
      4
    );
    const ms = Math.round(performance.now() - t0);
    this.photoBvhInfoEl.textContent = `2-Bounce BVH Path Trace (${this.bvh.nodeCount} BLAS nodes + ${dynCars.length} TLAS vehicles, 4 SPP R2 Blue-Noise, RTGI + RT Shadows + Fresnel Reflections) rendered in ${ms} ms.`;
  }
}

const _studioParam = new URLSearchParams(window.location.search).get('studio');
if (_studioParam) {
  document.getElementById('boot-loader')?.classList.add('hidden');
  import('./engine/StudioMode').then(({ launchModelStudio }) => void launchModelStudio(_studioParam));
} else {
  const game = new UptownSanityGame();
  void game.start();
}
