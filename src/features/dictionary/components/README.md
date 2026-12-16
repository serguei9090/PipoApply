# Dictionary Feature Components (`src/features/dictionary/components`)

## Overview
Provides the Q&A Dictionary management UI for adding, searching, inline-editing, and deleting saved question-to-answer mappings used during ATS autofill.

## Interface
- `DictionaryView.tsx:DictionaryView` — full view with add-mapping form, search filter, entry list, and delete confirmation dialog.
- `DictionaryView.tsx:DictionaryViewProps` — props contract (`dictionary`, `onDictionaryChange`).
- `DictionaryRow.tsx:DictionaryRow` — single dictionary entry row supporting read mode (with field-type badge and usage count) and inline edit mode.
- `DictionaryRow.tsx:DictionaryRowProps` — props contract (`entry`, `onSave`, `onDelete`).

## Invariants
- Both `normalizedLabel` and `answerValue` must be non-empty after trimming before adding or saving an entry.
- `normalizedLabel` is always lowercased and trimmed on creation and edit.
- Newly created entries derive `keywords` by splitting `normalizedLabel` on whitespace and keeping tokens longer than 2 characters, with `usageCount` initialized to `0`.
- Search filtering matches case-insensitively against `normalizedLabel`, `answerValue`, and `keywords`.
- Deletion always requires explicit confirmation via `ConfirmDialog`.

## Side Effects
- Persists updated `DictionaryStore` to local storage via `localStore.setDictionary` and notifies the parent through `onDictionaryChange`.

## Verification
```bash
bun test
```
