---
name: audit
description: >-
  Run a structured, read-only codebase audit of Apeiron using an automated static baseline plus parallel
  subsystem- or theme-scoped research subagents, synthesizing evidence-backed findings (P0-P3) and
  batchable remediation proposals. Activate when the user invokes /audit or asks for a full or focused
  (math/precision, GPU performance, architecture, test coverage) audit.
---

# Codebase Audit Workflow (`/audit`)

Use this workflow to perform a thorough, evidence-backed, read-only audit of **Apeiron** — either a full-codebase health audit or a focused thematic re-audit (e.g., deep-zoom precision & BLA invariants, WebGPU shader/pass performance, React/engine boundary isolation, or test determinism).

## Core Audit Rules

1. **Strictly Read-Only**: Never edit source files, modify `docs/`, or create commits during the audit itself. Only write the final report (as a conversation artifact, or into `docs/plans/` if the user explicitly asks to commit it).
2. **Evidence-Backed Only**: Every finding must cite exact `file:line`, symbol name, concrete failure or overhead mechanism, and an actionable fix. Reject generic or speculative advice.
3. **Verify Against Ground Truth**: Cross-check architectural, schema, and math claims against [AGENTS.md](../../../AGENTS.md), `docs/`, and `schema/MemoryLayout.json` rather than assuming behavior from memory.
4. **Calibrated Severity**:
   - **P0 (Critical)**: Precision corruption / silent wrong fractal math, GPU buffer out-of-bounds / memory layout mismatch, or unconditional crash/device loss.
   - **P1 (High)**: Reproducible bugs/invariant violations, architectural boundary breaches (React state in hot render paths, math in TS, magic buffer offsets), or hot-path GPU/worker performance regressions.
   - **P2 (Medium)**: Edge-case bugs, shader/module cohesion debt, test harness duplication, or docs-to-code drift.
   - **P3 (Low)**: Minor idioms, dead-code cleanup, or optional polish.

## Procedure

### 1. Choose Partitioning Strategy

- **Full Codebase Audit** (partition along subsystem boundaries — 5 parallel `research` subagents):
  1. **Rust Math Core (`rust-math/src/`, `rust-math/tests/`)**: Arbitrary-precision fixed-point, `ComplexExp`, reference orbits, BLA tree construction, 3-layer oracle, WASM boundary safety.
  2. **Schema & WGSL Shaders (`schema/`, `scripts/`, `src/engine/shaders/`)**: `MemoryLayout.json` SSOT integrity, WGSL modularization, inline Zhuoran rebasing, BLA stepping, `f32`/`FloatExp` precision, GPU memory access patterns.
  3. **Engine, FSM & Workers (`src/engine/`, `src/engine/math-workers/`, `src/util/`)**: `ProgressiveRenderScheduler` FSM purity, `RenderOrchestrator`, `PassManager`, WebWorker cancellation/races, telemetry overhead, zero-DOM headless cleanliness.
  4. **React UI & Stores (`src/ui/components/`, `src/ui/stores/`)**: Zero React DOM in Hot Paths (`useRef`/rAF isolation), Zustand subscriptions, viewport input handling, HUD/bookmark ergonomics.
  5. **Tests & Docs (`tests/`, `src/**/__tests__/`, `docs/`, `AGENTS.md`)**: Coverage gaps, oracle determinism, flaky timing assumptions, docs-to-code drift.

- **Focused Thematic Audit** (partition into 2–3 deep-dive `research` subagents by concern):
  - Example (Deep-Zoom Math & GPU Pipeline):
    1. **Rust Fixed-Point, Reference Orbits & BLA**
    2. **WGSL Perturbation, Rebasing & Pass Dispatch**
    3. **3-Layer Oracle & Headless Test Coverage**

### 2. Phase 0 — Automated Baseline (Run Concurrently with Subagents)

Collect objective static signal on `main`:
- Per-subsystem source vs test line counts and largest files (triage signal only — never a quota for mechanical splits).
- Inventories of `TODO`/`FIXME`/`HACK`, `any`/`@ts-ignore`/`@ts-expect-error`, `unsafe`, `unwrap()`/`expect()`, and hardcoded numeric offsets in shaders/engine.
- Stricter diagnostic Rust clippy pass:
  ```bash
  cd rust-math && direnv exec <repo-root> cargo clippy --lib -- -W clippy::perf -W clippy::unwrap_used -W clippy::expect_used -W clippy::panic
  ```

### 3. Phase 1 — Parallel Deep-Dive Investigation

- Launch all read-only `research` subagents concurrently via `invoke_subagent` (`TypeName: "research"`, `Model: "inherit"`).
- Give each subagent its exact file list, evaluation dimensions, read-only constraint, and required output format (strengths + numbered findings `P0`–`P3` with `file:line`, symbol, evidence/impact, and concrete fix).
- Wait reactively for all subagents to report back (never poll in a loop).

### 4. Phase 2 — Synthesis & Remediation Batching

- Deduplicate cross-slice findings and consolidate into a single report (conversation artifact by default, or `docs/plans/<name>-audit.md` if the user asks to commit it).
- Group findings into a **Recommended Remediation Plan** table of cohesive, topologically ordered batches ready for `/plan-work` or `/orchestrate`, tagged with their Verification Tier (`Tier 1`, `Tier 2`, or `Tier 3`).

### 5. Handoff

- Point the user to the audit report with the top-line takeaway (P0/P1 counts, biggest leverage areas) and ask whether to save it to `docs/plans/`, convert selected batches via `/plan-work`, or execute them end-to-end via `/orchestrate`.
