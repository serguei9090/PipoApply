# `src/core/messaging`

## Overview

Runtime-validated Chrome extension message protocol connecting the background service worker, side panel, dashboard, and content scripts, paired with pure DOM-free scan, gate, and review helpers (`scanHelpers.ts`) shared across entrypoints and queue orchestration. Every message type is defined as a Zod schema in `protocol.ts` and unified into a single discriminated union.

See also [../README.md](../README.md), [../queue/README.md](../queue/README.md), [../../features/queue/README.md](../../features/queue/README.md), and [../../entrypoints/README.md](../../entrypoints/README.md).

## Interface

Message schemas and inferred types reside in `protocol.ts`, and pure scan/gate/review helpers reside in `scanHelpers.ts`:

- **Frame Scanning & Filling**
  - `protocol.ts:ScanFrameMessageSchema` / `ScanFrameMessage` (`SCAN_FRAME`)
  - `protocol.ts:ScanResultMessageSchema` / `ScanResultMessage` (`SCAN_RESULT`) — includes optional `topFrameGate`, `editedFieldId`, `canUndo`, and `undoableFieldCount`
  - `protocol.ts:FillFrameMessageSchema` / `FillFrameMessage` (`FILL_FRAME`) — includes `replaceDocuments` (default `false`) for explicit unmounted attachment chip replacement and optional `enabledCategories` per-run category overrides
  - `protocol.ts:FillProgressMessageSchema` / `FillProgressMessage` (`FILL_PROGRESS`) — includes optional `tabId` and `frameId` for active-tab and frame-scoped progress tracking
  - `protocol.ts:FillCompletionStatusSchema` / `FillCompletionStatus`
  - `protocol.ts:TruncatedFieldSchema`
  - `protocol.ts:FillCompleteMessageSchema` / `FillCompleteMessage` (`FILL_COMPLETE`) — includes gate flags (`hasCaptcha`, `hasLoginWall`, `blockedByGate`, defaulting to `false`) and optional `gateOverridden`, `canUndo`, and `undoableFieldCount`
  - `protocol.ts:CancelFillMessageSchema` / `CancelFillMessage` (`CANCEL_FILL`)
  - `protocol.ts:UndoLastFillMessageSchema` / `UndoLastFillMessage` (`UNDO_LAST_FILL`)
  - `protocol.ts:ProfileStrengthSectionIdSchema` — Enum schema for `ProfileStrengthSectionId` (`"contact" | "resume" | "workAuthorization" | "experienceEducation" | "linksDefaults"`)
  - `protocol.ts:OpenDashboardMessageSchema` / `OpenDashboardMessage` (`OPEN_DASHBOARD`) — accepts optional `section` and optional `sectionId` (`ProfileStrengthSectionIdSchema`) for Dashboard tab reuse and `#profile?focus=<sectionId>` deep-linking
  - `protocol.ts:FocusFieldMessageSchema` / `FocusFieldMessage` (`FOCUS_FIELD`)
  - `protocol.ts:FillSingleFieldMessageSchema` / `FillSingleFieldMessage` (`FILL_SINGLE_FIELD`) — includes optional `truncated` and `attentionReason` metadata for single-field truncation propagation
  - `protocol.ts:ReadFieldValueMessageSchema` / `ReadFieldValueMessage` (`READ_FIELD_VALUE`)
  - `protocol.ts:ConfirmFieldReviewMessageSchema` / `ConfirmFieldReviewMessage` (`CONFIRM_FIELD_REVIEW`)
  - `protocol.ts:AggregatorRefreshMessageSchema` (`AGGREGATOR_REFRESH`)
  - `protocol.ts:AggregatorRescoreMessageSchema` (`AGGREGATOR_RESCORE`)
  - `protocol.ts:ShowStatusNoticeMessageSchema` (`SHOW_STATUS_NOTICE`)
  - `protocol.ts:SyncTabGateStateMessageSchema` / `SyncTabGateStateMessage` (`SYNC_TAB_GATE_STATE`) — includes optional `frameId` and `topFrameGate` for authoritative Side Panel gate synchronization
  - `protocol.ts:SyncElectedFrameMessageSchema` / `SyncElectedFrameMessage` (`SYNC_ELECTED_FRAME`) — background-authoritative elected-frame broadcast carrying `tabId`, merged `FrameScanSummary`, optional `topFrameGate`, optional `editedFieldId`, and optional undo metadata (`canUndo`, `undoableFieldCount`)
  - `protocol.ts:GetTabCategoryOverridesMessageSchema` (`GET_TAB_CATEGORY_OVERRIDES`)
  - `protocol.ts:SetTabCategoryOverridesMessageSchema` (`SET_TAB_CATEGORY_OVERRIDES`)
  - `protocol.ts:SyncTabCategoryOverridesMessageSchema` / `SyncTabCategoryOverridesMessage` (`SYNC_TAB_CATEGORY_OVERRIDES`)
  - `protocol.ts:RouteChangedMessageSchema` / `RouteChangedMessage` (`ROUTE_CHANGED`) — includes optional `isSameApplication` boolean computed from top-frame navigation URLs for same-application vs cross-job route reset coordination across top-level and child iframes
