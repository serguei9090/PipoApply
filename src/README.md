# `src` — PipoApply Source Blueprint

## Overview

`src/` contains the entire TypeScript/React source tree for the **PipoApply** Manifest V3 Chrome extension, organized into a strict 3-layer UI hierarchy (`components/ui`, `components/common`, `features/*`), a domain-agnostic `core/` engine, and MV3 `entrypoints/` (service worker, content script, Shadow DOM overlay, Side Panel, and full-page Dashboard).

## Interface (Subtree Index)

| Subsystem | Contract | Role |
| :--- | :--- | :--- |
| `components/` | [components/README.md](./components/README.md) | Layer 1 accessible UI primitives (`ui/`) and Layer 2 shared composites (`common/`). |
| `core/` | [core/README.md](./core/README.md) | Zod schemas, local storage & IndexedDB blob vault, MV3 messaging protocol, Dashboard `navigation` routing/handoff, ATS autofill engine, direct-fetch AI providers, Tab Queue engine, and shared `ats`, `onboarding`, `permissions`, `profile`, and `ui` submodules. |
| `entrypoints/` | [entrypoints/README.md](./entrypoints/README.md) | MV3 runtime entrypoints (`entrypoints/background.ts`, `entrypoints/content.ts`, `entrypoints/contentOverlay.tsx`, `entrypoints/sidepanel/`, `entrypoints/dashboard/`). |
| `features/` | [features/README.md](./features/README.md) | Layer 3 domain views and utilities (`aggregator`, `ai`, `dictionary`, `history`, `onboarding`, `permissions`, `profile`, `queue`, `settings`, `vault`). |
| `styles/` | [styles/README.md](./styles/README.md) | Single-source design tokens (`styles/tokens.css`) for light/dark themes, Shadow DOM `:host` styling, and Tailwind v4 `@theme` bindings. |

## Invariants

- **Strict Layering**: `components/ui/` has zero domain imports or storage calls; `components/common/` composes `ui/` without binding to a single feature; `features/` and `entrypoints/` orchestrate domain state and Chrome extension APIs.
- **Single Design Token Source**: All UI surfaces consume CSS custom properties from `src/styles/tokens.css`.
- **Local-First & Human-in-the-Loop**: No backend server, no auto-submit, and no CAPTCHA bypasses; EEO data is never sent to AI providers.

## Side Effects

- Delegated to child subsystems: `chrome.storage.local`, IndexedDB (`pipoapply-vault`), `chrome.runtime` / `chrome.tabs` / `chrome.windows` / `chrome.tabGroups` / `chrome.alarms` / `chrome.scripting` / `chrome.action` extension APIs, DOM autofill events in `entrypoints/content.ts`, and user-initiated `fetch()` calls to configured AI providers in `core/ai/`.

## Verification

```bash
bun test
```
