# Agent and Contributor Guidelines

## Prerequisites

- **Bun** (for dependency installation, typechecking, unit tests, and Vite builds)
- **Node.js 22** (required alongside Bun by `scripts/compile-extension.cjs` for building the Chrome MV3 extension)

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
- **`typecheck`** — Runs `bun run lint` (`tsc --noEmit`) whenever any `*.{ts,tsx}` files are staged.

To run the same checks manually across the whole repository before committing:

```bash
bunx biome check .
bun run lint
```

## Verification Commands (CI-Matched)

Run all verification checks locally before pushing or opening a pull request. The `lint`, `test`, and `build:extension` commands match the `typecheck`, `test`, and `build-extension` jobs in `.github/workflows/ci.yml`:

```bash
bunx biome check .
bun run lint
bun test
bun run build:extension
```

- `bunx biome check .` (or `bun run check`) — Runs strict Biome linting and formatting checks across the repository.
- `bun run lint` — Runs strict TypeScript typechecking (`tsc --noEmit`).
- `bun test` — Runs the Bun unit test suite.
- `bun run build:extension` — Compiles the Chrome MV3 extension via `node scripts/compile-extension.cjs` and verifies `dist/background.js`, `dist/content.js`, `dist/pdf.worker.min.mjs`, `dist/sidepanel.html`, `dist/dashboard.html`, and `dist/manifest.json`.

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
- When adding, renaming, or removing directories, public exports, build scripts, or workflows, update both the local `README.md` and its parent index (`README.md`, `src/README.md`, etc.) in the same pull request.
- Keep `AGENTS.md` as the single source of truth for prerequisites, formatting, and verification commands.
