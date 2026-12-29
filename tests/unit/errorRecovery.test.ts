import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	type FillCompleteMessage,
	FillCompleteMessageSchema,
} from "../../src/core/messaging/protocol";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { FieldAssistantCard } from "../../src/entrypoints/sidepanel/FieldAssistantCard";
import { SidePanelApp, buildFillCompleteToast } from "../../src/entrypoints/sidepanel/SidePanelApp";
import {
	buildDiagnosticReportText,
	buildDiagnosticReportUrl,
	sanitizeUrlForReport,
} from "../../src/entrypoints/sidepanel/reportIssue";
import { importResumeFile } from "../../src/features/vault/utils/resumeImport";

const originalChrome = (globalThis as Record<string, unknown>).chrome;
const originalGetHistory = localStore.getHistory;
const originalSetHistory = localStore.setHistory;

afterEach(() => {
	(globalThis as Record<string, unknown>).chrome = originalChrome;
	localStore.getHistory = originalGetHistory;
	localStore.setHistory = originalSetHistory;
});

describe("FillCompleteMessageSchema & toast warnings", () => {
	test("validates FillCompleteMessageSchema with warnings array", () => {
		const parsed = FillCompleteMessageSchema.parse({
			type: "FILL_COMPLETE",
			filledCount: 4,
			totalCount: 5,
			missingFields: [],
			warnings: ["Resume PDF blob not found in local vault."],
			cancelled: false,
			hasCaptcha: false,
		});

		expect(parsed.warnings).toEqual(["Resume PDF blob not found in local vault."]);
	});

	test("keeps warnings optional for backward compatibility", () => {
		const parsed = FillCompleteMessageSchema.parse({
			type: "FILL_COMPLETE",
			filledCount: 3,
			totalCount: 3,
		});

		expect(parsed.warnings).toBeUndefined();
	});

	test("buildFillCompleteToast emits warning variant when warnings are non-empty", () => {
		const msg: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			frameId: 0,
			filledCount: 5,
			totalCount: 5,
			missingFields: [],
			warnings: ["Resume PDF blob not found in local vault."],
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
		};

		const toast = buildFillCompleteToast(msg);
		expect(toast.variant).toBe("warning");
		expect(toast.message).toContain("Resume PDF blob not found in local vault.");
		expect(toast.shouldReloadStores).toBe(true);
	});

	test("buildFillCompleteToast stays success when warnings is empty on a clean fill", () => {
		const msg: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			frameId: 0,
			filledCount: 5,
			totalCount: 5,
			missingFields: [],
			warnings: [],
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
		};

		const toast = buildFillCompleteToast(msg);
		expect(toast.variant).toBe("success");
	});
});

describe("importResumeFile AI fallback warnings", () => {
	const aiSettings = ExtensionSettingsSchema.parse({
		aiProvider: "gemini",
		apiKeys: { gemini: "sk-test" },
	});

	const sampleMarkdown = [
		"# Ada Lovelace",
		"ada@example.com | +1-555-010-2000",
		"",
		"## Skills",
		"TypeScript, React, Distributed Systems",
	].join("\n");

	test("returns aiWarning when PARSE_RESUME_AI responds with { ok: false, error }", async () => {
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async () => ({
					ok: false,
					error: "Invalid API key (401)",
				}),
			},
		};

		const file = new File([sampleMarkdown], "ada-resume.md", { type: "text/markdown" });
		const result = await importResumeFile(file, {
			settings: aiSettings,
			enhanceWithAi: true,
		});

		expect(result.variant.fileName).toBe("ada-resume.md");
		expect(result.profilePatch.personal?.email).toBe("ada@example.com");
		expect(result.aiWarning).toContain("Invalid API key (401)");
		expect(result.aiWarning).toContain("local parser");
	});

	test("returns aiWarning when PARSE_RESUME_AI throws an exception", async () => {
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async () => {
					throw new Error("Extension service worker disconnected");
				},
			},
		};

		const file = new File([sampleMarkdown], "ada-resume.md", { type: "text/markdown" });
		const result = await importResumeFile(file, {
			settings: aiSettings,
			enhanceWithAi: true,
		});

		expect(result.variant.fileName).toBe("ada-resume.md");
		expect(result.aiWarning).toContain("Extension service worker disconnected");
		expect(result.aiWarning).toContain("local parser");
	});
});

