# Domain Features (`src/features`)

## Overview
Colocated domain feature modules powering the PipoApply Dashboard and Side Panel UI. Each feature encapsulates its own React components and domain-specific utilities while persisting state through `src/core/storage` (`localStore`, `blobVault`) and `src/core/schema`.

## Interface
- `aggregator/README.md` (`aggregator/components/JobDiscoverySkeleton.tsx:JobDiscoverySkeleton`, `aggregator/components/JobDiscoveryView.tsx:JobDiscoveryView`, `aggregator/components/JobInspectorPane.tsx:JobInspectorPane`, `aggregator/components/CountrySelect.tsx:CountrySelect`, `aggregator/utils/boardFetchers.ts`, `aggregator/utils/jobPipeline.ts`) — Local-first Job Discovery from ATS watchlists and public boards with local skill scoring and 1-click Tab Queue integration.
- `ai/README.md` (`ai/components/index.ts:AiProvidersView`, `OllamaCorsHelper`, `OLLAMA_CORS_ENV`, `ai/modelCatalogCache.ts`) — BYOK and local LLM provider configuration, session-cached model discovery, and Ollama CORS remediation.
- `dictionary/README.md` (`dictionary/components/DictionaryView.tsx:DictionaryView`, `DictionaryRow.tsx:DictionaryRow`) — Q&A Dictionary CRUD and search for recurring ATS questions.
- `history/README.md` (`history/components/HistoryView.tsx:HistoryView`, `history/components/AddJobModal.tsx:AddJobModal`, `history/components/HistoryDetailDrawer.tsx:HistoryDetailDrawer`, `DuplicateWarningBanner.tsx:DuplicateWarningBanner`, `history/utils/historyDedup.ts:findDuplicateApplication`) — Application history table, manual job entry modal, slide-over detail drawer, and 3-tier URL/job-key/role duplicate detection.
- `onboarding/README.md` (`onboarding/components/OnboardingWizard.tsx:OnboardingWizard`, `onboarding/components/ProfileStrengthCard.tsx:ProfileStrengthCard`) — 3-step first-run onboarding wizard and Profile Strength readiness card.
- `permissions/README.md` (`permissions/components/AllowedSitesView.tsx:AllowedSitesView`) — Built-in ATS host display and custom Chrome host-permission revocation.
- `profile/README.md` (`profile/components/ProfileForm.tsx:ProfileForm`, `ExperienceList.tsx:ExperienceList`, `EducationList.tsx:EducationList`, `EeoSection.tsx:EeoSection`, `profile/utils/linkedinImport.ts`) — Master Candidate Profile editor with LinkedIn PDF/ZIP import, dirty-state tracking, and local-only EEO fields.
- `queue/README.md` (`queue/components/index.ts:TabQueueView`) — Batch job URL ingestion and sequential tab-queue controls.
- `settings/README.md` (`settings/components/SettingsView.tsx:SettingsView`, `JsonBackupPanel.tsx:JsonBackupPanel`, `settings/components/AggregatorKeysPanel.tsx`, `settings/components/QuarantineRecovery.tsx`) — Theme/behavior settings, aggregator API keys, quarantine recovery, non-secret JSON backup export/import, and local data wipe.
- `vault/README.md` (`vault/components/ResumeVaultView.tsx:ResumeVaultView`, `vault/components/ProfileDiffPromptModal.tsx:ProfileDiffPromptModal`, `ProfileDiffModal.tsx:ProfileDiffView`, `vault/hooks/useResumeProfileDiffFlow.ts:useResumeProfileDiffFlow`, `vault/utils/pdfParser.ts:parsePdfResume`, `vault/utils/docxParser.ts`, `vault/utils/zipReader.ts`, `vault/utils/resumeImport.ts`, `markdownParser.ts:parseMarkdownResume`, `profileDiff.ts:computeProfileDiff`) — Resume Vault PDF/DOCX/Markdown ingestion, IndexedDB blob storage, and interactive Master Profile diffing.

## Invariants
- All candidate data, EEO disclosures, API keys, and resume PDFs remain strictly local (`chrome.storage.local` via `localStore` and IndexedDB via `blobVault`).
- Destructive actions (deleting dictionary entries, history entries, resume variants, revoking custom granted origins, or clearing all local data) are gated behind `ConfirmDialog`.
- Extension API calls (`chrome.runtime`, `chrome.permissions`, `chrome.tabs`) guard against undefined `chrome` globals so views degrade safely in standalone or test environments.
- Domain utilities (`history/utils/historyDedup.ts`, `vault/utils/markdownParser.ts`, `vault/utils/profileDiff.ts`, and `parseResumeText`) are pure and deterministic.

## Side Effects
- Reads and writes extension state via `localStore` and `blobVault`.
- Communicates with the background service worker via `chrome.runtime.sendMessage` (`TEST_AI_CONNECTION`, `QUEUE_*`, `PARSE_RESUME_AI`, `AGGREGATOR_REFRESH`, `AGGREGATOR_RESCORE`, `LOG_APPLICATION`, `UNREGISTER_CUSTOM_ORIGIN_SCRIPT`).
- Interacts with browser APIs (`chrome.permissions`, `chrome.tabs`, `navigator.clipboard`, `window.sessionStorage`, `URL.createObjectURL`, and document theme attributes).

## Verification
```bash
bun test
```
