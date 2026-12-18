# History Feature Utilities (`src/features/history/utils`)

## Overview
Pure URL normalization, ATS job-key extraction, role fingerprinting, and 3-tier duplicate application detection utilities.

## Interface
- `historyDedup.ts:normalizeCanonicalUrl` — lowercases hostname, strips hash and tracking query parameters (`utm_*`, `rx_*`, `mc_*`, `gh_src`, `lever-*`, `ashby_jid`, etc.), sorts remaining query params, and trims trailing slashes.
- `historyDedup.ts:extractJobKey` — identifies `atsPlatform` (all built-in ATS platforms defined in [`src/core/permissions/originRegistry.json`](../../../core/permissions/originRegistry.json) plus `custom`) and extracts a deterministic `jobKey`.
- `historyDedup.ts:ExtractedJobIdentity` — return type `{ atsPlatform, jobKey }`.
- `historyDedup.ts:buildRoleFingerprint` — normalizes `company` and `role` into `"<company>::<role>"`, or `""` if either is empty.
- `historyDedup.ts:findDuplicateApplication` — checks `entries` in priority order: (1) exact `jobKey`, (2) exact `canonicalUrl`, (3) soft `roleFingerprint`.
- `historyDedup.ts:DuplicateLookupCandidate` — input `{ url, company?, role? }`.
- `historyDedup.ts:DuplicateLookupResult` — output `{ matchType: "exact" | "soft" | "none", matchedBy, matchedEntry }`.

## Invariants
- All functions are pure and deterministic; invalid URLs never throw (falling back to trimmed lowercase or `{ atsPlatform: "custom", jobKey: "" }`).
- Exact matches (`jobKey`, then `canonicalUrl`) always take precedence over soft `roleFingerprint` matches.
- Query parameter order does not affect `normalizeCanonicalUrl` output because kept parameters are sorted lexicographically.

## Side Effects
- None (pure utility module).

## Verification
```bash
bun test
```
