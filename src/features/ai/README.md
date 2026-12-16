# AI Feature (`src/features/ai`)

## Overview
Domain feature module for configuring optional BYOK and local LLM providers used to answer open-ended job application questions and enhance resume parsing.

## Interface
- `components/index.ts:AiProvidersView` — provider selection, credential/endpoint/model configuration, and connection testing view.
- `components/index.ts:AiProvidersViewProps` — props interface for `AiProvidersView`.
- `components/index.ts:AiTestConnectionResult` — typed result of a provider connectivity and model-discovery check.
- `components/index.ts:OllamaCorsHelper` — CORS setup guidance component for local Ollama HTTP 403 errors.
- `components/index.ts:OllamaCorsHelperProps` — props interface for `OllamaCorsHelper`.
- `components/index.ts:OLLAMA_CORS_ENV` — environment variable string (`"OLLAMA_ORIGINS=chrome-extension://*"`).

## Invariants
- All provider credentials remain local to `chrome.storage.local` via `localStore.setSettings`.
- Selecting `"none"` disables AI without erasing previously stored provider keys or endpoints.
- Connection tests gracefully degrade when `chrome.runtime.sendMessage` is unavailable.

## Side Effects
- Persists `ExtensionSettings` to `localStore`.
- Dispatches `TEST_AI_CONNECTION` messages to the background service worker.
- Writes `OLLAMA_CORS_ENV` to `navigator.clipboard` on user click.

## Verification
```bash
bun test
```
