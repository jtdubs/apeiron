# Contributing to Apeiron

Thank you for your interest in contributing to **Apeiron**!

## Architecture & Execution Boundaries

Apeiron separates mathematical computation, GPU rendering, and UI controls into strict execution domains:

```text
rust-math/    # Arbitrary-precision fixed-point & perturbation reference orbits (Rust -> WASM)
schema/       # Single Source of Truth (MemoryLayout.json) compiled into TS, Rust, and WGSL
src/engine/   # Headless WebGPU pipelines, WGSL shaders, FSM scheduler, and WebWorker orchestration
src/ui/       # React/Vite HUD, controls, and Zustand stores
tests/        # Headless Deno WebGPU compute/resolve tests and 3-layer deep-zoom oracle
```

Please preserve these architectural invariants:

- **Zero React DOM in Hot Paths.** Never manage per-frame render logic or WebGPU synchronization through React `useState` or `useEffect` dependency arrays. The canvas loop runs independently of React's lifecycle via `useRef`, `requestAnimationFrame`, and Zustand.
- **Strict Execution Domains.** Fractal mathematics (orbits, perturbation, BLA, arbitrary-precision fixed-point) live strictly in **Rust/WASM** (`rust-math/`) and **WGSL** (`src/engine/shaders/`). TypeScript is strictly the orchestration layer.
- **Single Source of Truth for Buffer Layouts.** Never hardcode shared buffer offsets, sizes, or strides. Define them in `schema/MemoryLayout.json` and run `npm run build:schema`.
- **Modular, Testable WGSL.** Keep complex math, rebasing, and BLA stepping in standalone WGSL helper functions rather than monolithic `@compute` entry points.
- **Data-First Verification.** Test math and GPU pipeline changes deterministically against raw output buffers and the Rust↔GPU oracle, not solely via visual inspection.
- **No Backwards-Compatibility Shims.** When changing internal APIs or buffer schemas, update all callers in lockstep in the same commit.

See [docs/README.md](docs/README.md) for the full architecture and engine design canon.

## Development Setup

### Prerequisites

- **Nix (recommended):** Run `nix develop` (or `direnv allow`) using [`flake.nix`](flake.nix) for a preconfigured dev shell with Node.js, Deno, Rust (`wasm32-unknown-unknown`, `clippy`, `rustfmt`), `wasm-pack`, `wasm-bindgen-cli`, and `vulkan-loader`.
- **Manual setup:**
  - Node.js 22+ and `npm`
  - Rust stable with the `wasm32-unknown-unknown` target, `rustfmt`, and `clippy`
  - [`wasm-pack`](https://rustwasm.github.io/wasm-pack/)
  - [Deno](https://deno.com/) (required for Tier 2 headless WebGPU tests and WGSL linting)

### Running Locally

```bash
npm ci
npm run dev
```

`npm run dev` automatically builds the memory-layout schema, bundles WGSL shaders, compiles `rust-math` to WASM, and starts the Vite dev server (with file watching for Rust, WGSL, and schema changes).

### Verification & Tests

Run the fast Tier 1 gate (also enforced in GitHub Actions CI):

```bash
npm run presubmit:tier1
```

This runs dependency codegen (`build:deps`), Prettier and `cargo fmt` checks, `tsc -b`, ESLint, Clippy (`-D warnings`), dependency license checks, `cargo test`, and Vitest UI/FSM tests.

When touching shaders, WebGPU passes, or deep-zoom math, also run the full Tier 2 headless WebGPU suite (requires a Vulkan/WebGPU-capable environment):

```bash
npm run presubmit
```

This adds `lint:wgsl`, headless Deno compute/resolve tests (`test:engine`), and the 3-layer Rust↔GPU deep-zoom oracle (`test:deep-zoom`).

## Pull Requests

- External contributors can use standard Git fork-and-PR workflows on GitHub (maintainers use colocated Jujutsu (`jj`) worktrees internally, which is transparent to Git PRs).
- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages and PR titles (`feat:`, `fix:`, `perf:`, `docs:`, `refactor:`, `test:`, `chore:`).
- When fixing rendering glitches, precision flaws, or logic bugs, add an isolated failing test that reproduces the issue before fixing it.
- Update relevant documentation in `docs/` (and `CHANGELOG.md` for user-facing changes) in the same PR.

## Reporting Bugs & Security Issues

When reporting a rendering or WebGPU issue, please include:
- Browser name and version, OS, and GPU model
- The **Share URL** (or exact coordinates / zoom level) that reproduces the issue
- Console errors or screenshots if applicable

For security vulnerabilities, please do **not** open a public issue—follow [SECURITY.md](SECURITY.md) instead.

## Code of Conduct

All contributors and participants are expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
