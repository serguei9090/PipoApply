# PipoApply — 4-Phase `/swarm` Implementation Plan (`IMPLEMENTATION_PLAN.md`)

> **Historical Snapshot:** This document is a pre-implementation blueprint preserved for historical context. For live contracts and current architecture, see [`scripts/README.md`](../../scripts/README.md), [`src/core/messaging/README.md`](../../src/core/messaging/README.md), and [`src/README.md`](../../src/README.md).
>
> **Key drifts from the shipped implementation:**
> - **Blueprint directories:** Only `public/icons/` remains unshipped (`src/features/aggregator/` and `tests/e2e/` are now shipped), and the manifest build script moved from `scripts/compile-extension.cjs` to `scripts/compile-extension.js`.
> - **Manifest & permissions (Section 2.2):** `scripts/compile-extension.js` ships `tabGroups`, `alarms`, AI provider `host_permissions`, and Workday (`*://*.myworkdayjobs.com/*`) in both `host_permissions` and `content_scripts` (driven by `src/core/permissions/originRegistry.json`) rather than phasing them separately.
> - **Message protocol (Section 3):** `src/core/messaging/protocol.ts` defines an expanded discriminated union (`PipoMessageSchema`) beyond the 11 message types originally drafted below.

* **Author:** serguei9090
* **Date:** 2026-12-15
* **References:** [concepts_brief.md](../../concepts_brief.md), [DESIGN.md](./DESIGN.md)

---

## 1. Repository & Folder Blueprint

