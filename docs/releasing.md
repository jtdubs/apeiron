# Releasing Apeiron

This document describes the repeatable, tag-driven release process for **Apeiron**, including versioning policy, changelog maintenance, and automated GitHub Pages & GitHub Release publishing.

## Versioning Convention

Apeiron follows [Semantic Versioning](https://semver.org/) (`vMAJOR.MINOR.PATCH`, optional pre-release suffix such as `-beta.1` or `-rc.1`), derived from our Conventional Commits history (`feat:`, `fix:`, `perf:`, `docs:`, `chore:`, `refactor:`, `test:`):

### Pre-`1.0` (`0.y.z`, current phase)
- **`patch` (`0.y.Z`)**: Bug fixes, performance improvements, documentation, CI, or test updates (`fix:`, `perf:`, `docs:`, `chore:`, `refactor:`, `test:`) with no new user-facing features and no breaking URL-state changes.
- **`minor` (`0.Y.0`)**: New user-facing features (`feat:` — new math/rendering capabilities, coloring modes, UI controls, presets) or breaking URL-state schema changes during `0.x` (documented under `### Breaking Changes` in [`CHANGELOG.md`](../CHANGELOG.md)).
- **`major` (`1.0.0`)**: Reserved for an explicit decision to declare `1.0` stability.

### Pre-Releases
- Hyphenated SemVer tags (for example `v0.1.0-beta.1` or `v1.0.0-rc.1`) must match `"version"` in [`package.json`](../package.json) and `version` in [`rust-math/Cargo.toml`](../rust-math/Cargo.toml) exactly, and are automatically marked as GitHub Pre-releases by [`.github/workflows/release.yml`](../.github/workflows/release.yml).

## Cutting a Release

Releases are automated by [`.github/workflows/release.yml`](../.github/workflows/release.yml) whenever a SemVer tag matching `v*.*.*` is pushed to GitHub. You can run this flow interactively with the **`/release`** agent skill (`.agents/skills/release/SKILL.md`).

### 1. Pre-Release Checklist

1. Ensure `main` is green in GitHub Actions CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) and no in-flight worktrees need to land first.
2. Determine the target SemVer version (`X.Y.Z`) from commits since the last tag.
3. In an isolated worktree (`.worktrees/release-vX.Y.Z`), update the version in lockstep across all manifests:
   - [`package.json`](../package.json) (`"version"`)
   - `package-lock.json` (`npm install --package-lock-only`)
   - [`rust-math/Cargo.toml`](../rust-math/Cargo.toml) (`version`)
   - `rust-math/Cargo.lock` (`cd rust-math && cargo check --tests` after `npm run build:deps`)
4. Update [`CHANGELOG.md`](../CHANGELOG.md): synthesize unrecorded commits since the previous tag, move them under a dated `## [X.Y.Z] - YYYY-MM-DD` heading matching the exact version, and keep a fresh `## [Unreleased]` heading at the top.
5. Run full local verification inside the worktree:
   ```bash
   npm run presubmit && npm run build
   ```
6. Commit and land onto local `main` with the conventional release commit message:
   ```text
   chore(release): prepare vX.Y.Z
   ```

### 2. Push & Tag

The primary remote (`origin`) points to our internal Forgejo instance (`git@git.dubs.zone:jtdubs/apeiron.git`), which is configured to push-mirror branches and tags to public GitHub (`jtdubs/apeiron`). Push `main` first, then create an annotated tag on `main` and push the tag to `origin`:

```bash
jj git push --bookmark main --no-pager
git tag -a vX.Y.Z -m "Apeiron vX.Y.Z" main
git push origin vX.Y.Z
```

> [!NOTE]
> `.forgejo/workflows/pages.yml` triggers only on `main` branch pushes (not tag pushes), so pushing the tag will not trigger redundant Forgejo builds.

### 3. Automated Pipeline & Validation

Once Forgejo push-mirrors `main` and `vX.Y.Z` to GitHub (typically a 5–30 second delay), GitHub Actions triggers [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) and [`.github/workflows/release.yml`](../.github/workflows/release.yml). `release.yml`:
1. Verifies that the tag version (`X.Y.Z`) matches both `package.json` and `rust-math/Cargo.toml`.
2. Runs `cargo-deny` license/source checks, `npm run presubmit:tier1`, and `npm run build`.
3. Builds the `mdBook` user guide into `dist/docs` (when `book/book.toml` is present) and packages `apeiron-vX.Y.Z-dist.tar.gz` along with `SHA256SUMS`.
4. Deploys the production bundle to GitHub Pages (`https://jtdubs.github.io/apeiron/`).
5. Extracts the `## [X.Y.Z]` section from `CHANGELOG.md`, marks hyphenated tags as pre-releases, and publishes a GitHub Release with `apeiron-vX.Y.Z-dist.tar.gz` and `SHA256SUMS` attached.

Because `origin` points to Forgejo rather than GitHub, pass `--repo jtdubs/apeiron` explicitly to all `gh` commands when verifying the workflows and release:

```bash
gh run list --repo jtdubs/apeiron --limit 5
gh run watch <run-id> --repo jtdubs/apeiron --exit-status
gh release view vX.Y.Z --repo jtdubs/apeiron
```
