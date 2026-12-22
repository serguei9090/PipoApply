# `.github/workflows`

## Overview

GitHub Actions automation for continuous integration, verifiable Chrome MV3 release packaging, and versioned `main` branch protection. Enforces Biome linting and formatting, typechecking, unit tests, extension builds, EGM documentation synchronization, and Tier 1 Playwright E2E browser tests on pushes and pull requests, gates merges to `main` via a repository ruleset, and automates version-validated, checksummed, provenance-attested GitHub Releases on `v*` git tags.

## Interface

- `ci.yml` (`name: CI`) — Triggered on `push` to `main` and all `pull_request` events; all 22 action steps across `actions/checkout`, `oven-sh/setup-bun`, `actions/cache`, `actions/setup-node`, and `actions/upload-artifact` are pinned to immutable 40-character commit SHAs with trailing version comments:
  - `biome-check` — Installs dependencies with `bun install --frozen-lockfile` and runs `bun run check` (`biome check .`).
  - `typecheck` — Installs dependencies with `bun install --frozen-lockfile` and runs `bun run lint` (`tsc --noEmit`).
  - `test` — Installs dependencies with `bun install --frozen-lockfile` and runs `bun run test` (`bun test tests/unit src`).
  - `build-extension` — Sets up Bun and Node.js `22`, installs dependencies with `bun install --frozen-lockfile`, and runs `bun run build:extension`.
  - `docs-check` — Sets up Bun and Node.js `22` and runs `bun run check:docs` (`node scripts/check-egm-docs.js`) to enforce EGM v0.2.0 documentation synchronization.
  - `e2e-tier1` (`timeout-minutes: 15`) — Sets up Bun and Node.js `22`, caches `~/.bun/install/cache`, extracts the resolved `@playwright/test` version from `bun.lock` to key `~/.cache/ms-playwright` on `${{ runner.os }}-playwright-<version>` (without broad `restore-keys`), installs dependencies with `bun install --frozen-lockfile`, installs Playwright Chromium with `bunx playwright install chromium` only on cache misses, runs `bun run test:e2e` with `CI=true` (strict mode, local fixtures only; never runs `test:e2e:live`), and uploads `playwright-report/` and `test-results/` as artifact `e2e-tier1-report` (7-day retention) on failure.
  - `ci-gate` — Aggregator job (`if: always()`) depending on `biome-check`, `typecheck`, `test`, `build-extension`, `docs-check`, and `e2e-tier1`; exits `0` only when every upstream job finishes with `success` (failing on `failure`, `cancelled`, or `skipped`).
- `release.yml` (`name: Release`) — Triggered on `push` of `v*` tags and manual `workflow_dispatch` dry runs; all 13 action steps across `actions/checkout`, `actions/setup-node`, `oven-sh/setup-bun`, `actions/cache`, `actions/upload-artifact`, `actions/download-artifact`, and `actions/attest-build-provenance` are pinned to immutable 40-character commit SHAs with trailing version comments:
  - `build-and-package` (`timeout-minutes: 15`) — Sets up Node.js `22`, validates `package.json` semver format (`^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$`) on all runs and additionally enforces exact `v*` git tag format and parity on tag pushes, sets up Bun with `~/.bun/install/cache` caching, installs dependencies with `bun install --frozen-lockfile`, runs `bun run check`, `bun run test`, `bun run lint`, `bun run check:docs`, and `bun run build:extension`, validates `dist/manifest.json` version parity (against `package.json` on `workflow_dispatch` dry runs, and across git tag, `package.json`, and `dist/manifest.json` on `v*` tag pushes), packages `dist/` into `pipoapply-v<version>-mv3.zip` with `pipoapply-v<version>-mv3.zip.sha256`, verifies `sha256sum -c`, and uploads the versioned workflow artifact.
  - `e2e-tier1` (`timeout-minutes: 15`) — Runs in parallel with `build-and-package` under `permissions: contents: read`; sets up Bun and Node.js `22`, caches `~/.bun/install/cache`, extracts the resolved `@playwright/test` version from `bun.lock` to key `~/.cache/ms-playwright` on `${{ runner.os }}-playwright-<version>` (without broad `restore-keys`), installs dependencies with `bun install --frozen-lockfile`, installs Playwright Chromium with `bunx playwright install chromium` only on cache misses, runs `bun run test:e2e` with `CI=true` (local fixtures only; never runs `test:e2e:live`), and uploads `playwright-report/` and `test-results/` as artifact `release-e2e-tier1-report` (7-day retention) on failure.
  - `publish-release` (`timeout-minutes: 10`) — Requires both `build-and-package` and `e2e-tier1` (`needs: [build-and-package, e2e-tier1]`) and is gated by `if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')` so `workflow_dispatch` dry runs skip this job without requesting write permissions; on `v*` tag pushes it downloads the packaged artifact, verifies its SHA-256 checksum, generates a GitHub build provenance attestation via SHA-pinned `actions/attest-build-provenance`, and publishes the GitHub Release via `gh release create --verify-tag`.
