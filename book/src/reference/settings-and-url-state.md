# Settings & URL State

## Palettes

Apeiron uses smooth cosine palettes (`a + b * cos(2π(c * t + d))`) with six built-in presets:
- `watermelon` (default)
- `midnight`
- `neon`
- `fiery`
- `cyberpunk`
- `monochrome`

Use **Color Density** and **Color Phase** to scale and cycle any palette smoothly in real time without recomputing the fractal.

## Coloring & Surface Modes

- **Coloring Modes (`cm`)**: `iteration`, `histogram`, `stripe`, `banded`
- **Surface Modes (`sm`)**: `off`, `3d-topography`, `soft-glow`, `contours`
- **Render Modes (`rm`)**: `auto` (recommended), `f32`, `ds`, `perturbation`

## URL Hash Format

Every viewport and render setting is serialized into a compact base64-encoded JSON object in the URL fragment (`#<base64>`):

- `v`: Viewport state — arbitrary-precision anchor strings (`azr`, `azi`, `acr`, `aci`), deltas (`dzr`, `dzi`, `dcr`, `dci`), `f64` zoom (`z`) + extended-exponent zoom (`ze: [mantissa, exp]`), 4D slice angle (`sa`), and exponent (`e`).
- `r`: Render state — palette name (`pn`), render mode (`rm`), coloring mode (`cm`), surface mode (`sm`), color density/phase (`cd`, `cp`), glow/contour tuning (`gf`, `gs`, `cf`, `ct`), and 3D lighting parameters (`la`, `le`, `d`, `s`, `hs`, `a`).

Because `ze` stores an explicit `[mantissa, binaryExponent]` pair, share URLs round-trip cleanly even below `1e-308` where standard JavaScript numbers underflow to `0`.
