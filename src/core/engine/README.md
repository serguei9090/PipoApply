# `src/core/engine`

## Overview

Deterministic DOM inspection, field matching, non-focus-stealing form filling, multi-step wizard tracking, and passive submission confirmation detection for ATS job applications. Delegates platform-specific heuristics and metadata extraction to [./adapters/README.md](./adapters/README.md).

## Interface

`index.ts` re-exports the public engine API plus the adapter symbols from [./adapters/README.md](./adapters/README.md); internal helpers and select types remain module-local.

### Barrel Exports (`index.ts`)

- **Label Normalization (`normalizeLabel.ts`)**
  - `normalizeLabel.ts:normalizeLabel(raw): string` — Standalone leaf module that lowercases, strips punctuation/asterisks, and collapses whitespace; re-exported by `domDistiller.ts` and `index.ts`.
- **DOM Distillation (`domDistiller.ts`)**
  - `domDistiller.ts:GateDetectionResult` (`{ hasCaptcha, hasLoginWall, gateSeverity, reasons }`), `ReadComboboxValueOptions`, `ReadFieldValueOptions`, `FORM_CONTROL_SELECTOR`.
  - `domDistiller.ts:detectAdapter(url, doc): AtsAdapter` — Selects the first matching adapter (`greenhouse`, `lever`, `ashby`, `workday`, `icims`, `smartrecruiters`, `bamboohr`, `taleo`, `rippling`, `workable`, fallback `generic`).
  - `domDistiller.ts:detectCaptchaOrLoginWall(doc): GateDetectionResult` — Classifies visible interactive CAPTCHAs (reCAPTCHA, hCaptcha, Cloudflare Turnstile), visible password walls, and visible passwordless email-OTP/SSO walls as `"blocking"`, while classifying invisible CAPTCHA widgets/badges and hidden Turnstile token inputs as `"advisory"`.
  - `domDistiller.ts:buildUniqueSelector(el, doc): string` — Generates a deterministic CSS selector (`#id`, `tag[name]`, `data-testid`/`data-qa`, or `nth-of-type` path).
  - `domDistiller.ts:isComboboxElement(el)`, `readComboboxValue(el, options?)`, `readRadioGroupValue(el, doc?)`, `readFieldValue(el, options?)` — Shared value readers for comboboxes (ignoring placeholder strings), radio groups, Radix `[role="checkbox"]` controls, and Ashby `.ashby-application-form-input-yesno` button groups.
  - `domDistiller.ts:distillDom(doc, url, frameId?): FrameScanSummary` — Scans visible enabled controls (including Radix `[role="checkbox"]`, ARIA `[role="radiogroup"]`, `button[aria-haspopup="listbox"]`, and Ashby `.ashby-application-form-input-yesno` groups), deduplicates radio groups, classifies EEO and open-ended fields, and returns a Zod-validated `FrameScanSummary`.
- **Dictionary Matching (`dictionaryMatcher.ts`)**
  - `dictionaryMatcher.ts:MatchTier` (`"exact" | "alias" | "keyword"`), `DictionaryMatchResult`, `DictionaryIndex`, `tokenize(text)`, `isFieldTypeCompatible(entryType, fieldKind, answerValue?)` (always `false` for `file`; supports boolean-like `select`/`combobox`/`radio` ↔ `checkbox` matching), `createDictionaryIndex(entries)` (pre-indexes entries per compatible `FieldKind` with `O(1)` exact-label maps and lazy Tier 3 token-set caching), `matchDictionaryEntryWithIndex(field, index, adapter?)`, `matchDictionaryEntry(field, entries, adapter?)` — 3-tier deterministic precedence: exact `normalizedLabel` (1.0), adapter canonical alias (0.9), then entity-guarded tokenized keyword overlap.
- **Dictionary Upsert (`dictionaryUpsert.ts`)**
  - `dictionaryUpsert.ts:DictionaryUpsertInput`, `UpsertDictionaryEntryOptions`, `DictionaryUpsertAction`, `UpsertDictionaryEntryResult`, `UpsertDictionaryBatchResult`, `upsertDictionaryEntry(entries, input, options?)`, `upsertDictionaryBatch(entries, items, options?)` — Pure single-entry and batch dictionary upsert helpers that match existing entries via `normalizeLabel(e.normalizedLabel)` and `fieldType`, derive fallback keywords with `tokenize(normalized)` (merging via `Set` on updates), generate `crypto.randomUUID()` IDs with `createdAt`/`updatedAt` timestamps, deduplicate batch items by `(normalizedLabel, fieldType)`, and return `undoItems`.
