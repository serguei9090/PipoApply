# Profile Feature Components (`src/features/profile/components`)

## Overview
Provides the Master Candidate Profile editor covering personal information, work authorization, application defaults, work experience, education, skills, LinkedIn `.pdf`/`.zip` import, empty-vault resume import prompt, and local-only EEO disclosures.

## Interface
- `ProfileForm.tsx:ProfileForm` — top-level `<form noValidate>` profile editor with optional `ref` prop for its imperative save handle (`ProfileFormHandle`), `Personal Information` (with `required` core contact fields `First Name`, `Last Name`, `Email`, `Country`), `Links & Application Defaults` (`#profile-section-links-defaults` grouping `LinkedIn URL`, `GitHub URL`, `Portfolio URL`, and `Website URL` with `type="url"` above application defaults), inline email/URL blur and save validation (`validateProfileEmail` / `validateProfileUrl`), `ZodError` field-path mapping, autofill-paused warning toast via `calculateProfileStrength`, LinkedIn `.pdf`/`.zip` import (`parseLinkedInImportFile` -> `ProfileDiffView` review), empty-vault "Import from Resume" banner, dirty-state detection and reporting (`onDirtyChange`), external-update conflict banner, `beforeunload` navigation guard, sticky save/reset bar, structured save error handling (`formatProfileSaveError`), and local persistence.
- `ProfileForm.tsx:ProfileFormHandle` — imperative ref contract (`{ save: () => Promise<boolean>; focusSection: (sectionId: ProfileStrengthSectionId) => void }`) used by parent shells such as `DashboardApp` to save before switching sections and to scroll, focus the first form control (excluding the arrival cue dismiss button), and display a temporary deep-teal highlight border, mint-teal header tint, and dismissible `"Jumped from checklist"` arrival cue on the targeted section card (`contact`, `workAuthorization`, `linksDefaults`, or `experienceEducation`), honoring `prefers-reduced-motion` and clearing automatically after `PROFILE_SECTION_HIGHLIGHT_DURATION_MS`, on dismiss, or on editing a field inside the section.
- `ProfileForm.tsx:PROFILE_SECTION_HIGHLIGHT_DURATION_MS` — auto-clear timeout duration (`6000` ms) for the `focusSection` arrival highlight.
- `ProfileForm.tsx:ProfileFormProps` — props contract (`profile`, `onSaved`, optional `onDirtyChange`, optional `onImportResume`, optional `ref`).
- `ReorderableProfileList.tsx:ReorderableProfileList` — generic reorderable profile list container (`<T extends { id: string }>`) encapsulating top-of-list add with primary-input focus, inline `Move Up`/`Move Down` reorder controls with boundary disable states and focus retention, `Primary for ATS` badge on index 0, single-item inline undo banner with optional snapshot cloning (`cloneItem`), clamped-index restoration, `resetUndoToken` clearing, `Dismiss`, entry-specific ARIA labels, and polite `LiveStatus` announcements.
- `ReorderableProfileList.tsx:ReorderableProfileListProps` — generic props contract for configuring `ReorderableProfileList` copy, item creation/cloning, summary formatting, undo banner labels, and `renderFields`.
- `ReorderableProfileList.tsx:ReorderableProfileListFieldRenderProps` — callback payload (`{ item, onUpdate, registerPrimaryInputRef }`) passed to `renderFields`.
- `ExperienceList.tsx:ExperienceList` — dynamic list editor for `ExperienceEntry[]` delegating reorder, focus, live announcements, undo banner (with `bullets` cloning), and card chrome to `ReorderableProfileList`, while rendering work-experience fields, current-role toggle, and newline-delimited bullets with `onBlur` normalization.
- `ExperienceList.tsx:ExperienceListProps` — props contract (`items`, `onChange`, optional `resetUndoToken`).
- `ExperienceList.tsx:parseRawBullets` / `normalizeBullets` — helpers for parsing newline-delimited bullet input and trimming/removing empty bullets on textarea `onBlur` and on save.
- `EducationList.tsx:EducationList` — dynamic list editor for `EducationEntry[]` delegating reorder, focus, live announcements, undo banner, and card chrome to `ReorderableProfileList`, while rendering school, degree, field of study, dates, and GPA fields.
- `EducationList.tsx:EducationListProps` — props contract (`items`, `onChange`, optional `resetUndoToken`).
- `EeoSection.tsx:EeoSection` — local-only Equal Employment Opportunity selector card (`gender`, `hispanicLatino`, `raceEthnicity`, `sexualOrientation`, `veteranStatus`, `disabilityStatus`).
- `EeoSection.tsx:EeoSectionProps` — props contract (`eeo`, `onChange`).