describe("unlogged application status updates", () => {
	test("handleUpdateApplicationStatus returns explicit error without creating a history entry", async () => {
		const noop = () => {};
		if (!(globalThis as Record<string, unknown>).chrome) {
			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					onInstalled: { addListener: noop },
					onConnect: { addListener: noop },
					onMessage: { addListener: noop, removeListener: noop },
					getURL: (path: string) => `chrome-extension://test/${path}`,
				},
				tabs: {
					onUpdated: { addListener: noop, removeListener: noop },
					onRemoved: { addListener: noop, removeListener: noop },
					onActivated: { addListener: noop, removeListener: noop },
					query: async () => [],
				},
				alarms: { onAlarm: { addListener: noop } },
				storage: { onChanged: { addListener: noop, removeListener: noop } },
			};
		}

		let setHistoryCalled = false;
		const emptyHistory = HistoryStoreSchema.parse({ entries: [] });
		localStore.getHistory = async () => structuredClone(emptyHistory);
		localStore.setHistory = async () => {
			setHistoryCalled = true;
		};

		const { handleUpdateApplicationStatus } = await import("../../src/entrypoints/background");
		const res = await handleUpdateApplicationStatus({
			type: "UPDATE_APPLICATION_STATUS",
			url: "https://boards.greenhouse.io/acme/jobs/999999",
			status: "submitted",
		});

		expect(res).toEqual({
			ok: false,
			error: "No matching application entry found.",
		});
		expect(setHistoryCalled).toBe(false);
	});
});

describe("diagnostic report URL and text builder", () => {
	test("sanitizeUrlForReport strips query strings and fragments", () => {
		expect(
			sanitizeUrlForReport(
				"https://boards.greenhouse.io/acme/jobs/12345?gh_src=abc&token=secret-123#apply",
			),
		).toBe("https://boards.greenhouse.io/acme/jobs/12345");
		expect(sanitizeUrlForReport("")).toBe("N/A");
	});

	test("buildDiagnosticReportUrl builds a pre-filled GitHub issue URL with sanitized URL, ATS platform, and field count", () => {
		const reportUrl = buildDiagnosticReportUrl({
			tabUrl: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/SWE_123?session=secret-xyz",
			atsPlatform: "workday",
			fieldCount: 14,
			company: "Acme Corp",
			role: "Staff Engineer",
		});

		const parsed = new URL(reportUrl);
		expect(parsed.origin).toBe("https://github.com");
		expect(parsed.pathname).toBe("/serguei9090/PipoApply/issues/new");
		expect(parsed.searchParams.get("labels")).toBe("bug");
		expect(parsed.searchParams.get("title")).toContain("WORKDAY");
		expect(parsed.searchParams.get("title")).toContain("acme.wd5.myworkdayjobs.com");

		const body = parsed.searchParams.get("body") ?? "";
		expect(body).toContain("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/SWE_123");
		expect(body).not.toContain("session=secret-xyz");
		expect(body).toContain("**ATS Platform:** workday");
		expect(body).toContain("**Detected Fields:** 14");
		expect(body).toContain("**Company:** Acme Corp");
		expect(body).toContain("**Role:** Staff Engineer");
	});

	test("buildDiagnosticReportText handles missing optional fields gracefully", () => {
		const text = buildDiagnosticReportText({
			tabUrl: "",
			atsPlatform: null,
			fieldCount: null,
		});

		expect(text).toContain("**Page URL (query stripped):** N/A");
		expect(text).toContain("**ATS Platform:** unknown");
		expect(text).toContain("**Detected Fields:** 0");
	});

	test("sanitizeUrlForReport strips HTTP Basic Auth credentials while preserving @ in paths", () => {
		expect(
			sanitizeUrlForReport(
				"https://applicant:INERT_PASS_MARKER@careers.example.test/jobs/42?token=INERT_TOKEN_MARKER#apply",
			),
		).toBe("https://careers.example.test/jobs/42");
		expect(sanitizeUrlForReport("https://user@careers.example.test/jobs/42")).toBe(
			"https://careers.example.test/jobs/42",
		);
		expect(sanitizeUrlForReport("https://:secret@careers.example.test/jobs/42")).toBe(
			"https://careers.example.test/jobs/42",
		);
		expect(sanitizeUrlForReport("https://careers.example.test/@company/jobs/42")).toBe(
			"https://careers.example.test/@company/jobs/42",
		);
		expect(sanitizeUrlForReport("https://user:pass@careers.example.test/@company/jobs/42")).toBe(
			"https://careers.example.test/@company/jobs/42",
		);
	});

	test("sanitizeUrlForReport strips userinfo from malformed URLs in the fallback path", () => {
		expect(
			sanitizeUrlForReport(
				"https://user:pass@careers.example.test:notaport/jobs/42?token=secret#frag",
			),
		).toBe("https://careers.example.test:notaport/jobs/42");
		expect(
			sanitizeUrlForReport("https://user:p@ss@careers.example.test:notaport/@company/jobs"),
		).toBe("https://careers.example.test:notaport/@company/jobs");
		expect(sanitizeUrlForReport("user:pass@careers.example.test/jobs/42?token=secret")).toBe(
			"careers.example.test/jobs/42",
		);
		expect(sanitizeUrlForReport("https://user:pass@/jobs/42")).toBe("N/A");
		expect(sanitizeUrlForReport("https://user:pass@")).toBe("N/A");
	});

	test("buildDiagnosticReportUrl and buildDiagnosticReportText never leak embedded Basic Auth credentials", () => {
		const inputUrl =
			"https://applicant:INERT_PASS_MARKER@careers.example.test/jobs/42?token=INERT_TOKEN_MARKER#apply";
		const reportText = buildDiagnosticReportText({
			tabUrl: inputUrl,
			atsPlatform: "custom",
			fieldCount: 3,
		});
		const reportUrl = buildDiagnosticReportUrl({
			tabUrl: inputUrl,
			atsPlatform: "custom",
			fieldCount: 3,
		});

		expect(reportText).toContain("https://careers.example.test/jobs/42");
		expect(reportText).not.toContain("applicant");
		expect(reportText).not.toContain("INERT_PASS_MARKER");
		expect(reportText).not.toContain("INERT_TOKEN_MARKER");

		expect(reportUrl).not.toContain("applicant");
		expect(reportUrl).not.toContain("INERT_PASS_MARKER");
		expect(reportUrl).not.toContain("INERT_TOKEN_MARKER");

		const parsed = new URL(reportUrl);
		expect(parsed.searchParams.get("title")).toBe(
			"Broken form report: CUSTOM (careers.example.test)",
		);
		expect(parsed.searchParams.get("body")).toContain("https://careers.example.test/jobs/42");
	});
});

