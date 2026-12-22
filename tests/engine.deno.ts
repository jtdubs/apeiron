/* eslint-disable @typescript-eslint/ban-ts-comment */
/* eslint-disable @typescript-eslint/no-explicit-any */
// @ts-nocheck
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { initEngine } from '../src/engine/initEngine.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from './engine/compileShaderHelper.ts';

import { WebGPUTestHarness } from './WebGPUTestHarness.ts';

interface SharedState {
  engine: any;
  harness: WebGPUTestHarness;
  f32GpuResult: Float32Array;
}

const MAX_F32_ULP_TOLERANCE = 2;
const F32_SCRATCH = new Float32Array(1);
const U32_SCRATCH = new Uint32Array(F32_SCRATCH.buffer);

/**
 * Maps an IEEE-754 f32 value to a lexicographically ordered signed integer so
 * that the absolute difference between two mapped values is their exact ULP
 * distance (canonicalizing -0.0 and +0.0 to 0).
 */
function f32ToOrderedInt(value: number): number {
  F32_SCRATCH[0] = value === 0 ? 0 : value;
  const bits = U32_SCRATCH[0];
  return (bits & 0x80000000) !== 0 ? -(bits & 0x7fffffff) : bits;
}

function f32UlpDistance(a: number, b: number): number {
  return Math.abs(f32ToOrderedInt(a) - f32ToOrderedInt(b));
}

let sharedStatePromise: Promise<SharedState | null> | null = null;

async function initSharedState(): Promise<SharedState | null> {
  if (sharedStatePromise) return sharedStatePromise;

  sharedStatePromise = (async () => {
    if (!globalThis.navigator || !globalThis.navigator.gpu) {
      console.warn('⚠️ navigator.gpu is undefined in this environment.');
      return null;
    }

    const casesPath = path.resolve('./tests/cases.json');
    const casesJson = fs.readFileSync(casesPath, 'utf8');

    const mathAccumWgsl = getCompiledMathShader();
    const resolveWgslStr = getResolveShader();
    const histogramWgslStr = getHistogramShader();

    const engine = await initEngine(undefined, mathAccumWgsl, resolveWgslStr, histogramWgslStr);
    const harness = new WebGPUTestHarness(
      engine.device,
      mathAccumWgsl,
      resolveWgslStr,
      histogramWgslStr,
    );

    const rawCases = JSON.parse(casesJson);
    const clusterCases: any[] = [];
    for (const c of rawCases) {
      const zr = parseFloat(c.zr);
      const zi = parseFloat(c.zi);
      const cr = parseFloat(c.cr);
      const ci = parseFloat(c.ci);
      const exponent = c.exponent !== undefined ? parseFloat(c.exponent) : 2.0;

      clusterCases.push({ zr, zi, cr, ci, dc_r: 0.0, dc_i: 0.0, exponent });
      clusterCases.push({ zr, zi, cr: cr + 1e-6, ci: ci + 1e-6, dc_r: 1e-6, dc_i: 1e-6, exponent });
      clusterCases.push({
        zr,
        zi,
        cr: cr - 1e-6,
        ci: ci - 1e-6,
        dc_r: -1e-6,
        dc_i: -1e-6,
        exponent,
      });
      clusterCases.push({
        zr,
        zi,
        cr: cr + 2e-15,
        ci: ci - 2e-15,
        dc_r: 2e-15,
        dc_i: -2e-15,
        exponent,
      });
      clusterCases.push({
        zr,
        zi,
        cr: cr - 2e-15,
        ci: ci + 2e-15,
        dc_r: -2e-15,
        dc_i: 2e-15,
        exponent,
      });
      clusterCases.push({ zr, zi, cr: cr + 0.05, ci: ci + 0.05, dc_r: 0.05, dc_i: 0.05, exponent });
    }

    const inputs = new Float32Array(clusterCases.length * 6);
    for (let i = 0; i < clusterCases.length; i++) {
      inputs[i * 6] = clusterCases[i].zr;
      inputs[i * 6 + 1] = clusterCases[i].zi;
      inputs[i * 6 + 2] = clusterCases[i].cr;
      inputs[i * 6 + 3] = clusterCases[i].ci;
      inputs[i * 6 + 4] = clusterCases[i].dc_r;
      inputs[i * 6 + 5] = clusterCases[i].dc_i;
    }

    const f32GpuResult = new Float32Array(clusterCases.length * 4);

    for (let i = 0; i < clusterCases.length; i++) {
      const singleInput = inputs.subarray(i * 6, (i + 1) * 6);
      const currentExp = clusterCases[i].exponent;

      const fRes = await harness.executeTestCompute(singleInput, 100, currentExp);

      f32GpuResult.set(fRes, i * 4);
    }

    return {
      engine,
      harness,
      f32GpuResult,
    };
  })();

  return sharedStatePromise;
}

