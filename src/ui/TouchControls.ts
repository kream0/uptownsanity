import type { VehicleInput } from '../gameplay/VehiclePhysics';

export interface TouchControlCallbacks {
  onCam?: () => void;
  onHorn?: () => void;
  onReset?: () => void;
  onPause?: () => void;
  onFirstTouch?: () => void;
}

type PedalKey = 'gas' | 'brake' | 'drift' | 'nitro';

interface DeviceOrientationEventIOS extends DeviceOrientationEvent {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

/**
 * Detects whether the current device primarily uses touch / coarse pointer input.
 */
export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const hasTouch = 'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;
  return coarse || hasTouch;
}

/**
 * Multi-touch motorsport controls overlay for phones & tablets (`#touch-controls`).
 *
 * DOM / CSS contract (for `src/styles/main.css`):
 * - Root: `#touch-controls.touch-controls` (`.visible` | `.hidden`)
 * - Utility bar: `.touch-util-bar` > `.touch-util-btn` (`.touch-btn-cam`, `.touch-btn-horn`,
 *   `.touch-btn-reset`, `.touch-btn-pause`, `.touch-btn-tilt`, `.active`, `.pressed`)
 * - Left steering pad: `.touch-steer-zone` > `.touch-steer-pad` (`.pressed`, `.steer-left`,
 *   `.steer-right`) > `.touch-steer-arrow.left`, `.touch-steer-track` > `.touch-steer-thumb`
 *   (positioned via `--steer-offset`, `-1..+1`), `.touch-steer-arrow.right`, `.touch-steer-label`
 * - Right pedal cluster: `.touch-pedal-zone` > `.touch-stunt-row` (`.touch-btn-nitro`,
 *   `.touch-btn-drift`) + `.touch-main-pedals` (`.touch-btn-brake`, `.touch-btn-gas`)
 *
 * Zero per-frame allocations: `getInput()` mutates and returns a reusable `VehicleInput` object.
 */
export class TouchControls {
  public readonly element: HTMLDivElement;

  private readonly parent: HTMLElement;
  private readonly callbacks: TouchControlCallbacks;

  private readonly steerPad: HTMLDivElement;
  private readonly steerThumb: HTMLDivElement;
  private readonly tiltBtn: HTMLButtonElement;
  private readonly pedalEls: Record<PedalKey, HTMLButtonElement>;

  // Multi-touch pointer tracking
  private steerPointerId: number | null = null;
  private touchSteerValue = 0; // VehicleInput convention: +1 = full left, -1 = full right
  private gyroSteerValue = 0;
  private tiltEnabled = false;
  private tiltListening = false;

  private readonly pedalPointers: Record<PedalKey, Set<number>> = {
    gas: new Set(),
    brake: new Set(),
    drift: new Set(),
    nitro: new Set(),
  };

  private drivingActive = false;
  private forcedVisible: boolean | null = null;
  private firstTouchFired = false;
  private disposed = false;

  // Reusable output object (zero per-frame GC allocations!)
  private readonly output: VehicleInput = {
    throttle: 0,
    steer: 0,
    brake: false,
    handbrake: false,
    nitro: false,
  };

  // Bound global listeners for clean disposal
  private readonly onWindowBlur = () => this.resetInputs();
  private readonly onVisibilityChange = () => {
    if (document.hidden) this.resetInputs();
  };
  private readonly onContextMenu = (e: Event) => e.preventDefault();
  private readonly onDeviceOrientation = (e: DeviceOrientationEvent) =>
    this.handleDeviceOrientation(e);

