# Dictionary Feature Components (`src/features/dictionary/components`)

## Overview
Provides the Q&A Dictionary management UI for adding, searching, inline-editing, and deleting saved question-to-answer mappings used during ATS autofill.

## Interface
- `DictionaryView.tsx:DictionaryView` — full view with `<form>`-backed add-mapping card (with `<Textarea>` placed before the submit button in DOM order for `textarea` entries and inline duplicate overwrite confirmation), unified discovery toolbar (search input with inline clear button, `Sort by` `<Select>`, per-type `ToggleChip` filters with counts, plain visible `<span>` result count summary paired with a separate visually hidden polite `LiveStatus`, and `Clear filters` action), zero-match empty state reset, entry list, and delete confirmation dialog (`ConfirmDialog` with `fallbackFocusRef={deleteFallbackRef}`).
- `DictionaryView.tsx:DictionaryViewProps` — props contract (`dictionary`, `onDictionaryChange`).
- `DictionaryRow.tsx:DictionaryRow` — single dictionary entry row supporting read mode (with field-type badge, usage count, and `Show more`/`Show less` expansion for long or multi-line answers) and inline edit mode (with `fieldType` selector, `<Textarea>` for multi-line answers, inline `role="alert"` validation, keyboard shortcuts, and edit-mode focus management that focuses/selects Question on entry and restores focus to `Edit` on exit).
- `DictionaryRow.tsx:DictionaryRowProps` — props contract (`entry`, `onSave`, `onDelete`, optional `disabled`, optional `editButtonRefCallback`); `onSave` may return a `boolean`, `void`, or a non-empty `string` error message (synchronously or via `Promise`) to display inline feedback on the Question input and keep the row in edit mode.
- `DictionaryRow.tsx:DICTIONARY_FIELD_TYPE_OPTIONS` — shared `{ value, label }` list for dictionary `fieldType` `<Select>` controls.
- `dictionaryQuery.ts:DictionaryFieldTypeFilter` — union of `"all"` and `DictionaryFieldType` for active chip filter state.
- `dictionaryQuery.ts:DictionarySortOption` — supported sort modes (`"recent"`, `"most_used"`, `"alphabetical"`, `"newest"`).
- `dictionaryQuery.ts:DictionaryTypeCount` — `{ fieldType, label, count }` descriptor for non-empty field-type filter chips.
- `dictionaryQuery.ts:DictionaryFilterSortOptions` — filter and sort parameters passed to `filterAndSortDictionaryEntries`.
- `dictionaryQuery.ts:DICTIONARY_SORT_OPTIONS` — `SelectOption[]` list for the toolbar `Sort by` control.
- `dictionaryQuery.ts:getDictionaryTypeCounts` — aggregates non-zero entry counts per `DictionaryFieldType` in canonical display order.
- `dictionaryQuery.ts:filterAndSortDictionaryEntries` — combines field-type and substring filtering before sorting with `updatedAt ?? createdAt` fallback and deterministic `(normalizedLabel, id)` tie-breaking.
- `dictionaryQuery.ts:formatDictionaryCountSummary` — formats visible/total result count summaries (`Showing X of Y saved answers` vs `Y saved answers`).

## Invariants
- Both `normalizeLabel(label)` and `answerValue.trim()` must be non-empty before adding or saving an entry (punctuation-only labels are rejected); `Add` and `Save` buttons stay enabled (unless disabled or saving) and validate on submit, displaying inline `role="alert"` validation errors and focusing the first invalid field instead of silently blocking submission.
- `normalizedLabel` is always normalized via `normalizeLabel` on creation and edit.
- Adding entries in `DictionaryView.tsx` checks for an existing `(normalizeLabel(label), fieldType)` match before calling `upsertDictionaryEntry`; duplicates display an inline warning strip with the current saved answer and require explicit confirmation via "Replace existing" instead of silently overwriting.
- Editing a row's label in `DictionaryRow.tsx` recomputes `keywords` via `tokenize(cleanLabel)`, while answer-only or `fieldType`-only edits preserve existing `keywords`, `id`, `usageCount`, and `createdAt`; editing an entry into a duplicate `(normalizeLabel(normalizedLabel), fieldType)` is rejected with both a warning toast and an inline `role="alert"` error string returned from `onSave`, focusing the active row's Question input and keeping the row in edit mode.
- Storage writes in `DictionaryView.tsx` are guarded by an in-flight `isSaving` lock and `try/catch/finally` error recovery: failed writes emit a danger toast, keep prior state/drafts/dialogs intact, and re-enable controls for retry or cancel.
- `DictionaryRow` syncs local draft inputs (`label`, `answerValue`, `fieldType`) with incoming `entry` prop updates whenever not actively editing and refreshes them upon entering edit mode.
- Entering edit mode in `DictionaryRow` focuses and selects the Question input, and exiting edit mode (via save or cancel) restores focus to the row's `Edit` button.
- Inline editing supports `Escape` to cancel, `Enter` to save single-line inputs, and `Cmd/Ctrl+Enter` to save multi-line textareas.
- In `DictionaryView.tsx`'s add-mapping form, `<Textarea>` for `textarea` entries is rendered before the submit button in DOM order to preserve logical WCAG 2.4.3 focus order.
- Filter and sort state in `DictionaryView.tsx` is ephemeral (defaulting to `all` and `Recently updated` on mount), hides zero-count field-type chips, automatically resets the active type filter to `All` if the last entry of that type is deleted or re-typed, restores focus to the search input when cleared via the inline button, and resets both query and type filter from toolbar or `EmptyState` `Clear filters` actions.
- `DictionaryView.tsx` renders a plain visible toolbar `<span>` for `countSummary` and a separate visually hidden polite `LiveStatus` debounced by `FILTER_ANNOUNCE_DEBOUNCE_MS = 300`, reset immediately on search/filter clear, and appending `". No matches found."` when filtered results are empty.
- Deletion always requires explicit confirmation via `ConfirmDialog`. `DictionaryRow` registers each row's `Edit` button via `editButtonRefCallback`, and before deleting an entry `DictionaryView.tsx` computes the adjacent remaining row via `getAdjacentIndexAfterRemoval` (falling back to the search input) and passes it to `ConfirmDialog` via `fallbackFocusRef={deleteFallbackRef}`.

## Side Effects
- Persists updated `DictionaryStore` to local storage via `localStore.setDictionary` and notifies the parent through `onDictionaryChange`.

## Verification
```bash
bun test
```
