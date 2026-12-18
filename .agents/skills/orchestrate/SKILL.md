---
name: orchestrate
description: >-
  Orchestrate end-to-end execution of roadmap phases, backlog items, standalone features, or work plans
  in docs/plans/: author the plan (/plan-work), adversarially pressure-test it against codebase ground truth,
  and execute each batch sequentially through isolated Jujutsu worktrees (self implementer -> independent
  research /review -> /land onto main) with resumable checkpoints and unattended circuit breakers.
  Activate when the user invokes /orchestrate or asks to plan and execute a phase or feature end-to-end.
---

# End-to-End Orchestration Workflow (`/orchestrate`)

Use this workflow to hand off a roadmap phase, standalone feature, or existing work plan in `docs/plans/` for end-to-end execution (whether 1 batch or many). It keeps the orchestrator context lean, uses `main` + `docs/plans/` as durable resumable state across sessions, pressure-tests plans *before* coding begins, and enforces independent code review on every batch.

## Core Orchestration Rules

1. **Autonomous Local Landing, Never Push Remotes**: Per [AGENTS.md](../../../AGENTS.md), never push or publish to remotes autonomously. By default, `/orchestrate` lands each batch onto local `main` automatically once `npm run presubmit` and an independent `/review` (`APPROVE`) pass (including Tier 3 batches, which are flagged in the final browser smoke-test checklist). Only pause for per-batch human approval if the user explicitly requests checkpointing.
2. **Plan-First & Pressure-Tested**: Never start coding a new phase or feature straight from prose. First produce `docs/plans/<name>-plan.md` via `/plan-work`, then run an independent read-only **Plan Pressure-Test** subagent to catch wrong codebase/math/shader assumptions, missing invariants, or bad batch boundaries before landing the plan.
3. **Resumable State-on-Disk**: `docs/plans/<name>-plan.md` on `main` is the durable checkpoint. Every landed batch checks off `- [x]` in the plan on `main`. If a session compacts, restarts, or hits limits mid-run, the next session inspects `docs/plans/` and `jj workspace list` and resumes from the first unchecked `- [ ]` batch without duplicating work.
4. **Sequential Linear Integration**: Execute batches one at a time on top of the latest `main` rather than running overlapping worktrees that touch shared schema, shader, or engine files. Sequential execution keeps diffs small, avoids merge conflicts, and guarantees every intermediate `main` commit passes `npm run presubmit`.
5. **Strict Worktree Isolation**: Never edit code or run builds in `<repo-root>`. Every batch runs inside its own `.worktrees/<slug>` workspace created from `main` (bootstrapped with `direnv exec <repo-root> npm ci`). Always pass `--no-pager` to every `jj` command and never run raw `git` commands.
6. **Fresh Implementer + Independent Reviewer**:
   - Delegate each batch's implementation to a fresh `self` subagent confined strictly to `.worktrees/<slug>`.
   - Delegate each batch's code review to a fresh, read-only `research` subagent following `.agents/skills/review/SKILL.md`.
7. **Two-Pass Convergence & Unattended Circuit Breaker**:
   - If `/review` returns `REQUEST CHANGES`, send all P0/P1 blockers (and trivial P2 cleanups) back to the *same* implementer subagent via `send_message`, re-verify with `npm run presubmit`, and request Round 2 verification from the *same* reviewer subagent via `send_message`.
   - **Circuit Breaker**: Never force-land broken or unapproved code. If a batch fails to converge after 2 review rounds, hits a missing environment dependency, or uncovers a genuine design ambiguity not answered by `docs/`, **stop cleanly**, leave `.worktrees/<slug>` intact for inspection, and write a crisp blocker handoff report.

## Procedure

### Stage 0 — Pre-Flight & Resume Check

1. Inspect repository and workspace state:
   ```bash
   jj status --no-pager -R <repo-root>
   jj workspace list --no-pager -R <repo-root>
   ```
   - If an interrupted `.worktrees/<slug>` exists from a prior session, inspect its `jj log --no-pager` and `jj diff --stat --no-pager` and either resume/review/land it or abandon it cleanly before proceeding.
