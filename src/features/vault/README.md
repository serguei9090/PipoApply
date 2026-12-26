# Vault Feature (`src/features/vault`)

## Overview
Domain feature module for managing role-tailored resume variants (PDF, `.docx`, and Markdown) with optional paired cover letters, local/AI resume parsing backed by shared parser helpers, IndexedDB binary blob storage, and interactive Master Profile diffing.

## Interface
- `components/ResumeVaultView.tsx:ResumeVaultView` — primary Resume Vault screen with resume upload, diff review, variant switching, preview modal, file download, inline rename, confirmed in-place file replacement, paired cover letter attachment, preview, download, confirmed replacement, and removal, and deletion.
- `components/ResumeUploadDropzone.tsx:ResumeUploadDropzone` — PDF, `.docx`, and Markdown upload dropzone with optional AI enhancement toggle.
- `components/VariantCard.tsx:VariantCard`, `components/VariantCard.tsx:getAttachmentBadgeLabel` — resume variant summary card with preview, download, inline rename, in-place replace, active-variant switching, deletion, and optional paired cover letter controls.
- `components/ProfileDiffModal.tsx:ProfileDiffView` — full-page selective diff review view.
- `components/ProfileDiffPromptModal.tsx:ProfileDiffPromptModal` — shared `"Update Master Profile?"` confirmation modal used by Resume Vault and Onboarding.
- `hooks/useResumeProfileDiffFlow.ts:useResumeProfileDiffFlow` — shared hook managing the resume-import Master Profile diff prompt/review state machine and persistence handlers.
- `utils/zipReader.ts:ZipEntry`, `utils/zipReader.ts:readZipEntries` — zero-dependency ZIP archive reader for `.docx` extraction with Stored/Deflate support, encrypted/OLE2 archive detection, and size guards.
- `utils/docxParser.ts:DOCX_MIME_TYPE`, `utils/docxParser.ts:extractTextFromWordXml`, `utils/docxParser.ts:extractTextFromDocx`, `utils/docxParser.ts:parseDocxResume` — local `.docx` parser that extracts paragraph text from `word/document.xml` and delegates to `parseResumeText`.
- `utils/resumeParserCommon.ts:ResumeFileMeta`, `utils/resumeParserCommon.ts:ParsedResumeResult`, `utils/resumeParserCommon.ts:ExtractContactOptions`, `utils/resumeParserCommon.ts:ResumeFormatDefaults`, `utils/resumeParserCommon.ts:BuildParsedResumeInput`, `utils/resumeParserCommon.ts:DATE_RANGE_REGEX`, `utils/resumeParserCommon.ts:splitFullName`, `utils/resumeParserCommon.ts:extractContactDetails`, `utils/resumeParserCommon.ts:parseSkillsList`, `utils/resumeParserCommon.ts:buildParsedResumeResult` — shared resume parser types, regex, and pure normalization helpers used by PDF, DOCX, and Markdown parsers.
- `utils/pdfParser.ts:extractTextFromPdf`, `utils/pdfParser.ts:parseResumeText`, `utils/pdfParser.ts:parsePdfResume` — PDF text extraction and deterministic resume parsing (plus re-exports of `ResumeFileMeta` and `ParsedResumeResult`).
- `utils/markdownParser.ts:parseMarkdownResume` — structured Markdown resume parser.
- `utils/resumeImport.ts:ResumeImportOptions`, `utils/resumeImport.ts:ResumeImportResult`, `utils/resumeImport.ts:importResumeFile`, `utils/resumeImport.ts:applyProfilePatch`, `utils/resumeImport.ts:mergeResumeIntoProfile` — end-to-end PDF, DOCX, and Markdown resume ingestion, optional AI enhancement, IndexedDB blob storage, pure profile patch application, and Master Profile merge helper.
- `utils/profileDiff.ts:hasPopulatedProfile`, `utils/profileDiff.ts:computeProfileDiff`, `utils/profileDiff.ts:applySelectedProfileDiff` — Master Profile diffing and selective merge utilities.

## Invariants
- Populated Master Profiles are never silently overwritten on resume upload; users review and select changes via `ProfileDiffView`.
- Stored resume blobs (`blobKey`, covering PDF, DOCX, and Markdown files) and paired cover letter blobs (`coverLetterBlobKey`, stored under `cover-${variantId}`) are stored locally in IndexedDB (`blobVault`) and cleaned up when a cover letter is removed or its variant is deleted.
- Optional AI parsing (`PARSE_RESUME_AI`) gracefully falls back to deterministic local parsing on error.

## Side Effects
- Mutates `blobVault` (IndexedDB) and `localStore` (`CandidateProfile`).
- Dynamically loads `pdfjs-dist` for PDF parsing and optionally sends `PARSE_RESUME_AI` runtime messages.

## Verification
```bash
bun test
```
