# Boundary, Anchoring & Pipeline Remediation Work Plan

Operational batch plan remediating all findings (1 P0, 9 P1, 6 P2, 3 P3) and boundary test coverage gaps from the focused strategy-boundary & anchoring audit. Pressure-tested against codebase ground truth.

## Execution Principles

- **Sequential Linear Integration:** Each batch runs in its own `.worktrees/<slug>` workspace on top of the latest `main`, passes `npm run presubmit` and an independent `/review` (`APPROVE`), and lands cleanly onto local `main`.
- **SSOT & Zero Backwards Compatibility:** Any `CameraParams` / `CameraScaleParams` uniform changes go through `schema/MemoryLayout.json` (explicitly padded to 16-byte multiples) + `npm run build:deps` with all callers updated in lockstep.
- **Data-First Regression Tests:** Every bug fix lands in the same batch as a deterministic Tier 1 or Tier 2 regression test that would fail before the fix. New Deno test files MUST be registered in `package.json`'s `test:engine` script.

---

## Batches

- [x] **Batch 1: Anchor Epoch Guard, Coordinate Sync & Orbit Invalidation**
  - **Scope & Primary Files:**
    - `src/engine/DeepZoomOrchestrator.ts`:
      - Add monotonic `minValidOrbitRequestId` + `invalidateInFlightOrbit()` so stale in-flight worker replies from a prior discrete navigation are dropped before `onPayloadReady` (still clearing `orbitInFlight` and dispatching `hasPendingOrbit`).
      - Add lightweight promise-based `rebaseAnchor(input)` request multiplexed over the shared WASM worker (for `.kfr` export anchor folding).
    - `src/engine/math-workers/deepZoom.worker.ts` & `src/engine/engineBridge.ts`:
      - Add `rebase-anchor` worker message handler calling WASM `rebase_anchor` for non-zero `panOffsetX/Y`, exposed via `engineBridge.rebaseAnchor(...)`.
    - `src/ui/stores/viewportStore.ts`:
      - Add monotonic `anchorResetVersion` counter incremented **only** on discrete resets (`setAnchorsAndDeltas`, `snapToLandmark`, `diveToMinibrot`, `navigateBack`, `navigateForward`, `setProjectionMode`, and `isJulia` plane flips — never on continuous pan/zoom).
      - In `applyDeepOrbitAnchor`: preserve active-plane `delta* = floatExpToNumber(nextPanOffsetX/Y)` instead of zeroing all 4 deltas unconditionally (keeping orthogonal plane `delta*` intact).
      - In `panAndZoom` / `updateViewport`: keep `panOffsetX/Y` consistent with plane transitions (`sliceAngle` crossing Mandelbrot↔Julia or snapping at `isDeepZoomLocked`), reset `hasDeepOrbit = false`, and bump `anchorResetVersion` when `isJulia` flips.
      - In `navigateBack` / `navigateForward`: call `promoteRenderModeForDeepZoom(target.zoomExp, target.projectionMode)`.
    - `src/ui/components/ApeironViewport.tsx`:
      - Wire `invalidateInFlightOrbit()` to `anchorResetVersion` changes (NOT `navigationGeneration`, which increments on continuous pan/zoom). Also include `anchorZr`/`anchorZi` in `captureNavSnapshot()`.
      - Replace scattered `lastOrbitMaxIter`/`lastOrbitZoomExp`/`liveOrbitAspect`/`liveOrbitIsExpmap` with a cohesive `dispatchedOrbitMeta` → `liveOrbitMeta = { isJulia, isExpmap, aspect, zoomExp, maxIter }` promoted **only** inside `onPayloadReady` (so worker errors never suppress retries).
      - Trigger orbit/BLA rebuild when `!s.hasDeepOrbit || isJulia !== live.isJulia || isExpmap !== live.isExpmap`, or when `STATIC` and `(hasResidualPan || s.paletteMaxIter > live.maxIter || aspect > live.aspect + 1e-4 || floatExpCompare(s.zoomExp, live.zoomExp) > 0 || Math.abs(s.zoomExp.exp - live.zoomExp.exp) >= 4)`.
      - Reuse the same `liveOrbitMeta` validity check in `exportStill`.
    - `src/util/urlSync.ts`, `src/util/kfrFormat.ts`, `src/ui/components/ExportPanel.tsx`:
      - Serialize optional `px`/`py` (`[mantissa, exp]`) in `SerializedState.v` when `panOffsetX/Y` is non-zero and restore in `applySerializedState`; call `promoteRenderModeForDeepZoom` when `state.r?.rm` is omitted.
      - Make `ExportPanel.handleExportKfr` `async`: fast-path synchronously when `panOffsetX/Y` are both zero, otherwise fold non-zero `panOffsetX/Y` via `engineBridge.rebaseAnchor(...)` before calling `formatKfr`.
    - Tests: `src/engine/__tests__/DeepZoomOrchestrator.spec.ts`, `src/ui/stores/__tests__/viewportStore.spec.ts`, `src/util/__tests__/urlSync.spec.ts`, `src/ui/components/__tests__/ExportPanel.spec.tsx`, plus a dedicated multi-step anchor/rebase sequence invariant test (`src/ui/stores/__tests__/anchorInvariants.spec.ts`).
  - **Key Invariants / Acceptance Criteria:**
    - A late worker reply for Location A arriving after a discrete navigation to Location B never overwrites `anchor*`, `panOffset*`, or `navigationHistory`.
    - Continuous panning while an orbit is in flight does NOT drop the in-flight orbit and keeps `delta*` synchronized with residual `panOffset*`.
    - Planar window widening (`aspect` growth), centered zoom-out (`zoomExp > live.zoomExp`), and Mandelbrot↔Julia `sliceAngle` flips trigger orbit/BLA rebuilds.
    - Worker error does not poison `liveOrbitMeta` or suppress retry.
    - Multi-step sequence test (`pan -> in-flight rebase -> concurrent pan -> zoom out across 1e-11 -> sliceAngle flip -> history back/forward`) preserves exact complex center invariants.
  - **Verification Tier:** Tier 1 (`npm run presubmit:tier1`)
  - **Suggested Worktree Name:** `.worktrees/fix-anchor-orbit-lifecycle`

