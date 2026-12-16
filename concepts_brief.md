# PipoApply — Local-First Chrome MV3 Resume Autofill & Job Application Extension

> **Historical Snapshot:** This document is a pre-build architectural brief preserved for design rationale and historical context. Live repository structure and runtime contracts are governed by [`README.md`](./README.md) and [`src/README.md`](./src/README.md). Notable drifts from this snapshot include `src/features/autofill/` and `src/features/aggregator/`, which were not shipped, and the move of custom-field save/AI actions into the Side Panel rather than inline page chips.

* **Author:** serguei9090
* **Date:** 2026-12-15
* **Review Note:** Synthesized across all 7 Goldfish lenses (`egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`) by `egm-synthesizer` in-process (subagent nesting unavailable in this harness), grounded against the external extension architecture specification and the `AI-Bookmark-Manager` reference project (read-only reference).

---

## Overview

PipoApply is a 100% local-first Chrome Manifest V3 extension (React 19, TypeScript, Vite, esbuild, Tailwind v4, Biome, Zod) that fills job application forms on Applicant Tracking Systems (ATS) without a cloud backend, without auto-submitting, and without automating LinkedIn.

All candidate data, resume files, learned field answers, API keys, and application history remain on the user's machine, with **JSON export/import** as the portable database backup/restore format. The project is structured into four phases designed for `/swarm` execution:

1. **Phase 1 — Core Foundation, Multi-Resume Vault, History & Deterministic Autofill:** MV3 scaffold (Vite + esbuild), `CandidateProfile` + multi-resume vault (PDF via local `pdfjs-dist` + Markdown `.md` import, binary PDFs in `IndexedDB`), Application History with canonical URL/`jobKey` deduplication and JSON export/import, full-page Extension Dashboard (profile, resumes, dictionary, history, permissions, settings), and manual-first deterministic autofill with Shadow DOM `+ Save to Dictionary` chips targeting **Greenhouse, Lever, and Ashby** plus a generic heuristic fallback.
2. **Phase 2 — Pluggable AI Module:** Direct `fetch()` + Zod structured output layer supporting **Gemini Free Tier, OpenRouter, OpenAI-compatible/LM Studio/Custom, Local Ollama, and Anthropic (`/v1/messages`)** for AI-assisted PDF structuring and inline `✨ Ask AI` field drafting.
3. **Phase 3 — Tab-Group Batch Queue & Workday/Complex ATS:** Sequential Chrome Tab Group batch processor with persistent queue state, randomized per-domain cooldowns (3–8 seconds), non-blocking `NEEDS_USER_CHECK` handoff on CAPTCHA/login/missing required fields, and multi-step `MutationObserver` support for Workday/iCIMS.
4. **Phase 4 — Job Aggregator & Polish:** Read-only board scrapers, local match scoring against resume variants, 1-click "Send to Tab Queue", and optional polish (e.g., DOCX import if needed).

UI surfaces (Side Panel, Full-Page Dashboard, and In-Page Shadow DOM Overlay) share a single design-token stylesheet (`src/styles/tokens.css`, Slate + Deep Teal light-first palette with Dark Mode toggle) and follow the 3-layer UI hierarchy (`src/components/ui/`, `src/components/common/`, `src/features/<feature>/components/`).

---

## Analysis

### 1. Cross-Origin Iframe Coordination & Frame Election
Greenhouse, Lever, and Ashby forms are frequently embedded inside cross-origin `<iframe>` elements on company career pages. With `all_frames: true`, multiple content scripts run on the same tab.
* **Risk:** Broadcasting `FILL_PAGE` to all frames produces duplicate Shadow DOM overlays, competing status bars, fragmented missing-field counts, and duplicate history entries.
* **Design:** Implement a **Frame Election & Aggregation protocol** in the Service Worker. Each frame reports `{ frameId, url, detectedAts, fieldCount, hasFileInput }` on scan. Only the elected form frame(s) receive `FILL_PAGE` via `chrome.tabs.sendMessage(tabId, msg, { frameId })`. Metadata (company/role) is merged from the top frame when an embedded iframe only exposes a generic title like "Application Form".

