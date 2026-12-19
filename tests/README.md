# `tests`

## Overview

Automated unit test suite and static ATS HTML fixtures for PipoApply. Tests run under Bun's native test runner (`bun test`) with `happy-dom` and dependency-injected browser/storage/network mocks to verify core schemas, storage, ATS DOM adapters, form filling, undo/overlay behavior, AI providers, tab queue orchestration, and React UI flows without a live Chrome runtime.

## Interface

### `tests/unit/`

- `ai.test.ts` — AI provider client, retry/error handling, prompt EEO sanitization, and JSON response parsing.
- `attentionParity.test.tsx` — Parity between Side Panel attention checklist items and in-page field highlights.
- `autofillReadback.test.ts` — Post-fill readback verification and gated status reporting.
- `check-egm-docs.test.ts` — EGM v0.2.0 documentation validator checks (required headings, relative Markdown links, top-level contract files, directory presence, parent-to-child indexing, non-barrel `.ts`/`.tsx`/`.cjs`/`.js`/`.css`/`.json` coverage, exported symbol coverage, stale sibling reference detection, and CLI exit status).
- `dictionaryView.test.tsx` — Dashboard Q&A Dictionary label normalization, keyword recomputation/preservation, duplicate handling on add/edit, and row prop synchronization.
- `domUtils.test.ts` — DOM traversal, visibility, label extraction, and element helper utilities.
- `engine.test.ts` — DOM distillation, dictionary matching, human-like form filling, combobox filling, and ATS adapters.
- `experienceBullets.test.tsx` — Resume/profile experience bullet editing and rendering behavior.
- `markSubmitted.test.tsx` — Manual and detected application submission marking flows.
- `mutationWatcher.test.ts` — Incremental Shadow DOM observation, `isPaused`/`flushPending` gating, and single-walk `computeFormStepSignature` regressions.
- `onboarding.test.tsx` — First-run onboarding flows and install handling.
- `overlayAndUndo.test.ts` — Shadow DOM content overlay lifecycle and field-level fill undo behavior.
- `parsers.test.ts` — Resume and structured data parser behavior.
- `profileDiff.test.ts` — Profile diff computation for resume-to-profile merge previews.
- `profileDraftGuard.test.tsx` — Unsaved profile draft guard and dirty-state protection.
- `quarantineUi.test.tsx` — Unrecognized/quarantined field review UI flows.
- `queue.test.ts` — Sequential tab-queue state machine, cooldown timing, and background orchestration.
- `storage.test.ts` — `localStore` migrations (`schemaVersion: 1`), `blobVault` chunking, and secret-stripped backup JSON export/import.
- `workday.test.ts` — Workday multi-step SPA adapter, listboxes, repeaters, and step continuation.

### `tests/e2e/`

- `helpers/extensionFixture.ts` — Playwright MV3 extension launcher (`dist/`), mock profile builder/seeder (`buildMockProfile`, `seedMockProfile`), shared `SCAN_FRAME`/`FILL_FRAME` dispatcher (`resolveTabIdForUrl`, `scanAndFillTab`), Never-Submit route & form-submit guardrail (`attachNeverSubmitGuard`, `getSubmitAttempts`), and screenshot/JSON summary reporter.
- `tier1-fixtures.spec.ts` — CI-safe E2E tests for Dashboard Job Discovery (searchable Country dropdown, Send to Queue, Save) and full `SCAN_FRAME`/`FILL_FRAME`/DOM-readback audits across `greenhouse.html`, `lever.html`, `ashby.html`, `workday.html`, and `workday-login.html` with Never-Submit verification.
- `tier2-live.spec.ts` — Local manual/nightly E2E runner for live ATS URLs configured in `.env.e2e` (`.env.e2e.example` template) executing `SCAN_FRAME`/`FILL_FRAME` under Never-Submit guardrails and reporting measured fill metrics or CAPTCHA/login-wall gate states.

### `tests/fixtures/`

- `ashby.html` — Representative Ashby job application form markup.
- `greenhouse.html` — Representative Greenhouse job application form markup.
- `lever.html` — Representative Lever job application form markup.
- `workday.html` — Representative Workday job application form markup.

## Invariants

- **Offline & Deterministic:** All unit tests run via `bun run test` (`bun test tests/unit src`) with injected in-memory storage, mock Chrome APIs, and mocked `fetch` functions; no unit test makes live network calls or depends on a running Chrome browser.
- **Fixture Stability:** HTML files in `tests/fixtures/` are read-only test inputs modeling real ATS DOM structures and are not bundled into the extension `dist/` output.
- **CI Parity:** The `test` job in `.github/workflows/ci.yml` executes `bun run test` (`bun test tests/unit src`), keeping Playwright specs in `tests/e2e/` isolated to `bun run test:e2e`.

## Side Effects

- Mutates in-memory `happy-dom` document trees and ephemeral mock stores during test execution.
- Performs no writes to user browser profiles, `dist/`, or external services.

## Verification

```bash
bun run test
```
