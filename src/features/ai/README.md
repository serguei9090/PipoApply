# AI Feature (`src/features/ai`)

## Overview
Domain feature module for configuring optional BYOK and local LLM providers used to answer open-ended job application questions and enhance resume parsing.

## Interface
- `components/index.ts:AiProvidersView` — provider selection, credential/endpoint/model configuration, and connection testing view.
- `components/index.ts:AiProvidersViewProps` — props interface for `AiProvidersView`.
- `components/index.ts:AiTestConnectionResult` — typed result of a provider connectivity and model-discovery check.
- `components/index.ts:OllamaCorsHelper` — CORS setup guidance component for local Ollama HTTP 403 errors.
- `components/index.ts:OLLAMA_CORS_ENV` — environment variable string (`"OLLAMA_ORIGINS=chrome-extension://*"`).
- `modelCatalogCache.ts:MODEL_CATALOG_CACHE_STORAGE_KEY`, `modelCatalogCache.ts:MODEL_CATALOG_CACHE_TTL_MS`, `modelCatalogCache.ts:ModelCatalogCacheEntry`, `modelCatalogCache.ts:CachedModelCatalogResult`, `modelCatalogCache.ts:getCachedModelCatalog`, `modelCatalogCache.ts:setCachedModelCatalog`, `modelCatalogCache.ts:invalidateProviderModelCatalog`, `modelCatalogCache.ts:clearModelCatalogCache`, `modelCatalogCache.ts:normalizeCatalogEndpoint`, `modelCatalogCache.ts:buildModelCatalogCacheKey` — session-scoped (`window.sessionStorage`) cache storing fetched model ID lists and timestamps keyed by provider ID and normalized endpoint URL.

## Invariants
- All provider credentials remain local to `chrome.storage.local` via `localStore.setSettings`.
- `modelCatalogCache.ts` stores only model ID lists and fetch timestamps in `sessionStorage` (never API keys or user prompts) and invalidates a provider's entries whenever its API key or base URL changes.
- Text inputs (API key, Base URL, and custom Model) debounce `localStore.setSettings` writes by 300 ms and flush pending edits on blur, provider switch, manual test, or unmount.
- `TEST_AI_CONNECTION` requests are guarded by a monotonic request sequence so stale responses cannot overwrite newer results, reset loading state, or revert `aiProvider`.
- Selecting `"none"` disables AI without erasing previously stored provider keys or endpoints.
- Connection tests gracefully degrade when `chrome.runtime.sendMessage` is unavailable.
- `AiProvidersView` renders a visually hidden polite `LiveStatus` region for `modelStatusMessage` announcing syncing, loading, and loaded model counts, while `OllamaCorsHelper` splits its announcements into separate visually hidden `LiveStatus` regions (assertive `corsAlertMessage` and polite `copyStatus`) rendered outside interactive controls rather than placing `role="alert"` on the interactive card.
- See [`components/README.md`](./components/README.md) for detailed component-level invariants and auto-ping debounce behavior.

## Side Effects
- Persists `ExtensionSettings` to `localStore` via `localStore.setSettings` (300 ms debounced for text inputs, flushed on blur, provider switch, manual test, or unmount; immediate for provider switches, `Combobox` model selections, and `Switch to recommended` updates).
- Reads, writes, and invalidates cached model catalogs in `window.sessionStorage` under `pipoapply:ai-model-catalog:v1` via `modelCatalogCache.ts` (falling back to an in-memory map if `sessionStorage` is unavailable).
- Dispatches `TEST_AI_CONNECTION` messages to the background service worker with monotonic request-sequence guards.
- Writes `OLLAMA_CORS_ENV` to `navigator.clipboard` on user click.

## Verification
```bash
bun test
```
