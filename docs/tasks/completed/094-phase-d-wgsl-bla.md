---
status: closed
---

# Task 094: Phase D — WebGPU Linear BLA Acceleration & Differential Verification

## Objective

Wire the $O(N)$ linear Bilinear Approximation (BLA) binary tree built by `rust-math` into the WebGPU `ComplexExp` perturbation compute shader (`perturbation_exp.wgsl`), staying within WebGPU's guaranteed minimum 8 storage buffers per stage, and verify pixel-for-pixel parity between **GPU BLA-off**, **GPU BLA-on**, and the **Rust arbitrary-precision oracle** in headless Deno WebGPU tests.

## Relevant Design Docs

- [Deep Zoom Architecture](../design/engine/deep-zoom.md)
- [Best Practices](../process/best-practices.md)

## Requirements

1. **WGSL Storage Bindings (`core_compute.wgsl`):**
   - Add `@binding(10) primary_bla: array<DeepBLANode>`, `@binding(11) critical_bla: array<DeepBLANode>`, and `@binding(12) bla_offsets: array<u32>` (7 total storage buffers in `main_compute`, within WebGPU's 8-buffer baseline limit).
2. **WGSL Linear BLA Lookup & Derivative Update (`perturbation_exp.wgsl`):**
   - Use `countTrailingZeros(ref_iter)` to inspect only aligned levels from `min(tz, num_levels - 1)` down to `0`.
   - Take a skip only when `iter + steps <= target_iter`, `ref_iter + steps < active_len`, and `|dz|^2 < node.r_sq`.
   - Update both `dz` (`A*dz + B*dc` / `A*dz`) and `der` (`A*der + B` / `A*der`) linearly across the skip.
3. **Engine Buffer Management (`PassManager.ts`):**
   - Extend `setDeepZoomOrbits` to accept optional `primaryBla`, `primaryBlaOffsets`, `criticalBla`, `criticalBlaOffsets` and pack the offset header cleanly.
4. **Layer 3 Differential Verification (`tests/engine/DeepZoomOracle.deno.ts`):**
   - Run every deep-zoom oracle test twice—once with BLA disabled and once with BLA enabled—asserting pixel-for-pixel parity against both the Rust oracle and between BLA-off and BLA-on.

## Verification Steps

- [x] `npm run test:deep-zoom` passes all BLA-off and BLA-on differential tests across `1e-15`, `1e-40`, `1e-100`, `1e-400`, Mandelbrot rebasing, and Julia rebasing.
- [x] `npm run lint:wgsl`, `npm run lint:ts`, `npm run test:ui`, `tsc -b`, `cargo test`, and `cargo clippy -- -D warnings` all pass.
