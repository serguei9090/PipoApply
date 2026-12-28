# `src/core/schema`

## Overview

Single source of truth for all PipoApply domain data contracts, Zod runtime validation schemas, default values, and inferred TypeScript types. All persisted root stores share `SCHEMA_VERSION = 2`.

## Interface

Barrel re-exports in `index.ts` expose all schemas and types from seven domain modules:

- **Job Aggregator (`aggregatorSchema.ts`)**
  - `aggregatorSchema.ts:isSafeHttpUrl` — Returns `true` only when a trimmed string parses as a valid `URL` with an `http:` or `https:` protocol
  - `aggregatorSchema.ts:WatchlistPlatformSchema` / `WatchlistPlatform`, `JobSourceIdSchema` / `JobSourceId`, `PublicJobSourceIdSchema` / `PublicJobSourceId`, `VALID_ADZUNA_COUNTRY_CODES` / `AdzunaCountryCode` / `VALID_ADZUNA_COUNTRY_CODE_SET`, `WATCHLIST_SLUG_REGEX`, `normalizeAdzunaCountryCode`, `WatchlistCompanySchema` / `WatchlistCompany`, `SavedSearchProfileSchema` / `SavedSearchProfile`, `AggregatorApiKeysSchema` / `AggregatorApiKeys`, `DEFAULT_PUBLIC_JOB_SOURCES`, `MAX_JOB_DESCRIPTION_LENGTH`, `AggregatorConfigSchema` / `AggregatorConfig`, `DiscoveredJobSchema` / `DiscoveredJob` (enforcing `http:`/`https:` job URLs via `isSafeHttpUrl`), `SourceFetchMetaSchema` / `SourceFetchMeta`, `AggregatorCacheSchema` / `AggregatorCache`, `DEFAULT_AGGREGATOR_CONFIG`, `DEFAULT_AGGREGATOR_CACHE`
- **Candidate Profile (`profileSchema.ts`)**
  - `profileSchema.ts:SCHEMA_VERSION` (`2`)
  - `profileSchema.ts:validateProfileEmail` / `validateProfileUrl` — Shared format validators accepting empty strings and validating non-empty emails and `http://`/`https://` URLs with plain user-facing error messages
  - `profileSchema.ts:ProfileEmailSchema` / `ProfileUrlSchema` — Zod string schemas defaulting to `""` and validating non-empty values via `validateProfileEmail` / `validateProfileUrl`
  - `profileSchema.ts:PersonalInfoSchema` / `PersonalInfo`
  - `profileSchema.ts:WorkAuthorizationSchema` / `WorkAuthorization`
  - `profileSchema.ts:ExperienceEntrySchema` / `ExperienceEntry`
  - `profileSchema.ts:EducationEntrySchema` / `EducationEntry`
  - `profileSchema.ts:EeoInfoSchema` / `EeoInfo`
  - `profileSchema.ts:ApplicationDefaultsSchema` / `ApplicationDefaults`
  - `profileSchema.ts:ResumeVariantSchema` / `ResumeVariant`
  - `profileSchema.ts:CandidateProfileSchema` / `CandidateProfile`
- **Answer Dictionary (`dictionarySchema.ts`)**
  - `dictionarySchema.ts:DictionaryFieldTypeSchema` / `DictionaryFieldType`
  - `dictionarySchema.ts:DictionaryEntrySchema` / `DictionaryEntry`
  - `dictionarySchema.ts:DictionaryStoreSchema` / `DictionaryStore`
- **DOM Fields & Frame Scans (`fieldSchema.ts`)**
  - `fieldSchema.ts:FieldKindSchema` / `FieldKind`
  - `fieldSchema.ts:FillSourceSchema` / `FillSource`
  - `fieldSchema.ts:MatchTierSchema` / `MatchTier`
  - `fieldSchema.ts:ReviewStatusSchema` / `ReviewStatus`
  - `fieldSchema.ts:AttentionReasonSchema` / `AttentionReason`
  - `fieldSchema.ts:GateSeveritySchema` / `GateSeverity`
  - `fieldSchema.ts:FileCategorySchema` / `FileCategory`
  - `fieldSchema.ts:DetectedFieldSchema` / `DetectedField`
  - `fieldSchema.ts:FieldFillOutcomeSchema`
  - `fieldSchema.ts:FrameScanSummarySchema` / `FrameScanSummary`
- **Application History (`historySchema.ts`)**
  - `historySchema.ts:AtsPlatformSchema` / `AtsPlatform` (all built-in ATS platforms defined in [`src/core/permissions/originRegistry.json`](../permissions/originRegistry.json) plus `"custom"`)
  - `historySchema.ts:ApplicationStatusSchema` / `ApplicationStatus`
  - `historySchema.ts:ApplicationHistoryEntrySchema` / `ApplicationHistoryEntry`
  - `historySchema.ts:HistoryStoreSchema` / `HistoryStore`
- **Tab Queue (`queueSchema.ts`)**
  - `queueSchema.ts:QueueItemStatusSchema` / `QueueItemStatus`
  - `queueSchema.ts:NeedsUserCheckKindSchema` / `NeedsUserCheckKind`
  - `queueSchema.ts:QueueItemSchema` / `QueueItem`
  - `queueSchema.ts:QueueStateSchema` / `QueueState`
- **Extension Settings (`settingsSchema.ts`)**
  - `settingsSchema.ts:ThemeModeSchema` / `ThemeMode`
  - `settingsSchema.ts:OverlayCornerSchema` / `OverlayCorner`
  - `settingsSchema.ts:AiProviderIdSchema` / `AiProviderId`
  - `settingsSchema.ts:AutofillCategoryKeySchema` / `AutofillCategoriesSchema` / `AutofillCategories` / `AutofillCategoryKey` / `DEFAULT_AUTOFILL_CATEGORIES`
  - `settingsSchema.ts:EndpointUrlSchema` — Validates stored AI endpoint strings as either empty or valid `http://`/`https://` URLs
  - `settingsSchema.ts:ExtensionSettingsSchema` / `ExtensionSettings`

## Invariants

- All five root store schemas (`CandidateProfileSchema`, `DictionaryStoreSchema`, `HistoryStoreSchema`, `QueueStateSchema`, `ExtensionSettingsSchema`) pin `schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION)` and can be parsed from `{}` to produce valid empty defaults.
- All inferred TypeScript types are derived directly via `z.infer<typeof ...>` to guarantee compile-time and runtime parity.

## Side Effects

None. Pure Zod schema and TypeScript type definitions.

## Verification

```bash
bun test
```