  constructor(parent: HTMLElement, callbacks: TouchControlCallbacks = {}) {
    this.parent = parent;
    this.callbacks = callbacks;

    this.element = document.createElement('div');
    this.element.id = 'touch-controls';
    this.element.className = 'touch-controls hidden';
    this.element.setAttribute('aria-label', 'Touch driving controls');
    this.element.style.touchAction = 'none';
    this.element.style.userSelect = 'none';
    (this.element.style as CSSStyleDeclaration & { webkitTouchCallout?: string }).webkitTouchCallout =
      'none';

    // 1. Compact Utility Bar (CAM, HORN, RESET, PAUSE, TILT)
    const utilBar = document.createElement('div');
    utilBar.className = 'touch-util-bar';

    const camBtn = this.makeUtilButton('CAM', 'touch-btn-cam', () => this.callbacks.onCam?.());
    const hornBtn = this.makeUtilButton('HORN', 'touch-btn-horn', () => this.callbacks.onHorn?.());
    const resetBtn = this.makeUtilButton('RESET', 'touch-btn-reset', () =>
      this.callbacks.onReset?.()
    );
    const pauseBtn = this.makeUtilButton('PAUSE', 'touch-btn-pause', () =>
      this.callbacks.onPause?.()
    );
    this.tiltBtn = this.makeUtilButton('TILT', 'touch-btn-tilt', () => {
      void this.toggleTiltSteer();
    });
    this.tiltBtn.setAttribute('aria-pressed', 'false');

    utilBar.append(camBtn, hornBtn, resetBtn, this.tiltBtn, pauseBtn);

    // 2. Left Thumb Zone: Dual-Paddle + Continuous Analog Slide Steering Bar
    const steerZone = document.createElement('div');
    steerZone.className = 'touch-steer-zone';

    this.steerPad = document.createElement('div');
    this.steerPad.className = 'touch-steer-pad';
    this.steerPad.setAttribute('role', 'slider');
    this.steerPad.setAttribute('aria-label', 'Steering');
    this.steerPad.setAttribute('aria-valuemin', '-1');
    this.steerPad.setAttribute('aria-valuemax', '1');
    this.steerPad.setAttribute('aria-valuenow', '0');

    const leftArrow = document.createElement('span');
    leftArrow.className = 'touch-steer-arrow left';
    leftArrow.textContent = '◀';

    const steerTrack = document.createElement('div');
    steerTrack.className = 'touch-steer-track';
    this.steerThumb = document.createElement('div');
    this.steerThumb.className = 'touch-steer-thumb';
    steerTrack.appendChild(this.steerThumb);

    const rightArrow = document.createElement('span');
    rightArrow.className = 'touch-steer-arrow right';
    rightArrow.textContent = '▶';

    const steerLabel = document.createElement('span');
    steerLabel.className = 'touch-steer-label';
    steerLabel.textContent = 'STEER';

    this.steerPad.append(leftArrow, steerTrack, rightArrow, steerLabel);
    steerZone.appendChild(this.steerPad);

    // 3. Right Thumb Zone: Stunt Row (NITRO + DRIFT) & Main Pedals (BRAKE/REV + GAS)
    const pedalZone = document.createElement('div');
    pedalZone.className = 'touch-pedal-zone';

    const stuntRow = document.createElement('div');
    stuntRow.className = 'touch-stunt-row';
    const nitroBtn = this.makePedalButton('NITRO', 'BOOST', 'touch-btn-nitro', 'nitro');
    const driftBtn = this.makePedalButton('DRIFT', 'E-BRAKE', 'touch-btn-drift', 'drift');
    stuntRow.append(nitroBtn, driftBtn);

    const mainPedals = document.createElement('div');
    mainPedals.className = 'touch-main-pedals';
    const brakeBtn = this.makePedalButton('BRAKE', 'REV', 'touch-btn-brake', 'brake');
    const gasBtn = this.makePedalButton('GAS', 'DRIVE', 'touch-btn-gas', 'gas');
    mainPedals.append(brakeBtn, gasBtn);

    pedalZone.append(stuntRow, mainPedals);

    this.pedalEls = {
      gas: gasBtn,
      brake: brakeBtn,
      drift: driftBtn,
      nitro: nitroBtn,
    };

    this.element.append(utilBar, steerZone, pedalZone);
    this.parent.appendChild(this.element);

    this.bindSteeringEvents();
    this.element.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    this.updateVisibility();
    this.updateSteerVisual(0);
  }

  public isEnabled(): boolean {
    if (this.forcedVisible !== null) return this.forcedVisible;
    return isTouchDevice();
  }

  public setDrivingActive(active: boolean): void {
    this.drivingActive = active;
    if (!active) {
      this.resetInputs();
    }
    this.updateVisibility();
  }

  public setForcedVisible(forced: boolean | null): void {
    this.forcedVisible = forced;
    if (!this.isEnabled()) {
      this.resetInputs();
    }
    this.updateVisibility();
  }

