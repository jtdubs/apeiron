/// <reference lib="webworker" />
import initWasm, {
  compute_deep_zoom_payload,
  find_minibrot_nucleus_wasm,
  find_misiurewicz_wasm,
  rebase_anchor,
  refine_minibrot_nucleus_wasm,
} from './wasm/rust_math.js';
import { FLOAT_EXP_ZERO, type FloatExp, normalizeFloatExp } from '../../util/floatExp';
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
  targetOffsetX?: FloatExp;
  targetOffsetY?: FloatExp;
  zoomExp: FloatExp;
  aspect: number;
  maxIter: number;
  searchRadiusScale?: number;
}

export interface RefineNucleusRequest {
  type: 'refine-nucleus';
  requestId: number;
  cr: string;
  ci: string;
  period: number;
  targetZoomExp: FloatExp;
}

export interface FindMisiurewiczRequest {
  type: 'find-misiurewicz';
  requestId: number;
  anchorCr: string;
  anchorCi: string;
  panOffsetX: FloatExp;
  panOffsetY: FloatExp;
  targetOffsetX?: FloatExp;
  targetOffsetY?: FloatExp;
  zoomExp: FloatExp;
  aspect: number;
  maxIter: number;
  searchRadiusScale?: number;
}

export interface RebaseAnchorRequest {
  type: 'rebase-anchor';
  requestId: number;
  anchorCr: string;
  anchorCi: string;
  anchorZr: string;
  anchorZi: string;
  panOffsetX: FloatExp;
  panOffsetY: FloatExp;
  zoomExp: FloatExp;
  isJulia: boolean;
}

export type DeepZoomWorkerRequest =
  | DeepZoomOrbitRequest
  | FindNucleusRequest
  | RefineNucleusRequest
  | FindMisiurewiczRequest
  | RebaseAnchorRequest;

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
  blaMaxDcM: number;
  blaMaxDcExp: number;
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
  sizeExp: FloatExp;
  converged: boolean;
  error?: string;
}

export interface RefineNucleusResponse {
  type: 'refine-nucleus';
  requestId: number;
  cr: string;
  ci: string;
  period: number;
  sizeExp: FloatExp;
  converged: boolean;
  error?: string;
}

export interface FindMisiurewiczResponse {
  type: 'find-misiurewicz';
  requestId: number;
  cr: string;
  ci: string;
  preperiod: number;
  period: number;
  converged: boolean;
  error?: string;
}

export interface RebaseAnchorResponse {
  type: 'rebase-anchor';
  requestId: number;
  cr: string;
  ci: string;
  zr: string;
  zi: string;
  error?: string;
}

export type DeepZoomWorkerResponse =
  | DeepZoomOrbitResponse
  | FindNucleusResponse
  | RefineNucleusResponse
  | FindMisiurewiczResponse
  | RebaseAnchorResponse;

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
      blaMaxDcM: cached.blaMaxDcM,
      blaMaxDcExp: cached.blaMaxDcExp,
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
  const blaMaxDcM = payload.bla_max_dc_m;
  const blaMaxDcExp = payload.bla_max_dc_exp;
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
    blaMaxDcM,
    blaMaxDcExp,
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
    blaMaxDcM,
    blaMaxDcExp,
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

function foldLandmarkTargetAnchor(
  anchorCr: string,
  anchorCi: string,
  panOffsetX: FloatExp,
  panOffsetY: FloatExp,
  targetOffsetX: FloatExp | undefined,
  targetOffsetY: FloatExp | undefined,
  zoomExp: FloatExp,
): { cr: string; ci: string } {
  let cr = anchorCr;
  let ci = anchorCi;

  // Fold residual panOffset first, then any click-target complex offset sequentially.
  if (panOffsetX.mantissa !== 0) {
    cr = rebase_anchor(cr, panOffsetX.mantissa, panOffsetX.exp, zoomExp.exp);
  }
  if (panOffsetY.mantissa !== 0) {
    ci = rebase_anchor(ci, panOffsetY.mantissa, panOffsetY.exp, zoomExp.exp);
  }
  if (targetOffsetX && targetOffsetX.mantissa !== 0) {
    cr = rebase_anchor(cr, targetOffsetX.mantissa, targetOffsetX.exp, zoomExp.exp);
  }
  if (targetOffsetY && targetOffsetY.mantissa !== 0) {
    ci = rebase_anchor(ci, targetOffsetY.mantissa, targetOffsetY.exp, zoomExp.exp);
  }

  return { cr, ci };
}