- [x] **Batch 2: Interactive / DRS Pipeline Hardening**
  - **Scope & Primary Files:**
    - `schema/MemoryLayout.json` + `npm run build:deps`: Promote `CameraScaleParams` into `schema/MemoryLayout.json` as an 8-word (32-byte, 16-byte aligned) struct: `render_scale: f32`, `debug_view_mode: f32`, `cached_layers: u32`, `drs_width: u32`, `drs_height: u32`, `pad1: u32`, `pad2: u32`, `pad3: u32`.
    - `src/engine/AdaptiveDRS.ts`: Expose `getScale(): number` so `RenderOrchestrator` can read current scale without calling `update()` on stale timestamps.
    - `src/engine/RenderOrchestrator.ts`:
      - Gate `this.adrs.update(timing.gpuMs)` on `hasFreshTiming` (calling `this.adrs.getScale()` when `!hasFreshTiming`).
      - Clamp `renderDpr = Math.max(1, window.devicePixelRatio || 1)` and `snapshotRenderScale = Math.min(1.0, adrsScale / renderDpr)`.
    - `src/engine/PassManager.ts` & `src/engine/shaders/escape/core_render.wgsl`:
      - Remove standalone `struct CameraScaleParams` in `core_render.wgsl` (now imported from generated `layout.wgsl`) and manual `ArrayBuffer(16)` packing in `PassManager.ts` (use generated `packCameraScaleParams` / `CameraScaleParams_BYTE_LENGTH`, initializing defaults with safe non-zero `drs_width: 1, drs_height: 1`).
      - Clamp `renderWidth = Math.max(1, Math.min(width, Math.floor(width * desc.command.renderScale)))` and `renderHeight` symmetrically in `PassManager.render()`.
      - Clamp `coord` in `fs_main`, `fs_commit_cached`, and `fs_accum_linear` to `vec2<i32>(0, 0) .. vec2<i32>(i32(max(camera_scale.drs_width, 1u)) - 1, i32(max(camera_scale.drs_height, 1u)) - 1)` (eliminating both DRS right/bottom stale texels and `OffscreenExporter` odd edge tile `fwidth()` bleed).
    - Tests: `src/engine/__tests__/RenderOrchestrator.spec.ts`, `src/engine/__tests__/AdaptiveDRS.spec.ts`, plus headless WebGPU DRS edge-clamp test in `tests/engine.deno.ts` (`101×77` canvas at `renderScale = 0.125` and `0.333`, asserting zero stale right/bottom border texels).
  - **Key Invariants / Acceptance Criteria:**
    - `devicePixelRatio < 1.0` (e.g., `0.75`) never yields `renderScale > 1.0` or `drs_width > width`.
    - Stale unchanged `timing.sampleId` never causes repeated ADRS drops or premature recovery.
    - Fractional `renderScale` on non-multiple dimensions produces zero stale right/bottom edge pixels across `fs_main`, `fs_commit_cached`, and `fs_accum_linear`.
  - **Verification Tier:** Tier 2 (`npm run presubmit`)
  - **Suggested Worktree Name:** `.worktrees/fix-drs-pipeline-edges`

