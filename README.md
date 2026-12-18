<div align="center">
  <img src="public/favicon.svg" alt="Apeiron logo" width="112" height="112" />
  <h1>Apeiron</h1>
  <p><strong>Boundless fractal exploration in the browser.</strong></p>

  <p>
    <a href="https://github.com/jtdubs/apeiron/actions/workflows/ci.yml"><img src="https://github.com/jtdubs/apeiron/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://jtdubs.github.io/apeiron/"><img src="https://img.shields.io/badge/app-Launch%20Live-7c5cff.svg" alt="Launch Live App" /></a>
    <a href="https://jtdubs.github.io/apeiron/docs/"><img src="https://img.shields.io/badge/docs-User%20Guide-81A1C1.svg" alt="User Guide" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT--0-blue.svg" alt="License: MIT-0" /></a>
    <a href="https://github.com/jtdubs/apeiron/releases"><img src="https://img.shields.io/github/v/release/jtdubs/apeiron" alt="Release" /></a>
  </p>

  <p>
    <a href="https://jtdubs.github.io/apeiron/#eyJ2Ijp7ImF6ciI6IjAuMCIsImF6aSI6IjAuMCIsImFjciI6Ii0wLjc0MzY0Mzg4NzAzNzE1ODcwNDc1MjE5MTUwNjExNDc3NCIsImFjaSI6IjAuMTMxODI1OTA0MjA1MzExOTcwNDkzMTMyMDU2Mzg1MTM5IiwiZHpyIjowLCJkemkiOjAsImRjciI6MCwiZGNpIjowLCJ6Ijo0Ljk5OTk5OTk5OTk5OTk4ZS0xNCwiemUiOlswLjg3OTYwOTMwMjIyMDc5NjUsLTQ0XSwic2EiOjAsImUiOjJ9LCJyIjp7InBuIjoiZmllcnkiLCJybSI6ImF1dG8iLCJjbSI6Imhpc3RvZ3JhbSIsInNtIjoiM2QtdG9wb2dyYXBoeSIsImdmIjoxMCwiZ3MiOjEsImNmIjoxMCwiY3QiOjAuNSwiY2QiOjEuNCwiY3AiOjAuMTUsImxhIjo0NSwibGUiOjQ1LCJkIjoxLCJzIjozMiwiaHMiOjAuMTQsImEiOjAuMn19">
      <img src="assets/hero.png" alt="Apeiron rendering Seahorse Valley at 5e-14 with histogram coloring and 3D distance-estimation topography" width="760" />
    </a>
  </p>
</div>

Explore the Mandelbrot set, Julia sets, and 4D cross-sections from overview down past `1e-400` directly in your browser—with real-time adaptive rendering, 3D distance-estimation lighting, histogram-normalized coloring, and instant shareable URLs.

