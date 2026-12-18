# Architecture & Headless Verification

Apeiron is designed around three strict boundaries: **pure math in Rust/WGSL**, **DOM-free GPU orchestration in TypeScript**, and **zero React DOM in hot render paths**.

```text
┌──────────────────────────────────────────────────────────────────────┐
│  React / Vite UI  (src/ui/)                                          │
│  HUD, Settings, Bookmarks, Telemetry Drawer  ──▶  Zustand Stores     │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Read via refs / snapshots (no React
                                ▼ state in per-frame render loops)
┌──────────────────────────────────────────────────────────────────────┐
│  Headless Engine Orchestrator  (src/engine/)                         │
│  ProgressiveRenderScheduler FSM · AdaptiveDRS · PassManager          │
├───────────────────────────────┬──────────────────────────────────────┤
│  WebWorker + Rust/WASM        │  WebGPU Pipelines (WGSL)             │
│  (rust-math/)                 │  Compute ──▶ Histogram ──▶ Resolve   │
│  Fixed-point orbits + BLA     │  (Single SSOT: MemoryLayout.json)    │
└───────────────────────────────┴──────────────────────────────────────┘
```

## Key Design Tenets

- **Zero React DOM in Hot Paths**: The `requestAnimationFrame` loop and WebGPU command submission run completely outside React's render cycle. React only updates when you interact with HUD controls.
- **Single Source of Truth (`schema/MemoryLayout.json`)**: Every buffer offset, struct size, and stride shared across TypeScript, Rust, and WGSL is defined once in `schema/MemoryLayout.json` and compiled via `npm run build:schema`.
- **Modular WGSL Shaders**: Complex arithmetic, `ComplexExp`, Double-Single (`DS`), BLA stepping, and Zhuoran rebasing live in standalone WGSL modules bundled via `wesl-link` and unit-tested directly on the GPU.

## 3-Layer Headless Oracle Testing

Every deep-zoom math path is verified headlessly (without a browser) in Deno and Cargo:

1. **Layer 1 (Rust Arbitrary-Precision Oracle)**: Evaluates exact reference pixels using dynamic fixed-point arithmetic.
2. **Layer 2 (Rust Perturbation + Rebasing + BLA)**: Verifies the CPU reference orbit, rebasing, and BLA tables match Layer 1.
3. **Layer 3 (Headless WebGPU in Deno)**: Uploads the real Rust payloads to WebGPU via `PassManager`, reads back the raw `rgba32float` G-Buffer, and asserts pixel-by-pixel parity against Layer 1 from `1e-15` down to `1e-400`.

For the full engineering documentation, see [docs/README.md](https://github.com/jtdubs/apeiron/blob/main/docs/README.md).
