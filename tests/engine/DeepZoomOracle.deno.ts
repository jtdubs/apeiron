/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import path from 'node:path';
import initWasm, {
  compute_deep_zoom_payload,
  evaluate_grid_oracle_wasm,
  find_minibrot_nucleus_wasm,
} from '../../src/engine/math-workers/wasm/rust_math.js';
import { initEngine } from '../../src/engine/initEngine.ts';
import { PassManager } from '../../src/engine/PassManager.ts';
import { resolveEffectiveMathMode } from '../../src/engine/mathTier.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from './compileShaderHelper.ts';
import { floatExpFromPowerOf10, floatExpNeg, floatExpToNumber } from '../../src/util/floatExp.ts';

let sharedPromise: Promise<{
  device: GPUDevice;
  mathShader: string;
  resolveShader: string;
  histogramShader: string;
}> | null = null;

function getShared() {
  if (!sharedPromise) {
    sharedPromise = (async () => {
      const wasmPath = path.resolve('./src/engine/math-workers/wasm/rust_math_bg.wasm');
      const wasmBytes = await Deno.readFile(wasmPath);
      await initWasm({ module_or_path: wasmBytes });

      const mathShader = getCompiledMathShader();
      const resolveShader = getResolveShader();
      const histogramShader = getHistogramShader();
      const engine = await initEngine(undefined, mathShader, resolveShader, histogramShader);
      return { device: engine.device, mathShader, resolveShader, histogramShader };
    })();
  }
  return sharedPromise;
}

/**
 * Reads back the raw rgba32float G-Buffer texture from a PassManager.
 */
