# Job Aggregator Utilities (`src/features/aggregator/utils/`)

## Overview

Pure fetchers and local pipeline utilities for pulling job openings from public ATS boards and remote job APIs, deduplicating, pruning, filtering by saved search profiles, and scoring against the active resume variant via `scoreJobDescription`.

## Interface

- `boardFetchers.ts:RawDiscoveredJob`, `FetchLike`, `stripHtmlToText`, `detectAtsPlatformFromUrl`, `fetchGreenhouseBoard`, `fetchLeverBoard`, `fetchAshbyBoard`, `fetchWatchlistBoard`, `fetchRemotiveJobs`, `fetchArbeitnowJobs`, `fetchTheMuseJobs`, `fetchAdzunaJobs`, `fetchJSearchJobs` — Normalized job board fetchers with timeout guards and HTML stripping.
- `jobPipeline.ts:ZERO_KEY_CACHE_TTL_MS`, `PAID_API_COOLDOWN_MS`, `JOB_RETENTION_TTL_MS`, `MAX_CACHED_JOBS`, `MAX_DESCRIPTION_LENGTH`, `JobFilterOptions`, `RescoreCachedJobsOptions`, `RescoreCachedJobsResult`, `RefreshAggregatorOptions`, `RefreshAggregatorResult`, `sanitizeJobDescription`, `computeResumeVariantHash`, `buildJobDedupKey`, `shouldFetchSource`, `toDiscoveredJob`, `mergeAndPruneJobs`, `filterDiscoveredJobs`, `matchesCountryFilter`, `rescoreCachedJobs`, `runAggregatorRefresh` — Caching, sanitization, deduplication, 14-day/500-job pruning, saved-search filtering, local zero-network re-scoring, and refresh orchestration.

## Invariants

- `shouldFetchSource` always enforces `PAID_API_COOLDOWN_MS` (12h) for paid APIs even when `force: true`.
- `mergeAndPruneJobs` drops dismissed keys, prunes entries older than `JOB_RETENTION_TTL_MS` (14 days), and caps results at `MAX_CACHED_JOBS` (500).

## Side Effects

- `boardFetchers.ts` performs read-only HTTPS `fetch` requests with `AbortController` timeouts.

## Verification

- Run `bun test tests/unit/aggregator.test.ts` and `bun run lint`.
