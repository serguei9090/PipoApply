# History Feature (`src/features/history`)

## Overview
Domain feature module for tracking job applications, updating application statuses, and preventing duplicate submissions via URL/ATS-key and company+role deduplication.

## Interface
- `components/HistoryView.tsx:HistoryView` — application history table with filtering (including notes and resume variant names), sorting, full lifecycle status updates (`saved` through `offer`/`archived`), linked resume variant badges, manual Add Job modal, slide-over detail drawer, and deletion.
- `components/HistoryView.tsx:HistoryViewProps`, `components/HistoryView.tsx:HistoryViewHandle`, `components/HistoryView.tsx:HistoryTriageState`, `components/HistoryView.tsx:HistoryTriageStore`, `components/HistoryView.tsx:createDefaultHistoryTriageState` — props, imperative `save()` handle, optional `onDirtyChange` callback, and optional lifted triage store interface for `HistoryView`.
- `components/AddJobModal.tsx:AddJobModal`, `components/AddJobModal.tsx:AddJobModalProps` — isolated manual `Add Job` `Modal` child component that owns form field, validation error, and live duplicate detection warning state (`Open Existing`, `Merge & Update`, or `Save as Separate Job`).
- `components/HistoryDetailDrawer.tsx:HistoryDetailDrawer`, `components/HistoryDetailDrawer.tsx:HistoryDetailDrawerProps`, `components/HistoryDetailDrawer.tsx:HistoryDetailDrawerHandle` — isolated detail drawer child component wrapping `SideDrawer` that owns local notes draft, inline saved indicator, `onDirtyChange` dirty reporting, `beforeunload` protection, and archived job description expand/copy state, exposing `hasUnsavedNotes()`, `expandJd()`, and `saveNotes()` via imperative ref handle.
- `components/DuplicateWarningBanner.tsx:DuplicateWarningBanner` — alert banner for exact or soft duplicate matches.
- `components/DuplicateWarningBanner.tsx:DuplicateWarningBannerProps` — props interface for `DuplicateWarningBanner`.
- `utils/historyDedup.ts:isSafeHttpUrl` — validates that a URL uses an `http:` or `https:` scheme.
- `utils/historyDedup.ts:normalizeCanonicalUrl` — canonical URL normalizer stripping tracking parameters.
- `utils/historyDedup.ts:extractJobKey` — ATS platform and canonical job ID extractor.
- `utils/historyDedup.ts:buildRoleFingerprint` — normalized `company::role` fingerprint builder.
- `utils/historyDedup.ts:findDuplicateApplication` — 3-tier duplicate detector (`jobKey` -> `canonicalUrl` -> `roleFingerprint`).
- `utils/historyDedup.ts:mergeManualHistoryEntry` — non-destructive merger for manual job updates against an existing `ApplicationHistoryEntry`.

## Invariants
- Deduplication utilities are pure and resilient to malformed URLs.
- Exact URL/job-key matches always outrank soft company+role matches.
- Status updates and deletions persist to `localStore` and gate deletion behind `ConfirmDialog`.

## Side Effects
- `HistoryView` writes updated `HistoryStore` records to `localStore.setHistory`.
- `HistoryDetailDrawer` copies archived job descriptions to the clipboard via `navigator.clipboard.writeText` when `Copy JD` is clicked.

## Verification
```bash
bun test
```