### 2. MV3 Permissions, On-Demand Custom Domains & Settings Manager
* **Risk:** Chrome MV3 `activeTab` only grants temporary tab access on a direct toolbar icon click, context menu click, or keyboard shortcut — it does **not** grant access from a button click inside a Side Panel.
* **Design (Option A Locked):**
  * Declare explicit `host_permissions` for known ATS domains (`*://*.greenhouse.io/*`, `*://*.lever.co/*`, `*://*.ashbyhq.com/*`, plus `*://*.myworkdayjobs.com/*` in Phase 3) alongside `"tabs"` and `"scripting"`.
  * Declare `optional_host_permissions: ["https://*/*"]`. When the user clicks "Fill Page" on an unknown custom career site from the Side Panel, call `chrome.permissions.request({ origins: [origin] })` synchronously in the user-gesture handler before any `await` so Chrome shows a 1-click allow prompt.
  * Provide a **Permissions / Allowed Sites** management section inside the full-page Extension Dashboard/Settings (matching the full-page management pattern in `AI-Bookmark-Manager`) so users can view and revoke granted custom domains at any time.

### 3. MV3 Build Pipeline & Shadow DOM Token Injection
* **Design (Vite + esbuild Locked):** Reuse `AI-Bookmark-Manager`'s lightweight **Vite + esbuild** multi-entry build (standard Vite for Side Panel + Dashboard React/Tailwind v4 apps; `esbuild` script for `background.js` and `content.js` IIFE bundles + `manifest.json` emission).
* **Shadow DOM CSS:** Tailwind v4 relies on `@property` and `:root` custom properties that do not cross Shadow DOM boundaries reliably. Define `src/styles/tokens.css` using `:root, :host` and `[data-theme="dark"], :host([data-theme="dark"])`, compile the Shadow DOM stylesheet as an inline CSS string, and attach it via `shadowRoot.adoptedStyleSheets`.

### 4. Storage Split, JSON Backup/Restore & Binary PDF Transfer
* **Storage Split:**
  * `chrome.storage.local` (with `unlimitedStorage`): `profile`, `dictionary`, `settings` (local API keys only — never `chrome.storage.sync`), `history`, and `queueState`. All keys carry `schemaVersion: 1` with a migration hook.
  * `IndexedDB` (`pipoapply-vault`, extension origin only): binary PDF `Blob` / `ArrayBuffer` records keyed by `fileBlobKey`.
* **Portable JSON Backup/Restore:** The Dashboard provides 1-click JSON export/import of the local database (profile, dictionary, application history, and non-secret settings), replacing any need for a complex `v2 reverse-delta undo` stack in Phase 1.
* **Cross-Context PDF Transfer:** Content scripts cannot read the extension's `IndexedDB`, and Chrome `sendMessage` JSON-serializes payloads. The background context reads the PDF from `IndexedDB`, encodes it as base64 (chunked if > 4 MB, with a 15 MB UI guard), and returns it on `GET_RESUME_FILE`. The content script decodes the bytes into `new File([bytes], fileName, { type: "application/pdf" })` and assigns it to `<input type="file">` via `new DataTransfer()`.

### 5. Shared Field IR, Custom Comboboxes & Anti-Bot Cadence
* **Shared IR:** `domDistiller`, `atsAdapters`, `DictionaryEntry` matching, and Phase 2 `✨ Ask AI` all operate on one normalized `DetectedField` schema (`id`, `selector`, `kind`, `label`, `normalizedLabel`, `required`, `maxLength`, `options`, `currentValue`, `filledBy`).
* **Custom Comboboxes:** Greenhouse (React-Select) and Ashby use custom ARIA comboboxes where setting `.value` does nothing. Implement a dedicated combobox strategy (click/focus -> type query -> wait via `MutationObserver` for `[role="option"]` -> fuzzy-match -> click/Enter -> verify). If confidence is low, leave unfilled and mark `needs_manual`.
* **Non-Focus-Stealing Fill:** Apply `60–140ms` randomized delays between fields without scrolling on every field; scroll once at the end to the first unfilled required field, streaming live progress (`14/18 filled`) and a Cancel button to the Side Panel.
* **Inline Chips Without Clutter:** Render `+ Save to Dictionary` only on the currently focused or recently edited unfilled input (skipping long `<textarea>` > 160 chars by default, where `✨ Ask AI` appears in Phase 2).

