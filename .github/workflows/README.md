# `.github/workflows`

## Overview

GitHub Actions automation for continuous integration, verifiable Chrome MV3 release packaging, and versioned `main` branch protection. Enforces Biome linting and formatting, typechecking, unit tests, extension builds, EGM documentation synchronization, and Tier 1 Playwright E2E browser tests on pushes and pull requests, gates merges to `main` via a repository ruleset, and automates version-validated, checksummed, provenance-attested GitHub Releases on `v*` git tags.

## Interface

- `ci.yml` (`name: CI`) — Triggered on `push` to `main` and all `pull_request` events:
  - `biome-check` — Installs dependencies with `bun install --frozen-lockfile` and runs `bun run check` (`biome check .`).
  - `typecheck` — Installs dependencies with `bun install --frozen-lockfile` and runs `bun run lint` (`tsc --noEmit`).
  - `test` — Installs dependencies with `bun install --frozen-lockfile` and runs `bun run test` (`bun test tests/unit src`).
  - `build-extension` — Sets up Bun and Node.js `22`, installs dependencies with `bun install --frozen-lockfile`, and runs `bun run build:extension`.
  - `docs-check` — Sets up Bun and Node.js `22` and runs `bun run check:docs` (`node scripts/check-egm-docs.js`) to enforce EGM v0.2.0 documentation synchronization.
  - `e2e-tier1` (`timeout-minutes: 15`) — Sets up Bun and Node.js `22`, caches `~/.bun/install/cache` and `~/.cache/ms-playwright`, installs dependencies with `bun install --frozen-lockfile`, installs Playwright Chromium and Linux system libraries with `bunx playwright install --with-deps chromium`, runs `bun run test:e2e` with `CI=true` (strict mode, local fixtures only; never runs `test:e2e:live`), and uploads `playwright-report/` and `test-results/` as artifact `e2e-tier1-report` (7-day retention) on failure.
- `release.yml` (`name: Release`) — Triggered on `push` of `v*` tags:
  - `build-and-package` (`timeout-minutes: 15`) — Sets up Node.js `22` (`actions/setup-node@v4`), validates semver tag format (`^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$`) against `package.json`, sets up Bun with `~/.bun/install/cache` caching (`actions/cache@v4`), installs dependencies with `bun install --frozen-lockfile`, runs `bun run check`, `bun run test`, `bun run lint`, `bun run check:docs`, and `bun run build:extension`, validates `dist/manifest.json` version parity, packages `dist/` into `pipoapply-v<version>-mv3.zip` with `pipoapply-v<version>-mv3.zip.sha256`, and uploads the versioned workflow artifact.
  - `publish-release` (`timeout-minutes: 10`) — Downloads the packaged artifact, verifies its SHA-256 checksum, generates a GitHub build provenance attestation via `actions/attest-build-provenance@v2`, and publishes the GitHub Release via `gh release create --verify-tag`.
- [`../rulesets/main-branch-protection.json`](../rulesets/main-branch-protection.json) — Versioned GitHub repository ruleset payload targeting `~DEFAULT_BRANCH` (`main`) with `enforcement: "active"` and `bypass_actors: []`:
  - `pull_request` — Requires all changes to `main` to land through pull requests (`required_approving_review_count` defaults to `0` for solo and automated agent workflows; set to `1` when team review is enabled).
  - `required_status_checks` — Enables `strict_required_status_checks_policy: true` (branch must be up to date with `main`) and requires all four GitHub Actions (`integration_id: 15368`) checks: `typecheck`, `test`, `build-extension`, and `docs-check`.
  - `deletion` and `non_fast_forward` — Blocks branch deletion and force pushes on `main`.

## Invariants

- **Least-Privilege Permissions:** Both workflows default to `permissions: contents: read`; elevated `contents: write`, `id-token: write`, and `attestations: write` permissions are scoped exclusively to `release.yml:publish-release`.
- **Reproducible Installs:** Every job installs dependencies using `bun install --frozen-lockfile`.
- **Release Version Parity:** `release.yml` fails the build unless the pushed git tag (`v<version>`), `package.json:version`, and generated `dist/manifest.json:version` all match exactly.
- **Concurrency Safety:** `ci.yml` cancels superseded in-progress pull request runs; `release.yml` sets `cancel-in-progress: false` so release jobs complete atomically.
- **Exact Status Check Context Parity:** Required check contexts in `.github/rulesets/main-branch-protection.json` (`typecheck`, `test`, `build-extension`, `docs-check`) must match the `name:` fields in `ci.yml` verbatim so GitHub enforces every CI job before merge.

## Side Effects

- `ci.yml` reads/writes the GitHub Actions caches for `~/.bun/install/cache` and `~/.cache/ms-playwright`, builds `dist/` ephemerally on `ubuntu-latest` runners, and uploads `e2e-tier1-report` (`playwright-report/` and `test-results/`, 7-day retention) when `e2e-tier1` fails.
- `release.yml` reads/writes the GitHub Actions cache for `~/.bun/install/cache`, uploads temporary release artifacts (5-day retention), creates signed build provenance attestations, and publishes GitHub Releases with zip archive and SHA-256 checksum assets.
- Applying `.github/rulesets/main-branch-protection.json` with `gh api` creates or updates the live GitHub repository ruleset on `serguei9090/PipoApply` (requires a repository administrator token with `administration: write` permission).

## Verification

Run the CI-matched checks locally before pushing or opening a pull request:

```bash
bun install --frozen-lockfile
bunx playwright install --with-deps chromium
bun run check
bun run lint
bun run test
bun run build:extension
bun run check:docs
bun run test:e2e
```

### Apply and Verify the `main` Branch Protection Ruleset

> **Prerequisites:** GitHub CLI (`gh`) authenticated as a repository administrator with `administration: write` permission (standard read-only CI tokens cannot modify repository rulesets).

Apply the versioned ruleset idempotently (creates the ruleset if absent, or updates the existing `"Protect main"` ruleset in place):

```bash
RULESET_FILE=".github/rulesets/main-branch-protection.json"
RULESET_NAME="$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).name)' "$RULESET_FILE")"
RULESET_ID="$(gh api repos/serguei9090/PipoApply/rulesets --jq ".[] | select(.name == \"$RULESET_NAME\") | .id" | head -n 1)"

if [ -n "$RULESET_ID" ]; then
  gh api --method PUT "repos/serguei9090/PipoApply/rulesets/$RULESET_ID" --input "$RULESET_FILE"
else
  gh api --method POST repos/serguei9090/PipoApply/rulesets --input "$RULESET_FILE"
fi
```

Verify active enforcement via the GitHub API:

```bash
# Confirm the active ruleset is present
gh api repos/serguei9090/PipoApply/rulesets

# Confirm main reports protected: true
gh api repos/serguei9090/PipoApply/branches/main --jq '{branch: .name, protected: .protected}'
```
