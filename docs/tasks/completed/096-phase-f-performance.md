---
status: closed
---

# Task 096: Phase F — Tier 2 Native `f32` Perturbation, `ComplexExp` Fast-Path & Zero-Stall Accumulation

## Objective

Maximize real-time deep-zoom GPU performance on hardware WebGPU adapters by:
1. Adding **Tier 2 native hardware `f32` perturbation + linear BLA** (`math_compute_mode == 3u`) for `1e-11` to `1e-28` (~5×–10× faster than software `ComplexExp`).
2. Optimizing **`ComplexExp` + BLA** (`complex_exp.wgsl`, `perturbation_exp.wgsl`) for `1e-28` to `1e-1000+` (branchless `fe_ldexp_fast` + BLA-before-`ce_add` hoisting).
3. Eliminating redundant `mapAsync` wait frames in `RenderOrchestrator` when `stepLimit >= paletteMaxIter`, allowing 16× R2 accumulation passes to run back-to-back at native refresh rate.

## Relevant Design Docs

- [Deep Zoom Architecture](../design/engine/deep-zoom.md)
- [Best Practices](../process/best-practices.md)

## Requirements

1. **`complex_exp.wgsl` & `perturbation_exp.wgsl` Optimization:**
   - Add branchless `fe_ldexp_fast` for `|shift| <= 126` in `ce_normalize` and `ce_add`.
   - Hoist linear BLA lookup before `ce_add(z_ref, dz)` when `ref_iter > 0u` and `dz.exp < z_ref.exp - 3` (cannot escape or rebase while `|dz| << |z_ref|`).
2. **Tier 2 Native `f32` Perturbation (`perturbation_f32.wgsl`, `math_compute_mode == 3u`):**
   - Pure native `vec2<f32>` perturbation (`dz`, `dc`, `z_ref`) + inline Zhuoran rebasing + linear BLA (using `r_sq` or `length(dz)` without `dz^2` underflow down to `1e-28`).
   - Overflow-proof scaled `der` (`vec2<f32>` + `der_exp: i32`) for crisp DE lighting and normals.
3. **Orchestration (`RenderOrchestrator.ts`, `PassManager.ts`):**
   - Route `1e-28 <= zoomExp < 1e-11` (Mandelbrot/Julia $z^2+c$ with `hasDeepOrbit`) to `effectiveMathMode = 3` (Tier 2 `f32` perturbation + BLA), and `< 1e-28` to `effectiveMathMode = 2` (`ComplexExp` perturbation + BLA).
   - Pass `isTargetMet || stepLimit >= state.paletteMaxIter` during `STATIC` so single-pass frames don't stall waiting for `mapAsync`.
4. **Layer 3 Oracle Verification (`DeepZoomOracle.deno.ts`):**
   - Verify Tier 2 (`mode == 3`) pixel-for-pixel against the Rust arbitrary-precision oracle (BLA-off and BLA-on) across `1e-15`, `1e-25`, Mandelbrot rebasing, and Julia rebasing.

## Verification Steps

- [x] `npm run test:deep-zoom` passes all Tier 2 (`mode == 3`) AND Tier 3 (`mode == 2`) oracle + BLA differential tests.
- [x] `npm run build`, `npm run test:ui`, `npm run lint`, and `cargo test` all pass.
