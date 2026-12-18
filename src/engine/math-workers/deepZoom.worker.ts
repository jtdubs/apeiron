/// <reference lib="webworker" />
import initWasm, { compute_deep_zoom_payload, rebase_anchor } from './wasm/rust_math.js';
import type { FloatExp } from '../../util/floatExp';

export interface DeepZoomWorkerRequest {
  requestId: number;
  anchorCr: string;
  anchorCi: string;
  anchorZr: string;
  anchorZi: string;
  panOffsetX: FloatExp;
  panOffsetY: FloatExp;
  zoomExp: FloatExp;
  maxIter: number;
  isJulia: boolean;
  aspect: number;
}

export interface DeepZoomWorkerResponse {
  requestId: number;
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
  escapedIter: number;
  escaped: boolean;
}

let wasmInitPromise: Promise<unknown> | null = null;

function ensureWasmReady(): Promise<unknown> {
  if (!wasmInitPromise) {
    wasmInitPromise = initWasm();
  }
  return wasmInitPromise;
}

self.onmessage = async (event: MessageEvent<DeepZoomWorkerRequest>) => {
  const req = event.data;
  try {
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
    );

    const primaryOrbit = payload.primary_orbit;
    const primaryLen = payload.primary_len;
    const primaryBla = payload.primary_bla;
    const primaryBlaOffsets = payload.primary_bla_offsets;
    const criticalOrbit = payload.critical_orbit;
    const criticalLen = payload.critical_len;
    const criticalBla = payload.critical_bla;
    const criticalBlaOffsets = payload.critical_bla_offsets;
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

    const response: DeepZoomWorkerResponse = {
      requestId: req.requestId,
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
      escapedIter,
      escaped,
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
  } catch (err) {
    self.postMessage({
      requestId: req.requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