async function readGBufferRGBA32F(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Float32Array> {
  const bytesPerPixel = 16; // rgba32float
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

/**
 * Runs a real WebGPU ComplexExp perturbation render and compares every pixel's
 * smooth iteration, escape status, and DE/normal finiteness against the Layer 1
 * Rust arbitrary-precision oracle.
 */
async function assertGpuMatchesOracle(
  label: string,
  opts: {
    zr: string;
    zi: string;
    cr: string;
    ci: string;
    zoomExp10: number;
    zoomCoeff?: number;
    isJulia: boolean;
    width: number;
    height: number;
    maxIter: number;
    mathMode?: number;
    requireMixedEscape?: boolean;
    requireOffsetRef?: boolean;
    requirePeriodic?: boolean;
    requireNonZeroTrap?: boolean;
    requireCycleBla?: boolean;
  },
) {
  const { device, mathShader, resolveShader, histogramShader } = await getShared();
  const {
    zr,
    zi,
    cr,
    ci,
    zoomExp10,
    zoomCoeff = 1.0,
    isJulia,
    width,
    height,
    maxIter,
    mathMode = 2,
    requireMixedEscape,
    requireOffsetRef,
    requirePeriodic,
    requireNonZeroTrap,
    requireCycleBla,
  } = opts;

  const zoomFe = floatExpFromPowerOf10(zoomExp10, zoomCoeff);
  const aspect = width / height;

  // 1) Layer 1 Rust arbitrary-precision oracle
  const oracleFlat = evaluate_grid_oracle_wasm(
    zr,
    zi,
    cr,
    ci,
    zoomFe.mantissa,
    zoomFe.exp,
    isJulia,
    width,
    height,
    maxIter,
  );

  // 2) Rust single-reference orbit (+ critical orbit for Julia)
  const payload = compute_deep_zoom_payload(
    cr,
    ci,
    zr,
    zi,
    zoomFe.mantissa,
    zoomFe.exp,
    maxIter,
    isJulia,
    aspect,
    false,
  );

  const primaryOrbit = payload.primary_orbit;
  const primaryLen = payload.primary_len;
  const primaryBla = payload.primary_bla;
  const primaryBlaOffsets = payload.primary_bla_offsets;
  const criticalOrbit = payload.critical_orbit;
  const criticalLen = payload.critical_len;
  const criticalBla = payload.critical_bla;
  const criticalBlaOffsets = payload.critical_bla_offsets;
  const primaryCycleStart = payload.primary_cycle_start;
  const primaryCyclePeriod = payload.primary_cycle_period;
  const primaryTrapRSqM = payload.primary_trap_r_sq_m;
  const primaryTrapRSqExp = payload.primary_trap_r_sq_exp;
  const primaryTrapDcSqM = payload.primary_trap_dc_sq_m;
  const primaryTrapDcSqExp = payload.primary_trap_dc_sq_exp;
  const criticalCycleStart = payload.critical_cycle_start;
  const criticalCyclePeriod = payload.critical_cycle_period;
  const primaryCycleBlaOffset = payload.primary_cycle_bla_offset;
  const primaryCycleBlaLevels = payload.primary_cycle_bla_levels;
  const criticalCycleBlaOffset = payload.critical_cycle_bla_offset;
  const criticalCycleBlaLevels = payload.critical_cycle_bla_levels;
  const blaMaxDcM = payload.bla_max_dc_m;
  const blaMaxDcExp = payload.bla_max_dc_exp;
  const refOffsetX = { mantissa: payload.ref_offset_x_m, exp: payload.ref_offset_x_exp };
  const refOffsetY = { mantissa: payload.ref_offset_y_m, exp: payload.ref_offset_y_exp };
  const refEscaped = payload.escaped;
  payload.free();

  if (requirePeriodic) {
    if (primaryCyclePeriod === 0) {
      throw new Error(
        `[${label}] Expected periodic reference orbit (primaryCyclePeriod > 0), got 0`,
      );
    }
    if (primaryLen >= maxIter) {
      throw new Error(
        `[${label}] Expected early periodic orbit halting (primaryLen < maxIter), got ${primaryLen} >= ${maxIter}`,
      );
    }
  }
  if (requireNonZeroTrap) {
    if (!(primaryTrapRSqM > 0)) {
      throw new Error(
        `[${label}] Expected non-zero interior trap (primaryTrapRSqM > 0), got ${primaryTrapRSqM}`,
      );
    }
  }
  if (requireCycleBla) {
    if (primaryCycleBlaLevels === 0) {
      throw new Error(`[${label}] Expected non-zero periodic cycle-doubling BLA levels, got 0`);
    }
  }

  if (requireOffsetRef) {
    if (refOffsetX.mantissa === 0 && refOffsetY.mantissa === 0) {
      throw new Error(
        `[${label}] Expected smart reference selection to pick an offset reference, but refOffset == (0, 0)`,
      );
    }
    if (refEscaped) {
      throw new Error(
        `[${label}] Expected smart reference selection to find a non-escaping reference`,
      );
    }
  }

  // 3) Real PassManager renders using math_compute_mode == 2 (ComplexExp perturbation):
  //    Pass A: BLA OFF, Pass B: BLA ON — verify both against Oracle and against each other!
  const pm = new PassManager(
    device,
    width,
    height,
    'bgra8unorm',
    mathShader,
    resolveShader,
    histogramShader,
  );

  // Wait for async pipeline compilation of (exp=1, mode=2, col=0)
  const dummyTarget = device.createTexture({
    size: [width, height],
    format: 'bgra8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  const desc = {
    context: {
      zr: 0,
      zi: 0,
      cr: 0,
      ci: 0,
      zoom: floatExpToNumber(zoomFe),
      zoomExp: zoomFe,
      panOffsetX: floatExpNeg(refOffsetX),
      panOffsetY: floatExpNeg(refOffsetY),
      computeMaxIter: maxIter,
      paletteMaxIter: maxIter,
      sliceAngle: isJulia ? Math.PI / 2 : 0,
      exponent: 2.0,
      effectiveMathMode: mathMode,
      skipIter: 0,
      debugViewMode: 0,
    },
    command: {
      renderScale: 1.0,
      stepLimit: maxIter,
      loadCheckpoint: false,
      clearCheckpoint: true,
      jitterX: 0.0,
      jitterY: 0.0,
    },
    theme: {
      themeVersion: 1,
      paletteA: [0.5, 0.5, 0.5],
      paletteB: [0.5, 0.5, 0.5],
      paletteC: [1.0, 1.0, 1.0],
      paletteD: [0.0, 0.33, 0.67],
      renderMode: 'auto',
      coloringMode: 'iteration',
      surfaceMode: 'off',
      glowFalloff: 20,
      glowScatter: 1,
      contourFrequency: 10,
      contourThickness: 1,
      colorDensity: 1,
      colorPhase: 0,
      lightAzimuth: 45,
      lightElevation: 45,
      diffuse: 1,
      shininess: 32,
      heightScale: 1,
      ambient: 0.2,
    },
  };

  device.pushErrorScope('validation');
  await pm.ensurePipeline(1, mathMode, 0);

  // Pass A: BLA & interior trap OFF (cycle-wrapping metadata preserved so truncated periodic orbits wrap)
  pm.setDeepZoomOrbits({
    primaryOrbit,
    primaryLen,
    criticalOrbit,
    criticalLen,
    primaryCycleStart,
    primaryCyclePeriod,
    criticalCycleStart,
    criticalCyclePeriod,
  });
  pm.render(dummyTarget.createView(), width, height, desc);
  await device.queue.onSubmittedWorkDone();
  const gpuNoBla = await readGBufferRGBA32F(device, pm.getActiveGBuffer()!, width, height);

  // Pass B: BLA & interior trap ON
  pm.setDeepZoomOrbits({
    primaryOrbit,
    primaryLen,
    criticalOrbit,
    criticalLen,
    primaryBla,
    primaryBlaOffsets,
    criticalBla,
    criticalBlaOffsets,
    primaryCycleStart,
    primaryCyclePeriod,
    primaryTrapRSqM,
    primaryTrapRSqExp,
    primaryTrapDcSqM,
    primaryTrapDcSqExp,
    criticalCycleStart,
    criticalCyclePeriod,
    primaryCycleBlaOffset,
    primaryCycleBlaLevels,
    criticalCycleBlaOffset,
    criticalCycleBlaLevels,
    blaMaxDcM,
    blaMaxDcExp,
  });
  pm.render(dummyTarget.createView(), width, height, desc);
  await device.queue.onSubmittedWorkDone();
  const gpuBla = await readGBufferRGBA32F(device, pm.getActiveGBuffer()!, width, height);

  const valErr = await device.popErrorScope();
  if (valErr) {
    throw new Error(`[${label}] WebGPU validation error: ${valErr.message}`);
  }
  dummyTarget.destroy();

  // 4) Pixel-for-pixel assertions: Oracle vs BLA-off, Oracle vs BLA-on, and BLA-off vs BLA-on
  let worstOracleDiff = 0;
  let worstBlaDiff = 0;
  let worstCoord = '';
  let escapedCount = 0;
  let boundedCount = 0;

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const i = py * width + px;
      const oracleIter = oracleFlat[i * 3];
      const oracleEscaped = oracleFlat[i * 3 + 1] > 0.5;
      const oracleSmooth = oracleFlat[i * 3 + 2];
      if (oracleEscaped) escapedCount++;
      else boundedCount++;

      for (const [tag, pixels] of [
        ['BLA-off', gpuNoBla],
        ['BLA-on', gpuBla],
      ] as const) {
        const gpuSmooth = pixels[i * 4];
        const gpuDe = pixels[i * 4 + 1];
        const gpuNx = pixels[i * 4 + 2];
        const gpuNy = pixels[i * 4 + 3];

        if (
          !Number.isFinite(gpuSmooth) ||
          !Number.isFinite(gpuDe) ||
          !Number.isFinite(gpuNx) ||
          !Number.isFinite(gpuNy)
        ) {
          throw new Error(
            `[${label} ${tag}] Non-finite GPU output at (${px},${py}): smooth=${gpuSmooth}, de=${gpuDe}, n=(${gpuNx},${gpuNy})`,
          );
        }

        const gpuEscaped = gpuSmooth < maxIter - 0.001;
        if (gpuEscaped !== oracleEscaped) {
          throw new Error(
            `[${label} ${tag}] Escape mismatch at (${px},${py}): oracle=(iter=${oracleIter}, esc=${oracleEscaped}), gpu=(smooth=${gpuSmooth}, esc=${gpuEscaped})`,
          );
        }

        if (oracleEscaped) {
          const diff = Math.abs(gpuSmooth - oracleSmooth);
          if (diff > worstOracleDiff) {
            worstOracleDiff = diff;
            worstCoord = `(${px},${py}) oracle=${oracleSmooth.toFixed(4)} ${tag}=${gpuSmooth.toFixed(4)}`;
          }
          if (diff > 1.0) {
            throw new Error(
              `[${label} ${tag}] Smooth iteration mismatch at (${px},${py}): oracle=${oracleSmooth}, gpu=${gpuSmooth} (diff=${diff})`,
            );
          }
        }
      }

      // Direct differential check: GPU BLA-on vs GPU BLA-off
      if (oracleEscaped) {
        const blaDiff = Math.abs(gpuBla[i * 4] - gpuNoBla[i * 4]);
        if (blaDiff > worstBlaDiff) worstBlaDiff = blaDiff;
        if (blaDiff > 0.5) {
          throw new Error(
            `[${label}] Differential BLA-off vs BLA-on mismatch at (${px},${py}): noBla=${gpuNoBla[i * 4]}, bla=${gpuBla[i * 4]} (diff=${blaDiff})`,
          );
        }
      }
    }
  }

  if (requireMixedEscape && (escapedCount === 0 || boundedCount === 0)) {
    throw new Error(
      `[${label}] Expected mixed escaping+bounded pixels, got escaped=${escapedCount}, bounded=${boundedCount}`,
    );
  }
  console.log(
    `[PASS] ${label} (${width}x${height}, esc=${escapedCount}, bnd=${boundedCount}): oracle_diff=${worstOracleDiff.toExponential(2)}, bla_diff=${worstBlaDiff.toExponential(2)} ${worstCoord}`,
  );
}

Deno.test({
  name: 'WGSL unit_test_complex_exp arithmetic (including 1e-400 exponents)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const { device, mathShader } = await getShared();
    const module = device.createShaderModule({ code: mathShader });
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint: 'unit_test_complex_exp' },
    });

    // Item 0: (3 + 4i) * 2^0 and (1 - 2i) * 2^0 => sum = (4 + 2i), prod = (11 - 2i)
    // Item 1: (0.5 + 0i) * 2^-1329 and (0.5 + 0i) * 2^-1329 => sum = 0.5*2^-1328, prod = 0.5*2^-2659
    // Item 2: raw_exp = 253 (2^126) and 1.0 => normalized (0.5 + 0i) * 2^127
    // Item 3: raw_exp = 254 (2^127) and 1.0 => normalized (0.5 + 0i) * 2^128
    // Item 4: raw_exp = 255 (Inf / NaN) => ce_zero() (0, 0, 0)
    const input = new Float32Array([
      3.0,
      4.0,
      0.0,
      1.0,
      -2.0,
      0.0,
      0.5,
      0.0,
      -1329.0,
      0.5,
      0.0,
      -1329.0,
      Math.pow(2, 126),
      0.0,
      0.0,
      1.0,
      0.0,
      0.0,
      Math.pow(2, 127),
      0.0,
      0.0,
      1.0,
      0.0,
      0.0,
      Infinity,
      0.0,
      0.0,
      NaN,
      NaN,
      0.0,
    ]);

    const inBuf = device.createBuffer({
      size: input.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const outBuf = device.createBuffer({
      size: input.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const stageBuf = device.createBuffer({
      size: input.byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(inBuf, 0, input);

    const bg = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 1, resource: { buffer: inBuf } },
        { binding: 2, resource: { buffer: outBuf } },
      ],
    });

    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(1);
    pass.end();
    enc.copyBufferToBuffer(outBuf, 0, stageBuf, 0, input.byteLength);
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();

    await stageBuf.mapAsync(GPUMapMode.READ);
    const res = new Float32Array(stageBuf.getMappedRange().slice(0));
    stageBuf.unmap();
    inBuf.destroy();
    outBuf.destroy();
    stageBuf.destroy();

    // Item 0: sum = (4, 2) => exp=3, re=0.5, im=0.25; prod = (11, -2) => exp=4, re=11/16, im=-2/16
    const s0r = res[0] * Math.pow(2, res[2]);
    const s0i = res[1] * Math.pow(2, res[2]);
    const p0r = res[3] * Math.pow(2, res[5]);
    const p0i = res[4] * Math.pow(2, res[5]);
    if (Math.abs(s0r - 4) > 1e-4 || Math.abs(s0i - 2) > 1e-4) {
      throw new Error(`ce_add failed: got (${s0r}, ${s0i}), expected (4, 2)`);
    }
    if (Math.abs(p0r - 11) > 1e-4 || Math.abs(p0i - -2) > 1e-4) {
      throw new Error(`ce_mul failed: got (${p0r}, ${p0i}), expected (11, -2)`);
    }

    // Item 1: extreme exponents (no underflow!)
    if (res[6] !== 0.5 || res[8] !== -1328) {
      throw new Error(`Extreme ce_add failed: got (${res[6]}, ${res[7]}) * 2^${res[8]}`);
    }
    if (res[9] !== 0.5 || res[11] !== -2659) {
      throw new Error(`Extreme ce_mul failed: got (${res[9]}, ${res[10]}) * 2^${res[11]}`);
    }

    // Item 2: raw_exp = 253 (2^126) -> sum = prod = (0.5, 0) * 2^127
    if (res[12] !== 0.5 || res[13] !== 0 || res[14] !== 127) {
      throw new Error(
        `ce_normalize raw_exp=253 sum failed: got (${res[12]}, ${res[13]}) * 2^${res[14]}`,
      );
    }
    if (res[15] !== 0.5 || res[16] !== 0 || res[17] !== 127) {
      throw new Error(
        `ce_normalize raw_exp=253 prod failed: got (${res[15]}, ${res[16]}) * 2^${res[17]}`,
      );
    }

    // Item 3: raw_exp = 254 (2^127) -> sum = prod = (0.5, 0) * 2^128
    if (res[18] !== 0.5 || res[19] !== 0 || res[20] !== 128) {
      throw new Error(
        `ce_normalize raw_exp=254 sum failed: got (${res[18]}, ${res[19]}) * 2^${res[20]}`,
      );
    }
    if (res[21] !== 0.5 || res[22] !== 0 || res[23] !== 128) {
      throw new Error(
        `ce_normalize raw_exp=254 prod failed: got (${res[21]}, ${res[22]}) * 2^${res[23]}`,
      );
    }

    // Item 4: raw_exp = 255 (Inf / NaN) -> ce_zero() (0, 0, 0)
    for (let k = 24; k < 30; k++) {
      if (res[k] !== 0 || !Number.isFinite(res[k])) {
        throw new Error(`ce_normalize raw_exp=255 failed at slot ${k}: got ${res[k]}`);
      }
    }
  },
});

