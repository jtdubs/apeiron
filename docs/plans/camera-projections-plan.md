# Work Plan: Track C — Camera Projections (2D Roll + Exponential Map)

Operational implementation plan for **Track C** of [docs/backlog/feature-analysis.md](../backlog/feature-analysis.md): unifying 2D screen-to-complex-plane transforms behind a single conformal projection seam supporting **2D Viewport Roll** and **Exponential Map (Log-Polar / Mercator View)** across all zoom depths.

## Locked Design Decisions

1. **Zero Top-Bar Chrome:** Controls live strictly inside a new **Camera** section of the existing Settings Drawer ([ApeironSettingsPanel.tsx](../../src/ui/components/ApeironSettingsPanel.tsx)) plus keyboard/pointer/touch gestures—deferring any top-bar HUD redesign.
2. **Conflict-Free Roll Gestures:** Because `Shift+Drag` is already bound to Box-Zoom and `Alt/Ctrl/Middle-Drag` to 4D Slice Rotation, Roll uses `Q`/`E` keys (`Shift+Q/E` fine, `R` reset—always guarding `!ctrlKey && !metaKey && !altKey` and non-editable focus), `Shift+Wheel` (handling macOS/browser `deltaY → deltaX` axis swap), 2-finger touch twist, and Settings Drawer degree scrubbing.
3. **Exponential Map Navigation (Tunnel-Scroll):** Horizontal drag and scroll wheel move along $\ln r$ (updating `zoomExp` via `Math.exp((-2 * Math.PI * dx) / rect.height)` for 1:1 pixel tracking), vertical drag rotates $\theta$ (updating `roll` via `(2 * Math.PI * dy) / rect.height` mod $2\pi$), the anchor $(c_r, c_i)$ remains locked as the log-polar pole (2-finger pinch passes `ndcDx = 0, ndcDy = 0`), and Box-Zoom is disabled while in Exponential Map mode (including the `B` shortcut and toolbar button). Switching back to Planar lands at the exact current `zoomExp` on that anchor.
4. **All-Tier Conformal Support & Shifted Exp Map Thresholds:** Exponential Map works across all zoom depths (`f32`, `DS`, and deep-zoom `ComplexExp` perturbation). Because the deep edge of a 16:9 Exp Map strip sits at $r_{\min} \approx \text{zoom} / 266$, auto-tier thresholds shift up by $10^3$ in `'expmap'` mode (`f32 → DS` at `zoom < 1e-2`, `DS → Perturb Exp` at `zoom < 1e-8` via `EXPMAP_PERTURB_THRESHOLD`). At deep zooms, Smart Reference Selection is disabled in Exp Map mode so the reference orbit stays on the exact pole, BLA `max_dc` widens to `zoom * exp(π * aspect)`, and perturbation routes directly to Tier 3 (`ComplexExp`) so the strip never underflows `f32`.
5. **Single Conformal Seam for DE & Normals:** Both Roll and Exponential Map are holomorphic/conformal maps. Applying local DE rescaling (`1 / |J|`) and normal rotation (`-arg(J)`) inside `core_compute.wgsl` (and storing the transformed terminal result into `checkpoint[pixel_id]`) keeps 3D lighting screen-fixed for both modes with **zero changes** to `core_render.wgsl` or `ResolveUniforms`.

---

## Implementation Batches