**[Launch Apeiron →](https://jtdubs.github.io/apeiron/)** · **[Read the User Guide & Interactive Tutorial →](https://jtdubs.github.io/apeiron/docs/)**

> [!NOTE]
> **Browser Requirements:** Apeiron requires a browser with **WebGPU** enabled (Chrome/Edge 113+, Safari 18+, or Firefox Nightly). See [Browser & WebGPU Requirements](https://jtdubs.github.io/apeiron/docs/getting-started/browser-support.html) for details.

---

## Highlights

- **Arbitrary-Depth Exploration (`1e-400+`)** — Seamlessly transitions across precision tiers from hardware `f32` and Double-Single (`DS`) into extended-exponent (`ComplexExp`) perturbation theory, powered by a dynamic binary fixed-point Rust/WASM reference orbit engine, inline Zhuoran rebasing, 5×5 smart reference selection, and linear Bilinear Approximation (BLA).
- **4D Mandelbrot & Julia Slicing** — Rotate smoothly through the 4D `(z, c)` space with middle-drag or modifier-drag (`Shift`/`Alt`/`Ctrl` + drag) to morph continuously between the Mandelbrot plane (`0°`) and Julia planes (`90°`).
- **Histogram Auto-Coloring & 3D Surface Lighting** — Workgroup-shared GPU compute histogram and CDF normalization eliminate deep-zoom color banding, paired with 3D distance-estimation topography, soft glow, contour lines, and Triangle Inequality Average stripe rendering.
- **Instant Share URLs & Curated Deep-Zoom Bookmarks** — Every viewport coordinate (including arbitrary-precision anchors beyond `f64`), palette, lighting angle, and mode serializes directly into the URL hash for one-click sharing.
- **Adaptive Real-Time Pipeline & Telemetry** — Adaptive Dynamic Resolution Scaling (ADRS) keeps pan and zoom silky-smooth, then progressively refines with jittered supersampling once you pause; includes a built-in frame-time telemetry analyzer.
- **Headless Deterministic Verification** — All GPU shaders and Rust math are tested headlessly in Deno and Cargo against a 3-layer arbitrary-precision oracle without relying on a browser DOM.

---

## Quick Start

### Try Online

Open **[jtdubs.github.io/apeiron](https://jtdubs.github.io/apeiron/)** in any WebGPU-capable browser, or jump straight into the **[Interactive Tutorial](https://jtdubs.github.io/apeiron/docs/tutorial/01-mandelbrot-and-navigation.html)** (every chapter includes live deep links).

### Run Locally

```bash
git clone https://github.com/jtdubs/apeiron.git
cd apeiron

# With Nix (provides Node, Deno, Rust, wasm-pack, vulkan-loader):
nix develop   # or `direnv allow`

npm ci
npm run dev
```

Without Nix, install Node.js 22+, Rust 1.88+ (with `wasm32-unknown-unknown`, `rustfmt`, `clippy`), `wasm-pack`, and optionally Deno (for headless WebGPU tests).

---

## Documentation

### User Guide (GitHub Pages)
- **[Getting Started](https://jtdubs.github.io/apeiron/docs/getting-started/first-exploration.html)** — Browser/WebGPU requirements, mouse/touch controls, and first exploration
- **[Step-by-Step Tutorial](https://jtdubs.github.io/apeiron/docs/tutorial/01-mandelbrot-and-navigation.html)** — Navigation & Share URLs, 4D Slicing & Julia Sets, Histogram Coloring & 3D Lighting, Deep Zoom to `1e-400+`, and Telemetry
- **[How It Works](https://jtdubs.github.io/apeiron/docs/how-it-works/deep-zoom-math.html)** — Perturbation theory, `ComplexExp`, Zhuoran rebasing, BLA, and system architecture
- **[Controls Cheat Sheet](https://jtdubs.github.io/apeiron/docs/reference/controls.html)** · **[Settings & URL State](https://jtdubs.github.io/apeiron/docs/reference/settings-and-url-state.html)** · **[Troubleshooting](https://jtdubs.github.io/apeiron/docs/reference/troubleshooting.html)**

### Architecture & Contributing (`docs/`)

```bash
npm run presubmit:tier1   # codegen, fmt, tsc, eslint, clippy, licenses, Rust & Vitest suites
npm run presubmit         # full gate: Tier 1 + WGSL lint + headless Deno WebGPU & oracle tests
```

- [CONTRIBUTING.md](CONTRIBUTING.md) — Contributor guidelines, execution boundaries, and PR workflow
- [docs/README.md](docs/README.md) — Master index of system architecture, engine design, and ADRs
- [docs/design/engine/deep-zoom.md](docs/design/engine/deep-zoom.md) — First-principles deep-zoom architecture
- [docs/roadmap.md](docs/roadmap.md) — Completed phases and upcoming milestones
- [docs/releasing.md](docs/releasing.md) — Tag-driven SemVer release process

---

## License

[MIT-0 (MIT No Attribution)](LICENSE)