- [x] **Batch 3: Perturbation & `ComplexExp` Shader Precision Fixes**
  - **Scope & Primary Files:**
    - `schema/MemoryLayout.json` + `npm run build:deps`: Add `bla_max_dc_m: f32`, `bla_max_dc_exp: i32`, plus explicit `pad2: u32`, `pad3: u32` to `CameraParams` (padding from 52 words / 208 bytes to 56 words / 224 bytes for 16-byte WebGPU uniform alignment).
    - `rust-math/src/lib.rs`, `src/engine/math-workers/deepZoom.worker.ts`, `src/engine/math-workers/OrbitLruCache.ts`, `src/engine/PassManager.ts`, `src/ui/components/ApeironViewport.tsx`, and Deno test callers (`tests/engine/DeepZoomOracle.deno.ts`, `tests/engine/OffscreenExport.deno.ts`, `tests/engine/CameraProjections.deno.ts`):
      - Expose `bla_max_dc_m` and `bla_max_dc_exp` from `DeepZoomPayload` (already computed as `max_dc` in `compute_deep_zoom_payload`), cache in `OrbitLruCache`, and pack into `CameraParams`.
    - `src/engine/mathTier.ts`: Gate `canUseF32Perturb` on `!isExpmap && zoomExp.exp >= (isJulia ? -55 : -93)` so Julia Tier 2 never hits `f32` squaring FTZ collapse (`< 1e-19`).
    - `src/engine/shaders/escape/perturbation_f32.wgsl`:
      - Tighten BLA `a_exp` guard (`node.a_exp < 70 && node.a_exp > -40 && node.b_exp < 110`) to eliminate `complex_mul(a, der)` `Inf`/`NaN` overflow and contracting underflow.
      - Add downward `der` renormalization (`|| (d_inf > 0.0 && d_inf < 1e-16)`) matching `perturbation_exp.wgsl`.
      - Gate Mandelbrot BLA skips on `|dc| <= bla_max_dc` (when `camera.bla_max_dc_m > 0.0`).
    - `src/engine/shaders/escape/perturbation_exp.wgsl`:
      - Gate Mandelbrot BLA skips on `|dc| <= bla_max_dc` (when `camera.bla_max_dc_m > 0.0`).
      - Align Fast-path C exit guard (`dz_inf < 2.5e-14`) with `dz.exp >= -44` (`2^-45 ≈ 2.84e-14`) to eliminate entry/exit thrash.
    - `src/engine/shaders/math/complex_exp.wgsl`: Fix `ce_normalize` fast-path (`raw_exp > 0 && raw_exp < 253` and `raw_exp == 255 -> ce_zero()`).
    - `docs/design/engine/deep-zoom.md`: Update Tier 2 Julia handoff note and `bla_max_dc` guard.
    - Tests: `src/engine/__tests__/mathTier.spec.ts`, `tests/engine/DeepZoomOracle.deno.ts` (Julia `1e-22` Tier 3 routing & oracle parity; `ce_normalize` `raw_exp == 253, 254, 255` unit test; `perturbation_f32` high-`a_exp` BLA finite DE/normal test; `|dc| > bla_max_dc` pan-without-rebase safety test).
  - **Key Invariants / Acceptance Criteria:**
    - `unit_test_complex_exp` proves `ce_normalize` handles `2^126` (`raw_exp=253`), `2^127` (`raw_exp=254`), and `Inf`/`NaN` (`raw_exp=255`) with zero corruption.
    - Julia deep zoom at `1e-22` routes to Tier 3 (`Perturb Exp`) and matches the Rust oracle without FTZ collapse.
    - `perturbation_f32` produces finite non-zero DE/normals across high-iteration BLA skips and never takes invalid BLA skips when `|dc| > bla_max_dc`.
  - **Verification Tier:** Tier 2 (`npm run presubmit`)
  - **Suggested Worktree Name:** `.worktrees/fix-perturbation-shader-precision`

