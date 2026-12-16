import type { ExtensionSettings } from "@/core/schema";
import type { z } from "zod";
import { parseJsonWithSchema } from "./jsonParser";

export type AiErrorCode =
	| "PROVIDER_NOT_CONFIGURED"
	| "MISSING_API_KEY"
	| "OLLAMA_CORS_ERROR"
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

export interface ChatCompletionOptions {
	temperature?: number;
	maxTokens?: number;
	jsonMode?: boolean;
	fetchFn?: FetchLike;
	retry?: RetryOptions;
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

const DEFAULT_ENDPOINTS: Record<string, string> = {
	gemini: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
	openrouter: "https://openrouter.ai/api/v1/chat/completions",
	"openai-compat": "https://api.openai.com/v1/chat/completions",
	openai: "https://api.openai.com/v1/chat/completions",
	lmstudio: "http://localhost:1234/v1/chat/completions",
	custom: "http://localhost:8080/v1/chat/completions",
	ollama: "http://localhost:11434/v1/chat/completions",
	anthropic: "https://api.anthropic.com/v1/messages",
};

const DEFAULT_MODELS: Record<string, string> = {
	gemini: "gemini-2.5-flash",
	openrouter: "google/gemini-2.5-flash",
	"openai-compat": "gpt-4o-mini",
	openai: "gpt-4o-mini",
	lmstudio: "local-model",
	custom: "local-model",
	ollama: "llama3.2",
	anthropic: "claude-3-5-haiku-latest",
};

const PROVIDERS_REQUIRING_KEY = new Set(["gemini", "openrouter", "anthropic"]);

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

	const customEndpoint = settings.endpoints?.[provider]?.trim();
	const defaultEndpoint = DEFAULT_ENDPOINTS[provider] ?? DEFAULT_ENDPOINTS["openai-compat"] ?? "";
	const protocol: "openai" | "anthropic" = provider === "anthropic" ? "anthropic" : "openai";

	const endpoint =
		protocol === "anthropic"
			? customEndpoint || defaultEndpoint
			: normalizeOpenAiEndpoint(customEndpoint || defaultEndpoint);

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

async function readErrorBody(res: Response): Promise<string> {
	try {
		const text = await res.text();
		return text.slice(0, 300);
	} catch {
		return "";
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

	let res: Response;
	try {
		res = await fetchFn(config.endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-api-key": config.apiKey,
				"anthropic-version": "2023-06-01",
				"anthropic-dangerous-direct-browser-access": "true",
			},
			body: JSON.stringify(body),
		});
	} catch (err) {
		throw new AiProviderError(
			"NETWORK_ERROR",
			`Network error contacting Anthropic: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	if (!res.ok) {
		const detail = await readErrorBody(res);
		throw new AiProviderError(
			"HTTP_ERROR",
			`Anthropic HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
			res.status,
		);
	}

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

	let res: Response;
	try {
		res = await fetchFn(config.endpoint, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		});
	} catch (err) {
		throw new AiProviderError(
			"NETWORK_ERROR",
			`Network error contacting ${config.provider}: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	if (!res.ok) {
		if (res.status === 403 && config.provider === "ollama") {
			throw new AiProviderError(
				"OLLAMA_CORS_ERROR",
				"Ollama blocked the extension origin (HTTP 403). Restart Ollama with OLLAMA_ORIGINS=chrome-extension://* (or OLLAMA_ORIGINS=*) enabled.",
				403,
			);
		}
		const detail = await readErrorBody(res);
		throw new AiProviderError(
			"HTTP_ERROR",
			`${config.provider} HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
			res.status,
		);
	}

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
): Promise<FetchModelsResult> {
	const startedAt = Date.now();
	const provider = settings.aiProvider;
	if (provider === "none") {
		return { ok: false, provider, models: [], latencyMs: 0, error: "AI provider is disabled." };
	}

	try {
		const config = resolveProviderConfig(settings);

		if (provider === "gemini") {
			const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(config.apiKey)}`;
			const res = await fetchFn(url, { method: "GET" });
			if (!res.ok) {
				const errText = await readErrorBody(res);
				throw new AiProviderError(
					"HTTP_ERROR",
					`Gemini error (${res.status}): ${errText || res.statusText}`,
					res.status,
				);
			}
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
			const res = await fetchFn(`${baseRoot}/api/tags`, { method: "GET" });
			if (res.status === 403) {
				throw new AiProviderError(
					"OLLAMA_CORS_ERROR",
					'Ollama rejected the extension origin (HTTP 403). Set OLLAMA_ORIGINS="chrome-extension://*" and restart Ollama.',
					403,
				);
			}
			if (!res.ok) {
				const errText = await readErrorBody(res);
				throw new AiProviderError(
					"HTTP_ERROR",
					`Ollama error (${res.status}): ${errText || res.statusText}`,
					res.status,
				);
			}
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
			const res = await fetchFn("https://api.anthropic.com/v1/models", {
				method: "GET",
				headers: {
					"x-api-key": config.apiKey,
					"anthropic-version": "2023-06-01",
					"anthropic-dangerous-direct-browser-access": "true",
				},
			});
			if (!res.ok) {
				const errText = await readErrorBody(res);
				throw new AiProviderError(
					"HTTP_ERROR",
					`Anthropic error (${res.status}): ${errText || res.statusText}`,
					res.status,
				);
			}
			const payload = (await res.json()) as { data?: Array<{ id?: string }> };
			const models = (payload.data ?? [])
				.map((m) => m.id ?? "")
				.filter(Boolean)
				.sort();
			return {
				ok: true,
				provider,
				models,
				latencyMs: Date.now() - startedAt,
				message: `Connected — ${models.length} Claude models available`,
			};
		}

		if (provider === "openrouter") {
			const keyRes = await fetchFn("https://openrouter.ai/api/v1/auth/key", {
				method: "GET",
				headers: { Authorization: `Bearer ${config.apiKey}` },
			});
			if (!keyRes.ok) {
				const errText = await readErrorBody(keyRes);
				throw new AiProviderError(
					"HTTP_ERROR",
					`OpenRouter key invalid (${keyRes.status}): ${errText || keyRes.statusText}`,
					keyRes.status,
				);
			}
			const modelsRes = await fetchFn("https://openrouter.ai/api/v1/models", {
				method: "GET",
				headers: { Authorization: `Bearer ${config.apiKey}` },
			});
			const payload = modelsRes.ok
				? ((await modelsRes.json()) as { data?: Array<{ id?: string }> })
				: { data: [] };
			const models = (payload.data ?? [])
				.map((m) => m.id ?? "")
				.filter(Boolean)
				.slice(0, 150)
				.sort();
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
		const res = await fetchFn(`${baseEndpoint}/models`, {
			method: "GET",
			headers,
		});
		if (!res.ok) {
			const errText = await readErrorBody(res);
			throw new AiProviderError(
				"HTTP_ERROR",
				`Endpoint error (${res.status}): ${errText || res.statusText}`,
				res.status,
			);
		}
		const payload = (await res.json()) as { data?: Array<{ id?: string }> };
		const models = (payload.data ?? [])
			.map((m) => m.id ?? "")
			.filter(Boolean)
			.sort();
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
