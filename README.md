# PipoApply

Local-first Chrome Manifest V3 extension for human-in-the-loop job application autofill across Greenhouse, Lever, Ashby, Workday, and custom ATS forms.

## Overview

PipoApply stores your candidate profile, role-tailored PDF/Markdown resumes (in IndexedDB), reusable Q&A dictionary, and application history 100% locally in the browser. It supports optional BYOK or local AI providers (Google Gemini, OpenRouter, Anthropic, Ollama, OpenAI-Compatible / LM Studio) via direct `fetch()` with Zod validation, plus a non-blocking Tab Queue engine.

## Interface (Repository Blueprint)

| Directory | Contract | Purpose |
| :--- | :--- | :--- |
| `scripts/` | [scripts/README.md](./scripts/README.md) | MV3 extension build and `dist/manifest.json` generator (`compile-extension.cjs`). |
| `src/` | [src/README.md](./src/README.md) | Core engine, 3-layer React/Tailwind UI, domain features, and MV3 entrypoints. |

## Invariants

- **100% Local Data Ownership**: Profile, dictionary, history, settings, and API keys live exclusively in `chrome.storage.local`; PDF blobs live in IndexedDB (`pipoapply-vault`).
- **Human-in-the-Loop**: Never auto-submits applications and never bypasses CAPTCHAs or login walls.
- **Privacy-First AI**: AI calls occur only when explicitly triggered by the user, and EEO fields (`profile.eeo`) are strictly stripped before any prompt leaves the browser.
- **Schema Safety**: All persisted records and runtime messages are validated through Zod schemas (`schemaVersion: 1`).

## Side Effects

- `bun run build:extension` compiles the Vite + esbuild MV3 bundle into `dist/` and writes `dist/manifest.json`.
- Runtime side effects are isolated to Chrome extension APIs (`chrome.storage.local`, `chrome.tabs`, `chrome.alarms`, `chrome.runtime`), IndexedDB, DOM form filling in content scripts, and user-initiated AI HTTP requests.

## Verification

```bash
bun test
bun run lint
bun run build:extension
```

## Quickstart (Load Unpacked in Chrome)

```bash
bun install
bun run build:extension
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `dist/` folder.
3. Click the **PipoApply** icon to open the Side Panel, or open the **Dashboard** to upload your PDF/Markdown resume and configure optional AI providers.

## License

MIT — see [LICENSE](./LICENSE).

