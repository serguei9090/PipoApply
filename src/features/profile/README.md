# Profile Feature (`src/features/profile`)

## Overview
Domain feature module for editing and persisting the user's Master Candidate Profile used as the primary data source for ATS form autofill.

## Interface
- `components/ProfileForm.tsx:ProfileForm` — master profile form with optional `ref` prop for its imperative save handle, personal info, work authorization, application defaults, `Import from LinkedIn` (.pdf / .zip) diff merge flow, inline `Import from Resume` banner when no resume variants exist, dirty-state protection, external-update conflict banner, `beforeunload` guard, and `StickyActionBar` unsaved-changes bar.
- `utils/linkedinImport.ts:parseLinkedInImportFile` — parses LinkedIn Save to PDF exports and LinkedIn data archive ZIPs (`Profile.csv`, `Positions.csv`, `Education.csv`) into a `ProfilePatch`.
- `components/ProfileForm.tsx:ProfileFormHandle` — imperative ref handle (`{ save: () => Promise<boolean>; focusSection: (sectionId: ProfileStrengthSectionId) => void }`) allowing parent navigation shells (`DashboardApp`) to save unsaved profile edits before switching sections and to focus matching profile section cards.
- `components/ProfileForm.tsx:PROFILE_SECTION_HIGHLIGHT_DURATION_MS` — auto-clear timeout duration (`6000` ms) for the `focusSection` arrival highlight.
- `components/ProfileForm.tsx:ProfileFormProps` — props interface for `ProfileForm` (`profile`, `onSaved`, optional `onDirtyChange`, optional `onImportResume`, optional `ref`).
- `components/ReorderableProfileList.tsx:ReorderableProfileList`, `components/ReorderableProfileList.tsx:ReorderableProfileListProps`, `components/ReorderableProfileList.tsx:ReorderableProfileListFieldRenderProps` — generic reorderable profile list container with `<fieldset>`/`sr-only` `<legend>` item grouping, inline undo banner, focus restoration, and polite `LiveStatus` announcements.
- `components/ExperienceList.tsx:ExperienceList` — work history list editor.
- `components/EducationList.tsx:EducationList` — education history list editor.
- `components/EeoSection.tsx:EeoSection` — local-only EEO disclosure fields.

## Invariants
- `personal.fullName` stays derived from `firstName` and `lastName`.
- Salary expectations stay mirrored between `applicationDefaults` and `workAuthorization`.
- US work-authorization fields (`authorizedInUS` and `requiresSponsorship`) in `ProfileForm` are conditionally required via `isNonUsCountry(draft.personal.country)`: required for US or empty `country` values and optional (with a header note, skip info banner, and updated helper text) for non-US countries.
- Dirty local edits in `ProfileForm` are never overwritten by external `profile` prop updates; instead, a conflict banner surfaces `Reload latest` and `Keep editing` actions.
- Unsaved edits render the shared `StickyActionBar` unsaved-changes bar (`Reset` / `Save Profile`), trigger `onDirtyChange(true)` for parent navigation guards, and activate a browser `beforeunload` guard until saved or reset.
- Save errors (`formatProfileSaveError` handling `ZodError`, storage quota, and generic failures) keep local edits intact, map `ZodError` issues to inline field errors when paths match form inputs, show a persistent danger toast, and return `false` from `ProfileFormHandle.save()`. Non-empty malformed emails or URLs fail inline validation on blur and block save while focusing the first invalid input; saving with missing required core fields still persists locally and displays a warning toast explaining that autofill is paused.
- EEO data is stored locally only and never sent to external AI providers.

## Side Effects
- Persists `CandidateProfile` via `localStore.setProfile` (with normalized experience bullets) and notifies `onSaved`.
- Registers and removes a `window` `beforeunload` listener while unsaved edits exist, and reports dirty state via `onDirtyChange`.

## Verification
```bash
bun test
```
