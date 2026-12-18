---
status: closed
---

# Task 091: Phase A — FloatExp Coordinate Foundation & Schema Upgrade

## Objective

Establish the arbitrarily-deep (`1e-1000+`) scale and coordinate foundation across TypeScript state, URL serialization, and the SSOT `MemoryLayout.json` schema compiler so `viewportStore`, `MathContext`, `ProgressiveRenderScheduler`, and `CameraParams` are no longer bounded by JS `f64` (`1e-308`) or WGSL `f32` (`1e-38`) exponent limits.

## Relevant Design Docs

- [Deep Zoom Architecture](../design/engine/deep-zoom.md)
- [Data Boundaries & Memory Layout](../architecture/data-boundaries.md)
- [Best Practices](../process/best-practices.md)

## Requirements

1. **SSOT Schema Compiler (`scripts/compileLayoutSchema.js`):**
   - Properly support `i32` and `u32` fields alongside `f32` and `vec4<f32>` using `DataView` over `ArrayBuffer` when packing/unpacking in TypeScript (no longer writing integers into `Float32Array` slots as IEEE-754 floats).
   - Map `i32` to `i32` in Rust and `i32` in WGSL.
2. **TypeScript `FloatExp` Module (`src/util/floatExp.ts`):**
   - Normalized `(mantissa: number, exp: number)` representation ($m \cdot 2^{\text{exp}}$, $|m| \in [0.5, 1.0)$ or `0`).
   - Deterministic `normalize`, `fromNumber`, `toNumber`, `mul`, `mulScalar`, `div`, `log2`, `log10`, `compare`, `equals`, `fromDecimalString`, `formatScientific`.
   - Comprehensive Vitest unit tests (`src/util/__tests__/floatExp.spec.ts`), including extreme exponents (`1e-500`, `1e-2000`).
3. **Schema & Dead Code Cleanup:**
   - Add `scale_mantissa: f32` and `scale_exp: i32` to `CameraParams` in `schema/MemoryLayout.json`.
   - Remove unused `src/engine/seriesApproximation.ts` and its stale test from `PassManager.spec.ts`.
4. **Viewport, Scheduler, and URL Sync Upgrade:**
   - Store authoritative `zoomExp: FloatExp` in `viewportStore` (keeping `zoom: number` as a derived `f64` convenience field for shallow paths).
   - Update `calculateMaxIter` to use `floatExpLog10` so iteration budgeting works at arbitrary depths.
   - Propagate `zoomExp` through `MathContext`, `mathContextAdapter`, `ProgressiveRenderScheduler` (`contextsEqual`), `PassManager` (`packCameraParams`), and `urlSync` (backwards-compatible with legacy `#` hashes).

## Verification Steps

- [x] `src/util/__tests__/floatExp.spec.ts` passes, verifying arithmetic and formatting down to `1e-2000`.
- [x] `src/util/__tests__/urlSync.spec.ts` verifies round-trip serialization of `1e-500` zoom states and legacy URL compatibility.
- [x] `npm run build:schema && npm run build:shaders && npm run test:ui && npm run lint:ts && npm run lint:wgsl` all pass.
- [x] `cargo test` in `rust-math` remains green.