```text
PipoApply/
├── GEMINI.md
├── concepts_brief.md
├── docs/
│   └── designs/
│       ├── DESIGN.md
│       └── IMPLEMENTATION_PLAN.md
├── package.json                      # bun, React 19, TS, Vite 6, Tailwind v4, esbuild, Zod, pdfjs-dist, Biome
├── tsconfig.json
├── biome.json
├── vite.config.ts                    # Multi-entry (sidepanel.html, dashboard.html) + esbuild closeBundle plugin
├── scripts/
│   └── compile-extension.cjs         # Emits dist/manifest.json + verifies required dist artifacts
├── sidepanel.html
├── dashboard.html
├── public/
│   └── icons/                        # Real 16x16, 48x48, 128x128 PNG icons (or omitted from manifest until generated)
├── src/
│   ├── styles/
│   │   └── tokens.css                # Single source of truth for all colors, typography, light/dark, :host Shadow DOM
│   ├── core/                         # Zero React imports; pure TypeScript + Zod
│   │   ├── schema/
│   │   │   ├── profileSchema.ts      # CandidateProfile, ResumeVariant
│   │   │   ├── dictionarySchema.ts   # DictionaryEntry
│   │   │   ├── historySchema.ts      # ApplicationHistoryEntry
│   │   │   ├── settingsSchema.ts     # ExtensionSettings (theme, AI config)
│   │   │   ├── queueSchema.ts        # QueueState (Phase 3)
│   │   │   └── fieldSchema.ts        # Shared DetectedField IR
│   │   ├── messaging/
│   │   │   └── protocol.ts           # Discriminated union Zod message contracts
│   │   ├── storage/
│   │   │   ├── localStore.ts         # Typed chrome.storage.local wrapper + schemaVersion: 1 migrations
│   │   │   ├── blobVault.ts          # Extension-origin IndexedDB (pipoapply-vault) for PDF blobs
│   │   │   └── backupJson.ts         # Portable JSON export/import validator
│   │   ├── engine/
│   │   │   ├── domDistiller.ts       # Extracts DetectedField IR from DOM (labels, ARIA, required, maxLength)
│   │   │   ├── humanFiller.ts        # React/Vue/Angular-safe native setters + 60-140ms jitter + DataTransfer PDF
│   │   │   ├── comboboxFiller.ts     # React-Select & ARIA combobox click/type/MutationObserver option matcher
│   │   │   ├── dictionaryMatcher.ts  # 3-tier deterministic match precedence
│   │   │   ├── confirmationWatcher.ts# High-precision filled -> submitted confirmation detector
│   │   │   ├── mutationWatcher.ts    # Multi-step ATS transition detector (Phase 3)
│   │   │   └── adapters/
│   │   │       ├── types.ts          # AtsAdapter interface
│   │   │       ├── greenhouse.ts
│   │   │       ├── lever.ts
│   │   │       ├── ashby.ts
│   │   │       ├── generic.ts        # Fallback heuristic adapter
│   │   │       └── workday.ts        # Phase 3
│   │   ├── ai/                       # Phase 2
│   │   │   ├── providerFactory.ts    # Direct fetch() + Zod (Gemini, OpenRouter, OpenAI-compat, Ollama, Anthropic)
│   │   │   ├── jsonParser.ts         # Fixed cleanAndParseJson + Zod.safeParse
│   │   │   └── promptBuilders.ts     # Resume structuring & open-ended field drafting (excludes EEO)
│   │   └── queue/                    # Phase 3
│   │       └── tabQueueEngine.ts     # Persisted queueState + chrome.alarms + chrome.tabs.group
│   ├── components/
│   │   ├── ui/                       # Layer 1: Domain-agnostic primitives
│   │   └── common/                   # Layer 2: Shared composites
│   ├── features/                     # Layer 3: Domain-colocated vertical slices
│   │   ├── profile/components/
│   │   ├── vault/{components,utils}/ # pdfParser.ts (pdfjs-dist), markdownParser.ts
│   │   ├── dictionary/components/
│   │   ├── history/{components,utils}/# canonicalUrl, jobKey, roleFingerprint dedup
│   │   ├── permissions/components/   # Allowed custom domains manager
│   │   ├── settings/components/
│   │   ├── ai/components/            # Phase 2
│   │   ├── queue/components/         # Phase 3
│   │   └── aggregator/{components,utils}/ # Phase 4
│   └── entrypoints/
│       ├── background.ts             # MV3 Service Worker (Frame Election, PDF base64 bridge, sidePanel behavior)
│       ├── content.ts                # Content script entry point (message listener, fill runner)
│       ├── contentOverlay.tsx        # Shadow DOM overlay host + adoptedStyleSheets(tokens.css + overlay.css)
│       ├── overlay.css               # Scoped Shadow DOM styles referencing tokens.css variables
│       ├── sidepanel/                # main.tsx + SidePanelApp.tsx
│       └── dashboard/                # main.tsx + DashboardApp.tsx
└── tests/
    ├── fixtures/                     # Sanitized HTML snapshots (greenhouse.html, lever.html, ashby.html)
    ├── unit/                         # Bun unit tests per core module
    └── e2e/                          # Chrome for Testing verification scripts
```

---

## 2. MV3 Build & Manifest Contract

### 2.1 `vite.config.ts` (Multi-Entry + `esbuild` `closeBundle`)
* **Vite HTML inputs:** `sidepanel.html` and `dashboard.html` via `build.rollupOptions.input`.
* **`closeBundle()` plugin (reusing `AI-Bookmark-Manager` pattern):**
  1. Bundle `src/entrypoints/background.ts` -> `dist/background.js` (`format: "iife"`, `target: "chrome120"`).
  2. Bundle `src/entrypoints/content.ts` -> `dist/content.js` (`format: "iife"`, `target: "chrome120"`, `loader: { ".css": "text" }` so `tokens.css` and `overlay.css` inline cleanly for `shadowRoot.adoptedStyleSheets`).
  3. Copy `node_modules/pdfjs-dist/build/pdf.worker.min.mjs` -> `dist/pdf.worker.min.mjs`.

