# Track E — Precision Landmark Targeting Work Plan

Operational batch plan for **Track E (Precision Landmark Targeting)**, refined from [docs/backlog/feature-analysis.md](../backlog/feature-analysis.md) (with the macro-only Interactive Orbit Overlay intentionally omitted to keep Apeiron focused on deep-zoom exploration and zero-clutter UX).

## Goals & Architectural Invariants

- **Strict Execution Domains (`AGENTS.md` #2):** All arbitrary-precision Newton solvers, renormalization size estimation, and ball-arithmetic candidate detection live strictly in `rust-math/` (WASM). TypeScript handles only coordinate offset orchestration, worker multiplexing, Zustand state, and UI presentation.
- **Zero React DOM in Hot Paths (`AGENTS.md` #1):** Keep `ApeironViewport` zero-state (extract `<CanvasContextMenu />` as a separate leaf component driven by a lightweight callback/store or ref-isolated trigger). No React state in per-frame render loops.
- **No Backwards-Compatibility Shims (`AGENTS.md`):** When generalizing `NucleusStatus` → `LandmarkResult` or worker request/response types, update all call sites and `.spec.*` tests in lockstep in the same batch.
- **Zero Net New Top-Bar Buttons:** Upgrade the existing crosshair icon into a compact "Find Landmark" popover, upgrade the existing `hud-nucleus-status` floating pill with size readout + `[Dive]` action, and add a canvas right-click context menu for click-to-target (working in Zen Mode too).
- **Navigation History & Roll/Projection Awareness:** Every snap and dive records a navigation history snapshot (`recordNavigationSnapshot()`), and `diveToMinibrot` promotes deep-zoom render mode (`promoteRenderModeForDeepZoom`). Click-to-target accounts for viewport `aspect` and 2D `roll` (`src/util/projection.ts`), and landmark targeting is gated to pure Mandelbrot planar mode (`isPureMandelbrotPlane(exponent, sliceAngle) && projectionMode === 'planar'`).

---

## Batch Sequence

- [ ] **Batch 1: Rust Math & WASM — Minibrot Size Estimation, Dive Refinement & Misiurewicz Solver**
  - **Scope & Primary Files:**
    - `rust-math/src/nucleus.rs` — Make `FixedIterScratch` (and `FloatExp64` / `ComplexExp64`) `pub(crate)` for reuse; extend `NucleusSearchResult` with `size: FloatExp` computed via renormalization scale $r_{\text{size}} = 1 / |b \cdot l|$ where $b = \prod_{n=1}^{p-1} 2 z_n$ ($b = 1$ for $p = 1$) and $l = \partial z_p / \partial c$ in `ComplexExp64`; add `refine_minibrot_nucleus(c_r, c_i, period, target_zoom)` to perform fast high-precision Newton refinement at `frac_limbs_for_zoom(target_zoom) + 1` before diving.
    - `rust-math/src/misiurewicz.rs` *(new cohesive module)* — Implement arbitrary-precision Misiurewicz spiral-center finder ($f^{q+p}(0; c) = f^q(0; c)$, strictly **$q \ge 2, p \ge 1$**, since $q = 1 \implies z_p = 0$ is a periodic nucleus):
      - Two-stage bounded ball-arithmetic $(q, p)$ candidate detector in `Fixed` + `FloatExp` around `(c_r, c_i)` within `search_radius`:
        1. Cap orbit storage (`MAX_MISIUREWICZ_STEPS = 4096`, halting early when `r_j > 2.0` or `|z_j| > 4.0`) and candidates (`MAX_CANDIDATES = 24`).
        2. Store `Fixed` orbit points `(zx, zy)` alongside `(zx_f64, zy_f64, r_fe)` for indices $i \ge 1$ ($q = i + 1 \ge 2, p = j - i \ge 1$). Run a fast `f64` pre-filter (`|z_j + z_i|_f64 <= r_j_f64 + r_i_f64 + 1e-12`) to reject non-overlapping pairs in $O(1)$; only when the pre-filter passes, compute exact `Fixed::add_into` to compare `|z_j + z_i|` against `r_j + r_i` in `FloatExp` (eliminating catastrophic cancellation below `1e-16`).
      - Deflated arbitrary-precision Newton's method solving $g(c) = z_{q+p-1}(c) + z_{q-1}(c) = 0$ with $g'(c) = dz_{q+p-1}/dc + dz_{q-1}/dc$ in `ComplexExp64` (eliminating the trivial periodic/lower-preperiod factor $z_{q+p-1} - z_{q-1}$).
      - Strictness & primitivity verification (confirm $q \ge 2$ is minimal pre-period and $p \ge 1$ is minimal period, and drift $\le 2 \cdot \text{search\_radius}$).
    - `rust-math/src/lib.rs` — Register `pub mod misiurewicz;`; extend `NucleusResult` WASM struct with `size_m: f32` and `size_exp: i32`, and add `search_radius_scale: Option<f32>` (defaulting to `1.0` when `None` so existing TS callers continue compiling cleanly in Batch 1) to `find_minibrot_nucleus_wasm`; add `refine_minibrot_nucleus_wasm` (formatting output `cr`/`ci` decimal places from `target_zoom`) and `find_misiurewicz_wasm` (`MisiurewiczResult` with `cr`, `ci`, `preperiod`, `period`, `converged`, and `search_radius_scale: Option<f32>`).
  - **Key Invariants / Acceptance Criteria:**
    - `NucleusSearchResult.size` accurately estimates known minibrot sizes (period-1 cardioid $\approx 1.0$, period-2 bulb $\approx 0.5$, period-3 airplane $\approx 0.019$, period-4 minibrots, and a deep `< 1e-30` minibrot) without `f64` overflow/underflow.
    - `refine_minibrot_nucleus` refines a coarse nucleus (computed at `1e-10`) down to `< 1e-35` target zoom in $\le 8$ Newton steps with residual $|z_p| < 2^{-100}$.
    - `find_misiurewicz` converges accurately on canonical Misiurewicz points: $c = -2$ ($q=2, p=1$), $c = i$ ($q=2, p=2$), $c \approx -1.54368901 + 0i$ ($q=3, p=1$), $c \approx -0.10109636 + 0.95628651i$ ($q=4, p=1$), and a deep spiral Misiurewicz point below `1e-25`, while rejecting periodic nuclei (e.g., $c = 0$, $c = -1$) and non-convergent open regions.
    - All Rust unit tests (`cargo test`), Clippy, `cargo fmt --check`, WASM build (`npm run build:deps`), and full `npm run presubmit` pass.
  - **Verification Tier:** Tier 1: Pure Host (verified with full `npm run presubmit`).
  - **Suggested Worktree Name:** `.worktrees/track-e-rust-landmarks`

- [ ] **Batch 2: Worker, Orchestrator, Store & Bridge — Unified Landmark Targeting Plumbing**
  - **Scope & Primary Files:**
    - `src/util/projection.ts` & `src/util/__tests__/projection.spec.ts` — Add a pure helper `screenNdcToComplexOffset(ndcX, ndcY, aspect, roll, zoomExp)` using Apeiron's canonical NDC convention (`ndcX` in `[-1, 1]` left→right, `ndcY` in `[-1, 1]` bottom→top, i.e., `ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1)`), delegating rotation to `rotateScreenNdcToWorld(ndcX * aspect, ndcY, roll)` and scaling by `zoomExp` in `FloatExp`.
    - `src/engine/math-workers/deepZoom.worker.ts` — Extend `FindNucleusRequest`/`Response` with `sizeExp: FloatExp`, `targetOffsetX?: FloatExp`, `targetOffsetY?: FloatExp`, and `searchRadiusScale?: number` (folding `panOffset` then `targetOffset` sequentially via `rebase_anchor` before calling WASM); add `RefineNucleusRequest`/`Response` and `FindMisiurewiczRequest`/`Response` handlers (always calling `.free()` on WASM result structs).
    - `src/engine/DeepZoomOrchestrator.ts` & `src/engine/__tests__/DeepZoomOrchestrator.spec.ts` — Generalize the in-flight landmark request slot so `findNucleus`, `refineNucleus`, and `findMisiurewicz` share latest-only superseding + `cancelPendingLandmark()` (updating all callers in lockstep, no legacy aliases).
    - `src/ui/stores/viewportStore.ts` & `src/ui/stores/__tests__/viewportStore.spec.ts` *(new topical test)* — Replace `NucleusStatus` / `lastNucleusResult` / `snapToNucleus` with generalized `LandmarkResult` (`kind: 'nucleus' | 'misiurewicz'`, `period`, `preperiod`, `sizeExp: FloatExp | null`, `converged`, `cr`, `ci`), `lastLandmarkResult`, `setLastLandmarkResult`, `snapToLandmark`, and `diveToMinibrot(cr, ci, targetZoomExp, period, sizeExp)` (which calls `promoteRenderModeForDeepZoom(targetZoomExp, 'planar')` before jumping so manual `f32`/`ds` modes upgrade cleanly).
    - `src/engine/engineBridge.ts` — Extend `EngineBridgeHandlers` with `findNucleus(targetNdc?: { x: number; y: number })`, `findMisiurewicz(targetNdc?: { x: number; y: number })`, and `diveToMinibrot()`.
    - `src/ui/components/ApeironViewport.tsx` — Wire up the new `engineBridge` handlers (`findNucleus`, `findMisiurewicz`, `diveToMinibrot` with async `refineNucleus` guarded by `navigationGeneration`), enforcing `isPureMandelbrotPlane && projectionMode === 'planar'` and calling `recordNavigationSnapshot()` on every snap and dive.
    - Lockstep updates to `src/ui/components/ApeironHUD.tsx` and existing test suites:
      - `src/ui/components/__tests__/ApeironHUD.spec.tsx`
      - `src/ui/components/__tests__/ApeironViewport.spec.tsx`
      - `src/ui/components/__tests__/CameraControls.spec.tsx`
      - `src/ui/components/__tests__/ExportPanel.spec.tsx`
      - `src/ui/stores/__tests__/mathContextAdapter.spec.ts`
  - **Key Invariants / Acceptance Criteria:**
    - `screenNdcToComplexOffset` with non-zero `roll` and non-1:1 `aspect` computes the exact rotated complex-plane offset matching `core_compute.wgsl` / `projection.wgsl` / `boxZoom.ts`.
    - Repeated or overlapping landmark requests (`findNucleus`, `findMisiurewicz`, `refineNucleus`) supersede prior ones (resolving superseded promises to `null`), and user navigation cancels pending searches cleanly.
    - `snapToLandmark` and `diveToMinibrot` push navigation history entries so `Alt+←` / Back cleanly restores the pre-snap/pre-dive viewport, and `diveToMinibrot` calls `promoteRenderModeForDeepZoom(targetZoomExp, 'planar')`.
    - `diveToMinibrot` computes a framing zoom (`~4 * sizeExp`, placing the minibrot at ~25% viewport width, clamped to `[MIN_DEEP_ZOOM_EXP, MAX_ZOOM_EXP]`) and refines `(cr, ci)` via `refineNucleus` before jumping.
    - Full `npm run presubmit` passes.
  - **Verification Tier:** Tier 1: Pure Host (verified with full `npm run presubmit`).
  - **Suggested Worktree Name:** `.worktrees/track-e-landmark-plumbing`

- [ ] **Batch 3: UI & Docs — Right-Click Context Menu, Landmark Popover, Dive Pill & Docs Sync**
  - **Scope & Primary Files:**
    - `src/ui/components/CanvasContextMenu.tsx` *(new zero-hot-path leaf component)* & `src/ui/components/ApeironViewport.tsx` — Guard `onPointerDown` in `ApeironViewport.tsx` to ignore secondary mouse clicks (`if (e.pointerType === 'mouse' && e.button === 2) return;`) so right-click never triggers panning, ADRS downscale, or stuck pointer capture. Wire `onContextMenu` to open `<CanvasContextMenu />` at the pointer coordinates (clamped inside viewport bounds, dismissed on outside click, `Esc`, wheel, or pointer pan):
      - `Snap to Minibrot Nucleus` → `engineBridge.findNucleus({ x: ndcX, y: ndcY })`
      - `Snap to Spiral Center (Misiurewicz)` → `engineBridge.findMisiurewicz({ x: ndcX, y: ndcY })`
      - Automatically suppressed outside pure Mandelbrot planar mode; works seamlessly in Zen Mode (`H`).
    - `src/ui/components/ApeironHUD.tsx` & `src/ui/components/ApeironHUD.css`:
      - Convert the existing crosshair button (`hud-find-nucleus-btn` → `hud-landmark-btn`) into a compact **Find Landmark** popover (zero new top-bar buttons!) containing `Find Minibrot Nucleus (N)` and `Find Spiral Center (M)`, plus global keyboard shortcuts `N` and `M` (respecting `isEditableTarget` and pure Mandelbrot planar guard).
      - Upgrade the floating status pill in `hud-overlay-tray` to display:
        - Nucleus found: `Nucleus P=<p> · ~<formatted size>` + `[Dive]` button (shown when `sizeExp` is valid and target framing zoom is deeper than current `zoomExp`) + `[✕]`
        - Misiurewicz found: `Spiral q=<q>, p=<p>` + `[✕]`
        - Not found: `No nucleus in view` / `No spiral center in view` + `[✕]`
    - `src/ui/components/__tests__/ApeironHUD.spec.tsx` & `src/ui/components/__tests__/CanvasContextMenu.spec.tsx` *(new topical test)* — Verify popover actions, `N`/`M` shortcuts, `[Dive]` pill visibility/action, and right-click context menu behavior & `button === 2` pan guard.
    - `docs/backlog/feature-analysis.md` — Update Track E to reflect Precision Landmark Targeting (marked complete) and move Interactive Orbit Overlay to Deliberately Deferred / Out of Scope.
    - `docs/design/interface/user-experience.md` — Document right-click landmark targeting, the Find Landmark popover, and the Dive-to-Minibrot status pill.
  - **Key Invariants / Acceptance Criteria:**
    - Zero net new buttons in the docked top HUD bar.
    - `ApeironViewport` remains zero-state (no `useState` added to the canvas owner).
    - Right-clicking the canvas does not initiate panning or ADRS downscaling, opens the context menu clamped to viewport bounds, dismisses cleanly on `Esc`/click-outside/navigation, and works in Zen Mode (`H`).
    - Keyboard shortcuts `N` and `M` trigger center-based Nucleus and Misiurewicz search; disabled when not in pure Mandelbrot planar mode or when typing in an input.
    - Clicking `[Dive]` in the status pill invokes `engineBridge.diveToMinibrot()` and is hidden when the minibrot is already larger than the current viewport framing.
    - Full `npm run presubmit` passes, plus a concrete Tier 3 browser smoke-test checklist is provided in the handoff.
  - **Verification Tier:** Tier 3: Interactive Browser / Visual (verified with full `npm run presubmit` + independent `/review` + browser smoke-test checklist).
  - **Suggested Worktree Name:** `.worktrees/track-e-landmark-ui`
