---
status: closed
---

# Task 092: Phase B — Dynamic Binary Fixed-Point Rust Core, Linear BLA & Oracle Tests

## Objective

Replace the legacy `bigdecimal` / `ReferenceTree` / `glitch.rs` / BTA / DS-BLA `rust-math` backend with a clean, dynamic-precision binary fixed-point engine supporting arbitrarily deep Mandelbrot and Julia single-reference orbits, linear BLA tables, and Layer 1 + Layer 2 deterministic oracle verification.

## Relevant Design Docs

- [Deep Zoom Architecture](../design/engine/deep-zoom.md)
- [Data Boundaries & Memory Layout](../architecture/data-boundaries.md)
- [Best Practices](../process/best-practices.md)

## Requirements

1. **Schema Cleanup (`schema/MemoryLayout.json` & `scripts/compileLayoutSchema.js`):**
   - Remove legacy multi-reference / SA / BTA / DS-BLA structs (`ReferenceNode`, `ReferenceOrbitNode`, `OrbitMetadata`, `BLANode`, `DSBLANode`, `BtaNode`, `GlitchRecord`).
   - Add `DeepBLANode` (48 bytes, 16-byte aligned) alongside `ComplexExp` (16 bytes).
2. **Dynamic Binary Fixed-Point (`rust-math/src/fixed.rs`):**
   - Zero-dependency signed fixed-point limb arithmetic (`Q32.32K`) scaled dynamically to zoom depth (`bits = ceil(-log2(zoom)) + guard_bits`).
   - Zero heap allocations in the inner orbit loop (using 2-mul complex squaring `(x+y)(x-y)` and `2xy`).
   - Arbitrary-precision decimal string parsing/formatting and `FloatExp` delta folding (`rebase_anchor`).
3. **Extended-Exponent Math (`rust-math/src/float_exp.rs`):**
   - `FloatExp` (`m: f32, exp: i32`) and `ComplexExp` (`re: f32, im: f32, exp: i32`), matching WGSL's exact 16-byte layout.
4. **Single-Reference Orbits & Linear BLA (`rust-math/src/orbit.rs`, `rust-math/src/bla.rs`):**
   - Mandelbrot single reference orbit (`Z_0 = 0`) + linear BLA binary tree (`< 2N` nodes).
   - Julia primary orbit (`Z_0 = Z_ref`) + critical orbit (`W_0 = 0`) + linear BLA trees (`B = 0`).
5. **Layer 1 & Layer 2 Oracle Tests (`rust-math/tests/deep_zoom_oracle.rs`):**
   - Layer 1: Arbitrary-precision ground-truth grid oracle at `1e-15`, `1e-40`, `1e-100`, `1e-400` (Mandelbrot, escaping reference, and Julia).
   - Layer 2: Rust CPU mirror of the GPU `ComplexExp` perturbation + inline Zhuoran rebasing + BLA loop asserted pixel-for-pixel against Layer 1 (both BLA-off and BLA-on).
6. **Clean WASM Exports (`rust-math/src/lib.rs`):**
   - Remove `bigdecimal` from `rust-math/Cargo.toml`.
   - Export `rebase_anchor` and `compute_deep_zoom_payload` returning raw `Uint32Array` buffers ready for zero-copy WebGPU upload.

## Verification Steps

- [x] `cargo test` passes all unit, oracle, and differential BLA tests (including `1e-400` Mandelbrot and `1e-100` Julia).
- [x] `cargo clippy -- -D warnings` passes cleanly.
- [x] `npm run build:deps` (`build:schema`, `build:shaders`, `build:wasm`) and `npm run test:ui` + `npm run lint` all pass.
