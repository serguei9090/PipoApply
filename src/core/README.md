# `src/core`

## Overview

Core domain layer for the PipoApply Chrome extension. Contains all runtime-agnostic business logic: Zod data contracts, local-first storage, typed extension messaging, deterministic ATS DOM scanning and form filling, sequential tab-queue orchestration, and BYOK AI integration.

### Submodules

| Submodule | Responsibility |
| :--- | :--- |
| [./schema/README.md](./schema/README.md) | Zod schemas, defaults, `SCHEMA_VERSION`, and inferred TypeScript types for profiles, dictionaries, fields, history, queue state, settings, and job aggregator config/cache (`schema/aggregatorSchema.ts`). |
| [./storage/README.md](./storage/README.md) | Versioned `chrome.storage.local` wrapper (`localStore`), IndexedDB binary resume vault with base64 chunking (`blobVault`), and secret-stripped JSON backup/restore (`backupJson`). |
| [./messaging/README.md](./messaging/README.md) | Discriminated-union Zod message protocol (`PipoMessageSchema`) and pure scan/gate/review helpers (`messaging/scanHelpers.ts`) for background, side panel, dashboard, and content script IPC. |
| [./engine/README.md](./engine/README.md) | ATS DOM distillation, 3-tier dictionary matching, framework-safe form & combobox filling, wizard step mutation watching, confirmation detection, and [ATS adapters](./engine/adapters/README.md). |
| [./queue/README.md](./queue/README.md) | MV3-resilient sequential tab-queue engine and single-writer background orchestrator using Chrome Tab Groups, randomized `chrome.alarms` cooldowns, per-tab timeout alarms, and toolbar badge counters. |
| [./ai/README.md](./ai/README.md) | BYOK multi-provider LLM client (OpenAI-compatible & Anthropic), EEO-sanitized prompt builders, exponential backoff retries, and resilient JSON extraction. |
| [./ats/README.md](./ats/README.md) | Pure, DOM-free ten-platform ATS hostname detection, URL parsing, and canonical `jobKey` formatting backed by `BUILTIN_ATS_PORTALS`. |
| [./onboarding/README.md](./onboarding/README.md) | First-run `chrome.runtime.onInstalled` lifecycle handler (`handleExtensionInstalled`) opening the onboarding wizard on fresh installs. |
| [./permissions/README.md](./permissions/README.md) | Canonical built-in ATS, AI, and job-discovery origin registry (`permissions/originRegistry.json`, `permissions/originRegistry.ts`) and dynamic `chrome.scripting` registration for custom sites (`permissions/dynamicScripts.ts`). |
| [./profile/README.md](./profile/README.md) | Deterministic candidate profile completeness (`calculateProfileStrength`) and fill/gate readiness evaluation (`profile/fillReadiness.ts`). |
| [./ui/README.md](./ui/README.md) | Plain-language UI display helpers (`getAtsPlatformLabel`, `getFieldKindLabel`, `SUPPORTED_RESUME_FORMATS_TEXT`) and client-side file download (`triggerBlobDownload`). |

For end-to-end single-writer queue wiring across UI and background surfaces, see [../features/queue/README.md](../features/queue/README.md) and [../entrypoints/README.md](../entrypoints/README.md).

## Interface

Each submodule exposes a barrel `index.ts` (or dedicated entry module such as `messaging/protocol.ts`) re-exporting its public API:

- `schema/index.ts` — `SCHEMA_VERSION`, `CandidateProfileSchema`, `DictionaryStoreSchema`, `DetectedFieldSchema`, `FrameScanSummarySchema`, `HistoryStoreSchema`, `QueueStateSchema`, `ExtensionSettingsSchema`, `schema/aggregatorSchema.ts` (`AggregatorConfigSchema`, `AggregatorCacheSchema`, `DiscoveredJobSchema`, `AggregatorApiKeysSchema`, etc.), and all inferred types.
- `storage/index.ts` — `localStore`, `createLocalStore`, `createMemoryStorageBackend`, `migrateStorageValue`, `blobVault`, `createIndexedDbBlobVault`, `createMemoryBlobVault`, `encodeBytesToBase64Chunks`, `decodeBase64ChunksToBytes`, `exportBackupJson`, `importBackupJson`.
- `messaging/protocol.ts` & `messaging/scanHelpers.ts` — `PipoMessageSchema`, `PipoMessage`, and all 45 individual message schemas/types (including `QUEUE_REMOVE_ITEM`, `ROUTE_CHANGED`, `editedFieldId` on `SCAN_RESULT`, `fillRunId` on `FILL_COMPLETE`, `kind` on `GET_RESUME_FILE`, and `CONFIRM_FIELD_REVIEW`), plus pure scan/gate/review helpers (`GENERIC_SCAN_TITLES`, `isGenericScanTitle`, `GateSeverityInput`, `GateState`, `resolveEffectiveGateSeverity`, `isBlockingGate`, `mergeGateStates`, `stripUrlHash`, `getFillCompleteReviewLabels`, `getFillCompleteManualFailureLabels`).
- `engine/index.ts` — `normalizeLabel`, `distillDom`, `detectAdapter`, `detectCaptchaOrLoginWall`, `readComboboxValue`, `readFieldValue`, `readRadioGroupValue`, `matchDictionaryEntry`, `fillForm`, `fillCombobox`, `setNativeValue`, `attachPdfFromBase64`, `replaceOrAttachFile`, `createMutationWatcher`, `createStepContinuationController`, `detectConfirmation`, `getVisibleText`, `watchForConfirmation`, `WatchForConfirmationOptions`, `ConfirmationWatcherCleanup`, attention/highlight/undo/JD-scoring helpers, and all ATS adapters (`greenhouseAdapter`, `leverAdapter`, `ashbyAdapter`, `workdayAdapter`, `icimsAdapter`, `smartrecruitersAdapter`, `bamboohrAdapter`, `taleoAdapter`, `ripplingAdapter`, `workableAdapter`, `genericAdapter`). Module-local symbols (`StepChangeEvent`, `StepSnapshot`, `engine/comboboxFiller.ts` whole-word matchers, and `engine/domUtils.ts` visibility helpers) are imported directly from their defining modules.
- `queue/index.ts` — `createTabQueueEngine`, `createBackgroundQueueOrchestrator`, `computeCooldownMs`, `QUEUE_ALARM_NAME`, `QUEUE_TIMEOUT_ALARM_NAME`, `DEFAULT_TAB_TIMEOUT_MS`, `QUEUE_TAB_GROUP_TITLE`, `QUEUE_TAB_GROUP_COLOR`.
- `ai/index.ts` — `AI_PROVIDER_DEFAULTS`, `DEFAULT_AI_TIMEOUT_MS`, `chatCompletion`, `structuredCompletion`, `testConnection`, `fetchAvailableModels`, `resolveProviderConfig`, `withRetry`, `AiProviderError`, `buildResumeParseMessages`, `buildFieldDraftMessages`, `CoverLetterTone`, `CoverLetterParams`, `buildCoverLetterMessages`, `cleanAndParseJson`, `parseJsonWithSchema`.
- `ats/index.ts` — `ParsedAtsUrl`, `detectAtsPlatformFromHostname`, `detectAtsPlatformFromUrl`, `formatAtsJobKey`, `parseAtsUrl`.
- `onboarding/installHandler.ts` — `InstallHandlerDeps`, `handleExtensionInstalled`.
- `permissions/originRegistry.ts` & `permissions/dynamicScripts.ts` — `BUILTIN_ATS_PORTALS`, `REQUIRED_AI_ORIGINS`, `JOB_DISCOVERY_ORIGINS`, `JOB_DISCOVERY_ORIGIN_PATTERNS`, `MANIFEST_REQUIRED_HOST_PERMISSIONS`, `isBuiltinAtsHostname`, `isBuiltinAtsUrl`, `normalizeOriginPattern`, `isManifestDeclaredOrigin`, `filterCustomGrantedOrigins`, `buildDynamicScriptId`, `registerCustomOriginScript`, `unregisterCustomOriginScript`, `syncCustomOriginContentScripts`.
- `profile/profileStrength.ts` & `profile/fillReadiness.ts` — `ProfileStrengthSectionId`, `ProfileStrengthTargetSection`, `ProfileStrengthSection`, `ProfileStrengthResult`, `calculateProfileStrength`, `PROFILE_INCOMPLETE_NOTICE`, `GateReadinessInput`, `GateReadiness`, `FillReadinessInput`, `FillReadiness`, `getGateReadiness`, `evaluateFillReadiness`.
- `ui/index.ts` — `SUPPORTED_RESUME_FORMATS_TEXT`, `getAtsPlatformLabel`, `getFieldKindLabel`, and `ui/downloadBlob.ts:triggerBlobDownload`.

## Invariants

- **Single Schema Authority:** All persistence, IPC messages, engine outputs, and AI structured responses validate against Zod schemas rooted in `src/core/schema` (`SCHEMA_VERSION = 2`).
- **Privacy & Safety Boundaries:** `src/core/ai` never sends `profile.eeo` to LLMs; `src/core/storage` strips `settings.apiKeys`, `settings.endpoints`, and `aggregatorConfig` credentials (`adzunaAppId`, `adzunaAppKey`, `jsearchApiKey`) from portable backups; `src/core/engine` never auto-submits forms or steals OS window focus.
- **Testability via Dependency Injection:** Storage backends (`StorageBackend`), IndexedDB factories, Chrome APIs (`QueueChromeApi`), clocks/RNGs, and `fetchFn` are all injectable so `src/core` runs cleanly in `bun test` without a live Chrome runtime.

## Side Effects

- **DOM & Observers:** `src/core/engine` mutates form inputs, attaches files, dispatches synthetic events, and registers `MutationObserver` / `setTimeout` handles.
- **Browser Storage & APIs:** `src/core/storage` reads/writes `chrome.storage.local` and IndexedDB (`pipoapply-vault`); `src/core/queue` manages `chrome.tabs`, `chrome.tabGroups`, `chrome.alarms`, and `chrome.action` badges.
- **Network:** `src/core/ai` performs outbound `fetch` requests to user-configured LLM endpoints.

## Verification

```bash
bun test
```