### 2.2 `dist/manifest.json` (Emitted by `scripts/compile-extension.cjs`)
* `manifest_version: 3`
* `action: {}` (no `default_popup` — required so `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` works on toolbar click)
* `side_panel: { default_path: "sidepanel.html" }`
* `background: { service_worker: "background.js" }`
* `permissions`:
  * Phase 1–2: `["storage", "unlimitedStorage", "sidePanel", "tabs", "scripting"]`
  * Phase 3 adds: `"tabGroups"`, `"alarms"`
* `host_permissions`:
  * Phase 1: `["*://*.greenhouse.io/*", "*://*.lever.co/*", "*://*.ashbyhq.com/*"]`
  * Phase 2 adds: AI provider endpoints (`https://generativelanguage.googleapis.com/*`, `https://openrouter.ai/*`, `https://api.openai.com/*`, `https://api.anthropic.com/*`, `http://localhost:11434/*`, `http://localhost:1234/*`)
  * Phase 3 adds: `"*://*.myworkdayjobs.com/*"`
* `optional_host_permissions`: `["https://*/*"]` (requested synchronously in the Side Panel click handler before any `await` for unknown custom career domains)
* `content_scripts`: `[{ matches: ["*://*.greenhouse.io/*", "*://*.lever.co/*", "*://*.ashbyhq.com/*"], js: ["content.js"], all_frames: true, run_at: "document_idle" }]`
* `web_accessible_resources`: `[{ resources: ["pdf.worker.min.mjs"], matches: ["<all_urls>"] }]`

---

## 3. Canonical Schemas & Message Protocol

All `chrome.storage.local` roots carry `schemaVersion: 1`:
* `profile`: `CandidateProfile` (`personal`, `workAuthorization`, `experience[]`, `education[]`, `eeo`, `variants: ResumeVariant[]`, `activeVariantId`)
* `dictionary`: `DictionaryEntry[]` (`id`, `normalizedLabel`, `keywords[]`, `answerValue`, `fieldType`, `createdAt`, `usageCount`)
* `history`: `ApplicationHistoryEntry[]` (`id`, `canonicalUrl`, `jobKey`, `roleFingerprint`, `company`, `role`, `atsPlatform`, `resumeVariantId`, `status: "filled" | "submitted" | "interview" | "rejected" | "archived"`, `createdAt`, `updatedAt`, `notes`)
* `settings`: `ExtensionSettings` (`theme: "system" | "light" | "dark"`, `aiProvider`, `models`, `apiKeys` [local only])
* `queueState` *(Phase 3)*: `QueueState` (`groupId`, `items[]`, `activeIndex`, `status`, `nextRunAt`)

**Typed Message Bus (`src/core/messaging/protocol.ts`):**
* `SCAN_FRAME` / `SCAN_RESULT` (for Service Worker Frame Election across `all_frames: true`)
* `FILL_FRAME` / `FILL_PROGRESS` / `FILL_COMPLETE` / `CANCEL_FILL`
* `GET_RESUME_FILE` (returns `{ fileName, mimeType, base64Chunks[] }` from extension-origin `IndexedDB`)
* `SAVE_DICTIONARY_ENTRY`
* `LOG_APPLICATION` / `UPDATE_APPLICATION_STATUS`
* `ASK_AI_DRAFT` *(Phase 2, over long-lived `chrome.runtime.connect` port)*

---

## 4. Phased `/swarm` Execution Breakdown

Each phase is split into **Wave 0 (Coordinator shared contracts)** -> **Wave 1 (Parallel Swarm Workers with strictly disjoint file ownership)** -> **Wave 2 (Integration & Verification Gate)**.

### Phase 1 — Core Foundation, Multi-Resume Vault, History & Deterministic Autofill
**Goal:** Loadable MV3 extension that parses PDF & `.md` resumes, stores binary PDFs in `IndexedDB`, tracks Application History with URL/`jobKey` + `(company, role)` dedup and JSON backup/restore, and fills Greenhouse, Lever, Ashby (+ generic fallback) forms with Shadow DOM `+ Save` chips.

