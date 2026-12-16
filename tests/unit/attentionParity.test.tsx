import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { act } from "react";
import {
	applyFieldMetadata,
	distillDom,
	fillForm,
	getAttentionSummary,
	getFieldMetadataKey,
	isUncertainMatch,
} from "../../src/core/engine";
import { FillCompleteMessageSchema, PipoMessageSchema } from "../../src/core/messaging/protocol";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DetectedField,
	DetectedFieldSchema,
	type DictionaryEntry,
} from "../../src/core/schema";
import {
	FieldAssistantCard,
	isCustomAssistantField,
} from "../../src/entrypoints/sidepanel/FieldAssistantCard";

const FIXTURES_DIR = fileURLToPath(new URL("../fixtures", import.meta.url));

function loadFixture(fileName: string, url: string): { window: Window; document: Document } {
	const html = readFileSync(join(FIXTURES_DIR, fileName), "utf-8");
	const win = new Window({ url });
	win.document.write(html);
	win.document.close();
	return { window: win, document: win.document as unknown as Document };
}

function makeProfile(): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Alex",
			lastName: "Rivera",
			fullName: "Alex Rivera",
			email: "alex.rivera@example.com",
			phone: "+1-555-0199",
			location: "San Francisco, CA",
			city: "San Francisco",
			state: "CA",
			country: "United States",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
		},
	});
}

function setupDomGlobals(): { win: Window; cleanup: () => void } {
	const win = new Window({ url: "https://boards.greenhouse.io/acmecorp/jobs/4829102" });
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		matchMedia: globalThis.matchMedia,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: win,
		document: win.document,
		navigator: win.navigator,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		Node: win.Node,
		Event: win.Event,
		CSSStyleSheet: win.CSSStyleSheet,
		matchMedia: () => ({
			matches: false,
			media: "",
			addEventListener: () => {},
			removeEventListener: () => {},
		}),
	});

	return {
		win,
		cleanup: () => {
			Object.assign(globalThis, prev);
		},
	};
}

let activeCleanup: (() => void) | null = null;

afterEach(() => {
	activeCleanup?.();
	activeCleanup = null;
});

describe("cross-surface required attention parity across all 4 ATS fixtures", () => {
	const fixtures: Array<[string, string]> = [
		["greenhouse.html", "https://boards.greenhouse.io/acmegames/jobs/1234567"],
		["lever.html", "https://jobs.lever.co/nimbustech/abc-123/apply"],
		["ashby.html", "https://jobs.ashbyhq.com/novalabs/uuid-999/application"],
		[
			"workday.html",
			"https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_JR-100/apply",
		],
	];

	for (const [fileName, url] of fixtures) {
		test(`passes required attention parity on ${fileName} (including required file inputs)`, async () => {
			const { document } = loadFixture(fileName, url);
			const profile = makeProfile();

			await fillForm(document, url, {
				profile,
				dictionary: [],
				resumeFile: null,
				delayRangeMs: [0, 0],
				comboboxTimeoutMs: 50,
			});

			const postScan = distillDom(document, url, 0);
			const domMissingRequired = postScan.fields.filter((f) => f.required && !f.filled);
			const sidePanelFields = postScan.fields.filter(isCustomAssistantField);
			const sidePanelMissingRequired = sidePanelFields.filter((f) => f.required && !f.filled);
			const attention = getAttentionSummary(postScan.fields);

			// Every missing required field (including required file inputs) must appear in the Side Panel
			expect(sidePanelMissingRequired.length).toBe(domMissingRequired.length);
			expect(attention.attentionCount).toBe(domMissingRequired.length);

			// Verify required file inputs are included when present and empty
			const missingRequiredFiles = domMissingRequired.filter((f) => f.kind === "file");
			for (const fileField of missingRequiredFiles) {
				expect(isCustomAssistantField(fileField)).toBe(true);
			}
		});
	}
});

