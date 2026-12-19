/// <reference lib="webworker" />
import initWasm, {
  compute_deep_zoom_payload,
  find_minibrot_nucleus_wasm,
  rebase_anchor,
} from './wasm/rust_math.js';
import type { FloatExp } from '../../util/floatExp';
import { OrbitLruCache } from './OrbitLruCache';

export interface DeepZoomOrbitRequest {
  type: 'deep-zoom';
  requestId: number;
  exportOnly?: boolean;
  anchorCr: string;
  anchorCi: string;
  anchorZr: string;
  anchorZi: string;
  panOffsetX: FloatExp;
  panOffsetY: FloatExp;
  zoomExp: FloatExp;
  maxIter: number;
  isJulia: boolean;
  isExpmap?: boolean;
  aspect: number;
}

export interface FindNucleusRequest {
  type: 'find-nucleus';
  requestId: number;
  anchorCr: string;
  anchorCi: string;
  panOffsetX: FloatExp;
  panOffsetY: FloatExp;
  zoomExp: FloatExp;
  aspect: number;
  maxIter: number;
}

export type DeepZoomWorkerRequest = DeepZoomOrbitRequest | FindNucleusRequest;

export interface DeepZoomOrbitResponse {
  type: 'deep-zoom';
  requestId: number;
  exportOnly?: boolean;
  newAnchorCr: string;
  newAnchorCi: string;
  newAnchorZr: string;
  newAnchorZi: string;
  appliedPanX: FloatExp;
  appliedPanY: FloatExp;
  refOffsetX: FloatExp;
  refOffsetY: FloatExp;
  primaryOrbit: Uint32Array;
  primaryLen: number;
  primaryBla: Uint32Array;
  primaryBlaOffsets: Uint32Array;
  criticalOrbit: Uint32Array;
  criticalLen: number;
  criticalBla: Uint32Array;
  criticalBlaOffsets: Uint32Array;
  primaryCycleStart: number;
  primaryCyclePeriod: number;
  primaryTrapRSqM: number;
  primaryTrapRSqExp: number;
  primaryTrapDcSqM: number;
  primaryTrapDcSqExp: number;
  criticalCycleStart: number;
  criticalCyclePeriod: number;
  primaryCycleBlaOffset: number;
  primaryCycleBlaLevels: number;
  criticalCycleBlaOffset: number;
  criticalCycleBlaLevels: number;
  escapedIter: number;
  escaped: boolean;
  cacheHit?: boolean;
  error?: string;
}

export interface FindNucleusResponse {
  type: 'find-nucleus';
  requestId: number;
  cr: string;
  ci: string;
  period: number;
  converged: boolean;
  error?: string;
}

export type DeepZoomWorkerResponse = DeepZoomOrbitResponse | FindNucleusResponse;

let wasmInitPromise: Promise<unknown> | null = null;
const orbitCache = new OrbitLruCache();

function ensureWasmReady(): Promise<unknown> {
  if (!wasmInitPromise) {
    wasmInitPromise = initWasm();
  }
  return wasmInitPromise;
}

