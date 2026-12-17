import {
  AAMode,
  ColorGradePreset,
  FrameStats,
  GraphicsSettings,
  ShadowQuality,
  TimeOfDay,
  ToneMapMode,
  WeatherMode,
} from '../engine/RenderPipeline';
import { VehiclePresetId } from '../gameplay/CarBuilder';
import { GameModeId } from '../gameplay/GameModes';
import { CameraMode } from '../vfx/GameFeel';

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

const MODE_COPY: Record<Exclude<GameModeId, 'cruise'>, { sub: string; quote: string }> = {
  bonnie: {
    sub: 'Lesson 06: <strong>Bonnie &amp; Collide</strong> &mdash; San Francisco Open-City Takedown',
    quote:
      "Our action hero needs to stop a fleeing getaway car on Market & Embarcadero, so we're gonna let you, the Stunt Driver, do the stopping. Smash it into submission before the clock runs dry!",
  },
  blitz: {
    sub: 'Blitz Race: <strong>Golden Gate Rush</strong> &mdash; 6 San Francisco Hill Checkpoints',
    quote:
      'Floor it across Chinatown Gate, Russian Hill, and Nob Hill! Tag all 6 glowing San Francisco checkpoints before time expires — watch for big air over the crests!',
  },
  heat: {
    sub: 'Lesson 05: <strong>The Heat Is On</strong> &mdash; Outrun SFPD Pursuit Interceptors',
    quote:
      "Two SFPD Interceptors are locked onto your bumper! Shake 'em through the Financial District canyons and reach the Embarcadero Pier Safehouse in one piece!",
  },
};

export class HUDController {
  public config: MissionConfig = {
    mode: 'bonnie',
    vehicle: 'mustang',
    difficulty: 'amateur',
    tod: 'golden',
  };

  private hudEl = document.getElementById('hud')!;
  private menuEl = document.getElementById('menu-overlay')!;
  private resultEl = document.getElementById('result-overlay')!;
  private gfxDrawerEl = document.getElementById('gfx-drawer')!;
  private screenFxEl = document.getElementById('screen-fx')!;
  private minimapFrameEl = document.getElementById('minimap-frame')!;

  private timerPlateEl = document.getElementById('timer-plate')!;
  private timerValEl = document.getElementById('hud-timer')!;
  private targetPlateEl = document.querySelector('.target-plate') as HTMLElement;
  private objLabelEl = document.getElementById('hud-obj-label')!;
  private targetDistEl = document.getElementById('hud-target-dist')!;
  private targetBarEl = document.getElementById('hud-target-bar')!;
  private targetHpEl = document.getElementById('hud-target-hp')!;
  private hitsEl = document.getElementById('hud-hits-count')!;
  private missionNameEl = document.querySelector('.hud-mission-name') as HTMLElement;

  private speedEl = document.getElementById('hud-speed')!;
  private gearEl = document.getElementById('hud-gear')!;
  private rpmBarEl = document.getElementById('hud-rpm-bar')!;
  private boostBarEl = document.getElementById('hud-boost-bar')!;
  private boostPctEl = document.getElementById('hud-boost-pct')!;
  private playerBarEl = document.getElementById('hud-player-bar')!;
  private playerHpEl = document.getElementById('hud-player-hp')!;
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
  private gfxTodSel = document.getElementById('gfx-tod') as HTMLSelectElement;
  private gfxCameraSel = document.getElementById('gfx-camera') as HTMLSelectElement;

