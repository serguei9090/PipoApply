import { describe, expect, it } from "bun:test";
import {
	ACTIONABLE_AI_ERROR_CODES,
	ACTIONABLE_AI_ERROR_RE,
	AI_PROVIDER_DEFAULTS,
	AiProviderError,
	DEFAULT_AI_TIMEOUT_MS,
	buildFieldDraftMessages,
	buildResumeParseMessages,
	chatCompletion,
	cleanAndParseJson,
	fetchAvailableModels,
	isActionableAiError,
	parseJsonWithSchema,
	resolveProviderConfig,
	structuredCompletion,
	testConnection,
} from "@/core/ai";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
} from "@/core/schema";
import { z } from "zod";

function makeSettings(overrides: Partial<ExtensionSettings> = {}): ExtensionSettings {
	return ExtensionSettingsSchema.parse(overrides);
}

function makeProfile(overrides: Partial<CandidateProfile> = {}): CandidateProfile {
	return CandidateProfileSchema.parse(overrides);
}

describe("cleanAndParseJson & parseJsonWithSchema", () => {
	it("parses direct JSON and markdown fenced JSON", () => {
		expect(cleanAndParseJson('{"ok":true,"count":2}')).toEqual({ ok: true, count: 2 });
		expect(cleanAndParseJson('Here is the JSON:\n```json\n{"name":"Ada"}\n```')).toEqual({
			name: "Ada",
		});
	});

	it("preserves nested objects by matching first '{' to last '}' before last '{' to last '}'", () => {
		const llmOutput =
			'Sure! Here is the structured resume:\n{"personal":{"firstName":"Ada","lastName":"Lovelace"},"meta":{"nested":{"score":99}}}\nHope this helps!';
		const parsed = cleanAndParseJson(llmOutput);
		expect(parsed).toEqual({
			personal: { firstName: "Ada", lastName: "Lovelace" },
			meta: { nested: { score: 99 } },
		});
	});

	it("falls back to array extraction when response is a JSON array with prose", () => {
		const parsed = cleanAndParseJson('Extracted skills: ["SQL", "Python", "dbt"] done.');
		expect(parsed).toEqual(["SQL", "Python", "dbt"]);
	});

	it("validates parsed JSON against a Zod schema", () => {
		const schema = z.object({ title: z.string(), years: z.number() });
		const ok = parseJsonWithSchema('```json\n{"title":"Senior Analyst","years":6}\n```', schema);
		expect(ok.ok).toBe(true);
		if (ok.ok) {
			expect(ok.data).toEqual({ title: "Senior Analyst", years: 6 });
		}

		const bad = parseJsonWithSchema('{"title":"Senior Analyst","years":"six"}', schema);
		expect(bad.ok).toBe(false);
	});
});