Deno.test({
  name: 'Layer 3 GPU Oracle: Mandelbrot 1e-15 (Seahorse Valley)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await assertGpuMatchesOracle('GPU Mandelbrot 1e-15', {
      zr: '0',
      zi: '0',
      cr: '-0.743643887037158704752191506114774',
      ci: '0.131825904205311970493132056385139',
      zoomExp10: -15,
      isJulia: false,
      width: 8,
      height: 8,
      maxIter: 500,
    });
  },
});

Deno.test({
  name: 'Layer 3 GPU Oracle: Mandelbrot 1e-40 (Beyond f32 Underflow, Escaping Boundary)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    // Seahorse valley boundary at 1e-40 with maxIter=2000 so pixels escape at deep zoom
    await assertGpuMatchesOracle('GPU Mandelbrot 1e-40', {
      zr: '0',
      zi: '0',
      cr: '-0.743643887037158704752191506114774',
      ci: '0.131825904205311970493132056385139',
      zoomExp10: -40,
      isJulia: false,
      width: 6,
      height: 6,
      maxIter: 2000,
    });
  },
});

Deno.test({
  name: 'Layer 3 GPU Oracle: Mandelbrot 1e-100 (Beyond Old BigDecimal Cap)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await assertGpuMatchesOracle('GPU Mandelbrot 1e-100', {
      zr: '0',
      zi: '0',
      cr: '-0.743643887037158704752191506114774',
      ci: '0.131825904205311970493132056385139',
      zoomExp10: -100,
      isJulia: false,
      width: 6,
      height: 6,
      maxIter: 600,
    });
  },
});

