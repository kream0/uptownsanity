/// <reference types="vite/client" />
import * as THREE from 'three';

/**
 * AAA Procedural + Recorded Sample Spatial Web Audio Engine:
 * - Layered V8 / Bus Diesel / Supercar V10 engine synth
 * - Real CC0 recorded handbrake tire-skid loop + bandpass screech scaled by drift slip
 * - Real CC0 recorded metal car-crash & short-impact samples layered over sub-bass punch
 * - 3D HRTF Spatial Panner + Doppler Shift for Target & Police Siren pass-bys
 * - Procedural Urban Canyon Convolution Reverb (echoes in Financial District, dry on Embarcadero!)
 * - Adaptive 1970s Bullitt-style Funk/Chase Music groove reacting dynamically to chase proximity!
 * - Gamepad dual-rumble haptic feedback on impacts!
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;

  private engineOsc1: OscillatorNode | null = null;
  private engineOsc1B: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineLfo: OscillatorNode | null = null;
  private engineLfoGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  private prevThrottle = 0;
  private lastPopTime = 0;

  private screechGain: GainNode | null = null;
  private screechFilter: BiquadFilterNode | null = null;
  private realSkidGain: GainNode | null = null;
  private realCrashBuf: AudioBuffer | null = null;
  private realCrashShortBuf: AudioBuffer | null = null;
  private realPassByBuf: AudioBuffer | null = null;
  private lastPassByTime = 0;

  // Spatial HRTF Siren / Rival Audio
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenPanner: PannerNode | null = null;
  private realSirenSrc: AudioBufferSourceNode | null = null;
  private realSirenGain: GainNode | null = null;

  // Adaptive Chase Music step sequencer
  private musicTimer = 0;
  private musicStep = 0;
  public musicEnabled = true;

  public muted = false;
  private initialized = false;
  private vehicleProfile: 'muscle' | 'bus' | 'supercar' = 'muscle';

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

    // Build ConvolverNode IR, screech noise buffer, and HRTF panner off the click handler so UI transition is instant!
    window.setTimeout(() => this.buildAudioGraph(ctx), 40);
  }

  private buildAudioGraph(ctx: AudioContext): void {
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.44;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Procedural Urban Canyon Convolution Reverb (tight 0.65s stereo exponential decay IR)
    const irLen = Math.floor(ctx.sampleRate * 0.65);
    const irBuf = ctx.createBuffer(2, irLen, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = irBuf.getChannelData(ch);
      for (let i = 0; i < irLen; i++) {
        const env = Math.pow(1 - i / irLen, 2.8);
        data[i] = (Math.random() * 2 - 1) * env * 0.55;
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

    // AAA Multi-Layer 1968 390ci Big-Block V8 Exhaust Synth:
    // Dual detuned cross-plane exhaust banks + sub-crankshaft fundamental -> asymmetric tube WaveShaper -> resonant muffler filter -> cam-lope AM!
    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.value = 52;

    const osc1B = ctx.createOscillator();
    osc1B.type = 'sawtooth';
    osc1B.frequency.value = 52 * 1.016;

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 26;

    // Asymmetric warm exhaust header saturation curve (gives real throatiness & mechanical harmonics!)
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 255 - 1;
      curve[i] = Math.tanh(x * 2.6 + x * x * 0.45);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';

    const bankGain = ctx.createGain();
    bankGain.gain.value = 0.42;

    // V8 cam-lope idle throb AM modulator
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 11;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.08;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;
    filter.Q.value = 3.6;

    const engGain = ctx.createGain();
    engGain.gain.value = 0.0;

    osc1.connect(bankGain);
    osc1B.connect(bankGain);
    osc2.connect(bankGain);
    bankGain.connect(shaper);
    shaper.connect(filter);
    filter.connect(engGain);
    lfo.connect(lfoGain);
    lfoGain.connect(engGain.gain);
    engGain.connect(master);
    engGain.connect(revSend);

    osc1.start();
    osc1B.start();
    osc2.start();
    lfo.start();

    this.engineOsc1 = osc1;
    this.engineOsc1B = osc1B;
    this.engineOsc2 = osc2;
    this.engineLfo = lfo;
    this.engineLfoGain = lfoGain;
    this.engineFilter = filter;
    this.engineGain = engGain;

    // Continuous noise source for tire screech
    const noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 1.2), ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const screechSrc = ctx.createBufferSource();
    screechSrc.buffer = noiseBuf;
    screechSrc.loop = true;

    const sFilter = ctx.createBiquadFilter();
    sFilter.type = 'bandpass';
    sFilter.frequency.value = 1450;
    sFilter.Q.value = 6.5;

    const sGain = ctx.createGain();
    sGain.gain.value = 0;

    screechSrc.connect(sFilter);
    sFilter.connect(sGain);
    sGain.connect(master);
    screechSrc.start();

    this.screechFilter = sFilter;
    this.screechGain = sGain;

    // 3D HRTF Spatial Siren oscillator for Police Pursuit ("The Heat Is On" & SFPD Interceptor)
    const sirenOsc = ctx.createOscillator();
    sirenOsc.type = 'sawtooth';
    sirenOsc.frequency.value = 680;
    const sirenFilter = ctx.createBiquadFilter();
    sirenFilter.type = 'bandpass';
    sirenFilter.frequency.value = 980;
    sirenFilter.Q.value = 2.0;
    const sirenGain = ctx.createGain();
    sirenGain.gain.value = 0;

    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 14;
    panner.maxDistance = 190;
    panner.rolloffFactor = 1.3;

    sirenOsc.connect(sirenFilter);
    sirenFilter.connect(sirenGain);
    sirenGain.connect(panner);
    panner.connect(master);
    panner.connect(revSend);
    sirenOsc.start();

    this.sirenOsc = sirenOsc;
    this.sirenGain = sirenGain;
    this.sirenPanner = panner;

    void this.loadRealSamples(ctx, master, revSend);
  }

  private async loadRealSamples(
    ctx: AudioContext,
    master: GainNode,
    revSend: GainNode
  ): Promise<void> {
    const base = `${import.meta.env.BASE_URL || '/'}assets/audio/`;
    const loadBuf = async (file: string): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(`${base}${file}`);
        if (!res.ok) return null;
        return await ctx.decodeAudioData(await res.arrayBuffer());
      } catch {
        return null;
      }
    };

    const [crashBuf, shortBuf, skidBuf, sirenBuf, passByBuf] = await Promise.all([
      loadBuf('car-crash.mp3'),
      loadBuf('crash-short.mp3'),
      loadBuf('handbrake-skid.mp3'),
      loadBuf('police-siren.mp3'),
      loadBuf('passing-car.mp3'),
    ]);
    this.realCrashBuf = crashBuf;
    this.realCrashShortBuf = shortBuf;
    this.realPassByBuf = passByBuf;

    if (skidBuf) {
      const skidSrc = ctx.createBufferSource();
      skidSrc.buffer = skidBuf;
      skidSrc.loop = true;
      const skidGain = ctx.createGain();
      skidGain.gain.value = 0;
      skidSrc.connect(skidGain);
      skidGain.connect(master);
      skidGain.connect(revSend);
      skidSrc.start();
      this.realSkidGain = skidGain;
    }

    if (sirenBuf && this.sirenPanner) {
      const sirenSrc = ctx.createBufferSource();
      sirenSrc.buffer = sirenBuf;
      sirenSrc.loop = true;
      const rSirenGain = ctx.createGain();
      rSirenGain.gain.value = 0;
      sirenSrc.connect(rSirenGain);
      rSirenGain.connect(this.sirenPanner);
      sirenSrc.start();
      this.realSirenSrc = sirenSrc;
      this.realSirenGain = rSirenGain;
    }
  }

  public setVehicleProfile(profile: 'muscle' | 'bus' | 'supercar'): void {
    this.vehicleProfile = profile;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.44, this.ctx.currentTime, 0.04);
    }
  }

  /**
   * Updates urban canyon convolution reverb zone & HRTF spatial audio listener + Doppler siren.
   */
  public updateSpatialAndMusic(
    dt: number,
    playerPos: THREE.Vector3,
    playerYaw: number,
    inCanyon: boolean,
    chaseIntensity: number, // 0..1
    activeGameplay: boolean,
    sirenSourcePos?: THREE.Vector3,
    sirenRelVel = 0
  ): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // Dynamic Reverb Zone: echoey in Financial District skyscraper canyons, crisp on Embarcadero!
    if (this.reverbSend) {
      this.reverbSend.gain.setTargetAtTime(inCanyon ? 0.28 : 0.06, now, 0.25);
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

    // 3D HRTF Doppler Police Siren (prefers real CC0 recorded siren sample when loaded!)
    if (this.sirenOsc && this.sirenGain && this.sirenPanner) {
      if (activeGameplay && sirenSourcePos) {
        const doppler = THREE.MathUtils.clamp(1 + sirenRelVel / 343, 0.85, 1.18);
        this.sirenPanner.positionX.setTargetAtTime(sirenSourcePos.x, now, 0.03);
        this.sirenPanner.positionY.setTargetAtTime(sirenSourcePos.y + 1.6, now, 0.03);
        this.sirenPanner.positionZ.setTargetAtTime(sirenSourcePos.z, now, 0.03);
        if (this.realSirenSrc && this.realSirenGain) {
          this.realSirenSrc.playbackRate.setTargetAtTime(doppler, now, 0.04);
          this.realSirenGain.gain.setTargetAtTime(0.32, now, 0.08);
          this.sirenGain.gain.setTargetAtTime(0, now, 0.08);
        } else {
          const wail = 690 + Math.sin(now * 5.2) * 230;
          this.sirenOsc.frequency.setTargetAtTime(wail * doppler, now, 0.03);
          this.sirenGain.gain.setTargetAtTime(0.14, now, 0.08);
        }
      } else {
        this.sirenGain.gain.setTargetAtTime(0, now, 0.08);
        this.realSirenGain?.gain.setTargetAtTime(0, now, 0.08);
      }
    }

    // Adaptive 1970s Bullitt-style Funk/Rock Stunt Chase Soundtrack
    if (activeGameplay && this.musicEnabled && !this.muted) {
      const bpm = 114 + chaseIntensity * 18;
      const stepDur = 60 / bpm / 2; // 8th notes
      this.musicTimer += dt;
      if (this.musicTimer >= stepDur) {
        this.musicTimer -= stepDur;
        this.playChaseGrooveStep(this.musicStep, chaseIntensity);
        this.musicStep = (this.musicStep + 1) % 16;
      }
    }
  }

  private playChaseGrooveStep(step: number, intensity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    // E Dorian / Minor funk bassline (Bullitt / Midtown Madness vibe)
    const bassNotes = [82.41, 0, 82.41, 98.0, 110.0, 0, 98.0, 82.41, 73.42, 0, 82.41, 110.0, 123.47, 0, 110.0, 98.0];
    const freq = bassNotes[step];

    if (freq > 0) {
      const osc = this.ctx.createOscillator();
      const flt = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(420 + intensity * 520, now);
      flt.frequency.exponentialRampToValueAtTime(160, now + 0.16);
      g.gain.setValueAtTime(0.11 + intensity * 0.04, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
      osc.connect(flt);
      flt.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.2);
    }

    // Punchy Kick on 0, 4, 8, 12 + extra syncopated hit at high intensity
    if (step % 4 === 0 || (intensity > 0.55 && step === 10)) {
      const k = this.ctx.createOscillator();
      const kg = this.ctx.createGain();
      k.type = 'sine';
      k.frequency.setValueAtTime(125, now);
      k.frequency.exponentialRampToValueAtTime(38, now + 0.11);
      kg.gain.setValueAtTime(0.16, now);
      kg.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      k.connect(kg);
      kg.connect(this.masterGain);
      k.start(now);
      k.stop(now + 0.13);
    }

    // Crisp hi-hat / snare accent on offbeats during hot pursuit
    if (intensity > 0.3 && (step === 4 || step === 12)) {
      const brass = this.ctx.createOscillator();
      const bg = this.ctx.createGain();
      brass.type = 'triangle';
      brass.frequency.setValueAtTime(step === 4 ? 329.63 : 392.0, now);
      bg.gain.setValueAtTime(0.055 * intensity, now);
      bg.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      brass.connect(bg);
      bg.connect(this.masterGain);
      if (this.reverbSend) bg.connect(this.reverbSend);
      brass.start(now);
      brass.stop(now + 0.15);
    }
  }

  public updateEngine(rpm: number, throttle: number, slip: number, active: boolean): void {
    if (!this.ctx || !this.engineOsc1 || !this.engineOsc2 || !this.engineFilter || !this.engineGain) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!active) {
      this.engineGain.gain.setTargetAtTime(0.0, now, 0.08);
      this.screechGain?.gain.setTargetAtTime(0.0, now, 0.06);
      return;
    }

    const baseHz = this.vehicleProfile === 'bus' ? 36 : this.vehicleProfile === 'supercar' ? 78 : 48;
    const spanHz = this.vehicleProfile === 'bus' ? 95 : this.vehicleProfile === 'supercar' ? 280 : 182;
    const freq = baseHz + rpm * spanHz;

    this.engineOsc1.frequency.setTargetAtTime(freq, now, 0.035);
    this.engineOsc1B?.frequency.setTargetAtTime(
      freq * (this.vehicleProfile === 'muscle' ? 1.016 : 1.007),
      now,
      0.035
    );
    this.engineOsc2.frequency.setTargetAtTime(
      freq * (this.vehicleProfile === 'supercar' ? 1.498 : 0.502),
      now,
      0.035
    );
    // Authentic big-block V8 cam-lope burble at low RPM that smooths out at full roar
    if (this.engineLfo && this.engineLfoGain) {
      const lopeHz = this.vehicleProfile === 'muscle' ? 9.5 + rpm * 18 : 14 + rpm * 22;
      const lopeDepth = this.vehicleProfile === 'muscle' ? Math.max(0.012, (1 - rpm * 0.85) * 0.065) : 0.015;
      this.engineLfo.frequency.setTargetAtTime(lopeHz, now, 0.05);
      this.engineLfoGain.gain.setTargetAtTime(lopeDepth, now, 0.06);
    }
    this.engineFilter.frequency.setTargetAtTime(
      210 + rpm * 1380 + Math.abs(throttle) * 480,
      now,
      0.045
    );
    this.engineGain.gain.setTargetAtTime(0.15 + Math.abs(throttle) * 0.11 + rpm * 0.09, now, 0.045);

    // Exhaust decel pop / backfire crackle when snapping off throttle at high RPM!
    if (
      this.vehicleProfile !== 'bus' &&
      this.prevThrottle > 0.55 &&
      throttle <= 0.12 &&
      rpm > 0.55 &&
      now - this.lastPopTime > 0.45
    ) {
      this.lastPopTime = now;
      this.playExhaustPop();
    }
    this.prevThrottle = throttle;

    if (this.screechGain && this.screechFilter) {
      const sVol = slip > 0.28 ? Math.min(0.16, (slip - 0.25) * 0.22) : 0;
      this.screechGain.gain.setTargetAtTime(sVol, now, 0.05);
      this.screechFilter.frequency.setTargetAtTime(1250 + slip * 480, now, 0.05);
    }
    if (this.realSkidGain) {
      const realVol = slip > 0.3 ? Math.min(0.45, (slip - 0.28) * 0.55) : 0;
      this.realSkidGain.gain.setTargetAtTime(realVol, now, 0.06);
    }
  }

  private playExhaustPop(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const bursts = 2 + Math.floor(Math.random() * 2);
    for (let b = 0; b < bursts; b++) {
      const t0 = now + b * (0.055 + Math.random() * 0.04);
      const len = Math.floor(this.ctx.sampleRate * 0.065);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.18));
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const flt = this.ctx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.frequency.value = 180 + Math.random() * 140;
      flt.Q.value = 1.8;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.28, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.065);
      src.connect(flt);
      flt.connect(g);
      g.connect(this.masterGain);
      if (this.reverbSend) g.connect(this.reverbSend);
      src.start(t0);
    }
  }

  public playCrash(intensity: number, isTargetHit = false): void {
    // Trigger Gamepad Haptics / Rumble when connected!
    this.triggerGamepadRumble(Math.min(1, intensity), isTargetHit ? 220 : 110);

    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const mag = Math.min(1, Math.max(0.15, intensity));

    // Layer real recorded CC0 sheet-metal collision crunch when loaded!
    const sampleBuf = isTargetHit && mag > 0.45 ? this.realCrashBuf : this.realCrashShortBuf || this.realCrashBuf;
    if (sampleBuf) {
      const s = this.ctx.createBufferSource();
      s.buffer = sampleBuf;
      s.playbackRate.value = 0.92 + Math.random() * 0.18;
      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.68 * mag, now);
      s.connect(sg);
      sg.connect(this.masterGain);
      if (this.reverbSend) sg.connect(this.reverbSend);
      s.start(now);
    }

    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'triangle';
    thump.frequency.setValueAtTime(isTargetHit ? 145 : 110, now);
    thump.frequency.exponentialRampToValueAtTime(34, now + 0.22);
    thumpGain.gain.setValueAtTime(0.55 * mag, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    thump.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    if (this.reverbSend) thumpGain.connect(this.reverbSend);
    thump.start(now);
    thump.stop(now + 0.25);

    const len = Math.floor(this.ctx.sampleRate * 0.28);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.28));
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = isTargetHit ? 920 : 620;
    bp.Q.value = 1.4;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.62 * mag, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    if (this.reverbSend) g.connect(this.reverbSend);
    src.start(now);
  }

  public playPropSmash(isHydrant: boolean): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isHydrant ? 'square' : 'triangle';
    osc.frequency.setValueAtTime(isHydrant ? 520 : 280, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.14);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playCheckpoint(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const notes = [587.33, 880.0];
    notes.forEach((f, i) => {
      const now = this.ctx!.currentTime + i * 0.08;
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now);
      g.gain.setValueAtTime(0.24, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now);
      osc.stop(now + 0.26);
    });
  }

  public playBeep(high = false): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(high ? 880 : 440, now);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (high ? 0.32 : 0.16));
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.34);
  }

  public playVictory(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const now = this.ctx!.currentTime + i * 0.1;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.26, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
      osc.connect(gain);
      gain.connect(this.masterGain!);
      osc.start(now);
      osc.stop(now + 0.45);
    });
  }

  public playPassByWhoosh(pan: number, speedRatio: number): void {
    if (!this.ctx || !this.masterGain || this.muted || !this.realPassByBuf) return;
    const now = this.ctx.currentTime;
    if (now - this.lastPassByTime < 0.72) return;
    this.lastPassByTime = now;

    const src = this.ctx.createBufferSource();
    src.buffer = this.realPassByBuf;
    src.playbackRate.value = THREE.MathUtils.clamp(0.95 + speedRatio * 0.55, 0.9, 1.65);

    const g = this.ctx.createGain();
    const peak = THREE.MathUtils.clamp(0.22 + speedRatio * 0.28, 0.18, 0.52);
    g.gain.setValueAtTime(peak, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.85);

    if (this.ctx.createStereoPanner) {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = THREE.MathUtils.clamp(pan, -0.9, 0.9);
      src.connect(g);
      g.connect(panner);
      panner.connect(this.masterGain);
    } else {
      src.connect(g);
      g.connect(this.masterGain);
    }
    src.start(now, 0.15, 0.9);
  }

  private triggerGamepadRumble(strength: number, durationMs: number): void {
    if (!navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    for (const pad of pads) {
      const act = (pad as Gamepad & { vibrationActuator?: { playEffect?: (type: string, params: Record<string, number>) => Promise<void> } })?.vibrationActuator;
      if (act?.playEffect) {
        void act.playEffect('dual-rumble', {
          duration: durationMs,
          strongMagnitude: strength,
          weakMagnitude: strength * 0.7,
        }).catch(() => {});
      }
    }
  }
}
