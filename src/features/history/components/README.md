# History Feature Components (`src/features/history/components`)

## Overview
Provides the Application History table view (with search, status filtering, inline status updates, and deletion) and a warning banner for detected duplicate job applications.

## Interface
- `HistoryView.tsx:HistoryView` — sortable `DataTable` view of logged applications with text search, status filter, inline status selector, external link, and delete confirmation.
- `HistoryView.tsx:HistoryViewProps` — props contract (`history`, `onHistoryChange`).
- `DuplicateWarningBanner.tsx:DuplicateWarningBanner` — alert banner rendered when a duplicate application (`exact` or `soft`) is detected.
- `DuplicateWarningBanner.tsx:DuplicateWarningBannerProps` — props contract (`duplicate: DuplicateLookupResult`).

## Invariants
- `DuplicateWarningBanner` returns `null` when `duplicate.matchType === "none"` or `duplicate.matchedEntry` is null.
- `HistoryView` filters entries by both `statusFilter` (when not `"all"`) and case-insensitive substring match across `company`, `role`, `canonicalUrl`, and `atsPlatform`.
- Updating an entry's status refreshes its `updatedAt` ISO timestamp before persisting.
- Deleting a history entry requires confirmation via `ConfirmDialog`.

## Side Effects
- Persists `HistoryStore` mutations via `localStore.setHistory` and propagates changes through `onHistoryChange`.

## Verification
```bash
bun test
```
