# Job Aggregator Components (`src/features/aggregator/components/`)

## Overview

Dashboard UI for Phase 4 Job Discovery: manages ATS company watchlists, named saved search profiles, live filter chips, and scored job cards with 1-click "Send to Queue", "Save", and "Dismiss" actions.

## Interface

- `JobDiscoveryView.tsx:JobDiscoveryView` — Responsive split-pane Dashboard view for browsing, filtering, batch queuing, locally re-scoring, saving, dismissing (with Undo), and restoring discovered jobs.
- `JobInspectorPane.tsx:JobInspectorPane`, `JobInspectorPaneProps` — Sticky right-hand (and mobile slide-over) Job Inspector pane showing match breakdown, matched/missing skill chips, full sanitized job description, and job actions.
- `CountrySelect.tsx:CountryOption`, `COUNTRY_OPTIONS`, `CountrySelectProps`, `CountrySelect` — Searchable country/region dropdown (LinkedIn-style) with alias search and clear button.

## Invariants

- Reads and writes `aggregatorConfig` and `aggregatorCache` via `localStore`.
- Delegates background fetching, queue insertion, and history saving through Chrome runtime messages (`AGGREGATOR_REFRESH`, `QUEUE_ADD_URLS`, `LOG_APPLICATION`).

## Side Effects

- Mutates `localStore` (`aggregatorConfig`, `aggregatorCache`) and sends runtime messages to the background service worker.

## Verification

- Run `bun run lint`, `bun run build:extension`, and `bun run check:docs`.
