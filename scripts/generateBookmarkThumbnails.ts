/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
/**
 * Deterministic headless WebGPU thumbnail generator for Apeiron's curated Location Atlas.
 *
 * Usage:
 *   npm run render:thumbnails
 *   npm run render:thumbnails -- --only seahorse-valley,julia-spiral-100
 *
 * Renders every entry in DEEP_ZOOM_PRESETS at 320x200 (16:10) with 4x jittered
 * supersampling via OffscreenExporter + rust-math WASM perturbation, verifies
 * non-degenerate pixel luminance variance, and writes PNGs to public/bookmarks/<id>.png.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import initWasm, {
  compute_deep_zoom_payload,
} from '../src/engine/math-workers/wasm/rust_math.js';
import { initEngine } from '../src/engine/initEngine.ts';
import {
  renderOffscreenTiled,
  type OffscreenShaderSources,
} from '../src/engine/OffscreenExporter.ts';
import type { DeepZoomOrbitPayload } from '../src/engine/PassManager.ts';
import {
  formatMathTierLabel,
  isPerturbationMathMode,
  resolveEffectiveMathMode,
} from '../src/engine/mathTier.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from '../tests/engine/compileShaderHelper.ts';
import { DEEP_ZOOM_PRESETS, type DeepZoomPreset } from '../src/ui/presets/deepZoomPresets.ts';
import { THEMES, type RenderState } from '../src/ui/stores/renderStore.ts';
import { calculateMaxIter } from '../src/ui/stores/viewportStore.ts';
import { floatExpNeg, floatExpToNumber } from '../src/util/floatExp.ts';

const THUMBNAIL_WIDTH = 320;
const THUMBNAIL_HEIGHT = 200;
const SAMPLES_PER_PIXEL = 4;
const MAX_THUMBNAIL_ITER = 4000;
const MIN_LUMINANCE_STDDEV = 5.0;

// Minimal self-contained RGBA8 PNG encoder using node:zlib
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}

function encodePngRgba(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter: None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOff + 1);
  }
  const compressed = deflateSync(raw, { level: 9 });

  const chunks = [
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    png.set(c, offset);
    offset += c.length;
  }
  return png;
}

interface LuminanceStats {
  mean: number;
  stdDev: number;
  min: number;
  max: number;
}

function computeLuminanceStats(pixels: Uint8ClampedArray): LuminanceStats {
  const pixelCount = pixels.length / 4;
  if (pixelCount === 0) {
    return { mean: 0, stdDev: 0, min: 0, max: 0 };
  }

  let sum = 0;
  let min = 255;
  let max = 0;
  const lums = new Float64Array(pixelCount);

  for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
    const y = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
    lums[p] = y;
    sum += y;
    if (y < min) min = y;
    if (y > max) max = y;
  }

  const mean = sum / pixelCount;
  let sqDiffSum = 0;
  for (let p = 0; p < pixelCount; p++) {
    const d = lums[p] - mean;
    sqDiffSum += d * d;
  }
  const stdDev = Math.sqrt(sqDiffSum / pixelCount);
  return { mean, stdDev, min, max };
}

function parseOnlyFilter(args: readonly string[]): Set<string> | null {
  let raw: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--only') {
      if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
        throw new Error('Missing value for --only flag (expected comma-separated preset IDs).');
      }
      raw = args[i + 1];
      i++;
    } else if (arg.startsWith('--only=')) {
      raw = arg.slice('--only='.length);
    }
  }
  if (raw === null) {
    return null;
  }
  const ids = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (ids.length === 0) {
    throw new Error('--only flag requires at least one preset ID.');
  }
  const known = new Set(DEEP_ZOOM_PRESETS.map((p) => p.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new Error(`Unknown preset ID(s) in --only: ${unknown.join(', ')}`);
  }
  return new Set(ids);
}

function makeShowcaseTheme(): RenderState {
  const palette = THEMES.fiery;
  return {
    themeVersion: 1,
    paletteA: palette.a,
    paletteB: palette.b,
    paletteC: palette.c,
    paletteD: palette.d,
    paletteName: 'fiery',
    renderMode: 'auto',
    coloringMode: 'histogram',
    surfaceMode: '3d-topography',
    glowFalloff: 10.0,
    glowScatter: 1.0,
    contourFrequency: 10.0,
    contourThickness: 0.5,
    colorDensity: 1.4,
    colorPhase: 0.15,
    lightAzimuth: 45.0,
    lightElevation: 45.0,
    diffuse: 1.0,
    shininess: 32.0,
    heightScale: 0.12,
    ambient: 0.2,
  } as RenderState;
}

function buildDeepZoomOrbits(
  preset: DeepZoomPreset,
  maxIter: number,
  aspect: number,
): {
  orbits: DeepZoomOrbitPayload;
  panOffsetX: { mantissa: number; exp: number };
  panOffsetY: { mantissa: number; exp: number };
} {
  const isJulia = preset.fractalFamily === 'julia';
  const payload = compute_deep_zoom_payload(
    preset.anchorCr,
    preset.anchorCi,
    preset.anchorZr,
    preset.anchorZi,
    preset.zoomExp.mantissa,
    preset.zoomExp.exp,
    maxIter,
    isJulia,
    aspect,
    false,
  );

  const orbits: DeepZoomOrbitPayload = {
    primaryOrbit: new Uint32Array(payload.primary_orbit),
    primaryLen: payload.primary_len,
    primaryBla: new Uint32Array(payload.primary_bla),
    primaryBlaOffsets: new Uint32Array(payload.primary_bla_offsets),
    criticalOrbit: new Uint32Array(payload.critical_orbit),
    criticalLen: payload.critical_len,
    criticalBla: new Uint32Array(payload.critical_bla),
    criticalBlaOffsets: new Uint32Array(payload.critical_bla_offsets),
    primaryCycleStart: payload.primary_cycle_start,
    primaryCyclePeriod: payload.primary_cycle_period,
    primaryTrapRSqM: payload.primary_trap_r_sq_m,
    primaryTrapRSqExp: payload.primary_trap_r_sq_exp,
    primaryTrapDcSqM: payload.primary_trap_dc_sq_m,
    primaryTrapDcSqExp: payload.primary_trap_dc_sq_exp,
    criticalCycleStart: payload.critical_cycle_start,
    criticalCyclePeriod: payload.critical_cycle_period,
  };

  const panOffsetX = floatExpNeg({
    mantissa: payload.ref_offset_x_m,
    exp: payload.ref_offset_x_exp,
  });
  const panOffsetY = floatExpNeg({
    mantissa: payload.ref_offset_y_m,
    exp: payload.ref_offset_y_exp,
  });

  payload.free();
  return { orbits, panOffsetX, panOffsetY };
}

async function main() {
  const onlyFilter = parseOnlyFilter(Deno.args);
  const targets = onlyFilter
    ? DEEP_ZOOM_PRESETS.filter((p) => onlyFilter.has(p.id))
    : DEEP_ZOOM_PRESETS;

  const wasmPath = path.resolve('./src/engine/math-workers/wasm/rust_math_bg.wasm');
  const wasmBytes = await Deno.readFile(wasmPath);
  await initWasm({ module_or_path: wasmBytes });

  const shaders: OffscreenShaderSources = {
    mathShader: getCompiledMathShader(),
    resolveShader: getResolveShader(),
    histogramShader: getHistogramShader(),
  };

  const engine = await initEngine(
    undefined,
    shaders.mathShader,
    shaders.resolveShader,
    shaders.histogramShader,
  );
  const device = engine.device;
  const theme = makeShowcaseTheme();
  const aspect = THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT;

  let totalBytes = 0;
  const tStart = performance.now();

  for (const preset of targets) {
    const t0 = performance.now();
    const zoomNum = floatExpToNumber(preset.zoomExp);
    const maxIter = Math.min(calculateMaxIter(preset.zoomExp), MAX_THUMBNAIL_ITER);
    const effectiveMathMode = resolveEffectiveMathMode(
      {
        exponent: preset.exponent,
        sliceAngle: preset.sliceAngle,
        hasDeepOrbit: true,
        zoom: zoomNum,
        zoomExp: preset.zoomExp,
      },
      { renderMode: 'auto' },
    );
    const usePerturb = isPerturbationMathMode(effectiveMathMode);

    let orbits: DeepZoomOrbitPayload | undefined;
    let panOffsetX: { mantissa: number; exp: number } | undefined;
    let panOffsetY: { mantissa: number; exp: number } | undefined;

    if (usePerturb) {
      const built = buildDeepZoomOrbits(preset, maxIter, aspect);
      orbits = built.orbits;
      panOffsetX = built.panOffsetX;
      panOffsetY = built.panOffsetY;
    }

    const context = {
      zr: usePerturb ? 0 : parseFloat(preset.anchorZr),
      zi: usePerturb ? 0 : parseFloat(preset.anchorZi),
      cr: usePerturb ? 0 : parseFloat(preset.anchorCr),
      ci: usePerturb ? 0 : parseFloat(preset.anchorCi),
      zoom: zoomNum,
      zoomExp: preset.zoomExp,
      panOffsetX,
      panOffsetY,
      computeMaxIter: maxIter,
      paletteMaxIter: maxIter,
      sliceAngle: preset.sliceAngle,
      exponent: preset.exponent,
      effectiveMathMode,
      skipIter: 0,
      debugViewMode: 0,
    };

    device.pushErrorScope('validation');
    const result = await renderOffscreenTiled(
      device,
      shaders,
      THUMBNAIL_WIDTH,
      THUMBNAIL_HEIGHT,
      context,
      theme,
      orbits,
      {
        samplesPerPixel: SAMPLES_PER_PIXEL,
        maxTileSize: 512,
        stepLimitPerSlice: Math.min(maxIter, 4096),
      },
    );
    const gpuErr = await device.popErrorScope();
    if (gpuErr) {
      throw new Error(`[${preset.id}] WebGPU validation error: ${gpuErr.message}`);
    }

    const stats = computeLuminanceStats(result.pixels);
    if (stats.stdDev < MIN_LUMINANCE_STDDEV) {
      throw new Error(
        `[${preset.id}] Degenerate thumbnail output: luminance stdDev=${stats.stdDev.toFixed(2)} < ${MIN_LUMINANCE_STDDEV} (mean=${stats.mean.toFixed(1)}, range=[${stats.min.toFixed(1)}, ${stats.max.toFixed(1)}])`,
      );
    }

    const png = encodePngRgba(result.width, result.height, result.pixels);
    const outAbs = path.resolve('public', preset.thumbnailPath);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, png);
    totalBytes += png.length;

    const ms = (performance.now() - t0).toFixed(0);
    console.log(
      `✅ ${preset.id.padEnd(26)} | ${formatMathTierLabel(effectiveMathMode).padEnd(11)} | iter=${String(maxIter).padStart(4)} | lum=${stats.mean.toFixed(1).padStart(5)} ±${stats.stdDev.toFixed(1).padStart(5)} | ${(png.length / 1024).toFixed(1).padStart(5)} KB | ${ms.padStart(5)}ms`,
    );
  }

  const totalSec = ((performance.now() - tStart) / 1000).toFixed(2);
  console.log(
    `\nGenerated ${targets.length} thumbnail(s) (${THUMBNAIL_WIDTH}x${THUMBNAIL_HEIGHT}, ${SAMPLES_PER_PIXEL}x SSAA) totaling ${(totalBytes / 1024).toFixed(1)} KB in ${totalSec}s.`,
  );
}

main().catch((err) => {
  console.error('❌ Failed to generate bookmark thumbnails:', err);
  Deno.exit(1);
});
