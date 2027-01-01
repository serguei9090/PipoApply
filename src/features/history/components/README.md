# History Feature Components (`src/features/history/components`)

## Overview
Provides the Application History table view (with search, status filtering, match-score badges, inline status updates, manual job entry, an application detail drawer with notes, linked resume, and archived job description viewing/copying, and deletion) and a warning banner for detected duplicate job applications.

## Interface
- `HistoryView.tsx:HistoryView` — sortable `DataTable` view of logged applications with memoized `columns` and callbacks, text search, status filter, a visually hidden polite `LiveStatus` region announcing filtered application counts, match-score badges (`getMatchBadgeVariant` from `../../../components/common`), explicit Company & Role drawer trigger buttons (`aria-expanded`), visually hidden `Actions` column header, inline status selector, external link, delete confirmation, and delegation to isolated `AddJobModal` and `HistoryDetailDrawer` child components.
- `HistoryView.tsx:HistoryViewProps`, `HistoryView.tsx:HistoryViewHandle`, `HistoryView.tsx:HistoryTriageState`, `HistoryView.tsx:HistoryTriageStore`, `HistoryView.tsx:createDefaultHistoryTriageState` — props, imperative `save()` handle, optional `onDirtyChange` callback, and optional lifted triage store contract (`history`, optional `variants`, `onHistoryChange`, optional `onDirtyChange`, optional `triageStore` for `query`, `statusFilter`, and `selectedEntryId`).
- `HistoryDetailDrawer.tsx:HistoryDetailDrawer`, `HistoryDetailDrawer.tsx:HistoryDetailDrawerProps`, `HistoryDetailDrawer.tsx:HistoryDetailDrawerHandle` — isolated detail drawer child component wrapping `SideDrawer` (`<aside aria-labelledby>`) that owns local notes draft, async `savingNotes` busy lock (`Saving...` + `aria-busy`), inline saved indicator, `onDirtyChange` dirty-state reporting, a `window` `beforeunload` guard while notes are unsaved, `focus-visible` outlines on the external `Open` link and `Archived Job Description` toggle, and archived job description expand/copy state, disables `Save Notes` when unchanged or saving, and exposes `hasUnsavedNotes()`, `expandJd()`, and `saveNotes()` via imperative ref handle.
- `AddJobModal.tsx:AddJobModal`, `AddJobModal.tsx:AddJobModalProps` — isolated manual `Add Job` `Modal` child component that owns form field, validation error, and async `submitting` lock state (`Saving...`, `dismissDisabled`, disabled buttons) so keystrokes do not re-render `HistoryView` or `DataTable`, marks `Company` and `Role` as `required`, uses `noValidate` to focus the first invalid field on validation failure, directs initial modal focus to the `Company` input via `initialFocusRef`, accepts optional `onOpenExisting` and `onMergeExisting` callbacks on `AddJobModalProps`, and detects exact/soft duplicates live against optional `existingEntries` (including `saved` entries) with an inline `role="alert"` amber banner offering `Open Existing` and `Merge & Update` actions plus dynamic primary submit labels (`Merge & Update` for exact matches, `Save as Separate Job` for soft matches).
- `DuplicateWarningBanner.tsx:DuplicateWarningBanner` — alert banner rendered when a duplicate application (`exact` or `soft`) is detected.
- `DuplicateWarningBanner.tsx:DuplicateWarningBannerProps` — props contract (`duplicate: DuplicateLookupResult`).

## Invariants
- `DuplicateWarningBanner` returns `null` when `duplicate.matchType === "none"`, `duplicate.matchedEntry` is null, or `duplicate.matchedEntry.status === "saved"`.
- `HistoryView` filters entries by both `statusFilter` (when not `"all"`) and case-insensitive substring match across `company`, `role`, `canonicalUrl`, `atsPlatform`, `notes`, and linked resume `variantName`, announcing filtered counts through a visually hidden polite `LiveStatus` region with a 300 ms debounce (`FILTER_ANNOUNCE_DEBOUNCE_MS = 300`) on query edits and immediately on status filter changes.
- Match-score badges render in a dedicated sortable `Match` column whenever `matchScore` is non-null, colored by `getMatchBadgeVariant` from `../../../components/common` (`high` -> `"success"`, `medium` -> `"warning"`, `low` -> `"danger"`), and `Copy JD` is disabled when `jobDescription` is empty and resets its copied confirmation after 2 seconds.
- Updating an entry's status, linked resume, or notes refreshes its `updatedAt` ISO timestamp before persisting, serializes all `localStore.setHistory` mutations (updates, notes saves, manual job creation, and deletions) through a promise queue against the latest committed store snapshot, and surfaces `variant="danger"` alert toasts on storage or clipboard failures without mutating state or blocking subsequent queued writes.
- `HistoryView.handleCreateManualJob` runs a defensive `findDuplicateApplication` check on write and merges exact duplicates into the existing entry (`mergeManualHistoryEntry`) instead of inserting a duplicate, complementing `AddJobModal`'s optional `onOpenExisting` and `onMergeExisting` callbacks.
- Switching rows or closing the drawer with unsaved note edits prompts via `ConfirmDialog`; `HistoryDetailDrawer` also reports `hasUnsavedNotes` via `onDirtyChange` and attaches a `window` `beforeunload` listener while dirty, clearing both when notes become clean or on unmount. Deleting an entry requires confirmation via `ConfirmDialog` and closes the drawer directly if the deleted entry was selected.
- Manual `Add Job` URLs are validated with `isSafeHttpUrl` (`http:`/`https:` only), and external `<a>` links render only for safe HTTP(S) URLs.

## Side Effects
- Persists `HistoryStore` mutations (status updates, linked resume updates, notes saves, manual job creation, and deletions) via `localStore.setHistory` and propagates changes through `onHistoryChange`.
- Copies archived job descriptions to the clipboard via `navigator.clipboard.writeText` when `Copy JD` is clicked.

## Verification
```bash
bun test
```