- **Form Filling (`humanFiller.ts` & `comboboxFiller.ts`)**
  - `humanFiller.ts:ResumeFilePayload`, `FillProgressEvent`, `FieldFillOutcome`, `TruncatedFieldInfo`, `FillCompletionStatus`, `FillFormOptions`, `FillFormResult` (includes `matchedDictionaryEntryIds`, `truncatedFields`, `completionStatus`, `undoSnapshots`).
  - `humanFiller.ts:setNativeValue(element, value): void` — Framework-safe (React/Vue/Angular) prototype value setter dispatching synthetic `focus`/`input`/`change`/`blur` without stealing window focus.
  - `humanFiller.ts:selectBestOption(select, targetValue)`, `selectRadioOption(doc, groupName, targetValue, el?)`, `setCheckboxOption(checkbox, targetValue, options?)`, `parseBooleanString(value)`, `sanitizeNumericValue(raw)` — Shared native select matching (normalized + whole-word fallback), native `input[type="radio"]` (with unnamed fallback) and ARIA `[role="radiogroup"]`/`[role="radio"]` selection, native checkbox boolean/label updates, boolean string parsing, and currency/separator numeric sanitization.
  - `humanFiller.ts:attachPdfFromBase64(input, fileData): boolean` — Reconstructs a `File` via `DataTransfer` and assigns it to `input.files`.
  - `humanFiller.ts:resolveProfileValue(canonicalKey, profile, repeaterIndex?): string | null` — Maps a `CanonicalFieldKey` (including indexed experience/education sub-fields) to a string value from `CandidateProfile`.
  - `humanFiller.ts:ParsedProfileDate`, `parseProfileDate(raw)`, `formatDateForField(raw, segment, kind)` — Parses ISO, `MM/YYYY`, `MM/DD/YYYY`, `YYYY`, and month-name profile dates and formats date segments (`month`, `day`, `year`) or full date strings.
  - `humanFiller.ts:valuesMatchAfterFill(expected, actual, kind)`, `computeCompletionStatus(params)`, `shouldAutoLogApplication(result, autoLogOnFill)` — Post-fill readback verification and completion/auto-log gating (`shouldAutoLogApplication` evaluates `autoLogOnFill`, `filledCount`, `cancelled`, `hasCaptcha`, `missingFields`, and pending-review `outcomes`).
  - `humanFiller.ts:fillForm(doc, url, options): Promise<FillFormResult>` — Before calling `distillDom`, clicks nearby remove buttons when an ATS unmounted a resume `<input type="file">` behind an existing filename; skips pre-filled non-file fields unless `overwriteExisting`; attaches `resumeFile` and `coverLetterFile` via `replaceOrAttachFile`; resolves values via Dictionary → Profile; triggers native `.click()` on radios, checkboxes, `[role="checkbox"]`, and Ashby yes/no buttons; supports `AbortSignal` and human-like delays.
  - `comboboxFiller.ts:ComboboxFillOptions`, `ComboboxFillResult`, `fillCombobox(element, targetValue, options?): Promise<ComboboxFillResult>` — Opens ARIA/React Select comboboxes, types the query, awaits `[role="option"]`/`.select__option` via `MutationObserver`, fuzzy-matches with US state abbreviation plus `us`/`usa`/`uk` country token expansion, and selects the best option.
- **Auto-Save Answer Tracking (`autoSaveAnswers.ts`)**
  - `autoSaveAnswers.ts:LAST_AUTO_SAVE_UNDO_KEY`, `STANDARD_PROFILE_LABEL_RE`, `TrackedSessionAnswer`, `SessionAnswerTracker`, `deriveFallbackCompanyName(url, referrer?)`, `mentionsCompany(text, company?)`, `isPasswordField(field, element?)`, `isStandardProfileField(field)`, `isAutoSaveEligibleField(field, answerValue, options?)`, `mapFieldKindToDictionaryFieldType(kind)`, `isSubmitButtonElement(target)`, `createSessionAnswerTracker()` — Tracks trusted user edits across multi-step SPA sessions, filters out standard/prefixed profile fields, zip/postal codes, file/date inputs, PII/ephemeral fields (SSN, DOB, passport, OTP, verification codes, signatures, current date, sensitive `autocomplete` tokens), unchecked checkboxes, empty values, company-specific essay prompts, and long textareas when company is unknown, derives fallback company names from iframe URLs or `document.referrer`, filters `<input type="submit">` values through submit/non-submit button patterns, and drains eligible batch items on submit or confirmation.