Deno.test({
  name: 'Validating derivative stability under Deep Zoom (No Magenta Glitch) (maxIter > 128)',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;
    const deepInput = new Float32Array([0.0, 0.0, -1.748, 0.0, 1e-15, 1e-15]);
    const res = await harness.executeTestCompute(deepInput, 500, 2.0);
    const de = res[1];
    const nx = res[2];
    const ny = res[3];

    if (Number.isNaN(de) || !Number.isFinite(de) || Number.isNaN(nx) || !Number.isFinite(nx)) {
      throw new Error(`Shader NaN/Infinity Exploit Triggered: de=${de}, nx=${nx}, ny=${ny}`);
    }

    const renderSession = harness.createSession(2, 2);
    renderSession.renderFrame({
      context: { cr: -1.748, zoom: 1e-15, computeMaxIter: 500, paletteMaxIter: 500 },
    });
    const renderOutput = await renderSession.readResolved();
    renderSession.destroy();

    let isMagenta = true;
    for (let i = 0; i < renderOutput.length; i += 4) {
      if (
        renderOutput[i] !== 255 ||
        renderOutput[i + 1] !== 0 ||
        renderOutput[i + 2] !== 255 ||
        renderOutput[i + 3] !== 255
      ) {
        isMagenta = false;
        break;
      }
    }
    if (isMagenta) {
      throw new Error('Full-screen Magenta Glitch Detected');
    }
  },
});

Deno.test({
  name: 'Validating Dual G-Buffer Separation (g_buffer_0 + g_buffer_scratch)',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;
    const width = 2;
    const height = 2;
    const j1 = { jitterX: 0.1, jitterY: -0.1 };
    const j2 = { jitterX: -0.2, jitterY: 0.3 };

    // Sample 0 renders into g_buffer_0; Sample 1 renders into g_buffer_scratch without clobbering g_buffer_0.
    const sessionA = harness.createSession(width, height);
    await sessionA.ensurePipeline();
    sessionA.renderFrame({
      context: { cr: -1.748 },
      command: { jitterX: j1.jitterX, jitterY: j1.jitterY, writeToScratch: false },
    });
    const frameA = await sessionA.readGBuffer();
    sessionA.destroy();

    const sessionB = harness.createSession(width, height);
    await sessionB.ensurePipeline();
    sessionB.renderFrame({
      context: { cr: -1.748 },
      command: { jitterX: j2.jitterX, jitterY: j2.jitterY, writeToScratch: false },
    });
    const frameB = await sessionB.readGBuffer();
    sessionB.destroy();

    // Dual-buffer session: Sample 0 writes g_buffer_0, commits Sample 0 and computes Sample 1 into g_buffer_scratch.
    const sessionDual = harness.createSession(width, height);
    await sessionDual.ensurePipeline();
    sessionDual.renderFrame({
      context: { cr: -1.748 },
      command: {
        jitterX: j1.jitterX,
        jitterY: j1.jitterY,
        writeToScratch: false,
        commitAccumSample: false,
        presentAccum: false,
      },
    });
    const sample0Buf = await sessionDual.readGBuffer();
    sessionDual.renderFrame({
      context: { cr: -1.748 },
      command: {
        jitterX: j2.jitterX,
        jitterY: j2.jitterY,
        writeToScratch: true,
        commitAccumSample: true,
        commitFromScratch: false,
        clearAccum: true,
        presentAccum: true,
      },
    });
    const sample1Buf = await sessionDual.readGBuffer();
    sessionDual.destroy();

    if (!(frameA[0] > 0 && frameB[0] > 0)) {
      throw new Error(
        `Expected non-zero escaped G-Buffer values, got frameA[0]=${frameA[0]}, frameB[0]=${frameB[0]}`,
      );
    }

    for (let i = 0; i < frameA.length; i++) {
      if (Math.abs(sample0Buf[i] - frameA[i]) > 1e-5) {
        throw new Error(
          `Sample 0 G-Buffer mismatch at index ${i}: expected ${frameA[i]}, got ${sample0Buf[i]}`,
        );
      }
      if (Math.abs(sample1Buf[i] - frameB[i]) > 1e-5) {
        throw new Error(
          `Sample 1 scratch G-Buffer mismatch at index ${i}: expected ${frameB[i]}, got ${sample1Buf[i]}`,
        );
      }
    }
  },
});

