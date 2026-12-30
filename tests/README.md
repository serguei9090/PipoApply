# `tests`

## Overview

Automated test suites and static ATS HTML fixtures for PipoApply, split across two runners:

- **Bun unit suite (`tests/unit/`):** Fast, offline unit and component tests executed via `bun run test` (`bun test tests/unit src`) with `happy-dom` and dependency-injected browser, storage, and network mocks to verify core schemas, storage migrations, ATS DOM adapters, form filling, undo/overlay behavior, AI providers, tab queue orchestration, and React UI flows without launching Chrome.
- **Playwright E2E suite (`tests/e2e/`):** End-to-end MV3 extension tests executed via Playwright (`bun run test:e2e` and `bun run test:e2e:live`) that build the extension into `dist/`, launch Chromium with the unpacked extension loaded, and exercise either local fixtures in `tests/fixtures/` (Tier 1) or configured live ATS URLs from `.env.e2e` (Tier 2) under Never-Submit guardrails.
- **Static ATS fixtures (`tests/fixtures/`):** Read-only HTML snapshots of representative Greenhouse, Lever, Ashby, Workday, MyGreenhouse, Workable, BambooHR, iCIMS, Rippling, SmartRecruiters, and Taleo job application forms shared by both unit tests and Tier 1 E2E specs.

## Interface

### `tests/unit/`

