---
status: closed
---

# Task 095: Phase E — Latest-Only WebWorker Orchestration & Deep-Zoom UX Boundaries

## Objective

Wire the Rust WASM deep-zoom orbit/BLA generator into the live application via a clean latest-only WebWorker, support smooth 60fps panning/zooming at arbitrary depths (`1e-1000+`) via `FloatExp` residual pan offsets, unlock deep zoom in `viewportStore` and `RenderOrchestrator`, and enforce clean UX boundaries locking 4D slicing and variable exponents below `1e-12`.

## Relevant Design Docs

- [Deep Zoom Architecture](../design/engine/deep-zoom.md)
- [Execution Orchestration](../design/engine/orchestration.md)
- [Temporal Pipeline & FSM](../design/engine/temporal-pipeline.md)

## Requirements

1. **`FloatExp` Addition & GPU Pan Offset (`floatExp.ts`, `MemoryLayout.json`, `complex_exp.wgsl`, `core_compute.wgsl`):**
   - Add `floatExpAdd` and `floatExpSub` to `src/util/floatExp.ts` and `fe_add` to `complex_exp.wgsl`.
   - Add `pan_x_m`, `pan_x_exp`, `pan_y_m`, `pan_y_exp` to `CameraParams` so the GPU renders smoothly with residual pan offsets while the worker computes a new reference orbit.
2. **Latest-Only WebWorker & Orchestrator (`deepZoom.worker.ts`, `DeepZoomOrchestrator.ts`):**
   - Zero `ReferenceTree`, zero GPU→CPU glitch readbacks, zero `REBASING_WAIT` stalls.
   - Worker folds `panOffset` into the arbitrary-precision anchor via `rebase_anchor`, computes orbit + linear BLA via `compute_deep_zoom_payload`, frees WASM memory immediately, and transfers raw `Uint32Array` buffers with zero copy.
   - Orchestrator enforces latest-only dispatch and preserves any residual user pan accumulated while the worker was busy.
3. **Viewport & RenderOrchestrator Deep-Zoom Unlock (`viewportStore.ts`, `RenderOrchestrator.ts`, `renderStore.ts`):**
   - Remove the `1e-12` hard zoom cap (unlocking down to `1e-1000`).
   - Add `panAndZoom(ndcDx, ndcDy, zoomFactor, sliceAngleDelta)` using `FloatExp` deltas so panning/zooming works at `1e-400+` without `f64` underflow.
   - Automatically escalate `auto` mode to `effectiveMathMode = 2` (`ComplexExp` perturbation + BLA) below `1e-11` for Mandelbrot/Julia ($z^2 + c$), and add `'perturbation'` to `renderMode`.
4. **UX Boundaries (`ApeironViewport.tsx`, `ApeironHUD.tsx`, `ApeironSettingsPanel.tsx`):**
   - Below `1e-12`, snap/lock `exponent = 2` and `sliceAngle ∈ {0, π/2}` (Mandelbrot or Julia), disable 4D/exponent controls with a clear tooltip/indicator, and format zoom with `floatExpFormat`.

## Verification Steps

- [x] Vitest unit tests cover `floatExpAdd`/`floatExpSub`, `DeepZoomOrchestrator` latest-only dispatch, and `viewportStore` deep-zoom locking & `1e-400` panning.
- [x] `npm run test:deep-zoom`, `npm run test:ui`, `npm run build`, `npm run lint`, and `cargo test` all pass.
