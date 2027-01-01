# PipoApply

Local-first Chrome Manifest V3 extension for human-in-the-loop job application autofill across Greenhouse, Lever, Ashby, Workday, iCIMS, SmartRecruiters, BambooHR, Taleo, Rippling, Workable, and custom ATS forms.

## Overview

PipoApply stores your candidate profile, role-tailored PDF/Markdown resumes (in IndexedDB), reusable Q&A dictionary, and application history 100% locally in the browser. It supports optional BYOK or local AI providers (Google Gemini, OpenRouter, Anthropic, Ollama, OpenAI-Compatible / LM Studio) via direct `fetch()` with Zod validation, plus a non-blocking Tab Queue engine.

## Interface (Repository Blueprint)

| Path | Contract | Purpose |
| :--- | :--- | :--- |
| `scripts/` | [scripts/README.md](./scripts/README.md) | MV3 extension build and `dist/manifest.json` generator (`compile-extension.js`), EGM v0.2.0 documentation validator (`check-egm-docs.js`), and Windows Playwright Chrome CDP attachment helper (`playwright-attach.ps1`). |
| `src/` | [src/README.md](./src/README.md) | Core engine, 3-layer React/Tailwind UI, design tokens (`styles/`), domain features, and MV3 entrypoints. |
| `tests/` | [tests/README.md](./tests/README.md) | Bun unit test suite (`tests/unit/`), Playwright E2E specs (`tests/e2e/`), and deterministic ATS HTML fixtures (`tests/fixtures/`). |
| `.github/workflows/` | [.github/workflows/README.md](./.github/workflows/README.md) | GitHub Actions CI (`ci.yml`) and tagged MV3 release packaging/attestation (`release.yml`). |
| `docs/` | [docs/README.md](./docs/README.md) | Design system specification and historical architecture documents (`docs/designs/`). |
| `AGENTS.md` | [AGENTS.md](./AGENTS.md) | Canonical contributor and AI agent guidelines (prerequisites, verification, formatting, and EGM v0.2.0 rules). |

## Invariants

- **100% Local Data Ownership**: Profile, dictionary, history, settings, and API keys live exclusively in `chrome.storage.local`; PDF blobs live in IndexedDB (`pipoapply-vault`).
- **Human-in-the-Loop**: Never auto-submits applications and never bypasses CAPTCHAs or login walls.
- **Privacy-First AI**: AI calls occur only when explicitly triggered by the user, and EEO fields (`profile.eeo`) are strictly stripped before any prompt leaves the browser.
- **Schema Safety**: All persisted records and runtime messages are validated through Zod schemas (`schemaVersion: 2`).

## Side Effects

- `bun run build:extension` compiles the Vite + esbuild MV3 bundle into `dist/` and writes `dist/manifest.json`.
- Runtime side effects are isolated to Chrome extension APIs (`chrome.storage.local`, `chrome.tabs`, `chrome.alarms`, `chrome.runtime`), IndexedDB, DOM form filling in content scripts, and user-initiated AI HTTP requests.

## Verification

> **Prerequisites:** Bun `1.4.5` (pinned in [`.bun-version`](./.bun-version)) and Node.js `22+` (required alongside Bun by `scripts/compile-extension.js` for MV3 extension builds).

```bash
bun install --frozen-lockfile
bunx biome check .
bun run lint
bun run test
bun run build:extension
bun run check:docs
# Optional Playwright E2E suites:
bun run test:e2e
bun run test:e2e:live
```

- `bunx biome check .` (or `bun run check`) — Runs strict Biome linting and formatting checks across the repository (configured in [`biome.json`](./biome.json)).
- `bun run lint` — Executes strict TypeScript typechecking (`tsc --noEmit`).
- `bun run test` (or `bun test`) — Runs the Bun unit test suite (`bun test tests/unit src`; [`bunfig.toml`](./bunfig.toml) ignores `tests/e2e/**` during `bun test`).
- `bun run test:e2e` — Builds the MV3 extension and runs Tier 1 Playwright E2E specs (`tests/e2e/tier1-fixtures.spec.ts` and `tests/e2e/a11y-target-size.spec.ts`).
- `bun run test:e2e:live` — Builds the MV3 extension and runs Tier 2 live Playwright E2E specs (`tests/e2e/tier2-live.spec.ts`).
- `bun run format` — Formats and checks code with Biome (`biome check --write .`, configured in [`biome.json`](./biome.json)).
- `bun run build:extension` — Compiles the Chrome MV3 bundle into `dist/` and generates `dist/manifest.json`.
- `bun run check:docs` — Runs `node scripts/check-egm-docs.js` to validate EGM v0.2.0 headings, relative Markdown links, directory indexing, and exported symbol coverage.

### Pre-Commit Hooks

Running `bun install` automatically installs cross-platform [Lefthook](./lefthook.yml) git pre-commit hooks via the `prepare` script (`lefthook install`). On every `git commit`, Lefthook runs three checks in parallel:

- **Biome (`biome-check`)**: `bunx biome check --staged --no-errors-on-unmatched` (strict lint & format check on staged files).
- **TypeScript (`typecheck`)**: `bun run lint` (`tsc --noEmit`), triggered when any `*.{ts,tsx,json}` or `bun.lock` files are staged.
- **EGM Docs (`docs-check`)**: `bun run check:docs` (`node scripts/check-egm-docs.js`), validating EGM v0.2.0 documentation contracts across the repository.

To manually reinstall hooks at any time, run `bunx lefthook install`. To run the checks locally across the entire repository, run `bunx biome check .`, `bun run lint`, and `bun run check:docs`.

## Quickstart (Load Unpacked in Chrome)

### Option 1: Install from GitHub Releases (Recommended)

1. Download `pipoapply-v<version>-mv3.zip` and `pipoapply-v<version>-mv3.zip.sha256` from the [GitHub Releases](https://github.com/serguei9090/PipoApply/releases) page.
2. Verify the SHA-256 checksum and GitHub build provenance attestation:

```bash
# Verify SHA-256 checksum (on macOS, use: shasum -a 256 -c pipoapply-v<version>-mv3.zip.sha256)
sha256sum -c pipoapply-v<version>-mv3.zip.sha256

# Verify build provenance attestation (requires GitHub CLI: https://cli.github.com/)
gh attestation verify pipoapply-v<version>-mv3.zip --repo serguei9090/PipoApply
```

3. Unzip `pipoapply-v<version>-mv3.zip` into a folder (for example, `pipoapply-v<version>-mv3/`).
4. Open `chrome://extensions` and enable **Developer mode**.
5. Click **Load unpacked** and select the extracted folder.
6. Click the **PipoApply** icon to open the Side Panel, or open the **Dashboard** to upload your PDF/Markdown resume and configure optional AI providers.

### Option 2: Build Locally from Source

Requires Bun `1.4.5` and Node.js `22+`:

```bash
bun install --frozen-lockfile
bun run build:extension
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `dist/` folder.
3. Click the **PipoApply** icon to open the Side Panel, or open the **Dashboard** to upload your PDF/Markdown resume and configure optional AI providers.

## Supported & Tested ATS Platforms

The canonical list of built-in ATS portals and host match patterns is maintained in [`src/core/permissions/originRegistry.json`](./src/core/permissions/originRegistry.json).

| Platform | Status | Notes |
| :--- | :--- | :--- |
| **Greenhouse** (`greenhouse.io`, `my.greenhouse.io`) | Tested & Supported | React-Select comboboxes, Resume/CV & Cover Letter PDF upload, custom questions, EEO. |
| **Ashby** (`ashbyhq.com`) | Tested & Supported | Yes/No button groups, radio groups, datepickers, ARIA comboboxes, PDF upload. |
| **Lever** (`lever.co`) | Supported | Standard contact, links, resume upload, and custom questions. |
| **Workday** (`myworkdayjobs.com`, `myworkdaysite.com`) | Supported | Multi-step SPA mutation watcher, `data-automation-id` fields, dropdowns. |
| **iCIMS** (`icims.com`) | Supported | Built-in ATS adapter with platform URL/DOM detection, field mapping, JD extraction, and job-key deduplication. |
| **SmartRecruiters** (`smartrecruiters.com`) | Supported | Built-in ATS adapter with platform URL/DOM detection, field mapping, JD extraction, and job-key deduplication. |
| **BambooHR** (`bamboohr.com`) | Supported | Built-in ATS adapter with platform URL/DOM detection, field mapping, JD extraction, and job-key deduplication. |
| **Taleo** (`taleo.net`) | Supported | Built-in ATS adapter with platform URL/DOM detection, field mapping, JD extraction, and job-key deduplication. |
| **Rippling** (`ats.rippling.com` & regional `ats.<region>.rippling.com`) | Supported | Built-in ATS adapter with platform URL/DOM detection, field mapping, JD extraction, and job-key deduplication. |
| **Workable** (`workable.com`) | Supported | Built-in ATS adapter with platform URL/DOM detection, field mapping, JD extraction, and job-key deduplication. |
| **Custom ATS Sites** | Generic Fallback | Opt-in per-site permission via Side Panel (`Allow This Site & Scan`). |

## Disclaimer & User Responsibility

PipoApply is a **human-in-the-loop** productivity tool designed to speed up repetitive form entry while keeping you in full control:

- **No Auto-Submit & No CAPTCHA Bypass:** PipoApply never submits applications on your behalf and never attempts to bypass CAPTCHAs or login walls.
- **Review Before Submitting:** You are solely responsible for reviewing every autofilled field, AI-drafted response, attached resume/cover letter, and legal or consent checkbox (such as *"I agree"*, privacy notices, or terms of service) before submitting any job application.
- **No Liability:** PipoApply is provided "as is" under the MIT License without warranty of any kind. The authors are not responsible for inaccurate answers, missed fields, or outcomes of job applications submitted using this extension.

## License

MIT — see [LICENSE](./LICENSE).

