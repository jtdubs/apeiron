---
name: implement
description: >-
  Implement a single task batch from docs/plans/ inside an isolated Jujutsu worktree under .worktrees/,
  verify it against its Verification Tier, mark the batch complete, and hand off for review and /land.
  Activate when the user invokes /implement, /work-batch, or asks to implement a specific batch or the next batch in a plan.
---

# Implement Batch Workflow (`/implement`)

Use this workflow to execute a single batch from `docs/plans/<name>-plan.md` cleanly inside a dedicated Jujutsu worktree.

## Core Rules

1. **Strict Worktree Isolation**: Never edit code or run builds in `<repo-root>`. Create and work strictly inside `.worktrees/<feature-name>`.
2. **Always `--no-pager`**: Append `--no-pager` to every `jj` command. Never run raw `git` commands.
3. **Toolchain via `direnv exec`**: Run all `npm`/`cargo`/`deno` commands using `direnv exec <repo-root> ...` from inside `.worktrees/<feature-name>` so the cached dev shell is reused.
4. **Zero Backwards Compatibility**: Update all call sites and schema consumers in lockstep; never add deprecated shims or compatibility wrappers.
5. **Checklist Ownership**: Mark the completed batch `- [x]` in `docs/plans/<name>-plan.md` within the batch commit.
6. **Respect Verification Tiers**:
   - **Tier 1**: Run `direnv exec <repo-root> npm run presubmit:tier1` inside the worktree.
   - **Tier 2**: Run `direnv exec <repo-root> npm run presubmit` inside the worktree (includes WGSL lint, headless WebGPU engine tests, and deep-zoom oracle tests).
   - **Tier 3**: Run full Tier 2 (`npm run presubmit`) + `npm run build`, and include a concrete interactive browser smoke-test checklist in your handoff report.

## Procedure

1. **Resolve Target Batch**:
   - If the user named a batch (e.g. `/implement Batch 2`), locate it in `docs/plans/`.
   - Otherwise, pick the first unchecked `- [ ]` batch in the active plan in `docs/plans/`.
2. **Create & Bootstrap Worktree**:
   ```bash
   mkdir -p .worktrees
   jj workspace add .worktrees/<feature-name> -r main --no-pager
   jj describe -m "<type>: <concise summary>" --no-pager -R .worktrees/<feature-name>
   ```
   Install `node_modules` inside the fresh worktree:
   ```bash
   cd .worktrees/<feature-name> && direnv exec <repo-root> npm ci
   ```
3. **Implement & Test**:
   - Implement the batch strictly inside `.worktrees/<feature-name>`, honoring all rules in [AGENTS.md](../../../AGENTS.md) and [docs/process/best-practices.md](../../../docs/process/best-practices.md) (Zero React DOM in Hot Paths, Strict Execution Domains, SSOT layout schema, Shader Modularization, FSM separation, Data-First Testing).
   - For bug fixes, add a failing isolated test first before modifying application code.
   - Mark the batch `- [x]` in `docs/plans/<name>-plan.md`.
4. **Verify**:
   - Run `direnv exec <repo-root> npm run fmt` if Rust/TS files were edited, then run `direnv exec <repo-root> npm run presubmit` inside `.worktrees/<feature-name>`.
   - Inspect `jj status --no-pager -R .worktrees/<feature-name>` and `jj diff --stat --no-pager -R .worktrees/<feature-name>` to ensure a clean, focused diff.
5. **Handoff for Review & `/land`**:
   - Report the worktree path, change ID (`jj log --no-pager -R .worktrees/<feature-name> -r @`), summary of changes, and verification results to the user.
   - Do **not** move `main` or prune the worktree autonomously — wait for the user to review and invoke `/land`.