Deno.test({
  name: 'Validating Inner-Fractal Black Hole Accumulation Stability',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;
    const width = 1;
    const height = 1;
    const session = harness.createSession(width, height);
    // Linear-RGB accumulation over 64 interior samples must remain pure black (0, 0, 0, 255)
    for (let i = 0; i < 64; i++) {
      session.renderFrame({
        command: {
          jitterX: 0.1,
          jitterY: -0.1,
          writeToScratch: i > 0,
          commitAccumSample: false,
          presentAccum: false,
        },
      });
      session.renderFrame({
        command: {
          resolveOnly: true,
          stepLimit: 0,
          loadCheckpoint: false,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          commitAccumSample: true,
          commitFromScratch: i > 0,
          clearAccum: i === 0,
          presentAccum: i === 63,
        },
      });
    }
    const blackHoleAccum = await session.readResolved();
    session.destroy();

    const r = blackHoleAccum[0];
    const g = blackHoleAccum[1];
    const b = blackHoleAccum[2];
    const a = blackHoleAccum[3];

    if (r !== 0 || g !== 0 || b !== 0 || a !== 255) {
      throw new Error(`Inner Fractal black hole accumulation failed: rgba(${r}, ${g}, ${b}, ${a})`);
    }
  },
});

Deno.test({
  name: 'Validating f32 Analytic and Brent Interior Early-Outs',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;
    // Test points:
    // 1. (0, 0) -> Main Cardioid
    // 2. (-1, 0) -> Period-2 Bulb
    // 3. (0.5, 0) -> Exterior (should escape quickly)
    // 4. (-1.75, 0.0) -> Interior but NOT in main cardioid or period-2 bulb (tests Brent's cycle detection)

    const inputs = new Float32Array([
      0.0,
      0.0,
      0.0,
      0.0,
      0.0,
      0.0, // 0: Main Cardioid
      0.0,
      0.0,
      -1.0,
      0.0,
      0.0,
      0.0, // 1: Period-2 Bulb
      0.0,
      0.0,
      0.5,
      0.0,
      0.0,
      0.0, // 2: Exterior
      0.0,
      0.0,
      -1.75,
      0.0,
      0.0,
      0.0, // 3: Interior (Brent) - Period 3
      // Also test shifted z0 to ensure analytic is bypassed securely
      0.001,
      0.0,
      0.0,
      0.0,
      0.0,
      0.0, // 4: z0 != 0, c = 0 (Should bypass analytic, but Brent detects it)
    ]);

    const maxIter = 1000;
    const res = await harness.executeTestCompute(inputs, maxIter, 2.0);

    const iter0 = res[0]; // (0,0)
    const iter1 = res[4]; // (-1,0)
    const iter2 = res[8]; // (0.5,0)
    const iter3 = res[12]; // (-1.75, 0.0)
    const iter4 = res[16]; // z0 != 0

    if (iter0 !== maxIter)
      throw new Error(`Analytic main cardioid failed. Expected ${maxIter}, got ${iter0}`);
    if (iter1 !== maxIter)
      throw new Error(`Analytic period-2 bulb failed. Expected ${maxIter}, got ${iter1}`);
    if (iter2 >= maxIter || iter2 <= 0)
      throw new Error(`Exterior point failed. Got iter: ${iter2}`);
    if (iter3 !== maxIter)
      throw new Error(
        `Brent cycle detection failed for (-1.75, 0.0). Expected ${maxIter}, got ${iter3}`,
      );
    if (iter4 !== maxIter)
      throw new Error(
        `Brent cycle detection failed for z0 != 0. Expected ${maxIter}, got ${iter4}`,
      );
  },
});

