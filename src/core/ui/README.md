# `src/core/ui`

## Overview

Shared UI helpers that map internal schema enums and capabilities to plain-language labels across Dashboard and Side Panel views, plus a deferred blob download utility.

## Interface

- `displayLabels.ts:SUPPORTED_RESUME_FORMATS_TEXT` — Canonical supported resume format string (`"PDF, DOCX, or Markdown"`) shared across onboarding, profile strength, and side panel prompts.
- `displayLabels.ts:getAtsPlatformLabel(platform)` — Maps every `AtsPlatform` value from `BUILTIN_ATS_PORTALS` in `src/core/permissions/originRegistry.ts` to its formatted display label (e.g., `"icims"` -> `"iCIMS"`, `"smartrecruiters"` -> `"SmartRecruiters"`) and maps `"custom"` to `"Custom site"`.
- `displayLabels.ts:getFieldKindLabel(kind)` — Maps `FieldKind` and `DictionaryFieldType` values (`text`, `textarea`, `select`, `combobox`, `radio`, `checkbox`, `date`, `number`, `email`, `tel`, `url`, `file`) to plain-language labels (`Short text`, `Long text`, `Dropdown`, `Searchable dropdown`, `Multiple choice`, `Checkbox`, `Date`, `Number`, `Email`, `Phone`, `Website`, `File upload`).
- `downloadBlob.ts:triggerBlobDownload(blob, fileName, revokeDelayMs?)` — Creates an object URL for `blob`, triggers a browser download via a temporary `<a download>` element appended to `document.body`, removes the anchor, and defers `URL.revokeObjectURL(url)` via `setTimeout` (default `1000` ms) so Chromium downloads are not aborted.

## Invariants

- `displayLabels.ts` exports pure read-only helpers with no DOM or Chrome API dependencies.
- `getAtsPlatformLabel` derives built-in labels directly from `BUILTIN_ATS_PORTALS` so adding a portal to `src/core/permissions/originRegistry.json` automatically updates display labels everywhere.
- `triggerBlobDownload` always removes its temporary anchor element and schedules deferred `URL.revokeObjectURL` cleanup in a `finally` block.

## Side Effects

- `displayLabels.ts`: None.
- `downloadBlob.ts:triggerBlobDownload`: Appends and removes a temporary `<a>` element on `document.body`, calls `URL.createObjectURL`, triggers `anchor.click()`, and schedules a `setTimeout` to call `URL.revokeObjectURL`.

## Verification

```bash
bun test
```