- **Resume & Data Persistence**
  - `protocol.ts:GetResumeFileMessageSchema` / `GetResumeFileMessage` (`GET_RESUME_FILE`) — includes `kind` (`"resume" | "cover_letter"`, default `"resume"`)
  - `protocol.ts:ResumeFileResponseSchema` / `ResumeFileResponse` (`RESUME_FILE_RESPONSE`)
  - `protocol.ts:AttachVaultResumeMessageSchema` / `AttachVaultResumeMessage` (`ATTACH_VAULT_RESUME`) — loads the active or specified vault file once in the background worker and forwards a hydrated `ATTACH_GENERATED_FILE` message directly to the elected content script frame
  - `protocol.ts:SaveDictionaryEntryMessageSchema` / `SaveDictionaryEntryMessage` (`SAVE_DICTIONARY_ENTRY`)
  - `protocol.ts:DictionaryBatchItemSchema` / `DictionaryBatchItem`, `protocol.ts:SaveDictionaryBatchMessageSchema` / `SaveDictionaryBatchMessage` (`SAVE_DICTIONARY_BATCH`)
  - `protocol.ts:DictionaryBatchUndoItemSchema` / `DictionaryBatchUndoItem`, `protocol.ts:UndoDictionaryBatchMessageSchema` / `UndoDictionaryBatchMessage` (`UNDO_DICTIONARY_BATCH`)
  - `protocol.ts:LogApplicationMessageSchema` / `LogApplicationMessage` (`LOG_APPLICATION`) — includes optional `tabId`, `jobDescription`, and `matchScore`
  - `protocol.ts:UpdateApplicationStatusMessageSchema` / `UpdateApplicationStatusMessage` (`UPDATE_APPLICATION_STATUS`) — includes optional `tabId`
  - `protocol.ts:RegisterCustomOriginScriptMessageSchema` (`REGISTER_CUSTOM_ORIGIN_SCRIPT`)
  - `protocol.ts:UnregisterCustomOriginScriptMessageSchema` (`UNREGISTER_CUSTOM_ORIGIN_SCRIPT`)
- **AI Operations**
  - `protocol.ts:AskAiDraftMessageSchema` / `AskAiDraftMessage` (`ASK_AI_DRAFT`)
  - `protocol.ts:CoverLetterToneSchema`
  - `protocol.ts:AskAiCoverLetterMessageSchema` / `AskAiCoverLetterMessage` (`ASK_AI_COVER_LETTER`)
  - `protocol.ts:AttachGeneratedFileMessageSchema` / `AttachGeneratedFileMessage` (`ATTACH_GENERATED_FILE`)
  - `protocol.ts:TestAiConnectionMessageSchema` / `TestAiConnectionMessage` (`TEST_AI_CONNECTION`)
  - `protocol.ts:ParseResumeAiMessageSchema` / `ParseResumeAiMessage` (`PARSE_RESUME_AI`)
