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

function heightCanvasToNormalTexture(
  heightCanvas: HTMLCanvasElement,
  strength: number,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const ctx = heightCanvas.getContext('2d')!;
  const src = ctx.getImageData(0, 0, w, h).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;

  const sample = (x: number, y: number): number => {
    const cx = ((x % w) + w) % w;
    const cy = ((y % h) + h) % h;
    return src[(cy * w + cx) * 4] / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);

      const i = (y * w + x) * 4;
      dst[i] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      dst[i + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      dst[i + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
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
 * Generates procedural San Francisco road asphalt PBR textures (albedo, normal, roughness)
 * with double-yellow centerlines, subtle wear tracks, and wet puddle modulation.
 */
export function createRoadTextureSet(): PBRTextureSet {
  const size = 512;
  const rng = mulberry32(4201);

  const albedo = document.createElement('canvas');
  albedo.width = size;
  albedo.height = size;
  const ctx = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = size;
  rough.height = size;
  const rCtx = rough.getContext('2d')!;

  const height = document.createElement('canvas');
  height.width = size;
  height.height = size;
  const hCtx = height.getContext('2d')!;

  // Base dark asphalt
  ctx.fillStyle = '#2d3138';
  ctx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#cfcfcf';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  // Aggregate mineral speckle
  const imgA = ctx.getImageData(0, 0, size, size);
  const imgR = rCtx.getImageData(0, 0, size, size);
  const imgH = hCtx.getImageData(0, 0, size, size);

  for (let i = 0; i < size * size; i++) {
    const n = (rng() - 0.5) * 32;
    const fine = (rng() - 0.5) * 16;
    const px = i * 4;
    imgA.data[px] = Math.max(20, Math.min(255, 45 + n + fine * 0.4));
    imgA.data[px + 1] = Math.max(22, Math.min(255, 49 + n + fine * 0.4));
    imgA.data[px + 2] = Math.max(26, Math.min(255, 55 + n + fine * 0.4));
    imgA.data[px + 3] = 255;

    const hv = Math.max(0, Math.min(255, 128 + n * 2.5));
    imgH.data[px] = imgH.data[px + 1] = imgH.data[px + 2] = hv;
    imgH.data[px + 3] = 255;

    const rv = Math.max(85, Math.min(245, 200 + n * 1.4));
    imgR.data[px] = imgR.data[px + 1] = imgR.data[px + 2] = rv;
    imgR.data[px + 3] = 255;
  }
  ctx.putImageData(imgA, 0, 0);
  rCtx.putImageData(imgR, 0, 0);
  hCtx.putImageData(imgH, 0, 0);

  // Subtle puddle / wear streaks in roughness map (lower roughness = shinier in wet weather)
  for (let p = 0; p < 10; p++) {
    const px = rng() * size;
    const py = rng() * size;
    const rx = 28 + rng() * 55;
    const ry = 18 + rng() * 44;
    const g = rCtx.createRadialGradient(px, py, 2, px, py, rx);
    g.addColorStop(0, 'rgba(128, 128, 128, 0.45)');
    g.addColorStop(1, 'rgba(210, 210, 210, 0)');
    rCtx.fillStyle = g;
    rCtx.beginPath();
    rCtx.ellipse(px, py, rx, ry, rng() * Math.PI, 0, Math.PI * 2);
    rCtx.fill();
  }

  // Subtle tire wear lanes
  ctx.fillStyle = 'rgba(18, 20, 24, 0.22)';
  ctx.fillRect(size * 0.18, 0, size * 0.14, size);
  ctx.fillRect(size * 0.68, 0, size * 0.14, size);

  // Subtle tar cracks
  ctx.strokeStyle = 'rgba(15, 17, 20, 0.55)';
  ctx.lineWidth = 2;
  for (let c = 0; c < 5; c++) {
    let cx = rng() * size;
    let cy = rng() * size;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let s = 0; s < 6; s++) {
      cx += (rng() - 0.5) * 48;
      cy += rng() * 34;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }

  // Double-yellow SF centerline
  ctx.fillStyle = '#eab308';
  ctx.fillRect(size * 0.482, 0, 6, size);
  ctx.fillRect(size * 0.506, 0, 6, size);

  // Subtle cable-car steel rail grooves down the middle
  ctx.fillStyle = 'rgba(130, 140, 152, 0.45)';
  ctx.fillRect(size * 0.44, 0, 3, size);
  ctx.fillRect(size * 0.555, 0, 3, size);

  // Outer dashed white lane shoulders
  ctx.fillStyle = 'rgba(232, 236, 240, 0.75)';
  for (let y = 16; y < size; y += 96) {
    ctx.fillRect(size * 0.04, y, 5, 48);
    ctx.fillRect(size * 0.95, y, 5, 48);
  }

  return {
    map: finalizeTexture(albedo, true),
    normalMap: heightCanvasToNormalTexture(height, 0.35),
    roughnessMap: finalizeTexture(rough, false),
  };
}

/**
 * Generates an intersection asphalt tile with painted SF pedestrian crosswalk stripes.
 */
export function createIntersectionTextureSet(): PBRTextureSet {
  const size = 512;
  const rng = mulberry32(4209);

  const albedo = document.createElement('canvas');
  albedo.width = size;
  albedo.height = size;
  const ctx = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = size;
  rough.height = size;
  const rCtx = rough.getContext('2d')!;

  const height = document.createElement('canvas');
  height.width = size;
  height.height = size;
  const hCtx = height.getContext('2d')!;

  ctx.fillStyle = '#2c3037';
  ctx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#c8c8c8';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  const imgA = ctx.getImageData(0, 0, size, size);
  const imgH = hCtx.getImageData(0, 0, size, size);
  for (let i = 0; i < size * size; i++) {
    const n = (rng() - 0.5) * 26;
    const px = i * 4;
    imgA.data[px] = 44 + n;
    imgA.data[px + 1] = 48 + n;
    imgA.data[px + 2] = 55 + n;
    imgA.data[px + 3] = 255;
    const hv = Math.max(0, Math.min(255, 128 + n * 2.2));
    imgH.data[px] = imgH.data[px + 1] = imgH.data[px + 2] = hv;
    imgH.data[px + 3] = 255;
  }
  ctx.putImageData(imgA, 0, 0);
  hCtx.putImageData(imgH, 0, 0);

  // Crosswalks on all 4 edges
  ctx.fillStyle = 'rgba(235, 238, 242, 0.78)';
  const stripeCount = 8;
  const margin = 52;
  const span = size - margin * 2;
  const step = span / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    const p = margin + i * step + 6;
    // Top & bottom
    ctx.fillRect(p, 14, step * 0.52, 42);
    ctx.fillRect(p, size - 56, step * 0.52, 42);
    // Left & right
    ctx.fillRect(14, p, 42, step * 0.52);
    ctx.fillRect(size - 56, p, 42, step * 0.52);
  }

  return {
    map: finalizeTexture(albedo, true),
    normalMap: heightCanvasToNormalTexture(height, 1.3),
    roughnessMap: finalizeTexture(rough, false),
  };
}

/**
 * Generates modular San Francisco architectural trim sheets (Victorian, Financial Tower, Brick).
 */
export function createBuildingTextureSet(
  style: 'victorian' | 'financial' | 'brick',
  baseHex: string,
  seed: number
): PBRTextureSet {
  const w = 512;
  const h = 512;
  const rng = mulberry32(seed);

  const albedo = document.createElement('canvas');
  albedo.width = w;
  albedo.height = h;
  const ctx = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = w;
  rough.height = h;
  const rCtx = rough.getContext('2d')!;

  const height = document.createElement('canvas');
  height.width = w;
  height.height = h;
  const hCtx = height.getContext('2d')!;

  const emissive = document.createElement('canvas');
  emissive.width = w;
  emissive.height = h;
  const eCtx = emissive.getContext('2d')!;

  // Base wall color
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);

  rCtx.fillStyle = style === 'financial' ? '#585858' : '#b8b8b8';
  rCtx.fillRect(0, 0, w, h);

  hCtx.fillStyle = '#909090';
  hCtx.fillRect(0, 0, w, h);

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  // Subtle facade grain & weathering gradient (dirtier near street level at bottom)
  const grimeGrad = ctx.createLinearGradient(0, 0, 0, h);
  grimeGrad.addColorStop(0, 'rgba(255,255,255,0.06)');
  grimeGrad.addColorStop(0.75, 'rgba(0,0,0,0.02)');
  grimeGrad.addColorStop(1, 'rgba(15,18,22,0.28)');
  ctx.fillStyle = grimeGrad;
  ctx.fillRect(0, 0, w, h);

  const cols = style === 'financial' ? 8 : style === 'victorian' ? 4 : 6;
  const rows = style === 'financial' ? 10 : style === 'victorian' ? 5 : 6;
  const cellW = w / cols;
  const cellH = h / rows;

  // Cornices / horizontal floor slabs
  for (let r = 0; r < rows; r++) {
    const y = r * cellH;
    ctx.fillStyle = style === 'victorian' ? 'rgba(245,242,235,0.45)' : 'rgba(25,29,36,0.38)';
    ctx.fillRect(0, y, w, style === 'victorian' ? 8 : 5);
    hCtx.fillStyle = '#d8d8d8';
    hCtx.fillRect(0, y, w, 6);
  }

  // Brick course lines
  if (style === 'brick') {
    ctx.strokeStyle = 'rgba(20, 14, 12, 0.28)';
    ctx.lineWidth = 1.5;
    for (let y = 0; y < h; y += 14) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
  }

  // Windows
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const padX = style === 'financial' ? 6 : 16;
      const padY = style === 'financial' ? 7 : 18;
      const wx = c * cellW + padX;
      const wy = r * cellH + padY;
      const ww = cellW - padX * 2;
      const wh = cellH - padY * 1.85;

      // Window frame / sill
      ctx.fillStyle = style === 'victorian' ? '#ebe6db' : '#1f262e';
      ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
      hCtx.fillStyle = '#e0e0e0';
      hCtx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);

      // Glass interior
      const litRoll = rng();
      const isLit = litRoll > 0.56;
      const glassGrad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
      if (style === 'financial') {
        glassGrad.addColorStop(0, '#4f6d82');
        glassGrad.addColorStop(0.55, '#2b3f4f');
        glassGrad.addColorStop(1, '#1c2935');
      } else {
        glassGrad.addColorStop(0, '#364654');
        glassGrad.addColorStop(1, '#1a2229');
      }
      ctx.fillStyle = glassGrad;
      ctx.fillRect(wx, wy, ww, wh);

      // Recessed window height & glossy glass roughness
      hCtx.fillStyle = '#383838';
      hCtx.fillRect(wx, wy, ww, wh);
      rCtx.fillStyle = '#181818';
      rCtx.fillRect(wx, wy, ww, wh);

      // Mullion divider for Victorian / Brick
      if (style !== 'financial') {
        ctx.fillStyle = style === 'victorian' ? '#e5dfd3' : '#25282c';
        ctx.fillRect(wx + ww * 0.5 - 1.5, wy, 3, wh);
        ctx.fillRect(wx, wy + wh * 0.48, ww, 3);
      }

      // Emissive warm or cool office/apartment light for dusk/night
      if (isLit) {
        const warm = rng() > 0.28;
        eCtx.fillStyle = warm
          ? `rgba(255, ${185 + Math.floor(rng() * 40)}, ${105 + Math.floor(rng() * 35)}, ${0.6 + rng() * 0.4})`
          : `rgba(175, 220, 255, ${0.45 + rng() * 0.35})`;
        eCtx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
      }
    }
  }

  return {
    map: finalizeTexture(albedo, true),
    normalMap: heightCanvasToNormalTexture(height, 1.8),
    roughnessMap: finalizeTexture(rough, false),
    emissiveMap: finalizeTexture(emissive, true),
  };
}