  private calloutTimeout = 0;
  private radioTimeout = 0;
  private flashTimeout = 0;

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
  }) {
    document.querySelectorAll('#vehicle-picker .vehicle-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        document
          .querySelectorAll('#vehicle-picker .vehicle-card')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const v = (btn as HTMLElement).dataset.vehicle as VehiclePresetId;
        this.config.vehicle = v;
        callbacks.onPreviewVehicle(v);
      });
    });

    document.querySelectorAll('#mode-picker .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document
          .querySelectorAll('#mode-picker .seg-btn')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const mode = (btn as HTMLElement).dataset.mode as Exclude<GameModeId, 'cruise'>;
        this.config.mode = mode;
        const copy = MODE_COPY[mode];
        document.getElementById('menu-mode-subtitle')!.innerHTML = copy.sub;
        document.getElementById('menu-director-quote')!.innerHTML =
          `<span class="quote-mark">&ldquo;</span> ${copy.quote} <span class="quote-mark">&rdquo;</span>`;
      });
    });

    document.querySelectorAll('#difficulty-picker .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document
          .querySelectorAll('#difficulty-picker .seg-btn')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.config.difficulty = (btn as HTMLElement).dataset.diff as 'amateur' | 'pro';
      });
    });

    document.querySelectorAll('#menu-tod-picker .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document
          .querySelectorAll('#menu-tod-picker .seg-btn')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const tod = (btn as HTMLElement).dataset.tod as TimeOfDay;
        this.config.tod = tod;
        this.gfxTodSel.value = tod;
        callbacks.onGraphicsChange({ tod });
      });
    });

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

    document.getElementById('btn-toggle-gfx')!.addEventListener('click', () => {
      this.toggleGraphicsDrawer();
    });
    document.getElementById('btn-close-gfx')!.addEventListener('click', () => {
      this.gfxDrawerEl.classList.add('hidden');
    });
    document.getElementById('btn-open-photo')!.addEventListener('click', () => {
      callbacks.onOpenPhotoMode();
    });
    this.btnAudio.addEventListener('click', () => {
      const muted = callbacks.onToggleAudio();
      this.btnAudio.textContent = muted ? 'SFX OFF' : 'SFX ON';
    });
    this.btnMusic.addEventListener('click', () => {
      const on = callbacks.onToggleMusic();
      this.btnMusic.textContent = on ? 'MUSIC ON' : 'MUSIC OFF';
    });

    // Graphics Inspector bindings
    this.gfxTodSel.addEventListener('change', () => {
      const tod = this.gfxTodSel.value as TimeOfDay;
      this.config.tod = tod;
      callbacks.onGraphicsChange({ tod });
    });
    (document.getElementById('gfx-weather') as HTMLSelectElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ weather: (e.target as HTMLSelectElement).value as WeatherMode });
    });
    (document.getElementById('gfx-fog') as HTMLInputElement).addEventListener('input', (e) => {
      callbacks.onGraphicsChange({ fogDensity: Number((e.target as HTMLInputElement).value) });
    });
    (document.getElementById('gfx-shadows') as HTMLSelectElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({
        shadows: (e.target as HTMLSelectElement).value as ShadowQuality,
      });
    });
    (document.getElementById('gfx-gi') as HTMLInputElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ giProbes: (e.target as HTMLInputElement).checked });
    });
    (document.getElementById('gfx-practical') as HTMLInputElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ practicalLights: (e.target as HTMLInputElement).checked });
    });
    (document.getElementById('gfx-flare') as HTMLInputElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ lensflare: (e.target as HTMLInputElement).checked });
    });
    (document.getElementById('gfx-tonemap') as HTMLSelectElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ toneMap: (e.target as HTMLSelectElement).value as ToneMapMode });
    });
    (document.getElementById('gfx-lut') as HTMLSelectElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ colorGrade: (e.target as HTMLSelectElement).value as ColorGradePreset });
    });
    (document.getElementById('gfx-exposure') as HTMLInputElement).addEventListener('input', (e) => {
      callbacks.onGraphicsChange({ exposure: Number((e.target as HTMLInputElement).value) / 100 });
    });
    (document.getElementById('gfx-autoexp') as HTMLInputElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ autoExposure: (e.target as HTMLInputElement).checked });
    });
    (document.getElementById('gfx-bloom') as HTMLInputElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ bloom: (e.target as HTMLInputElement).checked });
    });
    (document.getElementById('gfx-gtao') as HTMLInputElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ gtao: (e.target as HTMLInputElement).checked });
    });
    (document.getElementById('gfx-dof') as HTMLInputElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ dof: (e.target as HTMLInputElement).checked });
    });
    (document.getElementById('gfx-lens') as HTMLInputElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ lensFx: (e.target as HTMLInputElement).checked });
    });
    (document.getElementById('gfx-aa') as HTMLSelectElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ aaMode: (e.target as HTMLSelectElement).value as AAMode });
    });
    (document.getElementById('gfx-scale') as HTMLSelectElement).addEventListener('change', (e) => {
      callbacks.onGraphicsChange({ renderScale: Number((e.target as HTMLSelectElement).value) });
    });
    this.gfxCameraSel.addEventListener('change', () => {
      callbacks.onCameraChange(this.gfxCameraSel.value as CameraMode);
    });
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
      this.objLabelEl.textContent = 'TARGET INTEGRITY';
    } else if (mode === 'blitz') {
      this.missionNameEl.textContent = 'GOLDEN GATE BLITZ';
      this.objLabelEl.textContent = 'BLITZ PROGRESS';
    } else if (mode === 'heat') {
      this.missionNameEl.textContent = 'THE HEAT IS ON';
      this.objLabelEl.textContent = 'ESCAPE TO SAFEHOUSE';
    } else {
      this.missionNameEl.textContent = 'FREE CRUISE SF';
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
    this.minimapFrameEl.classList.toggle('expanded');
  }

  public syncCameraSelector(mode: CameraMode): void {
    this.gfxCameraSel.value = mode;
  }

  public syncGraphicsControls(s: GraphicsSettings): void {
    this.gfxTodSel.value = s.tod;
    (document.getElementById('gfx-weather') as HTMLSelectElement).value = s.weather;
    (document.getElementById('gfx-fog') as HTMLInputElement).value = String(s.fogDensity);
    (document.getElementById('gfx-shadows') as HTMLSelectElement).value = s.shadows;
    (document.getElementById('gfx-gi') as HTMLInputElement).checked = s.giProbes;
    (document.getElementById('gfx-practical') as HTMLInputElement).checked = s.practicalLights;
    (document.getElementById('gfx-flare') as HTMLInputElement).checked = s.lensflare;
    (document.getElementById('gfx-tonemap') as HTMLSelectElement).value = s.toneMap;
    (document.getElementById('gfx-lut') as HTMLSelectElement).value = s.colorGrade;
    (document.getElementById('gfx-exposure') as HTMLInputElement).value = String(Math.round(s.exposure * 100));
    (document.getElementById('gfx-autoexp') as HTMLInputElement).checked = s.autoExposure;
    (document.getElementById('gfx-bloom') as HTMLInputElement).checked = s.bloom;
    (document.getElementById('gfx-gtao') as HTMLInputElement).checked = s.gtao;
    (document.getElementById('gfx-dof') as HTMLInputElement).checked = s.dof;
    (document.getElementById('gfx-lens') as HTMLInputElement).checked = s.lensFx;
    (document.getElementById('gfx-aa') as HTMLSelectElement).value = s.aaMode;
    (document.getElementById('gfx-scale') as HTMLSelectElement).value = String(s.renderScale);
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

    this.speedEl.textContent = String(data.mph);
    this.gearEl.textContent = data.gear === 0 ? 'R' : String(data.gear);
    this.rpmBarEl.style.width = `${Math.round(data.rpm * 100)}%`;

    const nPct = Math.round(data.nitroPct);
    this.boostBarEl.style.width = `${nPct}%`;
    this.boostPctEl.textContent = `${nPct}%`;

    const pHp = Math.max(0, Math.round(data.playerHpPct));
    this.playerBarEl.style.width = `${pHp}%`;
    this.playerHpEl.textContent = `${pHp}%`;
    this.playerBarEl.classList.toggle('warn', pHp <= 55 && pHp > 25);
    this.playerBarEl.classList.toggle('danger', pHp <= 25);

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

