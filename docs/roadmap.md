# Apeiron Roadmap

Strategic phased roadmap for **Apeiron**. Active batch execution plans live in [docs/plans/README.md](plans/README.md) and are deleted once landed on `main`.

---

## Completed Milestones (Phases 1–20)

* **Foundation, Headless WebGPU & Testing (Phases 1–4):** Vite/React/Zustand scaffold, DOM-free `initEngine()` WebGPU wrapper, `rust-math` WASM core, Deno headless WebGPU test harness, 4D parameter-space slicing, and deferred G-Buffer resolve pipeline.
* **Rendering, Aesthetics & Controls (Phases 6–10):** Distance Estimation & 3D spatial lighting, Triangle Inequality Average (stripe rendering), variable exponents, HUD toolbar & mobile ergonomics, URL state deep-linking, and progressive multi-frame rendering.
* **Performance, FSM & Telemetry (Phases 14–18):** Zero-resize Adaptive Dynamic Resolution Scaling (ADRS), typed `RenderFrameDescriptor`, frame-time telemetry & GTKWave-style analyzer UI, execution checkpointing, `ProgressiveRenderScheduler` FSM formalization, SSOT `schema/MemoryLayout.json` codegen, modularized WGSL shaders with compute unit tests, and unified pipeline specialization.
* **Deep Zoom v2 — First-Principles Architecture (Phases 5, 11, 19–20):** `FloatExp` / `ComplexExp` extended-exponent coordinates (beyond `f64` underflow to `1e-400+`), dynamic binary fixed-point Rust orbit engine, inline Zhuoran rebasing, WebGPU linear Bilinear Approximation (BLA) acceleration, 3-layer Rust↔GPU differential oracle tests, latest-only WebWorker orchestration, Tier 2 native `f32` perturbation fast-path, and zero-stall accumulation.

---

## Phase 21: Deep-Zoom Quality & Exploration Polish

*Active plan: [docs/plans/phase-21-plan.md](plans/phase-21-plan.md)*

- [x] **Smart Reference Selection**: 5×5 viewport probing & deepest-escaping reference selection (`rust-math` + worker + GPU parity tests).
- [ ] **WebGPU Histogram / Auto-Normalized Coloring**: Workgroup-shared compute histogram + CDF LUT pass over the G-Buffer before fragment resolve to eliminate deep-zoom banding.
- [ ] **Deep-Zoom HUD, Full-Precision Coordinates & Bookmarks Gallery**: Expandable full-precision coordinate readout (`< 1e-12`), one-click Share URL copy, curated deep-zoom Mandelbrot/Julia presets, and active math-tier badge.

---

## Phase 22: Exploration Power-Tools & High-Res Export

- [ ] **Box-Zoom**: Aspect-locked drag-rectangle zoom (modifier drag or toolbar toggle) for rapid deep-zoom navigation.
- [ ] **Minibrot Nucleus Finder**: Arbitrary-precision Newton's method in `rust-math` to snap dead-center onto the nearest minibrot nucleus and report its period.
- [ ] **High-Res Still Export (1080p / 4K / 8K PNG & WebP)**: Deterministic offscreen render-to-texture pipeline with full supersampling, independent of browser viewport dimensions (reusable foundation for post-launch video export).

---

## Phase 23: Ultra-Deep Engine Performance (`1e-100` → `1e-1000+`)

- [ ] **Karatsuba Multiplication (`rust-math/src/fixed.rs`)**: Sub-quadratic fixed-point multiplication for fast reference orbit computation at `1e-300`–`1e-1000+`.
- [ ] **Reference-Orbit Periodicity & Interior Early-Out**: Limit-cycle / periodicity detection in `rust-math` to halt redundant reference iterations inside minibrots and accelerate interior pixels.
- [ ] **WebWorker Orbit & BLA LRU Cache**: Cache recently computed reference orbits and BLA tables in the worker for instant bookmark jumps, zoom-out, and navigation undo/redo.

---

## Phase 24: Fractal Math & Shading Expansions

- [ ] **Orbit Traps**: Headless geometric orbit-trap shaders (point, line, cross, circle, Pickover stalks) across all math tiers, reusing the G-Buffer auxiliary channel.
- [ ] **Interior Coloring**: Minimum-$|z|$ and trap-distance interior shading so bounded minibrot interiors render with rich structure instead of flat black.
- [ ] **Tricorn (Mandelbar) Deep Zoom**: Arbitrary-depth quadratic perturbation ($\bar{z}^2 + c$) with inline Zhuoran rebasing and BLA.
- [ ] **Burning Ship Deep Zoom**: `diffabs` perturbation identity with `ComplexExp`, inline rebasing, and sign-crossing-safe BLA.
- [ ] **Custom Palette / Gradient Editor**: Live color-stop, phase-offset, and cycling controls with Share URL serialization.

---

## Phase 25: Launch Readiness & Test Hygiene

- [ ] **Non-WebGPU Browser Fallback UX**: Graceful WebGPU adapter/feature detection with clear user-facing guidance and browser setup tips instead of raw initialization errors.
- [ ] **Legacy Test Cleanup**: Resolve the `f32` ULP golden drift in `tests/engine.deno.ts` and clean up any remaining stale test debt.
- [ ] **Release Verification**: Final cross-browser smoke pass and SemVer release prep.

---

## Post-Launch Backlog

- [ ] **Cinematic Deep-Zoom Animator & Video Export**: "Dive to Here" logarithmic zoom movies (orbit reuse / ring-zooming) and full multi-waypoint Sequence Studio with client-side WebCodecs MP4/WebM export (see [docs/backlog/animation.md](backlog/animation.md)).
- [ ] **Stochastic Scatter Engine (Buddhabrot / Nebulabrot)**: Standalone WebGPU compute atomic density-accumulation pipeline for Buddhabrot/Nebulabrot rendering.
- [ ] **Live Julia Preview PiP**: Interactive corner/split preview of the corresponding Julia set while hovering over the Mandelbrot plane.
