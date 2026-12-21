import * as THREE from 'three';

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap?: THREE.CanvasTexture;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure typed-array heightfield rectangle writer (zero 2D canvas readbacks — immune to Brave Shields farbling!).
 */
function fillRectInHeight(
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  rw: number,
  rh: number,
  val: number
): void {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(w, Math.ceil(x + rw));
  const y1 = Math.min(h, Math.ceil(y + rh));
  const clamped = val < 0 ? 0 : val > 255 ? 255 : val | 0;
  for (let py = y0; py < y1; py++) {
    const row = py * w;
    for (let px = x0; px < x1; px++) {
      buf[row + px] = clamped;
    }
  }
}

/**
 * Converts an in-memory Uint8Array heightfield directly into a tangent-space normal map
 * using `createImageData` + `putImageData` (zero 2D canvas readbacks!).
 */
function heightArrayToNormalTexture(
  heightBuf: Uint8Array,
  w: number,
  h: number,
  strength: number,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;
  const inv255 = 1 / 255;

  for (let y = 0; y < h; y++) {
    const ym = (y === 0 ? h - 1 : y - 1) * w;
    const y0 = y * w;
    const yp = (y === h - 1 ? 0 : y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xm = x === 0 ? w - 1 : x - 1;
      const xp = x === w - 1 ? 0 : x + 1;

      const tl = heightBuf[ym + xm] * inv255;
      const t = heightBuf[ym + x] * inv255;
      const tr = heightBuf[ym + xp] * inv255;
      const l = heightBuf[y0 + xm] * inv255;
      const r = heightBuf[y0 + xp] * inv255;
      const bl = heightBuf[yp + xm] * inv255;
      const b = heightBuf[yp + x] * inv255;
      const br = heightBuf[yp + xp] * inv255;

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + 1.0);

      const i = (y0 + x) << 2;
      dst[i] = ((-dx * invLen * 0.5 + 0.5) * 255) | 0;
      dst[i + 1] = ((-dy * invLen * 0.5 + 0.5) * 255) | 0;
      dst[i + 2] = ((invLen * 0.5 + 0.5) * 255) | 0;
      dst[i + 3] = 255;
    }
  }
  outCtx.putImageData(outImg, 0, 0);

  const tex = new THREE.CanvasTexture(outCanvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  return tex;
}

function parseHexRGB(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 128,
      parseInt(clean[1] + clean[1], 16) || 128,
      parseInt(clean[2] + clean[2], 16) || 128,
    ];
  }
  const n = parseInt(clean.slice(0, 6), 16);
  if (Number.isNaN(n)) return [128, 128, 128];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  return tex;
}

/**
 * Photorealistic San Francisco asphalt road PBR set (zero 2D canvas readbacks!):
 * - Multi-scale mineral aggregate + subtle resurfaced asphalt patches
 * - Polished dark tire-track wheel ruts (lower roughness so sunlight glints down lanes!)
 * - Tar-sealed pavement cracks, weathered distressed double-yellow centerlines
 * - Recessed SF cable-car twin steel rails + center grip slot + curb gutter shading
 */
