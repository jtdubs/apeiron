---
name: review
description: >-
  Perform an independent, diff-scoped code review of a completed Apeiron feature worktree under .worktrees/
  against AGENTS.md rules, docs/ invariants, and batch acceptance criteria.
  Activate when the user invokes /review or asks for a code review of a worktree or commit stack.
---

# Code Review Workflow (`/review`)

Use this workflow in a fresh conversation (or independent subagent) to perform a rigorous, read-only code review of a completed feature worktree before `/land`.

## Core Review Rules

1. **Read-Only**: Never edit files, run `jj commit`, or move bookmarks during `/review`.
2. **Diff & Contract Scoped**: Review `jj diff --no-pager -r 'main..@'` in the target worktree against [AGENTS.md](../../../AGENTS.md), the relevant design docs in `docs/`, and the batch's acceptance criteria in `docs/plans/`. Do not audit untouched pre-existing code.
3. **Blocker vs. Advisory Split**:
   - **Blocker (P0/P1)**: Correctness/math/precision bugs, invariant violations, architectural rule breaches (React state in hot render paths, fractal math in TypeScript, magic buffer offsets bypassing `schema/MemoryLayout.json`, monolithic WGSL shaders, deprecated shims violating ZBC), or missing critical tests for the batch's Verification Tier.
   - **Advisory (P2)**: Style, naming, minor ergonomics, mixed concerns appended to a catch-all module/test file, or optional follow-ups. Advisories are reported for awareness and **never** block approval.
4. **Burden of Proof & Permission to Approve**:
   - Every Blocker must cite a concrete failure trace, edge case, or specific rule/invariant from `AGENTS.md` or `docs/`.
   - If no P0/P1 Blockers exist, **approve cleanly** — do not invent nitpicks to justify requesting changes.
5. **Two-Pass Convergence (Anti-Moving-Goalposts)**:
   - On a second review pass after fixes, verify only that Round 1 Blockers are resolved and introduced no regressions; do not raise new critiques on code unchanged since Round 1.

## Procedure

1. **Identify Target Worktree**:
   - Use the user-specified worktree name or path (e.g. `/review smart-reference-selection` or `/review .worktrees/smart-reference-selection`).
   - If unspecified, run `jj workspace list --no-pager -R <repo-root>`; if a single `.worktrees/<name>` exists, use it, otherwise ask the user to clarify.
2. **Inspect Commits & Diff**:
   ```bash
   jj log --no-pager -R .worktrees/<name> -r 'main..@'
   jj diff --stat --no-pager -R .worktrees/<name> -r 'main..@'
   jj diff --no-pager -R .worktrees/<name> -r 'main..@'
   ```
   Read surrounding files inside `.worktrees/<name>` as needed to verify context and callers.
3. **Verify Against Contracts**:
   - **Architecture & Boundaries**: Zero React DOM in Hot Paths, Strict Execution Domains (math in Rust/WGSL only), SSOT `MemoryLayout.json`, Shader Modularization, FSM separation, Zero Backwards Compatibility.
   - **Domain Invariants**: Check against [docs/architecture/system.md](../../../docs/architecture/system.md), [docs/architecture/data-boundaries.md](../../../docs/architecture/data-boundaries.md), [docs/design/engine/deep-zoom.md](../../../docs/design/engine/deep-zoom.md), and [docs/process/best-practices.md](../../../docs/process/best-practices.md).
   - **Tests & Verification Tier**: Confirm the batch's acceptance criteria and Verification Tier tests (Rust unit/oracle, Vitest FSM/UI, Deno headless WebGPU compute/deep-zoom oracle, or Tier 3 browser checklist) are present and meaningful.
4. **Deliver Review Report**:
   - **Verdict**: `APPROVE` (ready for `/land`) or `REQUEST CHANGES` (blocked on P0/P1 items).
   - **Blockers (P0/P1)**: Numbered list with file/line links, concrete failure trace or violated invariant, and crisp fix recommendation (or *"None"*).
   - **Advisories (P2)**: Optional brief notes (non-blocking).
