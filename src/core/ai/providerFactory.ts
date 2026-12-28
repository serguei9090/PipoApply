import type { AiProviderId, ExtensionSettings } from "@/core/schema";
import type { z } from "zod";
import { parseJsonWithSchema } from "./jsonParser";

export type AiErrorCode =
	| "PROVIDER_NOT_CONFIGURED"
	| "MISSING_API_KEY"
	| "INVALID_ENDPOINT"
	| "OLLAMA_CORS_ERROR"
	| "TIMEOUT_ERROR"
	| "HTTP_ERROR"
	| "NETWORK_ERROR"
	| "EMPTY_RESPONSE"
	| "INVALID_JSON";

export class AiProviderError extends Error {
	readonly code: AiErrorCode;
	readonly status?: number;

	constructor(code: AiErrorCode, message: string, status?: number) {
		super(message);
		this.name = "AiProviderError";
		this.code = code;
		this.status = status;
	}
}

export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

export interface RetryOptions {
	attempts?: number;
	baseDelayMs?: number;
	sleepFn?: (ms: number) => Promise<void>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const DEFAULT_AI_TIMEOUT_MS = 30_000;

export interface ChatCompletionOptions {
	temperature?: number;
	maxTokens?: number;
	jsonMode?: boolean;
	fetchFn?: FetchLike;
	retry?: RetryOptions;
	timeoutMs?: number;
}

export interface TestConnectionResult {
	ok: boolean;
	provider: string;
	model: string;
	latencyMs: number;
	message: string;
	errorCode?: AiErrorCode;
}

export interface ResolvedProviderConfig {
	provider: string;
	endpoint: string;
	apiKey: string;
	model: string;
	protocol: "openai" | "anthropic";
}

export type ConfiguredAiProviderId = Exclude<AiProviderId, "none">;

export interface AiProviderDefaults {
	readonly defaultModel: string;
	readonly defaultEndpoint: string;
	readonly defaultBaseUrl?: string;
	readonly requiresApiKey: boolean;
}

export const AI_PROVIDER_DEFAULTS: Readonly<Record<ConfiguredAiProviderId, AiProviderDefaults>> = {
	gemini: {
		defaultModel: "gemini-2.5-flash",
		defaultEndpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
		requiresApiKey: true,
	},
	openrouter: {
		defaultModel: "google/gemini-2.5-flash",
		defaultEndpoint: "https://openrouter.ai/api/v1/chat/completions",
		requiresApiKey: true,
	},
	"openai-compat": {
		defaultModel: "gpt-4o-mini",
		defaultEndpoint: "https://api.openai.com/v1/chat/completions",
		defaultBaseUrl: "https://api.openai.com/v1",
		requiresApiKey: false,
	},
	ollama: {
		defaultModel: "llama3.2",
		defaultEndpoint: "http://localhost:11434/v1/chat/completions",
		defaultBaseUrl: "http://localhost:11434",
		requiresApiKey: false,
	},
	anthropic: {
		defaultModel: "claude-3-5-haiku-latest",
		defaultEndpoint: "https://api.anthropic.com/v1/messages",
		requiresApiKey: true,
	},
};

const DEFAULT_ENDPOINTS: Record<string, string> = {
	gemini: AI_PROVIDER_DEFAULTS.gemini.defaultEndpoint,
	openrouter: AI_PROVIDER_DEFAULTS.openrouter.defaultEndpoint,
	"openai-compat": AI_PROVIDER_DEFAULTS["openai-compat"].defaultEndpoint,
	openai: AI_PROVIDER_DEFAULTS["openai-compat"].defaultEndpoint,
	lmstudio: "http://localhost:1234/v1/chat/completions",
	custom: "http://localhost:8080/v1/chat/completions",
	ollama: AI_PROVIDER_DEFAULTS.ollama.defaultEndpoint,
	anthropic: AI_PROVIDER_DEFAULTS.anthropic.defaultEndpoint,
};

const DEFAULT_MODELS: Record<string, string> = {
	gemini: AI_PROVIDER_DEFAULTS.gemini.defaultModel,
	openrouter: AI_PROVIDER_DEFAULTS.openrouter.defaultModel,
	"openai-compat": AI_PROVIDER_DEFAULTS["openai-compat"].defaultModel,
	openai: AI_PROVIDER_DEFAULTS["openai-compat"].defaultModel,
	lmstudio: "local-model",
	custom: "local-model",
	ollama: AI_PROVIDER_DEFAULTS.ollama.defaultModel,
	anthropic: AI_PROVIDER_DEFAULTS.anthropic.defaultModel,
};

const PROVIDERS_REQUIRING_KEY = new Set<string>(
	(Object.entries(AI_PROVIDER_DEFAULTS) as Array<[ConfiguredAiProviderId, AiProviderDefaults]>)
		.filter(([, defaults]) => defaults.requiresApiKey)
		.map(([provider]) => provider),
);

const FIXED_HOST_PROVIDERS = new Set<string>(["gemini", "openrouter", "anthropic"]);

const LOOPBACK_HOSTS = new Set<string>(["localhost", "127.0.0.1", "[::1]", "::1"]);

function validateCustomEndpoint(rawEndpoint: string, provider: string): string {
	let parsed: URL;
	try {
		parsed = new URL(rawEndpoint);
	} catch {
		throw new AiProviderError(
			"INVALID_ENDPOINT",
			`Invalid Base URL for provider "${provider}". Enter a valid https:// URL or local http://localhost URL.`,
		);
	}

	if (parsed.protocol === "https:") {
		return rawEndpoint;
	}

	if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
		return rawEndpoint;
	}

