# Phase 22 Work Plan: Exploration Power-Tools & High-Res Export

Operational batch plan for **Phase 22** of [docs/roadmap.md](../roadmap.md):
1. **Box-Zoom**: Aspect-locked drag-rectangle zoom (modifier drag or toolbar toggle) for rapid deep-zoom navigation.
2. **Minibrot Nucleus Finder**: Arbitrary-precision Newton's method in `rust-math` to snap dead-center onto the nearest minibrot nucleus and report its period.
3. **High-Res Still Export (1080p / 4K / 8K PNG & WebP)**: Deterministic offscreen render-to-texture pipeline with full supersampling, independent of browser viewport dimensions (reusable foundation for post-launch video export).

---

## Batches

- [ ] **Batch 1: Aspect-Locked Box-Zoom Navigation**
  - **Scope & Primary Files**:
    - Create `src/util/boxZoom.ts` — pure geometry and coordinate-mapping helpers: aspect-locked drag-rectangle calculation (clamped to viewport bounds, minimum drag threshold), and conversion from screen rectangle to `(ndcDx, ndcDy, zoomFactor)` for `viewportStore.panAndZoom(...)`.
    - Create `src/util/__tests__/boxZoom.spec.ts` — unit tests covering aspect-ratio locking across all drag quadrants, clamping, threshold rejection, and exact NDC/scale mapping.
    - Update `src/ui/stores/viewportStore.ts` — add `interactionTool: 'pan' | 'box-zoom'` and `setInteractionTool`.
    - Update `src/ui/components/ApeironViewport.tsx` — initiate box-zoom on `Shift`+drag (keeping middle-mouse, `Alt`+drag, and `Ctrl`+drag for 4D slice rotation) or when `interactionTool === 'box-zoom'` (supporting both mouse and single-finger touch). Render the selection overlay (with a subtle center crosshair/reticle for fingertip aiming) via a `useRef<HTMLDivElement>` updated directly in `pointermove` (Zero React DOM in Hot Paths). Support `Escape` (keyboard) or touching a second finger (touch, handing off cleanly to 2-finger pinch-zoom) to cancel an active drag; commit via `viewportStore.getState().panAndZoom(...)` so box-zoom works seamlessly down to `1e-1000+`. Auto-return `interactionTool` to `'pan'` after a touch commit (`pointerType === 'touch'`) while keeping the desktop toolbar toggle sticky.
    - Update `src/ui/components/ApeironHUD.tsx` and `src/ui/components/ApeironHUD.css` — add Box-Zoom toolbar toggle button (and `B` keyboard shortcut) with active visual state and crosshair cursor feedback; add Vitest UI tests.
  - **Key Invariants / Acceptance Criteria**:
    - Zero React re-renders (`useState`) during pointer drag; overlay updates strictly via DOM ref style mutations.
    - Box-zoom preserves viewport aspect ratio exactly and commits through `FloatExp`-backed `panAndZoom`, retaining arbitrary deep-zoom precision (`< 1e-12` through `1e-1000+`).
    - Canceling with `Escape`, touching a second finger mid-drag, or releasing below the minimum drag threshold (`< 8px` mouse / `< 12px` touch) leaves viewport state untouched; touch commits auto-reset `interactionTool` to `'pan'`.
  - **Verification Tier**: Tier 3: Interactive Browser / Visual
  - **Suggested Worktree Name**: `.worktrees/phase22-box-zoom`

