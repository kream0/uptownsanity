import {
  AAMode,
  ColorGradePreset,
  FrameStats,
  GraphicsSettings,
  QualityPreset,
  QualityTier,
  ShadowQuality,
  TimeOfDay,
  ToneMapMode,
  WeatherMode,
} from '../engine/RenderPipeline';
import { VehiclePresetId } from '../gameplay/CarBuilder';
import { GameModeId } from '../gameplay/GameModes';
import { CameraMode } from '../vfx/GameFeel';
import { TachometerCanvas } from './TachometerCanvas';

export interface MissionConfig {
  mode: GameModeId;
  vehicle: VehiclePresetId;
  difficulty: 'amateur' | 'pro';
  tod: TimeOfDay;
}

export interface ResultData {
  victory: boolean;
  badge: string;
  title: string;
  description: string;
  elapsedSec: number;
  hits: number;
  peakImpactMph: number;
  chassisPct: number;
}

export function formatTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const hundredths = Math.floor((clamped - Math.floor(clamped)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

interface VehicleOption {
  id: VehiclePresetId;
  name: string;
  spec: string;
  swatch: string;
}

const VEHICLES: VehicleOption[] = [
  { id: 'mustang', name: "'68 FASTBACK GT", spec: '121 MPH · BULLITT SPEC', swatch: '#1b4332' },
  { id: 'interceptor', name: 'SFPD INTERCEPTOR', spec: '125 MPH · PUSHBAR RAM', swatch: '#1d2939' },
  { id: 'panoz', name: '458 SPIDER GT', spec: '148 MPH · ITALIAN V8 SUPERCAR', swatch: '#b91c1c' },
  { id: 'vintage', name: '30s GP RACER', spec: '116 MPH · VINTAGE OPEN-WHEEL', swatch: '#991b1b' },
  { id: 'cab', name: 'SF YELLOW CAB', spec: 'NIMBLE DRIFT · QUICK TURN', swatch: '#eab308' },
  { id: 'bus', name: 'MUNI CITY BUS', spec: 'HEAVY WRECKING BALL', swatch: '#b91c1c' },
];

const MODES: Array<{
  id: Exclude<GameModeId, 'cruise'>;
  name: string;
  spec: string;
  sub: string;
  quote: string;
}> = [
  {
    id: 'bonnie',
    name: 'BONNIE & COLLIDE',
    spec: 'TAKEDOWN MISSION',
    sub: 'LESSON 06 &mdash; <strong>BONNIE &amp; COLLIDE</strong> &middot; OPEN-CITY TAKEDOWN',
    quote:
      "Smash the fleeing '68 getaway muscle car into submission across Market & Embarcadero before the clock hits zero.",
  },
  {
    id: 'blitz',
    name: 'GOLDEN GATE BLITZ',
    spec: '6 HILL CHECKPOINTS',
    sub: 'BLITZ RACE &mdash; <strong>GOLDEN GATE RUSH</strong> &middot; 6 SAN FRANCISCO CHECKPOINTS',
    quote:
      'Floor it across Chinatown Gate, Russian Hill, and Nob Hill — catch big air over the crests and tag all 6 checkpoints!',
  },
  {
    id: 'heat',
    name: 'THE HEAT IS ON',
    spec: 'OUTRUN SFPD PURSUIT',
    sub: 'LESSON 05 &mdash; <strong>THE HEAT IS ON</strong> &middot; SFPD PURSUIT ESCAPE',
    quote:
      'Two SFPD Interceptors are locked onto your rear bumper. Shake them through Financial District canyons and reach Pier Safehouse!',
  },
];

const DIFFS: Array<{ id: 'amateur' | 'pro'; name: string; spec: string }> = [
  { id: 'amateur', name: 'AMATEUR', spec: '95 SEC CLOCK' },
  { id: 'pro', name: 'PRO', spec: '70 SEC CLOCK' },
];

const QUALITY_PRESETS: Array<{ id: QualityPreset; label: string }> = [
  { id: 'auto', label: 'AUTO' },
  { id: 'ultra', label: 'ULTRA' },
  { id: 'high', label: 'HIGH' },
  { id: 'medium', label: 'MEDIUM' },
  { id: 'low', label: 'LOW' },
];

const TODS: Array<{ id: TimeOfDay; name: string; spec: string; short: string }> = [
  { id: 'golden', name: 'GOLDEN HOUR', spec: '3800K SUNSET', short: 'GOLDEN 3800K' },
  { id: 'noon', name: 'SF HIGH NOON', spec: '5800K COASTAL', short: 'NOON 5800K' },
  { id: 'dusk', name: 'BAY FOG DUSK', spec: '3100K TWILIGHT', short: 'DUSK 3100K' },
  { id: 'night', name: 'MIDNIGHT SF', spec: 'MOONLIT STREETS', short: 'NIGHT MOON' },
];

const WEATHERS: Array<{ id: WeatherMode; label: string }> = [
  { id: 'clear', label: 'CLEAR COAST' },
  { id: 'foggy', label: 'SF BAY FOG' },
  { id: 'rain', label: 'RAIN & PUDDLES' },
];

const SHADOWS: Array<{ id: ShadowQuality; label: string }> = [
  { id: 'high', label: 'CSM 1536' },
  { id: 'med', label: 'SOFT 1024' },
  { id: 'off', label: 'OFF' },
];

const TONEMAPS: Array<{ id: ToneMapMode; label: string }> = [
  { id: 'agx', label: 'AgX FILMIC' },
  { id: 'aces', label: 'ACES FILMIC' },
  { id: 'reinhard', label: 'REINHARD' },
];

const LUTS: Array<{ id: ColorGradePreset; label: string }> = [
  { id: 'standard', label: 'NATURAL' },
  { id: 'bullitt68', label: "BULLITT '68" },
  { id: 'caligold', label: 'CALI GOLD' },
  { id: 'baynoir', label: 'BAY NOIR' },
];

const AAS: Array<{ id: AAMode; label: string }> = [
  { id: 'smaa', label: 'SMAA' },
  { id: 'fxaa', label: 'FXAA' },
  { id: 'off', label: 'MSAA DIRECT' },
];

const SCALES: Array<{ val: number; label: string }> = [
  { val: 1, label: '100% NATIVE' },
  { val: 0.85, label: '85% DYNAMIC' },
  { val: 0.72, label: '72% PERF' },
];

const CAMERAS: Array<{ id: CameraMode; label: string }> = [
  { id: 'chase', label: 'CHASE CAM' },
  { id: 'hood', label: 'STUNT HOOD' },
  { id: 'cinematic', label: 'ACTION CAM' },
];

export class HUDController {
  public config: MissionConfig = {
    mode: 'bonnie',
    vehicle: 'mustang',
    difficulty: 'amateur',
    tod: 'golden',
  };

  private tacho: TachometerCanvas;
  private activeQualityTier: QualityTier = 'high';
  private gfxState: GraphicsSettings = {
    qualityPreset: 'auto',
    tod: 'golden',
    weather: 'clear',
    fogDensity: 28,
    shadows: 'med',
    giProbes: true,
    practicalLights: true,
    lensflare: true,
    toneMap: 'agx',
    colorGrade: 'standard',
    exposure: 0.9,
    autoExposure: true,
    bloom: true,
    gtao: false,
    dof: false,
    lensFx: false,
    aaMode: 'fxaa',
    renderScale: 1,
    focalLengthMm: 28,
  };
  private cameraMode: CameraMode = 'chase';
  private minimapExpanded = false;

  private hudEl = document.getElementById('hud')!;
  private menuEl = document.getElementById('menu-overlay')!;
  private resultEl = document.getElementById('result-overlay')!;
  private gfxDrawerEl = document.getElementById('gfx-drawer')!;
  private screenFxEl = document.getElementById('screen-fx')!;

  private timerPlateEl = document.getElementById('timer-plate')!;
  private timerValEl = document.getElementById('hud-timer')!;
  private targetPlateEl = document.getElementById('target-plate')!;
  private objLabelEl = document.getElementById('hud-obj-label')!;
  private targetDistEl = document.getElementById('hud-target-dist')!;
  private targetBarEl = document.getElementById('hud-target-bar')!;
  private targetHpEl = document.getElementById('hud-target-hp')!;
  private targetStageEl = document.getElementById('hud-target-stage')!;
  private hitsEl = document.getElementById('hud-hits-count')!;
  private missionNameEl = document.querySelector('.hud-mission-name') as HTMLElement;
  private modeCodeEl = document.getElementById('hud-mode-code')!;
  private bonusNumEl = document.getElementById('hud-bonus-num')!;
  private bonusLabelEl = document.getElementById('hud-bonus-label')!;
  private districtEl = document.getElementById('hud-district')!;

  private countdownEl = document.getElementById('hud-countdown')!;
  private calloutEl = document.getElementById('hud-impact-callout')!;
  private radioBannerEl = document.getElementById('hud-radio-banner')!;
  private radioTextEl = document.getElementById('hud-radio-text')!;

  private perfFpsEl = document.getElementById('perf-fps')!;
  private perfMsEl = document.getElementById('perf-ms')!;
  private perfCallsEl = document.getElementById('perf-calls')!;
  private statFpsEl = document.getElementById('stat-fps')!;
  private statDcEl = document.getElementById('stat-dc')!;
  private statKelvinEl = document.getElementById('stat-kelvin')!;
  private statLuxEl = document.getElementById('stat-lux')!;

  private btnAudio = document.getElementById('btn-toggle-audio') as HTMLButtonElement;
  private btnMusic = document.getElementById('btn-toggle-music') as HTMLButtonElement;

  private calloutTimeout = 0;
  private radioTimeout = 0;
  private flashTimeout = 0;
  private onMinimapExpandChange?: (expanded: boolean) => void;

  constructor(callbacks: {
    onStartMission: (cfg: MissionConfig) => void;
    onStartCruise: (cfg: MissionConfig) => void;
    onRetry: () => void;
    onBackMenu: () => void;
    onPreviewVehicle: (vehicle: VehiclePresetId) => void;
    onGraphicsChange: (partial: Partial<GraphicsSettings>) => void;
    onCameraChange: (mode: CameraMode) => void;
    onToggleAudio: () => boolean;
    onToggleMusic: () => boolean;
    onOpenPhotoMode: () => void;
    onMinimapZoom?: (expanded: boolean) => void;
  }) {
    this.tacho = new TachometerCanvas(document.getElementById('tacho-canvas') as HTMLCanvasElement);
    this.onMinimapExpandChange = callbacks.onMinimapZoom;

    // 1. Showroom Bottom Console Dock Steppers
    const bindDock = (dockKey: string, handler: (dir: number) => void) => {
      document.querySelectorAll(`.dock-slot[data-dock="${dockKey}"] .dock-arrow`).forEach((btn) => {
        btn.addEventListener('click', () => {
          handler(Number((btn as HTMLElement).dataset.dir));
        });
      });
    };

    bindDock('vehicle', (dir) => {
      const idx = VEHICLES.findIndex((v) => v.id === this.config.vehicle);
      const next = VEHICLES[(idx + dir + VEHICLES.length) % VEHICLES.length];
      this.config.vehicle = next.id;
      this.renderShowroomDock();
      callbacks.onPreviewVehicle(next.id);
    });

    bindDock('mode', (dir) => {
      const idx = MODES.findIndex((m) => m.id === this.config.mode);
      const safeIdx = idx < 0 ? 0 : idx;
      const next = MODES[(safeIdx + dir + MODES.length) % MODES.length];
      this.config.mode = next.id;
      this.renderShowroomDock();
    });

    bindDock('difficulty', (dir) => {
      const idx = DIFFS.findIndex((d) => d.id === this.config.difficulty);
      const next = DIFFS[(idx + dir + DIFFS.length) % DIFFS.length];
      this.config.difficulty = next.id;
      this.renderShowroomDock();
    });

    bindDock('tod', (dir) => {
      const idx = TODS.findIndex((t) => t.id === this.config.tod);
      const next = TODS[(idx + dir + TODS.length) % TODS.length];
      this.config.tod = next.id;
      this.gfxState.tod = next.id;
      this.renderShowroomDock();
      this.renderEngineBladeValues();
      callbacks.onGraphicsChange({ tod: next.id });
    });

    this.renderShowroomDock();

    // 2. Primary Action Buttons
    document.getElementById('btn-start-mission')!.addEventListener('click', () => {
      callbacks.onStartMission({ ...this.config });
    });
    document.getElementById('btn-free-cruise')!.addEventListener('click', () => {
      callbacks.onStartCruise({ ...this.config, mode: 'cruise' });
    });
    document.getElementById('btn-retry')!.addEventListener('click', () => {
      callbacks.onRetry();
    });
    document.getElementById('btn-back-menu')!.addEventListener('click', () => {
      callbacks.onBackMenu();
    });

    // 3. Top-Right HUD Prompts
    document.getElementById('btn-toggle-gfx')!.addEventListener('click', () => {
      this.toggleGraphicsDrawer();
    });
    document.getElementById('btn-hud-photo')!.addEventListener('click', () => {
      callbacks.onOpenPhotoMode();
    });
    document.getElementById('btn-close-gfx')!.addEventListener('click', () => {
      this.gfxDrawerEl.classList.add('hidden');
    });
    document.getElementById('btn-open-photo')!.addEventListener('click', () => {
      callbacks.onOpenPhotoMode();
    });
    this.btnAudio.addEventListener('click', () => {
      const muted = callbacks.onToggleAudio();
      this.btnAudio.textContent = muted ? 'SFX: OFF' : 'SFX: ON';
    });
    this.btnMusic.addEventListener('click', () => {
      const on = callbacks.onToggleMusic();
      this.btnMusic.textContent = on ? 'MUS: ON' : 'MUS: OFF';
    });

    // 4. Console-Style Engine Settings < STEPPER > Bindings
    document.querySelectorAll('#gfx-drawer .stepper-row').forEach((row) => {
      const setting = (row as HTMLElement).dataset.setting!;
      row.querySelectorAll('.step-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const dir = Number((btn as HTMLElement).dataset.dir);
          this.stepEngineSetting(setting, dir, callbacks.onGraphicsChange, callbacks.onCameraChange);
        });
      });
    });

    this.renderEngineBladeValues();
  }

  public cycleShowroomVehicle(dir: number, onPreview: (v: VehiclePresetId) => void): void {
    const idx = VEHICLES.findIndex((v) => v.id === this.config.vehicle);
    const next = VEHICLES[(idx + dir + VEHICLES.length) % VEHICLES.length];
    this.config.vehicle = next.id;
    this.renderShowroomDock();
    onPreview(next.id);
  }

  private renderShowroomDock(): void {
    const v = VEHICLES.find((x) => x.id === this.config.vehicle) ?? VEHICLES[0];
    document.getElementById('dock-veh-name')!.textContent = v.name;
    document.getElementById('dock-veh-spec')!.textContent = v.spec;
    (document.getElementById('dock-veh-swatch') as HTMLElement).style.background = v.swatch;

    const m = MODES.find((x) => x.id === this.config.mode) ?? MODES[0];
    document.getElementById('dock-mode-name')!.textContent = m.name;
    document.getElementById('dock-mode-spec')!.textContent = m.spec;
    document.getElementById('menu-mode-subtitle')!.innerHTML = m.sub;
    document.getElementById('menu-director-quote')!.textContent = m.quote;

    const d = DIFFS.find((x) => x.id === this.config.difficulty) ?? DIFFS[0];
    document.getElementById('dock-diff-name')!.textContent = d.name;
    document.getElementById('dock-diff-spec')!.textContent = d.spec;

    const t = TODS.find((x) => x.id === this.config.tod) ?? TODS[0];
    document.getElementById('dock-tod-name')!.textContent = t.name;
    document.getElementById('dock-tod-spec')!.textContent = t.spec;
  }

  private stepEngineSetting(
    setting: string,
    dir: number,
    onGraphicsChange: (partial: Partial<GraphicsSettings>) => void,
    onCameraChange: (mode: CameraMode) => void
  ): void {
    const cycle = <T>(arr: T[], cur: T): T => {
      const i = arr.indexOf(cur);
      return arr[(i + dir + arr.length) % arr.length];
    };

    switch (setting) {
      case 'qualityPreset': {
        const cur = this.gfxState.qualityPreset ?? 'auto';
        const next = cycle(QUALITY_PRESETS.map((x) => x.id), cur);
        this.gfxState.qualityPreset = next;
        onGraphicsChange({ qualityPreset: next });
        break;
      }
      case 'tod': {
        const next = cycle(TODS.map((x) => x.id), this.gfxState.tod);
        this.gfxState.tod = next;
        this.config.tod = next;
        this.renderShowroomDock();
        onGraphicsChange({ tod: next });
        break;
      }
      case 'weather': {
        const next = cycle(WEATHERS.map((x) => x.id), this.gfxState.weather);
        this.gfxState.weather = next;
        onGraphicsChange({ weather: next });
        break;
      }
      case 'fogDensity': {
        const next = Math.max(0, Math.min(100, Math.round(this.gfxState.fogDensity / 10) * 10 + dir * 10));
        this.gfxState.fogDensity = next;
        onGraphicsChange({ fogDensity: next });
        break;
      }
      case 'shadows': {
        const next = cycle(SHADOWS.map((x) => x.id), this.gfxState.shadows);
        this.gfxState.shadows = next;
        onGraphicsChange({ shadows: next });
        break;
      }
      case 'giProbes': {
        this.gfxState.giProbes = !this.gfxState.giProbes;
        onGraphicsChange({ giProbes: this.gfxState.giProbes });
        break;
      }
      case 'practicalLights': {
        this.gfxState.practicalLights = !this.gfxState.practicalLights;
        onGraphicsChange({ practicalLights: this.gfxState.practicalLights });
        break;
      }
      case 'lensflare': {
        this.gfxState.lensflare = !this.gfxState.lensflare;
        onGraphicsChange({ lensflare: this.gfxState.lensflare });
        break;
      }
      case 'toneMap': {
        const next = cycle(TONEMAPS.map((x) => x.id), this.gfxState.toneMap);
        this.gfxState.toneMap = next;
        onGraphicsChange({ toneMap: next });
        break;
      }
      case 'colorGrade': {
        const next = cycle(LUTS.map((x) => x.id), this.gfxState.colorGrade);
        this.gfxState.colorGrade = next;
        onGraphicsChange({ colorGrade: next });
        break;
      }
      case 'exposure': {
        const next = Math.max(0.6, Math.min(1.6, Number((this.gfxState.exposure + dir * 0.08).toFixed(2))));
        this.gfxState.exposure = next;
        onGraphicsChange({ exposure: next });
        break;
      }
      case 'autoExposure': {
        this.gfxState.autoExposure = !this.gfxState.autoExposure;
        onGraphicsChange({ autoExposure: this.gfxState.autoExposure });
        break;
      }
      case 'bloom': {
        this.gfxState.bloom = !this.gfxState.bloom;
        onGraphicsChange({ bloom: this.gfxState.bloom });
        break;
      }
      case 'gtao': {
        this.gfxState.gtao = !this.gfxState.gtao;
        onGraphicsChange({ gtao: this.gfxState.gtao });
        break;
      }
      case 'dof': {
        this.gfxState.dof = !this.gfxState.dof;
        onGraphicsChange({ dof: this.gfxState.dof });
        break;
      }
      case 'lensFx': {
        this.gfxState.lensFx = !this.gfxState.lensFx;
        onGraphicsChange({ lensFx: this.gfxState.lensFx });
        break;
      }
      case 'aaMode': {
        const next = cycle(AAS.map((x) => x.id), this.gfxState.aaMode);
        this.gfxState.aaMode = next;
        onGraphicsChange({ aaMode: next });
        break;
      }
      case 'renderScale': {
        const next = cycle(SCALES.map((x) => x.val), this.gfxState.renderScale);
        this.gfxState.renderScale = next;
        onGraphicsChange({ renderScale: next });
        break;
      }
      case 'cameraMode': {
        const next = cycle(CAMERAS.map((x) => x.id), this.cameraMode);
        this.cameraMode = next;
        onCameraChange(next);
        break;
      }
    }
    this.renderEngineBladeValues();
  }

  private renderEngineBladeValues(): void {
    const s = this.gfxState;
    const set = (id: string, text: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    const preset = s.qualityPreset ?? 'auto';
    const presetLabel =
      preset === 'auto'
        ? `AUTO (${this.activeQualityTier.toUpperCase()})`
        : preset.toUpperCase();
    set('val-qualityPreset', presetLabel);
    set('val-tod', TODS.find((x) => x.id === s.tod)?.short ?? s.tod.toUpperCase());
    set('val-weather', WEATHERS.find((x) => x.id === s.weather)?.label ?? s.weather.toUpperCase());
    set('val-fogDensity', `${Math.round(s.fogDensity)}%`);
    set('val-shadows', SHADOWS.find((x) => x.id === s.shadows)?.label ?? s.shadows.toUpperCase());
    set('val-giProbes', s.giProbes ? 'ON' : 'OFF');
    set('val-practicalLights', s.practicalLights ? 'ON' : 'OFF');
    set('val-lensflare', s.lensflare ? 'ON' : 'OFF');
    set('val-toneMap', TONEMAPS.find((x) => x.id === s.toneMap)?.label ?? s.toneMap.toUpperCase());
    set('val-colorGrade', LUTS.find((x) => x.id === s.colorGrade)?.label ?? s.colorGrade.toUpperCase());
    set('val-exposure', s.exposure.toFixed(2));
    set('val-autoExposure', s.autoExposure ? 'ON' : 'OFF');
    set('val-bloom', s.bloom ? 'ON' : 'OFF');
    set('val-gtao', s.gtao ? 'ON' : 'OFF');
    set('val-dof', s.dof ? 'ON' : 'OFF');
    set('val-lensFx', s.lensFx ? 'ON' : 'OFF');
    set('val-aaMode', AAS.find((x) => x.id === s.aaMode)?.label ?? s.aaMode.toUpperCase());
    set('val-renderScale', SCALES.find((x) => Math.abs(x.val - s.renderScale) < 0.05)?.label ?? `${Math.round(s.renderScale * 100)}%`);
    set('val-cameraMode', CAMERAS.find((x) => x.id === this.cameraMode)?.label ?? this.cameraMode.toUpperCase());
  }

  public showMenu(): void {
    this.menuEl.classList.remove('hidden');
    this.hudEl.classList.add('hidden');
    this.resultEl.classList.add('hidden');
    this.gfxDrawerEl.classList.add('hidden');
  }

  public showHUD(mode: GameModeId): void {
    this.menuEl.classList.add('hidden');
    this.resultEl.classList.add('hidden');
    this.hudEl.classList.remove('hidden');
    const isCruise = mode === 'cruise';
    this.targetPlateEl.classList.toggle('hidden', isCruise);
    this.timerPlateEl.classList.toggle('hidden', isCruise);

    if (mode === 'bonnie') {
      this.missionNameEl.textContent = 'BONNIE & COLLIDE';
      this.modeCodeEl.textContent = 'CHASE';
      this.objLabelEl.textContent = 'TARGET INTEGRITY';
      this.targetStageEl.textContent = "TAKEDOWN TARGET: GETAWAY '68 CHARGER";
      this.bonusNumEl.textContent = 'STUNT SCHOOL';
      this.bonusLabelEl.textContent = 'LESSON 06';
    } else if (mode === 'blitz') {
      this.missionNameEl.textContent = 'GOLDEN GATE BLITZ';
      this.modeCodeEl.textContent = 'RACE';
      this.objLabelEl.textContent = 'BLITZ PROGRESS';
      this.targetStageEl.textContent = 'CHECKPOINT RUN: SAN FRANCISCO';
      this.bonusNumEl.textContent = 'BLITZ';
      this.bonusLabelEl.textContent = '6 CHECKPOINTS';
    } else if (mode === 'heat') {
      this.missionNameEl.textContent = 'THE HEAT IS ON';
      this.modeCodeEl.textContent = 'PURSUIT';
      this.objLabelEl.textContent = 'ESCAPE TO SAFEHOUSE';
      this.targetStageEl.textContent = 'SFPD INTERCEPTORS IN PURSUIT';
      this.bonusNumEl.textContent = '2 UNITS';
      this.bonusLabelEl.textContent = 'EVADE & ESCAPE';
    } else {
      this.missionNameEl.textContent = 'FREE CRUISE SF';
      this.modeCodeEl.textContent = 'ROAM';
      this.bonusNumEl.textContent = 'OPEN CITY';
      this.bonusLabelEl.textContent = 'SAN FRANCISCO';
    }
  }

  public showResult(data: ResultData): void {
    this.resultEl.classList.remove('hidden');
    const badge = document.getElementById('result-badge')!;
    badge.textContent = data.badge;
    badge.classList.toggle('failed', !data.victory);
    document.getElementById('result-title')!.textContent = data.title;
    document.getElementById('result-desc')!.textContent = data.description;
    document.getElementById('res-time')!.textContent = formatTime(data.elapsedSec);
    document.getElementById('res-hits')!.textContent = String(data.hits);
    document.getElementById('res-peak')!.textContent = `${data.peakImpactMph} MPH`;
    document.getElementById('res-hp')!.textContent = `${Math.round(data.chassisPct)}%`;
  }

  public hideResult(): void {
    this.resultEl.classList.add('hidden');
  }

  public toggleGraphicsDrawer(): void {
    this.gfxDrawerEl.classList.toggle('hidden');
  }

  public toggleMinimapExpanded(): void {
    this.minimapExpanded = !this.minimapExpanded;
    this.onMinimapExpandChange?.(this.minimapExpanded);
  }

  public syncCameraSelector(mode: CameraMode): void {
    this.cameraMode = mode;
    this.renderEngineBladeValues();
  }

  public syncGraphicsControls(s: GraphicsSettings, activeTier?: QualityTier): void {
    this.gfxState = { ...s };
    if (activeTier) {
      this.activeQualityTier = activeTier;
    }
    this.config.tod = s.tod;
    this.renderShowroomDock();
    this.renderEngineBladeValues();
  }

  public setCountdown(text: string | null): void {
    if (!text) {
      this.countdownEl.classList.add('hidden');
      return;
    }
    this.countdownEl.classList.remove('hidden');
    this.countdownEl.textContent = text;
    this.countdownEl.style.animation = 'none';
    void this.countdownEl.offsetWidth;
    this.countdownEl.style.animation = '';
  }

  public showCallout(text: string): void {
    window.clearTimeout(this.calloutTimeout);
    this.calloutEl.textContent = text;
    this.calloutEl.classList.remove('hidden');
    this.calloutEl.style.animation = 'none';
    void this.calloutEl.offsetWidth;
    this.calloutEl.style.animation = '';
    this.calloutTimeout = window.setTimeout(() => {
      this.calloutEl.classList.add('hidden');
    }, 1350);
  }

  public showRadio(message: string, durationMs = 4500): void {
    window.clearTimeout(this.radioTimeout);
    this.radioTextEl.textContent = message;
    this.radioBannerEl.classList.remove('hidden');
    this.radioTimeout = window.setTimeout(() => {
      this.radioBannerEl.classList.add('hidden');
    }, durationMs);
  }

  public flashScreen(kind: 'hit-flash' | 'damage-flash' | 'water-flash'): void {
    window.clearTimeout(this.flashTimeout);
    this.screenFxEl.className = kind;
    this.flashTimeout = window.setTimeout(() => {
      this.screenFxEl.className = '';
    }, 180);
  }

  public updateTelemetry(data: {
    remainingSec: number;
    targetHpPct: number;
    targetDistM: number;
    hits: number;
    objLeftText?: string;
    objRightText?: string;
    mph: number;
    gear: number;
    rpm: number;
    nitroPct: number;
    playerHpPct: number;
    driftScore?: number;
    driftAngleDeg?: number;
    district: string;
    stats: FrameStats;
  }): void {
    this.timerValEl.textContent = formatTime(data.remainingSec);
    this.timerPlateEl.classList.toggle('urgent', data.remainingSec <= 15);

    const tHp = Math.max(0, Math.min(100, Math.round(data.targetHpPct)));
    this.targetBarEl.style.width = `${tHp}%`;
    this.targetHpEl.textContent = data.objLeftText ?? `${tHp}%`;
    this.targetDistEl.textContent = `${Math.round(data.targetDistM)}m`;
    this.hitsEl.textContent = data.objRightText ?? `HITS: ${data.hits}`;
    if (!data.objRightText) {
      const stage = tHp > 65 ? 'STAGE 1 — PURSUIT' : tHp > 30 ? 'STAGE 2 — DAMAGED' : 'STAGE 3 — CRITICAL';
      this.targetStageEl.textContent = `TAKEDOWN TARGET: ${stage}`;
    } else {
      this.targetStageEl.textContent = data.objRightText;
    }

    // Live Drift Score & Slip Angle in amber kinetic ribbon!
    if ((data.driftScore ?? 0) >= 20) {
      this.bonusNumEl.textContent = `+${Math.round(data.driftScore!)}`;
      this.bonusLabelEl.textContent = `DRIFT · ${Math.round(Math.abs(data.driftAngleDeg ?? 0))}°`;
    } else {
      this.bonusNumEl.textContent = 'SF STUNT';
      this.bonusLabelEl.textContent = 'SPACE TO DRIFT';
    }

    // Render High-DPI Analog Tachometer + Digital MPH + Cyan Nitro Arc + Car Chassis Schematic!
    this.tacho.render({
      mph: data.mph,
      rpm: data.rpm,
      gear: data.gear,
      nitroPct: data.nitroPct,
      playerHpPct: data.playerHpPct,
    });

    this.districtEl.textContent = data.district;

    this.perfFpsEl.textContent = `${data.stats.fps} FPS`;
    this.perfMsEl.textContent = `${data.stats.frameMs.toFixed(1)}ms`;
    this.perfCallsEl.textContent = `${data.stats.drawCalls} DC`;

    this.statFpsEl.textContent = `${data.stats.fps} / ${data.stats.frameMs.toFixed(0)}ms`;
    this.statDcEl.textContent = `${data.stats.drawCalls} / ${(data.stats.triangles / 1000).toFixed(0)}k`;
    this.statKelvinEl.textContent = `${data.stats.kelvin}K`;
    const luxStr = data.stats.lux >= 1000 ? `${(data.stats.lux / 1000).toFixed(0)}k` : String(data.stats.lux);
    this.statLuxEl.textContent = `${luxStr} / EV${data.stats.ev100}`;
  }
}
