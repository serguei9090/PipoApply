# Job Aggregator Utilities (`src/features/aggregator/utils/`)

## Overview

Pure fetchers and local pipeline utilities for pulling job openings from public ATS boards and remote job APIs, deduplicating, pruning, filtering by saved search profiles, and scoring against the active resume variant via `prepareResumeIndex`, `scorePreparedResumeAgainstJd`, and `scoreResumeAgainstJd`.

## Interface

- `boardFetchers.ts:RawDiscoveredJob`, `FetchLike`, `stripHtmlToText`, `fetchGreenhouseBoard`, `fetchLeverBoard`, `fetchAshbyBoard`, `fetchWatchlistBoard`, `fetchRemotiveJobs`, `fetchArbeitnowJobs`, `fetchTheMuseJobs`, `fetchAdzunaJobs`, `fetchJSearchJobs` — Normalized job board fetchers with timeout guards and HTML stripping.
- `jobPipeline.ts:ZERO_KEY_CACHE_TTL_MS`, `PAID_API_COOLDOWN_MS`, `JOB_RETENTION_TTL_MS`, `MAX_CACHED_JOBS`, `MAX_DESCRIPTION_LENGTH`, `JOB_SOURCE_LABELS`, `JobFilterOptions`, `IndexedDiscoveredJob`, `DiscoveredJobIndex`, `RescoreCachedJobsOptions`, `RescoreCachedJobsResult`, `RefreshAggregatorOptions`, `RefreshAggregatorResult`, `getAvailableSourceOptions`, `sanitizeJobDescription`, `computeResumeVariantHash`, `buildJobDedupKey`, `shouldFetchSource`, `toDiscoveredJob`, `mergeAndPruneJobs`, `buildDiscoveredJobIndex`, `filterIndexedDiscoveredJobs`, `filterDiscoveredJobs`, `matchesCountryFilter`, `rescoreCachedJobs`, `runAggregatorRefresh` — Caching, sanitization, deduplication, 14-day/500-job pruning, pre-indexed and direct saved-search filtering, available source resolution, local zero-network re-scoring, and refresh orchestration. `buildDiscoveredJobIndex` precomputes canonical URLs and lowercased search haystacks once per cache update so `filterIndexedDiscoveredJobs` and UI render paths avoid per-keystroke URL reparsing and string rebuilding. `runAggregatorRefresh` pre-filters dismissed and duplicate raw jobs, builds one `PreparedResumeIndex` via `prepareResumeIndex`, and passes it into `toDiscoveredJob` for scoring via `scorePreparedResumeAgainstJd` (falling back to `scoreResumeAgainstJd` when `toDiscoveredJob` is called without a prepared index).

## Invariants

- `boardFetchers.ts` skips any job item whose URL fails `isSafeHttpUrl` (`http:`/`https:` only), and `runAggregatorRefresh` / `mergeAndPruneJobs` drop non-HTTP(S) URLs before merging so malformed or stale cached entries cannot persist.
- `assertValidWatchlistSlug` validates board slugs against `WATCHLIST_SLUG_REGEX` and throws before Greenhouse, Lever, and Ashby board requests (`fetchGreenhouseBoard`, `fetchLeverBoard`, `fetchAshbyBoard`).
- `fetchAdzunaJobs` calls `normalizeAdzunaCountryCode` and throws on non-allowlisted country codes.
- `shouldFetchSource` always enforces `PAID_API_COOLDOWN_MS` (12h) for paid APIs even when `force: true`.
- `runAggregatorRefresh` pre-filters dismissed and duplicate raw jobs using the same precedence rules as `mergeAndPruneJobs` and builds a single `PreparedResumeIndex` per refresh before scoring via `toDiscoveredJob`.
- `mergeAndPruneJobs` drops dismissed keys, prunes entries older than `JOB_RETENTION_TTL_MS` (14 days), and caps results at `MAX_CACHED_JOBS` (500).

## Side Effects

- `boardFetchers.ts` performs read-only HTTPS `fetch` requests with `AbortController` timeouts.

## Verification

- Run `bun test tests/unit/aggregator.test.ts`, `bun run lint`, and `bun run check:docs`.
