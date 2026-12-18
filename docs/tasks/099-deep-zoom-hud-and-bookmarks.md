---
status: open
---

# Task 099: Deep-Zoom HUD, Full-Precision Coordinates & Bookmarks Gallery

## Objective

Make deep-zoom exploration effortless in the UI by exposing full arbitrary-precision coordinates (beyond `f64`'s 15 digits), one-click coordinate/URL copy, and a curated gallery of deep-zoom Mandelbrot and Julia presets.

## Relevant Design Docs

- [User Experience & Visuals](../design/interface/user-experience.md)
- [Deep Zoom Architecture](../design/engine/deep-zoom.md)

## Requirements

1. **Full-Precision Coordinate Display (`ApeironHUD.tsx`):**
   - When `zoomExp < 1e-12`, display a compact expandable/copyable full-precision coordinate readout (`anchorCr`, `anchorCi`, `anchorZr`, `anchorZi`) instead of truncating to `parseFloat(...)` (~15 digits).
   - Provide a one-click "Copy Share URL" button with subtle confirmation feedback.
2. **Curated Deep-Zoom Bookmarks Gallery (`src/ui/presets/deepZoomPresets.ts` + HUD/Settings drawer):**
   - Include verified, visually rich presets across depths and formulas:
     - Classic Mandelbrot overview (`1.5`)
     - Seahorse Valley spiral (`5e-14`)
     - Needle minibrot filaments (`1e-45`)
     - Misiurewicz antenna tip (`1e-100` and `1e-400`)
     - Julia repelling fixed-point spirals (`1e-35` and `1e-100` for `c = -0.8 + 0.156i`)
   - Clicking a preset calls `setAnchorsAndDeltas(...)` with its `FloatExp` zoom and immediately renders.
3. **Deep-Zoom Status Indicator:**
   - Show the active math tier badge (`F32`, `DS`, `Perturb F32`, `Perturb Exp`) and a clear note when 4D slicing / variable exponents are locked below `1e-12`.

## Verification Steps

- [ ] Vitest tests verify every preset deserializes/loads cleanly into `viewportStore` with valid `FloatExp` zoom and `calculateMaxIter`.
- [ ] `npm run test:ui`, `npm run lint:ts`, and `npm run build` all pass.