	throw new AiProviderError(
		"INVALID_ENDPOINT",
		`Unsafe Base URL for provider "${provider}". Only https:// URLs or loopback http:// URLs (localhost, 127.0.0.1, [::1]) are allowed.`,
	);
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeOpenAiEndpoint(raw: string): string {
	const trimmed = raw.trim().replace(/\/+$/u, "");
	if (trimmed.endsWith("/chat/completions")) {
		return trimmed;
	}
	if (trimmed.endsWith("/v1")) {
		return `${trimmed}/chat/completions`;
	}
	return trimmed;
}

export function resolveProviderConfig(settings: ExtensionSettings): ResolvedProviderConfig {
	const provider = settings.aiProvider;
	if (!provider || provider === "none") {
		throw new AiProviderError(
			"PROVIDER_NOT_CONFIGURED",
			"No AI provider is configured. Select a provider in Settings.",
		);
	}

	const defaultEndpoint = DEFAULT_ENDPOINTS[provider] ?? DEFAULT_ENDPOINTS["openai-compat"] ?? "";
	const protocol: "openai" | "anthropic" = provider === "anthropic" ? "anthropic" : "openai";

	let resolvedRawEndpoint: string;
	if (FIXED_HOST_PROVIDERS.has(provider)) {
		resolvedRawEndpoint = defaultEndpoint;
	} else {
		const customEndpoint = settings.endpoints?.[provider]?.trim();
		resolvedRawEndpoint = customEndpoint
			? validateCustomEndpoint(customEndpoint, provider)
			: defaultEndpoint;
	}

	const endpoint =
		protocol === "anthropic" ? resolvedRawEndpoint : normalizeOpenAiEndpoint(resolvedRawEndpoint);

	const apiKey = settings.apiKeys?.[provider]?.trim() ?? "";
	if (PROVIDERS_REQUIRING_KEY.has(provider) && !apiKey) {
		throw new AiProviderError("MISSING_API_KEY", `API key is required for provider "${provider}".`);
	}

	const model = settings.models?.[provider]?.trim() || DEFAULT_MODELS[provider] || "gpt-4o-mini";

	return {
		provider,
		endpoint,
		apiKey,
		model,
		protocol,
	};
}

function isRetryableError(err: unknown): boolean {
	if (err instanceof AiProviderError) {
		if (err.code === "NETWORK_ERROR") return true;
		if (err.status === 429) return true;
		if (err.status !== undefined && err.status >= 500 && err.status < 600) return true;
		return false;
	}
	return false;
}

export async function withRetry<T>(
	fn: (attempt: number) => Promise<T>,
	options: RetryOptions = {},
): Promise<T> {
	const attempts = Math.max(1, options.attempts ?? 3);
	const baseDelayMs = options.baseDelayMs ?? 500;
	const sleepFn = options.sleepFn ?? defaultSleep;

	let lastError: unknown;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			return await fn(attempt);
		} catch (err) {
			lastError = err;
			if (attempt >= attempts || !isRetryableError(err)) {
				throw err;
			}
			const delay = baseDelayMs * 2 ** (attempt - 1);
			await sleepFn(delay);
		}
	}

	throw lastError;
}