describe("FieldAssistantCard and SidePanelApp AI error recovery", () => {
	function setupHappyDom() {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/123" });
		win.document.write("<!doctype html><html><body><div id='root'></div></body></html>");
		const g = globalThis as Record<string, unknown>;
		const prev = {
			window: g.window,
			document: g.document,
			HTMLElement: g.HTMLElement,
			HTMLButtonElement: g.HTMLButtonElement,
			Event: g.Event,
			Node: g.Node,
			navigator: g.navigator,
			IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
		};
		g.window = win;
		g.document = win.document;
		g.HTMLElement = win.HTMLElement;
		g.HTMLButtonElement = win.HTMLButtonElement;
		g.Event = win.Event;
		g.Node = win.Node;
		g.navigator = win.navigator;
		g.IS_REACT_ACT_ENVIRONMENT = true;
		return {
			restore: () => {
				Object.assign(g, prev);
			},
		};
	}

	test("FieldAssistantCard renders inline Configure AI recovery on failed Redraft and non-actionable inline alert on page fill failure", async () => {
		const dom = setupHappyDom();
		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		const field1 = DetectedFieldSchema.parse({
			fieldId: "q-why",
			frameId: 0,
			selector: "#why",
			kind: "textarea",
			label: "Why do you want to work at Acme Corp?",
			normalizedLabel: "why do you want to work at acme corp",
			name: "why",
			id: "why",
			placeholder: "",
			required: false,
			filled: false,
			currentValue: "",
			isEeo: false,
			isOpenEnded: true,
			maxLength: null,
			options: [],
		});
		const field2 = DetectedFieldSchema.parse({
			fieldId: "q-notes",
			frameId: 0,
			selector: "#notes",
			kind: "textarea",
			label: "Additional notes for the hiring team",
			normalizedLabel: "additional notes for the hiring team",
			name: "notes",
			id: "notes",
			placeholder: "",
			required: false,
			filled: false,
			currentValue: "",
			isEeo: false,
			isOpenEnded: true,
			maxLength: null,
			options: [],
		});

		let field1Attempts = 0;
		let openedAiSettings = 0;

		try {
			await act(async () => {
				root.render(
					React.createElement(FieldAssistantCard, {
						fields: [field1, field2],
						company: "Acme Corp",
						aiConfigured: true,
						onFocusField: () => {},
						onSaveField: async () => ({ ok: true }),
						onOpenAiSettings: () => {
							openedAiSettings += 1;
						},
						onAskPipo: async (field) => {
							if (field.fieldId === "q-why") {
								field1Attempts += 1;
								if (field1Attempts === 1) {
									return { ok: true, text: "First draft for Acme Corp." };
								}
								return {
									ok: false,
									code: "OLLAMA_CORS_ERROR",
									error: "Ollama CORS error: allow extension origin in local server settings.",
								};
							}
							return {
								ok: false,
								error: "Could not fill drafted text into page field.",
							};
						},
					}),
				);
			});

			// 1. Draft field 1 successfully -> Redraft button appears
			const askButtons = Array.from(container.querySelectorAll("button")).filter(
				(b) => b.textContent?.trim() === "Ask Pipo",
			);
			expect(askButtons).toHaveLength(2);
			await act(async () => {
				askButtons[0]?.click();
			});

			// 2. Click Redraft -> fails with OLLAMA_CORS_ERROR -> shows inline alert with Configure AI AND keeps Redraft
			const redraftBtn = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Redraft",
			);
			expect(redraftBtn).toBeDefined();
			await act(async () => {
				redraftBtn?.click();
			});

			const field1Item = container.querySelectorAll("li")[0];
			const field1Alert = field1Item?.querySelector('[role="alert"]');
			expect(field1Alert).not.toBeNull();
			expect(field1Alert?.textContent).toContain("Ollama CORS error");
			const configBtn = Array.from(field1Alert?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent?.trim() === "Configure AI",
			);
			expect(configBtn).toBeDefined();
			await act(async () => {
				configBtn?.click();
			});
			expect(openedAiSettings).toBe(1);
			// Redraft button remains visible for retry
			expect(
				Array.from(field1Item?.querySelectorAll("button") ?? []).some(
					(b) => b.textContent?.trim() === "Redraft",
				),
			).toBe(true);

			// 3. Click Ask Pipo on field 2 -> fails with local fill error -> inline alert WITHOUT Configure AI
			const field2Item = container.querySelectorAll("li")[1];
			const field2AskBtn = Array.from(field2Item?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent?.trim() === "Ask Pipo",
			);
			await act(async () => {
				field2AskBtn?.click();
			});

			const field2Alert = field2Item?.querySelector('[role="alert"]');
			expect(field2Alert).not.toBeNull();
			expect(field2Alert?.textContent).toContain("Could not fill drafted text into page field.");
			expect(field2Alert?.textContent).not.toContain("Configure AI");

			// 4. Dismiss field 2 error
			await act(async () => {
				field2Alert
					?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss error"]')
					?.click();
			});
			expect(field2Item?.querySelector('[role="alert"]')).toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
			dom.restore();
		}
	});

	test("SidePanelApp emits danger toast and inline alert when FILL_SINGLE_FIELD fails after ASK_AI_DRAFT succeeds, and propagates aiRes.code", async () => {
		const dom = setupHappyDom();
		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Alex",
				lastName: "Chen",
				email: "alex@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		const settings = ExtensionSettingsSchema.parse({
			aiProvider: "ollama",
		});
		const customField1 = DetectedFieldSchema.parse({
			fieldId: "q-cors",
			frameId: 0,
			selector: "#q_cors",
			kind: "textarea",
			label: "Why Acme?",
			normalizedLabel: "why acme",
			name: "q_cors",
			id: "q_cors",
			placeholder: "",
			required: false,
			filled: false,
			currentValue: "",
			isEeo: false,
			isOpenEnded: true,
			maxLength: null,
			options: [],
		});
		const customField2 = DetectedFieldSchema.parse({
			fieldId: "q-fill-fail",
			frameId: 0,
			selector: "#q_fill_fail",
			kind: "textarea",
			label: "Additional notes",
			normalizedLabel: "additional notes",
			name: "q_fill_fail",
			id: "q_fill_fail",
			placeholder: "",
			required: false,
			filled: false,
			currentValue: "",
			isEeo: false,
			isOpenEnded: true,
			maxLength: null,
			options: [],
		});

		const storageData: Record<string, unknown> = {};
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-ext-id",
				getURL: (path: string) => `chrome-extension://test-ext-id/${path}`,
				connect: () => ({
					onMessage: { addListener: () => {} },
					onDisconnect: { addListener: () => {} },
					disconnect: () => {},
				}),
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: { type?: string; fieldId?: string }) => {
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							summary: {
								frameId: 0,
								url: "https://boards.greenhouse.io/acme/jobs/123",
								atsPlatform: "greenhouse",
								company: "Acme Corp",
								role: "Frontend Engineer",
								jobKey: "greenhouse:123",
								jobDescription: "React & TS",
								fieldCount: 2,
								requiredCount: 0,
								fields: [customField1, customField2],
								hasFileInput: false,
								hasCaptcha: false,
								hasLoginWall: false,
								gateSeverity: "none",
								canUndo: false,
								undoableFieldCount: 0,
							},
						};
					}
					if (msg.type === "ASK_AI_DRAFT") {
						if (msg.fieldId === "q-cors") {
							return {
								ok: false,
								code: "OLLAMA_CORS_ERROR",
								error: "Local server rejected request.",
							};
						}
						return { ok: true, text: "Drafted notes for hiring team." };
					}
					if (msg.type === "FILL_SINGLE_FIELD") {
						return { ok: false };
					}
					return { ok: true };
				},
			},
			tabs: {
				query: async () => [
					{ id: 101, url: "https://boards.greenhouse.io/acme/jobs/123", active: true },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				create: async () => ({}),
			},
			permissions: { contains: async () => true, request: async () => true },
			storage: {
				local: {
					get: async (keys: string | string[]) => {
						if (typeof keys === "string") return { [keys]: storageData[keys] };
						const out: Record<string, unknown> = {};
						for (const k of keys) out[k] = storageData[k];
						return out;
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(storageData, items);
					},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const origGetProfile = localStore.getProfile;
		const origGetDictionary = localStore.getDictionary;
		const origGetSettings = localStore.getSettings;
		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => settings;

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		try {
			await act(async () => {
				root.render(React.createElement(SidePanelApp));
				await new Promise((resolve) => setTimeout(resolve, 60));
			});

			// 1. Click Ask Pipo on q-cors -> aiRes.code = OLLAMA_CORS_ERROR is propagated even though message doesn't match regex
			const askButtons = Array.from(container.querySelectorAll("button")).filter(
				(b) => b.textContent?.trim() === "Ask Pipo",
			);
			expect(askButtons).toHaveLength(2);
			await act(async () => {
				askButtons[0]?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
			const firstLi = Array.from(container.querySelectorAll("li")).find((li) =>
				li.textContent?.includes("Why Acme?"),
			);
			expect(firstLi?.textContent).toContain("Local server rejected request.");
			expect(firstLi?.textContent).toContain("Configure AI");

			// 2. Click Ask Pipo on q-fill-fail -> ASK_AI_DRAFT succeeds, FILL_SINGLE_FIELD fails -> both danger toast and inline alert show
			await act(async () => {
				askButtons[1]?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
			const secondLi = Array.from(container.querySelectorAll("li")).find((li) =>
				li.textContent?.includes("Additional notes"),
			);
			expect(secondLi?.querySelector('[role="alert"]')?.textContent).toContain(
				"Could not fill drafted text into page field.",
			);
			// Danger toast is also emitted by SidePanelApp
			const alerts = Array.from(container.querySelectorAll('[role="alert"]'));
			expect(
				alerts.filter((el) =>
					el.textContent?.includes("Could not fill drafted text into page field."),
				).length,
			).toBeGreaterThanOrEqual(2);
		} finally {
			await act(async () => {
				root.unmount();
			});
			localStore.getProfile = origGetProfile;
			localStore.getDictionary = origGetDictionary;
			localStore.getSettings = origGetSettings;
			dom.restore();
		}
	});
});