async function handleFindNucleus(req: FindNucleusRequest): Promise<void> {
  await ensureWasmReady();

  const { cr, ci } = foldLandmarkTargetAnchor(
    req.anchorCr,
    req.anchorCi,
    req.panOffsetX,
    req.panOffsetY,
    req.targetOffsetX,
    req.targetOffsetY,
    req.zoomExp,
  );

  const result = find_minibrot_nucleus_wasm(
    cr,
    ci,
    req.zoomExp.mantissa,
    req.zoomExp.exp,
    req.aspect,
    req.maxIter,
    req.searchRadiusScale,
  );

  let response: FindNucleusResponse;
  try {
    response = {
      type: 'find-nucleus',
      requestId: req.requestId,
      cr: result.cr,
      ci: result.ci,
      period: result.period,
      sizeExp: normalizeFloatExp(result.size_m, result.size_exp),
      converged: result.converged,
    };
  } finally {
    result.free();
  }

  self.postMessage(response);
}

async function handleRefineNucleus(req: RefineNucleusRequest): Promise<void> {
  await ensureWasmReady();

  const result = refine_minibrot_nucleus_wasm(
    req.cr,
    req.ci,
    req.period,
    req.targetZoomExp.mantissa,
    req.targetZoomExp.exp,
  );

  let response: RefineNucleusResponse;
  try {
    response = {
      type: 'refine-nucleus',
      requestId: req.requestId,
      cr: result.cr,
      ci: result.ci,
      period: result.period,
      sizeExp: normalizeFloatExp(result.size_m, result.size_exp),
      converged: result.converged,
    };
  } finally {
    result.free();
  }

  self.postMessage(response);
}

async function handleFindMisiurewicz(req: FindMisiurewiczRequest): Promise<void> {
  await ensureWasmReady();

  const { cr, ci } = foldLandmarkTargetAnchor(
    req.anchorCr,
    req.anchorCi,
    req.panOffsetX,
    req.panOffsetY,
    req.targetOffsetX,
    req.targetOffsetY,
    req.zoomExp,
  );

  const result = find_misiurewicz_wasm(
    cr,
    ci,
    req.zoomExp.mantissa,
    req.zoomExp.exp,
    req.aspect,
    req.maxIter,
    req.searchRadiusScale,
  );

  let response: FindMisiurewiczResponse;
  try {
    response = {
      type: 'find-misiurewicz',
      requestId: req.requestId,
      cr: result.cr,
      ci: result.ci,
      preperiod: result.preperiod,
      period: result.period,
      converged: result.converged,
    };
  } finally {
    result.free();
  }

  self.postMessage(response);
}

async function handleRebaseAnchor(req: RebaseAnchorRequest): Promise<void> {
  await ensureWasmReady();

  let cr = req.anchorCr;
  let ci = req.anchorCi;
  let zr = req.anchorZr;
  let zi = req.anchorZi;

  if (req.isJulia) {
    if (req.panOffsetX.mantissa !== 0) {
      zr = rebase_anchor(zr, req.panOffsetX.mantissa, req.panOffsetX.exp, req.zoomExp.exp);
    }
    if (req.panOffsetY.mantissa !== 0) {
      zi = rebase_anchor(zi, req.panOffsetY.mantissa, req.panOffsetY.exp, req.zoomExp.exp);
    }
  } else {
    if (req.panOffsetX.mantissa !== 0) {
      cr = rebase_anchor(cr, req.panOffsetX.mantissa, req.panOffsetX.exp, req.zoomExp.exp);
    }
    if (req.panOffsetY.mantissa !== 0) {
      ci = rebase_anchor(ci, req.panOffsetY.mantissa, req.panOffsetY.exp, req.zoomExp.exp);
    }
  }

  const response: RebaseAnchorResponse = {
    type: 'rebase-anchor',
    requestId: req.requestId,
    cr,
    ci,
    zr,
    zi,
  };
  self.postMessage(response);
}

self.onmessage = async (event: MessageEvent<DeepZoomWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'find-nucleus') {
      await handleFindNucleus(req);
    } else if (req.type === 'refine-nucleus') {
      await handleRefineNucleus(req);
    } else if (req.type === 'find-misiurewicz') {
      await handleFindMisiurewicz(req);
    } else if (req.type === 'rebase-anchor') {
      await handleRebaseAnchor(req);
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
        sizeExp: FLOAT_EXP_ZERO,
        converged: false,
        error,
      };
      self.postMessage(response);
    } else if (req.type === 'refine-nucleus') {
      const response: RefineNucleusResponse = {
        type: 'refine-nucleus',
        requestId: req.requestId,
        cr: req.cr,
        ci: req.ci,
        period: 0,
        sizeExp: FLOAT_EXP_ZERO,
        converged: false,
        error,
      };
      self.postMessage(response);
    } else if (req.type === 'find-misiurewicz') {
      const response: FindMisiurewiczResponse = {
        type: 'find-misiurewicz',
        requestId: req.requestId,
        cr: req.anchorCr,
        ci: req.anchorCi,
        preperiod: 0,
        period: 0,
        converged: false,
        error,
      };
      self.postMessage(response);
    } else if (req.type === 'rebase-anchor') {
      const response: RebaseAnchorResponse = {
        type: 'rebase-anchor',
        requestId: req.requestId,
        cr: req.anchorCr,
        ci: req.anchorCi,
        zr: req.anchorZr,
        zi: req.anchorZi,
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