const PROVIDER_LABELS: Record<string, string> = {
	gemini: "Google Gemini",
	openrouter: "OpenRouter",
	"openai-compat": "OpenAI-compatible provider",
	openai: "OpenAI",
	lmstudio: "LM Studio",
	custom: "Custom AI provider",
	ollama: "Ollama",
	anthropic: "Anthropic",
};

function formatProviderName(provider: string): string {
	return PROVIDER_LABELS[provider] ?? provider;
}

function extractMessageFromParsedJson(value: unknown): string {
	if (typeof value === "string") {
		return value.trim();
	}
	if (Array.isArray(value)) {
		for (const item of value) {
			const nested = extractMessageFromParsedJson(item);
			if (nested) return nested;
		}
		return "";
	}
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		if (typeof record.error === "string" && record.error.trim()) {
			return record.error.trim();
		}
		if (record.error && typeof record.error === "object") {
			const nested = extractMessageFromParsedJson(record.error);
			if (nested) return nested;
		}
		if (typeof record.message === "string" && record.message.trim()) {
			return record.message.trim();
		}
		if (typeof record.detail === "string" && record.detail.trim()) {
			return record.detail.trim();
		}
	}
	return "";
}

function normalizeErrorDetail(text: string): string {
	const cleaned = text.replace(/\s+/gu, " ").trim();
	if (!cleaned) return "";
	return cleaned.length > 200 ? `${cleaned.slice(0, 197)}...` : cleaned;
}

async function readErrorBody(res: Response): Promise<string> {
	try {
		const raw = (await res.text()).trim();
		if (!raw) return "";

		try {
			const parsed: unknown = JSON.parse(raw);
			return normalizeErrorDetail(extractMessageFromParsedJson(parsed));
		} catch {
			if (raw.startsWith("<") || /<html[\s>]/iu.test(raw)) {
				return "";
			}
			return normalizeErrorDetail(raw);
		}
	} catch {
		return "";
	}
}

function formatHttpErrorMessage(provider: string, status: number, detail: string): string {
	const label = formatProviderName(provider);
	const detailSuffix = detail ? ` Details: ${detail}` : "";

	if (status === 401) {
		return `${label} rejected your API key (401). Check your key in AI Providers settings.${detailSuffix}`;
	}
	if (status === 403) {
		return `${label} denied access to this request (403). Verify your API key or account permissions.${detailSuffix}`;
	}
	if (status === 404) {
		return `${label} could not find the selected model or endpoint (404). Check your model name and Base URL in AI Providers settings.${detailSuffix}`;
	}
	if (status === 429) {
		return `${label} rate limit or quota was exceeded (429). Wait a moment and try again, or check your provider billing limits.${detailSuffix}`;
	}
	if (status >= 500 && status < 600) {
		return `${label} is temporarily unavailable (${status}). Wait a moment and try again.${detailSuffix}`;
	}
	return `${label} returned an error (${status})${detail ? `: ${detail}` : ". Check your AI Providers settings and try again."}`;
}

async function assertOkResponse(res: Response, provider: string): Promise<void> {
	if (res.ok) return;
	if (res.status === 403 && provider === "ollama") {
		throw new AiProviderError(
			"OLLAMA_CORS_ERROR",
			"Ollama blocked the extension origin (HTTP 403). Restart Ollama with OLLAMA_ORIGINS=chrome-extension://* (or OLLAMA_ORIGINS=*) enabled.",
			403,
		);
	}
	const detail = await readErrorBody(res);
	throw new AiProviderError(
		"HTTP_ERROR",
		formatHttpErrorMessage(provider, res.status, detail),
		res.status,
	);
}

function buildAnthropicHeaders(apiKey: string, includeContentType = false): Record<string, string> {
	const headers: Record<string, string> = {
		"x-api-key": apiKey,
		"anthropic-version": "2023-06-01",
		"anthropic-dangerous-direct-browser-access": "true",
	};
	if (includeContentType) {
		headers["Content-Type"] = "application/json";
	}
	return headers;
}

