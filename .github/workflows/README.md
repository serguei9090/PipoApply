# `.github/workflows`

## Overview

GitHub Actions automation for continuous integration and verifiable Chrome MV3 release packaging. Enforces typechecking, unit tests, and extension builds on pushes and pull requests, and automates version-validated, checksummed, provenance-attested GitHub Releases on `v*` git tags.

## Interface

- `ci.yml` (`name: CI`) — Triggered on `push` to `main` and all `pull_request` events:
  - `typecheck` — Installs dependencies with `bun install --frozen-lockfile` and runs `bun run lint` (`tsc --noEmit`).
  - `test` — Installs dependencies with `bun install --frozen-lockfile` and runs `bun test`.
  - `build-extension` — Sets up Bun and Node.js `22`, installs dependencies with `bun install --frozen-lockfile`, and runs `bun run build:extension`.
  - `docs-check` — Sets up Bun and Node.js `22` and runs `bun run check:docs` (`node scripts/check-egm-docs.cjs`) to enforce EGM v0.2.0 documentation synchronization.
- `release.yml` (`name: Release`) — Triggered on `push` of `v*` tags:
  - `build-and-package` (`timeout-minutes: 15`) — Sets up Node.js `22` (`actions/setup-node@v4`), validates semver tag format (`^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$`) against `package.json`, sets up Bun with `~/.bun/install/cache` caching (`actions/cache@v4`), installs dependencies with `bun install --frozen-lockfile`, runs `bun run check`, `bun test`, `bun run lint`, `bun run check:docs`, and `bun run build:extension`, validates `dist/manifest.json` version parity, packages `dist/` into `pipoapply-v<version>-mv3.zip` with `pipoapply-v<version>-mv3.zip.sha256`, and uploads the versioned workflow artifact.
  - `publish-release` (`timeout-minutes: 10`) — Downloads the packaged artifact, verifies its SHA-256 checksum, generates a GitHub build provenance attestation via `actions/attest-build-provenance@v2`, and publishes the GitHub Release via `gh release create --verify-tag`.

## Invariants

- **Least-Privilege Permissions:** Both workflows default to `permissions: contents: read`; elevated `contents: write`, `id-token: write`, and `attestations: write` permissions are scoped exclusively to `release.yml:publish-release`.
- **Reproducible Installs:** Every job installs dependencies using `bun install --frozen-lockfile`.
- **Release Version Parity:** `release.yml` fails the build unless the pushed git tag (`v<version>`), `package.json:version`, and generated `dist/manifest.json:version` all match exactly.
- **Concurrency Safety:** `ci.yml` cancels superseded in-progress pull request runs; `release.yml` sets `cancel-in-progress: false` so release jobs complete atomically.

## Side Effects

- `ci.yml` reads/writes the GitHub Actions cache for `~/.bun/install/cache` and builds `dist/` ephemerally on `ubuntu-latest` runners.
- `release.yml` reads/writes the GitHub Actions cache for `~/.bun/install/cache`, uploads temporary release artifacts (5-day retention), creates signed build provenance attestations, and publishes GitHub Releases with zip archive and SHA-256 checksum assets.

## Verification

Run the CI-matched checks locally before pushing or opening a pull request:

```bash
bun install --frozen-lockfile
bun run check
bun run lint
bun test
bun run build:extension
bun run check:docs
```
