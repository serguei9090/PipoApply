# `src/core/ai`

## Overview

BYOK (Bring Your Own Key) AI client, prompt builders, and resilient LLM JSON parser for PipoApply. Supports OpenAI-compatible providers (`gemini`, `openrouter`, `openai-compat`, `openai`, `lmstudio`, `custom`, `ollama`) and Anthropic (`anthropic`) with exponential backoff retries, model discovery, and strict Zod-validated structured outputs.

## Interface

Barrel re-exports in `index.ts` expose all symbols from `errorClassifier.ts`, `jsonParser.ts`, `promptBuilders.ts`, and `providerFactory.ts`:

- **Actionable Error Classification (`errorClassifier.ts`)**
  - `errorClassifier.ts:ACTIONABLE_AI_ERROR_CODES` — Set of structured `AiErrorCode` strings (`PROVIDER_NOT_CONFIGURED`, `MISSING_API_KEY`, `INVALID_ENDPOINT`, `OLLAMA_CORS_ERROR`, `HTTP_ERROR`, `NETWORK_ERROR`, `TIMEOUT_ERROR`, `EMPTY_RESPONSE`, `INVALID_JSON`) that should surface `Configure AI` recovery actions.
  - `errorClassifier.ts:ACTIONABLE_AI_ERROR_RE` — Fallback case-insensitive regex matching API key, auth (`401`/`403`), rate limit (`429`/quota/billing), endpoint, model, Ollama, and CORS errors.
  - `errorClassifier.ts:isActionableAiError(message: string, code?: string): boolean` — Returns `true` when `code` is in `ACTIONABLE_AI_ERROR_CODES` or `message` matches `ACTIONABLE_AI_ERROR_RE`.