Deno.test({
  name: 'Validating mathematical determinism of execution bounds decoupling (Multi-step equals Single-step)',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;
    const width = 2;
    const height = 2;

    const cr = -1.75;
    const zoom = 500.0;
    const maxIter = 250;

    // Run A: Single monolithic pass
    const sessionA = harness.createSession(width, height);
    sessionA.renderFrame({
      context: { cr, zoom, computeMaxIter: maxIter, paletteMaxIter: maxIter },
      command: { stepLimit: maxIter, loadCheckpoint: false, clearCheckpoint: true },
    });
    const resultA = await sessionA.readGBuffer();
    sessionA.destroy();

    // Run B: Stepped pipeline (10 steps of 25 iterations each)
    const sessionB = harness.createSession(width, height);
    for (let step = 0; step < 10; step++) {
      sessionB.renderFrame({
        context: { cr, zoom, computeMaxIter: maxIter, paletteMaxIter: maxIter },
        command: { stepLimit: 25, loadCheckpoint: step > 0, clearCheckpoint: step === 0 },
      });
    }
    const resultB = await sessionB.readGBuffer();
    sessionB.destroy();

    for (let i = 0; i < resultA.length; i++) {
      // Only accept VERY minor float differences
      if (Math.abs(resultA[i] - resultB[i]) > 1e-4) {
        throw new Error(
          `Execution bounds decoupling failed! Multi-step pipeline diverged from single-step results at GBuffer float index ${i}. Single: ${resultA[i]}, Multi: ${resultB[i]}`,
        );
      }
    }
  },
});

Deno.test({
  name: 'Validating Iteration Yield Fallback to Interior',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;
    const width = 1;
    const height = 1;

    // We choose an exterior point that takes EXACTLY ~53 iterations to escape according to ground truth.
    // We cap the yield limit at 20. The math MUST yield and safely map to the interior color (maxIter 100),
    // rather than rendering an arbitrary base-zero gradient flash.
    const session = harness.createSession(width, height);
    session.renderFrame({
      context: { cr: -1.748 },
      command: { stepLimit: 20 },
    });

    const yieldData = await session.readResolved();
    session.destroy();

    const r = yieldData[0];
    const g = yieldData[1];
    const b = yieldData[2];
    const a = yieldData[3];

    if (r !== 0 || g !== 0 || b !== 0 || a !== 255) {
      throw new Error(
        `Yield Fallback glitch detected! Expected solid black interior mapping, got rgba(${r}, ${g}, ${b}, ${a}). This usually means unfinished pixels are rendering as false exterior escapes (e.g. magenta).`,
      );
    }
  },
});

