# `src/core/messaging`

## Overview

Runtime-validated Chrome extension message protocol connecting the background service worker, side panel, dashboard, and content scripts. Every message type is defined as a Zod schema and unified into a single discriminated union.

See also [../README.md](../README.md), [../queue/README.md](../queue/README.md), [../../features/queue/README.md](../../features/queue/README.md), and [../../entrypoints/README.md](../../entrypoints/README.md).

## Interface

All exports reside in `protocol.ts`:

- **Frame Scanning & Filling**
  - `protocol.ts:ScanFrameMessageSchema` / `ScanFrameMessage` (`SCAN_FRAME`)
  - `protocol.ts:ScanResultMessageSchema` / `ScanResultMessage` (`SCAN_RESULT`) — includes optional `editedFieldId` when triggered by a user edit
  - `protocol.ts:FillFrameMessageSchema` / `FillFrameMessage` (`FILL_FRAME`)
  - `protocol.ts:FillProgressMessageSchema` / `FillProgressMessage` (`FILL_PROGRESS`)
  - `protocol.ts:FillCompletionStatusSchema` / `FillCompletionStatus`
  - `protocol.ts:TruncatedFieldSchema` / `TruncatedField`
  - `protocol.ts:FillCompleteMessageSchema` / `FillCompleteMessage` (`FILL_COMPLETE`)
  - `protocol.ts:CancelFillMessageSchema` / `CancelFillMessage` (`CANCEL_FILL`)
  - `protocol.ts:FocusFieldMessageSchema` / `FocusFieldMessage` (`FOCUS_FIELD`)
  - `protocol.ts:FillSingleFieldMessageSchema` / `FillSingleFieldMessage` (`FILL_SINGLE_FIELD`)
  - `protocol.ts:ReadFieldValueMessageSchema` / `ReadFieldValueMessage` (`READ_FIELD_VALUE`)
  - `protocol.ts:ConfirmFieldReviewMessageSchema` / `ConfirmFieldReviewMessage` (`CONFIRM_FIELD_REVIEW`)
- **Resume & Data Persistence**
  - `protocol.ts:GetResumeFileMessageSchema` / `GetResumeFileMessage` (`GET_RESUME_FILE`) — includes `kind` (`"resume" | "cover_letter"`, default `"resume"`)
  - `protocol.ts:ResumeFileResponseSchema` / `ResumeFileResponse` (`RESUME_FILE_RESPONSE`)
  - `protocol.ts:SaveDictionaryEntryMessageSchema` / `SaveDictionaryEntryMessage` (`SAVE_DICTIONARY_ENTRY`)
  - `protocol.ts:LogApplicationMessageSchema` / `LogApplicationMessage` (`LOG_APPLICATION`)
  - `protocol.ts:UpdateApplicationStatusMessageSchema` / `UpdateApplicationStatusMessage` (`UPDATE_APPLICATION_STATUS`)
- **AI Operations**
  - `protocol.ts:AskAiDraftMessageSchema` / `AskAiDraftMessage` (`ASK_AI_DRAFT`)
  - `protocol.ts:TestAiConnectionMessageSchema` / `TestAiConnectionMessage` (`TEST_AI_CONNECTION`)
  - `protocol.ts:ParseResumeAiMessageSchema` / `ParseResumeAiMessage` (`PARSE_RESUME_AI`)
- **Tab Queue & Navigation**
  - `protocol.ts:QueueUrlInputSchema`
  - `protocol.ts:QueueAddUrlsMessageSchema` / `QueueAddUrlsMessage` (`QUEUE_ADD_URLS`)
  - `protocol.ts:QueueStartMessageSchema` / `QueueStartMessage` (`QUEUE_START`)
  - `protocol.ts:QueuePauseMessageSchema` / `QueuePauseMessage` (`QUEUE_PAUSE`)
  - `protocol.ts:QueueResumeMessageSchema` / `QueueResumeMessage` (`QUEUE_RESUME`)
  - `protocol.ts:QueueClearMessageSchema` / `QueueClearMessage` (`QUEUE_CLEAR`)
  - `protocol.ts:QueueRemoveItemMessageSchema` / `QueueRemoveItemMessage` (`QUEUE_REMOVE_ITEM`)
  - `protocol.ts:QueueGetStateMessageSchema` / `QueueGetStateMessage` (`QUEUE_GET_STATE`)
  - `protocol.ts:OpenDashboardMessageSchema` / `OpenDashboardMessage` (`OPEN_DASHBOARD`)
- **Discriminated Union**
  - `protocol.ts:PipoMessageSchema` / `PipoMessage` — Union of all 26 message schemas discriminated on `type`.

## Invariants

- Every message has a unique string literal `type` discriminator registered in `PipoMessageSchema`.
- Shared domain enums and sub-schemas (`DetectedFieldSchema`, `FieldFillOutcomeSchema`, `FrameScanSummarySchema`, `AtsPlatformSchema`, `ApplicationStatusSchema`, `DictionaryFieldTypeSchema`, `AiProviderIdSchema`) are imported directly from `../schema` to prevent contract drift.

## Side Effects

None. Pure Zod schema and TypeScript type definitions.

## Verification

```bash
bun test
```