- [x] **Batch 1: SSOT Camera Layout & Rust Deep-Zoom Projection Bounds**
  - **Scope & Primary Files:**
    - `schema/MemoryLayout.json`: Add 4 aligned fields to `CameraParams` (`roll_cos: f32`, `roll_sin: f32`, `roll_angle: f32`, `projection_mode: u32`) while retaining the existing `pad: u32` (48 → 52 words / 208 bytes, 16-byte aligned).
    - `rust-math/src/orbit.rs`: Make `compute_max_dc_for_offset` rotation-safe (`|ref_offset| + hypot(aspect * zoom, zoom)`); add `compute_max_dc_expmap(zoom, aspect)` using `exp2` decomposition (overflow/underflow-free to `1e-1000+`); skip smart-reference viewport probing when `is_expmap == true` so the reference orbit stays locked to the exact pole (`ref_offset = (0, 0)`).
    - `rust-math/src/lib.rs`: Add `is_expmap: bool` to `compute_deep_zoom_payload` and select `compute_max_dc_expmap` when `is_expmap` is true.
    - Lockstep WASM caller updates (per AGENTS.md):
      - `src/engine/math-workers/deepZoom.worker.ts` & `src/engine/math-workers/OrbitLruCache.ts`: Thread `isExpmap?: boolean` into worker requests, WASM calls, and LRU cache keys; update `OrbitLruCache.ts::computeMaxDcForOffset` to match Rust's rotation-safe formula and add `computeMaxDcExpmap(zoomExp, aspect)` for `isEntryCompatible` and `put` when `isExpmap` is true.
      - `tests/engine/DeepZoomOracle.deno.ts`, `tests/engine/OffscreenExport.deno.ts`, `scripts/generateBookmarkThumbnails.ts`, `scripts/renderBookAssets.ts`: Pass `false` for the new `is_expmap` argument in lockstep.
    - `src/engine/PassManager.ts` & `tests/WebGPUTestHarness.ts`: Pass planar defaults (`roll_cos: 1.0`, `roll_sin: 0.0`, `roll_angle: 0.0`, `projection_mode: 0`) in `packCameraParams`.
    - Regenerate schema/WASM/WGSL artifacts via `npm run build:deps`.
    - `docs/design/engine/deep-zoom.md`: Document rotation-safe `max_dc`, Exponential Map pole lock, and strip `max_dc` sizing.
  - **Key Invariants / Acceptance Criteria:**
    - `CameraParams` layout stays 16-byte aligned (52 `u32` words / 208 bytes) across TS, Rust, and WGSL with zero hardcoded offsets.
    - Rust unit tests verify rotation-invariant `compute_max_dc_for_offset`, `compute_max_dc_expmap` accuracy at `1e-15` and `1e-500`, and `ref_offset == (0, 0)` when `is_expmap == true` even on an escaping anchor.
    - Vitest tests in `src/engine/__tests__/OrbitLruCache.spec.ts` confirm `isExpmap: false` and `isExpmap: true` never collide and that `isEntryCompatible` rejects under-sized Exp Map BLA entries when `aspect` or `zoomExp` widens.
  - **Verification Tier:** Tier 1 (`npm run presubmit:tier1`) + `npm run presubmit`.
  - **Suggested Worktree Name:** `.worktrees/camera-proj-schema-rust`

- [x] **Batch 2: Modular WGSL Conformal Projection & Headless WebGPU Verification**
  - **Scope & Primary Files:**
    - `src/engine/shaders/math/projection.wgsl` *(new)*: Standalone WGSL module defining `ProjectionSample`, `project_screen_to_plane(uv_x, uv_y, camera)`, and `apply_projection_escape_transform(ret, proj, max_iter, is_perturb_tia)`:
      - Zero-init guard: if `camera.roll_cos == 0.0 && camera.roll_sin == 0.0`, treat as `(1.0, 0.0)`; if `camera.scale_mantissa == 0.0`, fall back to `fe_from_f32(camera.scale)`.
      - Planar (`projection_mode == 0u`): rotates `(uv_x * aspect, uv_y)` by `(roll_cos, roll_sin)`, scales by `scale` / `scale_fe`, adds world `pan`. `de_scale_inv = 1.0`, normal rotation angle = `-roll`.
      - Exponential Map (`projection_mode == 1u`): `u_nat = uv_x * PI * aspect`, `theta = uv_y * PI + camera.roll_angle`; computes `exp_u_fe = fe_normalize(exp2(frac), k)` via `u_nat / ln(2) = floor + frac` so `r = fe_mul(scale_fe, exp_u_fe)` never overflows/underflows; adds `pan_x`/`pan_y` so HUD focus scrubbing stays live before worker rebase; computes `de_scale_inv = clamp(fe_to_f32(fe_div(fe_from_f32(1.0 / PI), exp_u_fe)), 0.0, 1e6)` (overflow-safe at extreme aspect ratios) and normal rotation angle = `-theta`.
      - `apply_projection_escape_transform`: for finite escaped pixels (`0 <= ret.x < max_iter`), scales `ret.y` (DE, skipped only when `coloring_mode == 1.0 && (math_compute_mode == 2u || math_compute_mode == 3u)` since perturbation TIA stores `avg_tia` in `ret.y` while `f32`/`DS` keep DE in `ret.y`) by `de_scale_inv` and rotates `(ret.z, ret.w)` by `-local_angle`.
    - `src/engine/shaders/escape/core_compute.wgsl`: Import `../math/projection.wgsl`, route all 4 math modes (`f32`, `DS`, `perturbation_f32`, `perturbation_exp`) through `project_screen_to_plane`, apply `apply_projection_escape_transform` to newly finalized pixels (`ret.x >= 0.0`), and write the transformed `ret` back into `checkpoint[pixel_id]` (`zx_hi = ret.x, zy_hi = ret.y, der_x = ret.z, der_y = ret.w, iter = -1.0`) so the terminal checkpoint fast-path returns the already-transformed result untouched without double-transforming or modifying `core_render.wgsl` or the 4 inner iteration kernels.
    - `src/engine/RenderFrameDescriptor.ts` & `src/engine/PassManager.ts`: Add optional `roll?: number` and `projectionMode?: 'planar' | 'expmap'` to `MathContext` and pack `roll_cos`, `roll_sin`, `roll_angle`, `projection_mode` in `PassManager`.
    - `tests/engine/CameraProjections.deno.ts` *(new)*: Headless WebGPU tests covering:
      - `90°` and `180°` Roll pixel-coordinate correspondence and screen-space normal rotation across `f32`, `DS`, `perturbation_f32`, and `perturbation_exp`.
      - Exponential Map pixel accuracy against planar reference evaluations at matching complex coordinates (shallow `f32` and `1e-40` `perturbation_exp` on a minibrot nucleus), $2\pi$ vertical wrap continuity, conformal DE scaling, multi-slice checkpoint continuation (verifying zero double-transform on terminal checkpoints), and tiled `OffscreenExporter` bit-identity for both Roll and Exp Map.
    - `docs/design/engine/webgpu-passes.md`: Document the conformal projection module in `core_compute.wgsl`.
  - **Key Invariants / Acceptance Criteria:**
    - Planar mode with `roll = 0` is bit-identical to pre-change output (all existing `DeepZoomOracle.deno.ts`, `OffscreenExport.deno.ts`, and Track B linear AA tests remain green).
    - All new headless WebGPU tests in `tests/engine/CameraProjections.deno.ts` pass, including `npm run lint:wgsl`.
  - **Verification Tier:** Tier 2 (`npm run presubmit`).
  - **Suggested Worktree Name:** `.worktrees/camera-proj-wgsl`