### 6. Application History & Deduplication
* **Logging & Status Lifecycle:** Running Autofill logs an entry with `status: "filled"`, canonical `url`, `jobKey`, `company`, `role`, `atsPlatform`, `resumeVariantId`, and `timestamp`.
* **High-Precision Upgrade:** Passive upgrade from `filled` -> `submitted` fires only on explicit confirmation signals (`/confirmation`, `/thank-you`, `"application received"`, `"thank you for applying"`), backed by a prominent 1-click **"Mark Submitted"** button in the Side Panel.
* **Deduplication:** Exact match on canonical `url` / `jobKey` (`greenhouse:<id>`, `lever:<org>/<uuid>`, `ashby:<org>/<uuid>`) immediately shows a duplicate warning banner before filling, alongside a lightweight `(company, role)` soft duplicate check when the same role is opened from another URL.

### 7. Local Parsers, AI Hygiene & Reconciled Repo Layout
* **PDF & Markdown Parsers:** Bundle `pdf.worker.min.mjs` locally in `dist/` and reference it via `chrome.runtime.getURL("pdf.worker.min.mjs")` to satisfy MV3 CSP. Treat `.md` resume import as a first-class deterministic parser alongside PDF.
* **AI Provider Hardening (Phase 2):** Fix `AI-Bookmark-Manager`'s `cleanAndParseJson` ordering (try first `{` to last `}` before last `{` to last `}` so nested objects are not sliced out) and validate all outputs with `Zod.safeParse()`. Use `anthropic-dangerous-direct-browser-access: true` + `anthropic-version: 2023-06-01` for Anthropic. Keep a `chrome.runtime.connect` port open during slow Ollama calls so the MV3 Service Worker does not suspend mid-request. Never include EEO fields in AI prompts by default. Use `chrome.alarms` (not `setTimeout`) for Phase 3 cooldowns.
* **Reconciled Repo Layout:**
  * `src/core/` — pure schemas (`Zod`), storage, messaging protocol, AI adapters, ATS adapters (`adapters/{greenhouse,lever,ashby,generic}.ts`), zero React imports.
  * `src/components/ui/` & `src/components/common/` — 3-layer shared React primitives and composites.
  * `src/features/<feature>/` — vertical slices (`vault/`, `profile/`, `dictionary/`, `history/`, `autofill/` *(not shipped)*, `ai/`, `queue/`, `aggregator/` *(not shipped)*).
  * `src/entrypoints/` — thin shells (`sidepanel/`, `dashboard/`, `background.ts`, `content.ts`, `contentOverlay.tsx`).
  * `src/styles/tokens.css` — single color & design-token source of truth.

---

## Goals vs. Non-Goals

### In-Scope Goals
* 100% local-first MV3 extension with zero backend servers and visible local-only / active-AI privacy status.
* Full-page Extension Dashboard for managing profile, multi-resume vault (PDF + `.md`), dictionary, application history, allowed domains, JSON backup/restore, and AI settings.
* Deterministic autofill on **Greenhouse, Lever, Ashby** (Phase 1) + **Workday** (Phase 3) + generic fallback, including React-Select/ARIA comboboxes and cross-origin iframes.
* Self-learning on-demand field dictionary (`+ Save to Dictionary`) with typed match precedence.
* Application History with canonical URL/`jobKey` deduplication, lightweight `(company, role)` soft warning, high-precision confirmation upgrade + manual "Mark Submitted", and JSON export/import.
* Phase 2 direct `fetch()` + Zod AI module (Gemini, OpenRouter, OpenAI-compatible/LM Studio/Custom, Ollama, Anthropic).
* Phase 3 paced Tab-Group queue surviving MV3 Service Worker sleep.
* Phase 4 read-only job aggregator and match scorer.
* Dedicated `DESIGN.md` and phased `/swarm` implementation plan.

