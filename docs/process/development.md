# Apeiron Development Guide

## 1. Local Environment (`flake.nix` + `direnv`)

Apeiron manages its full toolchain (Node.js, Deno, Rust with `wasm32-unknown-unknown`, `wasm-pack`, `clippy`, `rustfmt`, and `vulkan-loader`) via Nix and `direnv` ([flake.nix](../../flake.nix), [.envrc](../../.envrc)).

- **Interactive shell**: Run `direnv allow` once at the repo root.
- **Non-interactive agent shells**: Run commands via `direnv exec <repo-root> <command>` (passing `<repo-root>` even when working inside `.worktrees/<feature>` so the cached dev shell is reused).
- **Install dependencies**: `npm ci` (or `npm install` when updating packages).
- **Development server**: `npm run dev` builds shared dependencies and launches Vite.

## 2. NPM Orchestration (Singular Orchestrator)

Because Apeiron spans TypeScript/Vite, Rust/WASM (`rust-math/`), WGSL shaders, and Deno WebGPU tests, **`package.json` is the single source of truth for all project commands**:

- `npm run build:deps` — Compile `schema/MemoryLayout.json`, bundle WGSL shaders, and build `rust-math` WASM.
- `npm run build` — Build dependencies, typecheck (`tsc -b`), and produce the Vite production bundle.
- `npm run fmt` — Format TS/CSS with Prettier and Rust with `cargo fmt`.
- `npm run lint` — Run ESLint, WGSL lint (Deno), and `cargo clippy --all-targets -- -D warnings`.
- `npm run presubmit:tier1` — Fast host gate (`build:deps`, `fmt:check:rust`, `typecheck`, `lint:ts`, `lint:rust`, `test:math`, `test:ui`). Runs in GitHub Actions CI.
- `npm run presubmit` — Full local gate (`presubmit:tier1` + `lint:wgsl` + `test:engine` + `test:deep-zoom`).

## 3. Automated Enforcement (Presubmit & CI)

Apeiron uses Jujutsu (`.jj`) colocated with Git (`.git`) rather than Git-only pre-commit hooks:

- **Local Gate**: Every feature worktree must pass `npm run presubmit` (and independent `/review`) before landing onto `main` via `/land`.
- **CI Gate**: [.github/workflows/ci.yml](../../.github/workflows/ci.yml) runs `npm run presubmit:tier1` and `npm run build` on every push to `main` and every pull request.

## 4. Release Protocol

Releases are deployed automatically to GitHub Pages via [.github/workflows/release.yml](../../.github/workflows/release.yml) when a `v*` tag is pushed.

Use the `/release` skill (`.agents/skills/release/SKILL.md`) to bump `package.json`, verify `npm run presubmit` and `npm run build` in an isolated worktree, land onto `main`, and (after confirmation) push `main` and the annotated `v<version>` tag.
