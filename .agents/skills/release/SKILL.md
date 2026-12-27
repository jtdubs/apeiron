---
name: release
description: >-
  Coordinate a SemVer release of Apeiron: analyze changes since the last tag, recommend patch/minor/major,
  update version manifests and CHANGELOG.md in lockstep in an isolated worktree, verify npm presubmit and
  production build, land onto main, and (after explicit confirmation) push main and an annotated tag to Forgejo
  (origin) and validate the mirrored GitHub Actions CI, Pages deployment, and GitHub Release.
  Activate when the user invokes /release or asks to cut, prepare, or publish a patch, minor, or major release.
---

# Release Coordination Workflow (`/release`)

Use this workflow to prepare, verify, tag, and deploy a SemVer release of **Apeiron** cleanly and repeatably.

## Core Release Rules

1. **Never Push or Tag Autonomously**: Per [AGENTS.md](../../../AGENTS.md), never push commits or tags to `origin` without explicit user authorization. Always pause at the **Push & Tag Confirmation Gate** (Stage 3) to show the target version, commit summary, and exact push/tag commands unless the user explicitly authorized pushing and tagging in their `/release` request.
2. **Strict Worktree Isolation**: Perform all release-prep edits and `npm run presubmit` / `npm run build` runs inside `.worktrees/release-v<version>`, never directly in `<repo-root>`. Always pass `--no-pager` to `jj` commands.
3. **Lockstep Version Manifests & Changelog**: Every release commit MUST update the version in lockstep across:
   - `package.json` (`"version"`)
   - `package-lock.json` (refreshed via `npm install --package-lock-only`)
   - `rust-math/Cargo.toml` (`version`)
   - `rust-math/Cargo.lock` (refreshed via `npm run build:deps && (cd rust-math && cargo check --tests)`)
   - `CHANGELOG.md` (move `## [Unreleased]` items under `## [<version>] - YYYY-MM-DD`, leaving a fresh `## [Unreleased]` header)
4. **Conventional Release Commit**: Always describe the release commit as:
   ```text
   chore(release): prepare v<version>
   ```
5. **Forgejo → GitHub Push-Mirror & Explicit `--repo`**: `origin` points to our internal Forgejo repository (`git@git.dubs.zone:jtdubs/apeiron.git`), which push-mirrors branches and tags to public GitHub (`jtdubs/apeiron`). Because `origin` is not GitHub, **always pass `--repo jtdubs/apeiron` explicitly to every `gh` command**, and account for a brief (typically 5–30s) Forgejo → GitHub push-mirror sync delay before the GitHub Actions runs appear.
6. **Post-Push CI, Pages & Release Validation**: Never consider a release complete until GitHub Actions `CI` (`ci.yml`) and `Release & Deploy to GitHub Pages` (`release.yml`) finish green and `gh release view v<version> --repo jtdubs/apeiron` shows the expected changelog notes, `apeiron-v<version>-dist.tar.gz`, and `SHA256SUMS`.

## Versioning Policy & SemVer Recommendation Rules

Analyze all commits since the latest `v*.*.*` tag:

- **`patch` (`0.y.Z`)**: Exclusively `fix:`, `docs:`, `chore:`, `refactor:`, `test:`, or `perf:` commits with no new user-facing capabilities.
- **`minor` (`0.Y.0`)**: Includes any `feat:` commits (new rendering/math capabilities, UI features, bookmarks, colorings) or breaking state/URL schema changes during `0.x`.
- **`major` (`1.0.0`)**: Only when the user explicitly asks to declare `1.0` stability.

## Procedure

### Stage 0 — Pre-Flight & Change Analysis

1. Verify repo cleanliness and active worktrees:
   ```bash
   jj status --no-pager -R <repo-root>
   jj workspace list --no-pager -R <repo-root>
   ```
   - If other active feature worktrees exist, mention them so the user doesn't cut a release before an in-flight fix lands.
2. Find the latest release tag and inspect commits since that tag:
   ```bash
   git -C <repo-root> describe --tags --abbrev=0 --match 'v*.*.*' 2>/dev/null || true
   ```
   - Read current `"version"` from `package.json`.
   - List commits on `main` since the last tag (`jj log --no-pager -R <repo-root> -r '<last-tag>..main'`).

### Stage 1 — SemVer Recommendation & Version Confirmation

Present a concise summary:
- Current version & last tag
- Commit breakdown (`feat`, `fix`, `perf`, `docs`, etc.)
- Recommended bump + target version (`vX.Y.Z`) and rationale (honoring any explicit version requested by the user)

### Stage 2 — Prepare & Verify Release Commit (Isolated Worktree)

1. Create and bootstrap an isolated worktree:
   ```bash
   mkdir -p .worktrees
   jj workspace add .worktrees/release-v<version> -r main --no-pager
   jj describe -m "chore(release): prepare v<version>" --no-pager -R .worktrees/release-v<version>
   cd .worktrees/release-v<version> && direnv exec <repo-root> npm ci
   ```
2. Update `package.json` (`"version": "<version>"`), refresh `package-lock.json` via `direnv exec <repo-root> npm install --package-lock-only`, update `rust-math/Cargo.toml` (`version = "<version>"`), and update `CHANGELOG.md` with a dated `## [<version>] - YYYY-MM-DD` section (preserving `## [Unreleased]` at the top).
3. Verify full presubmit (which also refreshes `rust-math/Cargo.lock`) and production Vite build inside `.worktrees/release-v<version>`:
   ```bash
   direnv exec <repo-root> npm run presubmit && direnv exec <repo-root> npm run build
   ```
4. Land onto local `main` and prune the worktree (per `/land`).

### Stage 3 — Push & Tag Gate

1. Present the landed commit ID (`chore(release): prepare v<version>`) and exact push/tag commands, and **confirm with the user before pushing** (unless explicitly pre-authorized in the current turn).
2. Push `main` first (using `jj`), then create and push the annotated git tag to `origin` (Forgejo, which push-mirrors both `main` and the tag to GitHub `jtdubs/apeiron`):
   ```bash
   jj git push --bookmark main --no-pager -R <repo-root>
   git -C <repo-root> tag -a v<version> -m "Apeiron v<version>" main
   git -C <repo-root> push origin v<version>
   ```

### Stage 4 — Monitor & Validate Mirrored GitHub Actions & Release

1. Wait briefly for the Forgejo → GitHub push-mirror sync (usually 5–30 seconds), then poll until the mirrored `CI` (`main`) and `Release & Deploy to GitHub Pages` (`v<version>`) runs appear on `jtdubs/apeiron`:
   ```bash
   gh run list --repo jtdubs/apeiron --limit 5
   ```
2. Watch both triggered runs to completion:
   ```bash
   gh run watch <run-id> --repo jtdubs/apeiron --exit-status
   ```
3. Verify the published GitHub Release (notes, prerelease flag if hyphenated, and attached `apeiron-v<version>-dist.tar.gz` + `SHA256SUMS` assets):
   ```bash
   gh release view v<version> --repo jtdubs/apeiron
   ```
4. Report the GitHub Release URL, GitHub Pages deployment URL (`https://jtdubs.github.io/apeiron/`), and workflow status. If any job fails, fetch logs (`gh run view <run-id> --repo jtdubs/apeiron --log-failed`) and report the exact root cause.
