/// <reference types="vite/client" />
import * as THREE from 'three';

export type MusicCue = 'showroom' | 'bonnie' | 'pursuit' | 'cruise';

export interface DirectorLineEntry {
  id: string;
  category: string;
  file: string;
  subtitle: string;
}

export interface DirectorPlayOptions {
  interrupt?: boolean;
  cooldownSec?: number;
  fallbackSubtitle?: string;
}

const MUSIC_CUES: readonly MusicCue[] = ['showroom', 'bonnie', 'pursuit', 'cruise'];

/**
 * 100% Sample-Based AAA Spatial Web Audio Engine (Zero Synthetic Oscillators!):
 * - Real recorded Ford Mustang GT V8 dual-layer crossfaded idle + high-RPM roar loops
 *   with warm low-shelf EQ, throttle-load resonant lowpass (420 Hz idle -> 4,800 Hz WOT),
 *   and natural gear-shift pitch drop + intake burble
 * - Real recorded Ferrari F8 Tributo supercar exhaust loop & CC0 Diesel Bus motor loop
 * - 36 Sarcastic Midtown Madness 2 Stunt Director Voiceover lines (Google Cloud Chirp3-HD)
 *   with priority queue, anti-spam cooldowns, -6 dB smooth music ducking & live subtitles
 * - Custom 48 kHz Vertex AI Lyria 2 1968 Bullitt / Lalo Schifrin jazz-funk OST stems
 * - 5 MMAudio 44.1 kHz studio foley layers (Hurst gearshift clunk, V8 downshift burble,
 *   wet rain-asphalt tire spray, suspension landing creak, SF Bay foghorn ambience)
 * - 3D HRTF Spatial Panner + Doppler shift for real recorded police siren & traffic pass-by
 * - Procedural Urban Canyon Convolution Reverb (echoes in Financial District, crisp on Embarcadero)
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;

  // Real recorded multi-layer vehicle engine loops (sample-exact gapless WAVs!)
  private v8IdleSrc: AudioBufferSourceNode | null = null;
  private v8IdleGain: GainNode | null = null;
  private v8RoarSrc: AudioBufferSourceNode | null = null;
  private v8RoarGain: GainNode | null = null;
  private supercarSrc: AudioBufferSourceNode | null = null;
  private supercarGain: GainNode | null = null;
  private busSrc: AudioBufferSourceNode | null = null;
  private busGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineMasterGain: GainNode | null = null;

  // Real recorded looping beds: tire skid, 4-cue Lyria 2 soundtrack, city traffic ambience, 3D HRTF police siren
  private skidSrc: AudioBufferSourceNode | null = null;
  private skidGain: GainNode | null = null;
  private musicSources: Record<MusicCue, AudioBufferSourceNode | null> = {
    showroom: null,
    bonnie: null,
    pursuit: null,
    cruise: null,
  };
  private musicGains: Record<MusicCue, GainNode | null> = {
    showroom: null,
    bonnie: null,
    pursuit: null,
    cruise: null,
  };
  private musicWeights: Record<MusicCue, number> = {
    showroom: 0,
    bonnie: 0,
    pursuit: 0,
    cruise: 0,
  };
  private musicFilter: BiquadFilterNode | null = null;
  private musicDuckGain: GainNode | null = null;
  private ambienceGain: GainNode | null = null;
  private wetSpraySrc: AudioBufferSourceNode | null = null;
  private wetSprayGain: GainNode | null = null;
  private bayFoghornGain: GainNode | null = null;
  private sirenSrc: AudioBufferSourceNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenPanner: PannerNode | null = null;

  // Stunt Director VO subsystem (priority queue, -6 dB ducking, anti-spam cooldowns & subtitle callback)
  private voManifestLoaded = false;
  private voManifestPromise: Promise<void> | null = null;
  private voEntriesById = new Map<string, DirectorLineEntry>();
  private voEntriesByCat = new Map<string, DirectorLineEntry[]>();
  private voLastIndexByCat = new Map<string, number>();
  private voBufferCache = new Map<string, AudioBuffer>();
  private voGain: GainNode | null = null;
  private voActiveSrc: AudioBufferSourceNode | null = null;
  private voPlaying = false;
  private voLastQuipWallMs = 0;
  private voPendingRequest: { key: string; opts: DirectorPlayOptions } | null = null;
  private onDirectorSubtitle?: (subtitle: string, durationMs: number) => void;

  // Real recorded & MMAudio 44.1 kHz studio one-shot SFX buffers
  private crashBuf: AudioBuffer | null = null;
  private crashShortBuf: AudioBuffer | null = null;
  private passByBuf: AudioBuffer | null = null;
  private exhaustPopBuf: AudioBuffer | null = null;
  private v8DownshiftBuf: AudioBuffer | null = null;
  private gearShiftBuf: AudioBuffer | null = null;
  private suspensionLandBuf: AudioBuffer | null = null;
  private nitroBuf: AudioBuffer | null = null;
  private propSmashBuf: AudioBuffer | null = null;
  private hydrantSprayBuf: AudioBuffer | null = null;
  private checkpointBuf: AudioBuffer | null = null;
  private carHornBuf: AudioBuffer | null = null;
  private airHornBuf: AudioBuffer | null = null;
  private cableCarBellBuf: AudioBuffer | null = null;
  private engineStartBuf: AudioBuffer | null = null;
  private jumpLandBuf: AudioBuffer | null = null;

  private prevThrottle = 0;
  private lastGear = 1;
  private shiftDipUntil = 0;
  private shiftDipAmount = 0;
  private lastPopTime = 0;
  private lastBurbleTime = 0;
  private lastShiftTime = 0;
  private lastPassByTime = 0;
  private lastNitroTime = 0;
  private lastHornTime = 0;
  private lastBellTime = 0;

  public musicEnabled = true;
  public muted = false;
  private initialized = false;
  private vehicleProfile: 'muscle' | 'bus' | 'supercar' = 'muscle';
  private activeMusicCue: MusicCue = 'showroom';

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && this.ctx?.state === 'suspended') {
          void this.ctx.resume();
        }
      });
      const gestureUnlock = () => {
        this.unlock();
      };
      document.addEventListener('touchstart', gestureUnlock, {
        once: true,
        passive: true,
        capture: true,
      });
      document.addEventListener('pointerdown', gestureUnlock, {
        once: true,
        passive: true,
        capture: true,
      });
    }
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.initialized = true;
    const ctx = new AudioCtx();
    this.ctx = ctx;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    // Build audio routing & stream real audio assets off the click handler so UI transition is instant
    window.setTimeout(() => this.buildAudioGraph(ctx), 25);
  }

  private buildAudioGraph(ctx: AudioContext): void {
    // Master output limiter/compressor + gain so multi-layer real recordings stay punchy and never clip
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -8;
    compressor.knee.value = 14;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.16;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.72;
    master.connect(compressor);
    compressor.connect(ctx.destination);
    this.masterGain = master;

    // Urban Canyon Convolution Reverb (tight 0.62s stereo exponential reflection tail)
    const irLen = Math.floor(ctx.sampleRate * 0.62);
    const irBuf = ctx.createBuffer(2, irLen, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = irBuf.getChannelData(ch);
      for (let i = 0; i < irLen; i++) {
        const env = Math.pow(1 - i / irLen, 2.9);
        data[i] = (Math.random() * 2 - 1) * env * 0.45;
      }
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = irBuf;
    const revSend = ctx.createGain();
    revSend.gain.value = 0.14;
    revSend.connect(convolver);
    convolver.connect(master);
    this.reverbNode = convolver;
    this.reverbSend = revSend;

    // Shared dynamic engine EQ + resonant lowpass (420 Hz idle -> 4,800 Hz WOT) + warm low-end punch!
    const engineLowShelf = ctx.createBiquadFilter();
    engineLowShelf.type = 'lowshelf';
    engineLowShelf.frequency.value = 140;
    engineLowShelf.gain.value = 3.2;

    const engineDeHarsh = ctx.createBiquadFilter();
    engineDeHarsh.type = 'peaking';
    engineDeHarsh.frequency.value = 3600;
    engineDeHarsh.Q.value = 1.1;
    engineDeHarsh.gain.value = -3.8;

    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 900;
    engineFilter.Q.value = 1.05;

    const engineMaster = ctx.createGain();
    engineMaster.gain.value = 0.0;
    engineFilter.connect(engineLowShelf);
    engineLowShelf.connect(engineDeHarsh);
    engineDeHarsh.connect(engineMaster);
    engineMaster.connect(master);
    engineMaster.connect(revSend);
    this.engineFilter = engineFilter;
    this.engineMasterGain = engineMaster;

    // Dedicated Stunt Director VO bus (crisp presence boost + subtle radio polish, routed straight to master)
    const voPresence = ctx.createBiquadFilter();
    voPresence.type = 'peaking';
    voPresence.frequency.value = 2600;
    voPresence.Q.value = 0.9;
    voPresence.gain.value = 2.4;

    const voGain = ctx.createGain();
    voGain.gain.value = 0.96;
    voGain.connect(voPresence);
    voPresence.connect(master);
    this.voGain = voGain;

    // 3D HRTF Spatial Panner for Police Pursuit Siren
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 14;
    panner.maxDistance = 190;
    panner.rolloffFactor = 1.3;
    panner.connect(master);
    panner.connect(revSend);
    this.sirenPanner = panner;

    void this.loadDirectorManifest();
    void this.loadAllRealAudio(ctx, master, revSend, engineFilter, panner);
  }

  private async loadAllRealAudio(
    ctx: AudioContext,
    master: GainNode,
    revSend: GainNode,
    engineFilter: BiquadFilterNode,
    sirenPanner: PannerNode
  ): Promise<void> {
    const base = `${import.meta.env.BASE_URL || '/'}assets/audio/`;
    const loadBuf = async (file: string): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(`${base}${file}`);
        if (!res.ok) {
          console.warn(`[AudioEngine] HTTP ${res.status} fetching ${file}`);
          return null;
        }
        return await ctx.decodeAudioData(await res.arrayBuffer());
      } catch (err) {
        console.warn(`[AudioEngine] Failed to decode ${file}:`, err);
        return null;
      }
    };

    const loadBufWithFallback = async (
      primary: string,
      fallback: string
    ): Promise<AudioBuffer | null> => {
      const buf = await loadBuf(primary);
      return buf ?? (await loadBuf(fallback));
    };

    const startLoop = (
      buf: AudioBuffer | null,
      dest: AudioNode,
      initialGain = 0,
      trimSec = 0
    ): { src: AudioBufferSourceNode; gain: GainNode } | null => {
      if (!buf) return null;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      if (trimSec > 0 && buf.duration > trimSec * 3) {
        src.loopStart = trimSec;
        src.loopEnd = buf.duration - trimSec;
      }
      const gain = ctx.createGain();
      gain.gain.value = initialGain;
      src.connect(gain);
      gain.connect(dest);
      src.start(0, trimSec);
      return { src, gain };
    };

    // Create music filter + -6 dB VO ducking gain node + skid/spray destinations immediately
    const mDuck = ctx.createGain();
    mDuck.gain.value = 1.0;
    mDuck.connect(master);
    this.musicDuckGain = mDuck;

    const mFlt = ctx.createBiquadFilter();
    mFlt.type = 'lowpass';
    mFlt.frequency.value = 14000;
    mFlt.connect(mDuck);
    this.musicFilter = mFlt;

    const skidDest = ctx.createGain();
    skidDest.connect(master);
    skidDest.connect(revSend);

    const sprayDest = ctx.createGain();
    sprayDest.connect(master);
    sprayDest.connect(revSend);

    // Prioritized staggered decode queue (max 3 concurrent decodeAudioData tasks)
    // Eliminates CPU stutter on click-to-start while bringing V8 engine, active music & crash online first!
    const tasks: Array<() => Promise<void>> = [
      // Priority 1: Core hero Mustang V8 engine, start, active music & crash/skid
      async () => {
        const loop = startLoop(await loadBuf('mustang-v8-idle.wav'), engineFilter, 0);
        if (loop) {
          this.v8IdleSrc = loop.src;
          this.v8IdleGain = loop.gain;
        }
      },
      async () => {
        const loop = startLoop(await loadBuf('mustang-v8-roar.wav'), engineFilter, 0);
        if (loop) {
          this.v8RoarSrc = loop.src;
          this.v8RoarGain = loop.gain;
        }
      },
      async () => {
        this.engineStartBuf = await loadBuf('engine-start.mp3');
      },
      async () => {
        const buf = await loadBufWithFallback('lyria-bullitt-chase.mp3', 'chase-music.mp3');
        const loop = startLoop(buf, mFlt, 0, 0);
        if (loop) {
          this.musicSources.bonnie = loop.src;
          this.musicGains.bonnie = loop.gain;
        }
      },
      async () => {
        const buf = await loadBufWithFallback('lyria-showroom.mp3', 'chase-music.mp3');
        const loop = startLoop(buf, mFlt, 0, 0);
        if (loop) {
          this.musicSources.showroom = loop.src;
          this.musicGains.showroom = loop.gain;
        }
      },
      async () => {
        this.crashBuf = await loadBuf('car-crash.mp3');
      },
      async () => {
        this.crashShortBuf = await loadBuf('crash-short.mp3');
      },
      async () => {
        const loop = startLoop(await loadBuf('handbrake-skid.mp3'), skidDest, 0, 0);
        if (loop) {
          this.skidSrc = loop.src;
          this.skidGain = loop.gain;
        }
      },
      // Priority 2: Remaining Lyria OST cues, secondary vehicle engines, MMAudio foley & spatial beds
      async () => {
        const buf = await loadBufWithFallback('lyria-heat-pursuit.mp3', 'chase-music-2.mp3');
        const loop = startLoop(buf, mFlt, 0, 0);
        if (loop) {
          this.musicSources.pursuit = loop.src;
          this.musicGains.pursuit = loop.gain;
        }
      },
      async () => {
        const buf = await loadBufWithFallback('lyria-golden-cruise.mp3', 'chase-music.mp3');
        const loop = startLoop(buf, mFlt, 0, 0);
        if (loop) {
          this.musicSources.cruise = loop.src;
          this.musicGains.cruise = loop.gain;
        }
      },
      async () => {
        this.gearShiftBuf = await loadBuf('gear_shift_clunk.mp3');
      },
      async () => {
        this.v8DownshiftBuf = await loadBuf('v8_downshift_burble.mp3');
      },
      async () => {
        const loop = startLoop(await loadBuf('wet_tire_spray.mp3'), sprayDest, 0, 0);
        if (loop) {
          this.wetSpraySrc = loop.src;
          this.wetSprayGain = loop.gain;
        }
      },
      async () => {
        this.suspensionLandBuf = await loadBuf('suspension_creak_land.mp3');
      },
      async () => {
        const loop = startLoop(await loadBuf('city-ambience.mp3'), master, 0, 0.25);
        if (loop) {
          this.ambienceGain = loop.gain;
        }
      },
      async () => {
        const loop = startLoop(await loadBuf('police-siren.mp3'), sirenPanner, 0, 0);
        if (loop) {
          this.sirenSrc = loop.src;
          this.sirenGain = loop.gain;
        }
      },
      async () => {
        const loop = startLoop(await loadBuf('bay_foghorn_ambience.mp3'), master, 0, 0);
        if (loop) {
          this.bayFoghornGain = loop.gain;
        }
      },
      async () => {
        const loop = startLoop(await loadBuf('supercar-engine.wav'), engineFilter, 0);
        if (loop) {
          this.supercarSrc = loop.src;
          this.supercarGain = loop.gain;
        }
      },
      async () => {
        const loop = startLoop(await loadBuf('bus-diesel.wav'), engineFilter, 0);
        if (loop) {
          this.busSrc = loop.src;
          this.busGain = loop.gain;
        }
      },
      // Priority 3: Secondary one-shot SFX
      async () => {
        this.nitroBuf = await loadBuf('nitro-boost.mp3');
      },
      async () => {
        this.exhaustPopBuf = await loadBuf('exhaust-pop.mp3');
      },
      async () => {
        this.jumpLandBuf = await loadBuf('jump-land.mp3');
      },
      async () => {
        this.propSmashBuf = await loadBuf('prop-smash.mp3');
      },
      async () => {
        this.hydrantSprayBuf = await loadBuf('hydrant-spray.mp3');
      },
      async () => {
        this.checkpointBuf = await loadBuf('checkpoint.mp3');
      },
      async () => {
        this.passByBuf = await loadBuf('passing-car.mp3');
      },
      async () => {
        this.carHornBuf = await loadBuf('car-horn.mp3');
      },
      async () => {
        this.airHornBuf = await loadBuf('air-horn.mp3');
      },
      async () => {
        this.cableCarBellBuf = await loadBuf('cable-car-bell.mp3');
      },
    ];

    let nextIndex = 0;
    const MAX_CONCURRENT_DECODES = 3;
    const worker = async (): Promise<void> => {
      while (nextIndex < tasks.length) {
        const idx = nextIndex++;
        await tasks[idx]();
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENT_DECODES, tasks.length) }, () => worker())
    );
  }

  public setDirectorSubtitleHandler(cb: (subtitle: string, durationMs: number) => void): void {
    this.onDirectorSubtitle = cb;
  }

  private async loadDirectorManifest(): Promise<void> {
    if (this.voManifestLoaded) return;
    if (this.voManifestPromise) {
      await this.voManifestPromise;
      return;
    }

    const base = `${import.meta.env.BASE_URL || '/'}assets/audio/vo/`;
    this.voManifestPromise = (async () => {
      try {
        const res = await fetch(`${base}manifest.json`);
        if (!res.ok) return;
        const json = (await res.json()) as
          | DirectorLineEntry[]
          | { lines?: DirectorLineEntry[]; entries?: DirectorLineEntry[] };
        const list = Array.isArray(json)
          ? json
          : Array.isArray(json.lines)
            ? json.lines
            : Array.isArray(json.entries)
              ? json.entries
              : [];
        for (const item of list) {
          if (!item || !item.id || !item.file) continue;
          const entry: DirectorLineEntry = {
            id: item.id,
            category: item.category || item.id.replace(/_\d+$/, ''),
            file: item.file,
            subtitle: item.subtitle || '',
          };
          this.voEntriesById.set(entry.id, entry);
          const arr = this.voEntriesByCat.get(entry.category) ?? [];
          arr.push(entry);
          this.voEntriesByCat.set(entry.category, arr);
        }
        this.voManifestLoaded = true;
        if (this.voPendingRequest) {
          const pending = this.voPendingRequest;
          this.voPendingRequest = null;
          this.playDirectorLine(pending.key, pending.opts);
        }
      } catch {
        // Offline or manifest not present: fallback subtitles still display cleanly
      }
    })();

    await this.voManifestPromise;
  }

  private setMusicDucked(ducked: boolean): void {
    if (!this.ctx || !this.musicDuckGain) return;
    const now = this.ctx.currentTime;
    // -6 dB smooth duck (0.50 linear gain) while Stunt Director speaks
    this.musicDuckGain.gain.setTargetAtTime(ducked ? 0.5 : 1.0, now, ducked ? 0.08 : 0.24);
  }

  private resolveDirectorEntry(categoryOrId: string): DirectorLineEntry | null {
    const exact = this.voEntriesById.get(categoryOrId);
    if (exact) return exact;

    const bucket = this.voEntriesByCat.get(categoryOrId);
    if (!bucket || bucket.length === 0) return null;
    if (bucket.length === 1) return bucket[0];

    const lastIdx = this.voLastIndexByCat.get(categoryOrId) ?? -1;
    let nextIdx = Math.floor(Math.random() * bucket.length);
    if (nextIdx === lastIdx) {
      nextIdx = (nextIdx + 1) % bucket.length;
    }
    this.voLastIndexByCat.set(categoryOrId, nextIdx);
    return bucket[nextIdx];
  }

  /**
   * Plays a sarcastic Midtown Madness 2 Stunt Director voiceover line by exact ID or category
   * (e.g. 'intro_bonnie', 'crash', 'air', 'prop', 'ped', 'cablecar', 'takedown', 'win', 'fail').
   * - Reactive quips enforce >= 5.5s anti-spam cooldown and never interrupt active speech.
   * - High-priority lines (`interrupt: true`: mission intros, verdicts, water plunges) cut in cleanly.
   * - Smoothly ducks music by -6 dB while speaking and triggers the HUD radio subtitle banner.
   */
  public playDirectorLine(categoryOrId: string, opts: DirectorPlayOptions = {}): void {
    const interrupt = opts.interrupt ?? false;
    const cooldownMs = (opts.cooldownSec ?? 5.5) * 1000;
    const nowWall = performance.now();

    if (!interrupt) {
      if (this.voPlaying) return;
      if (nowWall - this.voLastQuipWallMs < cooldownMs) return;
    }

    if (!this.voManifestLoaded) {
      if (interrupt) {
        this.voPendingRequest = { key: categoryOrId, opts };
      }
      if (opts.fallbackSubtitle && this.onDirectorSubtitle) {
        this.onDirectorSubtitle(opts.fallbackSubtitle, 4600);
      }
      void this.loadDirectorManifest();
      return;
    }

    const entry = this.resolveDirectorEntry(categoryOrId);
    if (!entry) {
      if (opts.fallbackSubtitle && this.onDirectorSubtitle) {
        this.onDirectorSubtitle(opts.fallbackSubtitle, 4600);
      }
      return;
    }

    if (!interrupt) {
      this.voLastQuipWallMs = nowWall;
    }

    // Always show subtitle immediately (even if muted or AudioContext hasn't unlocked yet)
    if (entry.subtitle && this.onDirectorSubtitle) {
      this.onDirectorSubtitle(entry.subtitle, 4800);
    }

    if (!this.ctx || !this.voGain || this.muted) return;
    void this.streamAndPlayDirectorEntry(entry, interrupt);
  }

  private async streamAndPlayDirectorEntry(
    entry: DirectorLineEntry,
    interrupt: boolean
  ): Promise<void> {
    if (!this.ctx || !this.voGain || this.muted) return;

    let buf = this.voBufferCache.get(entry.id);
    if (!buf) {
      try {
        const base = `${import.meta.env.BASE_URL || '/'}assets/audio/vo/`;
        const cleanFile = entry.file.replace(/^\/?(assets\/audio\/vo\/|vo\/)/, '');
        const res = await fetch(`${base}${cleanFile}`);
        if (!res.ok) return;
        buf = await this.ctx.decodeAudioData(await res.arrayBuffer());
        this.voBufferCache.set(entry.id, buf);
      } catch {
        return;
      }
    }

    if (!this.ctx || !this.voGain || this.muted) return;
    if (this.voPlaying && !interrupt) return;

    if (this.voActiveSrc) {
      try {
        this.voActiveSrc.onended = null;
        this.voActiveSrc.stop();
      } catch {
        // Ignore already-stopped source
      }
      this.voActiveSrc = null;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.voGain);
    this.voActiveSrc = src;
    this.voPlaying = true;
    this.setMusicDucked(true);

    if (entry.subtitle && this.onDirectorSubtitle) {
      const durMs = Math.max(3200, Math.min(7200, Math.round(buf.duration * 1000) + 750));
      this.onDirectorSubtitle(entry.subtitle, durMs);
    }

    src.onended = () => {
      if (this.voActiveSrc === src) {
        this.voActiveSrc = null;
        this.voPlaying = false;
        this.setMusicDucked(false);
      }
    };
    src.start(0);
  }

  public setVehicleProfile(profile: 'muscle' | 'bus' | 'supercar'): void {
    this.vehicleProfile = profile;
  }

  public setMusicCue(cue: MusicCue): void {
    this.activeMusicCue = cue;
  }

  public setMusicTrack(track: 0 | 1): void {
    this.activeMusicCue = track === 1 ? 'pursuit' : 'bonnie';
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.72, this.ctx.currentTime, 0.04);
    }
    if (muted && this.voActiveSrc) {
      try {
        this.voActiveSrc.stop();
      } catch {
        // Ignore
      }
      this.voActiveSrc = null;
      this.voPlaying = false;
      this.setMusicDucked(false);
    }
  }

  /**
   * Updates urban canyon convolution reverb zone, 3D HRTF Doppler police siren,
   * real city street ambience bed, and equal-power crossfaded Vertex AI Lyria 2 OST!
   */
  public updateSpatialAndMusic(
    dt: number,
    playerPos: THREE.Vector3,
    playerYaw: number,
    inCanyon: boolean,
    chaseIntensity: number,
    activeGameplay: boolean,
    sirenSourcePos?: THREE.Vector3,
    sirenRelVel = 0,
    inMenu = false,
    bayProximity = 0
  ): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // Dynamic Reverb Zone: echoey in Financial District skyscraper canyons, crisp on Embarcadero
    if (this.reverbSend) {
      this.reverbSend.gain.setTargetAtTime(inCanyon ? 0.24 : 0.06, now, 0.25);
    }

    // Update 3D HRTF AudioListener orientation
    const listener = this.ctx.listener;
    if (listener.positionX) {
      listener.positionX.setTargetAtTime(playerPos.x, now, 0.03);
      listener.positionY.setTargetAtTime(playerPos.y + 1.5, now, 0.03);
      listener.positionZ.setTargetAtTime(playerPos.z, now, 0.03);
      listener.forwardX.setTargetAtTime(Math.sin(playerYaw), now, 0.03);
      listener.forwardY.setTargetAtTime(0, now, 0.03);
      listener.forwardZ.setTargetAtTime(Math.cos(playerYaw), now, 0.03);
    }

    // Real recorded 3D HRTF Doppler Police Siren
    if (this.sirenSrc && this.sirenGain && this.sirenPanner) {
      if (activeGameplay && sirenSourcePos) {
        const doppler = THREE.MathUtils.clamp(1 + sirenRelVel / 343, 0.85, 1.18);
        this.sirenPanner.positionX.setTargetAtTime(sirenSourcePos.x, now, 0.03);
        this.sirenPanner.positionY.setTargetAtTime(sirenSourcePos.y + 1.6, now, 0.03);
        this.sirenPanner.positionZ.setTargetAtTime(sirenSourcePos.z, now, 0.03);
        this.sirenSrc.playbackRate.setTargetAtTime(doppler, now, 0.04);
        this.sirenGain.gain.setTargetAtTime(0.36, now, 0.08);
      } else {
        this.sirenGain.gain.setTargetAtTime(0, now, 0.08);
      }
    }

    // Real recorded city street traffic ambience bed
    if (this.ambienceGain) {
      this.ambienceGain.gain.setTargetAtTime(activeGameplay ? 0.12 : 0.04, now, 0.3);
    }

    // MMAudio 44.1 kHz SF Bay foghorn & coastal breeze bed near Embarcadero or in coastal fog
    if (this.bayFoghornGain) {
      const bayAmt = THREE.MathUtils.clamp(bayProximity, 0, 1);
      const bayTarget = bayAmt > 0.02 ? (activeGameplay ? 0.15 : 0.08) * bayAmt : 0;
      this.bayFoghornGain.gain.setTargetAtTime(bayTarget, now, 0.45);
    }

    // Equal-power crossfaded 4-mode Vertex AI Lyria 2 1968 Bullitt soundtrack
    if (this.musicFilter) {
      const wantMusic = (activeGameplay || inMenu) && this.musicEnabled && !this.muted;
      const targetCue: MusicCue = inMenu ? 'showroom' : this.activeMusicCue;
      const fadeStep = Math.min(1, Math.max(0.016, dt) * 1.65);

      for (const cue of MUSIC_CUES) {
        const targetW = wantMusic && cue === targetCue ? 1 : 0;
        const curW = this.musicWeights[cue];
        const nextW = curW + (targetW - curW) * fadeStep;
        this.musicWeights[cue] = nextW < 0.001 && targetW === 0 ? 0 : nextW;

        // Equal-power curve: sin(w * pi / 2) prevents mid-crossfade volume dip
        const eqPow = Math.sin(THREE.MathUtils.clamp(this.musicWeights[cue], 0, 1) * Math.PI * 0.5);
        const cueVol =
          cue === 'showroom'
            ? 0.13
            : cue === 'cruise'
              ? 0.21 + chaseIntensity * 0.06
              : cue === 'pursuit'
                ? 0.21 + chaseIntensity * 0.13
                : 0.2 + chaseIntensity * 0.12;

        const gainNode = this.musicGains[cue];
        if (gainNode) {
          gainNode.gain.setTargetAtTime(eqPow * cueVol, now, 0.08);
        }

        const srcNode = this.musicSources[cue];
        if (srcNode) {
          const rate =
            cue === 'showroom' || cue === 'cruise' ? 1.0 : 0.985 + chaseIntensity * 0.04;
          srcNode.playbackRate.setTargetAtTime(rate, now, 0.35);
        }
      }

      const targetFreq = !wantMusic
        ? 1200
        : inMenu
          ? 7600
          : targetCue === 'cruise'
            ? 9800 + chaseIntensity * 5200
            : 4800 + chaseIntensity * 11200;
      this.musicFilter.frequency.setTargetAtTime(targetFreq, now, 0.25);
    }
  }

  /**
   * Drives overhauled multi-layer crossfaded real recorded vehicle engine audio:
   * - Smooth idle <-> roar equal-power crossfade
   * - Throttle-load resonant lowpass (420 Hz idle -> 4,800 Hz WOT) + warm low-shelf EQ
   * - Natural gear-shift pitch drop + Hurst mechanical clunk + V8 intake/decel burble
   * - Real tire screech & velocity-modulated wet rain-asphalt tire spray loop!
   */
  public updateEngine(
    rpm: number,
    throttle: number,
    slip: number,
    active: boolean,
    gear = this.lastGear,
    wetness = 0,
    speedMps = 0
  ): void {
    if (!this.ctx || !this.engineMasterGain || !this.engineFilter) return;
    const now = this.ctx.currentTime;

    if (!active) {
      this.engineMasterGain.gain.setTargetAtTime(0.0, now, 0.08);
      this.skidGain?.gain.setTargetAtTime(0.0, now, 0.06);
      this.wetSprayGain?.gain.setTargetAtTime(0.0, now, 0.08);
      this.lastGear = gear;
      return;
    }

    const r = THREE.MathUtils.clamp(rpm, 0, 1);
    const load = Math.abs(throttle);

    // Select & crossfade real recorded vehicle engine layers
    const isMuscle = this.vehicleProfile === 'muscle';
    const isSupercar = this.vehicleProfile === 'supercar';
    const isBus = this.vehicleProfile === 'bus';

    // Gear-shift mechanical Hurst clunk + brief torque-cut pitch dip + downshift V8 burble!
    if (gear !== this.lastGear) {
      const isDownshift = gear < this.lastGear;
      this.lastGear = gear;
      this.shiftDipUntil = now + (isDownshift ? 0.14 : 0.19);
      this.shiftDipAmount = isDownshift ? 0.06 : -0.14;
      if (!isBus && now - this.lastShiftTime > 0.24) {
        this.lastShiftTime = now;
        this.playOneShot(
          this.gearShiftBuf,
          0.4,
          isDownshift ? 0.94 : 1.06 + Math.random() * 0.04,
          true,
          0,
          0.62
        );
        if (isDownshift && r > 0.34 && now - this.lastBurbleTime > 0.85) {
          this.lastBurbleTime = now;
          this.playOneShot(
            this.v8DownshiftBuf,
            0.46,
            0.94 + Math.random() * 0.12,
            true,
            0,
            1.75
          );
        }
      }
    }

    // Transient pitch offset on gear changes (upshift drops RPM cleanly, downshift blips!)
    const shiftT = this.shiftDipUntil > now ? (this.shiftDipUntil - now) / 0.19 : 0;
    const shiftPitchMult = 1 + this.shiftDipAmount * shiftT;
    const shiftGainCut = shiftT > 0 && this.shiftDipAmount < 0 ? 1 - shiftT * 0.24 : 1;

    // Master engine bus volume & throttle-load resonant lowpass (420 Hz warm idle -> 4,800 Hz WOT roar!)
    const targetCutoff = 420 + Math.pow(r, 1.25) * 2850 + load * 1530;
    this.engineMasterGain.gain.setTargetAtTime(
      (0.34 + load * 0.22 + r * 0.18) * shiftGainCut,
      now,
      0.045
    );
    this.engineFilter.frequency.setTargetAtTime(targetCutoff, now, 0.055);
    this.engineFilter.Q.setTargetAtTime(0.85 + load * 0.65, now, 0.08);

    if (this.v8IdleSrc && this.v8IdleGain && this.v8RoarSrc && this.v8RoarGain) {
      if (isMuscle) {
        // Warm, non-buzzy dual-layer equal-power crossfade (real Mustang GT V8 idle -> full roar)
        const blend = THREE.MathUtils.smoothstep(r, 0.18, 0.72);
        const idleGain = Math.cos(blend * Math.PI * 0.5) * (0.96 - load * 0.14);
        const roarGain = Math.sin(blend * Math.PI * 0.5) * (0.74 + load * 0.42);
        this.v8IdleSrc.playbackRate.setTargetAtTime((0.86 + r * 0.52) * shiftPitchMult, now, 0.045);
        this.v8RoarSrc.playbackRate.setTargetAtTime((0.72 + r * 0.72) * shiftPitchMult, now, 0.045);
        this.v8IdleGain.gain.setTargetAtTime(idleGain, now, 0.055);
        this.v8RoarGain.gain.setTargetAtTime(roarGain, now, 0.055);
      } else {
        this.v8IdleGain.gain.setTargetAtTime(0, now, 0.06);
        this.v8RoarGain.gain.setTargetAtTime(0, now, 0.06);
      }
    }

    if (this.supercarSrc && this.supercarGain) {
      if (isSupercar) {
        this.supercarSrc.playbackRate.setTargetAtTime(
          (0.74 + r * 0.96) * shiftPitchMult,
          now,
          0.038
        );
        this.supercarGain.gain.setTargetAtTime(0.62 + load * 0.34 + r * 0.24, now, 0.045);
      } else {
        this.supercarGain.gain.setTargetAtTime(0, now, 0.06);
      }
    }

    if (this.busSrc && this.busGain) {
      if (isBus) {
        this.busSrc.playbackRate.setTargetAtTime((0.78 + r * 0.58) * shiftPitchMult, now, 0.055);
        this.busGain.gain.setTargetAtTime(0.76 + load * 0.26, now, 0.055);
      } else {
        this.busGain.gain.setTargetAtTime(0, now, 0.06);
      }
    }

    // Real recorded Mustang exhaust rev/pop + MMAudio big-block V8 decel burble on high-RPM throttle lift-off!
    if (
      !isBus &&
      this.prevThrottle > 0.55 &&
      throttle <= 0.12 &&
      r > 0.5 &&
      now - this.lastPopTime > 0.55
    ) {
      this.lastPopTime = now;
      this.playOneShot(this.exhaustPopBuf, 0.36, 0.92 + Math.random() * 0.18, true);
      if (now - this.lastBurbleTime > 1.05) {
        this.lastBurbleTime = now;
        this.playOneShot(this.v8DownshiftBuf, 0.42, 0.95 + Math.random() * 0.12, true, 0, 1.8);
      }
    }
    this.prevThrottle = throttle;

    // Real recorded handbrake tire screech loop (smooth ramp, zero harshness)
    if (this.skidSrc && this.skidGain) {
      const skidVol = slip > 0.26 ? Math.min(0.48, (slip - 0.24) * 0.62) : 0;
      this.skidGain.gain.setTargetAtTime(skidVol, now, 0.06);
      this.skidSrc.playbackRate.setTargetAtTime(0.9 + Math.min(1, slip) * 0.26, now, 0.065);
    }

    // MMAudio 44.1 kHz wet rain-asphalt tire water spray loop (velocity + wetness modulated)
    if (this.wetSpraySrc && this.wetSprayGain) {
      if (wetness > 0.05 && speedMps > 4) {
        const spraySpeed = THREE.MathUtils.clamp((speedMps - 4) / 30, 0, 1);
        const sprayVol = wetness * spraySpeed * (0.28 + Math.min(0.14, slip * 0.25));
        this.wetSprayGain.gain.setTargetAtTime(sprayVol, now, 0.1);
        this.wetSpraySrc.playbackRate.setTargetAtTime(0.86 + spraySpeed * 0.34, now, 0.12);
      } else {
        this.wetSprayGain.gain.setTargetAtTime(0, now, 0.1);
      }
    }
  }

  private playOneShot(
    buf: AudioBuffer | null,
    volume: number,
    rate = 1.0,
    withReverb = false,
    pan = 0,
    maxDur?: number
  ): void {
    if (!this.ctx || !this.masterGain || this.muted || !buf) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(volume, now);
    if (maxDur && maxDur < buf.duration) {
      g.gain.setValueAtTime(volume, now + Math.max(0.02, maxDur - 0.08));
      g.gain.exponentialRampToValueAtTime(0.001, now + maxDur);
    }

    src.connect(g);
    if (pan !== 0 && this.ctx.createStereoPanner) {
      const sp = this.ctx.createStereoPanner();
      sp.pan.value = THREE.MathUtils.clamp(pan, -0.92, 0.92);
      g.connect(sp);
      sp.connect(this.masterGain);
      if (withReverb && this.reverbSend) sp.connect(this.reverbSend);
    } else {
      g.connect(this.masterGain);
      if (withReverb && this.reverbSend) g.connect(this.reverbSend);
    }

    src.start(now);
    if (maxDur && maxDur < buf.duration) {
      src.stop(now + maxDur + 0.02);
    }
  }

  public playNitro(): void {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastNitroTime < 0.75) return;
    this.lastNitroTime = now;
    this.playOneShot(this.nitroBuf, 0.45, 1.05, true);
  }

  public playHorn(): void {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastHornTime < 0.42) return;
    this.lastHornTime = now;
    if (this.vehicleProfile === 'bus') {
      this.playOneShot(this.airHornBuf, 0.56, 1.0, true, 0, 0.9);
    } else {
      this.playOneShot(this.carHornBuf, 0.5, 0.98 + Math.random() * 0.05, true, 0, 0.65);
    }
  }

  public playEngineStart(): void {
    if (!this.ctx || this.muted) return;
    const rate = this.vehicleProfile === 'bus' ? 0.72 : this.vehicleProfile === 'supercar' ? 1.24 : 1.0;
    this.playOneShot(this.engineStartBuf, 0.48, rate, true);
  }

  public playJumpLand(intensity: number): void {
    if (!this.ctx || this.muted) return;
    const mag = THREE.MathUtils.clamp(intensity, 0.25, 1.0);
    this.triggerGamepadRumble(mag * 0.75, 120);
    this.playOneShot(this.jumpLandBuf, 0.56 * mag, 0.9 + Math.random() * 0.14, true);
    this.playOneShot(this.suspensionLandBuf, 0.68 * mag, 0.94 + Math.random() * 0.12, true, 0, 1.25);
  }

  public playCableCarBell(pan: number, closeness: number): void {
    if (!this.ctx || this.muted || !this.cableCarBellBuf) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBellTime < 3.4) return;
    this.lastBellTime = now;
    const vol = THREE.MathUtils.clamp(0.18 + closeness * 0.36, 0.16, 0.52);
    this.playOneShot(this.cableCarBellBuf, vol, 0.98 + Math.random() * 0.04, true, pan);
  }

  public playCrash(intensity: number, isTargetHit = false): void {
    this.triggerGamepadRumble(Math.min(1, intensity), isTargetHit ? 220 : 110);
    const mag = Math.min(1, Math.max(0.18, intensity));
    const sampleBuf =
      isTargetHit && mag > 0.42 ? this.crashBuf : this.crashShortBuf || this.crashBuf;
    this.playOneShot(sampleBuf, 0.78 * mag, 0.92 + Math.random() * 0.16, true);
    if (mag > 0.45) {
      this.playOneShot(this.propSmashBuf, 0.55 * mag, 0.85 + Math.random() * 0.15, true);
    }
  }

  public playPropSmash(isHydrant: boolean): void {
    this.playOneShot(this.propSmashBuf, 0.52, isHydrant ? 1.1 : 0.95 + Math.random() * 0.2, true);
    if (isHydrant) {
      this.playOneShot(this.hydrantSprayBuf, 0.62, 0.98 + Math.random() * 0.1, true);
    }
  }

  public playCheckpoint(): void {
    this.playOneShot(this.checkpointBuf, 0.48, 1.0, false);
  }

  public playBeep(high = false): void {
    if (high) {
      // Real recorded race-start GO stinger + punchy air horn!
      this.playOneShot(this.checkpointBuf, 0.52, 1.08, false);
      this.playOneShot(this.airHornBuf, 0.24, 1.0, true, 0, 0.55);
    } else {
      // Crisp short real horn/click pulse for 3-2-1 countdown
      this.playOneShot(this.carHornBuf, 0.22, 1.18, false, 0, 0.18);
    }
  }

  public playVictory(): void {
    this.playOneShot(this.checkpointBuf, 0.62, 1.0, true);
    this.playOneShot(this.airHornBuf, 0.28, 1.05, true, 0, 0.75);
  }

  public playPassByWhoosh(pan: number, speedRatio: number): void {
    if (!this.ctx || this.muted || !this.passByBuf) return;
    const now = this.ctx.currentTime;
    if (now - this.lastPassByTime < 0.72) return;
    this.lastPassByTime = now;
    const peak = THREE.MathUtils.clamp(0.26 + speedRatio * 0.3, 0.22, 0.58);
    const rate = THREE.MathUtils.clamp(0.95 + speedRatio * 0.55, 0.9, 1.65);
    this.playOneShot(this.passByBuf, peak, rate, false, pan, 0.88);
  }

  private triggerGamepadRumble(strength: number, durationMs: number): void {
    if (!navigator.getGamepads) return;
    const pad = navigator.getGamepads()[0];
    const actuator = (
      pad as unknown as {
        vibrationActuator?: { playEffect?: (t: string, p: Record<string, number>) => void };
      }
    )?.vibrationActuator;
    if (actuator?.playEffect) {
      try {
        actuator.playEffect('dual-rumble', {
          startDelay: 0,
          duration: durationMs,
          weakMagnitude: Math.min(1, strength * 0.7),
          strongMagnitude: Math.min(1, strength),
        });
      } catch {
        // Ignore unsupported browser gamepad rumble
      }
    }
  }
}
