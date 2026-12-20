# Dictionary Feature (`src/features/dictionary`)

## Overview
Domain feature module for managing the user's Q&A Dictionary—persistent mappings between normalized ATS form question labels and saved candidate answers.

## Interface
- `components/DictionaryView.tsx:DictionaryView` — primary Q&A Dictionary management screen.
- `components/DictionaryView.tsx:DictionaryViewProps` — props interface for `DictionaryView`.
- `components/DictionaryRow.tsx:DictionaryRow` — editable row component for a single `DictionaryEntry`.
- `components/DictionaryRow.tsx:DictionaryRowProps` — props interface for `DictionaryRow`.

## Invariants
- Question labels are normalized via `normalizeLabel` (lowercased, punctuation stripped, whitespace collapsed) before persistence; empty or punctuation-only labels and empty answers are rejected.
- Editing an entry's question label in `components/DictionaryRow.tsx` recomputes `keywords` via `tokenize`.
- Adding entries in `components/DictionaryView.tsx` delegates entry creation, upsert deduplication by `(normalizeLabel, fieldType)`, and keyword derivation to `upsertDictionaryEntry` in `src/core/engine`, while editing an entry into an existing `(normalizeLabel, fieldType)` is rejected with a warning toast.
- Destructive deletion is gated behind a confirmation dialog.

## Side Effects
- Reads/writes `DictionaryStore` via `localStore.setDictionary`.

## Verification
```bash
bun test
```