export function createRoadTextureSet(): PBRTextureSet {
  const size = 256;
  const rng = mulberry32(4201);

  const albedo = document.createElement('canvas');
  albedo.width = size;
  albedo.height = size;
  const ctx = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = size;
  rough.height = size;
  const rCtx = rough.getContext('2d')!;

  const heightBuf = new Uint8Array(size * size);

  // Fine mineral asphalt aggregate + realistic micro-contrast (pure typed-array writes, zero readbacks!)
  const imgA = ctx.createImageData(size, size);
  const imgR = rCtx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const n = (rng() - 0.5) * 24;
    const speck = rng() > 0.94 ? 20 : rng() < 0.05 ? -14 : 0;
    const px = i * 4;
    imgA.data[px] = Math.max(22, Math.min(255, 51 + n + speck * 0.6));
    imgA.data[px + 1] = Math.max(24, Math.min(255, 53 + n + speck * 0.6));
    imgA.data[px + 2] = Math.max(27, Math.min(255, 57 + n + speck * 0.55));
    imgA.data[px + 3] = 255;

    heightBuf[i] = Math.max(0, Math.min(255, 128 + n * 2.2 + speck)) | 0;

    const rv = Math.max(90, Math.min(242, 198 + n * 1.2));
    imgR.data[px] = imgR.data[px + 1] = imgR.data[px + 2] = rv;
    imgR.data[px + 3] = 255;
  }
  ctx.putImageData(imgA, 0, 0);
  rCtx.putImageData(imgR, 0, 0);

  // Subtle asphalt patching & resurfacing tonal blotches
  for (let p = 0; p < 10; p++) {
    const px = rng() * size;
    const py = rng() * size;
    const rad = 18 + rng() * 36;
    const dark = rng() > 0.5;
    const g = ctx.createRadialGradient(px, py, 2, px, py, rad);
    g.addColorStop(0, dark ? 'rgba(22, 24, 28, 0.24)' : 'rgba(92, 96, 102, 0.16)');
    g.addColorStop(1, 'rgba(40, 44, 50, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(px - rad, py - rad, rad * 2, rad * 2);

    const rg = rCtx.createRadialGradient(px, py, 2, px, py, rad);
    rg.addColorStop(0, dark ? 'rgba(135, 135, 135, 0.45)' : 'rgba(220, 220, 220, 0.25)');
    rg.addColorStop(1, 'rgba(200, 200, 200, 0)');
    rCtx.fillStyle = rg;
    rCtx.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }

  // Polished dark tire-track wheel ruts + oil drip centers in both lanes
  for (const laneX of [size * 0.25, size * 0.75]) {
    for (const trackOff of [-17, 17]) {
      const grad = ctx.createLinearGradient(laneX + trackOff - 11, 0, laneX + trackOff + 11, 0);
      grad.addColorStop(0, 'rgba(16, 18, 22, 0)');
      grad.addColorStop(0.5, 'rgba(16, 18, 22, 0.34)');
      grad.addColorStop(1, 'rgba(16, 18, 22, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(laneX + trackOff - 11, 0, 22, size);

      const rGrad = rCtx.createLinearGradient(laneX + trackOff - 10, 0, laneX + trackOff + 10, 0);
      rGrad.addColorStop(0, 'rgba(130, 130, 130, 0)');
      rGrad.addColorStop(0.5, 'rgba(128, 128, 128, 0.55)');
      rGrad.addColorStop(1, 'rgba(130, 130, 130, 0)');
      rCtx.fillStyle = rGrad;
      rCtx.fillRect(laneX + trackOff - 10, 0, 20, size);
    }
    const oilGrad = ctx.createLinearGradient(laneX - 9, 0, laneX + 9, 0);
    oilGrad.addColorStop(0, 'rgba(12, 13, 15, 0)');
    oilGrad.addColorStop(0.5, 'rgba(12, 13, 15, 0.26)');
    oilGrad.addColorStop(1, 'rgba(12, 13, 15, 0)');
    ctx.fillStyle = oilGrad;
    ctx.fillRect(laneX - 9, 0, 18, size);
  }

  // Curb-edge gutter shadow & concrete drainage apron along both outer road edges
  const leftGutter = ctx.createLinearGradient(0, 0, 17, 0);
  leftGutter.addColorStop(0, 'rgba(15, 17, 20, 0.62)');
  leftGutter.addColorStop(0.45, 'rgba(118, 120, 122, 0.24)');
  leftGutter.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = leftGutter;
  ctx.fillRect(0, 0, 17, size);

  const rightGutter = ctx.createLinearGradient(size, 0, size - 17, 0);
  rightGutter.addColorStop(0, 'rgba(15, 17, 20, 0.62)');
  rightGutter.addColorStop(0.45, 'rgba(118, 120, 122, 0.24)');
  rightGutter.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = rightGutter;
  ctx.fillRect(size - 17, 0, 17, size);

  // Realistic tar-sealed asphalt cracks
  ctx.strokeStyle = 'rgba(14, 16, 19, 0.72)';
  ctx.lineWidth = 1.2;
  rCtx.strokeStyle = 'rgba(70, 70, 70, 0.8)';
  rCtx.lineWidth = 1.8;
  for (let c = 0; c < 6; c++) {
    let cx = rng() * size;
    let cy = rng() * size;
    ctx.beginPath();
    rCtx.beginPath();
    ctx.moveTo(cx, cy);
    rCtx.moveTo(cx, cy);
    for (let s = 0; s < 6; s++) {
      cx += (rng() - 0.5) * 26;
      cy += (rng() - 0.15) * 20;
      ctx.lineTo(cx, cy);
      rCtx.lineTo(cx, cy);
    }
    ctx.stroke();
    rCtx.stroke();
  }

  // San Francisco Cable-Car Twin Steel Rails + Center Cable Slot
  const drawSteelRail = (x: number, w: number) => {
    ctx.fillStyle = '#181a1e';
    ctx.fillRect(x - 1, 0, w + 2, size);
    ctx.fillStyle = '#8b939c';
    ctx.fillRect(x, 0, w, size);
    rCtx.fillStyle = '#383838';
    rCtx.fillRect(x, 0, w, size);
    fillRectInHeight(heightBuf, size, size, x - 1, 0, w + 2, size, 0x40);
  };
  drawSteelRail(size * 0.435, 1.8);
  drawSteelRail(size * 0.56, 1.8);
  ctx.fillStyle = '#121417';
  ctx.fillRect(size * 0.498, 0, 1.8, size);

  // Weathered Double-Yellow SF Centerlines
  ctx.fillStyle = '#d4a119';
  ctx.fillRect(size * 0.478, 0, 2.8, size);
  ctx.fillRect(size * 0.511, 0, 2.8, size);
  for (let s = 0; s < 80; s++) {
    ctx.fillStyle = `rgba(48, 51, 56, ${0.15 + rng() * 0.35})`;
    ctx.fillRect(size * 0.476 + rng() * 12, rng() * size, 1 + rng() * 2, 2 + rng() * 5);
  }

  // Faded outer shoulder white lines
  ctx.fillStyle = 'rgba(214, 218, 222, 0.55)';
  ctx.fillRect(size * 0.055, 0, 2, size);
  ctx.fillRect(size * 0.938, 0, 2, size);

  return {
    map: finalizeTexture(albedo, true),
    normalMap: heightArrayToNormalTexture(heightBuf, size, size, 0.34),
    roughnessMap: finalizeTexture(rough, false),
  };
}

/**
 * Generates a photorealistic San Francisco intersection with scuffed crosswalks,
 * stop limit bars, tire turn marks, and cast-iron manhole covers (zero 2D canvas readbacks!).
 */
export function createIntersectionTextureSet(): PBRTextureSet {
  const size = 256;
  const rng = mulberry32(4209);

  const albedo = document.createElement('canvas');
  albedo.width = size;
  albedo.height = size;
  const ctx = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = size;
  rough.height = size;
  const rCtx = rough.getContext('2d')!;
  rCtx.fillStyle = '#c4c4c4';
  rCtx.fillRect(0, 0, size, size);

  const heightBuf = new Uint8Array(size * size);
  const imgA = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const n = (rng() - 0.5) * 22;
    const px = i * 4;
    imgA.data[px] = Math.max(0, Math.min(255, 48 + n));
    imgA.data[px + 1] = Math.max(0, Math.min(255, 50 + n));
    imgA.data[px + 2] = Math.max(0, Math.min(255, 55 + n));
    imgA.data[px + 3] = 255;
    heightBuf[i] = Math.max(0, Math.min(255, 128 + n * 2.0)) | 0;
  }
  ctx.putImageData(imgA, 0, 0);

  // Subtle curved tire-turn darkening arcs across the intersection
  ctx.strokeStyle = 'rgba(18, 20, 24, 0.25)';
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.42, 0, Math.PI * 0.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(size, size, size * 0.42, Math.PI, Math.PI * 1.5);
  ctx.stroke();

  // Cast-iron SF utility manhole cover near center
  ctx.fillStyle = '#42474e';
  ctx.beginPath();
  ctx.arc(size * 0.54, size * 0.46, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#1d2024';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Weathered white continental crosswalk bars + stop lines
  ctx.fillStyle = 'rgba(222, 226, 230, 0.72)';
  const stripeCount = 8;
  const margin = 28;
  const span = size - margin * 2;
  const step = span / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    const p = margin + i * step + 3;
    ctx.fillRect(p, 8, step * 0.52, 21);
    ctx.fillRect(p, size - 29, step * 0.52, 21);
    ctx.fillRect(8, p, 21, step * 0.52);
    ctx.fillRect(size - 29, p, 21, step * 0.52);
  }
  // Tire scuff marks eroding the crosswalk paint realistically
  for (let s = 0; s < 120; s++) {
    ctx.fillStyle = `rgba(44, 47, 52, ${0.18 + rng() * 0.32})`;
    ctx.fillRect(rng() * size, rng() * size, 2 + rng() * 5, 2 + rng() * 5);
  }

  return {
    map: finalizeTexture(albedo, true),
    normalMap: heightArrayToNormalTexture(heightBuf, size, size, 0.36),
    roughnessMap: finalizeTexture(rough, false),
  };
}