## Invariants
- Editing `firstName` or `lastName` in `ProfileForm` automatically recomputes `personal.fullName`.
- Editing `Compensation Expectations` keeps `applicationDefaults.salaryExpectation` and `workAuthorization.salaryExpectation` synchronized.
- `ProfileForm` derives US work-authorization field requirements from `isNonUsCountry(draft.personal.country)`: `authorizedInUS` and `requiresSponsorship` are required for US or empty `country` values and optional for non-US countries, where the card displays a header note, a skip info banner, and updated helper text.
- Toggling `current` on an `ExperienceEntry` sets `endDate` to `"Present"` when enabled (and clears `"Present"` when disabled) and disables the End Date input while active.
- Blurring the highlights textarea in `ExperienceList` runs `normalizeBullets` and updates the entry when trimming/dropping empty lines changes the bullet list.
- `ProfileForm` renders the "Import from Resume" banner only when `profile.variants.length === 0`, and routes LinkedIn `.pdf`/`.zip` imports through `ProfileDiffView` before overwriting profile fields (showing an info toast when no new fields are detected). While reviewing a pending LinkedIn diff, `ProfileForm` guards apply re-entry and `Cancel Import` (`onKeepCurrent`) with `applyingLinkedInDiffRef` and passes `saving`, `error={linkedInDiffError}`, and `onDismissError` to `ProfileDiffView`.
- `ProfileForm` preserves unsaved dirty edits when the incoming `profile` prop changes externally: if `draft` differs from the last synced profile (and does not match the incoming `profile`), local edits remain intact and an inline conflict banner offers `Reload latest` (replaces `draft` with the incoming `profile`) and `Keep editing` (keeps `draft` and dismisses the banner). When clean (or already equal to the incoming `profile`), `draft` syncs immediately.
- The sticky unsaved-changes bar (`Reset` / `Save Profile`) appears only when `isDirty` is `true`—either `draft` differs from `profile` or pending `countryInput` / `skillInput` chip tokens are non-empty; `handleSave` auto-commits pending `countryInput` and `skillInput` tokens via `mergeUniqueTokens` before persisting. `Reset` is disabled while saving and opens a destructive `ConfirmDialog` (`"Discard unsaved profile changes?"`, closing automatically when `isDirty` becomes `false`) before discarding unsaved edits, pending chip inputs, and active section undo banners. `ProfileForm` reports `isDirty` to parents via `onDirtyChange` (resetting to `false` on unmount) and registers a `beforeunload` guard while dirty.
- Save failures on the main profile form are handled non-destructively via `formatProfileSaveError` (distinguishing `ZodError` validation errors, storage quota errors, and generic failures): local edits are preserved, a persistent danger toast (`durationMs: 0`) is displayed, and `ProfileFormHandle.save()` resolves to `false`. LinkedIn diff save failures are formatted via `formatLinkedInDiffSaveError` (surfacing the first mapped `ZodError` field message or falling back to `formatProfileSaveError`) and rendered inline via `ProfileDiffView` (`saving`, `error={linkedInDiffError}`, `onDismissError`) instead of relying only on a danger toast.
- EEO fields are strictly local-only and never transmitted to external AI providers.

## Side Effects
- `ProfileForm` normalizes experience bullets (`normalizeBullets`), persists the updated `CandidateProfile` to local storage via `localStore.setProfile`, updates sync refs, and invokes `onSaved`.
- Parses selected LinkedIn `.pdf`/`.zip` files via `parseLinkedInImportFile` and persists applied diff updates via `localStore.setProfile` and `onSaved`.
- Invokes `onImportResume` from the empty-vault banner, falling back to setting `window.location.hash = "#vault"` when `onImportResume` is omitted.
- Registers and cleans up a `window` `beforeunload` event listener whenever `isDirty` is `true`.
- Invokes `onDirtyChange` when dirty state changes and on unmount.

## Verification
```bash
bun test
```
