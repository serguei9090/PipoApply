# Vault Feature (`src/features/vault`)

## Overview
Domain feature module for managing role-tailored resume variants (PDF and Markdown) with optional paired cover letters, local/AI resume parsing backed by shared parser helpers, IndexedDB binary blob storage, and interactive Master Profile diffing.

## Interface
- `components/ResumeVaultView.tsx:ResumeVaultView` — primary Resume Vault screen with resume upload, diff review, variant switching, paired cover letter attachment/removal, and deletion.
- `components/ResumeUploadDropzone.tsx:ResumeUploadDropzone` — PDF/Markdown upload dropzone with optional AI enhancement toggle.
- `components/VariantCard.tsx:VariantCard` — resume variant summary card with optional paired cover letter controls.
- `components/ProfileDiffModal.tsx:ProfileDiffView` — full-page selective diff review view.
- `utils/resumeParserCommon.ts:ResumeFileMeta`, `utils/resumeParserCommon.ts:ParsedResumeResult`, `utils/resumeParserCommon.ts:ExtractContactOptions`, `utils/resumeParserCommon.ts:ResumeFormatDefaults`, `utils/resumeParserCommon.ts:BuildParsedResumeInput`, `utils/resumeParserCommon.ts:DATE_RANGE_REGEX`, `utils/resumeParserCommon.ts:splitFullName`, `utils/resumeParserCommon.ts:extractContactDetails`, `utils/resumeParserCommon.ts:parseSkillsList`, `utils/resumeParserCommon.ts:buildParsedResumeResult` — shared resume parser types, regex, and pure normalization helpers used by PDF and Markdown parsers.
- `utils/pdfParser.ts:extractTextFromPdf`, `utils/pdfParser.ts:parseResumeText`, `utils/pdfParser.ts:parsePdfResume` — PDF text extraction and deterministic resume parsing (plus re-exports of `ResumeFileMeta` and `ParsedResumeResult`).
- `utils/markdownParser.ts:parseMarkdownResume` — structured Markdown resume parser.
- `utils/profileDiff.ts:hasPopulatedProfile`, `utils/profileDiff.ts:computeProfileDiff`, `utils/profileDiff.ts:applySelectedProfileDiff` — Master Profile diffing and selective merge utilities.

## Invariants
- Populated Master Profiles are never silently overwritten on resume upload; users review and select changes via `ProfileDiffView`.
- Resume PDF binaries (`blobKey`) and paired cover letter binaries (`coverLetterBlobKey`, stored under `cover-${variantId}`) are stored locally in IndexedDB (`blobVault`) and cleaned up when a cover letter is removed or its variant is deleted.
- Optional AI parsing (`PARSE_RESUME_AI`) gracefully falls back to deterministic local parsing on error.

## Side Effects
- Mutates `blobVault` (IndexedDB) and `localStore` (`CandidateProfile`).
- Dynamically loads `pdfjs-dist` for PDF parsing and optionally sends `PARSE_RESUME_AI` runtime messages.

## Verification
```bash
bun test
```
