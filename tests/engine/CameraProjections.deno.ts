/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import path from 'node:path';
import initWasm, {
  compute_deep_zoom_payload,
} from '../../src/engine/math-workers/wasm/rust_math.js';
import { initEngine } from '../../src/engine/initEngine.ts';
import { PassManager, type DeepZoomOrbitPayload } from '../../src/engine/PassManager.ts';
import {
  renderOffscreenTiled,
  type OffscreenShaderSources,
} from '../../src/engine/OffscreenExporter.ts';
import {
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpMul,
  floatExpNeg,
  floatExpToNumber,
} from '../../src/util/floatExp.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from './compileShaderHelper.ts';

interface SharedGpu {
  device: GPUDevice;
  shaders: OffscreenShaderSources;
}

let sharedPromise: Promise<SharedGpu | null> | null = null;

function getShared(): Promise<SharedGpu | null> {
  if (!sharedPromise) {
    sharedPromise = (async () => {
      if (!globalThis.navigator || !globalThis.navigator.gpu) {
        console.warn('⚠️ navigator.gpu is undefined in this environment.');
        return null;
      }
      const wasmPath = path.resolve('./src/engine/math-workers/wasm/rust_math_bg.wasm');
      const wasmBytes = await Deno.readFile(wasmPath);
      await initWasm({ module_or_path: wasmBytes });

      const mathShader = getCompiledMathShader();
      const resolveShader = getResolveShader();
      const histogramShader = getHistogramShader();
      const engine = await initEngine(undefined, mathShader, resolveShader, histogramShader);
      return {
        device: engine.device,
        shaders: { mathShader, resolveShader, histogramShader },
      };
    })();
  }
  return sharedPromise;
}

function makeBaseContext(overrides: Record<string, unknown> = {}) {
  return {
    zr: 0,
    zi: 0,
    cr: -0.745,
    ci: 0.113,
    zoom: 0.08,
    computeMaxIter: 200,
    paletteMaxIter: 200,
    sliceAngle: 0,
    exponent: 2,
    effectiveMathMode: 0,
    skipIter: 0,
    debugViewMode: 0,
    roll: 0,
    projectionMode: 'planar',
    ...overrides,
  };
}

function makeBaseTheme(overrides: Record<string, unknown> = {}) {
  return {
    themeVersion: 1,
    paletteA: [0.5, 0.5, 0.5],
    paletteB: [0.5, 0.5, 0.5],
    paletteC: [1.0, 1.0, 1.0],
    paletteD: [0.0, 0.33, 0.67],
    paletteName: 'watermelon',
    renderMode: 'f32',
    coloringMode: 'iteration',
    surfaceMode: '3d-topography',
    glowFalloff: 20.0,
    glowScatter: 1.0,
    contourFrequency: 20.0,
    contourThickness: 0.8,
    colorDensity: 3.0,
    colorPhase: 0.0,
    lightAzimuth: 45.0,
    lightElevation: 45.0,
    diffuse: 1.0,
    shininess: 32.0,
    heightScale: 0.1,
    ambient: 0.2,
    ...overrides,
  };
}

