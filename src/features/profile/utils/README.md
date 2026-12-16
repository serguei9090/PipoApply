# Profile Feature Utilities (`src/features/profile/utils`)

## Overview

File-based LinkedIn profile import utilities supporting LinkedIn "Save to PDF" exports (via `parsePdfResume`) and LinkedIn data export `.zip` archives (`Profile.csv`, `Positions.csv`, `Education.csv`).

## Interface

- `linkedinImport.ts:LinkedInCsvBundle` — input shape containing optional `profileCsv`, `positionsCsv`, and `educationCsv` strings.
- `linkedinImport.ts:LinkedInImportOptions` — optional parser overrides (`parsePdf?`).
- `linkedinImport.ts:LinkedInImportResult` — output contract (`source`, `sourceLabel`, `profilePatch`).
- `linkedinImport.ts:parseCsvRows(csvText)` — RFC 4180 CSV parser handling quoted cells, escaped quotes (`""`), embedded commas, and multi-line quoted values.
- `linkedinImport.ts:parseLinkedInCsvBundle(bundle)` — converts LinkedIn archive CSV strings into a `ProfilePatch` (`personal`, `experience`, `education`).
- `linkedinImport.ts:parseLinkedInImportFile(file)` — ingests a `.pdf` or `.zip` LinkedIn export `File`, enforces the 15 MB size limit, and returns a `LinkedInImportResult`.

## Invariants

- Pure parsing helpers (`parseCsvRows`, `parseLinkedInCsvBundle`) do not mutate inputs or access browser storage.
- `parseLinkedInImportFile` enforces `assertWithinSizeLimit` (15 MB ceiling) and rejects unsupported file types or ZIP archives lacking `Profile.csv`, `Positions.csv`, and `Education.csv`.
- Nested archive paths (for example `Basic_LinkedInDataExport/Profile.csv`) are matched case-insensitively.

## Side Effects

- None (pure in-memory parsing; callers persist merged diffs via `localStore`).

## Verification

```bash
bun test
```
