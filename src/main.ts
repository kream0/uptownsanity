import './styles/main.css';
import * as THREE from 'three';
import { RenderPipeline } from './engine/RenderPipeline';
import { AudioEngine } from './engine/AudioEngine';
import { WeatherShaderUniforms, enhanceRoadMaterialWithWeather } from './engine/WeatherMaterials';
import { BVHPathTracer } from './engine/BVHPathTracer';
import { buildSanFranciscoCity } from './world/CityBuilder';
import { BayWater } from './world/Water';
import { VolumetricAtmosphere } from './world/VolumetricAtmosphere';
import { SanFranciscoLandmarks } from './world/SanFranciscoLandmarks';
import { DestructiblePropsManager } from './world/Props';
import { PedestrianManager } from './world/Pedestrians';
import { BLOCK_STRIDE, getDistrictName } from './world/Terrain';
import { VehiclePresetId, buildVehicleMesh } from './gameplay/CarBuilder';
import { Vehicle, VehicleInput, resolveVehicleCollision } from './gameplay/VehiclePhysics';
import { TargetChaseAI, TrafficCarAI } from './gameplay/TrafficAndTargetAI';
import { ParticleSystem } from './vfx/ParticleSystem';
import { CameraMode, GameFeelRig } from './vfx/GameFeel';
import { Minimap } from './ui/Minimap';
import { HUDController, MissionConfig } from './ui/HUDController';

type GameState = 'menu' | 'countdown' | 'playing' | 'cruise' | 'paused' | 'ended';

class UptownSanityGame {
  private pipeline: RenderPipeline;
  private audio = new AudioEngine();
  private water = new BayWater();
  private atmosphere = new VolumetricAtmosphere();
  private landmarks = new SanFranciscoLandmarks();
  private props = new DestructiblePropsManager();
  private pedestrians = new PedestrianManager();
  private particles = new ParticleSystem();
  private gameFeel = new GameFeelRig();
  private minimap: Minimap;
  private hud: HUDController;

  private city = buildSanFranciscoCity();
  private bvh = new BVHPathTracer(this.city.colliders);
  private photoOverlayEl = document.getElementById('photo-overlay')!;
  private rtCanvasEl = document.getElementById('rt-preview-canvas') as HTMLCanvasElement;
  private photoBvhInfoEl = document.getElementById('photo-bvh-info')!;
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
  private traffic: Array<{ vehicle: Vehicle; ai: TrafficCarAI }> = [];

  private state: GameState = 'menu';
  private activeConfig: MissionConfig = { vehicle: 'mustang', difficulty: 'amateur', tod: 'golden' };
  private countdownTimer = 0;
  private lastCountdownStep = 4;
  private remainingTime = 95;
  private elapsedTime = 0;
  private totalHits = 0;
  private peakImpactMph = 0;
  private midCueTriggered = false;
  private lowCueTriggered = false;

  private keys = new Set<string>();
  private lastFrameTime = performance.now();
  private simClock = 0;
  private smokeAccum = 0;
  private skidAccum = 0;

