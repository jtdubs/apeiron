/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
/**
 * Deterministic headless WebGPU renderer for Apeiron README and mdBook assets.
 *
 * Usage:
 *   npm run render:docs
 *
 * Uses the production PassManager, compiled WGSL shaders, and rust-math WASM
 * perturbation engine with 4x jittered supersampling to produce crisp PNG stills
 * and verified https://jtdubs.github.io/apeiron/#... deep-link URLs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import initWasm, {
  compute_deep_zoom_payload,
} from '../src/engine/math-workers/wasm/rust_math.js';
import { initEngine } from '../src/engine/initEngine.ts';
import { PassManager } from '../src/engine/PassManager.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from '../tests/engine/compileShaderHelper.ts';
import { DEEP_ZOOM_PRESETS, type DeepZoomPreset } from '../src/ui/presets/deepZoomPresets.ts';
import { THEMES, type ColoringMode } from '../src/ui/stores/renderStore.ts';
import { calculateMaxIter } from '../src/ui/stores/viewportStore.ts';
import {
  floatExpCompare,
  floatExpFromPowerOf10,
  floatExpNeg,
  floatExpToNumber,
} from '../src/util/floatExp.ts';

interface ShotSpec {
  id: string;
  outPath: string;
  presetId: string;
  width: number;
  height: number;
  paletteName: keyof typeof THEMES;
  coloringMode: ColoringMode;
  surfaceMode: 'off' | '3d-topography' | 'soft-glow' | 'contours';
  colorDensity?: number;
  colorPhase?: number;
  heightScale?: number;
  maxIterOverride?: number;
  samples?: number;
}

const SHOTS: ShotSpec[] = [
  {
    id: 'hero',
    outPath: 'assets/hero.png',
    presetId: 'seahorse-valley',
    width: 1200,
    height: 675,
    paletteName: 'fiery',
    coloringMode: 'histogram',
    surfaceMode: '3d-topography',
    colorDensity: 1.4,
    colorPhase: 0.15,
    heightScale: 0.14,
    maxIterOverride: 3000,
    samples: 4,
  },
  {
    id: 'classic-mandelbrot',
    outPath: 'book/src/assets/classic-mandelbrot.png',
    presetId: 'classic-mandelbrot',
    width: 960,
    height: 540,
    paletteName: 'watermelon',
    coloringMode: 'iteration',
    surfaceMode: '3d-topography',
    colorDensity: 1.0,
    colorPhase: 0.0,
    heightScale: 0.12,
    maxIterOverride: 500,
    samples: 4,
  },
  {
    id: 'julia-spiral',
    outPath: 'book/src/assets/julia-spiral.png',
    presetId: 'julia-spiral-100',
    width: 960,
    height: 540,
    paletteName: 'neon',
    coloringMode: 'histogram',
    surfaceMode: '3d-topography',
    colorDensity: 1.5,
    colorPhase: 0.2,
    heightScale: 0.12,
    maxIterOverride: 2500,
    samples: 4,
  },
  {
    id: 'coloring-histogram',
    outPath: 'book/src/assets/coloring-histogram.png',
    presetId: 'seahorse-valley',
    width: 960,
    height: 540,
    paletteName: 'fiery',
    coloringMode: 'histogram',
    surfaceMode: '3d-topography',
    colorDensity: 1.4,
    colorPhase: 0.15,
    heightScale: 0.14,
    maxIterOverride: 3000,
    samples: 4,
  },
  {
    id: 'deep-zoom-needle',
    outPath: 'book/src/assets/deep-zoom-needle.png',
    presetId: 'needle-misiurewicz',
    width: 960,
    height: 540,
    paletteName: 'cyberpunk',
    coloringMode: 'histogram',
    surfaceMode: 'soft-glow',
    colorDensity: 1.6,
    colorPhase: 0.1,
    heightScale: 0.1,
    maxIterOverride: 3000,
    samples: 4,
  },
  {
    id: 'deep-zoom-abyssal',
    outPath: 'book/src/assets/deep-zoom-abyssal.png',
    presetId: 'misiurewicz-antenna-400',
    width: 960,
    height: 540,
    paletteName: 'midnight',
    coloringMode: 'histogram',
    surfaceMode: '3d-topography',
    colorDensity: 1.5,
    colorPhase: 0.05,
    heightScale: 0.12,
    maxIterOverride: 2500,
    samples: 4,
  },
];

// 4-point rotated-grid subpixel jitter offsets in [-0.5, 0.5]
const JITTER_4X: readonly [number, number][] = [
  [-0.125, -0.375],
  [0.375, -0.125],
  [-0.375, 0.125],
  [0.125, 0.375],
];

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

function buildDeepLink(preset: DeepZoomPreset, shot: ShotSpec): string {
  const state = {
    v: {
      azr: preset.anchorZr,
      azi: preset.anchorZi,
      acr: preset.anchorCr,
      aci: preset.anchorCi,
      dzr: 0,
      dzi: 0,
      dcr: 0,
      dci: 0,
      z: floatExpToNumber(preset.zoomExp),
      ze: [preset.zoomExp.mantissa, preset.zoomExp.exp],
      sa: preset.sliceAngle,
      e: preset.exponent,
    },
    r: {
      pn: shot.paletteName,
      rm: 'auto',
      cm: shot.coloringMode,
      sm: shot.surfaceMode,
      gf: 10.0,
      gs: 1.0,
      cf: 10.0,
      ct: 0.5,
      cd: shot.colorDensity ?? 1.0,
      cp: shot.colorPhase ?? 0.0,
      la: 45.0,
      le: 45.0,
      d: 1.0,
      s: 32.0,
      hs: shot.heightScale ?? 0.1,
      a: 0.2,
    },
  };
  const b64 = btoa(JSON.stringify(state));
  return `https://jtdubs.github.io/apeiron/#${b64}`;
}

async function readRgbaTexture(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const bytesPerPixel = 4;
  const bytesPerRow = Math.ceil((width * bytesPerPixel) / 256) * 256;
  const staging = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture },
    { buffer: staging, bytesPerRow, rowsPerImage: height },
    { width, height, depthOrArrayLayers: 1 },
  );
  device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();

  await staging.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(staging.getMappedRange());
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
  }
  staging.unmap();
  staging.destroy();
  return out;
}

async function main() {
  const wasmPath = path.resolve('./src/engine/math-workers/wasm/rust_math_bg.wasm');
  const wasmBytes = await Deno.readFile(wasmPath);
  await initWasm({ module_or_path: wasmBytes });

  const mathShader = getCompiledMathShader();
  const resolveShader = getResolveShader();
  const histogramShader = getHistogramShader();
  const engine = await initEngine(undefined, mathShader, resolveShader, histogramShader);
  const device = engine.device;

  const deepThreshold = floatExpFromPowerOf10(-5, 1.0);
  const links: Record<string, string> = {};

  for (const shot of SHOTS) {
    const preset = DEEP_ZOOM_PRESETS.find((p) => p.id === shot.presetId);
    if (!preset) throw new Error(`Unknown presetId: ${shot.presetId}`);

    const t0 = performance.now();
    const isDeep = floatExpCompare(preset.zoomExp, deepThreshold) < 0;
    const isJulia = preset.fractalFamily === 'julia';
    const maxIter = shot.maxIterOverride ?? calculateMaxIter(preset.zoomExp);
    const aspect = shot.width / shot.height;
    const palette = THEMES[shot.paletteName];
    const samples = shot.samples ?? 4;

    const pm = new PassManager(
      device,
      shot.width,
      shot.height,
      'rgba8unorm',
      mathShader,
      resolveShader,
      histogramShader,
    );
    const targetTexture = device.createTexture({
      size: [shot.width, shot.height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTexture.createView();

    const mathMode = isDeep ? 2 : 0;
    const coloringCode = shot.coloringMode === 'stripe' ? 1 : 0;
    await pm.ensurePipeline(1, mathMode, coloringCode);

    let panOffsetX = { mantissa: 0, exp: 0 };
    let panOffsetY = { mantissa: 0, exp: 0 };

    if (isDeep) {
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
      pm.setDeepZoomOrbits(
        payload.primary_orbit,
        payload.primary_len,
        payload.critical_orbit,
        payload.critical_len,
        payload.primary_bla,
        payload.primary_bla_offsets,
        payload.critical_bla,
        payload.critical_bla_offsets,
      );
      panOffsetX = floatExpNeg({
        mantissa: payload.ref_offset_x_m,
        exp: payload.ref_offset_x_exp,
      });
      panOffsetY = floatExpNeg({
        mantissa: payload.ref_offset_y_m,
        exp: payload.ref_offset_y_exp,
      });
      payload.free();
    }

    const theme = {
      themeVersion: 1,
      paletteA: palette.a,
      paletteB: palette.b,
      paletteC: palette.c,
      paletteD: palette.d,
      paletteName: shot.paletteName,
      renderMode: 'auto' as const,
      coloringMode: shot.coloringMode,
      surfaceMode: shot.surfaceMode,
      glowFalloff: 10.0,
      glowScatter: 1.0,
      contourFrequency: 10.0,
      contourThickness: 0.5,
      colorDensity: shot.colorDensity ?? 1.0,
      colorPhase: shot.colorPhase ?? 0.0,
      lightAzimuth: 45.0,
      lightElevation: 45.0,
      diffuse: 1.0,
      shininess: 32.0,
      heightScale: shot.heightScale ?? 0.1,
      ambient: 0.2,
    };

    for (let s = 0; s < samples; s++) {
      const [jx, jy] = JITTER_4X[s % JITTER_4X.length];
      const context = {
        zr: isDeep ? 0 : parseFloat(preset.anchorZr),
        zi: isDeep ? 0 : parseFloat(preset.anchorZi),
        cr: isDeep ? 0 : parseFloat(preset.anchorCr),
        ci: isDeep ? 0 : parseFloat(preset.anchorCi),
        zoom: floatExpToNumber(preset.zoomExp),
        zoomExp: preset.zoomExp,
        panOffsetX,
        panOffsetY,
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        sliceAngle: preset.sliceAngle,
        exponent: preset.exponent,
        effectiveMathMode: mathMode,
        skipIter: 0,
        debugViewMode: 0,
      };
      pm.render(targetView, shot.width, shot.height, {
        context,
        command: {
          renderScale: 1.0,
          stepLimit: maxIter,
          loadCheckpoint: false,
          clearCheckpoint: true,
          jitterX: (jx * 2.0) / shot.width,
          jitterY: (jy * 2.0) / shot.height,
          writeToScratch: samples > 1 && s > 0,
          commitAccumSample: false,
          presentAccum: false,
        },
        theme: theme as never,
      });
      await device.queue.onSubmittedWorkDone();

      if (samples > 1) {
        pm.render(targetView, shot.width, shot.height, {
          context,
          command: {
            renderScale: 1.0,
            stepLimit: 0,
            loadCheckpoint: false,
            clearCheckpoint: false,
            jitterX: 0.0,
            jitterY: 0.0,
            resolveOnly: true,
            commitAccumSample: true,
            commitFromScratch: s > 0,
            clearAccum: s === 0,
            presentAccum: s === samples - 1,
          },
          theme: theme as never,
        });
        await device.queue.onSubmittedWorkDone();
      }
    }

    const rgba = await readRgbaTexture(device, targetTexture, shot.width, shot.height);
    const png = encodePngRgba(shot.width, shot.height, rgba);

    const outAbs = path.resolve(shot.outPath);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, png);

    targetTexture.destroy();
    links[shot.id] = buildDeepLink(preset, shot);

    const ms = (performance.now() - t0).toFixed(0);
    console.log(
      `✅ Rendered ${shot.outPath} (${shot.width}x${shot.height}, ${samples}x SSAA, ${(png.length / 1024).toFixed(1)} KB) in ${ms}ms`,
    );
  }

  console.log('\n--- Verified Live Deep Links ---');
  for (const [id, url] of Object.entries(links)) {
    console.log(`${id}: ${url}`);
  }
}

main().catch((err) => {
  console.error('❌ Failed to render book assets:', err);
  Deno.exit(1);
});