Deno.test({
  name: 'Layer 3 GPU Oracle: Mandelbrot 1e-400 (Beyond JS f64 Underflow)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await assertGpuMatchesOracle('GPU Mandelbrot 1e-400', {
      zr: '0',
      zi: '0',
      cr: '-1.75',
      ci: '0.0',
      zoomExp10: -400,
      isJulia: false,
      width: 4,
      height: 4,
      maxIter: 300,
    });
  },
});

Deno.test({
  name: 'Layer 3 GPU Oracle: Misiurewicz Tip (-2.0) Mixed Escaping+Bounded at 1e-40, 1e-100, and 1e-400',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await assertGpuMatchesOracle('GPU Misiurewicz 1e-40', {
      zr: '0',
      zi: '0',
      cr: '-2.0',
      ci: '0.0',
      zoomExp10: -40,
      isJulia: false,
      width: 7,
      height: 7,
      maxIter: 120,
      requireMixedEscape: true,
    });
    await assertGpuMatchesOracle('GPU Misiurewicz 1e-100', {
      zr: '0',
      zi: '0',
      cr: '-2.0',
      ci: '0.0',
      zoomExp10: -100,
      isJulia: false,
      width: 7,
      height: 7,
      maxIter: 220,
      requireMixedEscape: true,
    });
    await assertGpuMatchesOracle('GPU Misiurewicz 1e-400', {
      zr: '0',
      zi: '0',
      cr: '-2.0',
      ci: '0.0',
      zoomExp10: -400,
      isJulia: false,
      width: 5,
      height: 5,
      maxIter: 750,
      requireMixedEscape: true,
    });
  },
});

Deno.test({
  name: 'Layer 3 GPU Oracle: Mandelbrot Escaping Reference (Inline Zhuoran Rebasing)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await assertGpuMatchesOracle('GPU Mandelbrot Rebase', {
      zr: '0',
      zi: '0',
      cr: '-1.72',
      ci: '0.05',
      zoomExp10: -1,
      isJulia: false,
      width: 12,
      height: 12,
      maxIter: 250,
    });
  },
});