- `accessibilityPrimitives.test.tsx` — WCAG 2.2 accessibility primitives (`Modal`, `Input`, `Select`, `Textarea`, `Switch`, `DataTable`, `Toast`, `FieldAssistantCard`) including native dialog focus restoration, ARIA linking, and 24x24px target sizing.
- `aggregator.test.ts` — Job aggregator board fetchers (Greenhouse, Lever, Ashby, Remotive), TTL/cooldown gating, resume scoring, country filter matching, and backup key stripping.
- `ai.test.ts` — AI provider client, retry/error handling, prompt EEO sanitization, and JSON response parsing.
- `aiProvidersConcurrency.test.tsx` — `AiProvidersView` stale connection-test guards, auto-ping timer cancellation, debounced writes, and `DashboardApp` storage reload ordering.
- `aiProvidersModelCombobox.test.tsx` — `AiProvidersView` non-destructive connection pings preserving unlisted model IDs, amber warning banner with `Switch to recommended`, searchable custom-capable `Combobox` over 150 models with keyboard navigation, and `100% Local mode` status card.
- `ariaFocusOverlayShortcuts.test.tsx` — `SidePanelApp` tablist/tabpanel ARIA and keyboard navigation, focus-visible rings, `OnboardingWizard` step semantics, quiet overlay live regions, and window-scoped `toggle-sidepanel` shortcuts.
- `atsFixtureParity.test.ts` — Adapter parity check asserting every platform in `REGISTERED_ATS_PLATFORMS` has a ready Tier 1 entry in `ATS_FIXTURE_MANIFEST`, offline fixture hygiene checks, plus unit tests for MyGreenhouse detection/metadata, native `<select>` classification in Rippling/Workday wrappers, and `extractGenericMetadata` localhost/IP host filtering.
- `atsUrlParser.test.ts` — Shared DOM-free ATS URL parser (`src/core/ats`) detection across all ten built-in ATS platforms, canonical job keys, and parity with adapters and `tabQueueEngine`.
- `attentionParity.test.tsx` — Parity between Side Panel attention checklist items and in-page field highlights, plus confidence propagation and uncertain-fill flagging.
- `autoSaveAnswers.test.tsx` — Custom answer auto-save guardrails, multi-step SPA session retention, submit button detection, and PII/ephemeral-field filtering.
- `autofillCategories.test.tsx` — Per-category autofill schema/salvage migration, `SettingsView` category switches and reset, `SidePanelApp` collapsible quick-toggle drawer and per-tab override resets, `fillForm` category gating (Workday repeaters, file inputs, EEO, dictionary), and `content.ts` `GET_RESUME_FILE` suppression when `documents` is disabled.
- `autofillReadback.test.ts` — Post-fill per-control DOM readback verification, `maxLength` truncation tracking, and gated status reporting.
- `backgroundSecurityGuards.test.ts` — Background worker `CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES` allowlist enforcement, `sender.id` verification, extension-page access preservation, and `handleTestAiConnection` endpoint-override API key guard.
- `check-egm-docs.test.ts` — EGM v0.2.0 documentation validator checks (required headings, relative Markdown links, top-level contract files, directory presence, parent-to-child indexing, non-barrel `.ts`/`.tsx`/`.cjs`/`.js`/`.css`/`.json` coverage, exported symbol coverage, stale sibling reference detection, `tests/` file coverage and stale reference detection, and CLI exit/flag handling).
- `comboboxStateAndAudit.test.ts` — Combobox pre-mounted hidden portal visibility, disabled option filtering, exact-match state-transition commit verification, unified multi-select chip readback across React-Select/Ant Design/Workday, partial Workday skills review metadata, pre-existing pill auditing, and combobox `attentionReason` parity.
- `contentOverlay.test.ts` — `ContentOverlayController` dismiss/enabled state handling and `initContentScript` `showOverlay` setting synchronization with `SCAN_RESULT`.
- `coverLetter.test.tsx` — Cover letter prompt builder (`buildCoverLetterMessages`) EEO exclusion/tone switching and client-side PDF 1.4 encoder (`coverLetterPdf`).
- `customControlsAndShadowDom.test.ts` — Nested open Shadow DOM end-to-end distillation/fill/undo, generic `button[aria-haspopup='listbox']` comboboxes, and ARIA `role='radiogroup'` controls.
- `dashboardHandoff.test.tsx` — Shared `dashboardHandoff` URL building/parsing/allowlist sanitization and single-tab reuse (`openOrFocusDashboard` with window-focus fallback), background `OPEN_DASHBOARD` sender guards and tab reuse, `ProfileForm.focusSection` highlight ring / `"Jumped from checklist"` cue / dismiss & edit clearing, `DashboardApp` `#profile?focus=<sectionId>` initial load + `hashchange` + dirty-profile guard preservation, and `SidePanelApp` `ProfileStrengthCard` `sectionId` forwarding.
- `dashboardTriageStore.test.tsx` — Dashboard-scoped lifted triage store (`useDashboardTriageStore`) preserving Job Discovery filters, pagination, selection, and batch checkboxes across section switches with zero return-visit skeleton flash, background storage/resume rescore sync and selection pruning, History filter/selection persistence and deleted-entry cleanup, transient overlay resets, and `window.sessionStorage` persistence with silent in-memory fallback.
- `dateSegmentAndMonthAlias.test.ts` — Shared `resolveGenericDateSegment` fallback across all 10 non-Workday adapters (preserving Workday precedence and full-date guardrails), month alias lookup and month-context matching in `optionMatcher`/`selectBestOption`/`fillCombobox`, and control-aware post-fill auditing for month dropdowns.
- `destructiveGuards.test.tsx` — Confirmation dialogs (`ConfirmDialog`) for `JsonBackupPanel` imports and safe non-blocking profile merges in `OnboardingWizard`.
- `dictionaryUpsert.test.ts` — Shared dictionary upsert helpers and duplicate detection.
- `dictionaryView.test.tsx` — Dashboard Q&A Dictionary label normalization, keyword recomputation/preservation, duplicate handling on add/edit, and row prop synchronization.
- `domUtils.test.ts` — DOM traversal, visibility, label extraction, and element helper utilities.
- `engine.test.ts` — DOM distillation, dictionary matching, human-like form filling, combobox filling, and ATS adapters.
- `errorRecovery.test.ts` — `FillCompleteMessageSchema` warnings validation, warning toast variants, and `importResumeFile` AI fallback warnings.
- `experienceBullets.test.tsx` — Resume/profile experience bullet editing, raw line preservation, and blur normalization.
- `fileUploads.test.ts` — Hidden dropzone wrapper visibility (`isElementVisible`/`distillDom`), disabled fieldset and inactive step exclusion, Workday `file-upload-input-ref` cover letter routing, `snake_case` ID normalization and combined Resume/Cover Letter routing (`generic.ts`, `adapterUtils.ts`), remount-on-remove input re-query (`replaceOrAttachFile`), dropzone `dragenter`/`dragover`/`drop` event delivery (`attachPdfFromBase64`), and `fillForm` `forceReplace` forwarding.
- `focusManagement.test.tsx` — Shared `useFocusManagement` hooks (`useTransitionFocus`, `useRemovalFocus`, `focusElementSafely`, `getAdjacentIndexAfterRemoval`), `ConfirmDialog` `fallbackFocusRef`/`shouldRestoreFocus` forwarding, `DashboardApp` in-view vs sidebar focus transitions, `SidePanelApp` `Open Profile` tabpanel focus, `OnboardingWizard` step/diff heading focus, `ProfileStrengthCard` persistent toggle and dismiss fallback, `ExperienceList`/`EducationList`/`ProfileForm` inline removal focus, `DictionaryView` Long Text DOM/Tab order and confirmed delete fallback, and `ResumeVaultView` confirmed cover-letter/variant removal focus.
- `frameRegistryAndBadge.test.tsx` — `badgeCoordinator` per-tab/queue arbitration with session-storage persistence, push-based frame registry lifecycle, and dead-frame recovery.
- `gateDetection.test.tsx` — Split gate detection (`hasCaptcha`, `hasLoginWall`, `gateReasons`) across reCAPTCHA, hCaptcha, Cloudflare Turnstile, and password login walls.
- `historyDraftGuard.test.tsx` — Generalized dashboard dirty-section guard for Application History notes across sidebar navigation, `hashchange` rollback, `beforeunload` protection, `Save & Switch` persistence/failure recovery, and local `ConfirmDialog` row-switch guards.
- `hydrationSkeletons.test.tsx` — Explicit `initialLoading` hydration skeletons, scanning placeholders, disabled queue header actions during load, empty-state transitions, and non-blocking `chrome.storage.onChanged` updates across `SidePanelApp`, `JobDiscoveryView`, and `TabQueueView`.
- `iframeScan.test.ts` — `ScanFrameMessageSchema` `frameId` preservation, non-elected frame filtering, `electBestFrame` top-frame blocking/advisory gate propagation, and `handleScanTab` selective `frameIds` injection plus per-navigation `allFrames` re-injection guarding (skipping repeat zero-field `allFrames` injections, resetting on navigation/tab removal, and preserving post-permission zero-response recovery).
- `jdScoringAndArchiving.test.tsx` — Job description extraction across Greenhouse, Lever, Ashby, and Workday adapters and `MAX_JOB_DESCRIPTION_CHARS` truncation.
- `jobDiscoveryAccessibility.test.tsx` — `Combobox`, `ToggleChip`, `ChipRemoveButton`, `CountrySelect`, and `JobDiscoveryView` ARIA semantics, keyboard navigation, and error toasts.
- `jobDiscoveryPaidApisAndResumeSwitcher.test.tsx` — Embedded `AggregatorKeysPanel` inside `JobDiscoveryView` Sources card, live `chrome.storage.onChanged` key sync with `SettingsView`, inline Active Resume switcher with immediate rescoring, empty-resume `Open Resume Vault` buttons, and `DashboardApp` cross-section navigation.
- `jobLifecycleAndDrawer.test.tsx` — Application lifecycle stages (`saved`, `offer`, etc.), one-click bookmarking, duplicate warnings, resume badges, and history detail drawer editing.
- `keyboardDisclosuresAndNarrowNav.test.tsx` — `ExpandableText` keyboard disclosure toggle, `FieldAssistantCard` long review value expansion without hover-only `title` attributes, `ContentOverlay` Shadow DOM attention preview/guidance disclosure toggles, `Badge` `wrap` mode and `AllowedSitesView` `Popover` match-pattern chips with `Escape` focus restoration, and `DashboardApp` collapsible narrow-viewport vertical navigation menu.
- `landmarksTitlesHeadings.test.tsx` — WCAG 2.2 landmarks, hash-safe Dashboard skip link, dynamic `document.title`, error-state `<h1>`, Sidepanel `<nav>` tab landmark, `PageStatusCard` ready-state `<h2>`, `EmptyState` `headingLevel`, `TabQueueView` `<h3>` empty state, and `JobDiscoveryView` `Matching Jobs` `<h2>`.
- `liveStatusWorkflows.test.tsx` — Persistent polite/assertive `LiveStatus` announcements and isolated interactive containers across `ResumeUploadDropzone`, `DictionaryView`, `HistoryView`, `AiProvidersView`, `CoverLetterCard`, `ProfileForm`, `QuarantineRecovery`, and `OllamaCorsHelper`.
- `markSubmitted.test.tsx` — Manual and detected application submission marking flows (`LOG_APPLICATION` and `UPDATE_APPLICATION_STATUS`) with error handling.
- `multiCheckboxMatching.test.ts` — Delimited multi-value checkbox tokenization, EEO synonym matching, polarity conflict guards, and `fillForm` multi-checkbox sibling reconciliation across native `<fieldset>`, ARIA `role="group"`, and shared-`name` groups.
- `mutationWatcher.test.ts` — Incremental Shadow DOM observation, `isPaused`/`flushPending` gating, and single-walk `computeFormStepSignature` regressions.
- `mv3BundleHealth.test.ts` — MV3 esbuild production minification (`minify: true`, `NODE_ENV="production"`), local debug opt-in, bundle size ceilings (`<= 640 KB` `content.js`, `<= 220 KB` `background.js`), React development module exclusion, and pure `background.js` DOM-module isolation checks.
- `onboarding.test.tsx` — Safe cold-start defaults, schema v1-to-v2 migration, and first-run install/onboarding flows (including empty-profile initialization, populated-profile preservation on install, and silent update migration).
- `optionMatcherAndPolarity.test.ts` — Polarity classification, decline-to-answer isolation, polarity-conflict rejection, Jaccard/token-length tie-breaking, disabled/placeholder filtering, combobox commit polarity verification, and end-to-end `fillForm` post-fill polarity audit downgrades across select, radio, and combobox controls.
- `overlayAndUndo.test.ts` — Field highlight states, end-of-fill scrolling, and transient fill undo snapshots (including non-undoable file inputs).
- `pageEligibility.test.tsx` — Pure `pageEligibility` state-machine helpers (`classifyTabUrl`, `getHttpsOriginPattern`, `formatDisplayUrl`, `resolvePageEligibility`, `getFillDisabledHelper`) and `SidePanelApp` / `PageStatusCard` coverage across `unsupported_url`, `https_required`, `needs_permission` (pending/denied/error/retry-grant), `no_fields` (`Rescan` recovery), and `ready` states.
- `parsers.test.ts` — PDF text heuristic (`parseResumeText`) and Markdown (`parseMarkdownResume`) resume parsers.
- `permissionsAndAllowedSites.test.tsx` — `originRegistry` built-in ATS/AI host permissions, custom-domain filtering, and dynamic content-script registration.
- `plainLanguageAndLinkedinModal.test.tsx` — Plain-language display label helpers (`displayLabels`), supported resume format text, and `backupJson` error formatting.
- `postFillAttentionLedger.test.ts` — `fillCombobox` failure/cancellation restoration cleanup and unified post-fill attention ledger schema compatibility.
- `profileDiff.test.ts` — Profile diff computation (`computeProfileDiff`) and selective merge (`applySelectedProfileDiff`) for resume-to-profile previews.
- `profileDraftGuard.test.tsx` — Unsaved profile draft guard, external storage change notices, navigation confirmation, `beforeunload`, and save-error retries.
- `profileLinksValidation.test.tsx` — `Links & Application Defaults` card grouping and `focusSection("linksDefaults")` focus targeting, `Required` badges and native `required` attributes on core contact fields, inline email/URL blur and save validation, `ZodError` field-path mapping, and autofill-paused warning toast behavior.
- `profileListReorderAndUndo.test.tsx` — `ExperienceList` and `EducationList` top-of-list insertion with focus, `Primary for ATS` badge on index 0, inline `Move Up`/`Move Down` boundary disable states and focus retention, single-item inline undo banner with clamped-index restoration, entry-specific ARIA labels, polite `LiveStatus` announcements, and `ProfileForm` save/reset undo-clearing integration.
- `profileParity.test.tsx` — EEO, visa, street address, pronouns, phone country code, international work authorization, and skills parity across `ProfileForm`, autofill, and `QuickCopyProfileTab`.
- `profileSaveErrors.test.ts` — Shared profile save error helpers (`formatProfileSaveError`, `toFriendlyZodIssueMessage`, `mapZodErrorToProfileFieldErrors`) covering `ZodError`, quota errors, generic fallbacks, custom messages, first-issue precedence, and email/URL defaults.
- `quarantineUi.test.tsx` — Corrupted-storage quarantine recovery banner in `DashboardApp` and recovery/sanitized export controls in `SettingsView`.
- `queue.test.ts` — Sequential tab-queue state machine (`tabQueueEngine`), randomized cooldown alarms, badge updates, and background orchestration.
- `queuePreflightAndSidePanelStrip.test.tsx` — Queue start preflight gate across `evaluateQueueStartPreflight`, `TabQueueView`, and `background.ts` (`QUEUE_START`), plus Side Panel Queue Session Strip (`Next`, `Skip`, `Pause`/`Resume`) and `Mark Submitted & Next` advancement.
- `resumeProfileDiffFlow.test.tsx` — shared `ProfileDiffPromptModal` copy/actions and `useResumeProfileDiffFlow` state transitions, added/updated flows, metadata/custom toasts, and sync/async error handling.
- `resumeSwapAndContinuation.test.ts` — Unmounted resume swap loading, text-only step warning suppression, and active `variantId` resolution across auto-continued steps.
- `resumeVaultLifecycle.test.tsx` — Resume Vault preview, download, object URL revocation, inline rename, and in-place file replacement.
- `safetyGuardsAndProtocolUndo.test.tsx` — Shared `fillReadiness` gate-label helper and floating overlay gate/setup controls.
- `scanHelpers.test.ts` — Canonical generic scan title filtering (`GENERIC_SCAN_TITLES`, `isGenericScanTitle`) and gate severity helpers (`resolveEffectiveGateSeverity`, `isBlockingGate`).
- `scrollSafeLayout.test.tsx` — Shared scroll-offset CSS tokens (`--scroll-offset-top`, `--scroll-offset-bottom`, `--scroll-offset-buffer`), C43 `scroll-padding` and C34 short-viewport un-sticking rules, `StickyActionBar` `ResizeObserver` height tracking and hide/unmount/short-viewport reset, `SidePanelApp` viewport-bounded `<main>` scroll isolation, and `ProfileForm`/`JobDiscoveryView` semantic `StickyActionBar` integration.
- `settingsValidationAndErrors.test.tsx` — `AggregatorKeysPanel` debounced auto-save, blur/unmount flushes, inline status badges, toggle isolation, `chrome.storage.onChanged` sync, country `Select`, key visibility toggles, matching setup links, and error toasts; `AiProvidersView` manual empty-key validation/focus and persistence error toasts; `SettingsView` Danger Zone copy, clear-all `AggregatorKeysPanel` reset, `Switch` `On`/`Off` labels, and storage/vault error toasts.
- `shadowDomDeepScan.test.ts` — Deep-DOM scan context and root-scoped radio indexing tests.
- `sidepanelHierarchy.test.tsx` — Side Panel Autofill hierarchy and Profile tab quick-copy consolidation tests.
- `sidepanelNarrowLayout.test.tsx` — Narrow Side Panel wrapping-row and fluid button-height regression tests across `Button`, `Badge`, `PageStatusCard`, `CoverLetterCard`, and `SidePanelApp`.
- `sidepanelTabScoping.test.tsx` — `SidePanelApp` tab-scoped messaging, `FieldAssistantCard` remount on tab switch, SPA state preservation, in-flight scan guards, `onTabUpdated` navigation/SPA scan coalescing, and `FILL_COMPLETE` `onStorageChanged` reliance (with fallback when `chrome.storage.onChanged` is absent).
- `storage.test.ts` — `localStore` defaults and migrations (`SCHEMA_VERSION = 2` from `src/core/schema/profileSchema.ts`), `blobVault` chunking, and secret-stripped backup JSON export/import.
- `uiTokensAndParity.test.tsx` — WCAG AA contrast ratios for light/dark design tokens, `overlay.css` token parity, and dark-mode button ink tokens.
- `unifiedReviewGate.test.ts` — Unified review-gate contract across uncertain keyword fills, pass-2 conditional fields, Tab Queue `needs_user_check` holding, and truncated AI drafts.
- `uxCopyAndToast.test.tsx` — Plain-language dashboard copy, `AllowedSitesView` Workday parity, and `Toast` wrapping/sticky/auto-dismiss timing.
- `workday.test.ts` — Workday multi-step SPA adapter, listboxes, repeaters, and step continuation.

