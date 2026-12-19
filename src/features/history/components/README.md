# History Feature Components (`src/features/history/components`)

## Overview
Provides the Application History table view (with search, status filtering, match-score badges, inline status updates, manual job entry, an application detail drawer with notes, linked resume, and archived job description viewing/copying, and deletion) and a warning banner for detected duplicate job applications.

## Interface
- `HistoryView.tsx:HistoryView` — sortable `DataTable` view of logged applications with text search, status filter, match-score badges (`getMatchScoreBand`), explicit Company & Role drawer trigger buttons (`aria-expanded`), visually hidden `Actions` column header, inline status selector, external link, delete confirmation, manual `Add Job` `Modal`, and a non-modal `SideDrawer` (`<aside aria-labelledby>`) with linked resume selection, editable notes, and a collapsible keyboard-scrollable archived job description region with `Copy JD`.
- `HistoryView.tsx:HistoryViewProps` — props contract (`history`, optional `variants`, `onHistoryChange`).
- `DuplicateWarningBanner.tsx:DuplicateWarningBanner` — alert banner rendered when a duplicate application (`exact` or `soft`) is detected.
- `DuplicateWarningBanner.tsx:DuplicateWarningBannerProps` — props contract (`duplicate: DuplicateLookupResult`).

## Invariants
- `DuplicateWarningBanner` returns `null` when `duplicate.matchType === "none"` or `duplicate.matchedEntry` is null.
- `HistoryView` filters entries by both `statusFilter` (when not `"all"`) and case-insensitive substring match across `company`, `role`, `canonicalUrl`, `atsPlatform`, `notes`, and linked resume `variantName`.
- Match-score badges render whenever `matchScore` is non-null, colored by `getMatchScoreBand` (`high` -> `"success"`, `medium` -> `"warning"`, `low` -> `"danger"`), and `Copy JD` is disabled when `jobDescription` is empty.
- Updating an entry's status, linked resume, or notes refreshes its `updatedAt` ISO timestamp before persisting.
- Deleting a history entry requires confirmation via `ConfirmDialog`.

## Side Effects
- Persists `HistoryStore` mutations (status updates, linked resume updates, notes saves, manual job creation, and deletions) via `localStore.setHistory` and propagates changes through `onHistoryChange`.
- Copies archived job descriptions to the clipboard via `navigator.clipboard.writeText` when `Copy JD` is clicked.

## Verification
```bash
bun test
```