function extractModelIds(payload: { data?: Array<{ id?: string }> }, limit?: number): string[] {
	const ids = (payload.data ?? []).map((m) => m.id ?? "").filter(Boolean);
	const bounded = limit !== undefined ? ids.slice(0, limit) : ids;
	return bounded.sort();
}

async function fetchWithTimeout(
	fetchFn: FetchLike,
	input: string | URL | Request,
	init: RequestInit,
	timeoutMs: number,
	provider: string,
): Promise<Response> {
	const label = formatProviderName(provider);
	const effectiveTimeoutMs = timeoutMs > 0 ? timeoutMs : DEFAULT_AI_TIMEOUT_MS;
	const controller = new AbortController();
	let timedOut = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const timeoutPromise = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
			const seconds = Math.max(1, Math.round(effectiveTimeoutMs / 1000));
			reject(
				new AiProviderError(
					"TIMEOUT_ERROR",
					`${label} timed out after ${seconds} seconds. Check your connection or AI provider settings and try again.`,
				),
			);
		}, effectiveTimeoutMs);
	});

	try {
		const fetchPromise = fetchFn(input, { ...init, signal: controller.signal });
		fetchPromise.catch(() => {});
		return await Promise.race([fetchPromise, timeoutPromise]);
	} catch (err) {
		if (err instanceof AiProviderError) {
			throw err;
		}
		if (timedOut || (err instanceof Error && err.name === "AbortError")) {
			const seconds = Math.max(1, Math.round(effectiveTimeoutMs / 1000));
			throw new AiProviderError(
				"TIMEOUT_ERROR",
				`${label} timed out after ${seconds} seconds. Check your connection or AI provider settings and try again.`,
			);
		}
		throw new AiProviderError(
			"NETWORK_ERROR",
			`Could not reach ${label}. Check your internet connection or provider URL and try again.`,
		);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}

async function executeAnthropicRequest(
	config: ResolvedProviderConfig,
	messages: ChatMessage[],
	options: ChatCompletionOptions,
	fetchFn: FetchLike,
): Promise<string> {
	const systemParts = messages
		.filter((m) => m.role === "system")
		.map((m) => m.content.trim())
		.filter(Boolean);
	const nonSystemMessages = messages
		.filter((m) => m.role !== "system")
		.map((m) => ({ role: m.role, content: m.content }));

	const body: Record<string, unknown> = {
		model: config.model,
		max_tokens: options.maxTokens ?? 1024,
		messages:
			nonSystemMessages.length > 0 ? nonSystemMessages : [{ role: "user", content: "Respond." }],
	};

	if (systemParts.length > 0) {
		body.system = systemParts.join("\n\n");
	}
	if (options.temperature !== undefined) {
		body.temperature = options.temperature;
	}

	const timeoutMs = options.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
	const res = await fetchWithTimeout(
		fetchFn,
		config.endpoint,
		{
			method: "POST",
			headers: buildAnthropicHeaders(config.apiKey, true),
			body: JSON.stringify(body),
		},
		timeoutMs,
		"anthropic",
	);

	await assertOkResponse(res, "anthropic");

	const payload = (await res.json()) as {
		content?: Array<{ type?: string; text?: string }>;
	};
	const text = (payload.content ?? [])
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text as string)
		.join("")
		.trim();

	if (!text) {
		throw new AiProviderError("EMPTY_RESPONSE", "Anthropic returned an empty response.");
	}

	return text;
}

