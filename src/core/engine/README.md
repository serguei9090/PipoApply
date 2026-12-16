# `src/core/engine`

## Overview

Deterministic DOM inspection, field matching, non-focus-stealing form filling, multi-step wizard tracking, and passive submission confirmation detection for ATS job applications. Delegates platform-specific heuristics and metadata extraction to [./adapters/README.md](./adapters/README.md).

## Interface

Barrel re-exports in `index.ts` expose all engine primitives and re-export all symbols from [./adapters/README.md](./adapters/README.md):

- **DOM Distillation & Utilities (`domDistiller.ts`, `domUtils.ts`, `normalizeLabel.ts`)**
  - `normalizeLabel.ts:normalizeLabel(raw): string` — Lowercases, strips punctuation/asterisks, and collapses whitespace (re-exported by `domDistiller.ts`).
  - `domUtils.ts:ElementVisibilityOptions`, `getWindow(el)`, `isElementVisible(el, options?)` — Cross-frame window resolution and element visibility heuristics.
  - `domDistiller.ts:FORM_CONTROL_SELECTOR`, `GateDetectionResult`, `ReadComboboxValueOptions`, `ReadFieldValueOptions` — Form control selector constant and DOM inspection/readback option contracts.
  - `domDistiller.ts:detectAdapter(url, doc): AtsAdapter` — Selects the first matching adapter (`greenhouse`, `lever`, `ashby`, `workday`, `bamboohr`, `icims`, `rippling`, `smartrecruiters`, `taleo`, `workable`, fallback `generic`).
  - `domDistiller.ts:detectCaptchaOrLoginWall(doc): GateDetectionResult` — Detects reCAPTCHA, hCaptcha, Cloudflare Turnstile, and password login walls.
  - `domDistiller.ts:buildUniqueSelector(el, doc): string` — Generates a deterministic CSS selector (`#id`, `tag[name]`, `data-testid`/`data-qa`, or `nth-of-type` path).
  - `domDistiller.ts:isComboboxElement(el): boolean`, `readComboboxValue(el, options?): string`, `readRadioGroupValue(el, doc): string`, `readFieldValue(el, options?): string` — Extracts current values from comboboxes, radio groups, and standard form controls, ignoring placeholder strings.
  - `domDistiller.ts:distillDom(doc, url, frameId?): FrameScanSummary` — Scans visible enabled form controls, deduplicates radio groups, classifies EEO and open-ended fields, and returns a Zod-validated `FrameScanSummary`.
- **Attention & Field Highlights (`attention.ts`, `fieldHighlights.ts`)**
  - `attention.ts:REVIEW_CONFIDENCE_THRESHOLD`, `FieldReviewMetadata`, `AttentionSummary`, `isUncertainMatch`, `isFieldNeedingReview`, `isMissingRequiredField`, `isFieldNeedingAttention`, `getAttentionSummary`, `getFieldMetadataKey`, `applyFieldMetadata` — Shared review-confidence thresholds and attention summary calculations used by the content script, overlay, and side panel.
  - `fieldHighlights.ts:FIELD_HIGHLIGHT_STYLE_ID`, `FIELD_HIGHLIGHT_ATTR`, `FieldHighlightStatus`, `ApplyFieldHighlightsOptions`, `resolveHighlightTarget`, `applyFieldHighlights`, `clearFieldHighlightForElement`, `clearFieldHighlights` — Injects and clears non-intrusive visual highlight outlines for filled, uncertain, and missing required fields.
- **Dictionary Matching & JD Scoring (`dictionaryMatcher.ts`, `jdScorer.ts`)**
  - `dictionaryMatcher.ts:MatchTier` (`"exact" | "alias" | "keyword"`), `DictionaryMatchResult`.
  - `dictionaryMatcher.ts:tokenize(text): string[]` — Normalizes and filters stop words / single-char tokens.
  - `dictionaryMatcher.ts:isFieldTypeCompatible(entryType, fieldKind): boolean` — Enforces type compatibility (always `false` for `file`).
  - `dictionaryMatcher.ts:matchDictionaryEntry(field, entries, adapter?): DictionaryMatchResult | null` — 3-tier deterministic precedence: exact `normalizedLabel` (1.0), adapter canonical alias (0.9), then tokenized keyword overlap.
  - `jdScorer.ts:MatchScoreBand`, `ResumeMatchResult`, `ScoreableResumeVariant`, `getMatchScoreBand`, `extractJobKeywords`, `scoreResumeAgainstJd` — Deterministic keyword extraction and resume-to-JD match scoring.
