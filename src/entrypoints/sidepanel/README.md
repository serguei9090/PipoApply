# Side Panel Entrypoint (`src/entrypoints/sidepanel`)

## Overview

Chrome Side Panel React application (`sidepanel.html`) that inspects the active browser tab, detects ATS platforms and duplicate applications, triggers form autofill with live progress/cancellation, and surfaces custom or missing fields for AI drafting and Dictionary saving.

## Interface

- `SidePanelApp.tsx:SidePanelApp` — Root side-panel component. Manages active-tab scanning (`SCAN_FRAME`), host-permission prompting for non-builtin origins, duplicate-application detection (`findDuplicateApplication`), active resume variant switching (including paired `activeVariant.coverLetterFileName` display and the `Swap on Page` button when file inputs exist), full-page autofill (`FILL_FRAME` / `CANCEL_FILL`), trusted manual-edit forwarding from `SCAN_RESULT.editedFieldId` (`lastEditedFieldId` / `lastEditedTick`), uncertain-fill confirmation (`CONFIRM_FIELD_REVIEW`), single-field focus/draft/save (`FOCUS_FIELD`, `ASK_AI_DRAFT`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `SAVE_DICTIONARY_ENTRY`), application status updates (`UPDATE_APPLICATION_STATUS` / `LOG_APPLICATION`), theme toggling, and deep-linking into `dashboard.html#<section>`.
- `SidePanelApp.tsx:isEmptyProfile` — Pure helper returning `true` when a loaded profile has no resume variants and blank core personal fields (`firstName` and `email`), driving the inline first-run setup card and disabled `Fill Page` helper hint.
- `SidePanelApp.tsx:buildFillCompleteToast` — Pure helper that formats `FillCompleteMessage` outcomes (error, cancelled, CAPTCHA, sign-in gate, missing required fields, truncated fields, zero-fill warning with recovery copy, or success) into toast state and store-reload flags.
- `SidePanelApp.tsx:mergePushedScanResult` — Pure helper merging incremental `SCAN_RESULT` pushes into the active side-panel scan state.
- `GateAlertBanner.tsx:GateAlertBanner`, `GateAlertBanner.tsx:GateAlertBannerProps` — Tiered gate banner rendered directly below the page detection card: shows an accessible Rose `role="alert"` banner with side-by-side `Rescan Page` and single-run `Fill Anyway` buttons when blocking gates are active, or a non-blocking Amber `role="status"` notice for advisory passive CAPTCHAs while keeping `Fill Page` enabled.
- `ProfileQuickCopyCard.tsx:ProfileQuickCopyCard`, `ProfileQuickCopyCard.tsx:ProfileQuickCopyCardProps`, `ProfileQuickCopyCard.tsx:buildQuickCopyGroups` — Collapsible quick-copy card grouping core profile, experience, and education values for one-click clipboard copy.
- `QuickCopyProfileTab.tsx:QuickCopyProfileTab`, `QuickCopyProfileTab.tsx:QuickCopyProfileTabProps` — Dedicated side-panel tab rendering quick-copy profile fields and links.
- `reportIssue.ts:DiagnosticReportInput`, `sanitizeUrlForReport`, `buildDiagnosticReportText`, `buildDiagnosticReportUrl` — Sanitizes page URLs (stripping query parameters and fragments) and builds GitHub issue diagnostic reports for broken forms.
- `FieldAssistantCard.tsx:FieldAssistantCard` — Interactive card listing custom, review-needed, and missing required fields split into primary (needs review, missing required, unfilled non-EEO, or session-touched) and collapsible secondary (filled or optional EEO) groups. Accepts `lastEditedFieldId` and `lastEditedTick` for trusted-edit tracking, renders per-field focus, `Confirm` / `Edit` for uncertain fills, `Ask Pipo` / `Redraft` AI drafting, filled-only `+ Save` / `Update` Dictionary buttons, and company-specific warnings.
- `FieldAssistantCard.tsx:isCustomAssistantField` — Predicate that always retains fields needing review (`isFieldNeedingReview`) or missing required fields (`isMissingRequiredField`), excludes other `file` inputs, and filters out standard profile fields and UI chrome labels via `STANDARD_PROFILE_LABEL_RE`.
- `main.tsx` — Entrypoint script that imports `../../styles/tokens.css` and mounts `SidePanelApp` into `#root` inside `React.StrictMode`.

## Invariants

- Built-in ATS hosts (`greenhouse.io`, `lever.co`, `ashbyhq.com`, `myworkdayjobs.com`) are scanned directly; non-builtin `https:` origins check `chrome.permissions.contains` and, when unpermitted, query the background worker via `SCAN_FRAME` for an active embedded ATS iframe (`frameId !== 0`) before showing the custom-site permission prompt.
- Incremental `SCAN_RESULT`, `FILL_COMPLETE`, and `CONFIRM_FIELD_REVIEW` summaries are routed through `mergePushedScanResult` to stamp the trusted `sender.frameId` and preserve merged top-frame `company`, `role`, `jobKey`, and `jobDescription` metadata.
- `handleAllowSite` invokes `chrome.permissions.request` synchronously before any `await` to preserve the browser user-gesture context.
- Manual edit tracking relies on `event.isTrusted` signals from `../content.ts`: when a `SCAN_RESULT` message includes `editedFieldId`, `SidePanelApp` updates `lastEditedFieldId` and increments `lastEditedTick`; `FieldAssistantCard` marks a field as session-touched (and clears any prior dismissal or saved badge) only when `lastEditedFieldId` is non-null, `lastEditedTick > 0`, and `isAutoFilling` is `false`.
- `STANDARD_PROFILE_LABEL_RE` filters standard profile fields (name, email, phone, location, links, resume/cover letter) as well as UI chrome labels (`country code`, `selected country`, `search`) out of the custom-field assistant unless the field needs review or is a missing required field.
- Dictionary `+ Save` / `Update` buttons render only for filled non-file fields (`field.filled && field.kind !== "file"`) that are not in the `Needs review` state.
- When an active resume variant has a `fileName`, `SidePanelApp` displays any paired `activeVariant.coverLetterFileName` metadata underneath it and renders a `Swap on Page` button (triggering `handleFillPage`) when `scan?.hasFileInput && !filling && canFillProfile`.
- Primary fields in `FieldAssistantCard` are deterministically sorted: uncertain fills needing review first, then missing required fields, then newly manually-filled fields, then optional empty fields.

## Side Effects

- Subscribes to and cleans up `chrome.runtime.onMessage`, `chrome.storage.onChanged`, `chrome.tabs.onActivated`, `chrome.tabs.onUpdated`, and a `pipoapply-sidepanel` runtime port (listening for `CLOSE_SIDEPANEL`).
- Sends runtime messages (`SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `CONFIRM_FIELD_REVIEW`, `ASK_AI_DRAFT`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `SAVE_DICTIONARY_ENTRY`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`) to the background service worker.
- Reads/writes `localStore` (profile active variant, theme settings) and opens dashboard tabs via `chrome.tabs.create`.
- Requests optional host permissions via `chrome.permissions.request`.
- Mutates document theme attributes via `applyDocumentTheme` and mounts a React root into `#root` in `main.tsx`.

## Verification

```powershell
bun test
```