  constructor() {
    const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.pipeline = new RenderPipeline(canvas);
    this.minimap = new Minimap(document.getElementById('minimap-canvas') as HTMLCanvasElement);

    // Assemble San Francisco World
    this.pipeline.scene.add(this.city.group);
    this.pipeline.scene.add(this.water.mesh);
    this.pipeline.scene.add(this.atmosphere.group);
    this.pipeline.scene.add(this.landmarks.group);
    this.pipeline.scene.add(this.props.group);
    this.pipeline.scene.add(this.pedestrians.group);
    this.pipeline.scene.add(this.particles.group);
    this.pipeline.scene.add(this.gameFeel.compassArrow);

    // Register city materials for 3-cascade CSM shadow blending + wet puddle/ripple road shaders
    this.city.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial || m instanceof THREE.MeshPhysicalMaterial) {
            this.pipeline.lighting.setupMaterialForCSM(m);
          }
        }
      }
    });
    for (const roadMat of this.city.roadMaterials) {
      enhanceRoadMaterialWithWeather(roadMat, this.weatherUniforms);
    }

    // Sync city emissive windows, streetlamps, neon signs, and wet road roughness when lighting/weather changes
    this.pipeline.onEnvironmentChange((emissiveMult, wetness) => {
      this.wetness = wetness;
      this.weatherUniforms.uWetness.value = wetness;
      this.weatherUniforms.uCloudShadowStrength.value =
        this.pipeline.settings.tod === 'night' ? 0.0 : wetness > 0.5 ? 0.24 : 0.14;
      for (const m of this.city.emissiveMaterials) {
        m.emissiveIntensity = emissiveMult;
      }
      for (const m of this.city.streetLampMaterials) {
        m.emissiveIntensity = Math.max(0.5, emissiveMult * 1.9);
      }
      for (const m of this.landmarks.emissiveMaterials) {
        m.emissiveIntensity = Math.max(0.85, emissiveMult * 1.65);
      }
      for (const m of this.city.roadMaterials) {
        m.roughness = THREE.MathUtils.lerp(0.84, 0.2, wetness);
        m.metalness = THREE.MathUtils.lerp(0.08, 0.38, wetness);
      }
      if (this.player?.visual.headlightSpot) {
        this.player.visual.headlightSpot.intensity = emissiveMult > 1.0 ? 55 : 0;
      }
    });

    // Spawn initial player, getaway target, and civilian SF traffic
    this.spawnPlayer('mustang');
    this.spawnTarget();
    this.spawnTraffic();

    // Wire HUD & controls
    this.hud = new HUDController({
      onStartMission: (cfg) => this.startMission(cfg, false),
      onStartCruise: (cfg) => this.startMission(cfg, true),
      onRetry: () => this.startMission(this.activeConfig, this.state === 'cruise'),
      onBackMenu: () => this.returnToMenu(),
      onPreviewVehicle: (preset) => {
        this.spawnPlayer(preset);
        this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
      },
      onGraphicsChange: (partial) => this.pipeline.applySettings(partial),
      onCameraChange: (mode) => {
        this.gameFeel.mode = mode;
      },
      onToggleAudio: () => {
        this.audio.unlock();
        this.audio.setMuted(!this.audio.muted);
        return this.audio.muted;
      },
      onOpenPhotoMode: () => this.togglePhotoMode(),
    });

    this.bindPhotoModeUI();

    this.hud.syncGraphicsControls(this.pipeline.settings);
    this.bindKeyboard();
    this.returnToMenu();
    // Initial Reflection Probe & Spherical Harmonics GI capture on Embarcadero
    if (!this.pipeline.isSoftwareGPU) {
      this.pipeline.lighting.captureReflectionAndGIProbe(
        this.pipeline.renderer,
        this.player.pos,
        this.player.visual.root
      );
    }
    this.loop();
  }

  private spawnPlayer(preset: VehiclePresetId): void {
    if (this.player) {
      this.pipeline.scene.remove(this.player.visual.root);
    }
    const visual = buildVehicleMesh(preset, undefined, true);
    if (!this.pipeline.isSoftwareGPU) {
      visual.paintMaterial.envMap = this.pipeline.lighting.reflectionTexture;
    }
    this.pipeline.lighting.setupMaterialForCSM(visual.paintMaterial);
    this.player = new Vehicle(preset, visual);
    this.pipeline.scene.add(visual.root);
    this.audio.setVehicleProfile(preset === 'bus');

    const isDark =
      this.pipeline.settings.tod === 'dusk' || this.pipeline.settings.tod === 'night';
    if (visual.headlightSpot) {
      visual.headlightSpot.intensity = isDark ? 55 : 0;
    }
  }

  private spawnTarget(): void {
    const visual = buildVehicleMesh('target', 0xd62828, false);
    this.target = new Vehicle('target', visual);
    this.pipeline.scene.add(visual.root);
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

  private returnToMenu(): void {
    this.state = 'menu';
    this.hud.showMenu();
    this.hud.setCountdown(null);
    this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 18, Math.PI);
    this.target.reset(2 * BLOCK_STRIDE, 0 * BLOCK_STRIDE + 34, Math.PI);
    this.audio.updateEngine(0, 0, 0, false);
  }

  private startMission(cfg: MissionConfig, isCruise: boolean): void {
    this.audio.unlock();
    this.activeConfig = { ...cfg };
    this.pipeline.applySettings({ tod: cfg.tod });
    this.spawnPlayer(cfg.vehicle);
    this.props.reset();
    this.particles.clearSkids();

    // Classic Embarcadero / Market St starting grid: Target starts 42m ahead heading North!
    this.player.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE + 22, Math.PI);
    this.target.reset(2 * BLOCK_STRIDE, 1 * BLOCK_STRIDE - 20, Math.PI);
    this.targetAI.reset(2, 1, 2, 0);
    this.target.visual.root.visible = !isCruise;

    this.gameFeel.snapToVehicle(this.player, this.pipeline.camera);

    this.remainingTime = cfg.difficulty === 'pro' ? 70 : 95;
    this.elapsedTime = 0;
    this.totalHits = 0;
    this.peakImpactMph = 0;
    this.midCueTriggered = false;
    this.lowCueTriggered = false;

    this.hud.showHUD(isCruise);

    if (isCruise) {
      this.state = 'cruise';
      this.hud.setCountdown(null);
      this.hud.showRadio(
        'Free Cruise active! Explore San Francisco hills, launch off stunt ramps, or hit [G] to tweak the rendering pipeline.',
        5200
      );
    } else {
      this.state = 'countdown';
      this.countdownTimer = 3.2;
      this.lastCountdownStep = 4;
      this.hud.showRadio(
        "Our action hero needs to stop a car, so we're gonna let you, the Stunt Driver, do the stopping!",
        4800
      );
    }
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      const code = e.code;
      this.keys.add(code);

      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code) &&
        this.state !== 'menu'
      ) {
        e.preventDefault();
      }

      if (code === 'KeyG' && this.state !== 'menu') {
        this.hud.toggleGraphicsDrawer();
      } else if (code === 'KeyF' && this.state !== 'menu') {
        this.togglePhotoMode();
      } else if (code === 'KeyM' && this.state !== 'menu') {
        this.hud.toggleMinimapExpanded();
      } else if (code === 'KeyC' && this.state !== 'menu') {
        const order: CameraMode[] = ['chase', 'hood', 'cinematic'];
        const next = order[(order.indexOf(this.gameFeel.mode) + 1) % order.length];
        this.gameFeel.mode = next;
        this.hud.syncCameraSelector(next);
        this.hud.showCallout(`CAM: ${next.toUpperCase()}`);
      } else if (code === 'KeyR' && (this.state === 'playing' || this.state === 'cruise')) {
        // Snap player back onto nearest road centerline if flipped/stuck
        const rx = Math.round(this.player.pos.x / BLOCK_STRIDE) * BLOCK_STRIDE;
        const rz = Math.round(this.player.pos.z / BLOCK_STRIDE) * BLOCK_STRIDE;
        this.player.pos.set(rx, this.player.pos.y + 0.5, rz);
        this.player.vel.set(0, 0, 0);
        this.player.yawVel = 0;
        this.hud.showCallout('CAR RESET');
      } else if ((code === 'KeyP' || code === 'Escape') && (this.state === 'playing' || this.state === 'cruise' || this.state === 'paused')) {
        if (this.state === 'paused') {
          this.state = this.target.visual.root.visible ? 'playing' : 'cruise';
          this.hud.hideResult();
        } else {
          this.state = 'paused';
          this.audio.updateEngine(0, 0, 0, false);
          this.hud.showResult({
            victory: true,
            badge: 'PAUSED',
            title: 'CAMERAS ON HOLD',
            description: 'Press P or ESC to resume driving, or restart the stunt run.',
            elapsedSec: this.elapsedTime,
            hits: this.totalHits,
            peakImpactMph: this.peakImpactMph,
            chassisPct: (this.player.hp / this.player.spec.maxHp) * 100,
          });
        }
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
    const handbrake = this.keys.has('Space');
    const nitro = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    return {
      throttle: (up ? 1 : 0) - (down ? 1 : 0),
      steer: (left ? 1 : 0) - (right ? 1 : 0),
      brake: false,
      handbrake,
      nitro,
    };
  }

  private finishMission(victory: boolean, badge: string, title: string, description: string): void {
    this.state = 'ended';
    this.audio.updateEngine(0, 0, 0, false);
    if (victory) {
      this.audio.playVictory();
    }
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

    // Update animated foliage wind, wet rain ripples, volumetric clouds/god-rays & SF Bay waves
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

    if (this.state === 'menu' || this.state === 'paused') {
      this.particles.update(dt);
      return;
    }

    // Countdown sequence (3... 2... 1... ACTION!)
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
      // Allow revving engine on the starting line!
      const pIn = this.readPlayerInput();
      this.audio.updateEngine(0.2 + Math.max(0, pIn.throttle) * 0.45, pIn.throttle, 0, true);
      this.particles.update(dt);
      return;
    }

    // Hit-stop micro-freeze for meaty impact feel
    if (this.gameFeel.hitStopTimer > 0) {
      this.gameFeel.hitStopTimer -= dt;
      this.particles.update(dt * 0.25);
      return;
    }

    const isChase = this.state === 'playing';
    const playerInput: VehicleInput =
      this.state === 'ended'
        ? { throttle: 0, steer: 0, brake: true, handbrake: true, nitro: false }
        : this.readPlayerInput();

    // Update player physics
    this.player.update(dt, playerInput, this.city.colliders, this.wetness, (pt, spd) => {
      this.particles.emitSparks(pt, Math.min(18, Math.floor(spd)), 0.9);
      this.audio.playCrash(spd / 32, false);
      if (spd > 14) {
        this.gameFeel.triggerImpact(Math.min(0.45, spd / 40), false);
      }
    });

    // Update Target Car AI in Bonnie & Collide mode
    if (isChase || (this.state === 'ended' && this.target.visual.root.visible)) {
      const tInput = this.targetAI.computeInput(
        dt,
        this.target,
        this.player,
        this.activeConfig.difficulty
      );
      this.target.update(dt, tInput, this.city.colliders, this.wetness, (pt, spd) => {
        this.particles.emitSparks(pt, 10, 0.8);
        // Pinning/shoving target into a San Francisco building wall deals bonus crunch damage!
        if (isChase && spd > 9 && this.target.pos.distanceTo(this.player.pos) < 12) {
          this.target.takeDamage(spd * 0.45);
          this.hud.showCallout('WALL CRUSH!');
        }
      });
    }

    // Update Civilian SF Traffic
    const allVehicles: Vehicle[] = [this.player, ...this.traffic.map((t) => t.vehicle)];
    if (this.target.visual.root.visible) allVehicles.push(this.target);

    for (const t of this.traffic) {
      const ti = t.ai.computeInput(t.vehicle, allVehicles);
      t.vehicle.update(dt, ti, this.city.colliders, this.wetness);
    }

    // Vehicle-to-Vehicle Collisions: Player vs Target (Core Bonnie & Collide loop!)
    if (isChase) {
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

        // Stunt Director dynamic radio reactions
        if (!this.midCueTriggered && this.target.hp < 65 && this.target.hp > 25) {
          this.midCueTriggered = true;
          this.hud.showRadio('Beautiful smash! Stay on its bumper and box it into a corner!', 3600);
        } else if (!this.lowCueTriggered && this.target.hp <= 28 && this.target.hp > 0) {
          this.lowCueTriggered = true;
          this.hud.showRadio("It's smoking black — one more heavy ram will finish it off!", 3600);
        }
      }
    }

    // Player & Target vs Civilian Traffic collisions
    for (const t of this.traffic) {
      const pEvt = resolveVehicleCollision(this.player, t.vehicle);
      if (pEvt) {
        this.player.takeDamage(pEvt.damageToA * 0.5);
        this.particles.emitSparks(pEvt.point, 16, 0.9);
        this.audio.playCrash(pEvt.closingSpeed / 28, false);
        this.gameFeel.triggerImpact(Math.min(0.45, pEvt.closingSpeed / 30), false);
      }
      if (this.target.visual.root.visible) {
        const tEvt = resolveVehicleCollision(this.target, t.vehicle);
        if (tEvt) {
          this.particles.emitSparks(tEvt.point, 10, 0.7);
        }
      }
    }

    // Destructible SF Street Props (Hydrants, Mailboxes, Crates, Cones)
    const activeRamCars = this.target.visual.root.visible ? [this.player, this.target] : [this.player];
    for (const car of activeRamCars) {
      this.props.checkVehicleCollision(car.pos, car.vel, car.radius, (prop, spd) => {
        if (car === this.player) {
          this.audio.playPropSmash(prop.kind === 'hydrant');
          if (prop.kind === 'hydrant') {
            this.hud.showCallout('HYDRANT BLAST!');
          }
          this.gameFeel.triggerImpact(Math.min(0.22, spd / 55), false);
        }
        this.particles.emitSparks(prop.pos, 8, 0.65);
      });
    }
    this.props.update(dt, (origin) => {
      if (Math.random() < 0.75) this.particles.emitWaterJet(origin);
    });

    // Dodging SF Pedestrians
    this.pedestrians.update(
      dt,
      activeRamCars.map((c) => ({ pos: c.pos, vel: c.vel }))
    );

    // VFX: Tire Drift Smoke, Skid Marks, Nitro Exhaust, and Engine Damage Smoke
    this.smokeAccum += dt;
    this.skidAccum += dt;
    if (this.smokeAccum > 0.045) {
      this.smokeAccum = 0;

      // Player tire smoke & nitro
      if (this.player.grounded && this.player.slipAmount > 0.35 && this.player.speedMps > 6) {
        const rear = this.player.pos
          .clone()
          .add(new THREE.Vector3(-Math.sin(this.player.yaw) * 1.6, 0.25, -Math.cos(this.player.yaw) * 1.6));
        this.particles.emitTireSmoke(rear, this.player.vel);
      }
      if (playerInput.nitro && this.player.nitro > 2 && playerInput.throttle > 0.1) {
        const backDir = new THREE.Vector3(-Math.sin(this.player.yaw), 0, -Math.cos(this.player.yaw));
        const exhaust = this.player.pos.clone().addScaledVector(backDir, this.player.spec.length * 0.52);
        exhaust.y += 0.45;
        this.particles.emitNitroFlame(exhaust, backDir);
      }

      // Progressive engine smoke & leaking oil slicks on damaged vehicles
      for (const car of activeRamCars) {
        const hpRatio = car.hp / car.spec.maxHp;
        if (hpRatio < 0.75) {
          const hoodPos = car.pos
            .clone()
            .add(new THREE.Vector3(Math.sin(car.yaw) * 1.4, 1.15, Math.cos(car.yaw) * 1.4));
          this.particles.emitDamagePlume(hoodPos, hpRatio);
        }
        if (car === this.target && hpRatio < 0.55 && car.speedMps > 2 && Math.random() < 0.45) {
          this.particles.stampOilSlick(car.pos.x, car.pos.z);
        }
      }
    }

    if (this.skidAccum > 0.055 && this.player.grounded && this.player.slipAmount > 0.42 && this.player.speedMps > 7) {
      this.skidAccum = 0;
      const sx = Math.sin(this.player.yaw);
      const cz = Math.cos(this.player.yaw);
      const halfTrack = this.player.spec.width * 0.42;
      const back = this.player.spec.length * 0.31;
      this.particles.stampSkidMark(
        this.player.pos.x - sx * back + cz * halfTrack,
        this.player.pos.z - cz * back - sx * halfTrack,
        this.player.yaw
      );
      this.particles.stampSkidMark(
        this.player.pos.x - sx * back - cz * halfTrack,
        this.player.pos.z - cz * back + sx * halfTrack,
        this.player.yaw
      );
    }

    this.particles.update(dt);

    // Update procedural V8 / Bus audio
    this.audio.updateEngine(
      this.player.rpm,
      playerInput.throttle,
      this.player.slipAmount,
      this.state === 'playing' || this.state === 'cruise'
    );

    // Mission Win / Fail checks
    if (isChase) {
      this.elapsedTime += dt;
      this.remainingTime -= dt;

      if (this.target.hp <= 0) {
        this.particles.emitSparks(this.target.pos.clone().add(new THREE.Vector3(0, 1, 0)), 48, 1.6);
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
      } else if (this.player.inWater) {
        this.particles.emitSplash(this.player.pos);
        this.hud.flashScreen('water-flash');
        this.finishMission(
          false,
          'MISSION FAILED',
          'SLEEP WITH THE FISHES!',
          'You plunged off the Embarcadero into San Francisco Bay. Watch the waterfront edge!'
        );
      } else if (this.player.hp <= 0) {
        this.hud.flashScreen('damage-flash');
        this.finishMission(
          false,
          'MISSION FAILED',
          'STUNT CAR TOTALED!',
          'Your vehicle took too much punishment. Aim clean T-bones and PIT slams to protect your front end.'
        );
      } else if (this.remainingTime <= 0) {
        this.remainingTime = 0;
        this.finishMission(
          false,
          'MISSION FAILED',
          "TIME'S UP!",
          'The getaway car slipped through downtown San Francisco before you could stop it.'
        );
      }
    } else if (this.state === 'cruise' && this.player.inWater) {
      // Respawn cleanly onto Embarcadero in Free Cruise
      this.particles.emitSplash(this.player.pos);
      this.hud.flashScreen('water-flash');
      this.hud.showCallout('SLEEP WITH THE FISHES!');
      this.player.reset(3 * BLOCK_STRIDE, this.player.pos.z, Math.PI);
    }
  }

  private loop = (): void => {
    requestAnimationFrame(this.loop);

    const now = performance.now();
    const rawDtMs = now - this.lastFrameTime;
    this.lastFrameTime = now;
    const dt = Math.min(0.05, rawDtMs / 1000);

    this.stepSimulation(dt);

    // Update Camera Rig & Focus Lighting
    const showTargetArrow = this.state === 'playing' || this.state === 'countdown';
    this.gameFeel.updateCamera(
      dt,
      this.player,
      showTargetArrow ? this.target : null,
      this.pipeline.camera,
      this.state === 'menu'
    );

    const speedNorm = THREE.MathUtils.clamp((this.player.speedMps - 14) / 42, 0, 1.1);
    const sunQueryOrigin = this.player.pos.clone().add(new THREE.Vector3(0, 1.6, 0));
    const bvhInShadow = this.bvh.isOccluded(sunQueryOrigin, this.pipeline.sunDirection, 320);

    this.pipeline.updateFocusTarget(
      this.player.pos,
      dt,
      this.state === 'menu' ? 0 : speedNorm,
      this.gameFeel.impactPulse,
      this.player.visual.root,
      bvhInShadow
    );

    const stats = this.pipeline.render(rawDtMs);

    // Update HUD & Minimap
    if (this.state !== 'menu') {
      const targetVisible = this.target.visual.root.visible;
      this.minimap.render(
        this.player,
        targetVisible ? this.target : null,
        this.traffic.map((t) => t.vehicle)
      );

      this.hud.updateTelemetry({
        remainingSec: this.remainingTime,
        targetHpPct: (this.target.hp / this.target.spec.maxHp) * 100,
        targetDistM: this.player.pos.distanceTo(this.target.pos),
        hits: this.totalHits,
        mph: this.player.mph,
        gear: this.player.gear,
        rpm: this.player.rpm,
        nitroPct: this.player.nitro,
        playerHpPct: (this.player.hp / this.player.spec.maxHp) * 100,
        district: getDistrictName(this.player.pos.x, this.player.pos.z),
        stats,
      });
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
  }

  private runBVHPathTrace(): void {
    // Sync dynamic TLAS boxes for player, target, and traffic
    const dynCars = [this.player, ...(this.target.visual.root.visible ? [this.target] : [])];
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

new UptownSanityGame();