* **Wave 0 (Coordinator):**
  * Initialize `bun` project, `package.json`, `tsconfig.json`, `biome.json`, `vite.config.ts`, `scripts/compile-extension.cjs`, `sidepanel.html`, `dashboard.html`, `src/styles/tokens.css`, `src/core/schema/*`, `src/core/messaging/protocol.ts`.
* **Wave 1 (4 Parallel Swarm Workers — zero file overlap):**
  1. **`worker-storage-vault`**
     * *Owns:* `src/core/storage/*`, `src/features/vault/utils/*`, `src/features/history/utils/*`, `tests/unit/storage.test.ts`, `tests/unit/parsers.test.ts`
     * *Delivers:* `localStore.ts` (`schemaVersion: 1`), `blobVault.ts` (`pipoapply-vault` IndexedDB + base64 encoder/chunker with 15 MB guard), `backupJson.ts` (Zod-validated JSON export/import), `pdfParser.ts` (`pdfjs-dist` with `chrome.runtime.getURL("pdf.worker.min.mjs")`), `markdownParser.ts`, and `historyDedup.ts` (`canonicalUrl`, `jobKey`, `roleFingerprint`).
  2. **`worker-ats-engine`**
     * *Owns:* `src/core/engine/*`, `tests/fixtures/{greenhouse,lever,ashby}.html`, `tests/unit/engine.test.ts`
     * *Delivers:* `domDistiller.ts` (`DetectedField` IR), `humanFiller.ts` (React/Angular-safe native setters, 60–140ms jitter, non-focus-stealing, `DataTransfer` PDF attach, cancel support), `comboboxFiller.ts` (React-Select & ARIA comboboxes), `dictionaryMatcher.ts` (exact -> alias -> keyword+type), `confirmationWatcher.ts`, and `adapters/{greenhouse,lever,ashby,generic}.ts`.
  3. **`worker-mv3-runtime`**
     * *Owns:* `src/entrypoints/background.ts`, `src/entrypoints/content.ts`, `src/entrypoints/contentOverlay.tsx`, `src/entrypoints/overlay.css`
     * *Delivers:* Service Worker with `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`, Frame Election across `all_frames: true`, `GET_RESUME_FILE` bridge, history auto-log/upgrade, content script runner, and Shadow DOM overlay using `adoptedStyleSheets` (`tokens.css` + `overlay.css`) with focused-field `+ Save` chip.
  4. **`worker-ui-shell`**
     * *Owns:* `src/components/ui/*`, `src/components/common/*`, `src/features/{profile,vault,dictionary,history,permissions,settings}/components/*`, `src/entrypoints/sidepanel/*`, `src/entrypoints/dashboard/*`
     * *Delivers:* Complete 3-layer UI following `DESIGN.md`: Side Panel (variant switcher, duplicate banner, on-demand custom-domain permission button, Fill Page + progress/cancel, missing-field jumper, Mark Submitted) and Full-Page Dashboard (Profile, Resume Vault, Dictionary, History, Allowed Sites manager, JSON Backup & Settings).
* **Wave 2 (Integration & Verification Gate):**
  * Run `bun run lint` (`tsc --noEmit`), `biome check --write .`, `bun test`, and `bun run build:extension`.
  * Load `dist/` as an unpacked extension in Chrome (see [`README.md`](../../README.md) Quickstart): open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `dist/` folder.
  * Verify against local `tests/fixtures/{greenhouse,lever,ashby}.html`: PDF attachment, React-Select combobox, Shadow DOM `+ Save` chip, duplicate URL warning, and JSON export/import round-trip.

