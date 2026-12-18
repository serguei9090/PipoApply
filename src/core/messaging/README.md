# `src/core/messaging`

## Overview

Runtime-validated Chrome extension message protocol connecting the background service worker, side panel, dashboard, and content scripts. Every message type is defined as a Zod schema and unified into a single discriminated union.

See also [../README.md](../README.md), [../queue/README.md](../queue/README.md), [../../features/queue/README.md](../../features/queue/README.md), and [../../entrypoints/README.md](../../entrypoints/README.md).

## Interface

All exports reside in `protocol.ts`:

- **Frame Scanning & Filling**
  - `protocol.ts:ScanFrameMessageSchema` / `ScanFrameMessage` (`SCAN_FRAME`)
  - `protocol.ts:ScanResultMessageSchema` / `ScanResultMessage` (`SCAN_RESULT`) — includes optional `editedFieldId`, `canUndo`, and `undoableFieldCount`
  - `protocol.ts:FillFrameMessageSchema` / `FillFrameMessage` (`FILL_FRAME`)
  - `protocol.ts:FillProgressMessageSchema` / `FillProgressMessage` (`FILL_PROGRESS`)
  - `protocol.ts:FillCompletionStatusSchema` / `FillCompletionStatus`
  - `protocol.ts:TruncatedFieldSchema` / `TruncatedField`
  - `protocol.ts:FillCompleteMessageSchema` / `FillCompleteMessage` (`FILL_COMPLETE`) — includes optional `canUndo` and `undoableFieldCount`
  - `protocol.ts:CancelFillMessageSchema` / `CancelFillMessage` (`CANCEL_FILL`)
  - `protocol.ts:UndoLastFillMessageSchema` / `UndoLastFillMessage` (`UNDO_LAST_FILL`)
  - `protocol.ts:OpenDashboardMessageSchema` / `OpenDashboardMessage` (`OPEN_DASHBOARD`)
  - `protocol.ts:FocusFieldMessageSchema` / `FocusFieldMessage` (`FOCUS_FIELD`)
  - `protocol.ts:FillSingleFieldMessageSchema` / `FillSingleFieldMessage` (`FILL_SINGLE_FIELD`)
  - `protocol.ts:ReadFieldValueMessageSchema` / `ReadFieldValueMessage` (`READ_FIELD_VALUE`)
  - `protocol.ts:ConfirmFieldReviewMessageSchema` / `ConfirmFieldReviewMessage` (`CONFIRM_FIELD_REVIEW`)
  - `protocol.ts:AggregatorRefreshMessageSchema` / `AggregatorRefreshMessage` (`AGGREGATOR_REFRESH`)
  - `protocol.ts:ShowStatusNoticeMessageSchema` / `ShowStatusNoticeMessage` (`SHOW_STATUS_NOTICE`)
- **Resume & Data Persistence**
  - `protocol.ts:GetResumeFileMessageSchema` / `GetResumeFileMessage` (`GET_RESUME_FILE`) — includes `kind` (`"resume" | "cover_letter"`, default `"resume"`)
  - `protocol.ts:ResumeFileResponseSchema` / `ResumeFileResponse` (`RESUME_FILE_RESPONSE`)
  - `protocol.ts:SaveDictionaryEntryMessageSchema` / `SaveDictionaryEntryMessage` (`SAVE_DICTIONARY_ENTRY`)
  - `protocol.ts:DictionaryBatchItemSchema` / `DictionaryBatchItem`, `protocol.ts:SaveDictionaryBatchMessageSchema` / `SaveDictionaryBatchMessage` (`SAVE_DICTIONARY_BATCH`)
  - `protocol.ts:DictionaryBatchUndoItemSchema` / `DictionaryBatchUndoItem`, `protocol.ts:UndoDictionaryBatchMessageSchema` / `UndoDictionaryBatchMessage` (`UNDO_DICTIONARY_BATCH`)
  - `protocol.ts:LogApplicationMessageSchema` / `LogApplicationMessage` (`LOG_APPLICATION`)
  - `protocol.ts:UpdateApplicationStatusMessageSchema` / `UpdateApplicationStatusMessage` (`UPDATE_APPLICATION_STATUS`)
  - `protocol.ts:RegisterCustomOriginScriptMessageSchema` / `RegisterCustomOriginScriptMessage` (`REGISTER_CUSTOM_ORIGIN_SCRIPT`)
  - `protocol.ts:UnregisterCustomOriginScriptMessageSchema` / `UnregisterCustomOriginScriptMessage` (`UNREGISTER_CUSTOM_ORIGIN_SCRIPT`)
- **AI Operations**
  - `protocol.ts:AskAiDraftMessageSchema` / `AskAiDraftMessage` (`ASK_AI_DRAFT`)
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
  - `protocol.ts:QueueRetryItemMessageSchema` / `QueueRetryItemMessage` (`QUEUE_RETRY_ITEM`)
  - `protocol.ts:QueueSkipItemMessageSchema` / `QueueSkipItemMessage` (`QUEUE_SKIP_ITEM`)
  - `protocol.ts:QueueMarkSubmittedMessageSchema` / `QueueMarkSubmittedMessage` (`QUEUE_MARK_SUBMITTED`)
  - `protocol.ts:QueueGetStateMessageSchema` (`QUEUE_GET_STATE`)
- **Discriminated Union**
  - `protocol.ts:PipoMessageSchema` / `PipoMessage` — Union of all 36 message schemas discriminated on `type`.

## Invariants

- Every message has a unique string literal `type` discriminator registered in `PipoMessageSchema`.
- Shared domain enums and sub-schemas (`DetectedFieldSchema`, `FieldFillOutcomeSchema`, `FrameScanSummarySchema`, `AtsPlatformSchema`, `ApplicationStatusSchema`, `DictionaryFieldTypeSchema`, `AiProviderIdSchema`) are imported directly from `../schema` to prevent contract drift.

## Side Effects

None. Pure Zod schema and TypeScript type definitions.

## Verification

```bash
bun test
```