  public getInput(): VehicleInput {
    const gasHeld = this.pedalPointers.gas.size > 0;
    const brakeHeld = this.pedalPointers.brake.size > 0;
    const driftHeld = this.pedalPointers.drift.size > 0;
    const nitroHeld = this.pedalPointers.nitro.size > 0;

    // If both pedals are pressed simultaneously, brake safely takes precedence
    if (brakeHeld && !gasHeld) {
      this.output.throttle = -1;
      this.output.brake = true;
    } else if (brakeHeld && gasHeld) {
      this.output.throttle = 0;
      this.output.brake = true;
    } else if (gasHeld) {
      this.output.throttle = 1;
      this.output.brake = false;
    } else {
      this.output.throttle = 0;
      this.output.brake = false;
    }

    // Touch pad always overrides tilt gyro while thumb is down
    const steer =
      this.steerPointerId !== null
        ? this.touchSteerValue
        : this.tiltEnabled
          ? this.gyroSteerValue
          : 0;

    this.output.steer = steer;
    this.output.handbrake = driftHeld;
    this.output.nitro = nitroHeld;
    return this.output;
  }

  public resetInputs(): void {
    this.steerPointerId = null;
    this.touchSteerValue = 0;
    this.gyroSteerValue = 0;

    (Object.keys(this.pedalPointers) as PedalKey[]).forEach((key) => {
      this.pedalPointers[key].clear();
      this.pedalEls[key].classList.remove('pressed');
    });

    this.steerPad.classList.remove('pressed', 'steer-left', 'steer-right');
    this.updateSteerVisual(0);

    this.output.throttle = 0;
    this.output.steer = 0;
    this.output.brake = false;
    this.output.handbrake = false;
    this.output.nitro = false;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetInputs();
    if (this.tiltListening) {
      window.removeEventListener('deviceorientation', this.onDeviceOrientation);
      this.tiltListening = false;
    }
    this.element.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.element.remove();
  }

  private updateVisibility(): void {
    const show = this.drivingActive && this.isEnabled();
    this.element.classList.toggle('visible', show);
    this.element.classList.toggle('hidden', !show);
  }

  private notifyFirstTouch(): void {
    if (!this.firstTouchFired) {
      this.firstTouchFired = true;
      this.callbacks.onFirstTouch?.();
    }
  }