- [ ] **Batch 3: Host Camera State, Tier Routing, Box-Zoom Rotation & URL Serialization**
  - **Scope & Primary Files:**
    - `src/ui/stores/viewportStore.ts`: Add `ProjectionMode = 'planar' | 'expmap'`, `EXPMAP_PERTURB_THRESHOLD = floatExpFromNumber(1e-8)`, `roll: number` (radians wrapped to `(-π, π]`), `projectionMode: ProjectionMode`, and actions `setRoll`, `adjustRoll`, `resetRoll`, `setProjectionMode` (marking `hasDeepOrbit: false` when toggling projection and resetting `interactionTool: 'pan'` when entering `'expmap'`). Optional `roll`/`projectionMode` arguments on `setAnchorsAndDeltas` MUST preserve existing `state.roll`/`state.projectionMode` when `undefined` so HUD zoom/slice/exponent edits never wipe camera roll/projection.
    - `src/util/projection.ts` *(new)*: Pure coordinate helpers (`normalizeRoll`, `rotateScreenNdcToWorld`, `expMapDragToZoomAndRoll` using `zoomFactor = Math.exp((-2 * Math.PI * dx) / height)` and `deltaRoll = (2 * Math.PI * dy) / height`) keeping math decoupled from React/DOM.
    - `src/ui/stores/mathContextAdapter.ts` & `src/engine/ProgressiveRenderScheduler.ts`: Thread `roll` and `projectionMode` through `buildMathContext` and `contextsEqual` so roll/projection updates cleanly invalidate the temporal FSM.
    - `src/engine/mathTier.ts`: Accept optional `projectionMode` on `MathTierViewportInput`; when `projectionMode === 'expmap'`, shift auto-tier thresholds up (`f32 → DS` at `zoom < 1e-2`, `DS → Perturb` at `zoomExp < EXPMAP_PERTURB_THRESHOLD = 1e-8`) and route Exp Map perturbation directly to Tier 3 (`2`, `Perturb Exp`) so the deep end of a log-polar strip never underflows `f32`.
    - `src/util/boxZoom.ts`: Accept optional `roll` in `boxRectToViewportTransform` so box-zooming on a rolled viewport targets the exact rotated world center.
    - `src/util/urlSync.ts`: Serialize optional `rl` (roll radians, omitted when `0`) and `pm` (`'expmap'`, omitted when `'planar'`) in `SerializedState.v`; in `deserializeState`, explicitly pass `state.v.rl ?? 0` and `state.v.pm === 'expmap' ? 'expmap' : 'planar'` to `setAnchorsAndDeltas` so legacy URLs reset cleanly.
    - Tests: Unit tests in `src/util/__tests__/projection.spec.ts` *(new)*, `src/util/__tests__/boxZoom.spec.ts`, `src/util/__tests__/urlSync.spec.ts`, `src/engine/__tests__/mathTier.spec.ts`, `src/engine/__tests__/ProgressiveRenderScheduler.test.ts`, and `src/ui/stores/__tests__/mathContextAdapter.spec.ts`.
  - **Key Invariants / Acceptance Criteria:**
    - `normalizeRoll` wraps arbitrary angles into `(-π, π]` cleanly with `-0` normalized to `0`.
    - `resolveEffectiveMathMode` shifts thresholds for `'expmap'` (`1e-2` / `1e-8`) and returns `2` (`Perturb Exp`) instead of `3` (`Perturb F32`) whenever `projectionMode === 'expmap'` and perturbation is active.
    - `setAnchorsAndDeltas` preserves `roll` and `projectionMode` when optional args are omitted; URL round-trip preserves non-zero `roll` and `'expmap'`, while legacy URLs without `rl`/`pm` restore to `roll = 0`, `projectionMode = 'planar'`.
  - **Verification Tier:** Tier 1 (`npm run presubmit:tier1`).
  - **Suggested Worktree Name:** `.worktrees/camera-proj-state`