/**
 * Generates photorealistic San Francisco architectural facades (zero 2D canvas readbacks!):
 * - Ground-floor stone commercial storefront arcade & deep street-level contact AO
 * - Varied interior room depth, Venetian window blinds, sky reflection diagonal sheen
 * - Shadow-casting stone cornices, pilasters, mullions, brick mortar courses & sill staining
 */
export function createBuildingTextureSet(
  style: 'victorian' | 'financial' | 'brick',
  baseHex: string,
  seed: number
): PBRTextureSet {
  const w = 256;
  const h = 256;
  const rng = mulberry32(seed);

  const albedo = document.createElement('canvas');
  albedo.width = w;
  albedo.height = h;
  const ctx = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = w;
  rough.height = h;
  const rCtx = rough.getContext('2d')!;

  const emissive = document.createElement('canvas');
  emissive.width = w;
  emissive.height = h;
  const eCtx = emissive.getContext('2d')!;

  rCtx.fillStyle = style === 'financial' ? '#626262' : '#c6c6c6';
  rCtx.fillRect(0, 0, w, h);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  const heightBuf = new Uint8Array(w * h);
  heightBuf.fill(0x90);

  // Realistic stone/stucco/brick micro-grain noise via createImageData (zero 2D canvas readbacks!)
  const [baseR, baseG, baseB] = parseHexRGB(baseHex);
  const baseImg = ctx.createImageData(w, h);
  const grainAmp = style === 'financial' ? 10 : 18;
  for (let i = 0; i < w * h; i++) {
    const n = (rng() - 0.5) * grainAmp;
    const px = i * 4;
    baseImg.data[px] = Math.max(0, Math.min(255, baseR + n));
    baseImg.data[px + 1] = Math.max(0, Math.min(255, baseG + n));
    baseImg.data[px + 2] = Math.max(0, Math.min(255, baseB + n));
    baseImg.data[px + 3] = 255;
  }
  ctx.putImageData(baseImg, 0, 0);

  // Brick running-bond masonry courses with mortar joints
  if (style === 'brick') {
    ctx.strokeStyle = 'rgba(212, 200, 186, 0.22)';
    ctx.lineWidth = 1;
    for (let row = 0; row < h / 10; row++) {
      const y = row * 10;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      const offset = (row % 2) * 12;
      for (let x = offset; x < w; x += 24) {
        ctx.fillStyle = `rgba(0, 0, 0, ${rng() * 0.14})`;
        ctx.fillRect(x, y, 22, 9);
      }
    }
  } else if (style === 'victorian') {
    // Horizontal redwood clapboard siding shadow lines
    ctx.fillStyle = 'rgba(20, 18, 15, 0.12)';
    for (let y = 0; y < h; y += 9) {
      ctx.fillRect(0, y, w, 1.5);
    }
  }

  const cols = style === 'financial' ? 8 : style === 'victorian' ? 4 : 6;
  const rows = style === 'financial' ? 10 : style === 'victorian' ? 5 : 6;
  const cellW = w / cols;
  const cellH = h / rows;

  // Vertical stone/steel structural pilasters between bays
  for (let c = 0; c <= cols; c++) {
    const px = c * cellW;
    ctx.fillStyle = style === 'financial' ? 'rgba(22, 27, 34, 0.45)' : 'rgba(255, 252, 245, 0.16)';
    ctx.fillRect(px - 1.5, 0, 3, h);
    fillRectInHeight(heightBuf, w, h, px - 1.5, 0, 3, h, 0xc8);
  }

  // Horizontal spandrel slabs & cast architectural cornice shadows
  for (let r = 0; r < rows; r++) {
    const y = r * cellH;
    ctx.fillStyle = style === 'victorian' ? '#ede7db' : style === 'financial' ? '#2c333c' : '#53453d';
    ctx.fillRect(0, y, w, style === 'victorian' ? 4 : 3);
    const shGrad = ctx.createLinearGradient(0, y + 3, 0, y + 9);
    shGrad.addColorStop(0, 'rgba(8, 10, 14, 0.42)');
    shGrad.addColorStop(1, 'rgba(8, 10, 14, 0)');
    ctx.fillStyle = shGrad;
    ctx.fillRect(0, y + 3, w, 6);
    fillRectInHeight(heightBuf, w, h, 0, y, w, 3, 0xde);
  }

  // Windows with realistic interior depth, blinds, reflections, and shadow-casting headers
  for (let r = 0; r < rows; r++) {
    const isGroundStorefront = r === rows - 1;
    for (let c = 0; c < cols; c++) {
      const padX = style === 'financial' ? 2.5 : isGroundStorefront ? 5 : 7.5;
      const padY = style === 'financial' ? 4 : isGroundStorefront ? 4 : 8;
      const wx = c * cellW + padX;
      const wy = r * cellH + padY;
      const ww = cellW - padX * 2;
      const wh = cellH - (isGroundStorefront ? padY * 1.15 : padY * 1.75);

      // Exterior stone/wood frame + top lintel shadow
      ctx.fillStyle = style === 'victorian' ? '#ece6da' : style === 'financial' ? '#1c222a' : '#3a3430';
      ctx.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);
      fillRectInHeight(heightBuf, w, h, wx - 2, wy - 2, ww + 4, wh + 4, 0xd8);

      // Deep dark recessed room interior
      const litRoll = rng();
      const isLit = litRoll > 0.62;
      const roomTone = 14 + Math.floor(rng() * 18);
      const glassGrad = ctx.createLinearGradient(wx, wy, wx + ww * 0.4, wy + wh);
      if (style === 'financial') {
        // Reflective steel-sky curtain wall glass with warm horizon band
        glassGrad.addColorStop(0, '#5a6e7e');
        glassGrad.addColorStop(0.42, '#2d3b46');
        glassGrad.addColorStop(0.75, '#19222b');
        glassGrad.addColorStop(1, '#10161d');
      } else {
        glassGrad.addColorStop(0, `rgb(${roomTone + 22}, ${roomTone + 28}, ${roomTone + 36})`);
        glassGrad.addColorStop(1, `rgb(${roomTone}, ${roomTone + 2}, ${roomTone + 5})`);
      }
      ctx.fillStyle = glassGrad;
      ctx.fillRect(wx, wy, ww, wh);

      // Partially drawn Venetian blinds / interior ceiling bar for organic non-repeating realism!
      if (!isGroundStorefront && rng() > 0.35) {
        const blindH = wh * (0.18 + rng() * 0.42);
        ctx.fillStyle = style === 'financial' ? 'rgba(185, 192, 198, 0.24)' : 'rgba(225, 218, 204, 0.28)';
        ctx.fillRect(wx + 1, wy + 1, ww - 2, blindH);
      }

      // Subtle diagonal sunlit sky specular reflection streak on glass
      ctx.fillStyle = 'rgba(255, 240, 215, 0.1)';
      ctx.beginPath();
      ctx.moveTo(wx, wy);
      ctx.lineTo(wx + ww * 0.55, wy);
      ctx.lineTo(wx, wy + wh * 0.52);
      ctx.closePath();
      ctx.fill();

      // Deep top shadow inside window reveal
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.fillRect(wx, wy, ww, 4);

      // Recessed height & mirror-low roughness for glass panes
      fillRectInHeight(heightBuf, w, h, wx, wy, ww, wh, 0x30);
      rCtx.fillStyle = '#141414';
      rCtx.fillRect(wx, wy, ww, wh);

      // Crisp double-hung mullions
      if (style !== 'financial') {
        ctx.fillStyle = style === 'victorian' ? '#ebe5d8' : '#24272b';
        ctx.fillRect(wx + ww * 0.5 - 1.2, wy, 2.4, wh);
        ctx.fillRect(wx, wy + wh * 0.48, ww, 2.6);
      }

      // Subtle weathered water drip streak beneath window sill
      const stain = ctx.createLinearGradient(0, wy + wh + 4, 0, wy + wh + 14);
      stain.addColorStop(0, 'rgba(15, 14, 12, 0.26)');
      stain.addColorStop(1, 'rgba(15, 14, 12, 0)');
      ctx.fillStyle = stain;
      ctx.fillRect(wx, wy + wh + 4, ww, 10);

      // Emissive warm apartment / cool office glow for dusk/night
      if (isLit) {
        const warm = rng() > 0.28;
        eCtx.fillStyle = warm
          ? `rgba(255, ${185 + Math.floor(rng() * 35)}, ${108 + Math.floor(rng() * 35)}, ${0.55 + rng() * 0.4})`
          : `rgba(175, 218, 255, ${0.42 + rng() * 0.35})`;
        eCtx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
      }
    }
  }

  // Subtle uniform architectural facade variation so vertical multi-story tiling stays seamless
  const subtleTone = ctx.createLinearGradient(0, 0, w, h);
  subtleTone.addColorStop(0, 'rgba(255, 252, 245, 0.04)');
  subtleTone.addColorStop(1, 'rgba(10, 14, 20, 0.08)');
  ctx.fillStyle = subtleTone;
  ctx.fillRect(0, 0, w, h);

  return {
    map: finalizeTexture(albedo, true),
    normalMap: heightArrayToNormalTexture(heightBuf, w, h, 1.4),
    roughnessMap: finalizeTexture(rough, false),
    emissiveMap: finalizeTexture(emissive, true),
  };
}