async function executeOpenAiCompatRequest(
	config: ResolvedProviderConfig,
	messages: ChatMessage[],
	options: ChatCompletionOptions,
	fetchFn: FetchLike,
): Promise<string> {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
	};
	if (config.apiKey) {
		headers.Authorization = `Bearer ${config.apiKey}`;
	}
	if (config.provider === "openrouter") {
		headers["HTTP-Referer"] = "https://pipoapply.local";
		headers["X-Title"] = "PipoApply";
	}

	const body: Record<string, unknown> = {
		model: config.model,
		messages,
	};
	if (options.temperature !== undefined) {
		body.temperature = options.temperature;
	}
	if (options.maxTokens !== undefined) {
		body.max_tokens = options.maxTokens;
	}
	if (options.jsonMode && config.provider !== "ollama") {
		body.response_format = { type: "json_object" };
	}

	const timeoutMs = options.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
	const res = await fetchWithTimeout(
		fetchFn,
		config.endpoint,
		{
			method: "POST",
			headers,
			body: JSON.stringify(body),
		},
		timeoutMs,
		config.provider,
	);

	await assertOkResponse(res, config.provider);

	const payload = (await res.json()) as {
		choices?: Array<{ message?: { content?: string | null } }>;
	};
	const text = payload.choices?.[0]?.message?.content?.trim() ?? "";

	if (!text) {
		throw new AiProviderError("EMPTY_RESPONSE", `${config.provider} returned an empty response.`);
	}

	return text;
}

/**
 * Executes a chat completion against the configured AI provider with exponential backoff retry on 429/5xx.
 */
export async function chatCompletion(
	settings: ExtensionSettings,
	messages: ChatMessage[],
	options: ChatCompletionOptions = {},
): Promise<string> {
	const config = resolveProviderConfig(settings);
	const fetchFn = options.fetchFn ?? fetch;

	return withRetry(
		() =>
			config.protocol === "anthropic"
				? executeAnthropicRequest(config, messages, options, fetchFn)
				: executeOpenAiCompatRequest(config, messages, options, fetchFn),
		options.retry,
	);
}

/**
 * Executes a chat completion expecting JSON output and validates it against the provided Zod schema.
 */
export async function structuredCompletion<T extends z.ZodTypeAny>(
	settings: ExtensionSettings,
	messages: ChatMessage[],
	zodSchema: T,
	options: ChatCompletionOptions = {},
): Promise<z.infer<T>> {
	const raw = await chatCompletion(settings, messages, {
		...options,
		jsonMode: true,
	});
	const parsed = parseJsonWithSchema(raw, zodSchema);
	if (!parsed.ok) {
		throw new AiProviderError("INVALID_JSON", parsed.error);
	}
	return parsed.data;
}

/**
 * Verifies connectivity and credentials for the configured AI provider.
 */
export async function testConnection(
	settings: ExtensionSettings,
	fetchFn?: FetchLike,
): Promise<TestConnectionResult> {
	const startedAt = Date.now();
	let provider = String(settings.aiProvider);
	let model = "";

	try {
		const config = resolveProviderConfig(settings);
		provider = config.provider;
		model = config.model;

		const reply = await chatCompletion(settings, [{ role: "user", content: "Reply with OK" }], {
			maxTokens: 16,
			temperature: 0,
			fetchFn,
			retry: { attempts: 1 },
		});

		return {
			ok: true,
			provider,
			model,
			latencyMs: Date.now() - startedAt,
			message: `Connected (${reply.slice(0, 40)})`,
		};
	} catch (err) {
		const aiErr = err instanceof AiProviderError ? err : null;
		return {
			ok: false,
			provider,
			model,
			latencyMs: Date.now() - startedAt,
			message: err instanceof Error ? err.message : "Connection test failed",
			errorCode: aiErr?.code,
		};
	}
}

export interface FetchModelsResult {
	ok: boolean;
	provider: string;
	models: string[];
	latencyMs: number;
	message?: string;
	error?: string;
	code?: string;
	status?: number;
}

/**
 * Pings the provider and fetches available models for the configured API key / endpoint.
 */