- **Wizard, Continuation & Confirmation Watchers (`mutationWatcher.ts`, `stepContinuation.ts`, `confirmationWatcher.ts`)**
  - `mutationWatcher.ts:MutationWatcherHandle`, `computeFormStepSignature(root)`, `createMutationWatcher(root, onStepChange, debounceMs?, options?)` — Tracks multi-step ATS wizard transitions via debounced `MutationObserver` on visible control signatures and step headers, with optional `isPaused` gating and `flushPending()` re-evaluation.
  - `stepContinuation.ts:StepContinuationFillCompleteInput`, `StepContinuationCheckInput`, `StepContinuationController`, `StepContinuationControllerOptions`, `createStepContinuationController(options?)` — Coordinates automatic continuation across multi-step SPA/ATS wizard transitions (`workday`, `icims`, `taleo`, `smartrecruiters`, `workable`, `bamboohr`, `rippling`, and other multi-step wizard flows), with optional `prepareContinuationRequest` normalization before replaying Step 2+ requests.
  - `confirmationWatcher.ts:ConfirmationSignal`, `WatchForConfirmationOptions` (`debounceMs`, default `250`, and `isPaused` guard), `ConfirmationWatcherCleanup` (cleanup function with `.flushPending()`), `getVisibleText(root)`, `detectConfirmation(url, doc)`, `watchForConfirmation(doc, getUrl, onConfirmed, options?)` — Passively detects application submission confirmation via URL patterns, headings, or visible body text (only when no active form is present).
- **Deep-DOM & Shadow Piercing (`domUtils.ts`)**
  - `domUtils.ts:SHADOW_SELECTOR_DELIMITER`, `MAX_SHADOW_DOM_DEPTH`, `queryDeepSelector(root, selector, maxDepth?)`, `queryDeepSelectorAll(root, selector, maxDepth?)`, `buildDeepSelector(el, doc, maxDepth?)` — Bounded open Shadow DOM traversal and `>>>`-delimited shadow-piercing selector generation/resolution.
- **Review Attention, Highlights, Undo, JD Scoring & Cover Letter PDF (`attention.ts`, `fieldHighlights.ts`, `fillUndo.ts`, `jdScorer.ts`, `coverLetterPdf.ts`)**
  - `attention.ts:REVIEW_CONFIDENCE_THRESHOLD`, `FieldReviewMetadata` (including optional `needsManual` and `attentionReason` for manual-action / framework-reverted fields), `AttentionSummary`, `isUncertainMatch`, `isFieldNeedingReview`, `isMissingRequiredField`, `isFieldNeedingAttention`, `getAttentionSummary`, `getFieldMetadataKey`, `applyFieldMetadata`.
  - `fieldHighlights.ts:FIELD_HIGHLIGHT_STYLE_ID`, `FIELD_HIGHLIGHT_ATTR`, `FieldHighlightStatus`, `ApplyFieldHighlightsOptions`, `resolveHighlightTarget`, `setFieldHighlight`, `applyFieldHighlights`, `clearFieldHighlightForElement`, `clearFieldHighlights`.
  - `fillUndo.ts:FieldUndoSnapshot`, `UndoFillResult`, `captureFieldSnapshot`, `undoFillRun`.
  - `jdScorer.ts:MatchScoreBand`, `PreparedResumeIndex`, `ResumeMatchResult`, `ScoreableResumeVariant`, `getMatchScoreBand`, `extractJobKeywords`, `prepareResumeIndex`, `scorePreparedResumeAgainstJd`, `scoreResumeAgainstJd`.
  - `coverLetterPdf.ts:CoverLetterPdfOptions`, `buildCoverLetterFileName(candidateName?, company?)`, `encodeCoverLetterPdfBytes(text)`, `buildCoverLetterPdfPayload(text, options?)` — Zero-dependency local client-side PDF 1.4 encoder converting edited cover letter text into a single-page or multi-page PDF `ResumeFilePayload` for `replaceOrAttachFile` or local download.

### Module-Local Exports

Not re-exported by `index.ts`; import directly from the defining module:

- `humanFiller.ts:replaceOrAttachFile(input, fileData, signal?, options?)` — Checks existing filename/container text (skipping `"already_same"` deduplication when `options?.forceReplace` is `true`), clicks a nearby remove button if a file is attached, and delegates to `attachPdfFromBase64`.
- `mutationWatcher.ts:StepChangeEvent`, `mutationWatcher.ts:StepSnapshot`, `mutationWatcher.ts:MutationWatcherOptions` — Step transition event, snapshot, and watcher pause-options interfaces.
- `comboboxFiller.ts:startsWithWholeWord`, `containsWholeWord`, `matchesWholeWord` — Whole-word matching helpers shared with `humanFiller.ts`.
- `domUtils.ts:ElementVisibilityOptions`, `YESNO_GROUP_SELECTOR`, `getWindow(node)`, `escapeCssIdent(value)`, `getOpenShadowRoot(el)`, `getParentOrHost(node)`, `collectOpenShadowRoots(root, maxDepth?)`, `querySelectorAllInRoots(roots, selector)`, `findElementByIdInRoot(el, id, doc)`, `findLabelForInRoot(el, id, doc)`, `queryNamedRadios(doc, name)`, `setNativeValue(element, value)`, `setCheckboxValue(input, checked)`, `isElementVisible(el, options?)` — Shared DOM window lookup, CSS identifier escaping, open ShadowRoot traversal/ID/label helpers, pre-collected root selector querying, named radio group queries, Ashby yes/no container selector, framework-safe value/checkbox setters, and computed-style + `ShadowRoot.host`-aware visibility walk helpers.
- `domDistiller.ts:normalizeLabel`, `domDistiller.ts:findAttachmentContainer(el)`, `domDistiller.ts:getExplicitAttachmentChipNames(container)` — Intra-engine re-export of `normalizeLabel.ts:normalizeLabel` and shared attachment container/chip filename extraction helpers used by both `readFieldValue` and `humanFiller.ts:replaceOrAttachFile`.

## Invariants

- **Never Auto-Submits:** `humanFiller.ts:fillForm` only populates inputs, attaches files, and clicks non-submit interactive controls (radios, checkboxes, `[role="checkbox"]`, Ashby yes/no buttons, and file remove buttons); it never clicks submit buttons or submits forms.
- **Non-Focus-Stealing:** `setNativeValue` and `fillCombobox` dispatch synthetic DOM events without calling `window.focus()`.
- **Deterministic Precedence & File Swap Exemption:** Value resolution strictly follows `Dictionary (exact → alias → keyword)` before `Adapter Canonical Profile`, and respects existing field values unless `overwriteExisting` is `true` — except `field.kind === "file"`, which is exempt from `overwriteExisting` so resume/cover-letter variant swaps run via `replaceOrAttachFile` (skipping only when the same filename is already attached).
- **Cancellable:** Both `fillForm` and `fillCombobox` honor `AbortSignal`, returning `cancelled: true` / `status: "cancelled"` promptly.
- **Mutually Exclusive Post-Fill Attention & Manual-Reset Normalization:** `attention.ts:isFieldNeedingReview` (`filled && !needsManual && needsReview && reviewStatus !== "confirmed"`) and `attention.ts:isMissingRequiredField` (`required && (!filled || needsManual)`) are mutually exclusive via `needsManual`, so a field is never counted as both uncertain and missing required in `getAttentionSummary`. When `applyFieldMetadata` applies metadata with `needsManual: true`, it resets the field to `fillSource: "none"`, `matchTier: null`, `matchConfidence: null`, `needsReview: false`, and `reviewStatus: "none"`, while preserving `needsManual: true` and `attentionReason` (defaulting to `"needs_manual"`).

## Side Effects

- Mutates DOM form element values, `checked` states, and `input.files` (`humanFiller.ts`, `comboboxFiller.ts`); triggers native `.click()` on radios, checkboxes, `[role="checkbox"]`, Ashby yes/no buttons, and file remove buttons; dispatches synthetic `MouseEvent`, `KeyboardEvent`, and `Event` instances; injects highlight styles/attributes (`fieldHighlights.ts`) and calls `scrollIntoView` on the first missing field.
- Attaches `MutationObserver` instances and `setTimeout` timers in `comboboxFiller.ts`, `mutationWatcher.ts`, `confirmationWatcher.ts`, and `humanFiller.ts` (all cleaned up on completion, abort, or `disconnect()`).

## Verification

```bash
bun test
```