### `tests/e2e/`

- `a11y-target-size.spec.ts` — CI-safe Playwright E2E accessibility spec verifying WCAG 2.2 SC 2.5.8 24x24px minimum target sizes (Job Discovery `Checkbox` wrapper and outer-edge click isolation over stretched card buttons, History `DataTable` sortable header buttons, and AI Providers `Refresh models` button) and WCAG 2.2 SC 1.4.4 200% text-zoom vertical growth without clipping for shared `Input` and `Select` primitives.
- `fixtures/atsFixtureManifest.ts` — Typed Tier 1 ATS fixture matrix (`ATS_FIXTURE_MANIFEST`) declaring each fixture's HTML file, optional `iframeSelector` / `topFrameAssertions`, expected `atsPlatform`, gate status, metadata expectations, fill thresholds, and DOM readback assertions across all 10 dedicated ATS adapters plus `greenhouse-iframe.html`, `mygreenhouse.html`, `/workday-login.html`, and `dropzone-uploads.html`.
- `helpers/extensionFixture.ts` — Playwright MV3 extension launcher (`launchExtensionContext` loading `extensionDir` / `PIPO_E2E_DIST_DIR` / `dist/` and waiting with a bounded timeout for `onInstalled` readiness on fresh profiles), `.env.e2e` loader (`loadE2eEnv`), mock profile builder/seeder (`buildMockProfile`, `seedMockProfile` which seeds synthetic resume and cover letter PDF `ArrayBuffer` records into the `pipoapply-vault` IndexedDB `resumes` store, closes unsolicited install onboarding tabs, and verifies `chrome.storage.local` + IndexedDB persistence), shared `SCAN_FRAME`/`FILL_FRAME` dispatcher (`resolveTabIdForUrl`, `scanAndFillTab`), live `FILL_COMPLETE` runtime message capture helper (`captureFillCompleteMessages`) for multi-step auto-continuation telemetry, `BrowserContext`-scoped Never-Submit route & form-submit guardrail (`attachNeverSubmitGuard`, `isAllowedAuthPostUrl`, `getSubmitAttempts` blocking programmatic submits, Shadow DOM submits, `navigator.sendBeacon`, submit clicks, popups, and strict-localhost external traffic while populating `handle.submitAttempts` via binding), and screenshot/`test-results/e2e-summary.json` reporter (`captureE2eEvidence`).
- `tier1-fixtures.spec.ts` — CI-safe Playwright E2E suite for Dashboard Job Discovery (searchable `CountrySelect`, Send to Queue, Save) and a data-driven `SCAN_FRAME`/`FILL_FRAME`/platform-parity/DOM-readback/file-upload audit loop over `ATS_FIXTURE_MANIFEST` served over `127.0.0.1` with Never-Submit and zero-external-network verification.
- `tier2-live.spec.ts` — Manual/nightly Playwright E2E runner for live ATS URLs configured in `.env.e2e` (`.env.e2e.example` template) launching Chromium with an optional persistent profile directory, executing `SCAN_FRAME`/`FILL_FRAME` under Never-Submit guardrails, and reporting measured fill metrics or CAPTCHA/login-wall gate states.

