# Profile Feature (`src/features/profile`)

## Overview
Domain feature module for editing and persisting the user's Master Candidate Profile used as the primary data source for ATS form autofill.

## Interface
- `components/ProfileForm.tsx:ProfileForm` — master profile form with personal info, work authorization, application defaults, and sticky unsaved-changes bar.
- `components/ProfileForm.tsx:ProfileFormProps` — props interface for `ProfileForm`.
- `components/ExperienceList.tsx:ExperienceList` — work history list editor.
- `components/EducationList.tsx:EducationList` — education history list editor.
- `components/EeoSection.tsx:EeoSection` — local-only EEO disclosure fields.

## Invariants
- `personal.fullName` stays derived from `firstName` and `lastName`.
- Salary expectations stay mirrored between `applicationDefaults` and `workAuthorization`.
- EEO data is stored locally only and never sent to external AI providers.

## Side Effects
- Persists `CandidateProfile` via `localStore.setProfile`.

## Verification
```bash
bun test
```