### Phase 2 — Pluggable AI Module (Direct `fetch()` + Zod)
**Goal:** Optional BYOK / local AI for messy PDF structuring and inline `✨ Ask AI` field drafting.
* **Wave 1 (2 Parallel Swarm Workers):**
  1. **`worker-ai-core`** (*Owns:* `src/core/ai/*`, `tests/unit/ai.test.ts`): Direct `fetch()` adapters for Gemini Free Tier, OpenRouter, OpenAI-compatible/LM Studio/Custom, Local Ollama, and Anthropic (`/v1/messages` with `anthropic-dangerous-direct-browser-access: true` + `anthropic-version: 2023-06-01`), fixed `cleanAndParseJson` (first `{` to last `}` before nested fallback) + `Zod.safeParse()`, and prompt builders that strictly exclude EEO fields.
  2. **`worker-ai-ui`** (*Owns:* `src/features/ai/*`, wiring `✨ Ask AI` chip in `contentOverlay.tsx` + `chrome.runtime.connect` streaming port in `background.ts`): Provider setup cards, "Test Connection" button, Ollama `403` CORS copy-paste helper (`OLLAMA_ORIGINS=chrome-extension://*`), and AI-enhanced PDF parse toggle in Resume Vault.
* **Verification Gate:** Unit tests for JSON cleaning/Zod validation + mocked provider responses; live "Test Connection" and `✨ Ask AI` draft verified in Chrome for Testing.

### Phase 3 — Tab-Group Batch Queue & Workday Multi-Step ATS
**Goal:** Safe, non-blocking batch application workflow and multi-step ATS support.
* **Wave 1 (3 Parallel Swarm Workers):**
  1. **`worker-queue-bg`** (*Owns:* `src/core/queue/*`, queue handlers in `background.ts`): Persisted `queueState` in `chrome.storage.local`, `chrome.tabs.group` ("PipoApply Queue"), `chrome.alarms` 3–8s randomized per-domain cooldowns, non-blocking `NEEDS_USER_CHECK` badge counter on CAPTCHA/login/missing required fields.
  2. **`worker-workday-adapter`** (*Owns:* `src/core/engine/adapters/workday.ts`, `src/core/engine/mutationWatcher.ts`, `tests/fixtures/workday.html`): Multi-step DOM divergence detection without URL reloads + Workday combobox/date/repeater handling.
  3. **`worker-queue-ui`** (*Owns:* `src/features/queue/*`): Queue URL input, per-item status badges, pause/resume/clear controls in Dashboard and Side Panel.
* **Verification Gate:** Queue state survives manual Service Worker termination in `chrome://extensions`; Workday multi-step fixture triggers re-scan cleanly.

### Phase 4 — Job Aggregator & Polish
**Goal:** Read-only job discovery, local skill match scoring, and 1-click send to Tab Queue.
* **Wave 1 (2 Parallel Swarm Workers):**
  1. **`worker-aggregator-core`** (*Owns:* `src/features/aggregator/utils/*`): Read-only board extractors (Greenhouse/Lever/Ashby public boards, read-only LinkedIn job listing metadata) + local skill-overlap scorer against `ResumeVariant.skills`.
  2. **`worker-aggregator-ui`** (*Owns:* `src/features/aggregator/components/*`): Scored job list with duplicate-history filter and 1-click "Send to Tab Queue", plus optional DOCX import if desired.
* **Verification Gate:** End-to-end build, full `bun test` suite, and Chrome for Testing smoke test across all 4 phases.

---

## 5. MV3 Pitfalls Guardrail Checklist (Mandatory for All Workers)

* Never rely on `activeTab` from a Side Panel button click — use `host_permissions` + synchronous `chrome.permissions.request()` from `optional_host_permissions`.
* Use `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` (never `openPanelOnActionIconClick`) and omit `action.default_popup`.
* Never store mutable state in Service Worker global variables — persist in `chrome.storage.local` / `chrome.storage.session` and use `chrome.alarms` instead of `setTimeout`.
* Never send raw `Blob` / `Uint8Array` over `chrome.runtime.sendMessage` — use base64 (chunked if > 4 MB).
* Never load remote scripts or workers — bundle `pdf.worker.min.mjs` locally in `dist/`.
* Never reference icon files in `manifest.json` unless those exact PNG files exist in `dist/`.