- [ ] **Batch 4: Interactive Gestures, Deep-Zoom Worker Wiring & Settings Drawer Camera UI**
  - **Scope & Primary Files:**
    - `src/ui/components/ApeironViewport.tsx`:
      - Planar mode: rotate pan drags, cursor-anchored wheel zoom, 2-finger pinch offset, and box-zoom commit deltas by `roll` via `rotateScreenNdcToWorld`.
      - Roll gestures (Planar & Exp Map):
        - `Shift+Wheel`: read `Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX` (handles macOS/browser `Shift+Wheel` axis swap) to smoothly adjust `roll` with `INTERACT_SAFE` → `STATIC` debounce.
        - Keyboard: `Q`/`E` keys (`±5°`, `Shift` for `±1°`), `R` reset roll—strictly checking `!e.ctrlKey && !e.metaKey && !e.altKey` and `!isEditableTarget(e.target)` (never hijacking `Ctrl+R`/`Cmd+R`), with `INTERACT_SAFE` → `STATIC` debounce.
        - Touch: 2-finger twist (`Math.atan2(p2.y - p1.y, p2.x - p1.x)` delta → `+deltaRoll`) alongside pinch-zoom.
      - Exponential Map mode: horizontal drag and scroll wheel adjust `zoomExp` along $\ln r$ via `expMapDragToZoomAndRoll`; vertical drag adjusts `roll` mod $2\pi$; 2-finger pinch passes `ndcDx = 0, ndcDy = 0` so the pole stays locked; Box-Zoom (`Shift+Drag` and `box-zoom` tool) is disabled.
      - Deep-Zoom worker & export wiring: pass `isExpmap: s.projectionMode === 'expmap'` into `getLatestDeepOrbitRequest` (using `EXPMAP_PERTURB_THRESHOLD` when `isExpmap`, and also invalidating when `isExpmap && (aspect > liveOrbitAspect + 1e-4 || s.zoomExp.exp > lastOrbitZoomExp)`) and `exportStill` (`computeExportOrbit`); include `projectionMode` in `captureNavSnapshot` so toggling projection cancels any stale nucleus search.
    - `src/ui/components/ApeironHUD.tsx`:
      - Add `projectionMode` to `HUDMathTierBadge`'s `useShallow` selector so the badge accurately reflects shifted Exp Map tiers (`DS` / `Perturb Exp`).
      - Disable the Box-Zoom toolbar button and `B` keyboard shortcut while `projectionMode === 'expmap'`.
    - `src/ui/components/ApeironSettingsPanel.tsx` & `src/ui/components/ApeironHUD.css`:
      - Add a **Camera** section inside the `Controls` tab (zero top-bar chrome): `Planar` / `Exp Map` segmented toggle, `Roll (°)` `ScrubbableNumber` (`-180` to `180`, step `1`) + `Reset` button, and a concise contextual hint when `Exp Map` is active.
    - `src/ui/components/__tests__/CameraControls.spec.tsx` *(new)*: Vitest/RTL tests verifying Settings Drawer Camera controls (projection switch, roll scrub, roll reset), Box-Zoom button disablement in Exp Map, and keyboard shortcut modifier/input guards.
    - `docs/backlog/feature-analysis.md`: Mark Track C implemented and note the Settings Drawer + shortcut UX.
  - **Key Invariants / Acceptance Criteria:**
    - Zero React state in hot render/pointer loops (`useRef` + Zustand `getState()` only).
    - `Shift+Drag` Box-Zoom, `Alt/Ctrl/Middle-Drag` 4D Slice Rotation, and `Ctrl+R`/`Cmd+R` browser reload remain unbroken.
    - Toggling `Planar` ↔ `Exp Map` on a deep-zoom nucleus re-computes the pole-locked orbit and renders cleanly; exporting a still preserves both `roll` and `projectionMode`.
    - Browser smoke-test checklist included in handoff summary covering Roll gestures, Exp Map tunnel-scrolling, 3D lighting stability under Roll/Exp Map, and 4K tiled export.
  - **Verification Tier:** Tier 3 (Interactive Browser / Visual — `npm run presubmit` + independent `/review` + browser smoke-test checklist).
  - **Suggested Worktree Name:** `.worktrees/camera-proj-ui`