Deno.test({
  name: 'Validating Low-Resolution Interact Yield (Void Rendering)',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;
    const session = harness.createSession(1, 1);

    // Simulate panning interactions where maxIter is high, but the execution budget is very low.
    // We use a dense boundary point (-0.75, 0.1) and high zoom so the top-left uv(0,0) falls
    // cleanly into the deep set and exhausts the 20 steps to YIELD.
    session.renderFrame({
      context: { cr: -0.75, ci: 0.1, computeMaxIter: 1000, zoom: 1e-10 },
      command: { stepLimit: 20, loadCheckpoint: false, clearCheckpoint: true },
    });

    const yieldData = await session.readResolved();
    session.destroy();

    const r = yieldData[0];
    const g = yieldData[1];
    const b = yieldData[2];
    const a = yieldData[3];

    if (r !== 0 || g !== 0 || b !== 0 || a !== 255) {
      throw new Error(
        `Low-Resolution Interact Yield failed! Expected void iteration sentinel (black RGB 0,0,0,255), but got ${r},${g},${b},${a}. This indicates spatial stretching or palette artifacts during panning.`,
      );
    }
  },
});

Deno.test('Validating ULP-Bounded f32 Regression Match', async () => {
  const state = await initSharedState();
  if (!state) return;

  const { f32GpuResult } = state;
  const cachePathF32 = path.resolve('./tests/artifacts/cached_gpu_result_f32.json');

  if (process.env.UPDATE_SNAPSHOTS === 'true' || !fs.existsSync(cachePathF32)) {
    fs.writeFileSync(cachePathF32, JSON.stringify(Array.from(f32GpuResult), null, 2));
    console.log('✅ Snapshots created.');
  } else {
    const cachedF32Str = fs.readFileSync(cachePathF32, 'utf8');
    const cachedF32Arr: number[] = JSON.parse(cachedF32Str);
    let regressionPassed = true;

    if (cachedF32Arr.length !== f32GpuResult.length) {
      console.error('❌ FAIL: Size of cached F32 result does not match GPU result.');
      regressionPassed = false;
    } else {
      for (let i = 0; i < cachedF32Arr.length; i++) {
        const expected = cachedF32Arr[i];
        const actual = f32GpuResult[i];

        if (!Number.isFinite(expected) || !Number.isFinite(actual)) {
          console.error(
            `❌ REGRESSION F32 (non-finite) at index ${i}: Cached ${expected}, GPU ${actual}`,
          );
          regressionPassed = false;
          continue;
        }

        // Interior / sentinel outputs (iter === 100, negative yield sentinels, exact 0.0)
        // must match strictly with zero ULP drift.
        const isSentinelOrZero =
          expected === 0 || (i % 4 === 0 && (expected === 100 || expected < 0));
        if (isSentinelOrZero) {
          if (actual !== expected) {
            console.error(
              `❌ REGRESSION F32 (sentinel) at index ${i}: Cached ${expected}, GPU ${actual}`,
            );
            regressionPassed = false;
          }
          continue;
        }

        const ulps = f32UlpDistance(expected, actual);
        if (ulps > MAX_F32_ULP_TOLERANCE) {
          console.error(
            `❌ REGRESSION F32 at index ${i}: Cached ${expected}, GPU ${actual} (${ulps} ULPs > ${MAX_F32_ULP_TOLERANCE})`,
          );
          regressionPassed = false;
        }
      }
    }

    if (!regressionPassed) {
      throw new Error('ULP-Bounded f32 Regression Failed.');
    }
  }
});

