# Phase 21: Deep-Zoom Quality & Exploration Polish — Work Plan

Operational batch plan for the remaining Phase 21 items from [docs/roadmap.md](../roadmap.md) (Smart Reference Selection already landed in `wuwtmxvv`).

- [x] **Batch 1: WebGPU Histogram / Auto-Normalized Coloring**
  - **Objective**: Prevent washed-out gradients and Moiré color banding at deep zooms (where visible pixels span narrow high-iteration bands such as `20,000..25,000`) via a fast 3-stage WebGPU compute histogram + CDF lookup pass over the active G-Buffer before fragment resolve.
  - **Scope & Primary Files**:
    - `schema/MemoryLayout.json` (define `HISTOGRAM_BINS` and shared histogram metadata/header struct via SSOT; run `npm run build:schema`)
    - `src/engine/shaders/escape/histogram.wgsl` (new modular compute shader with 3 stages over active `drs_width × drs_height` G-Buffer region: (1) min/max reduction via `atomicMin`/`atomicMax` on `bitcast<u32>(iter)` excluding diagnostic sentinels `iter < 0.0`, interior/yielded `iter >= compute_max_iter`, and `NaN`; (2) workgroup-shared atomic binning of `(iter - min_iter) / span` into `HISTOGRAM_BINS` bins merged to global bins; (3) prefix-sum CDF producing normalized `[0.0, 1.0]` `f32` LUT + header metadata `min_iter`, `inv_span`, `total_escaped`)
    - `src/engine/shaders/escape/core_render.wgsl` (sample CDF LUT with linear interpolation when `params.coloring_mode > 2.5` — checked before `> 1.5` — preserving 3D DE topography, soft glow, and contours; guard `total_escaped == 0` and single-iteration frames against `NaN`/`Inf`)
    - `src/engine/PassManager.ts` (set `ResolveUniforms.coloring_mode = 3.0` ONLY; keep `AccumulationPass` override `coloringModeConst = desc.theme?.coloringMode === 'stripe' ? 1.0 : 0.0` so `'histogram'` reuses the smooth-iteration compute pipeline; initialize CDF buffer on creation; skip histogram dispatch when `coloringMode !== 'histogram'`; keep `< 0.2ms` during `INTERACT`)
    - Lockstep caller updates for `PassManager` / `initEngine` shader wiring (`src/engine/initEngine.ts`, `src/ui/components/ApeironViewport.tsx`, `tests/engine/compileShaderHelper.ts`, `tests/WebGPUTestHarness.ts`, `tests/engine/*.deno.ts`, `src/ui/components/__tests__/ApeironViewport.spec.tsx`)
    - `scripts/bundleShaders.js`, `scripts/lintWgsl.ts`, `package.json` (register `histogram.wgsl` in bundler & WGSL linter, and wire the new headless Deno histogram test into `npm run test:engine` / `npm run presubmit`)
    - `src/ui/stores/renderStore.ts`, `src/ui/components/ApeironSettingsPanel.tsx`, `src/util/urlSync.ts` (add `'histogram'` coloring mode)
    - `tests/engine/Histogram.deno.ts` (headless Deno WebGPU compute test verifying min/max + histogram + CDF monotonicity on synthetic G-Buffer distributions including narrow `20,000..20,500` bands, all-interior frames, single-iteration frames, and sentinel exclusion)
  - **Key Invariants / Acceptance Criteria**:
    - Histogram + CDF pass runs strictly over the active `drs_width × drs_height` viewport region, produces a monotonically non-decreasing `[0.0, 1.0]` CDF LUT without `NaN`/`Inf` on degenerate frames, and has zero dispatch overhead when `coloringMode !== 'histogram'`.
    - `AccumulationPass` override `coloring_mode` never receives `3.0` (preserves smooth-iteration `.r` channel in F32/DS and avoids compute pipeline recompilation).
    - Existing coloring modes, 3D DE topography, soft glow, and contours remain unaffected.
    - All shared histogram constants/layouts live in `schema/MemoryLayout.json` SSOT.
    - Headless Deno WebGPU test runs in `npm run presubmit`; `npm run presubmit` and `npm run build` pass.
  - **Verification Tier**: Tier 2 (Headless WebGPU / Deno) + Tier 3 browser visual check (coloring smoothness at deep zoom & interactive pan responsiveness).
  - **Suggested Worktree Name**: `.worktrees/histogram-auto-coloring`

