# `src/core/ui`

## Overview

Shared, runtime-agnostic UI display helpers that map internal schema enums and capabilities to plain-language labels across Dashboard and Side Panel views.

## Interface

- `displayLabels.ts:SUPPORTED_RESUME_FORMATS_TEXT` — Canonical supported resume format string (`"PDF, DOCX, or Markdown"`) shared across onboarding, profile strength, and side panel prompts.
- `displayLabels.ts:getAtsPlatformLabel(platform)` — Maps every `AtsPlatform` value from `BUILTIN_ATS_PORTALS` in `src/core/permissions/originRegistry.ts` to its formatted display label (e.g., `"icims"` -> `"iCIMS"`, `"smartrecruiters"` -> `"SmartRecruiters"`) and maps `"custom"` to `"Custom site"`.
- `displayLabels.ts:getFieldKindLabel(kind)` — Maps `FieldKind` and `DictionaryFieldType` values (`text`, `textarea`, `select`, `combobox`, `radio`, `checkbox`, `date`, `number`, `email`, `tel`, `url`, `file`) to plain-language labels (`Short text`, `Long text`, `Dropdown`, `Searchable dropdown`, `Multiple choice`, `Checkbox`, `Date`, `Number`, `Email`, `Phone`, `Website`, `File upload`).

## Invariants

- Pure read-only helpers with no DOM or Chrome API dependencies.
- `getAtsPlatformLabel` derives built-in labels directly from `BUILTIN_ATS_PORTALS` so adding a portal to `src/core/permissions/originRegistry.json` automatically updates display labels everywhere.

## Side Effects

- None.

## Verification

```bash
bun test
```