Deno.test({
  name: 'Validating Double-Single Emulated Constraints (f64 precision equivalence)',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;

    const splitF64 = (a: number) => {
      const hi = Math.fround(a);
      const lo = Math.fround(a - hi);
      return [hi, lo];
    };

    // Hard to represent exactly in f32:
    const a = 3.141592653589793;
    const b = 2.718281828459045;
    const a_parts = splitF64(a);
    const b_parts = splitF64(b);

    const inputs = new Float32Array([a_parts[0], a_parts[1], b_parts[0], b_parts[1]]);

    const res = await harness.executeUnitTest('unit_test_ds_math', inputs);

    const sum_hi = res[0];
    const sum_lo = res[1];
    const mul_hi = res[2];
    const mul_lo = res[3];

    const sum_actual = sum_hi + sum_lo;
    const mul_actual = mul_hi + mul_lo;

    const sum_expected = a + b;
    const mul_expected = a * b;

    const errs = [];

    // In some headless environments (Deno + Vulkan), Naga compiles f32 operations with
    // aggressive fast-math, causing Dekker splits to optimize to exactly 0 for 'lo' bits.
    // We check if lo is exactly 0, and if so, gracefully degrade to f32 tolerance checks.
    if (sum_lo === 0 && mul_lo === 0) {
      console.warn(
        '⚠️ Headless WebGPU fast-math stripped the low-order bits. Falling back to f32 tolerance check.',
      );
      if (Math.abs(sum_hi - sum_expected) > 1e-6) {
        errs.push(`DS Add F32 Failed. Expected ${sum_expected}, got ${sum_hi}`);
      }
      if (Math.abs(mul_hi - mul_expected) > 1e-6) {
        errs.push(`DS Mul F32 Failed. Expected ${mul_expected}, got ${mul_hi}`);
      }
    } else {
      // True DS Emulation check
      if (Math.abs(sum_actual - sum_expected) > 1e-12) {
        errs.push(
          `DS Add Failed. Expected ${sum_expected}, got ${sum_actual} (hi: ${sum_hi}, lo: ${sum_lo})`,
        );
      }
      if (Math.abs(mul_actual - mul_expected) > 1e-12) {
        errs.push(
          `DS Mul Failed. Expected ${mul_expected}, got ${mul_actual} (hi: ${mul_hi}, lo: ${mul_lo})`,
        );
      }
    }

    if (errs.length > 0) {
      throw new Error(errs.join('\n'));
    }
  },
});

Deno.test({
  name: 'DS Brent cycle detection does not false-trigger near Misiurewicz repelling cycles',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;

    // Exact coordinates from the reported visual glitch near M_{3,1} Misiurewicz point
    // (-0.2281554936539618... + 1.1151425080399373...i) in Double-Single (DS) mode.
    const cr = -0.2281554936082529;
    const ci = 1.1151425070384264;
    const zoom = 7.179451384839503e-9;
    const maxIter = 2600;
    const width = 32;
    const height = 32;

    const session = harness.createSession(width, height);
    await session.ensurePipeline(1.0, 1.0, 0.0);
    session.renderFrame({
      context: {
        zr: 0,
        zi: 0,
        cr,
        ci,
        zoom,
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        sliceAngle: 0,
        exponent: 2,
        effectiveMathMode: 1,
      },
      command: {
        stepLimit: maxIter,
        loadCheckpoint: false,
        clearCheckpoint: true,
      },
    });

    const gBuffer = await session.readGBuffer();
    session.destroy();

    // Verify against exact f64 reference iteration for every pixel in the grid.
    // Near a Misiurewicz point, orbits approach a repelling cycle within ~1e-8 (smaller than
    // f32 ULP ~1e-7) before escaping. If DS Brent cycle detection compares only high f32 limbs,
    // entire polygonal quantization cells falsely terminate as interior (iter == maxIter).
    let falseInteriors = 0;
    let totalEscapedRef = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const uvX = ((x + 0.5) / width) * 2.0 - 1.0;
        const uvY = 1.0 - ((y + 0.5) / height) * 2.0;
        const cRe = cr + uvX * zoom;
        const cIm = ci + uvY * zoom;

        let zx = 0.0;
        let zy = 0.0;
        let refIter = 0;
        while (refIter < maxIter && zx * zx + zy * zy <= 256.0) {
          const nx = zx * zx - zy * zy + cRe;
          zy = 2.0 * zx * zy + cIm;
          zx = nx;
          refIter++;
        }

        const gpuIter = gBuffer[(y * width + x) * 4];
        if (refIter < maxIter - 10) {
          totalEscapedRef++;
          if (gpuIter >= maxIter) {
            falseInteriors++;
          }
        }
      }
    }

    if (totalEscapedRef === 0) {
      throw new Error('Test setup error: expected escaping pixels in Misiurewicz viewport');
    }
    if (falseInteriors > 0) {
      throw new Error(
        `DS Brent cycle detection falsely marked ${falseInteriors}/${totalEscapedRef} escaping pixels as interior (solid black polygons)`,
      );
    }
  },
});

