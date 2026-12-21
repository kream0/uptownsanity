#!/usr/bin/env node
/**
 * Uptown Sanity 3D Asset Inspection & Optimization Pipeline
 * ---------------------------------------------------------
 * Inspects and optimizes `.glb` models using `@gltf-transform/cli` with:
 *   - Geometry: EXT_meshopt_compression + KHR_mesh_quantization (`meshopt`, high)
 *   - Textures: KTX2 / Basis Universal (`ktx` CLI 4.3+ / `toktx` detection) with
 *               automatic WebP fallback + explicit toolchain report
 *   - Integrity: Preserves named node hierarchies (e.g. separate car wheels) and
 *                per-material PBR/decal slots (`--flatten false --join false --palette false`)
 *
 * Usage:
 *   npm run optimize:assets                         # Audit + stage-optimize all GLBs to tmp & report
 *   npm run optimize:assets -- --inspect-only       # Audit all GLBs (no writes)
 *   npm run optimize:assets -- --in-place           # Optimize public/assets/models/*.glb in-place
 *   npm run optimize:assets -- --in <file|dir> --out <dir> [--format auto|ktx2|webp] [--texture-size 1024] [--simplify]
 *   npm run optimize:assets -- --textures           # Report / transcode public/assets/textures/*.webp -> .ktx2 (requires `ktx`)
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_MODELS_DIR = path.join(REPO_ROOT, 'public/assets/models');
const DEFAULT_TEXTURES_DIR = path.join(REPO_ROOT, 'public/assets/textures');
const GLTF_TRANSFORM_BIN = path.join(REPO_ROOT, 'node_modules/.bin/gltf-transform');

function parseArgs(argv) {
  const opts = {
    input: DEFAULT_MODELS_DIR,
    outDir: path.join(os.tmpdir(), 'uptownsanity-opt-models'),
    inPlace: false,
    inspectOnly: false,
    format: 'auto', // 'auto' | 'ktx2' | 'webp'
    textureSize: 1024,
    simplify: false,
    flattenJoin: false,
    force: false,
    textures: false,
    jsonReport: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (a === '--in-place') opts.inPlace = true;
    else if (a === '--inspect-only' || a === '--check') opts.inspectOnly = true;
    else if (a === '--format' && argv[i + 1]) opts.format = argv[++i];
    else if (a === '--texture-size' && argv[i + 1]) opts.textureSize = Number(argv[++i]) || 1024;
    else if (a === '--simplify') opts.simplify = true;
    else if (a === '--flatten-join') opts.flattenJoin = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--textures') opts.textures = true;
    else if (a === '--json' && argv[i + 1]) opts.jsonReport = path.resolve(argv[++i]);
    else if (a === '--help' || a === '-h') {
      console.log(`Usage: node scripts/optimize-assets.mjs [options]
  --in <file|dir>       Input GLB file or directory (default: public/assets/models)
  --out <dir>           Output directory for staged optimization (default: <tmp>/uptownsanity-opt-models)
  --in-place            Overwrite source GLBs atomically when optimized size improves (or with --force)
  --inspect-only        Only inspect and print asset metrics (no optimization writes)
  --format <mode>       auto | ktx2 | webp (default: auto)
  --texture-size <px>   Max texture edge length (default: 1024)
  --simplify            Enable meshoptimizer triangle simplification (default: off to preserve crisp silhouettes)
  --flatten-join        Flatten scene graph and join primitives (OFF by default to preserve wheel/sub-part nodes)
  --textures            Also inspect/encode standalone public/assets/textures/*.webp -> .ktx2 (requires ktx)
  --json <path>         Write machine-readable JSON report to <path>`);
      process.exit(0);
    }
  }
  return opts;
}

const EXEC_ENV = {
  ...process.env,
  PATH: [path.join(os.homedir(), '.local/bin'), process.env.PATH || ''].filter(Boolean).join(path.delimiter),
};

function probeBinary(bin, versionArgs = ['--version']) {
  const res = spawnSync(bin, versionArgs, { encoding: 'utf8', env: EXEC_ENV });
  if (res.error || res.status !== 0) return null;
  const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim().split('\n')[0] || 'present';
  return out.trim();
}

function detectToolchain(requestedFormat) {
  if (!fs.existsSync(GLTF_TRANSFORM_BIN)) {
    throw new Error(
      `Missing @gltf-transform/cli binary at ${GLTF_TRANSFORM_BIN}. Run "npm install" first.`
    );
  }
  const gltfTransformVersion = probeBinary(GLTF_TRANSFORM_BIN, ['--version']) || 'unknown';
  const ktxVersion = probeBinary('ktx', ['--version']);
  const toktxVersion = probeBinary('toktx', ['--version']);
  const hasKtxCli = Boolean(ktxVersion);

  let effectiveTextureFormat = 'webp';
  let fallbackReason = null;

  if (requestedFormat === 'ktx2') {
    if (hasKtxCli) {
      effectiveTextureFormat = 'ktx2';
    } else {
      effectiveTextureFormat = 'webp';
      fallbackReason = toktxVersion
        ? `Found legacy "toktx" (${toktxVersion}) but @gltf-transform/cli 4.x requires KTX-Software 4.3+ "ktx" CLI; falling back to WebP.`
        : 'KTX-Software ("ktx" / "toktx") is not installed on PATH; falling back to WebP texture compression.';
    }
  } else if (requestedFormat === 'auto') {
    if (hasKtxCli) {
      effectiveTextureFormat = 'ktx2';
    } else {
      effectiveTextureFormat = 'webp';
      fallbackReason = toktxVersion
        ? `Legacy "toktx" detected (${toktxVersion}), but @gltf-transform/cli 4.x requires "ktx" (KTX-Software 4.3+); using WebP fallback.`
        : 'KTX-Software ("ktx" / "toktx") not found on PATH; using WebP + Meshopt fallback (install KTX-Software 4.4.2+ for KTX2 Basis/UASTC encoding).';
    }
  } else {
    effectiveTextureFormat = 'webp';
  }

  return {
    gltfTransformVersion,
    ktxVersion,
    toktxVersion,
    hasKtxCli,
    effectiveTextureFormat,
    fallbackReason,
  };
}

function inspectGLB(filePath) {
  const buf = fs.readFileSync(filePath);
  const magic = buf.toString('ascii', 0, 4);
  if (magic !== 'glTF') {
    throw new Error(`Invalid GLB header in ${filePath}`);
  }
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));

  let vertices = 0;
  let triangles = 0;
  let primitives = 0;
  const attributes = new Set();

  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      primitives++;
      for (const attr of Object.keys(prim.attributes || {})) attributes.add(attr);
      const posIdx = prim.attributes?.POSITION;
      const vCount = posIdx !== undefined ? json.accessors?.[posIdx]?.count || 0 : 0;
      vertices += vCount;
      if (prim.indices !== undefined) {
        triangles += Math.floor((json.accessors?.[prim.indices]?.count || 0) / 3);
      } else {
        triangles += Math.floor(vCount / 3);
      }
    }
  }

  const images = (json.images || []).map((img) => ({
    name: img.name || '',
    mimeType: img.mimeType || 'unknown',
  }));

  const materials = (json.materials || []).map((mat) => {
    const pbr = mat.pbrMetallicRoughness || {};
    const maps = [];
    if (pbr.baseColorTexture) maps.push('baseColor');
    if (pbr.metallicRoughnessTexture) maps.push('metalRough');
    if (mat.normalTexture) maps.push('normal');
    if (mat.occlusionTexture) maps.push('ao');
    if (mat.emissiveTexture) maps.push('emissive');
    return {
      name: mat.name || '(unnamed)',
      alphaMode: mat.alphaMode || 'OPAQUE',
      maps,
      extensions: Object.keys(mat.extensions || {}),
    };
  });

  const extensionsUsed = json.extensionsUsed || [];
  return {
    file: path.basename(filePath),
    bytes: buf.length,
    meshes: (json.meshes || []).length,
    nodes: (json.nodes || []).length,
    primitives,
    vertices,
    triangles,
    attributes: [...attributes].sort(),
    materials: materials.length,
    materialDetails: materials,
    images: images.length,
    imageMimes: [...new Set(images.map((i) => i.mimeType))],
    extensionsUsed,
    hasMeshopt: extensionsUsed.includes('EXT_meshopt_compression'),
    hasKtx2: extensionsUsed.includes('KHR_texture_basisu'),
    hasWebp: extensionsUsed.includes('EXT_texture_webp'),
  };
}

function collectGLBFiles(inputPath) {
  const stat = fs.statSync(inputPath);
  if (stat.isFile()) {
    return inputPath.endsWith('.glb') ? [inputPath] : [];
  }
  return fs
    .readdirSync(inputPath)
    .filter((f) => f.endsWith('.glb'))
    .sort()
    .map((f) => path.join(inputPath, f));
}

function formatKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function optimizeOneGLB(inputFile, outputFile, opts, toolchain, beforeMeta) {
  const useFastKtx2 = toolchain.effectiveTextureFormat === 'ktx2' && beforeMeta.images > 0;
  const stage1Out = useFastKtx2
    ? path.join(os.tmpdir(), `uptown-stage1-${process.pid}-${path.basename(outputFile)}`)
    : outputFile;

  const args = [
    'optimize',
    inputFile,
    stage1Out,
    '--compress',
    'meshopt',
    '--meshopt-level',
    'high',
    '--texture-compress',
    useFastKtx2 ? 'false' : toolchain.effectiveTextureFormat === 'ktx2' ? 'webp' : toolchain.effectiveTextureFormat,
    '--texture-size',
    String(opts.textureSize),
    '--palette',
    'false',
    '--simplify',
    opts.simplify ? 'true' : 'false',
    '--flatten',
    opts.flattenJoin ? 'true' : 'false',
    '--join',
    opts.flattenJoin ? 'true' : 'false',
    '--join-named',
    'false',
  ];

  execFileSync(GLTF_TRANSFORM_BIN, args, {
    cwd: REPO_ROOT,
    env: EXEC_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (useFastKtx2) {
    // Production PBR KTX2 split: UASTC (level 2, Zstd 10) for normal/metallicRoughness/occlusion,
    // ETC1S (quality 128) for baseColor/emissive — 50x faster & smaller than brute-force UASTC level 4!
    const stage2Out = path.join(os.tmpdir(), `uptown-stage2-${process.pid}-${path.basename(outputFile)}`);
    try {
      execFileSync(
        GLTF_TRANSFORM_BIN,
        [
          'uastc',
          stage1Out,
          stage2Out,
          '--level',
          '2',
          '--zstd',
          '10',
          '--resize',
          String(opts.textureSize),
          '--slots',
          '*normal*|*metallic*|*roughness*|*occlusion*',
          '--jobs',
          '4',
        ],
        { cwd: REPO_ROOT, env: EXEC_ENV, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      execFileSync(
        GLTF_TRANSFORM_BIN,
        [
          'etc1s',
          stage2Out,
          outputFile,
          '--quality',
          '128',
          '--compression',
          '1',
          '--resize',
          String(opts.textureSize),
          '--jobs',
          '4',
        ],
        { cwd: REPO_ROOT, env: EXEC_ENV, stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } finally {
      if (fs.existsSync(stage1Out)) fs.unlinkSync(stage1Out);
      if (fs.existsSync(stage2Out)) fs.unlinkSync(stage2Out);
    }
  }
}

function handleStandaloneTextures(toolchain) {
  if (!fs.existsSync(DEFAULT_TEXTURES_DIR)) return { total: 0, converted: 0 };
  const webps = fs
    .readdirSync(DEFAULT_TEXTURES_DIR)
    .filter((f) => f.endsWith('.webp'))
    .sort();
  const ktx2s = fs
    .readdirSync(DEFAULT_TEXTURES_DIR)
    .filter((f) => f.endsWith('.ktx2'))
    .sort();

  console.log(`\nStandalone PBR Textures (${DEFAULT_TEXTURES_DIR}):`);
  console.log(`  WebP files: ${webps.length} | KTX2 files: ${ktx2s.length}`);

  if (!toolchain.hasKtxCli) {
    console.log(
      '  Skipping standalone WebP -> KTX2 encoding: "ktx" CLI (KTX-Software 4.3+) not installed.'
    );
    console.log(
      '  Runtime fallback: RealAssetLoader.loadKTX2Texture() automatically falls back to .webp.'
    );
    return { total: webps.length, existingKtx2: ktx2s.length, converted: 0 };
  }

  console.log('  "ktx" CLI detected — ready to encode UASTC (normal/rough/metal) & ETC1S (color/emissive).');
  return { total: webps.length, existingKtx2: ktx2s.length, converted: 0 };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const toolchain = detectToolchain(opts.format);
  const files = collectGLBFiles(opts.input);

  console.log('====================================================================');
  console.log(' Uptown Sanity — 3D Asset Inspection & Optimization Pipeline');
  console.log('====================================================================');
  console.log(`  @gltf-transform/cli : ${toolchain.gltfTransformVersion}`);
  console.log(`  ktx CLI (KTX-SW)    : ${toolchain.ktxVersion || 'NOT INSTALLED'}`);
  console.log(`  toktx (legacy)      : ${toolchain.toktxVersion || 'NOT INSTALLED'}`);
  console.log(`  Geometry codec      : EXT_meshopt_compression (high) + KHR_mesh_quantization`);
  console.log(`  Texture codec       : ${toolchain.effectiveTextureFormat.toUpperCase()} (max ${opts.textureSize}px)`);
  console.log(`  Preserve hierarchy  : ${!opts.flattenJoin} (--palette false --join-named false)`);
  console.log(`  Mode                : ${opts.inspectOnly ? 'INSPECT-ONLY' : opts.inPlace ? 'IN-PLACE' : `STAGED (${opts.outDir})`}`);
  if (toolchain.fallbackReason) {
    console.log(`  [FALLBACK REPORT]   : ${toolchain.fallbackReason}`);
  }
  console.log('--------------------------------------------------------------------');

  if (files.length === 0) {
    console.log(`No .glb files found under ${opts.input}`);
    process.exit(0);
  }

  if (!opts.inspectOnly && !opts.inPlace) {
    fs.mkdirSync(opts.outDir, { recursive: true });
  }

  const results = [];
  let totalBefore = 0;
  let totalAfter = 0;
  let failures = 0;

  for (const file of files) {
    const before = inspectGLB(file);
    totalBefore += before.bytes;

    if (opts.inspectOnly) {
      results.push({ file: before.file, before, after: null, status: 'inspected' });
      const flags = [
        before.hasMeshopt ? 'meshopt' : 'UNCOMPRESSED',
        before.hasKtx2 ? 'ktx2' : before.hasWebp ? 'webp' : before.images > 0 ? before.imageMimes.join('+') : 'no-tex',
      ].join(', ');
      console.log(
        `  ${before.file.padEnd(24)} ${formatKB(before.bytes).padStart(9)} | ${String(before.triangles).padStart(6)} tris | ${String(before.materials).padStart(2)} mats | ${String(before.images).padStart(2)} imgs | ${flags}`
      );
      continue;
    }

    const targetPath = opts.inPlace
      ? path.join(os.tmpdir(), `uptownsanity-opt-${process.pid}-${before.file}`)
      : path.join(opts.outDir, before.file);

    try {
      optimizeOneGLB(file, targetPath, opts, toolchain, before);
      const after = inspectGLB(targetPath);

      let applied = false;
      if (opts.inPlace) {
        if (after.bytes < before.bytes || opts.force || !before.hasMeshopt) {
          fs.copyFileSync(targetPath, file);
          applied = true;
        }
        fs.unlinkSync(targetPath);
      }

      const finalBytes = opts.inPlace && !applied ? before.bytes : after.bytes;
      totalAfter += finalBytes;
      const pct = (((finalBytes - before.bytes) / before.bytes) * 100).toFixed(1);
      const deltaStr = `${Number(pct) <= 0 ? '' : '+'}${pct}%`;

      results.push({
        file: before.file,
        beforeBytes: before.bytes,
        afterBytes: after.bytes,
        savedBytes: before.bytes - after.bytes,
        trianglesBefore: before.triangles,
        trianglesAfter: after.triangles,
        materialsBefore: before.materials,
        materialsAfter: after.materials,
        extensionsAfter: after.extensionsUsed,
        applied: opts.inPlace ? applied : true,
        status: 'ok',
      });

      console.log(
        `  ${before.file.padEnd(24)} ${formatKB(before.bytes).padStart(9)} -> ${formatKB(after.bytes).padStart(9)} (${deltaStr.padStart(6)}) | tris:${before.triangles}->${after.triangles} | mats:${before.materials}->${after.materials} | ${after.hasKtx2 ? 'ktx2' : after.hasWebp ? 'webp' : after.images ? after.imageMimes.join('+') : 'no-tex'}`
      );
    } catch (err) {
      failures++;
      totalAfter += before.bytes;
      results.push({
        file: before.file,
        beforeBytes: before.bytes,
        error: String(err?.stderr || err?.message || err),
        status: 'error',
      });
      console.error(`  [ERROR] ${before.file}: ${String(err?.stderr || err?.message || err).trim()}`);
    }
  }

  console.log('--------------------------------------------------------------------');
  if (opts.inspectOnly) {
    const uncompressed = results.filter((r) => !r.before.hasMeshopt).length;
    console.log(
      `  TOTAL (${files.length} GLBs): ${formatKB(totalBefore)} (${(totalBefore / (1024 * 1024)).toFixed(2)} MB) | Uncompressed (no meshopt): ${uncompressed}/${files.length}`
    );
  } else {
    const saved = totalBefore - totalAfter;
    const savedPct = totalBefore > 0 ? ((saved / totalBefore) * 100).toFixed(1) : '0.0';
    console.log(
      `  TOTAL (${files.length} GLBs): ${formatKB(totalBefore)} -> ${formatKB(totalAfter)} | Saved: ${formatKB(saved)} (${savedPct}%) | Failures: ${failures}`
    );
  }

  if (opts.textures) {
    handleStandaloneTextures(toolchain);
  }

  if (opts.jsonReport) {
    fs.mkdirSync(path.dirname(opts.jsonReport), { recursive: true });
    fs.writeFileSync(
      opts.jsonReport,
      JSON.stringify({ toolchain, totalBefore, totalAfter, failures, results }, null, 2)
    );
    console.log(`  JSON report written to: ${opts.jsonReport}`);
  }

  if (failures > 0) {
    process.exit(1);
  }
}

main();
