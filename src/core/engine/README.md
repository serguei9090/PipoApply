# `src/core/engine`

## Overview

Deterministic DOM inspection, field matching, non-focus-stealing form filling, multi-step wizard tracking, and passive submission confirmation detection for ATS job applications. Delegates platform-specific heuristics and metadata extraction to [./adapters/README.md](./adapters/README.md).

## Interface

Barrel re-exports in `index.ts` expose all engine primitives and re-export all symbols from [./adapters/README.md](./adapters/README.md):

- **DOM Distillation (`domDistiller.ts`)**
  - `domDistiller.ts:GateDetectionResult` — `{ hasCaptcha, hasLoginWall, reasons }`.
  - `domDistiller.ts:detectAdapter(url, doc): AtsAdapter` — Selects the first matching adapter (`greenhouse`, `lever`, `ashby`, `workday`, fallback `generic`).
  - `domDistiller.ts:normalizeLabel(raw): string` — Lowercases, strips punctuation/asterisks, and collapses whitespace.
  - `domDistiller.ts:detectCaptchaOrLoginWall(doc): GateDetectionResult` — Detects reCAPTCHA, hCaptcha, Cloudflare Turnstile, and password login walls.
  - `domDistiller.ts:buildUniqueSelector(el, doc): string` — Generates a deterministic CSS selector (`#id`, `tag[name]`, `data-testid`/`data-qa`, or `nth-of-type` path).
  - `domDistiller.ts:readComboboxValue(el): string` — Extracts the selected value from React Select / ARIA combobox widgets, ignoring placeholder strings.
  - `domDistiller.ts:distillDom(doc, url, frameId?): FrameScanSummary` — Scans visible enabled form controls, deduplicates radio groups, classifies EEO and open-ended fields, and returns a Zod-validated `FrameScanSummary`.
- **Dictionary Matching (`dictionaryMatcher.ts`)**
  - `dictionaryMatcher.ts:MatchTier` (`"exact" | "alias" | "keyword"`), `DictionaryMatchResult`.
  - `dictionaryMatcher.ts:tokenize(text): string[]` — Normalizes and filters stop words / single-char tokens.
  - `dictionaryMatcher.ts:isFieldTypeCompatible(entryType, fieldKind): boolean` — Enforces type compatibility (always `false` for `file`).
  - `dictionaryMatcher.ts:matchDictionaryEntry(field, entries, adapter?): DictionaryMatchResult | null` — 3-tier deterministic precedence: exact `normalizedLabel` (1.0), adapter canonical alias (0.9), then tokenized keyword overlap.
- **Form Filling (`humanFiller.ts` & `comboboxFiller.ts`)**
  - `humanFiller.ts:ResumeFilePayload`, `FillProgressEvent`, `FieldFillOutcome`, `FillFormOptions`, `FillFormResult` (includes `matchedDictionaryEntryIds` for usage tracking).
  - `humanFiller.ts:setNativeValue(element, value): void` — Framework-safe (React/Vue/Angular) prototype value setter dispatching synthetic `focus`/`input`/`change`/`blur` without stealing window focus.
  - `humanFiller.ts:attachPdfFromBase64(input, fileData): boolean` — Reconstructs a `File` via `DataTransfer` and assigns it to `input.files`.
  - `humanFiller.ts:resolveProfileValue(canonicalKey, profile): string | null` — Maps a `CanonicalFieldKey` to a string value from `CandidateProfile`.
  - `humanFiller.ts:fillForm(doc, url, options): Promise<FillFormResult>` — Orchestrates `distillDom`, skips pre-filled fields unless `overwriteExisting`, resolves values via Dictionary → Profile (or `resumeFile`), supports `AbortSignal`, and applies human-like delays.
  - `comboboxFiller.ts:ComboboxFillOptions`, `ComboboxFillResult`, `fillCombobox(element, targetValue, options?): Promise<ComboboxFillResult>` — Opens ARIA/React Select comboboxes, types the query, awaits `[role="option"]`/`.select__option` via `MutationObserver`, fuzzy-matches with US state abbreviation expansion, and selects the best option.
- **Auto-Save Answer Tracking (`autoSaveAnswers.ts`)**
  - `autoSaveAnswers.ts:STANDARD_PROFILE_LABEL_RE`, `mentionsCompany(text, company?)`, `isPasswordField(field, element?)`, `isStandardProfileField(field)`, `isAutoSaveEligibleField(field, answerValue, options?)`, `mapFieldKindToDictionaryFieldType(kind)`, `isSubmitButtonElement(target)`, `createSessionAnswerTracker()` — Tracks trusted user edits to custom fields across multi-step SPA sessions, filters out standard profile/file/password/empty/company-specific answers, and drains eligible batch items on submit or confirmation.
- **Wizard & Confirmation Watchers (`mutationWatcher.ts` & `confirmationWatcher.ts`)**
  - `mutationWatcher.ts:StepChangeEvent`, `MutationWatcherHandle`, `StepSnapshot`, `computeFormStepSignature(root)`, `createMutationWatcher(root, onStepChange, debounceMs?)` — Tracks multi-step ATS wizard transitions via debounced `MutationObserver` on visible control signatures and step headers.
  - `confirmationWatcher.ts:ConfirmationSignal`, `detectConfirmation(url, doc)`, `watchForConfirmation(doc, getUrl, onConfirmed)` — Passively detects application submission confirmation via URL patterns, headings, or body text (only when no active application form is present).

## Invariants

- **Never Auto-Submits:** `humanFiller.ts:fillForm` only populates inputs and attaches resumes; it never clicks submit buttons or submits forms.
- **Non-Focus-Stealing:** `setNativeValue` and `fillCombobox` dispatch synthetic DOM events without calling `window.focus()`.
- **Deterministic Precedence:** Value resolution strictly follows `Dictionary (exact → alias → keyword)` before `Adapter Canonical Profile`, and respects existing field values unless `overwriteExisting` is `true`.
- **Cancellable:** Both `fillForm` and `fillCombobox` honor `AbortSignal`, returning `cancelled: true` / `status: "cancelled"` promptly.

## Side Effects

- Mutates DOM form element values, `checked` states, and `input.files` (`humanFiller.ts`, `comboboxFiller.ts`), and dispatches synthetic `MouseEvent`, `KeyboardEvent`, and `Event` instances.
- Attaches `MutationObserver` instances and `setTimeout` timers in `comboboxFiller.ts`, `mutationWatcher.ts`, `confirmationWatcher.ts`, and `humanFiller.ts` (all cleaned up on completion, abort, or `disconnect()`).

## Verification

```bash
bun test
```
