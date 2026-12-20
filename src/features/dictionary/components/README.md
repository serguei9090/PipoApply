# Dictionary Feature Components (`src/features/dictionary/components`)

## Overview
Provides the Q&A Dictionary management UI for adding, searching, inline-editing, and deleting saved question-to-answer mappings used during ATS autofill.

## Interface
- `DictionaryView.tsx:DictionaryView` — full view with add-mapping form, search filter, entry list, and delete confirmation dialog.
- `DictionaryView.tsx:DictionaryViewProps` — props contract (`dictionary`, `onDictionaryChange`).
- `DictionaryRow.tsx:DictionaryRow` — single dictionary entry row supporting read mode (with field-type badge and usage count) and inline edit mode.
- `DictionaryRow.tsx:DictionaryRowProps` — props contract (`entry`, `onSave`, `onDelete`).

## Invariants
- Both `normalizeLabel(label)` and `answerValue.trim()` must be non-empty before adding or saving an entry (punctuation-only labels are rejected).
- `normalizedLabel` is always normalized via `normalizeLabel` on creation and edit.
- Adding entries in `DictionaryView.tsx` delegates entry creation, upsert deduplication, and keyword derivation to `upsertDictionaryEntry` in `src/core/engine`. Editing a row's label in `DictionaryRow.tsx` recomputes `keywords` via `tokenize(cleanLabel)`, while answer-only edits preserve existing `keywords`.
- Upserting an entry matching an existing `(normalizeLabel(normalizedLabel), fieldType)` updates the existing entry in place via `upsertDictionaryEntry`; editing an entry into a duplicate `(normalizeLabel(normalizedLabel), fieldType)` is rejected with a warning toast and keeps the row in edit mode.
- `DictionaryRow` syncs local draft inputs with incoming `entry` prop updates whenever not actively editing and refreshes them upon entering edit mode.
- Search filtering matches case-insensitively against `normalizedLabel`, `answerValue`, and `keywords`.
- Deletion always requires explicit confirmation via `ConfirmDialog`.

## Side Effects
- Persists updated `DictionaryStore` to local storage via `localStore.setDictionary` and notifies the parent through `onDictionaryChange`.

## Verification
```bash
bun test
```
