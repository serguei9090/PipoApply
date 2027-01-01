# AI Feature Components (`src/features/ai/components`)

## Overview
Provides the UI for selecting, configuring, and testing optional BYOK or local LLM providers (Google Gemini, OpenRouter, OpenAI-Compatible / LM Studio, Local Ollama, and Anthropic) along with an inline Ollama CORS remediation card.

## Interface
- `index.ts:AiProvidersView`, `index.ts:AiProvidersViewProps`, `index.ts:AiTestConnectionResult` — barrel re-exports from `AiProvidersView.tsx`.
- `index.ts:OllamaCorsHelper`, `index.ts:OLLAMA_CORS_ENV` — barrel re-exports from `OllamaCorsHelper.tsx`.
- `AiProvidersView.tsx:AiProvidersView` — main provider selection and configuration view (`settings`, `onSettingsChange`, optional `onTestConnection`).
- `AiProvidersView.tsx:AiProvidersViewProps` — props contract for `AiProvidersView`.
- `AiProvidersView.tsx:AiTestConnectionResult` — connection test response shape (`ok`, `message?`, `error?`, `code?`, `status?`, `models?`).
- `OllamaCorsHelper.tsx:OllamaCorsHelper` — warning card displaying OS-specific instructions to set `OLLAMA_ORIGINS=chrome-extension://*`.
- `OllamaCorsHelper.tsx:OLLAMA_CORS_ENV` — constant `"OLLAMA_ORIGINS=chrome-extension://*"`.

## Invariants
- `AiProvidersView` derives `defaultModel`, `defaultEndpoint`, and `requiresApiKey` for each provider from `AI_PROVIDER_DEFAULTS` and `ConfiguredAiProviderId` in `src/core/ai` rather than hardcoding provider defaults in the UI.
- API keys, endpoints, and model selections are persisted strictly to local extension storage (`localStore.setSettings`); no backend server is contacted.
- Providers with `requiresApiKey: true` (Gemini, OpenRouter, Anthropic) do not trigger background connection pings when the API key is blank; clicking `Test & Refresh Models` manually with a blank key displays an inline error on the `API Key` field and focuses the input.
- Storage persistence failures in `localStore.setSettings` are caught and surfaced as danger toasts (`variant="danger"`).
- Connection tests are guarded by a monotonic request sequence so stale responses cannot overwrite `testResult`, reset `testing` for a newer request, or revert `aiProvider`.
- Changing an API key or endpoint debounces auto-pinging by 700 ms and clears pending timers on provider switch, manual test, or unmount.
- Text inputs (API key, Base URL, and pre-fetch Model input) update local draft state immediately and debounce `localStore.setSettings` writes by 300 ms, flushing pending edits on blur, provider switch, manual test, or unmount, while provider switches, `Combobox` model selections (catalog or custom), and `Switch to recommended` updates persist immediately.
- When a connection test returns a non-empty `models` list, a preferred model (provider default, then `/flash|haiku|mini|llama/i`, then first entry) is automatically selected and persisted only when the saved model ID is empty (and `aiProvider` still matches the tested provider). Non-empty saved model IDs missing from `res.models` are preserved untouched alongside an amber warning banner offering a one-click `Switch to recommended` button.
- Once models are fetched (or hydrated from the session-scoped `modelCatalogCache`), `AiProvidersView` renders a searchable `Combobox` (`allowCustomValue`, `monospace`, `fullWidthPopover`, `matchCountLabel`, `footerHint`) so users can filter large provider catalogs or commit an unlisted custom model ID in one control.
- On mount, `AiProvidersView` hydrates cached catalogs synchronously for the active provider without flicker and triggers a quiet non-blocking background refresh when the active provider has saved credentials (or requires no API key) and its cache entry is missing or stale. Changing an API key or base URL invalidates the provider's cached catalog.
- When no models are loaded yet, the fallback `Model` input shows an inline status or compact `Refresh models` action alongside plain helper text explaining that `Test & Refresh Models` loads the searchable catalog.
- When `activeProvider === "none"`, a `100% Local mode` status card is rendered below the provider grid confirming that deterministic autofill, Resume Vault, Dictionary, and History run locally while `Ask Pipo` drafting stays off until a provider is selected.
- `AiProvidersView` renders a visually hidden polite `LiveStatus` region for `modelStatusMessage` announcing model catalog syncing, loading, and loaded model counts.
- `OllamaCorsHelper` is rendered only when `activeProvider === "ollama"` and the failed test result indicates CORS/403 (`code === "OLLAMA_CORS_ERROR"`, `status === 403`, or error/message text matching `ollama_cors_error`, `403`, or `cors`), and renders two separate visually hidden `LiveStatus` regions outside interactive controls—an assertive region for `corsAlertMessage` and a polite region for `copyStatus`—rather than placing `role="alert"` on the interactive card.

## Side Effects
- Reads/writes `ExtensionSettings` via `localStore.setSettings`.
- Reads, writes, and invalidates session-scoped model catalogs in `window.sessionStorage` under `pipoapply:ai-model-catalog:v1` through `../modelCatalogCache.ts`.
- Sends `TEST_AI_CONNECTION` runtime messages via `chrome.runtime.sendMessage` (unless overridden by `onTestConnection`).
- Copies `OLLAMA_CORS_ENV` to the system clipboard via `navigator.clipboard.writeText` in `OllamaCorsHelper`.

## Verification
```bash
bun test
```
