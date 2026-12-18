import { describe, expect, it } from "bun:test";
import {
	AiProviderError,
	DEFAULT_AI_TIMEOUT_MS,
	buildFieldDraftMessages,
	buildResumeParseMessages,
	chatCompletion,
	cleanAndParseJson,
	fetchAvailableModels,
	parseJsonWithSchema,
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