- **JSON Extraction & Validation (`jsonParser.ts`)**
  - `jsonParser.ts:SchemaParseResult<T>` — Discriminated union `{ ok: true; data: T } | { ok: false; error: string; issues?: z.ZodIssue[] }`.
  - `jsonParser.ts:cleanAndParseJson(text: string): unknown` — Extracts JSON using a 5-step fallback order: direct `JSON.parse`, markdown `` ```json `` fence, first `{` to last `}`, last `{` to last `}`, and first `[` to last `]`.
  - `jsonParser.ts:parseJsonWithSchema<T>(text: string, zodSchema: T): SchemaParseResult<z.infer<T>>` — Runs `cleanAndParseJson` and validates against `zodSchema`.
- **Prompt Builders (`promptBuilders.ts`)**
  - `promptBuilders.ts:ParsedResumeOutputSchema` / `promptBuilders.ts:ParsedResumeOutput` — Zod schema and inferred type for structured resume extraction (`personal`, `experience`, `education`, `summary`, `skills`).
  - `promptBuilders.ts:FieldDraftParams` — Input contract for drafting open-ended application answers.
  - `promptBuilders.ts:CoverLetterTone` / `promptBuilders.ts:CoverLetterParams` — Tone selector (`"balanced" | "concise"`) and input contract for cover letter generation.
  - `promptBuilders.ts:buildResumeParseMessages(rawText: string): ChatMessage[]` — Builds system/user messages for strict JSON resume parsing (truncating input to 40,000 chars).
  - `promptBuilders.ts:buildFieldDraftMessages(params: FieldDraftParams): ChatMessage[]` — Builds system/user messages for drafting concise application answers (truncating job descriptions to 8,000 chars and resume excerpts to 6,000 chars).
  - `promptBuilders.ts:buildCoverLetterMessages(params: CoverLetterParams): ChatMessage[]` — Builds system/user messages for generating a tailored three-paragraph first-person cover letter from the sanitized candidate profile, active resume variant, company, role, and job description while strictly excluding `profile.eeo` and placeholder tokens.
- **Provider Factory & Execution (`providerFactory.ts`)**
  - `providerFactory.ts:DEFAULT_AI_TIMEOUT_MS` (`30_000` ms) — Default per-request HTTP timeout constant for AI provider calls.
  - `providerFactory.ts:ConfiguredAiProviderId`, `providerFactory.ts:AiProviderDefaults`, `providerFactory.ts:AI_PROVIDER_DEFAULTS` — Canonical typed default models, default completion endpoints, editable base URLs, and API key requirement flags for all configurable AI providers (`gemini`, `openrouter`, `openai-compat`, `ollama`, `anthropic`).
  - `providerFactory.ts:AiErrorCode` / `providerFactory.ts:AiProviderError` — Structured error class with `code` (`PROVIDER_NOT_CONFIGURED`, `MISSING_API_KEY`, `INVALID_ENDPOINT`, `OLLAMA_CORS_ERROR`, `TIMEOUT_ERROR`, `HTTP_ERROR`, `NETWORK_ERROR`, `EMPTY_RESPONSE`, `INVALID_JSON`) and optional HTTP `status`.
  - `providerFactory.ts:ChatMessage`, `providerFactory.ts:RetryOptions`, `providerFactory.ts:FetchLike`, `providerFactory.ts:ChatCompletionOptions`, `providerFactory.ts:TestConnectionResult`, `providerFactory.ts:ResolvedProviderConfig`, `providerFactory.ts:FetchModelsResult` — Request/response and config contracts.
  - `providerFactory.ts:resolveProviderConfig(settings: ExtensionSettings): ResolvedProviderConfig` — Resolves endpoint, API key, model, and protocol (`"openai" | "anthropic"`), enforcing hardcoded default endpoints for fixed-host providers (`gemini`, `openrouter`, `anthropic`), validating custom endpoints (`https:` or loopback `http:`), and normalizing OpenAI-compatible `/v1` URLs.
  - `providerFactory.ts:withRetry<T>(fn, options): Promise<T>` — Exponential backoff retry helper (defaults: 3 attempts, 500ms base delay).
  - `providerFactory.ts:chatCompletion(settings, messages, options): Promise<string>` — Executes a chat completion with retry.
  - `providerFactory.ts:structuredCompletion<T>(settings, messages, zodSchema, options): Promise<z.infer<T>>` — Executes `chatCompletion` with `jsonMode: true` and validates via `parseJsonWithSchema`.
  - `providerFactory.ts:testConnection(settings, fetchFn?): Promise<TestConnectionResult>` — Single-attempt connectivity check (`maxTokens: 16`, `temperature: 0`).
  - `providerFactory.ts:fetchAvailableModels(settings, fetchFn?, timeoutMs?): Promise<FetchModelsResult>` — Queries provider-specific model listing endpoints (`gemini`, `ollama`, `anthropic`, `openrouter`, or OpenAI-compatible `/models`), defaulting `timeoutMs` to `DEFAULT_AI_TIMEOUT_MS`.

## Invariants

- **EEO Exclusion:** `promptBuilders.ts:buildFieldDraftMessages` explicitly constructs a sanitized profile snapshot that **never** includes `profile.eeo`; `promptBuilders.ts:buildResumeParseMessages` instructs the model never to infer or emit EEO/demographic fields.
- **Retry Discipline:** `providerFactory.ts:withRetry` only retries `AiProviderError` instances with `code === "NETWORK_ERROR"`, HTTP `429`, or `5xx` status codes. Non-retryable errors (`4xx`, `MISSING_API_KEY`, `INVALID_ENDPOINT`, `OLLAMA_CORS_ERROR`, `TIMEOUT_ERROR`, `INVALID_JSON`) fail immediately.
- **API Key Enforcement:** `resolveProviderConfig` throws `MISSING_API_KEY` for `gemini`, `openrouter`, and `anthropic` when the key is blank; local/custom providers (`ollama`, `lmstudio`, `openai-compat`, `custom`) allow empty keys.
- **Gemini Header-Only Authentication:** `providerFactory.ts:fetchAvailableModels` authenticates Gemini model discovery via the `x-goog-api-key` HTTP header rather than passing the API key as a URL query parameter.
- **Endpoint Allowlists:** `resolveProviderConfig` always uses hardcoded `DEFAULT_ENDPOINTS` for fixed-host providers (`gemini`, `openrouter`, `anthropic`) and ignores any `settings.endpoints` override; custom endpoints for `openai-compat`, `ollama`, and legacy local providers must parse via `new URL()` as `https:` or loopback `http:` (`localhost`, `127.0.0.1`, `[::1]`) or throw `INVALID_ENDPOINT`.
- **Ollama Guardrails:** `jsonMode` omits `response_format` for `ollama`, and HTTP `403` from Ollama is mapped to `OLLAMA_CORS_ERROR` with actionable `OLLAMA_ORIGINS` guidance.

## Side Effects

- Performs outbound HTTP `fetch` requests to configured LLM endpoints (`chatCompletion`, `structuredCompletion`, `testConnection`, `fetchAvailableModels`). Accepts an injectable `fetchFn` for deterministic unit testing.
- Uses `setTimeout` via `withRetry` for exponential backoff delays (overridable via `RetryOptions.sleepFn`).

## Verification

```bash
bun test
```