/**
 * Generates weathered San Francisco concrete sidewalk slabs with joints & subtle dirt staining
 * (zero 2D canvas readbacks!).
 */
export function createSidewalkTextureSet(): PBRTextureSet {
  const size = 256;
  const rng = mulberry32(9911);

  const albedo = document.createElement('canvas');
  albedo.width = size;
  albedo.height = size;
  const ctx = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = size;
  rough.height = size;
  const rCtx = rough.getContext('2d')!;
  rCtx.fillStyle = '#d4d4d4';
  rCtx.fillRect(0, 0, size, size);

  const heightBuf = new Uint8Array(size * size);
  heightBuf.fill(0x90);

  const imgA = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const n = (rng() - 0.5) * 22;
    const px = i * 4;
    imgA.data[px] = Math.max(0, Math.min(255, 144 + n));
    imgA.data[px + 1] = Math.max(0, Math.min(255, 146 + n));
    imgA.data[px + 2] = Math.max(0, Math.min(255, 148 + n));
    imgA.data[px + 3] = 255;
  }
  ctx.putImageData(imgA, 0, 0);

  // Subtle concrete weathering blotches
  for (let b = 0; b < 8; b++) {
    const bx = rng() * size;
    const by = rng() * size;
    const br = 22 + rng() * 38;
    const g = ctx.createRadialGradient(bx, by, 2, bx, by, br);
    g.addColorStop(0, 'rgba(65, 68, 72, 0.2)');
    g.addColorStop(1, 'rgba(65, 68, 72, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(bx - br, by - br, br * 2, br * 2);
  }

  // Crisp concrete expansion slab seams (albedo + pure typed-array heightfield)
  ctx.strokeStyle = 'rgba(46, 50, 56, 0.58)';
  ctx.lineWidth = 2.5;
  for (let p = 0; p <= size; p += 64) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();

    fillRectInHeight(heightBuf, size, size, p - 2, 0, 4, size, 0x30);
    fillRectInHeight(heightBuf, size, size, 0, p - 2, size, 4, 0x30);
  }

  return {
    map: finalizeTexture(albedo, true, 1, 1),
    normalMap: heightArrayToNormalTexture(heightBuf, size, size, 0.9, 1, 1),
    roughnessMap: finalizeTexture(rough, false, 1, 1),
  };
}

