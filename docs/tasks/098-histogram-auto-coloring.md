---
status: open
---

# Task 098: WebGPU Histogram / Auto-Normalized Coloring

## Objective

Prevent washed-out gradients and Moiré color banding at deep zooms (where all visible pixels may span e.g. `20,000..25,000` iterations) by adding a fast WebGPU compute histogram + CDF lookup pass over the G-Buffer before the fragment resolve pass.

## Relevant Design Docs

- [Rendering Engine Design](../design/engine/webgpu-passes.md)
- [Deep Zoom Architecture](../design/engine/deep-zoom.md)
- [Best Practices](../process/best-practices.md)

## Requirements

1. **Histogram Compute Pass (`src/engine/shaders/escape/histogram.wgsl`):**
   - Dispatch over the active G-Buffer (`rgba32float`) to bin escaping pixel `smooth_iter` values into a `u32` histogram buffer (e.g., 2048 or 4096 bins across `[min_iter, max_iter]` or log-compressed bins) using workgroup-shared atomic bins to avoid global contention.
   - Prefix-sum (CDF) pass producing a normalized `[0.0, 1.0]` `f32` LUT mapping iteration count to percentile rank.
2. **Resolve Shader Integration (`core_render.wgsl`):**
   - Add `'histogram'` to `coloringMode` (`renderStore.ts`, `ApeironSettingsPanel.tsx`, `urlSync.ts`).
   - Sample the CDF LUT (with linear interpolation between adjacent bins) when `coloring_mode == 3.0`, keeping 3D DE topography, soft glow, and contours working seamlessly on top.
3. **Zero Frame-Rate Penalty During `INTERACT`:**
   - Run the histogram pass over the active `drs_width × drs_height` region so it stays `< 0.2ms` during panning.

## Verification Steps

- [ ] Headless Deno WebGPU unit test verifies the histogram + CDF compute pass produces monotonically non-decreasing `[0, 1]` percentiles on synthetic G-Buffer distributions (including narrow `20,000..20,500` ranges).
- [ ] `npm run lint:wgsl`, `npm run lint:ts`, `npm run test:ui`, and `npm run build` all pass.