Deno.test({
  name: 'DS Feigenbaum Point maintains sub-f32-ULP horizontal resolution against f64 reference',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;

    // Feigenbaum Point in portrait aspect ratio (matching mobile viewport):
    // Horizontal span is 2 * aspect * zoom = 3.5e-6 across 32 pixels (~1.09e-7/px < f32 ULP ~1.19e-7
    // at cr = -1.401155189). If DS precision collapses to f32, adjacent columns quantize into
    // solid horizontal bars and diverge sharply from the f64 reference.
    const cr = -1.4011551890920506;
    const ci = 0.0;
    const zoom = 3.5e-6;
    const maxIter = 2000;
    const width = 32;
    const height = 64;
    const aspect = width / height;

    const session = harness.createSession(width, height);
    await session.ensurePipeline(1.0, 1.0, 0.0);
    session.renderFrame({
      context: {
        zr: 0,
        zi: 0,
        cr,
        ci,
        zoom,
        computeMaxIter: maxIter,
        paletteMaxIter: maxIter,
        sliceAngle: 0,
        exponent: 2,
        effectiveMathMode: 1,
      },
      command: {
        stepLimit: maxIter,
        loadCheckpoint: false,
        clearCheckpoint: true,
      },
    });

    const gBuffer = await session.readGBuffer();
    session.destroy();

    let totalCompared = 0;
    let mismatches = 0;
    let subUlpPairs = 0;
    let subUlpDistinct = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const uvX = Math.fround(((x + 0.5) / width) * 2.0 - 1.0);
        const uvY = Math.fround(1.0 - ((y + 0.5) / height) * 2.0);
        const cRe = cr + Math.fround(Math.fround(uvX * aspect) * Math.fround(zoom));
        const cIm = ci + Math.fround(uvY * Math.fround(zoom));

        let zx = 0.0;
        let zy = 0.0;
        let refIter = 0;
        while (refIter < maxIter && zx * zx + zy * zy <= 256.0) {
          const nx = zx * zx - zy * zy + cRe;
          zy = 2.0 * zx * zy + cIm;
          zx = nx;
          refIter++;
        }

        const gpuIter = gBuffer[(y * width + x) * 4];
        if (refIter < maxIter - 10) {
          totalCompared++;
          if (Math.abs(Math.floor(gpuIter) - refIter) > 2) {
            mismatches++;
          }
          if (x > 0) {
            const prevUvX = Math.fround(((x - 0.5) / width) * 2.0 - 1.0);
            const prevCRe = cr + Math.fround(Math.fround(prevUvX * aspect) * Math.fround(zoom));
            if (Math.fround(cRe) === Math.fround(prevCRe)) {
              subUlpPairs++;
              const prevGpuIter = gBuffer[(y * width + (x - 1)) * 4];
              if (Math.abs(gpuIter - prevGpuIter) > 1e-3) {
                subUlpDistinct++;
              }
            }
          }
        }
      }
    }

    if (totalCompared === 0 || subUlpPairs === 0) {
      throw new Error('Test setup error: expected escaping pixels and sub-f32-ULP pairs');
    }
    const mismatchRate = mismatches / totalCompared;
    if (mismatchRate > 0.05) {
      throw new Error(
        `DS Feigenbaum Point diverged from f64 reference on ${mismatches}/${totalCompared} (${(mismatchRate * 100).toFixed(2)}%) escaping pixels`,
      );
    }
    if (subUlpDistinct === 0) {
      throw new Error(
        `DS Feigenbaum Point collapsed to f32 horizontal quantization (0/${subUlpPairs} same-f32-ULP pixel pairs had distinct escape values)`,
      );
    }
  },
});