async function handleDeepZoomOrbit(req: DeepZoomOrbitRequest): Promise<void> {
  await ensureWasmReady();

  let newCr = req.anchorCr;
  let newCi = req.anchorCi;
  let newZr = req.anchorZr;
  let newZi = req.anchorZi;

  // Fold any accumulated FloatExp pan offset into the arbitrary-precision anchor string.
  if (req.isJulia) {
    if (req.panOffsetX.mantissa !== 0) {
      newZr = rebase_anchor(newZr, req.panOffsetX.mantissa, req.panOffsetX.exp, req.zoomExp.exp);
    }
    if (req.panOffsetY.mantissa !== 0) {
      newZi = rebase_anchor(newZi, req.panOffsetY.mantissa, req.panOffsetY.exp, req.zoomExp.exp);
    }
  } else {
    if (req.panOffsetX.mantissa !== 0) {
      newCr = rebase_anchor(newCr, req.panOffsetX.mantissa, req.panOffsetX.exp, req.zoomExp.exp);
    }
    if (req.panOffsetY.mantissa !== 0) {
      newCi = rebase_anchor(newCi, req.panOffsetY.mantissa, req.panOffsetY.exp, req.zoomExp.exp);
    }
  }

  const isExpmap = Boolean(req.isExpmap);
  const cached = orbitCache.get({
    anchorCr: newCr,
    anchorCi: newCi,
    anchorZr: newZr,
    anchorZi: newZi,
    zoomExp: req.zoomExp,
    maxIter: req.maxIter,
    isJulia: req.isJulia,
    isExpmap,
    aspect: req.aspect,
  });

  if (cached) {
    const response: DeepZoomOrbitResponse = {
      type: 'deep-zoom',
      requestId: req.requestId,
      exportOnly: req.exportOnly,
      newAnchorCr: newCr,
      newAnchorCi: newCi,
      newAnchorZr: newZr,
      newAnchorZi: newZi,
      appliedPanX: req.panOffsetX,
      appliedPanY: req.panOffsetY,
      refOffsetX: cached.refOffsetX,
      refOffsetY: cached.refOffsetY,
      primaryOrbit: cached.primaryOrbit,
      primaryLen: cached.primaryLen,
      primaryBla: cached.primaryBla,
      primaryBlaOffsets: cached.primaryBlaOffsets,
      criticalOrbit: cached.criticalOrbit,
      criticalLen: cached.criticalLen,
      criticalBla: cached.criticalBla,
      criticalBlaOffsets: cached.criticalBlaOffsets,
      primaryCycleStart: cached.primaryCycleStart,
      primaryCyclePeriod: cached.primaryCyclePeriod,
      primaryTrapRSqM: cached.primaryTrapRSqM,
      primaryTrapRSqExp: cached.primaryTrapRSqExp,
      primaryTrapDcSqM: cached.primaryTrapDcSqM,
      primaryTrapDcSqExp: cached.primaryTrapDcSqExp,
      criticalCycleStart: cached.criticalCycleStart,
      criticalCyclePeriod: cached.criticalCyclePeriod,
      primaryCycleBlaOffset: cached.primaryCycleBlaOffset,
      primaryCycleBlaLevels: cached.primaryCycleBlaLevels,
      criticalCycleBlaOffset: cached.criticalCycleBlaOffset,
      criticalCycleBlaLevels: cached.criticalCycleBlaLevels,
      escapedIter: cached.escapedIter,
      escaped: cached.escaped,
      cacheHit: true,
    };

    const transferables: Transferable[] = [
      cached.primaryOrbit.buffer,
      cached.primaryBla.buffer,
      cached.primaryBlaOffsets.buffer,
      cached.criticalOrbit.buffer,
      cached.criticalBla.buffer,
      cached.criticalBlaOffsets.buffer,
    ];

    self.postMessage(response, transferables);
    return;
  }

  const payload = compute_deep_zoom_payload(
    newCr,
    newCi,
    newZr,
    newZi,
    req.zoomExp.mantissa,
    req.zoomExp.exp,
    req.maxIter,
    req.isJulia,
    req.aspect,
    isExpmap,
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
  const escapedIter = payload.escaped_iter;
  const escaped = payload.escaped;
  const refOffsetX: FloatExp = {
    mantissa: payload.ref_offset_x_m,
    exp: payload.ref_offset_x_exp,
  };
  const refOffsetY: FloatExp = {
    mantissa: payload.ref_offset_y_m,
    exp: payload.ref_offset_y_exp,
  };

  // Immediately free WASM linear memory to prevent heap leaks during continuous panning.
  payload.free();

  // Store a cloned copy in the LRU cache BEFORE transferring the outgoing buffers.
  orbitCache.put({
    anchorCr: newCr,
    anchorCi: newCi,
    anchorZr: newZr,
    anchorZi: newZi,
    zoomExp: req.zoomExp,
    maxIter: req.maxIter,
    isJulia: req.isJulia,
    isExpmap,
    aspect: req.aspect,
    refOffsetX,
    refOffsetY,
    primaryOrbit,
    primaryLen,
    primaryBla,
    primaryBlaOffsets,
    criticalOrbit,
    criticalLen,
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
    escapedIter,
    escaped,
  });

  const response: DeepZoomOrbitResponse = {
    type: 'deep-zoom',
    requestId: req.requestId,
    exportOnly: req.exportOnly,
    newAnchorCr: newCr,
    newAnchorCi: newCi,
    newAnchorZr: newZr,
    newAnchorZi: newZi,
    appliedPanX: req.panOffsetX,
    appliedPanY: req.panOffsetY,
    refOffsetX,
    refOffsetY,
    primaryOrbit,
    primaryLen,
    primaryBla,
    primaryBlaOffsets,
    criticalOrbit,
    criticalLen,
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
    escapedIter,
    escaped,
    cacheHit: false,
  };

  const transferables: Transferable[] = [
    primaryOrbit.buffer,
    primaryBla.buffer,
    primaryBlaOffsets.buffer,
    criticalOrbit.buffer,
    criticalBla.buffer,
    criticalBlaOffsets.buffer,
  ];

  self.postMessage(response, transferables);
}

async function handleFindNucleus(req: FindNucleusRequest): Promise<void> {
  await ensureWasmReady();

  let cr = req.anchorCr;
  let ci = req.anchorCi;

  // Fold any residual FloatExp pan offset into the arbitrary-precision anchor before Newton search.
  if (req.panOffsetX.mantissa !== 0) {
    cr = rebase_anchor(cr, req.panOffsetX.mantissa, req.panOffsetX.exp, req.zoomExp.exp);
  }
  if (req.panOffsetY.mantissa !== 0) {
    ci = rebase_anchor(ci, req.panOffsetY.mantissa, req.panOffsetY.exp, req.zoomExp.exp);
  }

  const result = find_minibrot_nucleus_wasm(
    cr,
    ci,
    req.zoomExp.mantissa,
    req.zoomExp.exp,
    req.aspect,
    req.maxIter,
  );

  const response: FindNucleusResponse = {
    type: 'find-nucleus',
    requestId: req.requestId,
    cr: result.cr,
    ci: result.ci,
    period: result.period,
    converged: result.converged,
  };

  result.free();
  self.postMessage(response);
}

self.onmessage = async (event: MessageEvent<DeepZoomWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'find-nucleus') {
      await handleFindNucleus(req);
    } else {
      await handleDeepZoomOrbit(req);
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (req.type === 'find-nucleus') {
      const response: FindNucleusResponse = {
        type: 'find-nucleus',
        requestId: req.requestId,
        cr: req.anchorCr,
        ci: req.anchorCi,
        period: 0,
        converged: false,
        error,
      };
      self.postMessage(response);
    } else {
      self.postMessage({
        type: 'deep-zoom',
        requestId: req.requestId,
        exportOnly: req.exportOnly,
        error,
      });
    }
  }
};
