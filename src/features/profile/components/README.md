# Profile Feature Components (`src/features/profile/components`)

## Overview
Provides the Master Candidate Profile editor covering personal information, work authorization, application defaults, work experience, education, and local-only EEO disclosures.

## Interface
- `ProfileForm.tsx:ProfileForm` — top-level profile editor with dirty-state detection, sticky save/reset bar, and local persistence.
- `ProfileForm.tsx:ProfileFormProps` — props contract (`profile`, `onSaved`).
- `ExperienceList.tsx:ExperienceList` — dynamic list editor for `ExperienceEntry[]` (add, update, remove, current-role toggle, newline-delimited bullets).
- `ExperienceList.tsx:ExperienceListProps` — props contract (`items`, `onChange`).
- `EducationList.tsx:EducationList` — dynamic list editor for `EducationEntry[]` (add, update, remove).
- `EducationList.tsx:EducationListProps` — props contract (`items`, `onChange`).
- `EeoSection.tsx:EeoSection` — local-only Equal Employment Opportunity selector card (`gender`, `raceEthnicity`, `veteranStatus`, `disabilityStatus`).
- `EeoSection.tsx:EeoSectionProps` — props contract (`eeo`, `onChange`).

## Invariants
- Editing `firstName` or `lastName` in `ProfileForm` automatically recomputes `personal.fullName`.
- Editing `Compensation Expectations` keeps `applicationDefaults.salaryExpectation` and `workAuthorization.salaryExpectation` synchronized.
- Toggling `current` on an `ExperienceEntry` sets `endDate` to `"Present"` when enabled (and clears `"Present"` when disabled) and disables the End Date input while active.
- `ProfileForm` resets its local `draft` whenever the incoming `profile` prop changes; the sticky unsaved-changes bar appears only when `draft` differs from `profile`.
- EEO fields are strictly local-only and never transmitted to external AI providers.

## Side Effects
- `ProfileForm` persists the updated `CandidateProfile` to local storage via `localStore.setProfile` and invokes `onSaved`.

## Verification
```bash
bun test
```