export async function fetchAvailableModels(
	settings: ExtensionSettings,
	fetchFn: FetchLike = fetch,
	timeoutMs: number = DEFAULT_AI_TIMEOUT_MS,
): Promise<FetchModelsResult> {
	const startedAt = Date.now();
	const provider = settings.aiProvider;
	if (provider === "none") {
		return { ok: false, provider, models: [], latencyMs: 0, error: "AI provider is disabled." };
	}

	try {
		const config = resolveProviderConfig(settings);

		if (provider === "gemini") {
			const url = "https://generativelanguage.googleapis.com/v1beta/models";
			const res = await fetchWithTimeout(
				fetchFn,
				url,
				{
					method: "GET",
					headers: { "x-goog-api-key": config.apiKey },
				},
				timeoutMs,
				provider,
			);
			await assertOkResponse(res, provider);
			const payload = (await res.json()) as {
				models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
			};
			const models = (payload.models ?? [])
				.filter((m) => {
					const name = (m.name ?? "").replace(/^models\//, "");
					const supportsGen =
						!m.supportedGenerationMethods ||
						m.supportedGenerationMethods.includes("generateContent");
					return supportsGen && /^(gemini|gemma)/i.test(name);
				})
				.map((m) => (m.name ?? "").replace(/^models\//, ""))
				.filter(Boolean)
				.sort();

			return {
				ok: true,
				provider,
				models,
				latencyMs: Date.now() - startedAt,
				message: `Connected — ${models.length} Gemini/Gemma models available`,
			};
		}

		if (provider === "ollama") {
			const baseRoot = config.endpoint
				.replace(/\/v1\/chat\/completions\/?$/, "")
				.replace(/\/v1\/?$/, "")
				.replace(/\/+$/, "");
			const res = await fetchWithTimeout(
				fetchFn,
				`${baseRoot}/api/tags`,
				{ method: "GET" },
				timeoutMs,
				provider,
			);
			await assertOkResponse(res, provider);
			const payload = (await res.json()) as { models?: Array<{ name?: string }> };
			const models = (payload.models ?? [])
				.map((m) => m.name ?? "")
				.filter(Boolean)
				.sort();
			return {
				ok: true,
				provider,
				models,
				latencyMs: Date.now() - startedAt,
				message: `Connected — ${models.length} local Ollama models found`,
			};
		}

		if (provider === "anthropic") {
			const res = await fetchWithTimeout(
				fetchFn,
				"https://api.anthropic.com/v1/models",
				{
					method: "GET",
					headers: buildAnthropicHeaders(config.apiKey),
				},
				timeoutMs,
				provider,
			);
			await assertOkResponse(res, provider);
			const payload = (await res.json()) as { data?: Array<{ id?: string }> };
			const models = extractModelIds(payload);
			return {
				ok: true,
				provider,
				models,
				latencyMs: Date.now() - startedAt,
				message: `Connected — ${models.length} Claude models available`,
			};
		}

		if (provider === "openrouter") {
			const keyRes = await fetchWithTimeout(
				fetchFn,
				"https://openrouter.ai/api/v1/auth/key",
				{
					method: "GET",
					headers: { Authorization: `Bearer ${config.apiKey}` },
				},
				timeoutMs,
				provider,
			);
			await assertOkResponse(keyRes, provider);
			const modelsRes = await fetchWithTimeout(
				fetchFn,
				"https://openrouter.ai/api/v1/models",
				{
					method: "GET",
					headers: { Authorization: `Bearer ${config.apiKey}` },
				},
				timeoutMs,
				provider,
			);
			const payload = modelsRes.ok
				? ((await modelsRes.json()) as { data?: Array<{ id?: string }> })
				: { data: [] };
			const models = extractModelIds(payload, 150);
			return {
				ok: true,
				provider,
				models,
				latencyMs: Date.now() - startedAt,
				message: `Connected — ${models.length} OpenRouter models loaded`,
			};
		}

		// openai-compat / LM Studio
		const headers: Record<string, string> = {};
		if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
		const baseEndpoint = config.endpoint.replace(/\/chat\/completions\/?$/, "").replace(/\/+$/, "");
		const res = await fetchWithTimeout(
			fetchFn,
			`${baseEndpoint}/models`,
			{
				method: "GET",
				headers,
			},
			timeoutMs,
			provider,
		);
		await assertOkResponse(res, provider);
		const payload = (await res.json()) as { data?: Array<{ id?: string }> };
		const models = extractModelIds(payload);
		return {
			ok: true,
			provider,
			models,
			latencyMs: Date.now() - startedAt,
			message: `Connected — ${models.length} models available`,
		};
	} catch (err) {
		const aiErr = err instanceof AiProviderError ? err : null;
		return {
			ok: false,
			provider,
			models: [],
			latencyMs: Date.now() - startedAt,
			error: err instanceof Error ? err.message : String(err),
			code: aiErr?.code,
			status: aiErr?.status,
		};
	}
}
