# `src/core/engine/adapters`

## Overview

Platform-specific ATS (Applicant Tracking System) adapters that detect the active ATS, extract job metadata (`company`, `role`, `jobKey`, `jobDescription`), resolve DOM form fields to canonical profile keys, and identify custom React Select / listbox widgets.

## Interface

- **Shared Contracts & Utilities (`types.ts`, `jdExtractor.ts`, & `adapterUtils.ts`)**
  - `types.ts:CanonicalFieldKey` — Union of 52 canonical field identifiers (personal info including street address, pronouns, and phone country code; links; work authorization including separate `authorizedWithoutSponsorship`; application defaults; full experience/education sub-fields including `profileSummary`; `skills`; EEO including separate `hispanicLatino`; and `resumeFile`).
  - `types.ts:DateSegment` (`"month" | "day" | "year"`), `MAX_JOB_DESCRIPTION_CHARS`, `PageMetadata` (`{ company, role, jobKey, jobDescription }`), `FieldIdentity` (subset of `DetectedField` plus optional `automationId` and `isOpenEnded`), `CanonicalFieldContract`, `CANONICAL_FIELD_CONTRACTS` (exhaustive compiler-checked map of allowed `FieldKind`s, open-ended eligibility, and non-applicant modifier rejection per `CanonicalFieldKey`), `AtsAdapter` (with optional `resolveRepeaterIndex`, `resolveDateSegment`, `getCanonicalAliases`, `isReactSelect`), `CANONICAL_ALIASES`.
  - `jdExtractor.ts:normalizeJobDescriptionText`, `extractCleanElementText`, `extractJobDescriptionBySelectors` (re-exported via `../index.ts`), plus module-local `SelectorExtractionOptions`.
  - `adapterUtils.ts:NON_US_COUNTRY_RE`, `hasExplicitNonUsCountryMention`, `fieldExplicitlyMentionsUS`, `hasNonApplicantModifier`, `isLegalOrConsentCheckboxField`, `validateCanonicalKeyForField`, `formatTenantName` (with `FormatTenantNameOptions`), `slugifyCompany`, `BASE_ATS_FIELD_MAP`, `FileFieldCategory`, `FilePayloadDescriptor`, `ClassifyFileFieldOptions`, `PDF_DOCUMENT_PROBE`, `isFileAcceptCompatible`, `collectFileAncestorTokens`, `classifyFileField`, `selectFileUploadTargetField`, `isCoverLetterFileField`, `isCoverLetterTextField`, `resolveMappedCanonicalKey` (with `ResolveMappedCanonicalKeyOptions`), `getDefaultCanonicalAliases`, `matchesAtsPlatform`, `extractPlatformMetadata` (with `ExtractPlatformMetadataOptions`), `resolveGenericDateSegment(field, element?)` — Pure, synchronous helpers shared across ATS adapters for centralized canonical field contract validation (control-kind, open-ended, non-applicant/salutation modifier, legal/consent checkbox guards, non-US work-authorization country checks, and shared combined-sponsorship / pure-sponsorship / visa-status work-authorization guards), explicit US work-authorization prompt detection, tenant/org formatting, company slugification, shared file-input classification (`classifyFileField` into `"resume" | "cover_letter" | "non_document" | "generic_document"` with `collectFileAncestorTokens` and `selectFileUploadTargetField`), HTML `accept` MIME/extension validation (`isFileAcceptCompatible` and `PDF_DOCUMENT_PROBE`), shared cover-letter file and text input detection (`isCoverLetterFileField`, `isCoverLetterTextField`), mapped canonical field resolution (with `file` delegation to `resolveGenericCanonicalKey` and non-document/cover-letter rejection), default canonical alias lookup, shared URL + deep-DOM platform matching, declarative secondary-ATS metadata extraction, and generic split date segment (`"year" | "month" | "day"`) inference from field labels, attributes, placeholders, and `<select>` option sets.