- [ ] **Batch 2: Arbitrary-Precision Minibrot Nucleus Finder (`rust-math`)**
  - **Scope & Primary Files**:
    - Create `rust-math/src/nucleus.rs` — arbitrary-precision Mandelbrot minibrot nucleus finder:
      - `FloatExp64` (`f64` mantissa + `i32` exponent) for tracking the derivative $dz_n/dc$ and computing the complex Newton step $\Delta c = z_p / (dz_p/dc)$ without overflowing `Fixed`'s 32-bit integer limb (since $|dz_p/dc| \sim 1/\text{zoom}$ can reach $10^{+1000}$), delivering 53-bit quadratic convergence per step.
      - Ball-arithmetic period detection in `Fixed` + `FloatExp` over the viewport search radius to identify candidate periods $p \le \text{max\_iter}$.
      - Arbitrary-precision Newton iteration ($z_{n+1} = z_n^2 + c$ in `Fixed`, updating $c \leftarrow c - \Delta c$ via `Fixed::from_f64_exp`), verifying convergence ($|z_p(c)| < \epsilon$), primitive period (rejecting proper divisors $d \mid p$ where $z_d(c) \approx 0$), and estimating minibrot radius (`size_exp`).
    - Update `rust-math/src/lib.rs` — expose `NucleusResult` struct and `find_minibrot_nucleus_wasm(...) -> Result<NucleusResult, JsValue>` returning full-precision decimal `cr`, `ci`, `period`, `size_m`, `size_exp`, and `converged`.
    - Update `docs/design/engine/deep-zoom.md` — document the hybrid `Fixed` + `FloatExp64` Newton nucleus finder and ball-arithmetic period detection.
  - **Key Invariants / Acceptance Criteria**:
    - Rust unit tests verify exact convergence on known Mandelbrot nuclei (period-1 `0+0i`, period-2 `-1+0i`, period-3 airplane `-1.7548776662466927...`, period-4), deep-zoom (`< 1e-30`) minibrot convergence without overflow, primitive-period verification, and clean `converged = false` behavior when no nucleus exists within the search radius.
    - `npm run presubmit:tier1` (including `wasm-pack`, Clippy, and `cargo test`) passes cleanly.
  - **Verification Tier**: Tier 1: Pure Host
  - **Suggested Worktree Name**: `.worktrees/phase22-nucleus-rust`

- [ ] **Batch 3: Nucleus Finder Worker RPC & HUD Integration**
  - **Scope & Primary Files**:
    - Update `src/engine/math-workers/deepZoom.worker.ts` — introduce a typed discriminated union (`type: 'deep-zoom' | 'find-nucleus'`) sharing the existing WASM instance; fold any residual `FloatExp` pan offset via `rebase_anchor` before invoking `find_minibrot_nucleus_wasm`.
    - Update `src/engine/DeepZoomOrchestrator.ts` and `src/engine/__tests__/DeepZoomOrchestrator.spec.ts` — add promise-based `findNucleus(...)` request routing with stale-response rejection and busy-state integration, without disrupting latest-only orbit dispatch.
    - Update `src/ui/stores/viewportStore.ts` — add transient nucleus status metadata (`lastNucleusResult: { period: number; converged: boolean } | null` and setter) and helper to snap dead-center onto arbitrary-precision `(cr, ci)` while preserving zoom (invalidating `hasDeepOrbit` so the fresh orbit computes immediately).
    - Update `src/ui/components/ApeironViewport.tsx`, `src/ui/components/ApeironHUD.tsx`, and `src/ui/components/ApeironHUD.css` — wire "Find Minibrot Nucleus" toolbar button (enabled on pure Mandelbrot $d=2$ C-plane; disabled with tooltip in Julia / non-$d=2$ / oblique 4D modes) and dismissible period status readout (e.g., `Nucleus P=37` or `No nucleus in view`); add Vitest tests.
  - **Key Invariants / Acceptance Criteria**:
    - All arbitrary-precision math stays strictly inside the Rust/WASM worker (zero JS big-number math).
    - Snapping to a nucleus clears residual pan/delta offsets and triggers a clean reference-orbit recomputation in deep zoom.
    - Concurrent navigation or repeated clicks safely supersede stale nucleus requests.
  - **Verification Tier**: Tier 3: Interactive Browser / Visual
  - **Suggested Worktree Name**: `.worktrees/phase22-nucleus-ui`

