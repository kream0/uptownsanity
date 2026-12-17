import {
  BAY_SHORELINE_X,
  BLOCK_STRIDE,
  CITY_MAX,
  CITY_MIN,
  GRID_MAX,
  GRID_MIN,
  ROAD_WIDTH,
  STUNT_RAMPS,
} from '../world/Terrain';
import { Vehicle } from '../gameplay/VehiclePhysics';

export class Minimap {
  private ctx: CanvasRenderingContext2D;
  private width: number;
  private height: number;
  private worldMin = CITY_MIN - 20;
  private worldSpan = CITY_MAX - CITY_MIN + 85;

  constructor(canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.width = canvas.width;
    this.height = canvas.height;
  }

  private toCanvasX(wx: number): number {
    return ((wx - this.worldMin) / this.worldSpan) * this.width;
  }

  private toCanvasY(wz: number): number {
    return ((wz - this.worldMin) / this.worldSpan) * this.height;
  }

  public render(
    player: Vehicle,
    target: Vehicle | null,
    traffic: Vehicle[],
    cops: Vehicle[] = [],
    checkpointPos: { x: number; z: number } | null = null
  ): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    // Land background
    ctx.fillStyle = '#141a21';
    ctx.fillRect(0, 0, w, h);

    // San Francisco Bay water on east edge
    const bayX = this.toCanvasX(BAY_SHORELINE_X);
    ctx.fillStyle = '#0e3a53';
    ctx.fillRect(bayX, 0, w - bayX, h);

    // City blocks
    const blockPx = ((BLOCK_STRIDE - ROAD_WIDTH) / this.worldSpan) * w;
    for (let bx = GRID_MIN; bx < GRID_MAX; bx++) {
      for (let bz = GRID_MIN; bz < GRID_MAX; bz++) {
        const cx = this.toCanvasX((bx + 0.5) * BLOCK_STRIDE);
        const cz = this.toCanvasY((bz + 0.5) * BLOCK_STRIDE);
        const isPark = (bx === -1 && bz === 1) || (bx === 1 && bz === -2);
        ctx.fillStyle = isPark ? '#1f4d36' : '#242c36';
        ctx.fillRect(cx - blockPx * 0.5, cz - blockPx * 0.5, blockPx, blockPx);
      }
    }

    // Road grid lines
    ctx.strokeStyle = '#3b4552';
    ctx.lineWidth = Math.max(3, (ROAD_WIDTH / this.worldSpan) * w);
    const minP = this.toCanvasX(GRID_MIN * BLOCK_STRIDE);
    const maxP = this.toCanvasX(GRID_MAX * BLOCK_STRIDE);
    for (let i = GRID_MIN; i <= GRID_MAX; i++) {
      const p = this.toCanvasX(i * BLOCK_STRIDE);
      ctx.beginPath();
      ctx.moveTo(p, minP);
      ctx.lineTo(p, maxP);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(minP, p);
      ctx.lineTo(maxP, p);
      ctx.stroke();
    }

    // Stunt ramp markers
    ctx.fillStyle = '#d97706';
    for (const r of STUNT_RAMPS) {
      ctx.fillRect(this.toCanvasX(r.x) - 2, this.toCanvasY(r.z) - 2, 4, 4);
    }

    // Civilian traffic dots
    ctx.fillStyle = 'rgba(203, 213, 225, 0.58)';
    for (const t of traffic) {
      ctx.beginPath();
      ctx.arc(this.toCanvasX(t.pos.x), this.toCanvasY(t.pos.z), 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pursuing SFPD Interceptor flashing red/blue dots
    const sirenAlt = Math.sin(performance.now() * 0.018) > 0;
    for (const c of cops) {
      ctx.fillStyle = sirenAlt ? '#3b82f6' : '#ef4444';
      ctx.beginPath();
      ctx.arc(this.toCanvasX(c.pos.x), this.toCanvasY(c.pos.z), 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Glowing Blitz Checkpoint or Safe Zone beacon
    if (checkpointPos) {
      const cx = this.toCanvasX(checkpointPos.x);
      const cy = this.toCanvasY(checkpointPos.z);
      const pulse = 5.5 + Math.sin(performance.now() * 0.01) * 2.5;
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cx, cy, pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#10b981';
      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Fleeing Getaway Target Car (pulsing crimson radar beacon!)
    if (target) {
      const tx = this.toCanvasX(target.pos.x);
      const ty = this.toCanvasY(target.pos.z);
      const pulse = 5.5 + Math.sin(performance.now() * 0.01) * 2.5;
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.75)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(tx, ty, pulse, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(tx, ty, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Player Heading Triangle
    const px = this.toCanvasX(player.pos.x);
    const py = this.toCanvasY(player.pos.z);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-player.yaw);
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.moveTo(0, 6.5);
    ctx.lineTo(-4.4, -4.5);
    ctx.lineTo(0, -2.2);
    ctx.lineTo(4.4, -4.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