### `tests/fixtures/`

- `ashby.html` — Representative Ashby job application form markup including an `aria-pressed` Yes/No sponsorship toggle group (`.ashby-application-form-input-yesno`) and ARIA combobox.
- `bamboohr.html` — Sanitized offline BambooHR job application form markup matching `BAMBOOHR_DOM_SELECTOR`.
- `dropzone-uploads.html` — Sanitized custom dropzone and upload edge-case fixture covering hidden dropzone wrappers, drag-and-drop listeners, `snake_case` IDs, Workday `file-upload-input-ref` cover letters, remount-on-remove replacement, and disabled fieldset / inactive step exclusions.
- `framework-sync.html` — Self-contained framework-sync fixture covering React/Vue controlled inputs (`_valueTracker` + blur validation), open Shadow DOM controls, ARIA 1.1 composite comboboxes, and portal async comboboxes.
- `greenhouse.html` — Representative Greenhouse job application form markup.
- `greenhouse-iframe.html` — Sanitized offline career page fixture combining a top-frame role search input (`#career-search`) with an embedded Greenhouse application iframe (`#grnhse_iframe` loading `/greenhouse.html`).
- `icims.html` — Sanitized offline iCIMS job application wrapper embedding `#icims_content_iframe` (loading `.iCIMS_MainWrapper` from the local fixture server) matching `ICIMS_DOM_SELECTOR`.
- `lever.html` — Representative Lever job application form markup.
- `multi-checkbox.html` — Positive multi-checkbox fixture covering delimited multi-value skills selection (native `<fieldset>` and ARIA `role="group"`/`role="checkbox"`), EEO synonym checkbox groups (`Man` for `Male`, `African American` for `Black`), and clean sibling reconciliation.
- `mygreenhouse.html` — Sanitized MyGreenhouse multi-pattern fixture captured from live job postings (disabled pre-filled email, preferred first name, React-Select ARIA comboboxes, cover-letter attach buttons, multi-checkboxes, consent checkboxes, and conditional follow-ups).
- `rippling.html` — Sanitized offline Rippling job application form markup matching `RIPPLING_DOM_SELECTOR`, including a native `<select>` inside a `[data-testid*="select"]` wrapper and a React-Select combobox.
- `shadow-dom.html` — Shadow-DOM-only fixture exercising nested open ShadowRoots, shadow host `required`/`aria-required` markers, light-DOM `<fieldset><legend>` wrapping a shadow checkbox, nested Shadow DOM ARIA `[role="radio"]` options, sibling ShadowRoot combobox portals, cross-shadow highlight clearing, late `attachShadow` step discovery, and Shadow DOM confirmation detection.
- `smartrecruiters.html` — Sanitized offline SmartRecruiters job application form markup rendering `<oc-application-form>` and open ShadowRoot `<spl-input>` controls matching `SMARTRECRUITERS_DOM_SELECTOR`.
- `taleo.html` — Sanitized offline Taleo job application form markup matching `TALEO_DOM_SELECTOR`.
- `workable.html` — Sanitized Workable application form fixture captured from a live public posting (personal info, fillable `phone_country_code` select, address, optional photo, repeater Add buttons, resume upload, custom text, and YES/NO radio groups).
- `workday.html` — Representative Workday job application form markup.