/**
 * Generates a photorealistic alpha-cutout leafy tree canopy cluster texture (NO cartoon spheres!):
 * Hundreds of layered organic oak/plane-tree leaves with sunlit olive tips, deep shaded cores, and twigs.
 */
export function createTreeFoliageTexture(): THREE.CanvasTexture {
  const size = 256;
  const rng = mulberry32(7331);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;

  // Fine inner dark woody twigs
  ctx.strokeStyle = '#3a2c22';
  ctx.lineWidth = 3;
  for (let b = 0; b < 7; b++) {
    const a = (b / 7) * Math.PI * 2 + rng() * 0.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy + 16);
    ctx.lineTo(cx + Math.cos(a) * (42 + rng() * 34), cy + Math.sin(a) * (42 + rng() * 34));
    ctx.stroke();
  }

  // Layer 1 (back deep forest shadows) -> Layer 2 (mid rich green) -> Layer 3 (sunlit warm olive tips)
  const layers = [
    { count: 120, rMin: 10, rMax: 84, hues: [96, 118], sat: [26, 38], light: [13, 21] },
    { count: 140, rMin: 6, rMax: 92, hues: [92, 114], sat: [30, 44], light: [20, 30] },
    { count: 95, rMin: 12, rMax: 96, hues: [84, 106], sat: [34, 48], light: [28, 40] },
  ];

  for (const layer of layers) {
    for (let i = 0; i < layer.count; i++) {
      const a = rng() * Math.PI * 2;
      const dist = layer.rMin + Math.pow(rng(), 0.72) * (layer.rMax - layer.rMin);
      const lx = cx + Math.cos(a) * dist;
      const ly = cy + Math.sin(a) * dist;
      const lw = 7 + rng() * 10;
      const lh = 4 + rng() * 6;
      const rot = rng() * Math.PI * 2;

      const h = layer.hues[0] + rng() * (layer.hues[1] - layer.hues[0]);
      const s = layer.sat[0] + rng() * (layer.sat[1] - layer.sat[0]);
      // Subtle top-sunlight shading bias inside each foliage card
      const sunBias = ((cy - ly) / size) * 9;
      const l = Math.max(
        10,
        Math.min(48, layer.light[0] + rng() * (layer.light[1] - layer.light[0]) + sunBias)
      );

      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(rot);
      ctx.fillStyle = `hsl(${h.toFixed(0)}, ${s.toFixed(0)}%, ${l.toFixed(0)}%)`;
      ctx.beginPath();
      ctx.ellipse(0, 0, lw, lh, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Generates fissured dark oak/sycamore bark texture for tree trunks & branches.
 */
export function createBarkTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 128;
  const rng = mulberry32(5113);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#473a2f';
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 80; i++) {
    const x = rng() * w;
    const width = 2 + rng() * 5;
    const shade = rng() > 0.5 ? 'rgba(26, 20, 16, 0.55)' : 'rgba(110, 96, 82, 0.32)';
    ctx.fillStyle = shade;
    ctx.fillRect(x, 0, width, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates a soft radial particle texture (for smoke, sparks, water spray).
 */
export function createSoftParticleTexture(sharp = false): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  if (sharp) {
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.28, 'rgba(255,230,175,0.95)');
    g.addColorStop(0.65, 'rgba(255,140,40,0.3)');
    g.addColorStop(1, 'rgba(255,80,0,0)');
  } else {
    g.addColorStop(0, 'rgba(255,255,255,0.85)');
    g.addColorStop(0.45, 'rgba(235,235,235,0.45)');
    g.addColorStop(1, 'rgba(200,200,200,0)');
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
