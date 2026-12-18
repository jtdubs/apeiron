---
status: closed
---

# Task 093: Phase C — WGSL `ComplexExp` Perturbation, Inline Zhuoran Rebasing & Deno Oracle Tests

## Objective

Implement the GPU-side `FloatExp`/`ComplexExp` arithmetic library and single-reference perturbation compute shader with inline Zhuoran rebasing (supporting both Mandelbrot and Julia, plus `ComplexExp` DE derivatives immune to overflow), and verify pixel-for-pixel parity against the Rust arbitrary-precision oracle in headless Deno WebGPU tests.

## Relevant Design Docs

- [Deep Zoom Architecture](../design/engine/deep-zoom.md)
- [Best Practices](../process/best-practices.md)

## Requirements

1. **Schema Updates (`schema/MemoryLayout.json`):**
   - Repurpose `CameraParams` trailing `pad1`/`pad2`/`pad3` as `primary_len: u32`, `critical_len: u32`, `is_julia: u32` (keeping `CameraParams` at 128 bytes).
   - Expand `CheckpointState` to 12 words (48 bytes) with `dz_exp: i32`, `der_exp: i32`, `ref_iter: u32`, `flags: u32` for deep-zoom progressive continuation.
2. **WGSL `ComplexExp` Library (`src/engine/shaders/math/complex_exp.wgsl`):**
   - 1:1 WGSL mirror of `rust-math/src/float_exp.rs` (`fe_ldexp`, `fe_normalize`, `ce_normalize`, `ce_add`, `ce_sub`, `ce_mul`, `ce_sq`, `ce_norm_sq`, `ce_scale_2`).
   - Direct WGSL unit-test compute entry point `unit_test_complex_exp`.
3. **WGSL Perturbation + Inline Rebasing (`src/engine/shaders/escape/perturbation_exp.wgsl`):**
   - Single-reference Mandelbrot (`Z_0 = 0`) and dual-orbit Julia (`Z_0 = Z_ref` + critical orbit `W_0 = 0`) perturbation in `ComplexExp`.
   - Inline Zhuoran rebasing (`|Z_n + dz|^2 < |dz|^2` or end of reference orbit) directly in WGSL with zero GPU→CPU readbacks.
   - `ComplexExp` running derivative for overflow-proof Distance Estimation and surface normals at arbitrary depths (`1e-400+`).
4. **Layer 3 Deno WebGPU Oracle Verification (`tests/engine/DeepZoomOracle.deno.ts`):**
   - Expose `evaluate_grid_oracle_wasm` in `rust-math/src/lib.rs` so Deno tests call the Rust arbitrary-precision oracle directly.
   - Verify WGSL `unit_test_complex_exp` and pixel-for-pixel GPU vs. Rust Oracle parity across `1e-15`, `1e-40`, `1e-100`, `1e-400` Mandelbrot, escaping-reference Mandelbrot rebasing, and deep/critical-rebasing Julia.

## Verification Steps

- [x] `deno test --unstable-webgpu ... tests/engine/DeepZoomOracle.deno.ts` passes all `ComplexExp` unit tests and deep-zoom oracle grid tests (including `1e-400` Mandelbrot and `1e-40` Julia).
- [x] `npm run lint:wgsl`, `npm run lint:ts`, `npm run test:ui`, `cargo test`, and `cargo clippy -- -D warnings` all pass.