- [`../dependabot.yml`](../dependabot.yml) — Dependabot v2 configuration monitoring both the `github-actions` and `bun` ecosystems at `/` on a `weekly` schedule: `github-actions` updates are grouped into a single weekly pull request (`github-actions`), and `bun` minor/patch updates are grouped by `dependency-type` (`production-dependencies` and `development-dependencies`) while keeping major updates separate to avoid exhausting the default 5-PR cap.
- [`../rulesets/main-branch-protection.json`](../rulesets/main-branch-protection.json) — Versioned GitHub repository ruleset payload targeting `~DEFAULT_BRANCH` (`main`) with `enforcement: "active"` and `bypass_actors: []`:
  - `pull_request` — Requires all changes to `main` to land through pull requests (`required_approving_review_count` defaults to `0` for solo and automated agent workflows; set to `1` when team review is enabled).
  - `required_status_checks` — Enables `strict_required_status_checks_policy: true` (branch must be up to date with `main`) and requires the single GitHub Actions (`integration_id: 15368`) aggregator check `ci-gate`, which enforces all six CI jobs (`biome-check`, `typecheck`, `test`, `build-extension`, `docs-check`, and `e2e-tier1`).
  - `deletion` and `non_fast_forward` — Blocks branch deletion and force pushes on `main`.

## Invariants

- **Least-Privilege Permissions:** Both workflows default to `permissions: contents: read`; elevated `contents: write`, `id-token: write`, and `attestations: write` permissions are scoped exclusively to `release.yml:publish-release`, which is skipped on `workflow_dispatch` dry runs.
- **Immutable Workflow Action Pinning:** Every `uses:` entry in `ci.yml` and `release.yml` is pinned to a 40-character commit SHA with a matching trailing version comment and kept current via grouped weekly Dependabot `github-actions` pull requests configured in `.github/dependabot.yml`.
- **Reproducible Installs:** Every job installs dependencies using `bun install --frozen-lockfile`.
- **Release Version Parity:** `release.yml` fails the build unless `package.json:version` is valid semver and matches generated `dist/manifest.json:version`; on `v*` tag pushes, the git tag (`v<version>`), `package.json:version`, and `dist/manifest.json:version` must all match exactly.
- **Release E2E Manifest Isolation:** `release.yml:e2e-tier1` runs in an isolated runner job separate from `build-and-package` because `bun run test:e2e` sets `PIPO_E2E_LOCALHOST=1` (causing `scripts/compile-extension.js` to inject `http://127.0.0.1/*` into `dist/manifest.json`), ensuring the packaged `pipoapply-v<version>-mv3.zip` archive never contains localhost E2E permissions.
- **Concurrency Safety:** `ci.yml` cancels superseded in-progress pull request runs; `release.yml` sets `cancel-in-progress: false` so release jobs complete atomically.
- **Exact Status Check Context Parity:** The required check context in `.github/rulesets/main-branch-protection.json` (`ci-gate`) must match the aggregator job's `name:` field in `ci.yml` verbatim, and every CI job in `ci.yml` must be listed in `ci-gate`'s `needs:` so GitHub enforces all six checks (`biome-check`, `typecheck`, `test`, `build-extension`, `docs-check`, `e2e-tier1`) and any future CI jobs without requiring a ruleset update.

## Side Effects

- `ci.yml` reads/writes the GitHub Actions caches for `~/.bun/install/cache` and `~/.cache/ms-playwright`, builds `dist/` ephemerally on `ubuntu-latest` runners, and uploads `e2e-tier1-report` (`playwright-report/` and `test-results/`, 7-day retention) when `e2e-tier1` fails.
- `release.yml` reads/writes the GitHub Actions caches for `~/.bun/install/cache` and `~/.cache/ms-playwright`, uploads temporary release artifacts (5-day retention) on both `workflow_dispatch` dry runs and `v*` tag pushes, and uploads `release-e2e-tier1-report` (`playwright-report/` and `test-results/`, 7-day retention) when `e2e-tier1` fails; only `v*` tag pushes create signed build provenance attestations and publish GitHub Releases with zip archive and SHA-256 checksum assets.
- `.github/dependabot.yml` causes GitHub Dependabot to open grouped weekly pull requests updating pinned GitHub Actions commit SHAs and version comments, as well as weekly pull requests updating Bun dependencies in `package.json` and `bun.lock` (minor and patch updates grouped by `dependency-type`, major updates opened separately).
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
