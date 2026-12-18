# AGENTS.md

Guidance for coding agents and contributors working on **Apeiron**.

## Project Vision

Apeiron is a web-based fractal explorer prioritizing high-performance WebGPU mathematics, headless determinism, and arbitrary-depth deep-zoom capabilities powered by a Rust/WASM math core and a decoupled React/Vite UI.

## Essential References

Before making architectural decisions, modifying the core rendering loop, adding UI components, or debugging deep-zoom math, consult the relevant canon in `docs/`:

- **Documentation Map**: [docs/README.md](docs/README.md) — Central index of architecture, engine design, UI, and process docs.
- **System & Boundaries**: [docs/architecture/system.md](docs/architecture/system.md), [docs/architecture/data-boundaries.md](docs/architecture/data-boundaries.md), [docs/architecture/headless-execution.md](docs/architecture/headless-execution.md).
- **Engine & Math Design**: [docs/design/engine/core-math.md](docs/design/engine/core-math.md), [docs/design/engine/deep-zoom.md](docs/design/engine/deep-zoom.md), [docs/design/engine/temporal-pipeline.md](docs/design/engine/temporal-pipeline.md), [docs/design/engine/webgpu-passes.md](docs/design/engine/webgpu-passes.md).
- **Standards & Testing**: [docs/process/best-practices.md](docs/process/best-practices.md), [docs/process/development.md](docs/process/development.md), [docs/process/test-plan.md](docs/process/test-plan.md).
- **Roadmap**: [docs/roadmap.md](docs/roadmap.md) — Strategic phased plan.
- **Active Work Plans**: [docs/plans/README.md](docs/plans/README.md) — Ephemeral batch execution plans.
- **Agent Skills**: `.agents/skills/` — `/audit`, `/plan-work`, `/implement`, `/review`, `/land`, `/orchestrate`, and `/release`.

## Architectural Rules (Non-Negotiable)

1. **Zero React DOM in Hot Paths.**
   - Never use React state (`useState` or `useEffect` dependency arrays) to manage per-frame render logic or WebGPU synchronization.
   - Rely strictly on `useRef`, standalone `requestAnimationFrame` loops, and Zustand for control-panel state. The canvas and rendering engine must run independently of the React component lifecycle.
2. **Strict Execution Domains.**
   - Fractal mathematics (orbits, perturbation, BLA, arbitrary-precision fixed-point) live strictly in **Rust (WASM)** (`rust-math/`) and **WebGPU (WGSL)**.
   - TypeScript/JavaScript is purely the orchestration layer for inputs, state, WebWorker coordination, and GPU pass dispatch.
3. **Precision Limits.**
   - Respect `f32` precision limits in WGSL. Beyond `~10^5` zoom, computations must use perturbation theory (`ComplexExp`, dynamic fixed-point Rust core, inline Zhuoran rebasing, and BLA).
4. **Single Source of Truth (SSOT) for Cross-Boundary Data.**
   - Hardcoded magic numbers for buffer offsets, sizes, or strides are forbidden.
   - All shared buffer layouts are defined in `schema/MemoryLayout.json` and compiled via `npm run build:schema` into generated TS, Rust, and WGSL definitions.
5. **Shader Modularization.**
   - Monolithic WGSL `@compute` entry points are disallowed. Extract complex math, rebasing, and BLA stepping into standalone, testable WGSL `fn` modules.
6. **State Machine UI Separation.**
   - Decouple declarative intent (`MathContext`) from imperative GPU work (`ExecutionCommand`) via pure, headless Finite State Machines. Never embed pipeline state transitions in UI loops.
7. **Data-First Testing.**
   - Every math or GPU pipeline feature must be verifiable without inspecting rendered pixels. Test WGSL and Rust math deterministically via raw output buffers and the 3-layer deep-zoom oracle rather than relying solely on visual diffs.

## Engineering Boundaries & Style

- **No Backwards-Compatibility Shims (Internal APIs)**:
  - Never retain deprecated wrappers, re-export bridges, or dead schema fields to avoid updating call sites. When an internal API or layout schema changes, update all callers in lockstep in the same commit.
- **Critical Analysis & Deliberate Pacing**:
  - Evaluate designs and proposals rigorously against performance requirements and architectural boundaries; proactively flag flaws or edge cases and propose cleaner alternatives rather than blindly agreeing.
  - Keep modules cohesive around conceptual domains and organize tests topically — never split files mechanically (`foo_1.ts` / `foo_2.ts`) for arbitrary line-count targets.
