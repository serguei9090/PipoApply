# Job Aggregator Components (`src/features/aggregator/components/`)

## Overview

Dashboard UI for Phase 4 Job Discovery: manages ATS company watchlists, named saved search profiles, live filter controls with an active filter summary strip, and scored job cards with 1-click "Send to Queue", "Save", and "Dismiss" actions.

## Interface

- `JobDiscoverySkeleton.tsx:JobDiscoverySkeleton`, `JobDiscoverySkeletonProps` — Shared 4-card split-pane (`data-skeleton-layout="split-list"`) loading skeleton used by both `DashboardApp` during shell hydration and `JobDiscoveryView` during initial cache loading, with optional `statusLabel` (conditional `role="status"`, `aria-label`, and `.sr-only` text) and `caption` props.
- `JobDiscoveryView.tsx:JOB_DISCOVERY_PAGE_SIZE`, `JobDiscoveryPaginationState`, `JobDiscoveryTriageState`, `JobDiscoveryDataState`, `JobDiscoveryStore`, `JobDiscoveryViewProps`, `createDefaultJobDiscoveryTriageState`, `syncRescoreAggregatorCache`, `JobDiscoveryView` — Responsive split-pane Dashboard view for browsing, pre-indexed deferred filtering, incremental 40-card pagination (`Show more`), batch queuing (with `selectedJobKeys` scoped and pruned to `visibleJobs`), locally re-scoring, saving, dismissing (with a persistent `Undo` toast omitting `durationMs`), and restoring dismissed jobs (with bulk "Restore dismissed" gated by `ConfirmDialog` and a 6-second `Undo` toast); supports an optional dashboard-scoped `store` plus parent-provided `profile`/`history`/`onProfileChange` props (skipping return-visit skeletons and duplicate storage listeners) while remaining standalone-compatible, embeds `AggregatorKeysPanel` (`embedded={true}`) inside the collapsible Sources & Company Watchlist card, replaces the Active Resume pill with an interactive `Popover` variant switcher (persisting `activeVariantId`, triggering `syncRescoreIfNeeded`, and linking to Resume Vault via `onNavigate`), renders an `Open Resume Vault` button when no active resume exists, renders saved-search and filter chips with shared `ToggleChip` and `ChipRemoveButton` components, the refresh cache disclosure with `Popover`, the shared `JobDiscoverySkeleton` during `initialLoading` (`role="status"`, `aria-label="Loading cached jobs"`), `ArrowUp` and `ArrowDown` keyboard row navigation, a sticky viewport-constrained desktop inspector (`lg:sticky lg:top-6 lg:max-h-[calc(100vh-2rem)]`), and the mobile job inspector with `Modal` (`variant="drawer"`), supporting `showModal()`, focus trapping, `Escape` or backdrop dismissal, desktop `matchMedia("(min-width: 1024px)")` resize dismissal, focus restoration, and in-dialog `Toast` rendering.
- `JobInspectorPane.tsx:JobInspectorPane`, `JobInspectorPaneProps` — Sticky viewport-constrained desktop right-hand (and mobile `Modal` drawer) Job Inspector pane with a dedicated mobile `Back` top bar, pinned header (badges, title, metadata, `isSafeHttpUrl`-guarded external `Open` link, and labeled `EyeOff` `Dismiss` / job actions), and keyboard-focusable (`tabIndex={0}`, `role="region"`) scrollable body that resets `scrollTop` on `job.jobKey` changes while showing match breakdown (with an `Open Resume Vault` button via `onOpenResumeVault` when no active resume is configured), matched/missing skill chips, and full sanitized job description.
- `CountrySelect.tsx:CountryOption`, `COUNTRY_OPTIONS`, `CountrySelectProps`, `CountrySelect` — Searchable country/region dropdown wrapping the shared `Combobox` component with alias search and clear button.

## Invariants

- Reads and writes `aggregatorConfig` and `aggregatorCache` via `localStore`, reads `localStore.getHistory()` to detect and filter already-applied job URLs, and reads `localStore.getQueueState()` only to badge queued jobs (and exclude already-queued URLs from batch-queue selection) because `JobFilterOptions` and `filterDiscoveredJobs` no longer accept `queuedUrls`.
- Batch selection (`selectedJobKeys`) is scoped to `visibleJobs` and automatically pruned whenever `visibleJobs` changes (such as after filtering, pagination, or dismissal).
- Single and batch job dismissal emits a persistent `Undo` toast (omitting `durationMs`), whereas bulk "Restore dismissed" is gated behind `ConfirmDialog` (`"Restore all dismissed jobs?"`) and emits a 6-second `Undo` toast (`durationMs: 6000`).
- `handleAddWatchlist` validates board slugs against `WATCHLIST_SLUG_REGEX` and surfaces inline `watchlistSlugError` feedback on the Board Slug input when invalid.
- Delegates background fetching, rescoring, queue insertion, and history saving through Chrome runtime messages (`AGGREGATOR_REFRESH`, `AGGREGATOR_RESCORE`, `QUEUE_ADD_URLS`, `LOG_APPLICATION`).

## Side Effects

- Reads `localStore` (`getAggregatorConfig`, `getAggregatorCache`, `getHistory`, `getQueueState`, `localStore.getProfile()`), mutates `localStore` (`aggregatorConfig`, `aggregatorCache`, and `localStore.setProfile` for `activeVariantId` changes), subscribes to `chrome.storage.onChanged` for live `"local"` updates to `STORAGE_KEYS.profile`, `STORAGE_KEYS.history`, `STORAGE_KEYS.queueState`, `aggregatorCache`, and `aggregatorConfig`, and sends runtime messages (`AGGREGATOR_REFRESH`, `AGGREGATOR_RESCORE`, `QUEUE_ADD_URLS`, `LOG_APPLICATION`) to the background service worker.

## Verification

- Run `bun run lint`, `bun run build:extension`, and `bun run check:docs`.
