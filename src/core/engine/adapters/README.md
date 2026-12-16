# `src/core/engine/adapters`

## Overview

Platform-specific ATS (Applicant Tracking System) adapters that detect the active ATS, extract job metadata (`company`, `role`, `jobKey`), resolve DOM form fields to canonical profile keys, and identify custom React Select / listbox widgets.

## Interface

- **Shared Contracts & JD Extraction (`types.ts`, `jdExtractor.ts`)**
  - `types.ts:MAX_JOB_DESCRIPTION_CHARS` — Maximum character length retained when extracting job description text.
  - `types.ts:CanonicalFieldKey` — Union of canonical field identifiers (personal info, links, work authorization, application defaults, experience/education, EEO, and `resumeFile`).
  - `types.ts:PageMetadata` — `{ company: string; role: string; jobKey: string }`.
  - `types.ts:FieldIdentity` — Subset of `DetectedField` (`name`, `id`, `label`, `normalizedLabel`, `ariaLabel`, `placeholder`, `kind`) used for key resolution.
  - `types.ts:AtsAdapter` — Adapter interface with `platform`, `matches(url, doc)`, `extractMetadata(url, doc)`, `resolveCanonicalKey(field)`, optional `getCanonicalAliases(key)`, and optional `isReactSelect(el)`.
  - `types.ts:CANONICAL_ALIASES` — `Record<CanonicalFieldKey, string[]>` mapping each canonical key to normalized label aliases.
  - `jdExtractor.ts:SelectorExtractionOptions`, `normalizeJobDescriptionText`, `extractCleanElementText`, `extractJobDescriptionBySelectors` — Shared DOM job-description extraction and whitespace normalization helpers.
- **Generic Fallback Adapter (`generic.ts`)**
  - `generic.ts:resolveGenericCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null` — Regex heuristic matcher across label/aria/name/id/placeholder with `file` cover-letter exclusion and `email`/`tel` input-type fallbacks.
  - `generic.ts:extractGenericMetadata(url: string, doc: Document): PageMetadata` — Extracts `role` from `h1` or `document.title` and `company` from `og:site_name` or hostname.
  - `generic.ts:extractGenericJobDescription(doc: Document): string` — Generic fallback job description extractor.
  - `generic.ts:genericAdapter` — Catch-all `AtsAdapter` (`platform: "custom"`, `matches: () => true`).
- **Platform Adapters**
  - `greenhouse.ts:greenhouseAdapter` — Matches `greenhouse.io` URLs or Greenhouse DOM markers (`#application_form`, `#grnhse_app`); resolves `job_application[...]` names and Greenhouse IDs; detects React Select controls (`isReactSelect`); emits `greenhouse:<jobId>` job keys.
  - `lever.ts:leverAdapter` — Matches `lever.co` URLs or Lever DOM markers; resolves Lever `name` attributes (`urls[linkedin]`, `eeo[gender]`, `org`, etc.); emits `lever:<jobId>` job keys.
  - `ashby.ts:ashbyAdapter` — Matches `ashbyhq.com` URLs or `_systemfield_*` / Ashby DOM markers; resolves `_systemfield_*` IDs/names; emits `ashby:<jobId>` job keys.
  - `workday.ts:workdayAdapter`, `workday.ts:resolveWorkdayAutomationId(automationId: string): CanonicalFieldKey | null`, `workday.ts:resolveWorkdayRepeaterIndex` — Matches `*.myworkdayjobs.com` or Workday `data-automation-id` markers; normalizes repeater prefixes and section-prefixed automation IDs; detects Workday dropdown/multiselect widgets (`isReactSelect`); emits `workday:<tenant>/<jobId>` job keys.
  - `bamboohr.ts:bamboohrAdapter` — Matches BambooHR ATS URLs/DOM markers and resolves BambooHR field identities.
  - `icims.ts:icimsAdapter` — Matches iCIMS ATS URLs/DOM markers and resolves iCIMS field identities.
  - `rippling.ts:ripplingAdapter` — Matches Rippling ATS URLs/DOM markers and resolves Rippling field identities.
  - `smartrecruiters.ts:smartrecruitersAdapter` — Matches SmartRecruiters ATS URLs/DOM markers and resolves SmartRecruiters field identities.
  - `taleo.ts:taleoAdapter` — Matches Taleo ATS URLs/DOM markers and resolves Taleo field identities.
  - `workable.ts:workableAdapter` — Matches Workable ATS URLs/DOM markers and resolves Workable field identities.

## Invariants

- Every platform adapter falls back to `generic.ts:resolveGenericCanonicalKey` and `generic.ts:extractGenericMetadata` when platform-specific selectors or IDs do not match.
- `generic.ts:resolveGenericCanonicalKey` explicitly returns `null` for `file` inputs matching `cover letter` so resumes are never attached to cover-letter upload fields.
- All adapters are pure, synchronous readers of `(url, doc)` and `FieldIdentity` with no DOM mutation.

## Side Effects

None. All functions and adapter methods are read-only against the provided `Document` and URL strings.

## Verification

```bash
bun test
```