Deno.test({
  name: 'Layer 3 GPU Oracle: Julia Critical-Orbit Rebasing & Deep 1e-40',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await assertGpuMatchesOracle('GPU Julia Rebase', {
      zr: '0.005',
      zi: '0.005',
      cr: '-0.74543',
      ci: '0.11301',
      zoomExp10: -1,
      isJulia: true,
      width: 12,
      height: 12,
      maxIter: 300,
    });

    await assertGpuMatchesOracle('GPU Julia Deep 1e-40', {
      zr: '0.0000000000000000000000000000000000000001',
      zi: '0.0',
      cr: '-0.74543',
      ci: '0.11301',
      zoomExp10: -40,
      isJulia: true,
      width: 8,
      height: 8,
      maxIter: 500,
    });
  },
});

Deno.test({
  name: 'Layer 3 Tier 2 Native f32 Perturbation + BLA: Misiurewicz 1e-25, Mandelbrot Rebase & Julia Rebase',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await assertGpuMatchesOracle('Tier2 f32 Misiurewicz 1e-25', {
      zr: '0',
      zi: '0',
      cr: '-2.0',
      ci: '0.0',
      zoomExp10: -25,
      isJulia: false,
      width: 7,
      height: 7,
      maxIter: 100,
      mathMode: 3,
      requireMixedEscape: true,
    });
    await assertGpuMatchesOracle('Tier2 f32 Mandelbrot Rebase', {
      zr: '0',
      zi: '0',
      cr: '-1.72',
      ci: '0.05',
      zoomExp10: -1,
      isJulia: false,
      width: 12,
      height: 12,
      maxIter: 250,
      mathMode: 3,
    });
    await assertGpuMatchesOracle('Tier2 f32 Julia Rebase', {
      zr: '0.005',
      zi: '0.005',
      cr: '-0.74543',
      ci: '0.11301',
      zoomExp10: -1,
      isJulia: true,
      width: 12,
      height: 12,
      maxIter: 300,
      mathMode: 3,
    });
  },
});

Deno.test({
  name: 'Layer 3 Smart Reference Selection: Offset Reference GPU Parity (Tier 3 & Tier 2)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    // Escaping center right above period-7 antenna minibrot at 5e-11 zoom:
    // smart reference picks a non-escaping point inside the minibrot and passes non-zero refOffset.
    await assertGpuMatchesOracle('SmartRef Tier3 Mandelbrot 5e-11', {
      zr: '0',
      zi: '0',
      cr: '-1.99909568318546950',
      ci: '0.00000014158',
      zoomExp10: -11,
      zoomCoeff: 5.0,
      isJulia: false,
      width: 8,
      height: 8,
      maxIter: 1500,
      mathMode: 2,
      requireMixedEscape: true,
      requireOffsetRef: true,
    });

    await assertGpuMatchesOracle('SmartRef Tier2 f32 Mandelbrot 5e-11', {
      zr: '0',
      zi: '0',
      cr: '-1.99909568318546950',
      ci: '0.00000014158',
      zoomExp10: -11,
      zoomCoeff: 5.0,
      isJulia: false,
      width: 8,
      height: 8,
      maxIter: 1500,
      mathMode: 3,
      requireMixedEscape: true,
      requireOffsetRef: true,
    });

    // Escaping center on Douady rabbit Julia edge at 1e-10 zoom
    await assertGpuMatchesOracle('SmartRef Tier3 Julia 1e-10', {
      zr: '0.3547932910404418',
      zi: '0.0',
      cr: '-0.123',
      ci: '0.745',
      zoomExp10: -10,
      isJulia: true,
      width: 8,
      height: 8,
      maxIter: 600,
      mathMode: 2,
      requireMixedEscape: true,
      requireOffsetRef: true,
    });
  },
});

