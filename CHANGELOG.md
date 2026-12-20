# Changelog

All notable changes to **Apeiron** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.2] - 2026-12-19

### Fixed
- **Planar Precision Handoff**: Raised the planar `F32` → `DS` auto-mode threshold (`PLANAR_DS_THRESHOLD`) from `1e-5` to `5e-4` so HiDPI/4K desktop viewports transition to Double-Single precision before `f32` ULP quantization appears (fixing Feigenbaum Point artifacts near `~1.2e-5`).

### Changed
- **Dependencies & Tooling**: Applied non-breaking `npm audit` dependency updates and added `mise` configuration.

## [0.2.1] - 2026-12-19

### Changed
- **Runtime & Toolchain**: Upgraded Node.js to **26 LTS** across Nix (`flake.nix`), GitHub Actions CI/Pages/Release workflows, and `@types/node`.
- **Dependencies**: Updated React (`19.3.1`), Zustand (`5.1.0`), Vite (`8.4.4`), Vitest (`5.1.2`), `@testing-library/jest-dom` (`8.0.0`), `jsdom` (`31.3.0`), ESLint (`10.17.0`), `typescript-eslint` (`8.76.0`), Prettier (`3.10.3`), `@webgpu/types` (`0.1.74`), `wesl-link` (`0.7.29`), Rust transitive crates in `Cargo.lock`, and GitHub Actions (`actions/checkout@v7`, `actions/setup-node@v7`, `actions/configure-pages@v6`, `actions/upload-pages-artifact@v5`, `actions/deploy-pages@v5`, and `wasm-pack` via `taiki-e/install-action@v2`).

### Fixed
- **Lint & React Hooks Hygiene**: Resolved ESLint 10 `no-useless-assignment` and `eslint-plugin-react-hooks` 7.1 `refs` / `set-state-in-effect` warnings in `RenderOrchestrator`, `ScrubbableNumber`, and `DeepZoomOracle`.

## [0.2.0] - 2026-12-19

### Added
- **Visual Craft & Real-Time Shading (Track A)**: Modular Log-DE distance estimation, OKLCH perceptually uniform palettes, 3D relief shading, anti-aliased contours, palette randomizer, zero-DOM 60fps color cycling scheduler, and resolve-only fast path for instant post-process and palette updates.
- **Hybrid Post-Coloring Linear AA & Live G-Buffer Cache (Track B)**: Post-coloring linear RGB accumulation for crisp anti-aliasing and an adaptive K-layer live G-buffer cache enabling 60fps AA color cycling without recomputation.
- **Conformal Camera Projections (Track C)**: Exponential Map (Mercator) conformal projection across Rust math, WGSL shaders, deep-zoom worker, and URL state, paired with smooth `requestAnimationFrame` keyboard roll and a reorganized 4-tab settings drawer.
- **Interop & Navigation History (Track D)**: Kalles Fraktaler (`.kfr`) parser and serializer, versioned scene metadata embedded in PNG `iTXt` chunks, drag-and-drop and clipboard paste scene import, and a viewport navigation back/forward history stack with keyboard shortcuts.
- **Precision Landmark Targeting (Track E)**: Arbitrary-precision minibrot nucleus finder, minibrot size estimation, dive refinement pill, Misiurewicz solver, and right-click / touch long-press landmark popover.
- **High-Res Still Export**: Headless tiled offscreen WebGPU renderer with PNG and WebP still export UI.
- **Bookmarks Navigator & Navigation Ergonomics**: Full-screen bookmarks gallery with headless-rendered WebGPU thumbnails and expanded catalog, aspect-locked box-zoom, viewport-proportional HUD focus/zoom scrubbing, slim docked top HUD bar, math inspector, docked mobile bottom bar, clean fullscreen mode, Apeiron favicon, and non-WebGPU browser fallback UX.

### Performance
- **Deep-Zoom & GPU Acceleration**: Zero-allocation Karatsuba multiplication for `Fixed`, reference-orbit periodicity detection and contraction interior early-out, periodic cycle BLA, tightened BLA entry gates, `f32` hot-loop promotion, 8×8 compute workgroups, byte-budgeted Orbit & BLA LRU cache, double-buffered completion staging, and dynamic iteration budget ceilings.

### Fixed
- **Rendering & Interactivity**: Added GPU backpressure, wall-clock frame-timing fallback, non-black perturbation panning, and an orbit-loading scrim.
- **Double-Single Precision**: Used a bitwise bitcast XOR barrier in WGSL `opaque_f32` and full Double-Single differences for Brent cycle detection.
- **Pipeline & Dev Tooling**: Prevented stale checkpoint and completion reads on cold-pipeline bookmark jumps, and configured Vite dev watcher to ignore worktrees and generated outputs.

## [0.1.0] - 2026-12-18

### Added
- **Deep Zoom v2**: Extended-exponent `FloatExp` / `ComplexExp` coordinates (beyond `f64` underflow to `1e-400+`), dynamic binary fixed-point Rust/WASM reference orbit engine, inline Zhuoran rebasing, WebGPU linear Bilinear Approximation (BLA) acceleration, Tier 2 native `f32` perturbation fast-path, and 3-layer Rust↔GPU differential oracle tests.
- **Smart Reference Selection**: 5×5 viewport probing to automatically select the deepest-escaping reference orbit on the Rust/WASM worker.
- **WebGPU Histogram Auto-Normalized Coloring**: Workgroup-shared GPU compute histogram and CDF lookup pass over the G-Buffer to eliminate deep-zoom color banding.
- **Deep-Zoom HUD, Full-Precision Coordinates & Bookmarks Gallery**: Expandable/copyable full-precision coordinate readout below `1e-12`, one-click Share URL copy, active math-tier badge (`F32` / `DS` / `Perturb F32` / `Perturb Exp`), and curated deep-zoom Mandelbrot & Julia presets up to `1e-400`.
- **User Guide, Interactive Tutorial & Open-Source Governance**: Added `MIT-0` license, root `README.md`, `mdBook` user guide & 5-part tutorial with live deep links (`/apeiron/docs/`), headless WebGPU documentation asset renderer (`npm run render:docs`), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue/PR templates, Dependabot, `rust-math/deny.toml`, npm license enforcement, and automated GitHub Releases.

### Fixed
- **URL Navigation & Telemetry**: Handled browser `hashchange` deep-link navigation cleanly and aligned the telemetry record/pause icon.
- **Zero-Stall Accumulation**: Eliminated `mapAsync` pipeline stalls during progressive multi-frame accumulation.

## [0.0.9] - 2026-12-17

### Added
- **Initial WebGPU & Rust/WASM Engine (`0.0.1`–`0.0.9`)**: Headless WebGPU compute and deferred G-Buffer resolve pipelines, `schema/MemoryLayout.json` single-source-of-truth codegen, modularized WGSL shaders, Double-Single (`DS`) precision with Dekker's product, 4D Mandelbrot/Julia slicing, Distance Estimation 3D lighting, Triangle Inequality Average stripe rendering, Adaptive Dynamic Resolution Scaling (ADRS), `ProgressiveRenderScheduler` FSM, frame-time telemetry analyzer, and URL state deep-linking.
