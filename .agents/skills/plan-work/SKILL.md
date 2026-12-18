---
name: plan-work
description: >-
  Break an Apeiron roadmap phase or feature design into an actionable, batch-sized operational work plan
  in docs/plans/<name>-plan.md. Activate when the user invokes /plan-work, /create-plan, or asks to
  plan the batches for a phase or feature.
---

# Plan Work Workflow (`/plan-work`)

Use this workflow to decompose a roadmap phase (from [docs/roadmap.md](../../../docs/roadmap.md)) or a feature design into a concrete, reviewable sequence of implementation batches stored in `docs/plans/<name>-plan.md`.

## Planning Rules

1. **Cohesive Subsystem Batches**: Partition along **natural subsystem boundaries** (`schema/MemoryLayout.json` + codegen, `rust-math` core + oracle tests, WGSL shader modules + Deno tests, engine orchestration/FSM, or React/Zustand UI) rather than artificial LOC quotas. Keep unit/oracle/compute tests in the same batch as the code they verify.
2. **Incremental Integrability**: Every batch must leave the workspace compiling and `npm run presubmit` green when landed on `main`.
3. **Topological Ordering**: Schema (`schema/MemoryLayout.json`), `rust-math` core/oracle, and pure TS FSMs come before WGSL compute/raster passes and React UI consumers.
4. **Explicit Verification Tier**: Tag every batch with its Verification Tier from [AGENTS.md](../../../AGENTS.md) (`Tier 1: Pure Host`, `Tier 2: Headless WebGPU / Deno`, or `Tier 3: Interactive Browser / Visual`).
5. **Pragmatic Scope**: Enforce Apeiron's architectural boundaries (Zero React DOM in Hot Paths, Strict Execution Domains, SSOT layout schema, Shader Modularization, Data-First Testing) and avoid speculative abstractions.
6. **Domain-Cohesive Modules & Topical Tests**: Place new domains or test topics in dedicated modules or topical test files rather than appending unrelated concerns to catch-all files. Never propose mechanical `_1`/`_2` splits solely for line count.

## Procedure

1. **Read Context**: Read [docs/README.md](../../../docs/README.md), [docs/roadmap.md](../../../docs/roadmap.md), relevant architecture/design docs (`docs/architecture/`, `docs/design/engine/`, `docs/process/best-practices.md`), and inspect existing code in the target subsystems.
2. **Decompose into Batches**:
   - Group work into numbered batches (`Batch 1`, `Batch 2`, ...).
   - For each batch, specify:
     - Checkbox `- [ ] **Batch N: <Title>**`
     - **Scope & Primary Files**: Concrete modules/shaders/tests to create or modify.
     - **Key Invariants / Acceptance Criteria**: Specific behaviors and Rust/Vitest/Deno tests required.
     - **Verification Tier**: Tier 1, Tier 2, or Tier 3.
     - **Suggested Worktree Name**: e.g. `.worktrees/smart-reference-selection`.
3. **Write Plan**:
   - Write `docs/plans/<name>-plan.md`.
   - Add an entry to `docs/plans/README.md`.
4. **Review Handoff**: Present a concise summary of the batch sequence to the user for review before any `/implement` work begins.