Deno.test({
  name: 'Layer 3 Periodic Cycle Wrapping & Interior Trap: Minibrot Nuclei & Off-Nucleus (Tier 2 f32 & Tier 3 ComplexExp)',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await getShared();

    // 1. Period-1, Period-2, and off-nucleus hyperbolic Mandelbrot + attracting Julia cycles
    //    exercised on both Tier 3 (ComplexExp) and Tier 2 (native f32).
    for (const [tierLabel, mathMode] of [
      ['Tier3', 2],
      ['Tier2 f32', 3],
    ] as const) {
      await assertGpuMatchesOracle(`${tierLabel} Period-1 Nucleus`, {
        zr: '0',
        zi: '0',
        cr: '0',
        ci: '0',
        zoomExp10: -1,
        zoomCoeff: 6.5,
        isJulia: false,
        width: 7,
        height: 7,
        maxIter: 400,
        mathMode,
        requireMixedEscape: true,
        requirePeriodic: true,
        requireNonZeroTrap: true,
      });

      await assertGpuMatchesOracle(`${tierLabel} Off-Nucleus Period-2 Bulb`, {
        zr: '0',
        zi: '0',
        cr: '-0.95',
        ci: '0.05',
        zoomExp10: -1,
        zoomCoeff: 3.5,
        isJulia: false,
        width: 9,
        height: 9,
        maxIter: 600,
        mathMode,
        requireMixedEscape: true,
        requirePeriodic: true,
        requireNonZeroTrap: true,
      });

      await assertGpuMatchesOracle(`${tierLabel} Julia Douady Rabbit Periodic`, {
        zr: '0.05',
        zi: '0.05',
        cr: '-0.123',
        ci: '0.745',
        zoomExp10: -1,
        zoomCoeff: 6.0,
        isJulia: true,
        width: 9,
        height: 9,
        maxIter: 600,
        mathMode,
        requireMixedEscape: true,
        requirePeriodic: true,
        requireNonZeroTrap: true,
      });
    }

    // 2. Deep periodic minibrot nuclei on the real-axis antenna:
    //    - 1e-15 (Tier 2 f32 + Tier 3 ComplexExp)
    //    - 1e-22 (Tier 2 f32: below 1e-19 where f32 squaring underflows to 0.0!)
    //    - 1e-40 (Tier 3 ComplexExp: beyond f32 exponent range)
    const deepCases = [
      {
        label: 'Deep Minibrot 1e-15',
        seedCr: '-1.99999999',
        seedExp10: -8,
        zoomExp10: -15,
        width: 7,
        height: 7,
        maxIter: 800,
        modes: [
          ['Tier3', 2],
          ['Tier2 f32', 3],
        ] as const,
      },
      {
        label: 'Deep Minibrot 1e-22 (f32 sq-underflow guard)',
        seedCr: '-1.99999999999',
        seedExp10: -11,
        zoomExp10: -22,
        width: 7,
        height: 7,
        maxIter: 900,
        modes: [
          ['Tier3', 2],
          ['Tier2 f32', 3],
        ] as const,
      },
      {
        label: 'Deep Minibrot 1e-40',
        seedCr: '-1.99999999999999999999',
        seedExp10: -20,
        zoomExp10: -40,
        width: 7,
        height: 7,
        maxIter: 1000,
        modes: [['Tier3', 2]] as const,
      },
    ];

    for (const c of deepCases) {
      // Iteratively refine the nucleus from seedExp10 down to zoomExp10 (stepping by at most 12
      // orders of magnitude per call) so the decimal anchor has full guard digits at zoomExp10.
      let cr = c.seedCr;
      let ci = '0';
      let period: number;
      let curExp10 = c.seedExp10;
      while (true) {
        const searchZoom = floatExpFromPowerOf10(curExp10, 1.0);
        const nuc = find_minibrot_nucleus_wasm(
          cr,
          ci,
          searchZoom.mantissa,
          searchZoom.exp,
          1.0,
          c.maxIter,
        );
        const converged = nuc.converged;
        period = nuc.period;
        cr = nuc.cr;
        ci = nuc.ci;
        nuc.free();

        if (!converged || period <= 1) {
          throw new Error(
            `[${c.label}] Failed to locate deep minibrot nucleus at 1e${curExp10} (converged=${converged}, period=${period})`,
          );
        }
        if (curExp10 <= c.zoomExp10) {
          break;
        }
        curExp10 = Math.max(c.zoomExp10, curExp10 - 12);
      }

      for (const [tierLabel, mathMode] of c.modes) {
        await assertGpuMatchesOracle(`${tierLabel} ${c.label} (p=${period})`, {
          zr: '0',
          zi: '0',
          cr,
          ci,
          zoomExp10: c.zoomExp10,
          isJulia: false,
          width: c.width,
          height: c.height,
          maxIter: c.maxIter,
          mathMode,
          requireMixedEscape: true,
          requirePeriodic: true,
          requireNonZeroTrap: true,
        });
      }
    }
  },
});

Deno.test({
  name: 'DeepZoom Layer3 GPU: Periodic cycle-doubling BLA on Deep Julia Spiral (Tier 2 & Tier 3)',
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const zr =
      '-0.52750311864353461078974640244491533756674594781170816033987519700320301109745138718922408418720970362852781184464702165676755';
    const zi =
      '0.07591217835228786707181419482634804636642219484797802253973259344918689150307895990731838855362083579152177367350923940814690';
    const cr = '-0.8';
    const ci = '0.156';

    // Tier 2 (f32) and Tier 3 (ComplexExp) on Deep Julia Spiral (even 4x4 grid avoids the exact
    // center fixed point dz=0): both exercise the periodic cycle-doubling BLA ladder over the
    // period-1 repelling fixed point (primary_len = 1).
    await assertGpuMatchesOracle('Tier2 f32 Deep Julia Spiral (1e-12, period-1 cycle BLA)', {
      zr,
      zi,
      cr,
      ci,
      zoomExp10: -12,
      isJulia: true,
      width: 4,
      height: 4,
      maxIter: 1500,
      mathMode: 3,
      requireMixedEscape: false,
      requirePeriodic: true,
      requireNonZeroTrap: false,
      requireCycleBla: true,
    });

    await assertGpuMatchesOracle('Tier3 ComplexExp Deep Julia Spiral (1e-12, period-1 cycle BLA)', {
      zr,
      zi,
      cr,
      ci,
      zoomExp10: -12,
      isJulia: true,
      width: 4,
      height: 4,
      maxIter: 1500,
      mathMode: 2,
      requireMixedEscape: false,
      requirePeriodic: true,
      requireNonZeroTrap: false,
      requireCycleBla: true,
    });

    // Regression: exact center pixel (dz == 0, where ce_zero().exp == 0) must still take
    // periodic cycle-doubling BLA instead of failing `dz.exp < z_ref.exp - 3` and single-stepping
    // all 30,150 iterations. A 1x1 grid at 1e-100 with stepLimit=32 must complete in 1 slice.
    const { device, mathShader, resolveShader, histogramShader } = await getShared();
    const zoom100 = floatExpFromPowerOf10(-100, 1.0);
    const maxIterDeep = 30150;
    const payload = compute_deep_zoom_payload(
      cr,
      ci,
      zr,
      zi,
      zoom100.mantissa,
      zoom100.exp,
      maxIterDeep,
      true,
      1.0,
      false,
    );
    const pm = new PassManager(
      device,
      1,
      1,
      'bgra8unorm',
      mathShader,
      resolveShader,
      histogramShader,
      {
        disableTimestampQueries: true,
      },
    );
    await pm.ensurePipeline(1, 2, 0);
    pm.setDeepZoomOrbits({
      primaryOrbit: payload.primary_orbit,
      primaryLen: payload.primary_len,
      criticalOrbit: payload.critical_orbit,
      criticalLen: payload.critical_len,
      primaryBla: payload.primary_bla,
      primaryBlaOffsets: payload.primary_bla_offsets,
      criticalBla: payload.critical_bla,
      criticalBlaOffsets: payload.critical_bla_offsets,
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
    });
    payload.free();

    const target = device.createTexture({
      size: [1, 1, 1],
      format: 'bgra8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    pm.render(target.createView(), 1, 1, {
      context: {
        zr: parseFloat(zr),
        zi: parseFloat(zi),
        cr: -0.8,
        ci: 0.156,
        zoom: floatExpToNumber(zoom100),
        zoomExp: zoom100,
        panOffsetX: { mantissa: 0, exp: 0 },
        panOffsetY: { mantissa: 0, exp: 0 },
        orbitVersion: 1,
        effectiveMathMode: 2,
        computeMaxIter: maxIterDeep,
        paletteMaxIter: maxIterDeep,
        exponent: 2.0,
        sliceAngle: Math.PI / 2,
        skipIter: 0,
        debugViewMode: 0,
      },
      command: {
        renderScale: 1.0,
        stepLimit: 32,
        loadCheckpoint: false,
        clearCheckpoint: true,
        jitterX: 0,
        jitterY: 0,
      },
    });
    const completedInOneSlice = await pm.waitForCompletion();
    const gbuf = await readGBufferRGBA32F(device, pm.getActiveGBuffer()!, 1, 1);
    target.destroy();
    pm.destroy();

    if (!completedInOneSlice || gbuf[0] !== maxIterDeep) {
      throw new Error(
        `Expected exact center pixel (dz == 0) to complete maxIter=${maxIterDeep} in 1 slice (stepLimit=32) via periodic BLA, got completed=${completedInOneSlice}, iter=${gbuf[0]}`,
      );
    }
  },
});

