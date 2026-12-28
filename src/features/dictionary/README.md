# Dictionary Feature (`src/features/dictionary`)

## Overview
Domain feature module for managing the user's Q&A Dictionary—persistent mappings between normalized ATS form question labels and saved candidate answers.

## Interface
- `components/DictionaryView.tsx:DictionaryView` — primary Q&A Dictionary management screen.
- `components/DictionaryView.tsx:DictionaryViewProps` — props interface for `DictionaryView`.
- `components/DictionaryRow.tsx:DictionaryRow` — editable row component for a single `DictionaryEntry`.
- `components/DictionaryRow.tsx:DictionaryRowProps` — props interface for `DictionaryRow`.
- `components/DictionaryRow.tsx:DICTIONARY_FIELD_TYPE_OPTIONS` — shared field-type options list for dictionary selects.
- `components/dictionaryQuery.ts:filterAndSortDictionaryEntries`, `getDictionaryTypeCounts`, `formatDictionaryCountSummary`, `DICTIONARY_SORT_OPTIONS` — pure filtering, sorting, type-count, and count-summary helpers for `DictionaryView`.

## Invariants
- Question labels are normalized via `normalizeLabel` (lowercased, punctuation stripped, whitespace collapsed) before persistence; empty or punctuation-only labels and empty answers display inline `role="alert"` validation errors and focus the first invalid field instead of silently blocking submission.
- Editing an entry's question label in `components/DictionaryRow.tsx` recomputes `keywords` via `tokenize`, while updating `fieldType` or `answerValue` preserves `id`, `usageCount`, and `createdAt`.
- Entering edit mode in `components/DictionaryRow.tsx` focuses and selects the Question input, and exiting edit mode (via save or cancel) restores focus to the row's `Edit` button.
- Adding entries in `components/DictionaryView.tsx` blocks silent overwrites when `(normalizeLabel, fieldType)` already exists and requires explicit confirmation via the inline duplicate banner before delegating to `upsertDictionaryEntry` in `src/core/engine`; editing an entry into an existing `(normalizeLabel, fieldType)` is rejected with both a warning toast and an inline `role="alert"` error on the active row's Question input.
- Storage writes are serialized with an in-flight guard and `try/catch/finally` error handling so failures show a danger toast without losing draft inputs or leaving dialogs stuck.
- Destructive deletion is gated behind a confirmation dialog.

## Side Effects
- Reads/writes `DictionaryStore` via `localStore.setDictionary`.

## Verification
```bash
bun test
```
