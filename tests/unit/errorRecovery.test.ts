import { afterEach, describe, expect, test } from "bun:test";
import {
	type FillCompleteMessage,
	FillCompleteMessageSchema,
} from "../../src/core/messaging/protocol";
import { ExtensionSettingsSchema, HistoryStoreSchema } from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { buildFillCompleteToast } from "../../src/entrypoints/sidepanel/SidePanelApp";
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
});