- [ ] **Batch 2: Deep-Zoom HUD, Full-Precision Coordinates & Bookmarks Gallery**
  - **Objective**: Make deep-zoom exploration effortless by exposing full arbitrary-precision coordinates beyond `f64`'s 15 digits, one-click share URL copy, a curated gallery of verified deep-zoom Mandelbrot/Julia presets, and an active math-tier status indicator.
  - **Scope & Primary Files**:
    - `src/engine/mathTier.ts` (or shared pure helper used by both `src/engine/RenderOrchestrator.ts` and `src/ui/components/ApeironHUD.tsx`): extract `resolveEffectiveMathMode(viewportState, renderState)` as SSOT for active math-tier badge (`F32` / `DS` / `Perturb F32` / `Perturb Exp`) without RAF-to-React polling.
    - `src/ui/presets/deepZoomPresets.ts` (curated oracle-verified presets: Classic Mandelbrot `1.5`, Seahorse Valley `5e-14`, Needle minibrot / Period-3 cusp `1e-45`, Misiurewicz antenna `1e-100` & `1e-400`, Julia repelling fixed-point spirals `1e-35` & `1e-100` for `c = -0.8 + 0.156i` with `>= |log10(zoom)| + 15` decimal digits for irrational coordinates; when applying a preset with `zoomExp < 1e-11`, reset `renderStore.renderMode` from `'f32'`/`'ds'` to `'auto'`).
    - `src/ui/components/ApeironHUD.tsx` (expandable/copyable full-precision readout of `anchorCr`, `anchorCi`, `anchorZr`, `anchorZi` when `zoomExp < 1e-12`; guard/disable 6-digit f64 `HUDCoordinates` scrubbers when `isDeepZoomLocked(zoomExp)` is true; one-click "Copy Share URL" button calling `serializeState()` synchronously + updating `history.replaceState` to avoid the 500ms debounce hazard; active math-tier badge + optional worker-busy indicator; explicit disabled state & lock note on both `HUDLens` and `HUDEquation` below `1e-12`).
    - HUD / Settings drawer integration for the bookmarks gallery (clicking a preset invokes `setAnchorsAndDeltas(azr, azi, acr, aci, dzr, dzi, dcr, dci, zoom, sliceAngle, exponent)` with its `FloatExp` zoom).
    - `src/ui/presets/__tests__/` and `src/ui/components/__tests__/` (Vitest suite verifying every preset loads cleanly into `viewportStore` with valid `FloatExp` zoom, `calculateMaxIter`, URL round-trip, and `renderMode` reset; plus Rust/WASM or headless verification that deep presets have non-trivial mixed escape+bounded pixels at target zoom).
  - **Key Invariants / Acceptance Criteria**:
    - Zero React DOM in Hot Paths: HUD/presets/math-tier badge use pure Zustand state + shared pure helper and never introduce `useState`/`useEffect` into per-frame render loops.
    - Every irrational deep-zoom preset has `>= |log10(zoom)| + 15` decimal digits and produces mixed escaping+bounded pixels at its target zoom.
    - Every preset round-trips cleanly through `viewportStore` and URL serialization with valid `FloatExp` zoom and `calculateMaxIter`.
    - `npm run presubmit` and `npm run build` pass.
  - **Verification Tier**: Tier 3 (Interactive Browser / Visual) — Tier 1/2 presubmit + build + browser smoke-test checklist (preset switching, full-precision coordinate copy, share URL reload, tier badge transitions, lock notes).
  - **Suggested Worktree Name**: `.worktrees/deep-zoom-hud-bookmarks`
