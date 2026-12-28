# Vault Feature Components (`src/features/vault/components`)

## Overview
Provides the Resume Vault UI for uploading PDF, DOCX, and Markdown resumes, optionally enhancing extraction via the configured AI provider, reviewing and selectively applying Master Profile diffs, attaching paired cover letters, and managing stored resume variants.

## Interface
- `ResumeVaultView.tsx:ResumeVaultView` — main vault view orchestrating file upload and confirmed in-place file replacement through a unified `runResumeImport` flow covering local/AI parsing, Master Profile diff prompt/review, and `applyProfilePatch(..., { overwriteEmptyOnly: true })`, alongside active variant switching, preview modal (PDF iframe, keyboard-scrollable `<pre tabIndex={0} role="region">` text preview, or fallback with download for resumes and paired cover letters), file download, inline rename, validated paired cover letter attachment/confirmed replacement/download/preview/removal (`cover-${variantId}` in `blobVault`, closing any active cover letter preview for that variant on removal), and confirmed deletion; guards all four `ConfirmDialog` modals (`Delete Resume Variant`, `Remove Cover Letter`, `Replace Resume File`, `Replace Cover Letter`) with a single in-flight mutation state and ref lock (`busy`, `busyLabel`, `confirmDisabled`, and per-card `isBusy`).
- `ResumeVaultView.tsx:ResumeVaultViewProps` — props contract (`profile`, optional `settings`, `onProfileChange`).
- `ResumeUploadDropzone.tsx:ResumeUploadDropzone` — drag-and-drop and file-picker dropzone for `.pdf`, `.docx`, and `.md` resumes with optional AI enhancement checkbox; ignores concurrent drops while `loading` is true.
- `ResumeUploadDropzone.tsx:ResumeUploadDropzoneProps` — props contract (`loading?`, `aiConfigured?`, `enhanceWithAi?`, `onEnhanceWithAiChange?`, `onFileSelected`).
- `VariantCard.tsx:VariantCard`, `VariantCard.tsx:getAttachmentBadgeLabel` — card displaying a `ResumeVariant` (`<h2>` card title with click-to-preview button when previewable, inline rename editor with keyboard focus management restoring focus to the overflow trigger and `aria-invalid`/`aria-describedby`/`role="alert"` error feedback, active badge, format-accurate attachment badge for PDF/DOCX/Markdown, file size, up to 8 skill badges, inline `Preview`, `Set Active`, and `More` `Popover` overflow menu with keyboard navigation for `Download`, `Rename`, `Replace File`, and a divider-separated danger-styled `Delete`, plus optional paired cover letter file input, inline `Preview`, and a `More` `Popover` overflow menu for `Download`, `Replace Cover Letter`, and a divider-separated danger-styled `Remove`).
- `VariantCard.tsx:VariantCardProps` — props contract (`variant`, `isActive`, `isBusy?`, `isReplacing?`, `onSetActive`, `onDelete`, `onPreview?`, `onDownload?`, `onRename?`, `onReplaceFile?`, `onAttachCoverLetter?`, `onRemoveCoverLetter?`, `onPreviewCoverLetter?`, `onDownloadCoverLetter?`).
- `ProfileDiffModal.tsx:ProfileDiffView` — full-page diff review view for selectively applying personal info, experience, and education updates from an uploaded resume or LinkedIn export to the Master Profile, with expandable `Show N more` / `Show less` toggles per section column when more than 3 entries exist, an inline danger `Toast` alert banner (`role="alert"`, `aria-live="assertive"`) when `error` is set, and disabled controls with spinning `Saving...` Apply buttons while `saving` is true.
- `ProfileDiffModal.tsx:ProfileDiffViewProps` — props contract (`variantName`, `diff`, `onApply`, `onKeepCurrent`, optional `backLabel`, `subtitle`, `incomingLabel`, `keepCurrentLabel`, `mode`, `saving`, `error`, `onDismissError`).
- `ProfileDiffPromptModal.tsx:ProfileDiffPromptModal` — shared `"Update Master Profile?"` confirmation modal prompting users to keep their current profile or open `ProfileDiffView`, parameterized by `variantName` and `action` (`"added" | "updated"`).
- `ProfileDiffPromptModal.tsx:ProfileDiffPromptModalProps` — props contract (`open`, optional `variantName`, optional `action`, `onKeepCurrent`, `onReviewDifferences`).

## Invariants
- Resume uploads and in-place replacements accept only `.pdf`, `.docx`, `.md`, and `.markdown` files, while paired cover letter attachments accept `.pdf`, `.doc`, `.docx`, `.txt`, and `.md`; unsupported, corrupt, or encrypted files show an error toast without mutating storage.
- Both new uploads and confirmed in-place file replacements run through `runResumeImport`: if `mergeIntoProfile` is enabled and the Master Profile is already populated with detected differences, the variant is saved first and the user is prompted (`ProfileDiffPromptModal` -> `ProfileDiffView` via `../hooks/useResumeProfileDiffFlow.ts:useResumeProfileDiffFlow`) before any Master Profile fields are overwritten; otherwise, when no populated profile diff prompt runs, `runResumeImport` calls `applyProfilePatch(..., { overwriteEmptyOnly: true })`.
- In `ProfileDiffView`, newly added personal fields (and experience/education when current count is 0) are pre-selected by default; existing non-empty values are not pre-selected.
- AI enhancement (`PARSE_RESUME_AI`) is strictly optional and falls back to the deterministic local parse on any runtime error.
- Paired cover letters are stored in `blobVault` under `cover-${variantId}`; removing a paired cover letter deletes its `coverLetterBlobKey` from `blobVault` and closes the preview modal if that variant's cover letter is currently open in preview.
- Text previews in `ResumeVaultView` render inside a keyboard-scrollable `<pre tabIndex={0} role="region">` with a variant-specific `aria-label`, and `VariantCard` enforces WCAG semantics via `<h2>` titles, `aria-invalid`/`aria-describedby`/`role="alert"` inline rename validation, and per-variant `aria-label` attributes on resume and cover letter controls.
- PDF preview in `ResumeVaultView` verifies that the stored blob has an allowed PDF MIME type (or legacy empty MIME type) and starts with the `%PDF-` magic header before creating a `Blob` with explicit type `application/pdf`; non-PDF or disallowed blobs fall back to extracted plain text with a warning toast, and downloads with non-allowlisted MIME types default to `application/octet-stream`.
- Deleting the currently active variant promotes the next remaining variant (or `null` if none remain) as `activeVariantId`, and removes both its IndexedDB resume blob (`blobKey`) and paired cover letter blob (`coverLetterBlobKey`) when present.

## Side Effects
- Reads/writes/deletes resume blobs (PDF, DOCX, Markdown) and paired cover letter blobs (`cover-${variantId}`) in IndexedDB via `blobVault.put` and `blobVault.delete`.
- In `ResumeVaultView.tsx`, creates temporary browser object URLs via `URL.createObjectURL` for PDF previews and file downloads, and revokes them via `URL.revokeObjectURL` after download, when replacing or closing a preview, and on component unmount.
- Persists `CandidateProfile` updates via `localStore.setProfile`.
- Sends `PARSE_RESUME_AI` messages via `chrome.runtime.sendMessage` when AI enhancement is enabled.

## Verification
```bash
bun test
```