Deno.test({
  name: 'Layer 3 Precision Guard: Julia 1e-22 routes to Tier 3 (Perturb Exp) and matches Rust oracle without FTZ collapse',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const zoom22 = floatExpFromPowerOf10(-22, 1.0);
    const selectedMode = resolveEffectiveMathMode(
      {
        exponent: 2.0,
        sliceAngle: Math.PI / 2,
        hasDeepOrbit: true,
        zoom: floatExpToNumber(zoom22),
        zoomExp: zoom22,
        projectionMode: 'planar',
      },
      { renderMode: 'auto' },
    );
    if (selectedMode !== 2) {
      throw new Error(`Expected Julia 1e-22 to route to Tier 3 (mode 2), got ${selectedMode}`);
    }

    // Critical-point Julia center (z0 = 0) at 1e-22: dz^2 ~ 1e-44 would FTZ-collapse in f32.
    await assertGpuMatchesOracle('Julia 1e-22 Tier 3 (No FTZ Collapse)', {
      zr: '0.0000000000000000000001',
      zi: '0.0',
      cr: '-0.74543',
      ci: '0.11301',
      zoomExp10: -22,
      isJulia: true,
      width: 6,
      height: 6,
      maxIter: 600,
      mathMode: selectedMode,
    });
  },
});