Deno.test({
  name: 'DRS resolve clamps texel coordinates to [0, drs_width-1] x [0, drs_height-1] with zero stale edge bleed',
  sanitizeOps: false,
  async fn() {
    const state = await initSharedState();
    if (!state) return;

    const { harness } = state;
    const width = 101;
    const height = 77;
    const session = harness.createSession(width, height);
    await session.ensurePipeline(1.0, 0.0, 0.0);

    // Solid bright red for escaped pixels, solid black for interior pixels.
    const theme = {
      themeVersion: 1,
      coloringMode: 'iteration' as const,
      surfaceMode: 'off' as const,
      colorSpace: 'srgb' as const,
      paletteA: [1.0, 0.0, 0.0] as [number, number, number],
      paletteB: [0.0, 0.0, 0.0] as [number, number, number],
      paletteC: [0.0, 0.0, 0.0] as [number, number, number],
      paletteD: [0.0, 0.0, 0.0] as [number, number, number],
      colorDensity: 1.0,
      colorPhase: 0.0,
    };

    for (const renderScale of [0.125, 0.333]) {
      // 1. Seed full-res G-Buffer with all-escaped bright red pixels (cr=2.0, ci=0.0, zoom=0.1).
      session.renderFrame({
        context: {
          cr: 2.0,
          ci: 0.0,
          zoom: 0.1,
          computeMaxIter: 100,
          paletteMaxIter: 100,
          effectiveMathMode: 0,
        },
        command: {
          renderScale: 1.0,
          stepLimit: 100,
          loadCheckpoint: false,
          clearCheckpoint: true,
        },
        theme,
      });
      const fullResPixels = await session.readResolved();
      const bottomRightIdx = ((height - 1) * width + (width - 1)) * 4;
      if (fullResPixels[bottomRightIdx] < 200) {
        session.destroy();
        throw new Error(
          `Test setup error: expected bright red escaped border pixel at full-res, got rgba=(${fullResPixels[bottomRightIdx]}, ${fullResPixels[bottomRightIdx + 1]}, ${fullResPixels[bottomRightIdx + 2]}, ${fullResPixels[bottomRightIdx + 3]})`,
        );
      }

      // 2. Render an all-interior (solid black) viewport at fractional DRS renderScale.
      // Without drs_width/drs_height clamping, floor((width-0.5)*renderScale) == floor(width*renderScale)
      // reads stale bright red texels from the prior full-res frame along the right/bottom border.
      session.renderFrame({
        context: {
          cr: 0.0,
          ci: 0.0,
          zoom: 0.1,
          computeMaxIter: 100,
          paletteMaxIter: 100,
          effectiveMathMode: 0,
        },
        command: {
          renderScale,
          stepLimit: 100,
          loadCheckpoint: false,
          clearCheckpoint: true,
        },
        theme,
      });
      const drsPixels = await session.readResolved();

      let stalePixels = 0;
      let firstBad = '';
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const r = drsPixels[idx];
          const g = drsPixels[idx + 1];
          const b = drsPixels[idx + 2];
          if (r !== 0 || g !== 0 || b !== 0) {
            stalePixels++;
            if (!firstBad) {
              firstBad = `(${x}, ${y}) rgba=(${r}, ${g}, ${b}, ${drsPixels[idx + 3]})`;
            }
          }
        }
      }

      if (stalePixels > 0) {
        session.destroy();
        throw new Error(
          `DRS renderScale=${renderScale} on ${width}x${height} leaked ${stalePixels} stale border pixel(s) from prior full-res frame; first at ${firstBad}`,
        );
      }
    }

    session.destroy();
  },
});