  private hapticTap(ms = 8): void {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(ms);
      } catch {
        // Ignore blocked vibration in sandboxed iframes/iOS Safari
      }
    }
  }

  private makeUtilButton(
    label: string,
    extraClass: string,
    onTap: () => void
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `touch-util-btn ${extraClass}`;
    btn.textContent = label;
    btn.style.touchAction = 'none';

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.notifyFirstTouch();
      btn.classList.add('pressed');
      this.hapticTap(6);
      onTap();
    });

    const release = () => btn.classList.remove('pressed');
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', release);
    return btn;
  }

  private makePedalButton(
    title: string,
    sub: string,
    extraClass: string,
    key: PedalKey
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `touch-pedal ${extraClass}`;
    btn.style.touchAction = 'none';

    const tSpan = document.createElement('span');
    tSpan.className = 'touch-pedal-title';
    tSpan.textContent = title;
    const sSpan = document.createElement('span');
    sSpan.className = 'touch-pedal-sub';
    sSpan.textContent = sub;
    btn.append(tSpan, sSpan);

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.notifyFirstTouch();
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events without active pointer may ignore capture
      }
      const set = this.pedalPointers[key];
      const wasEmpty = set.size === 0;
      set.add(e.pointerId);
      btn.classList.add('pressed');
      if (wasEmpty) this.hapticTap(8);
    });

    const endTouch = (e: PointerEvent) => {
      e.preventDefault();
      const set = this.pedalPointers[key];
      set.delete(e.pointerId);
      if (set.size === 0) {
        btn.classList.remove('pressed');
      }
    };

    btn.addEventListener('pointerup', endTouch);
    btn.addEventListener('pointercancel', endTouch);
    btn.addEventListener('lostpointercapture', endTouch);
    return btn;
  }

  private bindSteeringEvents(): void {
    const pad = this.steerPad;

    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.notifyFirstTouch();
      if (this.steerPointerId !== null) return;
      this.steerPointerId = e.pointerId;
      try {
        pad.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable on synthetic events
      }
      pad.classList.add('pressed');
      this.hapticTap(6);
      this.updateSteerFromClientX(e.clientX);
    });

    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.steerPointerId) return;
      e.preventDefault();
      this.updateSteerFromClientX(e.clientX);
    });

    const endSteer = (e: PointerEvent) => {
      if (e.pointerId !== this.steerPointerId) return;
      e.preventDefault();
      this.steerPointerId = null;
      this.touchSteerValue = 0;
      pad.classList.remove('pressed', 'steer-left', 'steer-right');
      this.updateSteerVisual(this.tiltEnabled ? this.gyroSteerValue : 0);
    };

    pad.addEventListener('pointerup', endSteer);
    pad.addEventListener('pointercancel', endSteer);
    pad.addEventListener('lostpointercapture', endSteer);
  }

  private updateSteerFromClientX(clientX: number): void {
    const rect = this.steerPad.getBoundingClientRect();
    const halfW = Math.max(1, rect.width * 0.5);
    const centerX = rect.left + halfW;
    // normX: -1 at left edge, +1 at right edge
    const normX = Math.max(-1, Math.min(1, (clientX - centerX) / halfW));

    const deadzone = 0.08;
    const absX = Math.abs(normX);
    let curved = 0;
    if (absX > deadzone) {
      const scaled = (absX - deadzone) / (1 - deadzone);
      // Slight gentle curve near center with crisp lock near outer paddles
      curved = Math.sign(normX) * Math.pow(Math.min(1, scaled * 1.08), 1.12);
    }

    // VehicleInput convention: +1 = FULL LEFT, -1 = FULL RIGHT
    this.touchSteerValue = -curved;
    this.steerPad.classList.toggle('steer-left', this.touchSteerValue > 0.05);
    this.steerPad.classList.toggle('steer-right', this.touchSteerValue < -0.05);
    this.updateSteerVisual(this.touchSteerValue);
  }

  private updateSteerVisual(steerValue: number): void {
    // Visual offset: -1 = left, +1 = right (negation of VehicleInput +1=left!)
    const visualOffset = Math.max(-1, Math.min(1, -steerValue));
    this.steerThumb.style.setProperty('--steer-offset', visualOffset.toFixed(3));
    this.steerPad.setAttribute('aria-valuenow', steerValue.toFixed(2));
  }

  private async toggleTiltSteer(): Promise<void> {
    if (this.tiltEnabled) {
      this.tiltEnabled = false;
      this.gyroSteerValue = 0;
      this.tiltBtn.classList.remove('active');
      this.tiltBtn.setAttribute('aria-pressed', 'false');
      if (this.tiltListening) {
        window.removeEventListener('deviceorientation', this.onDeviceOrientation);
        this.tiltListening = false;
      }
      if (this.steerPointerId === null) this.updateSteerVisual(0);
      return;
    }

    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      return;
    }

    const DOE = window.DeviceOrientationEvent as unknown as DeviceOrientationEventIOS;
    if (typeof DOE.requestPermission === 'function') {
      try {
        const res = await DOE.requestPermission();
        if (res !== 'granted') return;
      } catch {
        return;
      }
    }

    if (this.disposed) return;
    this.tiltEnabled = true;
    this.tiltBtn.classList.add('active');
    this.tiltBtn.setAttribute('aria-pressed', 'true');
    if (!this.tiltListening) {
      window.addEventListener('deviceorientation', this.onDeviceOrientation);
      this.tiltListening = true;
    }
  }

  private handleDeviceOrientation(e: DeviceOrientationEvent): void {
    if (!this.tiltEnabled) return;
    const angle =
      typeof screen !== 'undefined' && screen.orientation
        ? screen.orientation.angle
        : ((window as unknown as { orientation?: number }).orientation ?? 0);

    // Positive tiltDeg = tilting right; negative tiltDeg = tilting left
    let tiltDeg = 0;
    if (angle === 90) {
      tiltDeg = e.beta ?? 0;
    } else if (angle === 270 || angle === -90) {
      tiltDeg = -(e.beta ?? 0);
    } else {
      tiltDeg = e.gamma ?? 0;
    }

    const deadzoneDeg = 4;
    const fullLockDeg = 28;
    const absDeg = Math.abs(tiltDeg);
    let targetSteer = 0;
    if (absDeg > deadzoneDeg) {
      const mag = Math.min(1, (absDeg - deadzoneDeg) / (fullLockDeg - deadzoneDeg));
      // VehicleInput: +1 = left (negative tiltDeg), -1 = right (positive tiltDeg)
      targetSteer = -Math.sign(tiltDeg) * mag;
    }

    // Light exponential smoothing eliminates hand micro-tremor
    this.gyroSteerValue += (targetSteer - this.gyroSteerValue) * 0.25;
    if (this.steerPointerId === null) {
      this.updateSteerVisual(this.gyroSteerValue);
    }
  }
}