- **Form Filling & Undo (`humanFiller.ts`, `comboboxFiller.ts`, `fillUndo.ts`)**
  - `humanFiller.ts:ResumeFilePayload`, `FillProgressEvent`, `FieldFillOutcome`, `TruncatedFieldInfo`, `FillCompletionStatus`, `FillFormOptions`, `FillFormResult` (includes `matchedDictionaryEntryIds` for usage tracking).
  - `humanFiller.ts:setNativeValue(element, value): void` — Framework-safe (React/Vue/Angular) prototype value setter dispatching synthetic `focus`/`input`/`change`/`blur` without stealing window focus.
  - `humanFiller.ts:attachPdfFromBase64(input, fileData): boolean` / `replaceOrAttachFile(input, fileData): boolean` — Reconstructs a `File` via `DataTransfer` and assigns it to `input.files`.
  - `humanFiller.ts:resolveProfileValue(canonicalKey, profile): string | null`, `valuesMatchAfterFill`, `computeCompletionStatus`, `shouldAutoLogApplication` — Canonical profile resolution, post-fill readback verification, completion status computation, and auto-log eligibility checks.
  - `humanFiller.ts:fillForm(doc, url, options): Promise<FillFormResult>` — Orchestrates `distillDom`, skips pre-filled fields unless `overwriteExisting`, resolves values via Dictionary → Profile (or `resumeFile`), supports `AbortSignal`, and applies human-like delays.
  - `comboboxFiller.ts:ComboboxFillOptions`, `ComboboxFillResult`, `startsWithWholeWord`, `containsWholeWord`, `matchesWholeWord`, `fillCombobox(element, targetValue, options?): Promise<ComboboxFillResult>` — Opens ARIA/React Select comboboxes, types the query, awaits `[role="option"]`/`.select__option` via `MutationObserver`, whole-word/fuzzy-matches with US state abbreviation expansion, and selects the best option.
  - `fillUndo.ts:FieldUndoSnapshot`, `UndoFillResult`, `captureFieldSnapshot`, `undoFillRun` — Captures pre-fill DOM field snapshots and restores previous values/checked states on Undo.
- **Auto-Save Answer Tracking (`autoSaveAnswers.ts`)**
  - `autoSaveAnswers.ts:STANDARD_PROFILE_LABEL_RE`, `TrackedSessionAnswer`, `SessionAnswerTracker`, `mentionsCompany(text, company?)`, `isPasswordField(field, element?)`, `isStandardProfileField(field)`, `isAutoSaveEligibleField(field, answerValue, options?)`, `mapFieldKindToDictionaryFieldType(kind)`, `isSubmitButtonElement(target)`, `createSessionAnswerTracker()` — Tracks trusted user edits to custom fields across multi-step SPA sessions, filters out standard profile/file/password/empty/company-specific answers, and drains eligible batch items on submit or confirmation.
- **Wizard, Step Continuation & Confirmation Watchers (`mutationWatcher.ts`, `stepContinuation.ts`, `confirmationWatcher.ts`)**
  - `mutationWatcher.ts:StepChangeEvent`, `MutationWatcherHandle`, `StepSnapshot`, `computeFormStepSignature(root)`, `createMutationWatcher(root, onStepChange, debounceMs?)` — Tracks multi-step ATS wizard transitions via debounced `MutationObserver` on visible control signatures and step headers.
  - `stepContinuation.ts:StepContinuationFillCompleteInput`, `StepContinuationCheckInput`, `StepContinuationController`, `createStepContinuationController` — Tracks multi-step autofill continuation across SPA wizard transitions.
  - `confirmationWatcher.ts:ConfirmationSignal`, `WatchForConfirmationOptions`, `ConfirmationWatcherCleanup`, `getVisibleText`, `detectConfirmation(url, doc)`, `watchForConfirmation(doc, getUrl, onConfirmed, options?)` — Passively detects application submission confirmation via URL patterns, headings, or body text (only when no active application form is present).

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