- **Test-Driven Bug Resolution**:
  - When fixing rendering glitches, precision flaws, or logic bugs, first add an isolated failing test that deterministically reproduces the bug, then fix the application code and verify against that test.
- **Keep Docs in Sync**:
  - When an architectural invariant, memory layout, or pipeline contract changes, update the corresponding canon doc in `docs/` in the same commit.

## Toolchain & NPM Orchestration

- **Nix + `direnv`**: [flake.nix](flake.nix) and [.envrc](.envrc) provide Node, Deno, Rust (with `wasm32-unknown-unknown`, `clippy`, `rustfmt`), `wasm-pack`, and `vulkan-loader`.
- **Non-Interactive Agent Shells**: Prefix toolchain commands with `direnv exec <repo-root> <command>` (passing `<repo-root>` even when executing inside `.worktrees/<feature>` so the already-allowed cached dev shell is reused).
- **NPM as Singular Orchestrator**: All build, lint, format, and test workflows are defined in [package.json](package.json). Prefer `npm run <script>` over ad-hoc cargo/deno commands:
  - `npm run build:deps` — Compile `MemoryLayout.json`, bundle WGSL shaders, and build `rust-math` WASM.
  - `npm run presubmit:tier1` — Deps, `cargo fmt --check`, `tsc -b`, ESLint, Clippy, Rust tests, and Vitest UI/FSM tests.
  - `npm run presubmit` — Full local gate (`presubmit:tier1` + WGSL lint + headless WebGPU engine & deep-zoom oracle tests).
  - `npm run fmt` — Format TS/CSS (Prettier) and Rust (`cargo fmt`).

## Jujutsu & Worktree Operations

This repo uses Jujutsu (`.jj`) colocated with Git (`.git`).

- **Default Workspace is Read-Only for Feature Code**: Keep `<repo-root>` clean on `main`. All feature work, builds, and tests happen inside a dedicated Jujutsu workspace under `.worktrees/`.
- **Creating a Worktree**:
  ```bash
  mkdir -p .worktrees
  jj workspace add .worktrees/<feature-name> -r main --no-pager
  ```
- **Bootstrapping `node_modules` in a Worktree**: New worktrees do not contain gitignored `node_modules/`. Run `direnv exec <repo-root> npm ci` inside `.worktrees/<feature-name>` before running build or test scripts.
- **Strict Directory Confinement**: Run all file edits, builds, and test commands strictly inside `.worktrees/<feature-name>`.
- **Commit Management**:
  - Never run direct `git` commands (`git commit`, `git checkout`, `git push`).
  - Always pass `--no-pager` to every `jj` command (`jj status --no-pager`, `jj diff --no-pager`, `jj log --no-pager`).
  - Use Conventional Commits: `<type>: <summary>` (`feat`, `fix`, `docs`, `chore`, `test`, `refactor`).
  - Never push or publish to remotes autonomously. Landing onto local `main` via `/land` or `/orchestrate` is allowed once `npm run presubmit` and an independent `/review` (`APPROVE`) pass.

## Verification Tiers

Every change must pass its designated Verification Tier before landing:

- **Tier 1 (Pure Host Logic & Build)**: `rust-math` unit/oracle tests, TS FSM & UI Vitest suites, schema/shader/WASM codegen, `tsc -b`, `cargo fmt --check`, ESLint, and Clippy.
  - *Criteria*: `npm run presubmit:tier1` (also enforced in GitHub Actions CI).
- **Tier 2 (Headless WebGPU / Deno)**: WGSL shader validation, headless compute/rasterization pipeline tests, and 3-layer deep-zoom oracle verification against the GPU.
  - *Criteria*: `npm run presubmit` (Tier 1 + `npm run lint:wgsl` + `npm run test:engine` + `npm run test:deep-zoom`).
- **Tier 3 (Interactive Browser / Visual)**: Vite dev/preview (`npm run dev` / `npm run preview`) interactive canvas, zoom/pan responsiveness, HUD ergonomics, and visual appearance.
  - *Criteria*: Tier 1 & 2 checks + independent `/review` (`APPROVE`). Changes may land onto local `main` without blocking on manual browser confirmation, but MUST include a concrete browser smoke-test checklist in the handoff summary.
