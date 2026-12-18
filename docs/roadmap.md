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

## Phase 22: Ultra-Deep Performance & Creative Expansions

- [ ] **Karatsuba Multiplication (`rust-math/src/fixed.rs`)**: Sub-quadratic fixed-point multiplication for `1e-400`–`1e-1000+` reference orbit speed.
- [ ] **Reference-Orbit Periodicity & Interior Bounds**: Limit-cycle / periodicity detection for fast interior early-out in perturbation mode.
- [ ] **Burning Ship Deep Zoom**: `diffabs` perturbation identity with `ComplexExp` + inline rebasing.
- [ ] **Orbit Traps**: Headless geometric orbit-trap shaders (point, line, cross, circle) and UI controls.
- [ ] **Stochastic Scatter Engine (Buddhabrot / Nebulabrot)**: WebGPU compute density-accumulation pipeline for Buddhabrot/Nebulabrot rendering.
- [ ] **Cinematic Deep-Zoom Flythrough Studio**: Waypoint log-space camera interpolation and browser WebCodecs video export (see [docs/backlog/animation.md](backlog/animation.md)).