- [ ] **Batch 4: Tier-Handoff Parity, Aspect-Aware ExpMap Thresholds & DS Cardioid Fix**
  - **Scope & Primary Files:**
    - `src/engine/shaders/math/polynomial.wgsl`, `src/engine/shaders/escape/standard_iteration.wgsl`, `src/engine/shaders/escape/perturbation_f32.wgsl`, `src/engine/shaders/escape/perturbation_exp.wgsl`:
      - Unify Tier 1 (`f32`/`DS`) escape radius to `256.0` and smooth-iter formula to `iter + 1.0 - log(max(log_zn / log(2.0), 1e-6)) / log(2.0)`.
      - Unify DE convention across **all 4 tiers** to `0.5 * |z| * ln(|z|) / (|der| * scale)` (preserving shallow-zoom `ResolveVisualCraft`/`LinearAA` contrast by adding the `0.5` factor to `perturbation_f32.wgsl` and `perturbation_exp.wgsl`).
      - Track `der_exp: i32` in `standard_iteration.wgsl` (`f32` and `DS`) using the existing `CheckpointState.der_exp` field instead of clamping `|der|` at `1e18`.
      - Gate `+ 1.0` derivative term on `camera.is_julia == 0u` in `polynomial.wgsl` and `standard_iteration.wgsl`.
      - Fix `calculate_mandelbrot_iterations_ds` `is_interior_analytic` check (use DS arithmetic or a conservative `1e-5` inset margin so Seahorse/Elephant valley boundaries never quantize to `f32` blocks).
    - `src/ui/stores/viewportStore.ts`, `src/engine/mathTier.ts`, `src/ui/stores/renderModeHelper.ts`, `src/engine/RenderOrchestrator.ts`, `src/ui/components/ApeironViewport.tsx`, `src/ui/components/ApeironHUD.tsx`, `src/ui/components/ApeironSettingsPanel.tsx`:
      - Pass optional `aspect` (default `1.0`) into `resolveEffectiveMathMode`, `isWaitingForInitialOrbit`, and `promoteRenderModeForDeepZoom` (supplied from `canvasWidth / canvasHeight`, `cssWidth / cssHeight`, and `engineBridge.getViewportResolution()`), comparing ExpMap's effective left-edge scale `zoom * exp(-π * aspect)` against planar thresholds.
      - Tune `PLANAR_DS_THRESHOLD` (`1e-3`) and `DEEP_ZOOM_PERTURB_THRESHOLD` (`1e-10`) for 4K/5K + 16× AA ULP headroom.
    - `tests/engine.deno.ts` (update inline `f64` reference loops at lines 696, 784 from `<= 4.0` to `<= 256.0`), `tests/artifacts/cached_gpu_result_f32.json` (refresh via `UPDATE_SNAPSHOTS=true` for unified `R² = 256.0` / smooth-iter), `src/engine/__tests__/mathTier.spec.ts`, `src/ui/components/__tests__/CameraControls.spec.tsx`, and `package.json` (register `tests/engine/TierSeamParity.deno.ts` in `test:engine`).
    - New topical Deno suite `tests/engine/TierSeamParity.deno.ts`: 4K-equivalent `16×16` cropped tile via `tile_offset`/`full_width` verifying `F32 ↔ DS`, `DS ↔ Perturb F32`, `Perturb F32 ↔ Perturb Exp`, DS cardioid boundary (`-0.75 + 0i`, `0.25 + 0i`), and widescreen `21:9` ExpMap parity against Rust/`f64` oracle.
  - **Key Invariants / Acceptance Criteria:**
    - Adjacent tiers at every handoff seam agree on `(smooth_iter, de, nx, ny)` within tight tolerance with zero discontinuity jumps.
    - DS mode near `-0.75 + 0i` and `0.25 + 0i` has zero `f32`-quantized cardioid/bulb artifacts.
    - `16:9` and `21:9` ExpMap views escalate to DS/Perturb before left-edge pixel spacing drops below 1 ULP.
  - **Verification Tier:** Tier 2 (`npm run presubmit`)
  - **Suggested Worktree Name:** `.worktrees/fix-tier-seam-parity`

