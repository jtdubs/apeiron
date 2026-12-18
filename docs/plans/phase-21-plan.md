# Phase 21: Deep-Zoom Quality & Exploration Polish — Work Plan

Operational batch plan for the remaining Phase 21 items from [docs/roadmap.md](../roadmap.md) (Smart Reference Selection already landed in `wuwtmxvv`).

- [ ] **Batch 1: WebGPU Histogram / Auto-Normalized Coloring**
  - **Objective**: Prevent washed-out gradients and Moiré color banding at deep zooms (where visible pixels span narrow high-iteration bands such as `20,000..25,000`) via a fast WebGPU compute histogram + CDF lookup pass over the G-Buffer before fragment resolve.
  - **Scope & Primary Files**:
    - `src/engine/shaders/escape/histogram.wgsl` (new compute shader: workgroup-shared atomic binning over active `drs_width × drs_height` G-Buffer region + prefix-sum CDF pass producing normalized `[0.0, 1.0]` `f32` LUT)
    - `src/engine/shaders/escape/core_render.wgsl` (sample CDF LUT with linear interpolation when `coloring_mode == 3.0`, preserving 3D DE topography, soft glow, and contours)
    - `src/engine/PassManager.ts` (dispatch histogram + CDF passes before resolve; keep `< 0.2ms` during `INTERACT`)
    - `src/ui/stores/renderStore.ts`, `src/ui/components/ApeironSettingsPanel.tsx`, `src/util/urlSync.ts` (add `'histogram'` coloring mode)
    - `tests/engine/` (headless Deno WebGPU compute test for histogram + CDF monotonicity on synthetic G-Buffer distributions including narrow `20,000..20,500` ranges)
  - **Key Invariants / Acceptance Criteria**:
    - Histogram + CDF pass runs strictly over the active `drs_width × drs_height` viewport region and produces a monotonically non-decreasing `[0.0, 1.0]` CDF LUT.
    - Existing coloring modes, 3D DE topography, soft glow, and contours remain unaffected.
    - All shared buffer layouts/offsets follow `schema/MemoryLayout.json` SSOT if uniforms/layouts change.
    - Headless Deno WebGPU test verifies CDF correctness on synthetic distributions; `npm run presubmit:tier1`, `npm run lint:wgsl`, `npm run test:deep-zoom`, and `npm run build` pass.
  - **Verification Tier**: Tier 2 (Headless WebGPU / Deno) + Tier 3 browser visual check (coloring smoothness at deep zoom & interactive pan responsiveness).
  - **Suggested Worktree Name**: `.worktrees/histogram-auto-coloring`

- [ ] **Batch 2: Deep-Zoom HUD, Full-Precision Coordinates & Bookmarks Gallery**
  - **Objective**: Make deep-zoom exploration effortless by exposing full arbitrary-precision coordinates beyond `f64`'s 15 digits, one-click share URL copy, a curated gallery of deep-zoom Mandelbrot/Julia presets, and an active math-tier status indicator.
  - **Scope & Primary Files**:
    - `src/ui/presets/deepZoomPresets.ts` (curated verified presets: Classic Mandelbrot `1.5`, Seahorse Valley `5e-14`, Needle minibrot `1e-45`, Misiurewicz antenna `1e-100` & `1e-400`, Julia repelling fixed-point spirals `1e-35` & `1e-100` for `c = -0.8 + 0.156i`)
    - `src/ui/components/ApeironHUD.tsx` (expandable/copyable full-precision readout of `anchorCr`, `anchorCi`, `anchorZr`, `anchorZi` when `zoomExp < 1e-12`, one-click "Copy Share URL" button with feedback, active math-tier badge `F32` / `DS` / `Perturb F32` / `Perturb Exp`, clear note when 4D slicing / variable exponents are locked below `1e-12`)
    - HUD / Settings drawer integration for the bookmarks gallery (clicking a preset invokes `setAnchorsAndDeltas(...)` with its `FloatExp` zoom)
    - `src/ui/presets/__tests__/` or `src/ui/components/__tests__/` (Vitest suite verifying every preset loads cleanly into `viewportStore` with valid `FloatExp` zoom and `calculateMaxIter`)
  - **Key Invariants / Acceptance Criteria**:
    - Zero React DOM in Hot Paths: HUD/presets use Zustand state only and never introduce `useState`/`useEffect` into per-frame render loops.
    - Every preset round-trips cleanly through `viewportStore` and URL serialization with valid `FloatExp` zoom and `calculateMaxIter`.
    - `npm run presubmit:tier1` and `npm run build` pass.
  - **Verification Tier**: Tier 3 (Interactive Browser / Visual) — Tier 1 Vitest + build + browser smoke-test checklist (preset switching, full-precision coordinate copy, share URL reload, tier badge transitions).
  - **Suggested Worktree Name**: `.worktrees/deep-zoom-hud-bookmarks`
