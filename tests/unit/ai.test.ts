import { describe, expect, it } from "bun:test";
import {
	AiProviderError,
	buildFieldDraftMessages,
	buildResumeParseMessages,
	chatCompletion,
	cleanAndParseJson,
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
		expect(combined).not.toContain("SENTINEL_RACE_VALUE");
		expect(combined).not.toContain("SENTINEL_VETERAN_VALUE");
		expect(combined).not.toContain("SENTINEL_DISABILITY_VALUE");
		expect(combined).not.toContain("SENTINEL_ORIENTATION_VALUE");
		expect(combined).not.toContain("raceEthnicity");
		expect(combined).not.toContain("veteranStatus");
	});
});