## Invariants

### Bun Unit Suite (`tests/unit/`)

- **Offline & Deterministic:** Unit tests run via `bun run test` (`bun test tests/unit src`) with `happy-dom`, injected in-memory storage, mock Chrome APIs, and mocked `fetch` functions; no unit test makes live network calls, launches Chromium, or writes to `dist/`.
- **Runner Isolation & CI Parity:** `bunfig.toml` configures `pathIgnorePatterns = ["tests/e2e/**"]` and preloads `./src/core/storage/localStore.ts`; `.github/workflows/ci.yml` runs `bun run test` (`bun test tests/unit src`), keeping Playwright specs in `tests/e2e/` isolated from unit runs.

### Playwright E2E Suite (`tests/e2e/`)

- **Built Extension Requirement:** Both `bun run test:e2e` and `bun run test:e2e:live` run `bun run build:extension` before Playwright starts. Tier 1 sets `PIPO_E2E_LOCALHOST=1` to build into an isolated `dist-e2e/` directory with `http://127.0.0.1/*` fixture injection and passes `PIPO_E2E_DIST_DIR=dist-e2e` to Playwright, leaving production `dist/manifest.json` untouched; Tier 2 loads production `dist/`.
- **Install Readiness & CI Retry:** `launchExtensionContext` waits (bounded by a safe timeout so persistent profiles in Tier 2 remain compatible) for `onInstalled` initialization before callers seed `chrome.storage.local`, and `seedMockProfile` closes unsolicited onboarding tabs while verifying profile persistence. `playwright.config.ts` sets `retries: process.env.CI ? 1 : 0` and `use.trace: "on-first-retry"` so local runs fail fast while CI retries transient browser startup flakes once and captures traces into `test-results/artifacts/`.
- **Never-Submit Guardrail:** Both Tier 1 and Tier 2 E2E specs attach `attachNeverSubmitGuard` and assert zero form submission attempts (`getSubmitAttempts`) so external or local applications are never submitted.
- **Tier 2 Live Opt-In:** `tier2-live.spec.ts` skips automatically when no `E2E_LIVE_*_URL` targets are configured in `.env.e2e` or the environment.

