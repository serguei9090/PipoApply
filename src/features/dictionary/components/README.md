# Dictionary Feature Components (`src/features/dictionary/components`)

## Overview
Provides the Q&A Dictionary management UI for adding, searching, inline-editing, and deleting saved question-to-answer mappings used during ATS autofill.

## Interface
- `DictionaryView.tsx:DictionaryView` — full view with `<form>`-backed add-mapping card (with `<Textarea>` for `textarea` entries and inline duplicate overwrite confirmation), search filter with zero-match reset, entry list, and delete confirmation dialog.
- `DictionaryView.tsx:DictionaryViewProps` — props contract (`dictionary`, `onDictionaryChange`).
- `DictionaryRow.tsx:DictionaryRow` — single dictionary entry row supporting read mode (with field-type badge, usage count, and `Show more`/`Show less` expansion for long or multi-line answers) and inline edit mode (with `fieldType` selector, `<Textarea>` for multi-line answers, inline `role="alert"` validation, keyboard shortcuts, and edit-mode focus management that focuses/selects Question on entry and restores focus to `Edit` on exit).
- `DictionaryRow.tsx:DictionaryRowProps` — props contract (`entry`, `onSave`, `onDelete`, optional `disabled`); `onSave` may return a `boolean`, `void`, or a non-empty `string` error message (synchronously or via `Promise`) to display inline feedback on the Question input and keep the row in edit mode.
- `DictionaryRow.tsx:DICTIONARY_FIELD_TYPE_OPTIONS` — shared `{ value, label }` list for dictionary `fieldType` `<Select>` controls.

## Invariants
- Both `normalizeLabel(label)` and `answerValue.trim()` must be non-empty before adding or saving an entry (punctuation-only labels are rejected); `Add` and `Save` buttons stay enabled (unless disabled or saving) and validate on submit, displaying inline `role="alert"` validation errors and focusing the first invalid field instead of silently blocking submission.
- `normalizedLabel` is always normalized via `normalizeLabel` on creation and edit.
- Adding entries in `DictionaryView.tsx` checks for an existing `(normalizeLabel(label), fieldType)` match before calling `upsertDictionaryEntry`; duplicates display an inline warning strip with the current saved answer and require explicit confirmation via "Replace existing" instead of silently overwriting.
- Editing a row's label in `DictionaryRow.tsx` recomputes `keywords` via `tokenize(cleanLabel)`, while answer-only or `fieldType`-only edits preserve existing `keywords`, `id`, `usageCount`, and `createdAt`; editing an entry into a duplicate `(normalizeLabel(normalizedLabel), fieldType)` is rejected with both a warning toast and an inline `role="alert"` error string returned from `onSave`, focusing the active row's Question input and keeping the row in edit mode.
- Storage writes in `DictionaryView.tsx` are guarded by an in-flight `isSaving` lock and `try/catch/finally` error recovery: failed writes emit a danger toast, keep prior state/drafts/dialogs intact, and re-enable controls for retry or cancel.
- `DictionaryRow` syncs local draft inputs (`label`, `answerValue`, `fieldType`) with incoming `entry` prop updates whenever not actively editing and refreshes them upon entering edit mode.
- Entering edit mode in `DictionaryRow` focuses and selects the Question input, and exiting edit mode (via save or cancel) restores focus to the row's `Edit` button.
- Inline editing supports `Escape` to cancel, `Enter` to save single-line inputs, and `Cmd/Ctrl+Enter` to save multi-line textareas.
- Search filtering matches case-insensitively against `normalizedLabel`, `answerValue`, and `keywords`, and zero-match searches provide a `Clear search` action in `EmptyState`.
- Deletion always requires explicit confirmation via `ConfirmDialog`.

## Side Effects
- Persists updated `DictionaryStore` to local storage via `localStore.setDictionary` and notifies the parent through `onDictionaryChange`.

## Verification
```bash
bun test
```
