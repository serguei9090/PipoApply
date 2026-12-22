# Job Aggregator Components (`src/features/aggregator/components/`)

## Overview

Dashboard UI for Phase 4 Job Discovery: manages ATS company watchlists, named saved search profiles, live filter controls with an active filter summary strip, and scored job cards with 1-click "Send to Queue", "Save", and "Dismiss" actions.

## Interface

- `JobDiscoveryView.tsx:JobDiscoveryView` — Responsive split-pane Dashboard view for browsing, filtering, batch queuing, locally re-scoring, saving, dismissing (with an immediate Undo toast), and restoring dismissed jobs; renders saved-search and filter chips with shared `ToggleChip` and `ChipRemoveButton` components, the refresh cache disclosure with `Popover`, and the mobile job inspector with `Modal` (`variant="drawer"`).
- `JobInspectorPane.tsx:JobInspectorPane`, `JobInspectorPaneProps` — Sticky right-hand (and mobile slide-over) Job Inspector pane showing match breakdown, matched/missing skill chips, full sanitized job description, and job actions.
- `CountrySelect.tsx:CountryOption`, `COUNTRY_OPTIONS`, `CountrySelectProps`, `CountrySelect` — Searchable country/region dropdown wrapping the shared `Combobox` component with alias search and clear button.

## Invariants

- Reads and writes `aggregatorConfig` and `aggregatorCache` via `localStore`, and reads `localStore.getHistory()` and `localStore.getQueueState()` to detect and filter already-applied or queued job URLs.
- Delegates background fetching, rescoring, queue insertion, and history saving through Chrome runtime messages (`AGGREGATOR_REFRESH`, `AGGREGATOR_RESCORE`, `QUEUE_ADD_URLS`, `LOG_APPLICATION`).

## Side Effects

- Reads `localStore` (`getAggregatorConfig`, `getAggregatorCache`, `getHistory`, `getQueueState`, `localStore.getProfile()`), mutates `localStore` (`aggregatorConfig`, `aggregatorCache`), subscribes to `chrome.storage.onChanged` for live `"local"` updates to `STORAGE_KEYS.profile`, `STORAGE_KEYS.history`, `STORAGE_KEYS.queueState`, `aggregatorCache`, and `aggregatorConfig`, and sends runtime messages (`AGGREGATOR_REFRESH`, `AGGREGATOR_RESCORE`, `QUEUE_ADD_URLS`, `LOG_APPLICATION`) to the background service worker.

## Verification

- Run `bun run lint`, `bun run build:extension`, and `bun run check:docs`.
