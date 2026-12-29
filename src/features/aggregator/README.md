# Job Aggregator Feature (`src/features/aggregator/`)

## Overview

Local-first, zero-key job discovery feature (Phase 4) combining direct ATS company watchlists (Greenhouse, Lever, Ashby), public remote job APIs (Remotive, Arbeitnow, The Muse), and optional user-keyed sources (Adzuna, JSearch) with local skill scoring and 1-click Tab Queue integration.

- [`components/README.md`](./components/README.md) — Dashboard `JobDiscoverySkeleton`, `JobDiscoveryView`, `JobInspectorPane`, and `CountrySelect` UI.
- [`utils/README.md`](./utils/README.md) — Public board fetchers, deduplication, caching, filtering, and local scoring pipeline.

## Interface

- See [`components/README.md`](./components/README.md) for `JobDiscoverySkeleton`, `JobDiscoveryView`, `JobInspectorPane`, and `CountrySelect`.
- See [`utils/README.md`](./utils/README.md) for `utils/boardFetchers.ts` and `utils/jobPipeline.ts`.

## Invariants

- Job discovery is strictly read-only and never auto-submits applications.
- Optional paid APIs (`adzuna`, `jsearch`) enforce a strict 12-hour cooldown and are disabled until the user supplies keys in Settings or directly inside Job Discovery via the embedded `AggregatorKeysPanel`.

## Side Effects

- Performs HTTPS GET requests to configured public job APIs and persists compact job caches, configuration, and active resume variant updates to `localStore` (`aggregatorCache`, `localStore.setAggregatorConfig`, `localStore.setProfile`).
- Subscribes to `chrome.storage.onChanged` for live local storage updates and dispatches background runtime messages (`AGGREGATOR_REFRESH`, `AGGREGATOR_RESCORE`, `QUEUE_ADD_URLS`, `LOG_APPLICATION`).

## Verification

- Run `bun test tests/unit/aggregator.test.ts` and `bun run check:docs`.
