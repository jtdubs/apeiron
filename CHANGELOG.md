# Changelog

All notable changes to **Apeiron** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Deep Zoom v2**: Extended-exponent `FloatExp` / `ComplexExp` coordinates (beyond `f64` underflow to `1e-400+`), dynamic binary fixed-point Rust/WASM reference orbit engine, inline Zhuoran rebasing, WebGPU linear Bilinear Approximation (BLA) acceleration, Tier 2 native `f32` perturbation fast-path, and 3-layer Rust↔GPU differential oracle tests.
- **Smart Reference Selection**: 5×5 viewport probing to automatically select the deepest-escaping reference orbit on the Rust/WASM worker.
- **Open-Source Governance & Licensing**: Added `MIT-0` license, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue/PR templates, Dependabot, `rust-math/deny.toml`, npm license enforcement, and automated GitHub Releases.

### Fixed
- **URL Navigation & Telemetry**: Handled browser `hashchange` deep-link navigation cleanly and aligned the telemetry record/pause icon.
- **Zero-Stall Accumulation**: Eliminated `mapAsync` pipeline stalls during progressive multi-frame accumulation.

## [0.0.9] - 2026-12-17

### Added
- **Initial WebGPU & Rust/WASM Engine (`0.0.1`–`0.0.9`)**: Headless WebGPU compute and deferred G-Buffer resolve pipelines, `schema/MemoryLayout.json` single-source-of-truth codegen, modularized WGSL shaders, Double-Single (`DS`) precision with Dekker's product, 4D Mandelbrot/Julia slicing, Distance Estimation 3D lighting, Triangle Inequality Average stripe rendering, Adaptive Dynamic Resolution Scaling (ADRS), `ProgressiveRenderScheduler` FSM, frame-time telemetry analyzer, and URL state deep-linking.