Deno.test({
  name: 'Layer 3 Precision Guard: perturbation_f32 high-iter BLA finite DE/normals & |dc| > bla_max_dc pan-without-rebase safety',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const { device, mathShader, resolveShader, histogramShader } = await getShared();

    // 1. High-iteration Tier 2 (perturbation_f32) BLA finite DE & unit normal check on Deep Julia Spiral.
    {
      const zr =
        '-0.52750311864353461078974640244491533756674594781170816033987519700320301109745138718922408418720970362852781184464702165676755';
      const zi =
        '0.07591217835228786707181419482634804636642219484797802253973259344918689150307895990731838855362083579152177367350923940814690';
      const cr = '-0.8';
      const ci = '0.156';
      const width = 6;
      const height = 6;
      const maxIter = 3000;
      const zoom14 = floatExpFromPowerOf10(-14, 1.0);

      const payload = compute_deep_zoom_payload(
        cr,
        ci,
        zr,
        zi,
        zoom14.mantissa,
        zoom14.exp,
        maxIter,
        true,
        1.0,
        false,
      );
      const pm = new PassManager(
        device,
        width,
        height,
        'bgra8unorm',
        mathShader,
        resolveShader,
        histogramShader,
        { disableTimestampQueries: true },
      );
      await pm.ensurePipeline(1, 3, 0);
      pm.setDeepZoomOrbits({
        primaryOrbit: payload.primary_orbit,
        primaryLen: payload.primary_len,
        criticalOrbit: payload.critical_orbit,
        criticalLen: payload.critical_len,
        primaryBla: payload.primary_bla,
        primaryBlaOffsets: payload.primary_bla_offsets,
        criticalBla: payload.critical_bla,
        criticalBlaOffsets: payload.critical_bla_offsets,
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
      });
      const refOffsetX = { mantissa: payload.ref_offset_x_m, exp: payload.ref_offset_x_exp };
      const refOffsetY = { mantissa: payload.ref_offset_y_m, exp: payload.ref_offset_y_exp };
      payload.free();

      const target = device.createTexture({
        size: [width, height, 1],
        format: 'bgra8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      pm.render(target.createView(), width, height, {
        context: {
          zr: 0,
          zi: 0,
          cr: 0,
          ci: 0,
          zoom: floatExpToNumber(zoom14),
          zoomExp: zoom14,
          panOffsetX: floatExpNeg(refOffsetX),
          panOffsetY: floatExpNeg(refOffsetY),
          computeMaxIter: maxIter,
          paletteMaxIter: maxIter,
          sliceAngle: Math.PI / 2,
          exponent: 2.0,
          effectiveMathMode: 3,
          skipIter: 0,
          debugViewMode: 0,
        },
        command: {
          renderScale: 1.0,
          stepLimit: maxIter,
          loadCheckpoint: false,
          clearCheckpoint: true,
          jitterX: 0,
          jitterY: 0,
        },
      });
      await pm.waitForCompletion();
      const gbuf = await readGBufferRGBA32F(device, pm.getActiveGBuffer()!, width, height);
      target.destroy();
      pm.destroy();

      let escapedChecked = 0;
      for (let i = 0; i < width * height; i++) {
        const smooth = gbuf[i * 4];
        const de = gbuf[i * 4 + 1];
        const nx = gbuf[i * 4 + 2];
        const ny = gbuf[i * 4 + 3];
        if (
          !Number.isFinite(smooth) ||
          !Number.isFinite(de) ||
          !Number.isFinite(nx) ||
          !Number.isFinite(ny)
        ) {
          throw new Error(`[Tier2 high-iter BLA] Non-finite G-buffer at pixel ${i}`);
        }
        if (smooth < maxIter - 0.001) {
          escapedChecked++;
          const nLen = Math.hypot(nx, ny);
          if (!(de > 0) || Math.abs(nLen - 1.0) > 1e-3) {
            throw new Error(
              `[Tier2 high-iter BLA] Invalid DE/normal at pixel ${i}: smooth=${smooth}, de=${de}, n=(${nx},${ny}) |n|=${nLen}`,
            );
          }
        }
      }
      if (escapedChecked === 0) {
        throw new Error('[Tier2 high-iter BLA] Expected escaped pixels to verify DE/normals');
      }
    }

    // 2. |dc| > bla_max_dc pan-without-rebase safety test (both Tier 2 f32 and Tier 3 ComplexExp):
    //    Compute orbit & BLA at a tight 1e-18 zoom (small bla_max_dc), then render a zoomed-out
    //    1e-12 viewport where |dc| >> bla_max_dc using that same orbit+BLA and verify oracle parity!
    {
      const cr = '-2.0';
      const ci = '0.0';
      const width = 7;
      const height = 7;
      const maxIter = 120;
      const tightZoom = floatExpFromPowerOf10(-18, 1.0);
      const wideZoom = floatExpFromPowerOf10(-12, 1.0);

      const oracleFlat = evaluate_grid_oracle_wasm(
        '0',
        '0',
        cr,
        ci,
        wideZoom.mantissa,
        wideZoom.exp,
        false,
        width,
        height,
        maxIter,
      );

      const payload = compute_deep_zoom_payload(
        cr,
        ci,
        '0',
        '0',
        tightZoom.mantissa,
        tightZoom.exp,
        maxIter,
        false,
        1.0,
        false,
      );
      if (!(payload.bla_max_dc_m > 0)) {
        throw new Error('Expected positive bla_max_dc_m for Mandelbrot payload');
      }
      const orbits = {
        primaryOrbit: new Uint32Array(payload.primary_orbit),
        primaryLen: payload.primary_len,
        criticalOrbit: new Uint32Array(payload.critical_orbit),
        criticalLen: payload.critical_len,
        primaryBla: new Uint32Array(payload.primary_bla),
        primaryBlaOffsets: new Uint32Array(payload.primary_bla_offsets),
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

      for (const [tierLabel, mathMode] of [
        ['Tier2 f32', 3],
        ['Tier3 Exp', 2],
      ] as const) {
        const pm = new PassManager(
          device,
          width,
          height,
          'bgra8unorm',
          mathShader,
          resolveShader,
          histogramShader,
          { disableTimestampQueries: true },
        );
        await pm.ensurePipeline(1, mathMode, 0);
        pm.setDeepZoomOrbits(orbits);

        const target = device.createTexture({
          size: [width, height, 1],
          format: 'bgra8unorm',
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        pm.render(target.createView(), width, height, {
          context: {
            zr: 0,
            zi: 0,
            cr: 0,
            ci: 0,
            zoom: floatExpToNumber(wideZoom),
            zoomExp: wideZoom,
            panOffsetX: floatExpNeg(refOffsetX),
            panOffsetY: floatExpNeg(refOffsetY),
            computeMaxIter: maxIter,
            paletteMaxIter: maxIter,
            sliceAngle: 0,
            exponent: 2.0,
            effectiveMathMode: mathMode,
            skipIter: 0,
            debugViewMode: 0,
          },
          command: {
            renderScale: 1.0,
            stepLimit: maxIter,
            loadCheckpoint: false,
            clearCheckpoint: true,
            jitterX: 0,
            jitterY: 0,
          },
        });
        await pm.waitForCompletion();
        const gbuf = await readGBufferRGBA32F(device, pm.getActiveGBuffer()!, width, height);
        target.destroy();
        pm.destroy();

        for (let i = 0; i < width * height; i++) {
          const oracleEscaped = oracleFlat[i * 3 + 1] > 0.5;
          const oracleSmooth = oracleFlat[i * 3 + 2];
          const gpuSmooth = gbuf[i * 4];
          const gpuEscaped = gpuSmooth < maxIter - 0.001;
          if (gpuEscaped !== oracleEscaped) {
            throw new Error(
              `[${tierLabel} |dc|>bla_max_dc] Escape mismatch at pixel ${i}: oracle=${oracleEscaped}, gpu=${gpuEscaped} (smooth=${gpuSmooth})`,
            );
          }
          if (oracleEscaped && Math.abs(gpuSmooth - oracleSmooth) > 1.0) {
            throw new Error(
              `[${tierLabel} |dc|>bla_max_dc] Smooth iter mismatch at pixel ${i}: oracle=${oracleSmooth}, gpu=${gpuSmooth}`,
            );
          }
        }
      }
    }
  },
});