describe("confidence propagation and uncertain fill flagging", () => {
	test("flags keyword dictionary fills as needsReview while exact and alias fills do not", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const { document } = loadFixture("greenhouse.html", url);
		const profile = makeProfile();

		const dictionary: DictionaryEntry[] = [
			{
				id: "dict-keyword",
				normalizedLabel: "work authorization united states",
				keywords: ["legally", "authorized", "work", "us"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const preScan = distillDom(document, url, 0);
		const result = await fillForm(document, url, {
			profile,
			dictionary,
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 50,
		});

		const authOutcome = result.outcomes.find((o) =>
			o.label.toLowerCase().includes("legally authorized"),
		);
		expect(authOutcome).toBeDefined();
		expect(authOutcome?.status).toBe("filled");
		expect(authOutcome?.source).toBe("dictionary");
		expect(authOutcome?.matchTier).toBe("keyword");
		expect(typeof authOutcome?.matchConfidence).toBe("number");
		expect(authOutcome?.needsReview).toBe(true);

		const emailOutcome = result.outcomes.find((o) => o.label.toLowerCase().includes("email"));
		expect(emailOutcome?.status).toBe("filled");
		expect(emailOutcome?.needsReview).toBe(false);

		// Enrich post-fill scan with outcomes and validate protocol schema
		const keyById = new Map(preScan.fields.map((f) => [f.fieldId, getFieldMetadataKey(f)]));
		const metadata = new Map();
		for (const outcome of result.outcomes) {
			if (outcome.status === "filled") {
				metadata.set(keyById.get(outcome.fieldId) ?? outcome.fieldId, {
					fillSource: outcome.source,
					matchTier: outcome.matchTier ?? null,
					matchConfidence: outcome.matchConfidence ?? null,
					needsReview: Boolean(outcome.needsReview),
					reviewStatus: outcome.needsReview ? "pending" : "none",
					valueApplied: outcome.valueApplied,
				});
			}
		}

		const rawPost = distillDom(document, url, 0);
		const enrichedFields = applyFieldMetadata(rawPost.fields, metadata);
		const postScan = { ...rawPost, fields: enrichedFields };

		const attention = getAttentionSummary(postScan.fields);
		expect(attention.uncertainFields.length).toBe(1);
		expect(attention.uncertainFields[0]?.needsReview).toBe(true);
		expect(attention.uncertainFields[0]?.reviewStatus).toBe("pending");
		expect(attention.attentionCount).toBe(
			attention.uncertainFields.length + attention.missingRequiredFields.length,
		);

		const parsedComplete = FillCompleteMessageSchema.parse({
			type: "FILL_COMPLETE",
			tabId: 42,
			frameId: 0,
			filledCount: result.filledCount,
			totalCount: result.totalCount,
			missingFields: attention.missingRequiredFields,
			outcomes: result.outcomes,
			summary: postScan,
			cancelled: false,
			hasCaptcha: false,
		});
		expect(parsedComplete.outcomes?.length).toBe(result.outcomes.length);
		expect(parsedComplete.summary?.fields.length).toBe(postScan.fields.length);

		const parsedConfirm = PipoMessageSchema.parse({
			type: "CONFIRM_FIELD_REVIEW",
			tabId: 42,
			fieldId: attention.uncertainFields[0]?.fieldId ?? "f-0-1",
		});
		expect(parsedConfirm.type).toBe("CONFIRM_FIELD_REVIEW");
	});

	test("isUncertainMatch flags keyword tier and confidence < 0.85", () => {
		expect(isUncertainMatch("exact", 1.0)).toBe(false);
		expect(isUncertainMatch("alias", 0.9)).toBe(false);
		expect(isUncertainMatch("keyword", 0.85)).toBe(true);
		expect(isUncertainMatch("alias", 0.7)).toBe(true);
		expect(isUncertainMatch(null, 1.0)).toBe(false);
	});
});

describe("FieldAssistantCard Needs Attention checklist", () => {
	test("renders uncertain fills at top with Confirm/Edit, required file with Jump to field, and decrements on Confirm", async () => {
		const { win, cleanup } = setupDomGlobals();
		activeCleanup = cleanup;
		const { createRoot } = await import("react-dom/client");

		const { createRoot } = await import("react-dom/client");
		const container = win.document.createElement("div");
		win.document.body.appendChild(container);
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(container as unknown as HTMLElement);

		const initialFields: DetectedField[] = [
			DetectedFieldSchema.parse({
				fieldId: "f-why",
				label: "Why do you want to join Acme?",
				kind: "textarea",
				required: true,
				filled: false,
				selector: "#why-acme",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-resume",
				label: "Resume / CV",
				kind: "file",
				required: true,
				filled: false,
				selector: "#resume",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-auth",
				label: "Work Authorization",
				kind: "select",
				required: true,
				filled: true,
				currentValue: "Yes",
				fillSource: "dictionary",
				matchTier: "keyword",
				matchConfidence: 0.72,
				needsReview: true,
				reviewStatus: "pending",
				selector: "#work-auth",
			}),
		];

		let currentFields = initialFields;
		const focusedIds: string[] = [];

		const renderCard = async () => {
			await act(async () => {
				root.render(
					<FieldAssistantCard
						fields={currentFields}
						company="Acme"
						onFocusField={(f) => focusedIds.push(f.fieldId)}
						onConfirmField={(f) => {
							currentFields = currentFields.map((item) =>
								item.fieldId === f.fieldId
									? { ...item, needsReview: false, reviewStatus: "confirmed" }
									: item,
							);
						}}
						onAskPipo={async () => ({ ok: true, text: "Draft" })}
						onSaveField={async () => ({ ok: true })}
						onOpenAiSettings={() => {}}
					/>,
				);
			});
		};

		await renderCard();

		expect(container.textContent).toContain("Needs Attention (3)");
		const items = Array.from(container.querySelectorAll("li"));
		expect(items.length).toBe(3);

		// Uncertain fill must be sorted FIRST
		expect(items[0]?.textContent).toContain("Work Authorization");
		expect(items[0]?.textContent).toContain("Needs review");
		expect(items[0]?.textContent).toContain("Filled: Yes (keyword match)");
		expect(items[0]?.textContent).toContain("Confirm");
		expect(items[0]?.textContent).toContain("Edit");

		// Required file input must appear with Required file badge and Jump to field
		const resumeItem = items.find((li) => li.textContent?.includes("Resume / CV"));
		expect(resumeItem?.textContent).toContain("Required file");
		expect(resumeItem?.textContent).toContain("Jump to field");

		// Clicking Confirm decrements Needs Attention from 3 to 2
		const confirmBtn = Array.from(items[0]?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Confirm",
		);
		expect(confirmBtn).toBeDefined();
		await act(async () => {
			confirmBtn?.click();
		});
		await renderCard();

		expect(container.textContent).toContain("Needs Attention (2)");

		// Clicking Jump to field focuses the field
		const jumpBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Jump to field",
		);
		await act(async () => {
			jumpBtn?.click();
		});
		expect(focusedIds.length).toBeGreaterThan(0);

		await act(async () => {
			root.unmount();
		});
	});
});

describe("ContentOverlayController unified count and dismissal persistence", () => {
	test("displays unified attention count and stays hidden after Dismiss across subsequent updates", async () => {
		const { cleanup } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController } = await import("../../src/entrypoints/contentOverlay");

		const { ContentOverlayController } = await import("../../src/entrypoints/contentOverlay");
		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
		});

		const missing = [
			DetectedFieldSchema.parse({
				fieldId: "f-resume",
				label: "Resume / CV",
				kind: "file",
				required: true,
				filled: false,
				selector: "#resume",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-why",
				label: "Why Acme?",
				kind: "textarea",
				required: true,
				filled: false,
				selector: "#why",
			}),
		];
		const uncertain = [
			DetectedFieldSchema.parse({
				fieldId: "f-auth",
				label: "Work Authorization",
				kind: "select",
				required: true,
				filled: true,
				currentValue: "Yes",
				needsReview: true,
				reviewStatus: "pending",
				selector: "#auth",
			}),
		];

		await act(async () => {
			overlay.updateFillStatus(9, 12, missing, uncertain);
		});

		expect(overlay.getState().visible).toBe(true);
		expect(overlay.getState().attentionCount).toBe(3);

		// Dismiss the pill
		await act(async () => {
			overlay.dismiss();
		});
		expect(overlay.isDismissed()).toBe(true);
		expect(overlay.getState().visible).toBe(false);

		// Subsequent typing / dropdown change / mutation updates must NOT resurrect the pill
		await act(async () => {
			overlay.updateFillStatus(10, 12, missing.slice(0, 1), uncertain);
		});
		expect(overlay.getState().visible).toBe(false);
		expect(overlay.getState().attentionCount).toBe(2);

		await act(async () => {
			overlay.unmount();
		});
	});
});

describe("tab-scoped toolbar badge updates", () => {
	test("updates chrome.action.setBadgeText with tabId and clears badge when count is 0", async () => {
		const badgeTextCalls: Array<{ tabId?: number; text: string }> = [];
		const badgeColorCalls: Array<{ tabId?: number; color: string }> = [];

		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		(globalThis as { chrome?: unknown }).chrome = {
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeTextCalls.push(details);
				},
				setBadgeBackgroundColor: async (details: { tabId?: number; color: string }) => {
					badgeColorCalls.push(details);
				},
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			tabs: {},
			alarms: {},
		};

		try {
			const { updateTabAttentionBadge } = await import("../../src/entrypoints/background");
			await updateTabAttentionBadge(77, 3);
			expect(badgeTextCalls).toEqual([{ tabId: 77, text: "3" }]);
			expect(badgeColorCalls).toEqual([{ tabId: 77, color: "#D97706" }]);

			await updateTabAttentionBadge(77, 0);
			expect(badgeTextCalls[1]).toEqual({ tabId: 77, text: "" });
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});
});