/**
 * Generates concrete sidewalk slab texture.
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

  const height = document.createElement('canvas');
  height.width = size;
  height.height = size;
  const hCtx = height.getContext('2d')!;

  ctx.fillStyle = '#9aa0a6';
  ctx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#d4d4d4';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#909090';
  hCtx.fillRect(0, 0, size, size);

  const imgA = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < size * size; i++) {
    const n = (rng() - 0.5) * 20;
    const px = i * 4;
    imgA.data[px] = 152 + n;
    imgA.data[px + 1] = 156 + n;
    imgA.data[px + 2] = 160 + n;
    imgA.data[px + 3] = 255;
  }
  ctx.putImageData(imgA, 0, 0);

  // Slab seams
  ctx.strokeStyle = 'rgba(55, 60, 66, 0.5)';
  ctx.lineWidth = 3;
  hCtx.strokeStyle = '#303030';
  hCtx.lineWidth = 4;
  for (let p = 0; p <= size; p += 64) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();

    hCtx.beginPath();
    hCtx.moveTo(p, 0);
    hCtx.lineTo(p, size);
    hCtx.moveTo(0, p);
    hCtx.lineTo(size, p);
    hCtx.stroke();
  }

  return {
    map: finalizeTexture(albedo, true, 1, 1),
    normalMap: heightCanvasToNormalTexture(height, 1.3, 1, 1),
    roughnessMap: finalizeTexture(rough, false, 1, 1),
  };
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