- [ ] **Batch 5: Cross-Tier Stripe/TIA Coloring Unification**
  - **Scope & Primary Files:**
    - `src/engine/shaders/escape/standard_iteration.wgsl` & `src/engine/shaders/math/polynomial.wgsl`:
      - Unify Tier 0 (`f32`) and Tier 1 (`DS`) `tia_sum` accumulation to the exact Stripe Average formula used in Tier 2/3: `0.5 + 0.5 * sin(3.0 * atan2(z.y, z.x))`, divided by `max(iter, 1.0)` in `get_escape_data` (working identically across Mandelbrot, Julia, and deep zoom).
    - `src/engine/shaders/escape/perturbation_f32.wgsl` & `src/engine/shaders/escape/perturbation_exp.wgsl`:
      - Output normalized Stripe Average (`avg_tia`) in `ret.x` and preserve `de` in `ret.y` when `coloring_mode == 1.0`; skip BLA when `coloring_mode == 1.0` so every iteration contributes to `tia_sum` accurately.
    - `src/engine/shaders/escape/core_compute.wgsl` & `src/engine/shaders/math/projection.wgsl`:
      - Remove `is_perturb_tia` workaround from `core_compute.wgsl` and remove the `is_perturb_tia: bool` parameter from `apply_projection_escape_transform` in `projection.wgsl` (all 4 tiers now preserve `de` in `ret.y`).
    - `src/engine/shaders/escape/core_render.wgsl`: Confirm `coloring_mode == 1.0` consumes `ret.x` for color and `ret.y` for surface shading (`de`) uniformly across all 4 tiers.
    - Tests: Add 4-tier Stripe Average Deno regression test in `tests/engine/TierSeamParity.deno.ts` verifying non-flat, bounded `[0, 1]` stripe output in `ret.x`, valid finite `de` in `ret.y`, and cross-tier parity across `F32`, `DS`, `Perturb F32`, and `Perturb Exp`.
  - **Key Invariants / Acceptance Criteria:**
    - Stripe mode produces smooth, coherent `[0, 1]` coloring and intact 3D topography/AO/contour `de` across all 4 math tiers with cross-tier parity (no flat solid DS, no aliased rainbow noise in Perturb).
  - **Verification Tier:** Tier 2 (`npm run presubmit`)
  - **Suggested Worktree Name:** `.worktrees/fix-stripe-tia-unification`

- [ ] **Batch 6: Curated Bookmark GPU Smoke Matrix & `OffscreenExporter` Full-Tier Parity**
  - **Scope & Primary Files:**
    - `package.json`: Register `tests/engine/BookmarkMatrix.deno.ts` in `test:engine`.
    - New topical Deno test suite `tests/engine/BookmarkMatrix.deno.ts`: Exercises all 19 curated presets in `src/ui/presets/deepZoomPresets.ts` through their actual `resolveEffectiveMathMode` tier (including deep-zoom Rust WASM orbits for deep presets and interactive ADRS `renderScale = 0.125`), asserting zero `NaN`/`Infinity`, valid escaped/interior classification, and non-blackout visibility.
    - `tests/engine/OffscreenExport.deno.ts`: Add tiled vs untiled parity tests for **DS (mode 1)**, **Perturb F32 (mode 3)**, odd-dimensioned `161×111` `contours` mode (verifying zero seam/edge `fwidth()` bleed), and 1× `OffscreenExporter` vs live `PassManager` parity.
  - **Key Invariants / Acceptance Criteria:**
    - All 19 curated presets render cleanly headlessly on their active math tier without `NaN`s or blackouts.
    - `OffscreenExporter` achieves bit-identical tiled vs untiled parity across all 4 math tiers (`F32`, `DS`, `Perturb F32`, `Perturb Exp`) and odd edge dimensions.
  - **Verification Tier:** Tier 2 (`npm run presubmit`)
  - **Suggested Worktree Name:** `.worktrees/test-bookmark-matrix-and-export-parity`