2. Confirm the target scope (an existing `docs/plans/<name>-plan.md`, a phase from `docs/roadmap.md`, or a standalone feature).

### Stage 1 — Plan Authoring (`/plan-work`) *(skip if plan already exists)*

1. Create a tiny plan worktree:
   ```bash
   mkdir -p .worktrees
   jj workspace add .worktrees/<name>-plan -r main --no-pager
   jj describe -m "docs: add <name> implementation work plan" --no-pager -R .worktrees/<name>-plan
   ```
2. Follow `.agents/skills/plan-work/SKILL.md` to read `docs/roadmap.md`, relevant `docs/`, and current code, then write `docs/plans/<name>-plan.md` and register it in `docs/plans/README.md`.

### Stage 2 — Independent Plan Pressure-Test *(Red-Team Review before coding)*

1. Launch a fresh, read-only `research` subagent ("Plan Pressure-Tester") to adversarially audit `docs/plans/<name>-plan.md` against the real codebase:
   - **Codebase & Math Ground Truth**: Verify every referenced symbol, shader entry point, `MemoryLayout.json` field, WASM export, and FSM state actually exists and behaves as assumed.
   - **Architectural Invariants**: Check that no batch violates Zero React DOM in Hot Paths, Strict Execution Domains, SSOT layout schema, Shader Modularization, or Zero Backwards Compatibility (`AGENTS.md`).
   - **Dependency & Batch Sizing**: Check topological ordering, missing cross-cutting updates (schema/WASM/WGSL/TS/docs), and batch cohesion.
   - **Testability & Failure Modes**: Verify every batch specifies concrete Rust/Vitest/Deno headless WebGPU acceptance criteria for its Verification Tier.
2. Resolve all P0/P1 plan flaws in `.worktrees/<name>-plan`, then land the hardened plan onto local `main` and prune `.worktrees/<name>-plan`.

### Stage 3 — Sequential Batch Execution Loop

For each unchecked `- [ ] **Batch N**` in `docs/plans/<name>-plan.md`:

1. **Create & Bootstrap Isolated Worktree**:
   ```bash
   jj workspace add .worktrees/<slug> -r main --no-pager
   jj describe -m "<type>(<scope>): <concise summary>" --no-pager -R .worktrees/<slug>
   cd .worktrees/<slug> && direnv exec <repo-root> npm ci
   ```
2. **Implement (`self` subagent)**:
   - Launch a fresh `self` subagent (`Model: "inherit"`) strictly confined to `.worktrees/<slug>` with the exact scope, invariants, and acceptance criteria for Batch N.
   - Require it to mark Batch N `- [x]` in `docs/plans/<name>-plan.md`, run `direnv exec <repo-root> npm run fmt && direnv exec <repo-root> npm run presubmit` inside `.worktrees/<slug>`, and return a concise summary + `jj diff --stat --no-pager`.
3. **Independent Review (`research` subagent)**:
   - Launch a fresh read-only `research` subagent following `.agents/skills/review/SKILL.md` on `jj diff --no-pager -r 'main..@'` inside `.worktrees/<slug>`.
4. **Two-Pass Convergence**:
   - If `REQUEST CHANGES`, send all P0/P1 blockers (plus trivial P2 wins) to the implementer via `send_message`, re-run `npm run fmt && npm run presubmit`, and request Round 2 verification from the reviewer.
   - If still not `APPROVE` after Round 2, trigger the **Circuit Breaker** (leave worktree intact and report blocker).
5. **Land onto local `main` (per `/land`)**:
   - If all batches in `docs/plans/<name>-plan.md` are now `- [x]`, remove the completed plan file and its entry in `docs/plans/README.md`.
   - Rebase onto `main`, re-run `npm run presubmit` if rebased, advance `main`, and prune `.worktrees/<slug>`.

### Stage 4 — Final Handoff

Report all landed commits, verification results, and any Tier 3 interactive browser smoke-test checklist items. Never push to remotes autonomously.
