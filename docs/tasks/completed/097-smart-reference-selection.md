---
status: closed
---

# Task 097: Smart Reference Selection (Viewport Probing & Nucleus Refinement)

## Objective

Eliminate BLA degradation when the viewport center lands on a fast-escaping point next to a deep minibrot or spiral by automatically selecting a high-iteration (or periodic nucleus) reference point inside the viewport in `rust-math`.

## Relevant Design Docs

- [Deep Zoom Architecture](../design/engine/deep-zoom.md)
- [Best Practices](../process/best-practices.md)

## Requirements

1. **Offset-Aware Reference Orbit:**
   - Support computing the reference orbit at a chosen `(refCr, refCi)` (or `(refZr, refZi)` for Julia) offset from the viewport center, passing the resulting `(refOffsetX, refOffsetY)` as a `FloatExp` delta folded into `panOffset` on the GPU.
2. **Fast Viewport Probe (`rust-math/src/orbit.rs`):**
   - If the viewport center escapes below `max_iter` (e.g., `escaped_iter < max_iter`), probe a small grid (e.g., 3×3 or 5×5) within the viewport using `ComplexExp` perturbation from the center (or fast fixed-point checks) to pick the highest-iteration / non-escaping point as the reference.
   - Optional stretch: Newton-Raphson period-nucleus refinement when a bounded/near-periodic point is detected inside the viewport.
3. **Zero Regression on Inline Rebasing:**
   - Keep inline Zhuoran rebasing active as the safety net; smart reference selection purely maximizes BLA skip efficiency and visual smoothness during panning.

## Verification Steps

- [x] Rust Layer 1+2 oracle test (`rust-math/tests/deep_zoom_oracle.rs`) verifies that an escaping-center viewport next to a minibrot selects a non-escaping reference and matches the arbitrary-precision oracle pixel-for-pixel with significantly higher `bla_steps_skipped`.
- [x] Layer 3 Deno WebGPU test (`npm run test:deep-zoom`) verifies pixel-for-pixel GPU parity with offset references.
- [x] `npm run test:ui`, `npm run lint`, and `cargo test` all pass.
