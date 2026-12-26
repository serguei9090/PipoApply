# Vault Feature Utilities (`src/features/vault/utils`)

## Overview
Local resume parsing utilities for PDF (`pdfjs-dist`), DOCX (`word/document.xml`), and Markdown files, zero-dependency ZIP reading, plus pure Master Profile diffing and selective patch application.

## Interface
- `zipReader.ts:ZipEntry`, `zipReader.ts:readZipEntries` — zero-dependency ZIP archive reader supporting Stored and Deflate entries, encrypted/OLE2 archive detection, and 15 MB size guards with streaming deflate zip-bomb protection.
- `docxParser.ts:DOCX_MIME_TYPE`, `docxParser.ts:extractTextFromWordXml`, `docxParser.ts:extractTextFromDocx`, `docxParser.ts:parseDocxResume` — local `.docx` parser that extracts paragraph text from `word/document.xml` and delegates to `parseResumeText`.
- `resumeParserCommon.ts:ResumeFileMeta`, `resumeParserCommon.ts:ParsedResumeResult`, `resumeParserCommon.ts:ExtractContactOptions`, `resumeParserCommon.ts:ResumeFormatDefaults`, `resumeParserCommon.ts:BuildParsedResumeInput` — shared metadata, contact extraction, format default, and parsed output types owned by `resumeParserCommon.ts`.
- `resumeParserCommon.ts:DATE_RANGE_REGEX` — shared regular expression for matching employment and education date ranges.
- `resumeParserCommon.ts:splitFullName` — splits a full name string into `{ fullName, firstName, lastName }`.
- `resumeParserCommon.ts:extractContactDetails` — extracts normalized email, phone, LinkedIn, GitHub, and portfolio URLs from resume header text into a validated `PersonalInfo`.
- `resumeParserCommon.ts:parseSkillsList` — parses bulleted or delimited skill lines into a deduplicated string list with optional per-line normalization.
- `resumeParserCommon.ts:buildParsedResumeResult` — builds a normalized `ParsedResumeResult` (`{ profilePatch, variant }`) from parsed sections, file metadata, and format defaults.
- `pdfParser.ts:extractTextFromPdf` — extracts plain text from a PDF `ArrayBuffer | Uint8Array` using `pdfjs-dist` (configured with `chrome.runtime.getURL("pdf.worker.min.mjs")` when in extension context).
- `pdfParser.ts:parseResumeText` — deterministically parses raw resume text into `{ profilePatch, variant }` (contact info, summary, experience, education, skills).
- `pdfParser.ts:parsePdfResume` — combines `extractTextFromPdf` and `parseResumeText`.
- `pdfParser.ts:ResumeFileMeta`, `pdfParser.ts:ParsedResumeResult` — re-exports of the shared types defined in `resumeParserCommon.ts`.
- `markdownParser.ts:parseMarkdownResume` — parses structured Markdown resumes (`# Name`, `##` sections, `###` roles, bullet lists) into `ParsedResumeResult`.
- `profileDiff.ts:hasPopulatedProfile` — checks whether a `CandidateProfile` has any experience, education, or non-empty personal field (excluding default `country`).
- `profileDiff.ts:computeProfileDiff` — computes `ProfileDiffResult` comparing `currentProfile` against an incoming `ProfilePatch`, returning full untruncated `experience` and `education` preview lists (`currentPreview` and `incomingPreview`).
- `profileDiff.ts:applySelectedProfileDiff` — returns a new `CandidateProfile` applying only the user-selected `ProfileDiffSelection` fields/sections.
- `profileDiff.ts:PersonalFieldKey`, `profileDiff.ts:ProfilePatch`, `profileDiff.ts:PersonalFieldDiff`, `profileDiff.ts:SectionDiffSummary`, `profileDiff.ts:ProfileDiffResult`, `profileDiff.ts:ProfileDiffSelection` — diff types.
- `resumeImport.ts:ResumeImportOptions`, `resumeImport.ts:ResumeImportResult`, `resumeImport.ts:importResumeFile`, `resumeImport.ts:applyProfilePatch`, `resumeImport.ts:mergeResumeIntoProfile` — end-to-end PDF, DOCX, and Markdown resume file ingestion, optional AI parse enhancement, IndexedDB blob storage, pure profile patch application, and Master Profile merge helper; `ResumeImportOptions` supports in-place replacement via `existingVariantId`, `existingBlobKey`, and `existingCreatedAt`.

## Invariants
- Shared parser helpers in `resumeParserCommon.ts` (`splitFullName`, `extractContactDetails`, `parseSkillsList`, `buildParsedResumeResult`) as well as `parseResumeText`, `parseMarkdownResume`, `hasPopulatedProfile`, `computeProfileDiff`, and `applySelectedProfileDiff` are pure and do not mutate input objects.
- `resumeImport.ts:importResumeFile` validates file type/size and parses the PDF, DOCX, or Markdown file before calling `vault.put`, so unsupported, corrupt, or encrypted files never overwrite or pollute `blobVault`.
- `extractTextFromPdf` always destroys the `pdfjs-dist` document handle in a `finally` block.
- `computeProfileDiff` ignores empty/blank incoming values so missing parsed fields never overwrite populated Master Profile fields, and maps all `experience` and `education` entries into `currentPreview` and `incomingPreview` without slicing or truncating.
- `hasPopulatedProfile` ignores `personal.country` because it defaults to `"United States"` on empty profiles.
- `inflateRawBytes` in `zipReader.ts` enforces the 15 MB (`MAX_RESUME_BLOB_BYTES`) decompressed-size limit against zip bombs by streaming `DecompressionStream("deflate-raw")` chunks and canceling the reader / aborting the writer as soon as `totalBytes` exceeds `maxBytes`; when `DecompressionStream` is unavailable, it falls back to `node:zlib` `inflateRawSync` with `maxOutputLength` (mapping `ERR_BUFFER_TOO_LARGE` to a size-limit error) or `Bun.inflateSync` with a post-inflate size check, and `readZipEntries` propagates `isSizeLimitError` errors directly instead of wrapping them as generic decompression failures.

## Side Effects
- `extractTextFromPdf` dynamically imports `pdfjs-dist` and sets `pdfjsLib.GlobalWorkerOptions.workerSrc` when `chrome.runtime.getURL` is available.
- `resumeImport.ts:importResumeFile` stores uploaded PDF, DOCX, or Markdown resume bytes in IndexedDB via `blobVault.put` (or an injected `options.vault`) and sends `PARSE_RESUME_AI` messages via `chrome.runtime.sendMessage` when `enhanceWithAi` is enabled and an AI provider is configured.

## Verification
```bash
bun test
```