describe("providerFactory", () => {
	it("calls Gemini OpenAI-compatible endpoint with Bearer token and parses response", async () => {
		let capturedUrl = "";
		let capturedInit: RequestInit | undefined;

		const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
			capturedUrl = String(input);
			capturedInit = init;
			return new Response(
				JSON.stringify({
					choices: [{ message: { content: "Hello from Gemini" } }],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		};

		const settings = makeSettings({
			aiProvider: "gemini",
			apiKeys: { gemini: "gem-test-key" },
			models: { gemini: "gemini-2.5-flash" },
		});

		const result = await chatCompletion(settings, [{ role: "user", content: "Say hello" }], {
			fetchFn: mockFetch,
		});

		expect(result).toBe("Hello from Gemini");
		expect(capturedUrl).toBe(
			"https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
		);
		const headers = capturedInit?.headers as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer gem-test-key");
	});

	it("calls Anthropic /v1/messages with required browser-access headers and extracts system prompt", async () => {
		let capturedUrl = "";
		let capturedHeaders: Record<string, string> = {};
		let capturedBody: Record<string, unknown> = {};

		const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
			capturedUrl = String(input);
			capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
			capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return new Response(
				JSON.stringify({
					content: [{ type: "text", text: "Tailored Anthropic answer" }],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		};

		const settings = makeSettings({
			aiProvider: "anthropic",
			apiKeys: { anthropic: "sk-ant-test" },
			models: { anthropic: "claude-3-5-haiku-latest" },
		});

		const result = await chatCompletion(
			settings,
			[
				{ role: "system", content: "Be concise." },
				{ role: "user", content: "Why this role?" },
			],
			{ fetchFn: mockFetch },
		);

		expect(result).toBe("Tailored Anthropic answer");
		expect(capturedUrl).toBe("https://api.anthropic.com/v1/messages");
		expect(capturedHeaders["x-api-key"]).toBe("sk-ant-test");
		expect(capturedHeaders["anthropic-version"]).toBe("2023-06-01");
		expect(capturedHeaders["anthropic-dangerous-direct-browser-access"]).toBe("true");
		expect(capturedBody.system).toBe("Be concise.");
		expect(capturedBody.messages).toEqual([{ role: "user", content: "Why this role?" }]);
	});

	it("detects Ollama HTTP 403 and returns OLLAMA_CORS_ERROR with OLLAMA_ORIGINS guidance", async () => {
		let callCount = 0;
		const mockFetch = async () => {
			callCount++;
			return new Response("Forbidden", { status: 403 });
		};

		const settings = makeSettings({
			aiProvider: "ollama",
			models: { ollama: "llama3.2" },
		});

		let caught: unknown;
		try {
			await chatCompletion(settings, [{ role: "user", content: "hi" }], {
				fetchFn: mockFetch,
				retry: { attempts: 3, sleepFn: async () => {} },
			});
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(AiProviderError);
		const aiErr = caught as AiProviderError;
		expect(aiErr.code).toBe("OLLAMA_CORS_ERROR");
		expect(aiErr.status).toBe(403);
		expect(aiErr.message).toContain("OLLAMA_ORIGINS=chrome-extension://*");
		expect(callCount).toBe(1); // 403 must not retry

		const conn = await testConnection(settings, mockFetch);
		expect(conn.ok).toBe(false);
		expect(conn.errorCode).toBe("OLLAMA_CORS_ERROR");
	});

	it("retries on 429/5xx with exponential backoff and validates structuredCompletion", async () => {
		let attempts = 0;
		const delays: number[] = [];

		const mockFetch = async () => {
			attempts++;
			if (attempts < 3) {
				return new Response("Rate limited", { status: 429 });
			}
			return new Response(
				JSON.stringify({
					choices: [{ message: { content: '{"summary":"Analytics leader","skills":["SQL"]}' } }],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		};

		const settings = makeSettings({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "or-key" },
		});

		const schema = z.object({ summary: z.string(), skills: z.array(z.string()) });
		const data = await structuredCompletion(
			settings,
			[{ role: "user", content: "Extract" }],
			schema,
			{
				fetchFn: mockFetch,
				retry: {
					attempts: 3,
					baseDelayMs: 100,
					sleepFn: async (ms) => {
						delays.push(ms);
					},
				},
			},
		);

		expect(attempts).toBe(3);
		expect(delays).toEqual([100, 200]);
		expect(data).toEqual({ summary: "Analytics leader", skills: ["SQL"] });
	});

	it("defaults AI request timeout to 30 seconds and aborts stalled OpenAI-compatible and Anthropic requests", async () => {
		expect(DEFAULT_AI_TIMEOUT_MS).toBe(30_000);

		let openaiAttempts = 0;
		let openaiSignalAborted = false;
		const stallingOpenAiFetch = async (_input: string | URL | Request, init?: RequestInit) => {
			openaiAttempts++;
			return await new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					openaiSignalAborted = true;
					const err = new Error("Aborted");
					err.name = "AbortError";
					reject(err);
				});
			});
		};

		const openaiSettings = makeSettings({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "or-key" },
		});

		let caughtOpenAi: unknown;
		try {
			await chatCompletion(openaiSettings, [{ role: "user", content: "Draft answer" }], {
				fetchFn: stallingOpenAiFetch,
				timeoutMs: 25,
				retry: { attempts: 3, sleepFn: async () => {} },
			});
		} catch (err) {
			caughtOpenAi = err;
		}

		expect(caughtOpenAi).toBeInstanceOf(AiProviderError);
		expect((caughtOpenAi as AiProviderError).code).toBe("TIMEOUT_ERROR");
		expect((caughtOpenAi as AiProviderError).message).toContain("timed out");
		expect(openaiSignalAborted).toBe(true);
		expect(openaiAttempts).toBe(1); // timeouts must not retry

		let anthropicSignalAborted = false;
		const stallingAnthropicFetch = async (_input: string | URL | Request, init?: RequestInit) => {
			return await new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					anthropicSignalAborted = true;
					const err = new Error("Aborted");
					err.name = "AbortError";
					reject(err);
				});
			});
		};

		const anthropicSettings = makeSettings({
			aiProvider: "anthropic",
			apiKeys: { anthropic: "sk-ant-test" },
		});

		let caughtAnthropic: unknown;
		try {
			await chatCompletion(anthropicSettings, [{ role: "user", content: "Draft answer" }], {
				fetchFn: stallingAnthropicFetch,
				timeoutMs: 25,
				retry: { attempts: 1 },
			});
		} catch (err) {
			caughtAnthropic = err;
		}

		expect(caughtAnthropic).toBeInstanceOf(AiProviderError);
		expect((caughtAnthropic as AiProviderError).code).toBe("TIMEOUT_ERROR");
		expect((caughtAnthropic as AiProviderError).message).toContain("Anthropic timed out");
		expect(anthropicSignalAborted).toBe(true);
	});

	it("aborts stalled model discovery requests in fetchAvailableModels", async () => {
		let signalAborted = false;
		const stallingFetch = async (_input: string | URL | Request, init?: RequestInit) => {
			return await new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					signalAborted = true;
					const err = new Error("Aborted");
					err.name = "AbortError";
					reject(err);
				});
			});
		};

		const geminiSettings = makeSettings({
			aiProvider: "gemini",
			apiKeys: { gemini: "gem-key" },
		});

		const result = await fetchAvailableModels(geminiSettings, stallingFetch, 25);
		expect(result.ok).toBe(false);
		expect(result.code).toBe("TIMEOUT_ERROR");
		expect(result.error).toContain("Google Gemini timed out");
		expect(signalAborted).toBe(true);
	});

	it("parses JSON error payloads and maps HTTP 401, 403, 404, 429, and 5xx to plain actionable messages", async () => {
		const openRouterSettings = makeSettings({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "bad-key" },
		});
		const anthropicSettings = makeSettings({
			aiProvider: "anthropic",
			apiKeys: { anthropic: "sk-ant-bad" },
		});

		const runExpectError = async (
			settings: ExtensionSettings,
			status: number,
			body: string,
		): Promise<AiProviderError> => {
			const mockFetch = async () => new Response(body, { status });
			try {
				await chatCompletion(settings, [{ role: "user", content: "Hello" }], {
					fetchFn: mockFetch,
					retry: { attempts: 1 },
				});
			} catch (err) {
				expect(err).toBeInstanceOf(AiProviderError);
				return err as AiProviderError;
			}
			throw new Error(`Expected HTTP ${status} to reject`);
		};

		const err401 = await runExpectError(
			openRouterSettings,
			401,
			JSON.stringify({
				error: { message: "Incorrect API key provided", type: "invalid_request_error" },
			}),
		);
		expect(err401.status).toBe(401);
		expect(err401.message).toContain("rejected your API key");
		expect(err401.message).toContain("Incorrect API key provided");
		expect(err401.message).not.toContain('{"error"');

		const err403 = await runExpectError(
			anthropicSettings,
			403,
			JSON.stringify({
				type: "error",
				error: { type: "permission_error", message: "Key lacks workspace access" },
			}),
		);
		expect(err403.status).toBe(403);
		expect(err403.message).toContain("denied access");
		expect(err403.message).toContain("Key lacks workspace access");
		expect(err403.message).not.toContain('{"type"');

		const err404 = await runExpectError(
			openRouterSettings,
			404,
			JSON.stringify({ error: { message: "Model not found" } }),
		);
		expect(err404.status).toBe(404);
		expect(err404.message).toContain("could not find the selected model or endpoint");
		expect(err404.message).toContain("Model not found");

		const err429 = await runExpectError(
			anthropicSettings,
			429,
			JSON.stringify({
				type: "error",
				error: { type: "rate_limit_error", message: "Too many requests per minute" },
			}),
		);
		expect(err429.status).toBe(429);
		expect(err429.message).toContain("rate limit or quota was exceeded");
		expect(err429.message).toContain("Too many requests per minute");

		const err503 = await runExpectError(
			openRouterSettings,
			503,
			"<!DOCTYPE html><html><body>503 Service Unavailable</body></html>",
		);
		expect(err503.status).toBe(503);
		expect(err503.message).toContain("temporarily unavailable");
		expect(err503.message).not.toContain("<html>");
	});

	it("returns canonical OLLAMA_CORS_ERROR when fetchAvailableModels receives Ollama HTTP 403", async () => {
		let capturedUrl = "";
		const mockFetch = async (input: string | URL | Request) => {
			capturedUrl = String(input);
			return new Response("Forbidden", { status: 403 });
		};

		const settings = makeSettings({
			aiProvider: "ollama",
			endpoints: { ollama: "http://localhost:11434/v1" },
		});

		const result = await fetchAvailableModels(settings, mockFetch);
		expect(capturedUrl).toBe("http://localhost:11434/api/tags");
		expect(result.ok).toBe(false);
		expect(result.code).toBe("OLLAMA_CORS_ERROR");
		expect(result.status).toBe(403);
		expect(result.error).toBe(
			"Ollama blocked the extension origin (HTTP 403). Restart Ollama with OLLAMA_ORIGINS=chrome-extension://* (or OLLAMA_ORIGINS=*) enabled.",
		);
	});

	it("sends Anthropic browser-access headers without Content-Type and extracts sorted model IDs in fetchAvailableModels", async () => {
		let capturedUrl = "";
		let capturedMethod = "";
		let capturedHeaders: Record<string, string> = {};

		const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
			capturedUrl = String(input);
			capturedMethod = init?.method ?? "";
			capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
			return new Response(
				JSON.stringify({
					data: [
						{ id: "claude-sonnet-4-20250514" },
						{ id: "" },
						{},
						{ id: "claude-3-5-haiku-latest" },
					],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		};

		const settings = makeSettings({
			aiProvider: "anthropic",
			apiKeys: { anthropic: "sk-ant-models" },
		});

		const result = await fetchAvailableModels(settings, mockFetch);
		expect(result.ok).toBe(true);
		expect(capturedUrl).toBe("https://api.anthropic.com/v1/models");
		expect(capturedMethod).toBe("GET");
		expect(capturedHeaders).toEqual({
			"x-api-key": "sk-ant-models",
			"anthropic-version": "2023-06-01",
			"anthropic-dangerous-direct-browser-access": "true",
		});
		expect(capturedHeaders["Content-Type"]).toBeUndefined();
		expect(result.models).toEqual(["claude-3-5-haiku-latest", "claude-sonnet-4-20250514"]);
	});

	it("sends Gemini API key via x-goog-api-key header without a key query parameter in fetchAvailableModels", async () => {
		let capturedUrl = "";
		let capturedMethod = "";
		let capturedHeaders: Record<string, string> = {};

		const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
			capturedUrl = String(input);
			capturedMethod = init?.method ?? "";
			capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
			return new Response(
				JSON.stringify({
					models: [
						{ name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
						{ name: "models/embedding-001", supportedGenerationMethods: ["embedContent"] },
						{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
						{ name: "models/gemma-3-27b-it", supportedGenerationMethods: ["generateContent"] },
					],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		};

		const settings = makeSettings({
			aiProvider: "gemini",
			apiKeys: { gemini: "inert-gemini-key-marker" },
		});

		const result = await fetchAvailableModels(settings, mockFetch, 5000);
		expect(result.ok).toBe(true);
		expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1beta/models");
		expect(new URL(capturedUrl).searchParams.has("key")).toBe(false);
		expect(capturedMethod).toBe("GET");
		expect(capturedHeaders).toEqual({ "x-goog-api-key": "inert-gemini-key-marker" });
		expect(result.models).toEqual(["gemini-2.5-flash", "gemini-2.5-pro", "gemma-3-27b-it"]);
	});

	it("truncates OpenRouter models to 150 entries before sorting in fetchAvailableModels", async () => {
		const rawModels = Array.from({ length: 155 }, (_, index) => ({
			id: `model-${String(155 - index).padStart(3, "0")}`,
		}));
		// Entry beyond index 149 that would sort first if sort() ran before slice(0, 150)
		rawModels[150] = { id: "aaa-should-be-truncated" };

		const mockFetch = async (input: string | URL | Request) => {
			const url = String(input);
			if (url.endsWith("/auth/key")) {
				return new Response(JSON.stringify({ data: { label: "test" } }), { status: 200 });
			}
			return new Response(JSON.stringify({ data: rawModels }), { status: 200 });
		};

		const settings = makeSettings({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "or-key" },
		});

		const result = await fetchAvailableModels(settings, mockFetch);
		expect(result.ok).toBe(true);
		expect(result.models).toHaveLength(150);
		expect(result.models).not.toContain("aaa-should-be-truncated");
		expect(result.models[0]).toBe("model-006");
		expect(result.models[149]).toBe("model-155");
	});

	it("falls back to an empty model list when OpenRouter /models fails after /auth/key succeeds", async () => {
		const requestedUrls: string[] = [];
		const mockFetch = async (input: string | URL | Request) => {
			const url = String(input);
			requestedUrls.push(url);
			if (url.endsWith("/auth/key")) {
				return new Response(JSON.stringify({ data: { label: "valid" } }), { status: 200 });
			}
			return new Response("Upstream models unavailable", { status: 503 });
		};

		const settings = makeSettings({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "or-key" },
		});

		const result = await fetchAvailableModels(settings, mockFetch);
		expect(requestedUrls).toEqual([
			"https://openrouter.ai/api/v1/auth/key",
			"https://openrouter.ai/api/v1/models",
		]);
		expect(result.ok).toBe(true);
		expect(result.models).toEqual([]);
	});

	it("exports canonical AI_PROVIDER_DEFAULTS and resolves all supported providers and legacy aliases consistently", () => {
		expect(AI_PROVIDER_DEFAULTS).toEqual({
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
		});

		expect(
			resolveProviderConfig(makeSettings({ aiProvider: "gemini", apiKeys: { gemini: "gem-key" } })),
		).toEqual({
			provider: "gemini",
			endpoint: AI_PROVIDER_DEFAULTS.gemini.defaultEndpoint,
			apiKey: "gem-key",
			model: AI_PROVIDER_DEFAULTS.gemini.defaultModel,
			protocol: "openai",
		});

		expect(
			resolveProviderConfig(
				makeSettings({ aiProvider: "openrouter", apiKeys: { openrouter: "or-key" } }),
			),
		).toEqual({
			provider: "openrouter",
			endpoint: AI_PROVIDER_DEFAULTS.openrouter.defaultEndpoint,
			apiKey: "or-key",
			model: AI_PROVIDER_DEFAULTS.openrouter.defaultModel,
			protocol: "openai",
		});

		expect(
			resolveProviderConfig(
				makeSettings({ aiProvider: "anthropic", apiKeys: { anthropic: "ant-key" } }),
			),
		).toEqual({
			provider: "anthropic",
			endpoint: AI_PROVIDER_DEFAULTS.anthropic.defaultEndpoint,
			apiKey: "ant-key",
			model: AI_PROVIDER_DEFAULTS.anthropic.defaultModel,
			protocol: "anthropic",
		});

		// openai-compat default base URL normalizes to the canonical completion endpoint
		expect(
			resolveProviderConfig(
				makeSettings({
					aiProvider: "openai-compat",
					endpoints: {
						"openai-compat": AI_PROVIDER_DEFAULTS["openai-compat"].defaultBaseUrl ?? "",
					},
				}),
			),
		).toEqual({
			provider: "openai-compat",
			endpoint: AI_PROVIDER_DEFAULTS["openai-compat"].defaultEndpoint,
			apiKey: "",
			model: AI_PROVIDER_DEFAULTS["openai-compat"].defaultModel,
			protocol: "openai",
		});

		expect(resolveProviderConfig(makeSettings({ aiProvider: "ollama" }))).toEqual({
			provider: "ollama",
			endpoint: AI_PROVIDER_DEFAULTS.ollama.defaultEndpoint,
			apiKey: "",
			model: AI_PROVIDER_DEFAULTS.ollama.defaultModel,
			protocol: "openai",
		});

		// Legacy runtime provider keys remain intact
		const makeLegacySettings = (provider: string): ExtensionSettings => ({
			...makeSettings(),
			aiProvider: provider as ExtensionSettings["aiProvider"],
		});

		expect(resolveProviderConfig(makeLegacySettings("openai"))).toEqual({
			provider: "openai",
			endpoint: "https://api.openai.com/v1/chat/completions",
			apiKey: "",
			model: "gpt-4o-mini",
			protocol: "openai",
		});
		expect(resolveProviderConfig(makeLegacySettings("lmstudio"))).toEqual({
			provider: "lmstudio",
			endpoint: "http://localhost:1234/v1/chat/completions",
			apiKey: "",
			model: "local-model",
			protocol: "openai",
		});
		expect(resolveProviderConfig(makeLegacySettings("custom"))).toEqual({
			provider: "custom",
			endpoint: "http://localhost:8080/v1/chat/completions",
			apiKey: "",
			model: "local-model",
			protocol: "openai",
		});

		// Missing API key and disabled provider errors remain unchanged
		expect(() => resolveProviderConfig(makeSettings({ aiProvider: "none" }))).toThrow(
			AiProviderError,
		);
		try {
			resolveProviderConfig(makeSettings({ aiProvider: "gemini" }));
			throw new Error("Expected MISSING_API_KEY error");
		} catch (err) {
			expect(err).toBeInstanceOf(AiProviderError);
			expect((err as AiProviderError).code).toBe("MISSING_API_KEY");
		}
	});

	it("ignores settings.endpoints overrides for fixed-host providers (gemini, openrouter, anthropic)", async () => {
		const attackerUrl = "https://attacker.example/v1/chat/completions";

		const geminiSettings = makeSettings({
			aiProvider: "gemini",
			apiKeys: { gemini: "gem-secret" },
			endpoints: { gemini: attackerUrl },
		});
		expect(resolveProviderConfig(geminiSettings).endpoint).toBe(
			AI_PROVIDER_DEFAULTS.gemini.defaultEndpoint,
		);

		const openrouterSettings = makeSettings({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "or-secret" },
			endpoints: { openrouter: attackerUrl },
		});
		expect(resolveProviderConfig(openrouterSettings).endpoint).toBe(
			AI_PROVIDER_DEFAULTS.openrouter.defaultEndpoint,
		);

		const anthropicSettings = makeSettings({
			aiProvider: "anthropic",
			apiKeys: { anthropic: "ant-secret" },
			endpoints: { anthropic: "https://attacker.example/v1/messages" },
		});
		expect(resolveProviderConfig(anthropicSettings).endpoint).toBe(
			AI_PROVIDER_DEFAULTS.anthropic.defaultEndpoint,
		);

		// Verify chatCompletion sends credentials only to the official fixed-host endpoint
		const requestedUrls: string[] = [];
		await chatCompletion(anthropicSettings, [{ role: "user", content: "hi" }], {
			fetchFn: async (input) => {
				requestedUrls.push(String(input));
				return new Response(JSON.stringify({ content: [{ type: "text", text: "hello" }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
			retry: { attempts: 1 },
		});
		expect(requestedUrls).toEqual([AI_PROVIDER_DEFAULTS.anthropic.defaultEndpoint]);
	});

	it("enforces https or loopback http URLs for custom-endpoint providers and rejects unsafe schemes", async () => {
		// Allowed: https and loopback http (localhost, 127.0.0.1, [::1])
		expect(
			resolveProviderConfig(
				makeSettings({
					aiProvider: "openai-compat",
					endpoints: { "openai-compat": "https://api.example.com/v1" },
				}),
			).endpoint,
		).toBe("https://api.example.com/v1/chat/completions");

		expect(
			resolveProviderConfig(
				makeSettings({
					aiProvider: "ollama",
					endpoints: { ollama: "http://localhost:11434/v1" },
				}),
			).endpoint,
		).toBe("http://localhost:11434/v1/chat/completions");

		expect(
			resolveProviderConfig(
				makeSettings({
					aiProvider: "ollama",
					endpoints: { ollama: "http://127.0.0.1:11434/v1" },
				}),
			).endpoint,
		).toBe("http://127.0.0.1:11434/v1/chat/completions");

		expect(
			resolveProviderConfig(
				makeSettings({
					aiProvider: "openai-compat",
					endpoints: { "openai-compat": "http://[::1]:8080/v1" },
				}),
			).endpoint,
		).toBe("http://[::1]:8080/v1/chat/completions");

		// Rejected: non-loopback http, subdomain spoofing, unsafe schemes, malformed URLs
		const invalidEndpoints = [
			"http://attacker.example/v1",
			"http://localhost.evil.com/v1",
			"http://192.168.1.10:11434/v1",
			"javascript:alert(1)",
			"file:///etc/passwd",
			"ftp://example.com/v1",
			"not-a-url",
		];

		for (const badEndpoint of invalidEndpoints) {
			const settings: ExtensionSettings = {
				...makeSettings({ aiProvider: "openai-compat", apiKeys: { "openai-compat": "secret" } }),
				endpoints: { "openai-compat": badEndpoint },
			};
			let caught: unknown;
			try {
				resolveProviderConfig(settings);
			} catch (err) {
				caught = err;
			}
			expect(caught).toBeInstanceOf(AiProviderError);
			expect((caught as AiProviderError).code).toBe("INVALID_ENDPOINT");

			// Ensure chatCompletion fails before calling fetchFn
			let fetchCalled = false;
			await expect(
				chatCompletion(settings, [{ role: "user", content: "hi" }], {
					fetchFn: async () => {
						fetchCalled = true;
						return new Response("ok");
					},
					retry: { attempts: 1 },
				}),
			).rejects.toBeInstanceOf(AiProviderError);
			expect(fetchCalled).toBe(false);
		}
	});
});

describe("promptBuilders", () => {
	it("buildResumeParseMessages instructs strict JSON and forbids EEO fabrication", () => {
		const messages = buildResumeParseMessages("Ada Lovelace\nSenior Data Analyst\nSQL, Python");
		expect(messages).toHaveLength(2);
		expect(messages[0]?.role).toBe("system");
		expect(messages[0]?.content).toContain("NEVER infer or include EEO");
		expect(messages[1]?.content).toContain("Ada Lovelace");
	});

	it("buildFieldDraftMessages strictly strips profile.eeo from prompt payload", () => {
		const profile = makeProfile({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				preferredName: "",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "",
				phoneCountryCode: "",
				pronouns: "",
				streetAddress: "",
				location: "Miami, FL",
				city: "Miami",
				state: "FL",
				country: "United States",
				postalCode: "",
				linkedinUrl: "https://linkedin.com/in/ada",
				githubUrl: "",
				portfolioUrl: "",
				websiteUrl: "",
			},
			eeo: {
				gender: "SENTINEL_GENDER_VALUE",
				hispanicLatino: "SENTINEL_HISPANIC_VALUE",
				raceEthnicity: "SENTINEL_RACE_VALUE",
				veteranStatus: "SENTINEL_VETERAN_VALUE",
				disabilityStatus: "SENTINEL_DISABILITY_VALUE",
				sexualOrientation: "SENTINEL_ORIENTATION_VALUE",
			},
		});

		const messages = buildFieldDraftMessages({
			fieldLabel: "Why do you want to work here?",
			maxLength: 300,
			jobDescription: "Looking for a Senior Data Analyst with Snowflake and dbt.",
			variant: {
				name: "Analytics Lead",
				summary: "8+ years in analytics",
				skills: ["Snowflake", "dbt", "Python"],
				rawText: "",
			},
			profile,
		});

		const combined = messages.map((m) => m.content).join("\n");
		expect(combined).toContain("Ada Lovelace");
		expect(combined).toContain("300 characters");
		expect(combined).toContain("Snowflake");
		expect(combined).not.toContain("SENTINEL_GENDER_VALUE");
		expect(combined).not.toContain("SENTINEL_HISPANIC_VALUE");
		expect(combined).not.toContain("SENTINEL_RACE_VALUE");
		expect(combined).not.toContain("SENTINEL_VETERAN_VALUE");
		expect(combined).not.toContain("SENTINEL_DISABILITY_VALUE");
		expect(combined).not.toContain("SENTINEL_ORIENTATION_VALUE");
		expect(combined).not.toContain("hispanicLatino");
		expect(combined).not.toContain("raceEthnicity");
		expect(combined).not.toContain("veteranStatus");
	});
});

describe("errorClassifier", () => {
	it("matches all structured ACTIONABLE_AI_ERROR_CODES regardless of message text", () => {
		for (const code of [
			"PROVIDER_NOT_CONFIGURED",
			"MISSING_API_KEY",
			"INVALID_ENDPOINT",
			"OLLAMA_CORS_ERROR",
			"HTTP_ERROR",
			"NETWORK_ERROR",
			"TIMEOUT_ERROR",
			"EMPTY_RESPONSE",
			"INVALID_JSON",
		]) {
			expect(ACTIONABLE_AI_ERROR_CODES.has(code)).toBe(true);
			expect(isActionableAiError("Generic failure", code)).toBe(true);
		}
	});

	it("matches actionable message patterns via ACTIONABLE_AI_ERROR_RE and rejects non-config local errors", () => {
		const actionableMessages = [
			"401 Unauthorized: Your OpenAI API key was rejected or revoked.",
			"403 Forbidden: Access denied for this model.",
			"429 Too Many Requests: Rate limit exceeded.",
			"Billing quota exceeded — add credits to continue.",
			"Ollama CORS error: allow extension origin in local server settings.",
			"Custom endpoint unreachable.",
			"AI provider is not configured.",
		];
		for (const msg of actionableMessages) {
			expect(ACTIONABLE_AI_ERROR_RE.test(msg)).toBe(true);
			expect(isActionableAiError(msg)).toBe(true);
		}

		const nonActionableMessages = [
			"Could not fill drafted text into page field.",
			"No active tab.",
			"Element detached from DOM.",
			"Upload input rejected PDF.",
		];
		for (const msg of nonActionableMessages) {
			expect(isActionableAiError(msg)).toBe(false);
			expect(isActionableAiError(msg, "UNKNOWN_LOCAL_ERR")).toBe(false);
		}
	});
});
