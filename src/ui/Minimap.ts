import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  GRID_MAX,
  GRID_MIN,
  ROAD_WIDTH,
  STUNT_RAMPS,
} from '../world/Terrain';
import { Vehicle } from '../gameplay/VehiclePhysics';

/**
 * Circular Brushed-Chrome Beveled GPS Compass Radar (modeled from ref_aaa_hud):
 * - Heading-up rotating San Francisco road/block map centered on the player
 * - Rotating compass bezel markings (crimson N + E/S/W ticks)
 * - Pulsing crimson target beacon + edge-clamped directional chevron when off-radar
 * - Crisp metallic 3D outer bezel with zero rectangular web framing
 */
export class Minimap {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cssSize = 204;
  private dpr = 1;
  private expanded = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.resize(204);
  }

  public setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    this.resize(expanded ? 290 : 204);
  }

  private resize(sizePx: number): void {
    this.cssSize = sizePx;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(sizePx * this.dpr);
    this.canvas.height = Math.round(sizePx * this.dpr);
    this.canvas.style.width = `${sizePx}px`;
    this.canvas.style.height = `${sizePx}px`;
  }

  public render(
    player: Vehicle,
    target: Vehicle | null,
    traffic: Vehicle[],
    cops: Vehicle[] = [],
    checkpointPos: { x: number; z: number } | null = null
  ): void {
    const ctx = this.ctx;
    const s = this.cssSize;
    const cx = s * 0.5;
    const cy = s * 0.5;
    const outerR = s * 0.5 - 6;
    const innerR = outerR - 7;
    // Meters shown from center to radar rim (zooms out smoothly when expanded)
    const radarRangeM = this.expanded ? 280 : 175;
    const pxPerM = innerR / radarRangeM;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, s, s);

    // 1. Soft drop shadow under circular chrome bezel
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 5;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.fillStyle = '#0b1016';
    ctx.fill();
    ctx.restore();

    // 2. Clip to interior radar glass disc
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.clip();

    // Dark atmospheric radar sea/land base
    const baseGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, innerR);
    baseGrad.addColorStop(0, '#18212b');
    baseGrad.addColorStop(1, '#0c1219');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, s, s);

    // Transform into Player-Centered, Heading-Up coordinate frame!
    // In our 3D world, forward vector is (sin(yaw), cos(yaw)), so rotating map by (yaw - PI)
    // maps forward -> -Y (straight UP on the radar!)
    const mapRot = player.yaw - Math.PI;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(mapRot);

    const toLocalX = (wx: number) => (wx - player.pos.x) * pxPerM;
    const toLocalY = (wz: number) => (wz - player.pos.z) * pxPerM;

    // San Francisco Bay water east of Embarcadero shoreline
    const bayX = toLocalX(BAY_SHORELINE_X);
    ctx.fillStyle = '#0d3147';
    ctx.fillRect(bayX, -s * 2, s * 4, s * 4);

    // City blocks & parks
    const blockPx = (BLOCK_STRIDE - ROAD_WIDTH) * pxPerM;
    for (let bx = GRID_MIN; bx < GRID_MAX; bx++) {
      for (let bz = GRID_MIN; bz < GRID_MAX; bz++) {
        const rx = toLocalX((bx + 0.5) * BLOCK_STRIDE);
        const rz = toLocalY((bz + 0.5) * BLOCK_STRIDE);
        const isPark = (bx === -1 && bz === 1) || (bx === 1 && bz === -2);
        ctx.fillStyle = isPark ? '#1c4a35' : '#25313e';
        ctx.fillRect(rx - blockPx * 0.5, rz - blockPx * 0.5, blockPx, blockPx);
      }
    }

    // Crisp San Francisco Avenue & Cross-Street Grid
    ctx.strokeStyle = '#4b5a6b';
    ctx.lineWidth = Math.max(3.2, ROAD_WIDTH * pxPerM);
    const minP = GRID_MIN * BLOCK_STRIDE;
    const maxP = GRID_MAX * BLOCK_STRIDE;
    for (let i = GRID_MIN; i <= GRID_MAX; i++) {
      const roadCoord = i * BLOCK_STRIDE;
      ctx.beginPath();
      ctx.moveTo(toLocalX(roadCoord), toLocalY(minP));
      ctx.lineTo(toLocalX(roadCoord), toLocalY(maxP));
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(toLocalX(minP), toLocalY(roadCoord));
      ctx.lineTo(toLocalX(maxP), toLocalY(roadCoord));
      ctx.stroke();
    }

    // Center-line road accents
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    for (let i = GRID_MIN; i <= GRID_MAX; i++) {
      const roadCoord = i * BLOCK_STRIDE;
      ctx.beginPath();
      ctx.moveTo(toLocalX(roadCoord), toLocalY(minP));
      ctx.lineTo(toLocalX(roadCoord), toLocalY(maxP));
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(toLocalX(minP), toLocalY(roadCoord));
      ctx.lineTo(toLocalX(maxP), toLocalY(roadCoord));
      ctx.stroke();
    }

    // Stunt ramp markers (amber pips)
    ctx.fillStyle = '#f59e0b';
    for (const r of STUNT_RAMPS) {
      ctx.fillRect(toLocalX(r.x) - 2, toLocalY(r.z) - 2, 4, 4);
    }

    // Civilian SF traffic blips
    ctx.fillStyle = 'rgba(203, 213, 225, 0.52)';
    for (const t of traffic) {
      ctx.beginPath();
      ctx.arc(toLocalX(t.pos.x), toLocalY(t.pos.z), 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pursuing SFPD Interceptor flashing red/blue radar blips
    const sirenAlt = Math.sin(performance.now() * 0.018) > 0;
    for (const c of cops) {
      const lx = toLocalX(c.pos.x);
      const ly = toLocalY(c.pos.z);
      ctx.fillStyle = sirenAlt ? '#3b82f6' : '#ef4444';
      ctx.shadowColor = ctx.fillStyle;
      ctx.shadowBlur = 7;
      ctx.beginPath();
      ctx.arc(lx, ly, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowBlur = 0;

    ctx.restore(); // Exit rotated world space

    // 3. Subtle concentric GPS radar range rings & crosshairs
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (const frac of [0.38, 0.7]) {
      ctx.beginPath();
      ctx.arc(cx, cy, innerR * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Helper to draw a pulsing beacon (clamped cleanly to radar rim if outside range!)
    const drawObjectiveBlip = (wx: number, wz: number, color: string, glow: string) => {
      const dx = (wx - player.pos.x) * pxPerM;
      const dz = (wz - player.pos.z) * pxPerM;
      const cosR = Math.cos(mapRot);
      const sinR = Math.sin(mapRot);
      const rx = dx * cosR - dz * sinR;
      const ry = dx * sinR + dz * cosR;
      const dist = Math.hypot(rx, ry);
      const maxR = innerR - 14;
      const pulse = 6.5 + Math.sin(performance.now() * 0.01) * 2.8;

      if (dist <= maxR) {
        const bx = cx + rx;
        const by = cy + ry;
        ctx.save();
        ctx.strokeStyle = glow;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(bx, by, pulse, 0, Math.PI * 2);
        ctx.stroke();

        ctx.shadowColor = color;
        ctx.shadowBlur = 10;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(bx, by, 4.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(bx, by, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        // Edge-clamped directional beacon arrow pointing straight toward off-radar objective!
        const ang = Math.atan2(ry, rx);
        const ex = cx + Math.cos(ang) * (innerR - 11);
        const ey = cy + Math.sin(ang) * (innerR - 11);
        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(ang);
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(6, 0);
        ctx.lineTo(-5, -5);
        ctx.lineTo(-2.5, 0);
        ctx.lineTo(-5, 5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    };

    if (checkpointPos) {
      drawObjectiveBlip(checkpointPos.x, checkpointPos.z, '#10b981', 'rgba(16, 185, 129, 0.8)');
    }
    if (target) {
      drawObjectiveBlip(target.pos.x, target.pos.z, '#ef4444', 'rgba(239, 68, 68, 0.85)');
    }

    // 4. Crisp Centered Silver-White Player Heading Chevron (always points UP!)
    ctx.save();
    ctx.translate(cx, cy);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 6;
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, -10.5);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4.2);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Subtle glass dome top specular reflection
    const glassSheen = ctx.createLinearGradient(cx, cy - innerR, cx, cy);
    glassSheen.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
    glassSheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = glassSheen;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, Math.PI, Math.PI * 2);
    ctx.fill();

    ctx.restore(); // End interior disc clip

    // 5. Metallic Brushed-Chrome Circular Outer Bezel Ring
    const bezelGrad = ctx.createLinearGradient(cx - outerR, cy - outerR, cx + outerR, cy + outerR);
    bezelGrad.addColorStop(0, '#eef2f6');
    bezelGrad.addColorStop(0.25, '#768291');
    bezelGrad.addColorStop(0.52, '#dde4ec');
    bezelGrad.addColorStop(0.78, '#46505e');
    bezelGrad.addColorStop(1, '#bcc6d2');
    ctx.strokeStyle = bezelGrad;
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR + 3.2, 0, Math.PI * 2);
    ctx.stroke();

    // Crisp hairline inner chrome trim
    ctx.strokeStyle = 'rgba(15, 23, 34, 0.9)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.stroke();

    // 6. Rotating Cardinal Compass Letters (Crimson N + White E/S/W) around bezel inner track!
    // World North is -Z (angle -PI/2 before rotation, rotated by mapRot)
    const cardinals: Array<{ label: string; worldAng: number; color: string }> = [
      { label: 'N', worldAng: -Math.PI / 2, color: '#ef4444' },
      { label: 'E', worldAng: 0, color: '#e2e8f0' },
      { label: 'S', worldAng: Math.PI / 2, color: '#e2e8f0' },
      { label: 'W', worldAng: Math.PI, color: '#e2e8f0' },
    ];
    const compR = innerR - 11;
    ctx.font = '800 11px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const c of cardinals) {
      const a = c.worldAng + mapRot;
      const tx = cx + Math.cos(a) * compR;
      const ty = cy + Math.sin(a) * compR;
      ctx.fillStyle = 'rgba(9, 13, 18, 0.82)';
      ctx.beginPath();
      ctx.arc(tx, ty, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = c.color;
      ctx.fillText(c.label, tx, ty + 0.5);
    }

    ctx.restore();
  }
}
