# Mathematical Reference & Prior Art

This directory collects Apeiron's internal mathematical design notes alongside citations to the papers and open-source fractal renderers that informed our deep-zoom architecture.

## Apeiron Whitepapers & Notes

- [Perturbation Theory Whitepaper](perturbation_theory_whitepaper.md) — Core perturbation recurrence, extended-exponent scaling, and numerical stability.
- [Rebasing Strategies Whitepaper](rebasing_strategies_whitepaper.md) — Zhuoran's inline rebasing condition and glitch elimination.
- [Bilinear Approximation (BLA) Whitepaper](bilinear_approximation_whitepaper.md) — Linear approximation tables for multi-step orbit skipping.
- [Bivariate Taylor Approximation (BTA) Whitepaper](bta_whitepaper.md) — Higher-order approximation analysis and trade-offs.
- [Singular Points & Reference Selection](singular_points_reference_selection.md) — Reference orbit placement and viewport probing.

## Literature & Technical Articles

- **K. I. Martin (2013)**, *Superfractalthing Maths* — Original formulation of perturbation theory and series approximation for the Mandelbrot set.
- **Zhuoran (2021)**, *Perturbation theory with rebasing* and *Bilinear Approximation (BLA)* — FractalForums threads introducing single-reference inline rebasing (`|Z + dz| < |dz|`) and linear approximation tables.
- **Claude Heiland-Allen**, *Deep Zoom Theory & Practice* ([mathr.co.uk](https://mathr.co.uk/blog/fractals.html)) — Foundational write-ups on BLA, distance estimation, and perturbation arithmetic.
- **Robert Munafo**, *Derivative Extrapolation & Distance Estimation* ([Mu-Ency at mrob.com](https://mrob.com/pub/muency.html)) — Reference notes on Mandelbrot derivatives and exterior distance estimation.

## Prior-Art Open-Source Renderers

Apeiron's WebGPU + Rust/WASM engine draws inspiration from the open-source deep-zoom community:

- **[Kalles Fraktaler 2+ (`fraktaler-2`)](https://mathr.co.uk/kf/kf.html)** (Karl Runmo, maintained by Claude Heiland-Allen) — Pioneered practical perturbation and series-approximation deep zooming in C++/GMP.
- **[`fraktaler-3`](https://code.mathr.co.uk/fraktaler-3)** (Claude Heiland-Allen) — Modern C++ reference implementation of Zhuoran's inline rebasing and BLA for hybrid escape-time fractals.
- **[Fractalshades](https://github.com/GBillotey/Fractalshades)** (G. Billotey) — Python/Numba engine demonstrating clean separation between high-level orchestration and JIT-compiled perturbation/BLA kernels.
- **[`mightymandel`](https://code.mathr.co.uk/mightymandel)** (Claude Heiland-Allen) — GPU-accelerated OpenGL Mandelbrot explorer exploring split-precision and perturbation shader layouts.
- **[Imagina](https://github.com/ImaginaFractal/Imagina)** — High-performance deep-zoom renderer adopting modern BLA and rebasing techniques.
- **[`deep-fractal`](https://github.com/JMaio/deep-fractal)** & **[`deep-mandelbrot`](https://github.com/munrocket/deep-mandelbrot)** — Browser-based WebGL perturbation explorers that helped illuminate the trade-offs of web GPU architectures.