async function readGBufferRGBA32F(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Float32Array> {
  const bytesPerPixel = 16;
  const bytesPerRow = Math.ceil((width * bytesPerPixel) / 256) * 256;
  const totalBytes = bytesPerRow * height;

  const staging = device.createBuffer({
    size: totalBytes,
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
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowFloats = new Float32Array(
      mapped.buffer,
      mapped.byteOffset + y * bytesPerRow,
      width * 4,
    );
    out.set(rowFloats, y * width * 4);
  }
  staging.unmap();
  staging.destroy();
  return out;
}

function buildDeepOrbits(
  cr: string,
  ci: string,
  zoomFe: { mantissa: number; exp: number },
  maxIter: number,
  aspect: number,
  isExpmap: boolean,
): {
  orbits: DeepZoomOrbitPayload;
  refOffsetX: { mantissa: number; exp: number };
  refOffsetY: { mantissa: number; exp: number };
} {
  const payload = compute_deep_zoom_payload(
    cr,
    ci,
    '0',
    '0',
    zoomFe.mantissa,
    zoomFe.exp,
    maxIter,
    false,
    aspect,
    isExpmap,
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
    primaryCycleBlaOffset: payload.primary_cycle_bla_offset,
    primaryCycleBlaLevels: payload.primary_cycle_bla_levels,
    criticalCycleBlaOffset: payload.critical_cycle_bla_offset,
    criticalCycleBlaLevels: payload.critical_cycle_bla_levels,
    blaMaxDcM: payload.bla_max_dc_m,
    blaMaxDcExp: payload.bla_max_dc_exp,
  };
  const refOffsetX = { mantissa: payload.ref_offset_x_m, exp: payload.ref_offset_x_exp };
  const refOffsetY = { mantissa: payload.ref_offset_y_m, exp: payload.ref_offset_y_exp };
  payload.free();
  return { orbits, refOffsetX, refOffsetY };
}

async function renderGBuffer(
  shared: SharedGpu,
  width: number,
  height: number,
  context: Record<string, unknown>,
  options: {
    orbits?: DeepZoomOrbitPayload;
    stepLimit?: number;
    maxSlices?: number;
  } = {},
): Promise<Float32Array> {
  const pm = new PassManager(
    shared.device,
    width,
    height,
    'rgba8unorm',
    shared.shaders.mathShader,
    shared.shaders.resolveShader,
    shared.shaders.histogramShader,
    { disableTimestampQueries: true },
  );
  const target = shared.device.createTexture({
    size: [width, height, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  try {
    const mathMode = context.effectiveMathMode as number;
    await pm.ensurePipeline(1, mathMode, 0);
    if (options.orbits) {
      pm.setDeepZoomOrbits(options.orbits);
    }

    const theme = makeBaseTheme({
      surfaceMode: 'off',
      coloringMode: 'iteration',
    });
    const stepLimit = options.stepLimit ?? (context.computeMaxIter as number);
    const maxSlices = options.maxSlices ?? 1;

    shared.device.pushErrorScope('validation');
    for (let slice = 0; slice < maxSlices; slice++) {
      pm.render(target.createView(), width, height, {
        context,
        command: {
          renderScale: 1.0,
          stepLimit,
          loadCheckpoint: slice > 0,
          clearCheckpoint: slice === 0,
          jitterX: 0.0,
          jitterY: 0.0,
        },
        theme,
      });
      const done = await pm.waitForCompletion();
      if (done) break;
    }
    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error: ${err.message}`);
    }
    return await readGBufferRGBA32F(shared.device, pm.getActiveGBuffer()!, width, height);
  } finally {
    target.destroy();
    pm.destroy();
  }
}

function assertPixelsIdentical(
  label: string,
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  width: number,
) {
  if (a.length !== b.length) {
    throw new Error(`[${label}] Buffer length mismatch: ${a.length} vs ${b.length}`);
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      const px = Math.floor(i / 4);
      const x = px % width;
      const y = Math.floor(px / width);
      const ch = i % 4;
      throw new Error(
        `[${label}] Pixel mismatch at (${x}, ${y}) channel ${ch}: ${a[i]} !== ${b[i]}`,
      );
    }
  }
}

Deno.test({
  name: 'CameraProjections: 90deg and 180deg Roll pixel correspondence and normal rotation across all 4 math modes',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const size = 32;

    const zoom15 = floatExpFromPowerOf10(-15, 1.0);
    const deep15 = buildDeepOrbits('-2.0', '0.0', zoom15, 150, 1.0, false);

    const zoom40 = floatExpFromPowerOf10(-40, 1.0);
    const deep40 = buildDeepOrbits('-2.0', '0.0', zoom40, 150, 1.0, false);

    const modeCases: Array<{
      label: string;
      context: Record<string, unknown>;
      orbits?: DeepZoomOrbitPayload;
    }> = [
      {
        label: 'f32 (mode 0)',
        context: makeBaseContext({
          cr: -0.745,
          ci: 0.113,
          zoom: 0.08,
          computeMaxIter: 200,
          paletteMaxIter: 200,
          effectiveMathMode: 0,
        }),
      },
      {
        label: 'DS (mode 1)',
        context: makeBaseContext({
          cr: -0.745,
          ci: 0.113,
          zoom: 1e-6,
          computeMaxIter: 250,
          paletteMaxIter: 250,
          effectiveMathMode: 1,
        }),
      },
      {
        label: 'perturbation_f32 (mode 3, 1e-15)',
        context: makeBaseContext({
          cr: 0,
          ci: 0,
          zoom: floatExpToNumber(zoom15),
          zoomExp: zoom15,
          panOffsetX: floatExpNeg(deep15.refOffsetX),
          panOffsetY: floatExpNeg(deep15.refOffsetY),
          computeMaxIter: 150,
          paletteMaxIter: 150,
          effectiveMathMode: 3,
        }),
        orbits: deep15.orbits,
      },
      {
        label: 'perturbation_exp (mode 2, 1e-40)',
        context: makeBaseContext({
          cr: 0,
          ci: 0,
          zoom: floatExpToNumber(zoom40),
          zoomExp: zoom40,
          panOffsetX: floatExpNeg(deep40.refOffsetX),
          panOffsetY: floatExpNeg(deep40.refOffsetY),
          computeMaxIter: 150,
          paletteMaxIter: 150,
          effectiveMathMode: 2,
        }),
        orbits: deep40.orbits,
      },
    ];

    for (const mc of modeCases) {
      const maxIter = mc.context.computeMaxIter as number;
      const g0 = await renderGBuffer(
        shared,
        size,
        size,
        { ...mc.context, roll: 0 },
        { orbits: mc.orbits },
      );
      const g90 = await renderGBuffer(
        shared,
        size,
        size,
        { ...mc.context, roll: Math.PI / 2 },
        { orbits: mc.orbits },
      );
      const g180 = await renderGBuffer(
        shared,
        size,
        size,
        { ...mc.context, roll: Math.PI },
        { orbits: mc.orbits },
      );

      let escapedChecked = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i0 = (y * size + x) * 4;
          const iter0 = g0[i0];
          const de0 = g0[i0 + 1];
          const nx0 = g0[i0 + 2];
          const ny0 = g0[i0 + 3];

          // 90 deg CCW roll: pixel (size - 1 - y, x) maps to the same complex point as (x, y) at roll=0
          const i90 = (x * size + (size - 1 - y)) * 4;
          // 180 deg roll: pixel (size - 1 - x, size - 1 - y) maps to the same complex point as (x, y)
          const i180 = ((size - 1 - y) * size + (size - 1 - x)) * 4;

          const iter90 = g90[i90];
          const iter180 = g180[i180];

          const isEscaped = iter0 >= 0 && iter0 < maxIter;
          if (!isEscaped) {
            if (Math.abs(iter90 - iter0) > 1e-3 || Math.abs(iter180 - iter0) > 1e-3) {
              throw new Error(
                `[${mc.label}] Interior mismatch at (${x},${y}): base=${iter0}, 90=${iter90}, 180=${iter180}`,
              );
            }
            continue;
          }

          escapedChecked++;
          if (Math.abs(iter90 - iter0) > 1e-2) {
            throw new Error(
              `[${mc.label}] 90deg iter mismatch at (${x},${y}): ${iter90} vs ${iter0}`,
            );
          }
          if (Math.abs(iter180 - iter0) > 1e-2) {
            throw new Error(
              `[${mc.label}] 180deg iter mismatch at (${x},${y}): ${iter180} vs ${iter0}`,
            );
          }

          const deTol = Math.max(1e-4, Math.abs(de0) * 1e-3);
          if (Math.abs(g90[i90 + 1] - de0) > deTol) {
            throw new Error(
              `[${mc.label}] 90deg DE mismatch at (${x},${y}): ${g90[i90 + 1]} vs ${de0}`,
            );
          }
          if (Math.abs(g180[i180 + 1] - de0) > deTol) {
            throw new Error(
              `[${mc.label}] 180deg DE mismatch at (${x},${y}): ${g180[i180 + 1]} vs ${de0}`,
            );
          }

          // Normal rotated by -90deg: (ny0, -nx0)
          if (Math.abs(g90[i90 + 2] - ny0) > 1e-3 || Math.abs(g90[i90 + 3] - -nx0) > 1e-3) {
            throw new Error(
              `[${mc.label}] 90deg normal mismatch at (${x},${y}): got (${g90[i90 + 2]}, ${g90[i90 + 3]}), expected (${ny0}, ${-nx0})`,
            );
          }
          // Normal rotated by -180deg: (-nx0, -ny0)
          if (Math.abs(g180[i180 + 2] - -nx0) > 1e-3 || Math.abs(g180[i180 + 3] - -ny0) > 1e-3) {
            throw new Error(
              `[${mc.label}] 180deg normal mismatch at (${x},${y}): got (${g180[i180 + 2]}, ${g180[i180 + 3]}), expected (${-nx0}, ${-ny0})`,
            );
          }
        }
      }

      if (escapedChecked < 50) {
        throw new Error(`[${mc.label}] Expected >= 50 escaped pixels, got ${escapedChecked}`);
      }
    }
  },
});

Deno.test({
  name: 'CameraProjections: Exponential Map shallow f32 pixel accuracy, conformal DE, normals, and 2pi vertical wrap',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 48;
    const height = 32;
    const aspect = width / height;
    const cr = -0.745;
    const ci = 0.113;
    const scale = 0.05;
    const roll = 0.25;
    const maxIter = 200;

    const expBuf = await renderGBuffer(
      shared,
      width,
      height,
      makeBaseContext({
        cr,
        ci,
        zoom: scale,
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        effectiveMathMode: 0,
        roll,
        projectionMode: 'expmap',
      }),
    );

    // 1. Sampled pixel accuracy vs direct 1x1 planar evaluation at exact matching complex coordinates
    let verifiedEscaped = 0;
    for (let py = 2; py < height; py += 6) {
      for (let px = 4; px < width; px += 8) {
        const idx = (py * width + px) * 4;
        const iterExp = expBuf[idx];
        const deExp = expBuf[idx + 1];
        const nxExp = expBuf[idx + 2];
        const nyExp = expBuf[idx + 3];

        if (!(iterExp >= 0 && iterExp < maxIter)) continue;

        const uvX = ((px + 0.5) / width) * 2.0 - 1.0;
        const uvY = 1.0 - ((py + 0.5) / height) * 2.0;
        const uNat = uvX * Math.PI * aspect;
        const theta = uvY * Math.PI + roll;
        const r = scale * Math.exp(uNat);
        const cx = cr + r * Math.cos(theta);
        const cy = ci + r * Math.sin(theta);

        const refBuf = await renderGBuffer(
          shared,
          1,
          1,
          makeBaseContext({
            cr: cx,
            ci: cy,
            zoom: scale,
            computeMaxIter: maxIter,
            paletteMaxIter: maxIter,
            effectiveMathMode: 0,
            roll: 0,
            projectionMode: 'planar',
          }),
        );

        const iterRef = refBuf[0];
        const deRef = refBuf[1];
        const nxRef = refBuf[2];
        const nyRef = refBuf[3];

        if (Math.abs(iterExp - iterRef) > 0.05) {
          throw new Error(
            `[expmap-f32] iter mismatch at (${px},${py}): exp=${iterExp}, ref=${iterRef}`,
          );
        }

        const expectedDe = Math.min(1e6, Math.max(0, deRef / (Math.PI * Math.exp(uNat))));
        const deTol = Math.max(1e-3, expectedDe * 0.02);
        if (Math.abs(deExp - expectedDe) > deTol) {
          throw new Error(
            `[expmap-f32] DE mismatch at (${px},${py}): exp=${deExp}, expected=${expectedDe}`,
          );
        }

        const c = Math.cos(theta);
        const s = Math.sin(theta);
        const expectedNx = nxRef * c + nyRef * s;
        const expectedNy = -nxRef * s + nyRef * c;
        if (Math.abs(nxExp - expectedNx) > 0.02 || Math.abs(nyExp - expectedNy) > 0.02) {
          throw new Error(
            `[expmap-f32] normal mismatch at (${px},${py}): got (${nxExp},${nyExp}), expected (${expectedNx},${expectedNy})`,
          );
        }
        verifiedEscaped++;
      }
    }
    if (verifiedEscaped < 10) {
      throw new Error(
        `[expmap-f32] Expected >= 10 verified escaped pixels, got ${verifiedEscaped}`,
      );
    }

    // 2. 2*pi vertical wrap continuity: roll=PI shifts every row y to (y + height/2) % height of roll=0
    const expRoll0 = await renderGBuffer(
      shared,
      width,
      height,
      makeBaseContext({
        cr,
        ci,
        zoom: scale,
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        effectiveMathMode: 0,
        roll: 0,
        projectionMode: 'expmap',
      }),
    );
    const expRollPi = await renderGBuffer(
      shared,
      width,
      height,
      makeBaseContext({
        cr,
        ci,
        zoom: scale,
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        effectiveMathMode: 0,
        roll: Math.PI,
        projectionMode: 'expmap',
      }),
    );
    for (let y = 0; y < height; y++) {
      const yWrapped = (y + height / 2) % height;
      for (let x = 0; x < width; x++) {
        const iA = (y * width + x) * 4;
        const iB = (yWrapped * width + x) * 4;
        if (Math.abs(expRollPi[iA] - expRoll0[iB]) > 0.05) {
          throw new Error(
            `[expmap-wrap] row ${y} vs ${yWrapped} at x=${x}: iter ${expRollPi[iA]} vs ${expRoll0[iB]}`,
          );
        }
        if (expRoll0[iB] >= 0 && expRoll0[iB] < maxIter) {
          if (
            Math.abs(expRollPi[iA + 2] - expRoll0[iB + 2]) > 0.02 ||
            Math.abs(expRollPi[iA + 3] - expRoll0[iB + 3]) > 0.02
          ) {
            throw new Error(
              `[expmap-wrap] normal mismatch at (${x},${y}): (${expRollPi[iA + 2]},${expRollPi[iA + 3]}) vs (${expRoll0[iB + 2]},${expRoll0[iB + 3]})`,
            );
          }
        }
      }
    }
  },
});

Deno.test({
  name: 'CameraProjections: Exponential Map deep 1e-40 perturbation_exp accuracy, conformal DE, normals, and 2pi wrap',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 48;
    const height = 32;
    const aspect = width / height;
    const maxIter = 72;
    const zoomFe = floatExpFromPowerOf10(-40, 1.0);
    const roll = 0.35;

    // Misiurewicz pole (-2.0 + 0i) at 1e-40 with is_expmap=true (pole-locked ref_offset == (0,0))
    const { orbits, refOffsetX, refOffsetY } = buildDeepOrbits(
      '-2.0',
      '0.0',
      zoomFe,
      maxIter,
      aspect,
      true,
    );
    if (refOffsetX.mantissa !== 0 || refOffsetY.mantissa !== 0) {
      throw new Error(
        `Expected pole-locked refOffset (0, 0) in expmap, got (${refOffsetX.mantissa}, ${refOffsetY.mantissa})`,
      );
    }

    const expBuf = await renderGBuffer(
      shared,
      width,
      height,
      makeBaseContext({
        cr: 0,
        ci: 0,
        zoom: floatExpToNumber(zoomFe),
        zoomExp: zoomFe,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        effectiveMathMode: 2,
        roll,
        projectionMode: 'expmap',
      }),
      { orbits },
    );

    let verifiedEscaped = 0;
    let interiorCount = 0;
    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        if (expBuf[(py * width + px) * 4] >= maxIter) interiorCount++;
      }
    }

    // Compare sampled escaped pixels against 1x1 Planar perturbation_exp at the exact ComplexExp offset
    for (let py = 2; py < height; py += 6) {
      for (let px = 4; px < width; px += 8) {
        const idx = (py * width + px) * 4;
        const iterExp = expBuf[idx];
        const deExp = expBuf[idx + 1];
        const nxExp = expBuf[idx + 2];
        const nyExp = expBuf[idx + 3];

        if (!(iterExp >= 0 && iterExp < maxIter)) continue;

        const uvX = ((px + 0.5) / width) * 2.0 - 1.0;
        const uvY = 1.0 - ((py + 0.5) / height) * 2.0;
        const uNat = uvX * Math.PI * aspect;
        const theta = uvY * Math.PI + roll;
        const expU = Math.exp(uNat);
        const c = Math.cos(theta);
        const s = Math.sin(theta);

        const panX = floatExpMul(zoomFe, floatExpFromNumber(expU * c));
        const panY = floatExpMul(zoomFe, floatExpFromNumber(expU * s));

        const refBuf = await renderGBuffer(
          shared,
          1,
          1,
          makeBaseContext({
            cr: 0,
            ci: 0,
            zoom: floatExpToNumber(zoomFe),
            zoomExp: zoomFe,
            panOffsetX: panX,
            panOffsetY: panY,
            computeMaxIter: maxIter,
            paletteMaxIter: maxIter,
            effectiveMathMode: 2,
            roll: 0,
            projectionMode: 'planar',
          }),
          { orbits },
        );

        const iterRef = refBuf[0];
        const deRef = refBuf[1];
        const nxRef = refBuf[2];
        const nyRef = refBuf[3];

        if (Math.abs(iterExp - iterRef) > 0.05) {
          throw new Error(
            `[expmap-1e-40] iter mismatch at (${px},${py}): exp=${iterExp}, ref=${iterRef}`,
          );
        }

        const expectedDe = Math.min(1e6, Math.max(0, deRef / (Math.PI * expU)));
        const deTol = Math.max(1e-3, expectedDe * 0.02);
        if (Math.abs(deExp - expectedDe) > deTol) {
          throw new Error(
            `[expmap-1e-40] DE mismatch at (${px},${py}): exp=${deExp}, expected=${expectedDe}`,
          );
        }

        const expectedNx = nxRef * c + nyRef * s;
        const expectedNy = -nxRef * s + nyRef * c;
        if (Math.abs(nxExp - expectedNx) > 0.02 || Math.abs(nyExp - expectedNy) > 0.02) {
          throw new Error(
            `[expmap-1e-40] normal mismatch at (${px},${py}): got (${nxExp},${nyExp}), expected (${expectedNx},${expectedNy})`,
          );
        }
        verifiedEscaped++;
      }
    }

    if (verifiedEscaped < 8 || interiorCount === 0) {
      throw new Error(
        `[expmap-1e-40] Expected mixed escaping+interior (verifiedEscaped=${verifiedEscaped}, interior=${interiorCount})`,
      );
    }

    // 2*pi vertical wrap continuity at 1e-40: roll=PI shifts row y to (y + height/2) % height of roll=0
    const expRoll0 = await renderGBuffer(
      shared,
      width,
      height,
      makeBaseContext({
        cr: 0,
        ci: 0,
        zoom: floatExpToNumber(zoomFe),
        zoomExp: zoomFe,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        effectiveMathMode: 2,
        roll: 0,
        projectionMode: 'expmap',
      }),
      { orbits },
    );
    const expRollPi = await renderGBuffer(
      shared,
      width,
      height,
      makeBaseContext({
        cr: 0,
        ci: 0,
        zoom: floatExpToNumber(zoomFe),
        zoomExp: zoomFe,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        effectiveMathMode: 2,
        roll: Math.PI,
        projectionMode: 'expmap',
      }),
      { orbits },
    );
    for (let y = 0; y < height; y++) {
      const yWrapped = (y + height / 2) % height;
      for (let x = 0; x < width; x++) {
        const iA = (y * width + x) * 4;
        const iB = (yWrapped * width + x) * 4;
        if (Math.abs(expRollPi[iA] - expRoll0[iB]) > 0.05) {
          throw new Error(
            `[expmap-1e-40-wrap] row ${y} vs ${yWrapped} at x=${x}: iter ${expRollPi[iA]} vs ${expRoll0[iB]}`,
          );
        }
      }
    }
  },
});

Deno.test({
  name: 'CameraProjections: multi-slice checkpoint continuation produces zero double-transform for Roll and Exp Map',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 48;
    const height = 32;
    const aspect = width / height;
    const zoom40 = floatExpFromPowerOf10(-40, 1.0);
    const deep40 = buildDeepOrbits('-2.0', '0.0', zoom40, 160, aspect, true);

    const cases: Array<{
      label: string;
      context: Record<string, unknown>;
      orbits?: DeepZoomOrbitPayload;
    }> = [
      {
        label: 'planar-roll-f32',
        context: makeBaseContext({
          cr: -0.745,
          ci: 0.113,
          zoom: 0.08,
          computeMaxIter: 200,
          paletteMaxIter: 200,
          effectiveMathMode: 0,
          roll: 0.7,
          projectionMode: 'planar',
        }),
      },
      {
        label: 'expmap-f32',
        context: makeBaseContext({
          cr: -0.745,
          ci: 0.113,
          zoom: 0.05,
          computeMaxIter: 200,
          paletteMaxIter: 200,
          effectiveMathMode: 0,
          roll: 0.35,
          projectionMode: 'expmap',
        }),
      },
      {
        label: 'expmap-1e-40-perturbation-exp',
        context: makeBaseContext({
          cr: 0,
          ci: 0,
          zoom: floatExpToNumber(zoom40),
          zoomExp: zoom40,
          panOffsetX: floatExpNeg(deep40.refOffsetX),
          panOffsetY: floatExpNeg(deep40.refOffsetY),
          computeMaxIter: 160,
          paletteMaxIter: 160,
          effectiveMathMode: 2,
          roll: 0.35,
          projectionMode: 'expmap',
        }),
        orbits: deep40.orbits,
      },
    ];

    for (const c of cases) {
      const singleSlice = await renderGBuffer(shared, width, height, c.context, {
        orbits: c.orbits,
        stepLimit: c.context.computeMaxIter as number,
        maxSlices: 1,
      });
      const multiSlice = await renderGBuffer(shared, width, height, c.context, {
        orbits: c.orbits,
        stepLimit: 25,
        maxSlices: 16,
      });

      let escapedCount = 0;
      const maxIter = c.context.computeMaxIter as number;
      for (let i = 0; i < singleSlice.length; i += 4) {
        if (singleSlice[i] >= 0 && singleSlice[i] < maxIter) escapedCount++;
        for (let ch = 0; ch < 4; ch++) {
          if (Math.abs(singleSlice[i + ch] - multiSlice[i + ch]) > 1e-6) {
            const px = Math.floor(i / 4);
            throw new Error(
              `[${c.label}] Multi-slice mismatch at (${px % width},${Math.floor(px / width)}) ch ${ch}: single=${singleSlice[i + ch]} vs multi=${multiSlice[i + ch]}`,
            );
          }
        }
      }
      if (escapedCount < 20) {
        throw new Error(`[${c.label}] Expected >= 20 escaped pixels, got ${escapedCount}`);
      }
    }
  },
});

Deno.test({
  name: 'CameraProjections: OffscreenExporter tiled vs untiled bit-identity for Roll and Exponential Map',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 160;
    const height = 110;
    const theme = makeBaseTheme({
      coloringMode: 'iteration',
      surfaceMode: '3d-topography',
    });

    const cases: Array<{ label: string; context: Record<string, unknown> }> = [
      {
        label: 'planar-roll-0.7',
        context: makeBaseContext({
          computeMaxIter: 200,
          paletteMaxIter: 200,
          roll: 0.7,
          projectionMode: 'planar',
        }),
      },
      {
        label: 'expmap-roll-0.35',
        context: makeBaseContext({
          zoom: 0.05,
          computeMaxIter: 200,
          paletteMaxIter: 200,
          roll: 0.35,
          projectionMode: 'expmap',
        }),
      },
    ];

    for (const c of cases) {
      shared.device.pushErrorScope('validation');
      const untiled = await renderOffscreenTiled(
        shared.device,
        shared.shaders,
        width,
        height,
        c.context,
        theme,
        undefined,
        { samplesPerPixel: 4, maxTileSize: 512, stepLimitPerSlice: 80 },
      );
      const tiled = await renderOffscreenTiled(
        shared.device,
        shared.shaders,
        width,
        height,
        c.context,
        theme,
        undefined,
        { samplesPerPixel: 4, maxTileSize: 64, stepLimitPerSlice: 80 },
      );
      const err = await shared.device.popErrorScope();
      if (err) {
        throw new Error(`[${c.label}] WebGPU validation error: ${err.message}`);
      }
      if (untiled.tilesRendered !== 1 || tiled.tilesRendered !== 6) {
        throw new Error(
          `[${c.label}] Expected 1 untiled and 6 tiled, got ${untiled.tilesRendered} and ${tiled.tilesRendered}`,
        );
      }
      assertPixelsIdentical(c.label, untiled.pixels, tiled.pixels, width);
    }
  },
});
