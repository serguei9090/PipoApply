# Dictionary Feature (`src/features/dictionary`)

## Overview
Domain feature module for managing the user's Q&A Dictionary—persistent mappings between normalized ATS form question labels and saved candidate answers.

## Interface
- `components/DictionaryView.tsx:DictionaryView` — primary Q&A Dictionary management screen.
- `components/DictionaryView.tsx:DictionaryViewProps` — props interface for `DictionaryView`.
- `components/DictionaryRow.tsx:DictionaryRow` — editable row component for a single `DictionaryEntry`.
- `components/DictionaryRow.tsx:DictionaryRowProps` — props interface for `DictionaryRow`.

## Invariants
- Question labels are normalized (trimmed, lowercased) before persistence.
- Empty labels or answers cannot be added or saved.
- Destructive deletion is gated behind a confirmation dialog.

## Side Effects
- Reads/writes `DictionaryStore` via `localStore.setDictionary`.

## Verification
```bash
bun test
```
