# Agent and Contributor Guidelines

## Prerequisites

- **Bun** (for dependency installation, typechecking, unit tests, and Vite builds)
- **Node.js 22** (required alongside Bun by `scripts/compile-extension.js` for building the Chrome MV3 extension)

## Local Setup

Install dependencies using the frozen lockfile to match CI (this also runs the `prepare` script to install Lefthook git hooks into `.git/hooks/pre-commit`):

```bash
bun install --frozen-lockfile
```

If you need to re-install the git hooks manually at any time, run:

```bash
bunx lefthook install
```

## Pre-Commit Hooks (Lefthook)

Commits are guarded by cross-platform [Lefthook](./lefthook.yml) `pre-commit` hooks running in parallel:

- **`biome-check`** — Runs `bunx biome check --staged --no-errors-on-unmatched` in strict mode (formatting, linting, and import organization on staged files).
- **`typecheck`** — Runs `bun run lint` (`tsc --noEmit`) whenever any `*.{ts,tsx,json}` or `bun.lock` files are staged.
- **`docs-check`** — Runs `bun run check:docs` (`node scripts/check-egm-docs.js`) to validate EGM v0.2.0 documentation contracts on every commit.

To run the same checks manually across the whole repository before committing:

```bash
bunx biome check .
bun run lint
bun run check:docs
```

## Verification Commands (CI-Matched)

Run all verification checks locally before pushing or opening a pull request. The `check`, `lint`, `test`, `build:extension`, `check:docs`, and `test:e2e` commands match the `biome-check`, `typecheck`, `test`, `build-extension`, `docs-check`, and `e2e-tier1` jobs in `.github/workflows/ci.yml`:

```bash
bunx playwright install --with-deps chromium # one-time Chromium setup for E2E (use `bunx playwright install chromium` on macOS/Windows)
bunx biome check .
bun run lint
bun run test
bun run build:extension
bun run check:docs
bun run test:e2e
```

- `bunx playwright install --with-deps chromium` (or `bunx playwright install chromium` on macOS/Windows) — Installs the Playwright Chromium binary (and Linux system libraries with `--with-deps`) required to launch the compiled MV3 extension in E2E tests.
- `bunx biome check .` (or `bun run check`) — Runs strict Biome linting and formatting checks across the repository.
- `bun run lint` — Runs strict TypeScript typechecking (`tsc --noEmit`).
- `bun run test` — Runs the Bun unit test suite (`bun test tests/unit src`), excluding Playwright E2E specs in `tests/e2e/`.
- `bun run build:extension` — Compiles the Chrome MV3 extension via `node scripts/compile-extension.js` and verifies `dist/background.js`, `dist/content.js`, `dist/pdf.worker.min.mjs`, `dist/theme-init.js`, `dist/sidepanel.html`, `dist/dashboard.html`, and `dist/manifest.json`.
- `bun run check:docs` — Runs `node scripts/check-egm-docs.js` to verify EGM v0.2.0 headings and relative Markdown links across top-level contracts (`README.md`, `tests/README.md`, `.github/workflows/README.md`, `docs/README.md`), `tests/README.md` coverage of `tests/unit/`, `tests/e2e/`, and `tests/fixtures/` plus stale test and fixture reference detection, mandatory `README.md` presence and direct child-directory indexing across every directory in `src/` and `scripts/`, sibling non-barrel file coverage (`.ts`, `.tsx`, `.cjs`, `.js`, `.css`, `.json`), exported symbol coverage (`.ts`/`.tsx`), and stale sibling file references.
- `bun run test:e2e` — Builds the MV3 extension and runs the CI-safe Tier 1 Playwright suite (`tests/e2e/tier1-fixtures.spec.ts` and `tests/e2e/a11y-target-size.spec.ts`) against local HTML fixtures with no external network calls (set `CI=true` — matching `.github/workflows/ci.yml` `CI=true bun run test:e2e` — for `--headless=new` headless execution, 1 Playwright retry, and `trace: "on-first-retry"` artifact capture; `bun run test:e2e:live` targets live external ATS sites and is intentionally excluded from CI).

## Branch Protection (`main`)

The `main` branch is protected by a versioned GitHub ruleset ([`.github/rulesets/main-branch-protection.json`](./.github/rulesets/main-branch-protection.json)):

- All changes to `main` must land through pull requests — direct pushes, force pushes, and branch deletion are blocked.
- Pull request branches must be up to date with `main` (`strict_required_status_checks_policy: true`) and pass the required GitHub Actions `ci-gate` aggregator check (which enforces all six CI jobs: `biome-check`, `typecheck`, `test`, `build-extension`, `docs-check`, and `e2e-tier1`) before merge.
- Do not rename the `ci-gate` job `name:` in `.github/workflows/ci.yml` without updating `.github/rulesets/main-branch-protection.json` and re-applying the ruleset; when adding new CI jobs to `ci.yml`, wire them into `ci-gate`'s `needs:` list so they are automatically enforced. See [`.github/workflows/README.md`](./.github/workflows/README.md) for the administrator `gh api` apply and verification runbook.

## Formatting (`biome.json`)

Code formatting, import organization, and recommended lint rules are configured in [`biome.json`](./biome.json):

```bash
bun run format
```

- `bun run format` — Runs `biome check --write .` to format files (tabs, 100-character line width, double quotes), organize imports, and apply Biome checks.
- `bun run check` — Runs `biome check .` without writing changes.

## EGM v0.2.0 Documentation Synchronization

Major top-level directories (`scripts/`, `src/`, `tests/`, `.github/workflows/`, `docs/`) and `src/` subsystems maintain local EGM v0.2.0 `README.md` contracts with five standard sections: `Overview`, `Interface`, `Invariants`, `Side Effects`, and `Verification`.

- Read the relevant directory `README.md` contract before modifying implementation files in that area.
- Any code changes in `src/` or `scripts/` that add, rename, or remove non-barrel files, exported symbols, build scripts, or workflows require synchronized updates to the sibling EGM `README.md` (and parent index such as `README.md` or `src/README.md` when structure changes) in the same pull request, verified with `bun run check:docs`.
- Keep `AGENTS.md` as the single source of truth for prerequisites, formatting, and verification commands.