### Shared Static Fixtures (`tests/fixtures/`)

- **Read-Only Inputs:** HTML files in `tests/fixtures/` are read-only test inputs modeling real ATS DOM structures and are never bundled into the extension `dist/` output.

## Side Effects

### Bun Unit Suite (`tests/unit/`)

- Mutates in-memory `happy-dom` document trees and ephemeral mock stores during test execution.
- Creates and removes temporary directories under the OS temp directory (`os.tmpdir()`) in filesystem-backed tests such as `check-egm-docs.test.ts`.
- Performs no writes to user browser profiles, `dist/`, `playwright-report/`, `test-results/`, or external services.

### Playwright E2E Suite (`tests/e2e/`)

- Runs `bun run build:extension`, writing compiled MV3 extension bundles and `manifest.json` into `dist-e2e/` (including `http://127.0.0.1/*` host/content-script permissions during `bun run test:e2e`) or `dist/` (during `bun run test:e2e:live`).
- Launches a real Chromium process via `launchExtensionContext` using either a temporary OS profile directory (cleaned up on exit) or a caller-configured persistent profile directory (`E2E_PERSISTENT_PROFILE` in `.env.e2e`).
- Writes HTML reports to `playwright-report/`, Playwright run artifacts to `test-results/artifacts/`, and screenshots plus JSON run metrics (`test-results/e2e-summary.json`) to `test-results/` (per `playwright.config.ts` and `helpers/extensionFixture.ts`).
- `tier1-fixtures.spec.ts` binds an ephemeral local HTTP server on `127.0.0.1`.
- `tier2-live.spec.ts` makes live network requests and navigates Chromium to external ATS pages configured in `.env.e2e`.

## Verification

Run the Bun unit test suite (offline, matches CI):

```bash
bun run test
```

Run Tier 1 Playwright E2E tests against local fixtures (builds `dist/` with `PIPO_E2E_LOCALHOST=1` and launches Chromium):

```bash
bun run test:e2e
```

Run Tier 2 Playwright E2E tests against live ATS URLs configured in `.env.e2e` (builds `dist/` and launches Chromium):

```bash
bun run test:e2e:live
```