- **Tab Queue**
  - `protocol.ts:QueueUrlInputSchema`
  - `protocol.ts:QueueAddUrlsMessageSchema` (`QUEUE_ADD_URLS`)
  - `protocol.ts:QueueStartMessageSchema` (`QUEUE_START`)
  - `protocol.ts:QueuePauseMessageSchema` (`QUEUE_PAUSE`)
  - `protocol.ts:QueueResumeMessageSchema` (`QUEUE_RESUME`)
  - `protocol.ts:QueueClearMessageSchema` (`QUEUE_CLEAR`)
  - `protocol.ts:QueueRemoveItemMessageSchema` (`QUEUE_REMOVE_ITEM`)
  - `protocol.ts:QueueRetryItemMessageSchema` (`QUEUE_RETRY_ITEM`)
  - `protocol.ts:QueueSkipItemMessageSchema` (`QUEUE_SKIP_ITEM`)
  - `protocol.ts:QueueMarkSubmittedMessageSchema` (`QUEUE_MARK_SUBMITTED`)
  - `protocol.ts:QueueOpenItemTabMessageSchema` (`QUEUE_OPEN_ITEM_TAB`)
  - `protocol.ts:QueueGetStateMessageSchema` (`QUEUE_GET_STATE`)
- **Discriminated Union**
  - `protocol.ts:PipoMessageSchema` / `PipoMessage` — Union of all 38 message schemas discriminated on `type`.
- **Scan, Gate & Review Helpers (`scanHelpers.ts`)**
  - `scanHelpers.ts:GENERIC_SCAN_TITLES` — Canonical 9-entry set of generic ATS/page titles ignored during metadata merging.
  - `scanHelpers.ts:isGenericScanTitle` — Normalizes (`trim().toLowerCase()`) and checks whether a company or role string is generic.
  - `scanHelpers.ts:GateSeverityInput` — Structural gate-flag input accepted by gate severity helpers (`FrameScanSummary`, `GateAlertBannerProps`, or nullish).
  - `scanHelpers.ts:GateState` — Canonical gate state shape (`hasCaptcha`, `hasLoginWall`, `gateSeverity`, `gateReasons`).
  - `scanHelpers.ts:resolveEffectiveGateSeverity` — Resolves `"blocking" | "advisory" | "none"` from gate severity and CAPTCHA/login-wall flags.
  - `scanHelpers.ts:isBlockingGate` — Convenience predicate (`resolveEffectiveGateSeverity(gate) === "blocking"`).
  - `scanHelpers.ts:mergeGateStates` — Merges two partial `GateState` values (OR-ing blocking flags, taking the higher `gateSeverity`, and deduplicating `gateReasons`).
  - `scanHelpers.ts:stripUrlHash` — Strips the `#hash` fragment from a URL for hash-only navigation detection across background and content scripts.
  - `scanHelpers.ts:getFillCompleteReviewLabels` — Extracts review-needed field labels from `FillCompleteMessage` via `getAttentionSummary` when `summary.fields` is non-empty (excluding `attentionReason === "truncated"`), with `outcomes` fallback (excluding `truncated: true` or `attentionReason === "truncated"`) otherwise.
  - `scanHelpers.ts:getFillCompleteManualFailureLabels` — Extracts optional manual-failure field labels from `FillCompleteMessage` via `getAttentionSummary(message.summary.fields).manualFailureFields` (or `outcomes` where `status === "needs_manual"` fallback), excluding fields already present in `message.missingFields` by `fieldId` or `selector`.

## Invariants

- Every message has a unique string literal `type` discriminator registered in `PipoMessageSchema`.
- Shared domain enums and sub-schemas (`DetectedFieldSchema`, `FieldFillOutcomeSchema`, `FrameScanSummarySchema`, `AtsPlatformSchema`, `ApplicationStatusSchema`, `DictionaryFieldTypeSchema`, `AiProviderIdSchema`) are imported directly from `../schema` to prevent contract drift.
- `protocol.ts` remains restricted to pure Zod schemas and TypeScript type definitions; runtime scan, gate, and review helper logic lives in `scanHelpers.ts` with zero DOM dependencies.

## Side Effects

None. `protocol.ts` contains pure Zod schema and TypeScript type definitions, and `scanHelpers.ts` contains pure, side-effect-free helper functions.

## Verification

```bash
bun test
```
