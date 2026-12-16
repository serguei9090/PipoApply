# Vault Feature (`src/features/vault`)

## Overview
Domain feature module for managing role-tailored resume variants (PDF and Markdown), local/AI resume parsing, IndexedDB PDF blob storage, and interactive Master Profile diffing.

## Interface
- `components/ResumeVaultView.tsx:ResumeVaultView` — primary Resume Vault screen.
- `components/ResumeUploadDropzone.tsx:ResumeUploadDropzone` — PDF/Markdown upload dropzone with optional AI enhancement toggle.
- `components/VariantCard.tsx:VariantCard` — resume variant summary card.
- `components/ProfileDiffModal.tsx:ProfileDiffView` — full-page selective diff review view.
- `utils/pdfParser.ts:extractTextFromPdf`, `utils/pdfParser.ts:parseResumeText`, `utils/pdfParser.ts:parsePdfResume` — PDF text extraction and deterministic resume parsing.
- `utils/markdownParser.ts:parseMarkdownResume` — structured Markdown resume parser.
- `utils/profileDiff.ts:hasPopulatedProfile`, `utils/profileDiff.ts:computeProfileDiff`, `utils/profileDiff.ts:applySelectedProfileDiff` — Master Profile diffing and selective merge utilities.

## Invariants
- Populated Master Profiles are never silently overwritten on resume upload; users review and select changes via `ProfileDiffView`.
- PDF binaries are stored locally in IndexedDB (`blobVault`) and cleaned up when their variant is deleted.
- Optional AI parsing (`PARSE_RESUME_AI`) gracefully falls back to deterministic local parsing on error.

## Side Effects
- Mutates `blobVault` (IndexedDB) and `localStore` (`CandidateProfile`).
- Dynamically loads `pdfjs-dist` for PDF parsing and optionally sends `PARSE_RESUME_AI` runtime messages.

## Verification
```bash
bun test
```