- [ ] **Batch 4: Headless Tiled Offscreen WebGPU Renderer**
  - **Scope & Primary Files**:
    - Update `src/engine/RenderFrameDescriptor.ts` and `src/engine/PassManager.ts` — add optional `skipHistogramDispatch?: boolean` (allowing a frozen global histogram CDF buffer to be reused across tiles) and `PassManager.destroy()` for deterministic GPU buffer/texture teardown.
    - Create `src/engine/OffscreenExporter.ts` — DOM-free, deterministic tiled WebGPU renderer operating solely on `(GPUDevice, shaders, targetWidth, targetHeight, MathContext, ThemeParams, DeepZoomOrbits, ExportOptions)`:
      - Partitions large outputs (1080p, 4K, 8K) into VRAM-safe tiles (e.g., max `1024×1024`, bounded by `device.limits.maxStorageBufferBindingSize` and `maxTextureDimension2D`), keeping peak VRAM `< 100 MB` even at 8K (`7680×4320`).
      - Maps each tile's sub-rect to exact per-tile camera offsets (`FloatExp` pan offsets in perturbation mode reusing the full-image reference orbit + BLA with zero per-tile Rust recomputation; `f64`/4D basis offsets in `f32`/`DS` modes).
      - Uses a deterministic 2D low-discrepancy subpixel jitter sequence (Halton / R2) for configurable supersampling (`1×`, `4×`, `8×`, `16×`), awaiting full deepening convergence (`isIterationTargetMet`) per sample.
      - In `coloringMode === 'histogram'`, runs a fast full-frame low-res pre-pass to lock the global `HistogramPass` CDF buffer before tiled resolve so tile boundaries are completely seamless.
      - Reads back resolved `rgba8unorm` tiles via `copyTextureToBuffer` (handling 256-byte `bytesPerRow` alignment) into a contiguous `Uint8ClampedArray`, with per-tile progress callback and `AbortSignal` cancellation.
    - Create `tests/engine/OffscreenExport.deno.ts` — headless Deno WebGPU tests verifying deterministic bit-identical output across repeated runs, tiled vs. untiled exact pixel parity, seamless histogram parity across tiles, and deep-zoom perturbation offscreen parity.
    - Update `docs/design/engine/webgpu-passes.md` — document the tiled offscreen render-to-texture export architecture and frozen global histogram pre-pass.
  - **Key Invariants / Acceptance Criteria**:
    - `OffscreenExporter` has zero DOM / `HTMLCanvasElement` dependencies and runs identically in Deno and browser WebGPU contexts (reusable foundation for post-launch video export).
    - Tiled rendering produces pixel-identical output to single-pass rendering for `iteration`, `banded`, `stripe`, `3d-topography`, `soft-glow`, and `contours`, and seam-free output for `histogram`.
    - All temporary `GPUTexture` and `GPUBuffer` allocations are deterministically destroyed on completion or cancellation.
  - **Verification Tier**: Tier 2: Headless WebGPU / Deno
  - **Suggested Worktree Name**: `.worktrees/phase22-offscreen-exporter`

- [ ] **Batch 5: High-Res Export UI & PNG/WebP Encoding**
  - **Scope & Primary Files**:
    - Create `src/util/imageEncode.ts` and `src/util/__tests__/imageEncode.spec.ts` — browser-side RGBA `Uint8ClampedArray` encoder to `image/png` and `image/webp` `Blob` (via `OffscreenCanvas` with `<canvas>` fallback), deterministic filename generator (resolution + zoom depth + extension), and download trigger.
    - Update `src/engine/initEngine.ts` and `src/ui/components/ApeironViewport.tsx` — expose an `exportStill(options, onProgress, signal)` method on `ApeironEngine` (or clean bridge using the active `GPUDevice` and uploaded deep-zoom orbit/BLA buffers) so exports never disturb the live viewport's G-Buffer or canvas dimensions.
    - Create `src/ui/components/ExportPanel.tsx` and integrate into `src/ui/components/ApeironSettingsPanel.tsx` as a new `'export'` tab (keeping `.hud-actions` uncluttered on narrow mobile screens):
      - Resolution presets: `1080p (1920×1080)`, `4K (3840×2160)`, `8K (7680×4320)`, and `Current Viewport`.
      - Format selector (`PNG` / `WebP` + WebP quality slider).
      - Supersampling selector (`1×`, `4×`, `8×`, `16×`).
      - Live tile progress bar, Cancel button (`AbortController`), and error/completion feedback.
    - Add Vitest tests for `ExportPanel` and export state/cancellation flows.
  - **Key Invariants / Acceptance Criteria**:
    - Export resolution is completely independent of browser window/canvas dimensions.
    - Live canvas remains uncorrupted before, during, and after export (including after mid-export cancellation).
    - Progress updates occur strictly per-tile (never per-frame RAF React state).
  - **Verification Tier**: Tier 3: Interactive Browser / Visual
  - **Suggested Worktree Name**: `.worktrees/phase22-export-ui`