- **Generic Fallback Adapter (`generic.ts`)**
  - `generic.ts:COMBINED_AUTH_WITHOUT_SPONSORSHIP_RE`, `PURE_REQUIRE_SPONSORSHIP_RE`, `VISA_STATUS_LABEL_RE`, `VISA_STATUS_SPONSORSHIP_EXCLUDE_RE` — Shared work-authorization semantic regex patterns consumed by both `resolveGenericCanonicalKey` and `adapterUtils.ts:validateCanonicalKeyForField`.
  - `generic.ts:resolveGenericCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null` — Guarded regex heuristic matcher across label/aria/name/id/placeholder with `visaStatus` prioritized over boolean-choice-only `authorizedInUS` (US/unspecified-country scoped) and `requiresSponsorship` (US/unspecified-country scoped, excluding combined authorization-without-sponsorship prompts), dedicated `phoneCountryCode`, `pronouns`, and `streetAddress` rules, experience/education sub-field rules (`experienceLocation`, `experienceCurrent`, `experienceDescription`, `experienceStartDate`, `experienceEndDate`, `educationStartDate`, `educationEndDate`, `gpa`), contact/school modifier exclusions (including on `email`/`tel` fallbacks), separate `hispanicLatino` matching vs `raceEthnicity`, and `file` cover-letter exclusion returning `null` so `../humanFiller.ts` can route `coverLetterFile` separately.
  - `generic.ts:extractGenericMetadata(url: string, doc: Document): PageMetadata` — Extracts `role` from `h1` or `document.title`, `company` from `og:site_name` or hostname, and `jobDescription` via module-local `extractGenericJobDescription`.
  - `generic.ts:genericAdapter` — Catch-all `AtsAdapter` (`platform: "custom"`, `matches: () => true`).
- **Platform Adapters** (all delegate URL host matching and URL `jobKey` parsing to `../../ats/urlParser.ts`, keeping DOM-only fallbacks via `formatAtsJobKey`)
  - `greenhouse.ts:greenhouseAdapter` — Matches `greenhouse.io` URLs, `?gh_jid=<digits>` links, or Greenhouse DOM markers (`#application_form`, `#grnhse_app`); resolves `job_application[...]` names and Greenhouse IDs; detects React Select controls (`isReactSelect`); emits `greenhouse:<jobId>` job keys.
  - `lever.ts:leverAdapter` — Matches `lever.co` URLs or Lever DOM markers; resolves Lever `name` attributes (`urls[linkedin]`, `eeo[gender]`, `org`, etc.); emits `lever:<org>/<jobId>` job keys.
  - `ashby.ts:ashbyAdapter` — Matches `ashbyhq.com` URLs or `_systemfield_*` / Ashby DOM markers; resolves `_systemfield_*` IDs/names; emits `ashby:<org>/<jobId>` job keys.
  - `workday.ts:workdayAdapter`, `resolveWorkdayAutomationId`, `resolveWorkdayRepeaterIndex`, `resolveWorkdayDateSegment` — Matches `*.myworkdayjobs.com`, `*.myworkdaysite.com`, or Workday `data-automation-id` markers; normalizes repeater prefixes/indices, section-scoped sub-fields, and parent-context date segments (`dateSectionMonth`/`Day`/`Year-input`); excludes split `dateSection*` inputs from free-text `noticePeriod`; detects Workday dropdown/multiselect widgets (`isReactSelect`); emits `workday:<tenant>/<jobId>` job keys.
  - `icims.ts:icimsAdapter`, `smartrecruiters.ts:smartrecruitersAdapter`, `bamboohr.ts:bamboohrAdapter`, `taleo.ts:taleoAdapter`, `rippling.ts:ripplingAdapter`, `workable.ts:workableAdapter` — Additional built-in ATS adapters with shared URL detection/parsing, DOM fallback detection, field mapping, JD extraction, and canonical job keys.

## Invariants

- Every platform adapter falls back to `generic.ts:resolveGenericCanonicalKey` and `generic.ts:extractGenericMetadata` when platform-specific selectors or IDs do not match.
- `generic.ts:resolveGenericCanonicalKey` explicitly returns `null` for `file` inputs matching `cover letter` so resumes are never attached to cover-letter upload fields and `../humanFiller.ts` can attach `coverLetterFile` separately.
- All adapters are pure, synchronous readers of `(url, doc)` and `FieldIdentity` with no DOM mutation.

## Side Effects

None. All functions and adapter methods are read-only against the provided `Document` and URL strings.

## Verification

```bash
bun test
```
