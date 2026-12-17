/**
 * AAA Console Racing Instrument Cluster rendered onto a crisp High-DPI <canvas>:
 * - Right: Brushed-steel chrome bezel analog tachometer (0..8 x1000 RPM, crimson redline 6.5-8,
 *   luminous red needle, centered digital MPH readout, bottom glowing cyan NITRO arc, bold GEAR numeral)
 * - Left: Top-down vector car chassis & 4-wheel integrity schematic (silver-green -> amber -> crimson)
 */
export class TachometerCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cssW = 340;
  private cssH = 216;
  private dpr = 1;
  private smoothRpm = 0.1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.resize();
  }

  private resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
    this.canvas.style.width = `${this.cssW}px`;
    this.canvas.style.height = `${this.cssH}px`;
  }

  public render(data: {
    mph: number;
    rpm: number; // 0..1
    gear: number; // 0=R, 1..5
    nitroPct: number; // 0..100
    playerHpPct: number; // 0..100
  }): void {
    const ctx = this.ctx;
    this.smoothRpm += (Math.max(0.08, Math.min(1, data.rpm)) - this.smoothRpm) * 0.25;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    // 1. Left Side: Top-Down Car Chassis & Tire Damage Schematic
    this.drawChassisSchematic(ctx, 56, 134, data.playerHpPct);

    // 2. Right Side: Circular Brushed-Steel Analog Tachometer + Digital MPH + Nitro Arc
    const cx = 204;
    const cy = 112;
    const r = 84;
    this.drawTachometerDial(ctx, cx, cy, r, this.smoothRpm, data.mph, data.nitroPct);

    // 3. Oversized Italic GEAR Numeral flanking the lower-right rim (matches ref_aaa_hud!)
    const gearText = data.gear === 0 ? 'R' : String(data.gear);
    ctx.save();
    ctx.font = 'italic 800 44px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = data.gear === 0 ? '#ef4444' : '#f8fafc';
    ctx.fillText(gearText, cx + r + 14, cy + 44);
    ctx.font = '700 11px "Barlow Condensed", sans-serif';
    ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
    ctx.fillText('GEAR', cx + r + 15, cy + 16);
    ctx.restore();

    ctx.restore();
  }

  private drawChassisSchematic(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    hpPct: number
  ): void {
    const pct = Math.max(0, Math.min(100, hpPct));
    const healthy = pct > 62;
    const warn = pct <= 62 && pct > 28;
    const lineCol = healthy
      ? 'rgba(226, 232, 240, 0.85)'
      : warn
        ? 'rgba(251, 191, 36, 0.92)'
        : 'rgba(248, 113, 113, 0.96)';
    const wheelCol = healthy ? '#4ade80' : warn ? '#f59e0b' : '#ef4444';
    const bodyFill = healthy
      ? 'rgba(15, 23, 32, 0.62)'
      : warn
        ? 'rgba(120, 53, 15, 0.58)'
        : 'rgba(127, 29, 29, 0.68)';

    ctx.save();
    ctx.translate(cx, cy);

    // Subtle dark backing aura for street-legibility without a box!
    const bgGlow = ctx.createRadialGradient(0, 0, 10, 0, 0, 56);
    bgGlow.addColorStop(0, 'rgba(8, 12, 18, 0.72)');
    bgGlow.addColorStop(1, 'rgba(8, 12, 18, 0)');
    ctx.fillStyle = bgGlow;
    ctx.beginPath();
    ctx.arc(0, 0, 56, 0, Math.PI * 2);
    ctx.fill();

    // 4 Wheel / Suspension Integrity Pods (glowing amber/red on damage!)
    const wheels: Array<[number, number]> = [
      [-23, -24],
      [15, -24],
      [-23, 16],
      [15, 16],
    ];
    ctx.shadowColor = wheelCol;
    ctx.shadowBlur = 7;
    ctx.fillStyle = wheelCol;
    for (const [wx, wy] of wheels) {
      ctx.beginPath();
      ctx.roundRect(wx, wy, 8, 18, 2.5);
      ctx.fill();
    }
    ctx.shadowBlur = 0;

    // Sleek Fastback Top-Down Car Silhouette
    ctx.fillStyle = bodyFill;
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(-14, -44);
    ctx.quadraticCurveTo(0, -49, 14, -44);
    ctx.lineTo(19, -30);
    ctx.lineTo(19, 32);
    ctx.lineTo(15, 44);
    ctx.quadraticCurveTo(0, 47, -15, 44);
    ctx.lineTo(-19, 32);
    ctx.lineTo(-19, -30);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Windshield & Fastback Rear Louver Glass Lines
    ctx.strokeStyle = 'rgba(186, 204, 224, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    // Front hood crease + windshield
    ctx.moveTo(-14, -14);
    ctx.quadraticCurveTo(0, -18, 14, -14);
    ctx.lineTo(11, -3);
    ctx.quadraticCurveTo(0, -5, -11, -3);
    ctx.closePath();
    ctx.stroke();

    // Rear fastback glass
    ctx.beginPath();
    ctx.moveTo(-11, 14);
    ctx.lineTo(11, 14);
    ctx.lineTo(13, 30);
    ctx.lineTo(-13, 30);
    ctx.closePath();
    ctx.stroke();

    // Crisp % label right beneath chassis
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = lineCol;
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 5;
    ctx.fillText(`${Math.round(pct)}%`, 0, 62);

    ctx.restore();
  }

  private drawTachometerDial(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    r: number,
    rpmNorm: number,
    mph: number,
    nitroPct: number
  ): void {
    const startAng = (135 * Math.PI) / 180;
    const endAng = (405 * Math.PI) / 180; // 270 deg full sweep (or 240 deg matching ref)
    const sweepStart = (142 * Math.PI) / 180;
    const sweepEnd = (398 * Math.PI) / 180; // 256 deg sweep from 0..8
    const sweepSpan = sweepEnd - sweepStart;

    // Drop shadow behind whole chrome bezel
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 5;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 7, 0, Math.PI * 2);
    ctx.fillStyle = '#12161c';
    ctx.fill();
    ctx.restore();

    // Brushed Metallic Chrome Outer Bezel Ring
    const bezelGrad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    bezelGrad.addColorStop(0, '#eef2f6');
    bezelGrad.addColorStop(0.24, '#7d8896');
    bezelGrad.addColorStop(0.5, '#d7dee7');
    bezelGrad.addColorStop(0.76, '#4c5664');
    bezelGrad.addColorStop(1, '#bcc6d2');
    ctx.beginPath();
    ctx.arc(cx, cy, r + 7, 0, Math.PI * 2);
    ctx.fillStyle = bezelGrad;
    ctx.fill();

    // Inner dark chamfer lip
    ctx.beginPath();
    ctx.arc(cx, cy, r + 1.5, 0, Math.PI * 2);
    ctx.fillStyle = '#090d12';
    ctx.fill();

    // Recessed Dark Gunmetal Dial Face with subtle metallic radial sheen
    const dialGrad = ctx.createRadialGradient(cx, cy - r * 0.25, 6, cx, cy, r);
    dialGrad.addColorStop(0, '#222b36');
    dialGrad.addColorStop(0.62, '#10151c');
    dialGrad.addColorStop(1, '#070a0e');
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = dialGrad;
    ctx.fill();

    // Subtle Redline Crimson Glow Arc (6.5 to 8)
    const redStart = sweepStart + (6.5 / 8) * sweepSpan;
    ctx.save();
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.92)';
    ctx.lineWidth = 6.5;
    ctx.shadowColor = 'rgba(239, 68, 68, 0.85)';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 6, redStart, sweepEnd);
    ctx.stroke();
    ctx.restore();

    // Fine RPM Track Arc (0 to 6.5)
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.22)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 6, sweepStart, redStart);
    ctx.stroke();

    // Major & Minor RPM Ticks + Numerals (0..8)
    for (let i = 0; i <= 32; i++) {
      const val = i / 4; // 0.0 .. 8.0
      const frac = val / 8;
      const a = sweepStart + frac * sweepSpan;
      const isMajor = i % 4 === 0;
      const isRed = val >= 6.5;

      const rOuter = r - 4;
      const rInner = isMajor ? r - 15 : r - 10;
      ctx.strokeStyle = isRed
        ? '#ef4444'
        : isMajor
          ? '#f1f5f9'
          : 'rgba(186, 198, 214, 0.45)';
      ctx.lineWidth = isMajor ? 2.4 : 1.1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * rInner, cy + Math.sin(a) * rInner);
      ctx.lineTo(cx + Math.cos(a) * rOuter, cy + Math.sin(a) * rOuter);
      ctx.stroke();

      if (isMajor) {
        const numR = r - 26;
        const nx = cx + Math.cos(a) * numR;
        const ny = cy + Math.sin(a) * numR;
        ctx.font = '700 16px "Barlow Condensed", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isRed ? '#f87171' : '#e2e8f0';
        ctx.fillText(String(Math.round(val)), nx, ny);
      }
    }

    // Dial micro-label "RPM x1000"
    ctx.font = '600 10px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(160, 174, 192, 0.72)';
    ctx.fillText('RPM', cx, cy - 26);

    // Sweeping Luminous Crimson Tachometer Needle
    const needleAng = sweepStart + rpmNorm * sweepSpan;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(needleAng);

    // Glow & drop shadow
    ctx.shadowColor = 'rgba(239, 68, 68, 0.9)';
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#ff3b30';
    ctx.beginPath();
    ctx.moveTo(-14, -2.8);
    ctx.lineTo(r - 12, -1.1);
    ctx.lineTo(r - 8, 0);
    ctx.lineTo(r - 12, 1.1);
    ctx.lineTo(-14, 2.8);
    ctx.closePath();
    ctx.fill();

    // Brushed Metallic Center Needle Cap
    ctx.shadowBlur = 0;
    const capGrad = ctx.createRadialGradient(-2, -2, 1, 0, 0, 10);
    capGrad.addColorStop(0, '#f8fafc');
    capGrad.addColorStop(0.5, '#64748b');
    capGrad.addColorStop(1, '#0f172a');
    ctx.fillStyle = capGrad;
    ctx.beginPath();
    ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Recessed Center-Bottom Digital Speedometer Plate (matches ref_aaa_hud!)
    const boxW = 66;
    const boxH = 42;
    const bx = cx - boxW * 0.5;
    const by = cy + 16;
    ctx.fillStyle = 'rgba(10, 14, 20, 0.92)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(bx + 5, by);
    ctx.lineTo(bx + boxW - 5, by);
    ctx.lineTo(bx + boxW, by + 5);
    ctx.lineTo(bx + boxW, by + boxH - 5);
    ctx.lineTo(bx + boxW - 5, by + boxH);
    ctx.lineTo(bx + 5, by + boxH);
    ctx.lineTo(bx, by + boxH - 5);
    ctx.lineTo(bx, by + 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Bold Digital MPH Value
    ctx.font = '800 28px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(Math.max(0, Math.round(mph))), cx, by + 17);

    ctx.font = '700 10px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('MPH', cx, by + 34);

    // Bottom Curved Glowing Cyan NITRO Pressure Arc wrapping the lower bezel rim!
    const nitroStart = (48 * Math.PI) / 180;
    const nitroEnd = (132 * Math.PI) / 180;
    const nitroSpan = nitroEnd - nitroStart;
    const nFrac = Math.max(0, Math.min(1, nitroPct / 100));

    // Recessed Nitro arc trough
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4, nitroStart, nitroEnd);
    ctx.strokeStyle = 'rgba(15, 23, 34, 0.92)';
    ctx.lineWidth = 9.5;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Glowing Cyan Fill Arc (draws symmetrically from bottom-left to bottom-right!)
    if (nFrac > 0.01) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r + 4, nitroEnd - nFrac * nitroSpan, nitroEnd);
      const nGrad = ctx.createLinearGradient(cx - 56, cy + r, cx + 56, cy + r);
      nGrad.addColorStop(0, '#0284c7');
      nGrad.addColorStop(0.5, '#38bdf8');
      nGrad.addColorStop(1, '#e0f2fe');
      ctx.strokeStyle = nGrad;
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 12;
      ctx.lineWidth = 6.5;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // Crisp NITRO micro-label inside bottom rim
    ctx.font = '700 10px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = nFrac > 0.15 ? '#7dd3fc' : 'rgba(148, 163, 184, 0.55)';
    ctx.fillText('NITRO', cx, cy + r - 12);

    // unused vars guard
    void startAng;
    void endAng;
  }
}
