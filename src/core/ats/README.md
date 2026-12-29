# `src/core/ats`

## Overview

Pure, DOM-free ATS hostname detection, URL parsing, and canonical `jobKey` formatting shared across the tab queue engine, history deduplication utilities, and all ten built-in ATS content-script adapters. Backed by `BUILTIN_ATS_PORTALS` from `../permissions/originRegistry.ts`.

## Interface

- `applicationUrl.ts:normalizeCanonicalUrl(rawUrl: string): string` — Strips tracking query parameters (`utm_*`, `rx_*`, `mc_*`, `gh_src`, `lever-*`, `ref`, `source`, `ashby_jid`, etc.), fragments, and trailing slashes while sorting remaining query parameters for canonical URL comparison.
- `applicationUrl.ts:isSameApplicationUrl(urlA: string, urlB: string): boolean` — Shared same-application boundary predicate used by `src/entrypoints/background.ts`, `src/entrypoints/content.ts`, and `src/core/engine/stepContinuation.ts`. Compares parsed URL origin, canonical ATS `jobKey` when present, non-step query parameters, and normalized wizard-step application path scope; fails safe (`false`) on empty or unparseable URLs.
- `urlParser.ts:ParsedAtsUrl` — Structured URL parse result `{ atsPlatform, tenantOrOrg, jobId, jobKey }`.
- `urlParser.ts:detectAtsPlatformFromHostname(hostname: string): AtsPlatform` — Matches all ten built-in ATS platforms via `BUILTIN_ATS_PORTALS` plus regional Rippling ATS hosts (`ats.<region>.rippling.com`), returning `"custom"` for unrecognized or non-ATS hosts (such as `app.rippling.com`).
- `urlParser.ts:detectAtsPlatformFromUrl(rawUrl: string): AtsPlatform` — Safely parses `rawUrl` without throwing, detects `?gh_jid=<digits>` on custom career domains as `"greenhouse"`, and delegates hostname matching to `detectAtsPlatformFromHostname`.
- `urlParser.ts:formatAtsJobKey(platform: AtsPlatform, scope: string, jobId: string): string` — Formats canonical `jobKey` strings (`greenhouse:<jobId>`, `lever:<org>/<jobId>`, `ashby:<org>/<jobId>`, `workday:<tenant>/<jobId>`, `icims:<tenant>/<jobId>`, `smartrecruiters:<org>/<jobId>`, `bamboohr:<tenant>/<jobId>`, `taleo:<tenant>/<jobId>`, `rippling:<org>/<jobId>`, `workable:<org>/<jobId>` or `workable:<viewId>`).
- `urlParser.ts:parseAtsUrl(rawUrl: string): ParsedAtsUrl` — Extracts `{ atsPlatform, tenantOrOrg, jobId, jobKey }` for any valid URL across all ten built-in platforms; returns `{ atsPlatform: "custom", tenantOrOrg: "", jobId: "", jobKey: "" }` for invalid or custom URLs without throwing.

Re-exported via barrel `index.ts`.

## Invariants

- **Zero DOM Dependencies:** `urlParser.ts` never imports `Document`, `Element`, `src/core/engine/adapters/*`, or `src/core/engine/adapters/jdExtractor.ts`, keeping `dist/background.js`, `sidepanel.html`, and `dashboard.html` lightweight and DOM-free.
- **Single Source of Truth:** All ten built-in ATS platforms share one hostname matcher and one `jobKey` formatter across adapters, history deduplication, and the tab queue engine.
- **Never Throws:** Invalid or empty URL strings always fall back to `"custom"` and empty fields.

## Side Effects

None. All exported functions are pure and deterministic.

## Verification

```bash
bun test tests/unit/atsUrlParser.test.ts
```