### Out-of-Scope Non-Goals
* No cloud backend, user accounts, or `chrome.storage.sync` for API keys/PII.
* No auto-submission of applications.
* No CAPTCHA, Turnstile, or login-wall interaction/bypass.
* No LinkedIn Easy Apply autofill (LinkedIn is read-only discovery in Phase 4 only).
* No CSV import/export or external folder coupling.
* No DOCX parsing in Phase 1 (deferred to Phase 4 if needed).
* No `v2 reverse-delta undo` engine in Phase 1.

---

## Alternatives Weighed

* **Vercel AI SDK (`ai` + provider packages):** Rejected by author in favor of direct `fetch()` + Zod to avoid ~150–250 KB bundle overhead and MV3 Service Worker polyfill issues while still supporting OpenAI-compatible endpoints and Anthropic `/v1/messages`.
* **CRXJS / WXT extension build frameworks:** Rejected in favor of `AI-Bookmark-Manager`'s lightweight **Vite + esbuild** multi-entry build to avoid Vite 6 / Tailwind v4 plugin lag and keep direct control over `pdf.worker.min.mjs` bundling and Shadow DOM CSS string compilation.
* **Storing PDFs as base64 in `chrome.storage.local`:** Rejected because base64 bloat degrades JSON read/write performance for profile, dictionary, and history; binary PDFs stay in `IndexedDB`.
* **Broad `https://*/*` up-front host permissions:** Rejected in favor of Option A (explicit ATS `host_permissions` + `optional_host_permissions` on-demand + Dashboard domain manager) to keep permissions minimal and Chrome Web Store-ready.
* **5-Layer Atomic Design (`atoms/molecules/organisms`):** Rejected per global engineering rules in favor of the 3-layer component hierarchy (`components/ui/`, `components/common/`, `features/<feature>/components/`).
* **Auto-filling immediately on page load & LinkedIn Easy Apply:** Rejected because it increases bot-detection/account-ban risk and prevents choosing the right resume variant before filling.

---

## Key Decisions & Staging for Next Steps

| Area | Locked Decision |
| :--- | :--- |
| Phase Split | P1 Core/Vault/History/Autofill (Greenhouse, Lever, Ashby + generic) -> P2 AI -> P3 Tab Queue + Workday -> P4 Aggregator |
| Build Toolchain | Vite + esbuild multi-entry build (matching `AI-Bookmark-Manager`) |
| Permissions | Explicit ATS `host_permissions` + `optional_host_permissions: ["https://*/*"]` on-demand + Dashboard Allowed Sites manager |
| AI Layer | Direct `fetch()` + Zod (`Gemini`, `OpenRouter`, `OpenAI-compatible/LM Studio/Custom`, `Ollama`, `Anthropic`) |
| Storage & Backup | `chrome.storage.local` (`unlimitedStorage`) for JSON + `IndexedDB` (`pipoapply-vault`) for binary PDFs + JSON export/import |
| Resume Formats | PDF (`pdfjs-dist` local worker) + Markdown (`.md`) in Phase 1 |
| History & Dedup | Canonical `url` / `jobKey` exact dedup + lightweight `(company, role)` soft warning; `filled` -> `submitted` via confirmation signals or 1-click button |
| Safety | Manual-first fill, never auto-submit, never touch CAPTCHAs/logins, no LinkedIn Easy Apply |
| UI & Tokens | 3-layer hierarchy + single `src/styles/tokens.css` (Slate + Deep Teal, Light-first + Dark toggle) |

### Next Artifacts to Produce
1. **`DESIGN.md`:** Complete visual design specification, `src/styles/tokens.css` token contract (light/dark + Shadow DOM `:host`), 3-layer component inventory, and layouts for Side Panel, Full-Page Dashboard, and Shadow DOM Overlay.
2. **`IMPLEMENTATION_PLAN.md`:** Phased execution plan (Phases 1–4) with exact file ownership, typed message/storage contracts, ATS fixture tests, and non-overlapping `/swarm` worker slices.
