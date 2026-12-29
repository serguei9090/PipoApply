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
	formatAttentionReason,
	formatManualGuidance,
	formatReviewValuePreview,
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
	FrameScanSummarySchema,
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
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		matchMedia: globalThis.matchMedia,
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
		profile.workAuthorization.authorizedInUS = null;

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
		const container = win.document.createElement("div");
		win.document.body.appendChild(container);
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
		expect(items[0]?.textContent).toContain("Filled: Yes (Keyword match)");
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

	test("surfaces truncation and AI draft review reasons instead of 100% match or low confidence", async () => {
		const { win, cleanup } = setupDomGlobals();
		activeCleanup = cleanup;
		const { createRoot } = await import("react-dom/client");
		const container = win.document.createElement("div");
		win.document.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const fields: DetectedField[] = [
			DetectedFieldSchema.parse({
				fieldId: "f-bio",
				label: "Short bio",
				kind: "textarea",
				required: false,
				filled: true,
				currentValue: "Staff engineer building...",
				fillSource: "profile",
				matchTier: null,
				matchConfidence: 1.0,
				needsReview: true,
				reviewStatus: "pending",
				attentionReason: "truncated",
				selector: "#bio",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-ai",
				label: "Why Acme?",
				kind: "textarea",
				required: true,
				filled: true,
				currentValue: "I admire Acme's engineering culture.",
				fillSource: "ai",
				matchTier: null,
				matchConfidence: null,
				needsReview: true,
				reviewStatus: "pending",
				attentionReason: "uncertain",
				selector: "#why-acme",
			}),
		];

		await act(async () => {
			root.render(
				<FieldAssistantCard
					fields={fields}
					company="Acme"
					onFocusField={() => {}}
					onConfirmField={() => {}}
					onAskPipo={async () => ({ ok: true })}
					onSaveField={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
				/>,
			);
		});

		const items = Array.from(container.querySelectorAll("li"));
		expect(items.length).toBe(2);

		const bioItem = items.find((li) => li.textContent?.includes("Short bio"));
		expect(bioItem?.textContent).toContain("Truncated");
		expect(bioItem?.textContent).toContain(
			"Filled: Staff engineer building... (Truncated to max length)",
		);
		expect(bioItem?.textContent).not.toContain("100% match");

		const aiItem = items.find((li) => li.textContent?.includes("Why Acme?"));
		expect(aiItem?.textContent).toContain("Needs review");
		expect(aiItem?.textContent).toContain(
			"Filled: I admire Acme's engineering culture. (AI draft)",
		);
		expect(aiItem?.textContent).not.toContain("low confidence");

		await act(async () => {
			root.unmount();
		});
	});

	test("surfaces required and optional needsManual fields in primary order with safe actions and no save buttons", async () => {
		const { win, cleanup } = setupDomGlobals();
		activeCleanup = cleanup;
		const { createRoot } = await import("react-dom/client");
		const container = win.document.createElement("div");
		win.document.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const fields: DetectedField[] = [
			DetectedFieldSchema.parse({
				fieldId: "f-opt-empty",
				label: "Referral source",
				kind: "text",
				required: false,
				filled: false,
				selector: "#referral",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-opt-custom-manual",
				label: "Portfolio note",
				kind: "text",
				required: false,
				filled: true,
				currentValue: "Select an option",
				needsManual: true,
				selector: "#portfolio-note",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-opt-standard-manual",
				label: "Phone",
				kind: "tel",
				required: false,
				filled: false,
				needsManual: true,
				attentionReason: "needs_manual",
				selector: "#phone",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-req-reverted",
				label: "Why do you want to join Acme?",
				kind: "text",
				required: true,
				filled: true,
				currentValue: "Default placeholder",
				needsManual: true,
				attentionReason: "value_mismatch",
				selector: "#why-acme",
			}),
		];

		// Standard optional field flagged needsManual must pass isCustomAssistantField
		expect(isCustomAssistantField(fields[2] as DetectedField)).toBe(true);
		// Attention summary counts all 3 needsManual fields (1 required + 2 optional) once each
		const attention = getAttentionSummary(fields);
		expect(attention.attentionCount).toBe(3);
		expect(attention.manualFailureFields).toHaveLength(3);
		expect(attention.missingRequiredFields).toHaveLength(0);

		const focusedIds: string[] = [];

		await act(async () => {
			root.render(
				<FieldAssistantCard
					fields={fields}
					company="Acme"
					dictionaryEntries={[
						{
							id: "dict-portfolio",
							normalizedLabel: "portfolio note",
							answerValue: "My saved portfolio note",
							keywords: ["portfolio", "note"],
							fieldType: "text",
							usageCount: 1,
							createdAt: "2026-01-01T00:00:00.000Z",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
					]}
					onFocusField={(f) => focusedIds.push(f.fieldId)}
					onConfirmField={() => {}}
					onAskPipo={async () => ({ ok: true })}
					onSaveField={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
				/>,
			);
		});

		expect(container.textContent).toContain("Needs Attention (3)");
		// All 4 fields stay in primaryFields (none demoted to secondary)
		expect(container.textContent).not.toContain("Show filled & optional EEO");

		const items = Array.from(container.querySelectorAll("li"));
		expect(items.length).toBe(4);

		// 1) Required reverted field sorts first (missingRequired)
		expect(items[0]?.textContent).toContain("Why do you want to join Acme?");
		expect(items[0]?.textContent).toContain("Check value");
		expect(items[0]?.textContent).toContain("Value did not stick — enter manually on page");
		expect(items[0]?.textContent).toContain("Jump to field");
		expect(items[0]?.textContent).not.toContain("+ Save");
		expect(items[0]?.textContent).not.toContain("Update");
		expect(items[0]?.textContent).not.toContain("Filled");
		expect(items[0]?.textContent).not.toContain("Company-specific");

		// 2-3) Optional needsManual fields sort after missingRequired and before optional empty fields
		const midLabels = [items[1]?.textContent ?? "", items[2]?.textContent ?? ""];
		expect(midLabels.some((t) => t.includes("Phone"))).toBe(true);
		expect(midLabels.some((t) => t.includes("Portfolio note"))).toBe(true);

		const phoneItem = items.find((li) => li.textContent?.includes("Phone"));
		expect(phoneItem?.textContent).toContain("Manual entry");
		expect(phoneItem?.textContent).toContain("Enter manually on page");
		expect(phoneItem?.textContent).not.toContain("Needs manual entry — enter manually on page");
		expect(phoneItem?.textContent).toContain("Jump to field");
		expect(phoneItem?.textContent).not.toContain("+ Save");
		expect(phoneItem?.textContent).not.toContain("Update");

		// Fallback explanation when attentionReason is omitted, and no green Filled or Save/Update button even when in dictionary
		const portfolioItem = items.find((li) => li.textContent?.includes("Portfolio note"));
		expect(portfolioItem?.textContent).toContain("Manual entry");
		expect(portfolioItem?.textContent).toContain("Enter manually on page");
		expect(portfolioItem?.textContent).not.toContain("Needs manual entry — enter manually on page");
		expect(portfolioItem?.textContent).toContain("Jump to field");
		expect(portfolioItem?.textContent).not.toContain("Filled");
		expect(portfolioItem?.textContent).not.toContain("+ Save");
		expect(portfolioItem?.textContent).not.toContain("Update");

		// 4) Optional empty field sorts last
		expect(items[3]?.textContent).toContain("Referral source");

		// Clicking Jump to field on an optional needsManual row focuses it
		const phoneJumpBtn = Array.from(phoneItem?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Jump to field",
		);
		expect(phoneJumpBtn).toBeDefined();
		await act(async () => {
			phoneJumpBtn?.click();
		});
		expect(focusedIds).toContain("f-opt-standard-manual");

		await act(async () => {
			root.unmount();
		});
	});

	test("shared audit copy helpers format Sentence case reasons, concise manual guidance, and value previews", () => {
		expect(
			formatAttentionReason({
				attentionReason: "uncertain",
				fillSource: "dictionary",
				matchTier: "keyword",
				matchConfidence: 0.72,
				needsManual: false,
				required: false,
				filled: true,
			}),
		).toBe("Keyword match");

		expect(
			formatManualGuidance({
				attentionReason: "needs_manual",
				fillSource: "none",
				matchTier: null,
				matchConfidence: null,
				needsManual: true,
				required: false,
				filled: false,
			}),
		).toBe("Enter manually on page");

		expect(
			formatManualGuidance({
				attentionReason: "value_mismatch",
				fillSource: "none",
				matchTier: null,
				matchConfidence: null,
				needsManual: true,
				required: true,
				filled: true,
			}),
		).toBe("Value did not stick — enter manually on page");

		expect(
			formatReviewValuePreview({ currentValue: "Yes — Authorized\n  without sponsorship" }),
		).toBe("Filled: Yes — Authorized without sponsorship");
		expect(formatReviewValuePreview({ currentValue: "" })).toBe("Filled: —");
		expect(formatReviewValuePreview({ currentValue: "", kind: "checkbox", filled: false })).toBe(
			"Filled: Unchecked",
		);
	});

	test("renders green success header with check icon for All Required Fields Filled and neutral header for unmatched optional fields", async () => {
		const { win, cleanup } = setupDomGlobals();
		activeCleanup = cleanup;
		const { createRoot } = await import("react-dom/client");
		const container = win.document.createElement("div");
		win.document.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const filledCustomField = DetectedFieldSchema.parse({
			fieldId: "f-custom-filled",
			label: "Referral source",
			kind: "text",
			required: false,
			filled: true,
			currentValue: "LinkedIn",
			selector: "#referral",
		});

		await act(async () => {
			root.render(
				<FieldAssistantCard
					fields={[filledCustomField]}
					company="Acme"
					onFocusField={() => {}}
					onConfirmField={() => {}}
					onAskPipo={async () => ({ ok: true })}
					onSaveField={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
				/>,
			);
		});

		const completeHeader = container.querySelector('[data-testid="field-assistant-header"]');
		expect(completeHeader?.getAttribute("data-state")).toBe("complete");
		expect(completeHeader?.textContent).toContain("All Required Fields Filled");
		expect(completeHeader?.className).toContain("text-[var(--color-success)]");
		expect(completeHeader?.className).not.toContain("text-[var(--color-warning)]");
		expect(completeHeader?.querySelector("svg")).not.toBeNull();

		// Optional unmatched field with 0 attention items uses neutral header styling
		const optionalUnfilledField = DetectedFieldSchema.parse({
			fieldId: "f-custom-optional",
			label: "Referral source",
			kind: "text",
			required: false,
			filled: false,
			selector: "#referral",
		});

		await act(async () => {
			root.render(
				<FieldAssistantCard
					fields={[optionalUnfilledField]}
					company="Acme"
					onFocusField={() => {}}
					onConfirmField={() => {}}
					onAskPipo={async () => ({ ok: true })}
					onSaveField={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
				/>,
			);
		});

		const unmatchedHeader = container.querySelector('[data-testid="field-assistant-header"]');
		expect(unmatchedHeader?.getAttribute("data-state")).toBe("unmatched");
		expect(unmatchedHeader?.textContent).toContain("Unmatched Fields (1)");
		expect(unmatchedHeader?.className).toContain("text-ink-secondary");
		expect(unmatchedHeader?.className).not.toContain("text-[var(--color-warning)]");

		await act(async () => {
			root.unmount();
		});
	});

	test("exposes Redraft alongside Confirm and Edit for AI-drafted fields needing review and keeps inline error recovery", async () => {
		const { win, cleanup } = setupDomGlobals();
		activeCleanup = cleanup;
		const { createRoot } = await import("react-dom/client");
		const container = win.document.createElement("div");
		win.document.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const aiField = DetectedFieldSchema.parse({
			fieldId: "f-ai-review",
			label: "Why do you want to join Acme?",
			kind: "textarea",
			required: true,
			filled: true,
			currentValue: "I admire Acme's engineering culture.",
			fillSource: "ai",
			needsReview: true,
			reviewStatus: "pending",
			attentionReason: "uncertain",
			selector: "#why-acme",
		});
		const dictField = DetectedFieldSchema.parse({
			fieldId: "f-dict-review",
			label: "Work Authorization",
			kind: "text",
			required: true,
			filled: true,
			currentValue: "Yes",
			fillSource: "dictionary",
			matchTier: "keyword",
			matchConfidence: 0.72,
			needsReview: true,
			reviewStatus: "pending",
			selector: "#work-auth",
		});

		let askCalls = 0;
		let openSettingsCalls = 0;
		let shouldFailNext = false;

		const renderCard = async (aiConfigured: boolean) => {
			await act(async () => {
				root.render(
					<FieldAssistantCard
						fields={[aiField, dictField]}
						company="Acme"
						aiConfigured={aiConfigured}
						onFocusField={() => {}}
						onConfirmField={() => {}}
						onAskPipo={async () => {
							askCalls += 1;
							if (shouldFailNext) {
								return {
									ok: false,
									error: "API key invalid.",
									code: "AI_AUTH_ERROR",
								};
							}
							return { ok: true, text: "Updated AI draft." };
						}}
						onSaveField={async () => ({ ok: true })}
						onOpenAiSettings={() => {
							openSettingsCalls += 1;
						}}
					/>,
				);
			});
		};

		// When aiConfigured is false, Redraft stays hidden even for fillSource: "ai"
		await renderCard(false);
		let items = Array.from(container.querySelectorAll("li"));
		let aiItem = items.find((li) => li.textContent?.includes("Why do you want to join Acme?"));
		expect(aiItem?.textContent).toContain("Confirm");
		expect(aiItem?.textContent).toContain("Edit");
		expect(aiItem?.textContent).not.toContain("Redraft");

		// When aiConfigured is true, AI field renders Confirm, Redraft, and Edit; dictionary field does not get Redraft
		await renderCard(true);
		items = Array.from(container.querySelectorAll("li"));
		aiItem = items.find((li) => li.textContent?.includes("Why do you want to join Acme?"));
		const dictItem = items.find((li) => li.textContent?.includes("Work Authorization"));

		const aiButtons = Array.from(aiItem?.querySelectorAll("button") ?? [])
			.map((b) => b.textContent?.trim())
			.filter((t) => t === "Confirm" || t === "Redraft" || t === "Edit");
		expect(aiButtons).toEqual(["Confirm", "Redraft", "Edit"]);

		const dictButtons = Array.from(dictItem?.querySelectorAll("button") ?? [])
			.map((b) => b.textContent?.trim())
			.filter((t) => t === "Confirm" || t === "Redraft" || t === "Edit");
		expect(dictButtons).toEqual(["Confirm", "Edit"]);

		// Clicking Redraft invokes onAskPipo
		const redraftBtn = Array.from(aiItem?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Redraft",
		);
		expect(redraftBtn).toBeDefined();
		await act(async () => {
			redraftBtn?.click();
		});
		expect(askCalls).toBe(1);

		// Failed Redraft while needsReview is true keeps inline role="alert" with Configure AI recovery
		shouldFailNext = true;
		await act(async () => {
			redraftBtn?.click();
		});
		expect(askCalls).toBe(2);
		const alertEl = aiItem?.querySelector('[role="alert"]');
		expect(alertEl?.textContent).toContain("API key invalid.");
		const configureBtn = Array.from(alertEl?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Configure AI",
		);
		expect(configureBtn).toBeDefined();
		await act(async () => {
			configureBtn?.click();
		});
		expect(openSettingsCalls).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});

	test("renders Ready to Save header when only filled session-touched fields remain and counts only unfilled fields in Unmatched Fields", async () => {
		const { win, cleanup } = setupDomGlobals();
		activeCleanup = cleanup;
		const { createRoot } = await import("react-dom/client");
		const container = win.document.createElement("div");
		win.document.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const aiDraftField = DetectedFieldSchema.parse({
			fieldId: "f-why",
			label: "Why do you want to join Acme?",
			kind: "textarea",
			required: true,
			filled: false,
			selector: "#why-acme",
		});
		const optionalEmptyField = DetectedFieldSchema.parse({
			fieldId: "f-referral",
			label: "Referral source",
			kind: "text",
			required: false,
			filled: false,
			selector: "#referral",
		});

		let currentFields: DetectedField[] = [aiDraftField];

		const renderCard = async () => {
			await act(async () => {
				root.render(
					<FieldAssistantCard
						fields={currentFields}
						company="Acme"
						aiConfigured={true}
						onFocusField={() => {}}
						onConfirmField={(f) => {
							currentFields = currentFields.map((item) =>
								item.fieldId === f.fieldId
									? { ...item, needsReview: false, reviewStatus: "confirmed" }
									: item,
							);
						}}
						onAskPipo={async (f) => {
							currentFields = currentFields.map((item) =>
								item.fieldId === f.fieldId
									? {
											...item,
											filled: true,
											currentValue: "I admire Acme's engineering culture.",
											fillSource: "ai",
											needsReview: true,
											reviewStatus: "pending",
										}
									: item,
							);
							return { ok: true, text: "I admire Acme's engineering culture." };
						}}
						onSaveField={async () => ({ ok: true })}
						onOpenAiSettings={() => {}}
					/>,
				);
			});
		};

		await renderCard();

		// Ask Pipo drafts the field and marks it session-touched + needsReview
		const askBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Ask Pipo"),
		);
		await act(async () => {
			askBtn?.click();
		});
		await renderCard();

		let header = container.querySelector('[data-testid="field-assistant-header"]');
		expect(header?.getAttribute("data-state")).toBe("attention");
		expect(header?.textContent).toContain("Needs Attention (1)");

		// Confirming the AI draft leaves only a filled session-touched entry -> Ready to Save (1)
		const confirmBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Confirm",
		);
		await act(async () => {
			confirmBtn?.click();
		});
		await renderCard();

		header = container.querySelector('[data-testid="field-assistant-header"]');
		expect(header?.getAttribute("data-state")).toBe("saveable");
		expect(header?.textContent).toContain("Ready to Save (1)");
		expect(header?.textContent).not.toContain("Unmatched Fields");
		expect(header?.className).toContain("text-brand");
		expect(header?.querySelector("svg")).not.toBeNull();

		// When an unfilled optional field is also present with attentionCount === 0,
		// Unmatched Fields counts only unfilledPrimaryCount (1), not primaryFields.length (2)
		currentFields = [...currentFields, optionalEmptyField];
		await renderCard();

		header = container.querySelector('[data-testid="field-assistant-header"]');
		expect(header?.getAttribute("data-state")).toBe("unmatched");
		expect(header?.textContent).toContain("Unmatched Fields (1)");

		// Removing the unfilled optional field returns to Ready to Save (1), then dismissing returns to complete
		currentFields = [currentFields[0] as DetectedField];
		await renderCard();
		header = container.querySelector('[data-testid="field-assistant-header"]');
		expect(header?.getAttribute("data-state")).toBe("saveable");

		const dismissBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.getAttribute("aria-label") === "Dismiss field prompt",
		);
		expect(dismissBtn).toBeDefined();
		await act(async () => {
			dismissBtn?.click();
		});
		header = container.querySelector('[data-testid="field-assistant-header"]');
		expect(header?.getAttribute("data-state")).toBe("complete");
		expect(header?.textContent).toContain("All Required Fields Filled");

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

	test("displays truncation counts alongside attention counts and supports trusted inline Confirm for reviewable fields", async () => {
		const { win, cleanup } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController } = await import("../../src/entrypoints/contentOverlay");

		const confirmedIds: string[] = [];
		const jumpedIds: string[] = [];

		let capturedShadow: ShadowRoot | null = null;
		const origAttachShadow = win.HTMLElement.prototype.attachShadow;
		win.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const shadow = origAttachShadow.call(this, init);
			capturedShadow = shadow as unknown as ShadowRoot;
			return shadow;
		};

		const overlay = new ContentOverlayController({
			onJumpToField: (field) => {
				jumpedIds.push(field.fieldId);
			},
			onConfirmField: (field) => {
				confirmedIds.push(field.fieldId);
			},
		});

		const truncatedField = DetectedFieldSchema.parse({
			fieldId: "f-linkedin",
			label: "LinkedIn Profile Summary",
			kind: "textarea",
			required: false,
			filled: true,
			currentValue: "Senior frontend engineer...",
			fillSource: "profile",
			needsReview: true,
			reviewStatus: "pending",
			attentionReason: "truncated",
			selector: "#linkedin-summary",
		});
		const aiField = DetectedFieldSchema.parse({
			fieldId: "f-why",
			label: "Why do you want to work here?",
			kind: "textarea",
			required: false,
			filled: true,
			currentValue: "I admire your systems...",
			fillSource: "ai",
			needsReview: true,
			reviewStatus: "pending",
			attentionReason: "uncertain",
			selector: "#why",
		});
		const optionalManualField = DetectedFieldSchema.parse({
			fieldId: "f-auth",
			label: "Work Authorization (Optional)",
			kind: "select",
			required: false,
			filled: true,
			currentValue: "Select authorization status...",
			needsManual: true,
			attentionReason: "value_mismatch",
			selector: "#auth",
		});

		await act(async () => {
			overlay.updateFillStatus(12, 15, [], [truncatedField, aiField], {
				truncatedCount: 1,
				manualFailureFields: [optionalManualField],
			});
		});

		expect(overlay.getState().attentionCount).toBe(3);
		expect(overlay.getState().truncatedCount).toBe(1);
		const shadow = capturedShadow as ShadowRoot | null;
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		const shadowText = () => shadow.textContent ?? "";
		expect(shadowText()).toContain("PipoApply: 12/15 filled (3 need attention · 1 truncated)");
		const liveRegion = shadow.querySelector('[role="status"]');
		expect(liveRegion?.textContent).toBe(
			"PipoApply: 12/15 filled (3 need attention · 1 truncated)",
		);

		// Trusted click on pill toggle expands the overlay to show the active flagged field card
		const toggleBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
		const trustedClick = () => {
			const ev = new win.MouseEvent("click", { bubbles: true, cancelable: true });
			Object.defineProperty(ev, "isTrusted", { value: true });
			return ev as unknown as Event;
		};
		await act(async () => {
			toggleBtn?.dispatchEvent(trustedClick());
		});

		const card = shadow.querySelector('[data-testid="pipo-attention-card"]');
		expect(card).not.toBeNull();
		expect(card?.textContent).toContain("LinkedIn Profile Summary");
		expect(card?.textContent).toContain("Truncated to max length");
		expect(card?.textContent).toContain("Confirm");
		expect(card?.textContent).toContain("Jump to field");
		expect(card?.querySelector('[data-testid="pipo-attention-prev"]')).not.toBeNull();
		expect(card?.querySelector('[data-testid="pipo-attention-next"]')).not.toBeNull();

		// Untrusted click on Confirm must be ignored
		const findBtn = (label: string) =>
			Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.trim() === label,
			);
		await act(async () => {
			findBtn("Confirm")?.dispatchEvent(
				new win.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event,
			);
		});
		expect(confirmedIds).toHaveLength(0);

		// Trusted click on Confirm confirms the truncated field
		await act(async () => {
			findBtn("Confirm")?.dispatchEvent(trustedClick());
		});
		expect(confirmedIds).toEqual(["f-linkedin"]);

		// Simulate state update after confirmation (2 remaining: AI draft + optional manual failure)
		await act(async () => {
			overlay.updateFillStatus(12, 15, [], [aiField], {
				truncatedCount: 0,
				manualFailureFields: [optionalManualField],
			});
		});
		expect(shadowText()).toContain("PipoApply: 12/15 filled (2 need attention)");
		expect(shadowText()).not.toContain("truncated");
		expect(card?.textContent).toContain("Why do you want to work here?");
		expect(card?.textContent).toContain("AI draft");

		// Trusted click on Next flagged field stepper advances to the optional manual failure field (no Confirm button)
		await act(async () => {
			card
				?.querySelector<HTMLButtonElement>('[data-testid="pipo-attention-next"]')
				?.dispatchEvent(trustedClick());
		});
		expect(jumpedIds).toContain("f-auth");
		expect(card?.textContent).toContain("Work Authorization (Optional)");
		expect(card?.textContent).toContain("Value did not stick");
		expect(findBtn("Confirm")).toBeUndefined();
		expect(findBtn("Jump to field")).toBeDefined();

		win.HTMLElement.prototype.attachShadow = origAttachShadow;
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

	test("keeps toolbar badge and Side Panel FieldAssistantCard at zero attention for category-skipped required fields across FILL_COMPLETE and SCAN_RESULT", async () => {
		const { win, cleanup } = setupDomGlobals();
		const badgeTextCalls: Array<{ tabId?: number; text: string }> = [];
		const sessionStore: Record<string, unknown> = {};
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		(globalThis as { chrome?: unknown }).chrome = {
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeTextCalls.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			storage: {
				session: {
					get: async (keys?: string | string[] | null) => {
						if (typeof keys === "string") {
							return keys in sessionStore ? { [keys]: sessionStore[keys] } : {};
						}
						return { ...sessionStore };
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(sessionStore, items);
					},
					remove: async (keys: string | string[]) => {
						for (const key of Array.isArray(keys) ? keys : [keys]) {
							Reflect.deleteProperty(sessionStore, key);
						}
					},
				},
				local: {
					get: async () => ({}),
					set: async () => {},
					remove: async () => {},
				},
			},
			runtime: {
				getURL: (p: string) => `chrome-extension://test/${p}`,
				sendMessage: async () => undefined,
			},
			sidePanel: { setPanelBehavior: async () => {} },
			tabs: {
				sendMessage: async () => undefined,
			},
			alarms: {},
		};
		activeCleanup = async () => {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
			await cleanup();
		};

		const fields: DetectedField[] = [
			DetectedFieldSchema.parse({
				fieldId: "f-name",
				label: "Full Name",
				kind: "text",
				required: true,
				filled: true,
				currentValue: "Ada Lovelace",
				fillSource: "profile",
				selector: "#name",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-resume",
				label: "Resume",
				kind: "file",
				required: true,
				filled: false,
				selector: "#resume",
				skippedByCategory: true,
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-gender",
				label: "Gender",
				kind: "select",
				required: true,
				filled: false,
				isEeo: true,
				selector: "#gender",
				skippedByCategory: true,
			}),
		];

		const summary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: "https://boards.greenhouse.io/acme/jobs/777",
			atsPlatform: "greenhouse",
			company: "Acme",
			role: "Engineer",
			fieldCount: fields.length,
			requiredCount: 3,
			hasFileInput: true,
			fields,
		});

		// 1. Side Panel FieldAssistantCard shows complete state with zero attention
		const { createRoot } = await import("react-dom/client");
		const container = win.document.createElement("div");
		win.document.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);
		await act(async () => {
			root.render(
				<FieldAssistantCard
					fields={summary.fields}
					company="Acme"
					aiConfigured={false}
					onFocusField={() => {}}
					onConfirmField={() => {}}
					onAskPipo={async () => ({ ok: false })}
					onSaveField={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
				/>,
			);
		});
		const header = container.querySelector('[data-testid="field-assistant-header"]');
		expect(header?.getAttribute("data-state")).not.toBe("attention");
		expect(container.textContent).not.toContain("Needs Attention");
		expect(container.textContent).not.toContain("Resume");
		expect(getAttentionSummary(summary.fields).attentionCount).toBe(0);
		await act(async () => {
			root.unmount();
		});

		// 2. Background FILL_COMPLETE and subsequent SCAN_RESULT keep badge at 0 (no badge text inflated)
		const { handleBackgroundMessage, updateTabAttentionBadge } = await import(
			"../../src/entrypoints/background"
		);
		const sendBgMessage = (message: unknown, sender: chrome.runtime.MessageSender) =>
			new Promise<unknown>((resolve) => {
				handleBackgroundMessage(message, sender, (response) => resolve(response));
			});

		await updateTabAttentionBadge(88, 2);
		expect(badgeTextCalls[badgeTextCalls.length - 1]).toEqual({ tabId: 88, text: "2" });

		await sendBgMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 88,
				frameId: 0,
				filledCount: 1,
				totalCount: 3,
				missingFields: [],
				outcomes: [
					{
						fieldId: "f-name",
						selector: "#name",
						label: "Full Name",
						status: "filled",
						source: "profile",
					},
					{
						fieldId: "f-resume",
						selector: "#resume",
						label: "Resume",
						status: "skipped",
						source: "none",
					},
					{
						fieldId: "f-gender",
						selector: "#gender",
						label: "Gender",
						status: "skipped",
						source: "none",
					},
				],
				summary,
				completionStatus: "complete",
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
			},
			{ tab: { id: 88 } as chrome.tabs.Tab, frameId: 0 },
		);
		expect(badgeTextCalls[badgeTextCalls.length - 1]).toEqual({ tabId: 88, text: "" });

		await sendBgMessage(
			{
				type: "SCAN_RESULT",
				tabId: 88,
				summary,
			},
			{ tab: { id: 88 } as chrome.tabs.Tab, frameId: 0 },
		);
		expect(badgeTextCalls[badgeTextCalls.length - 1]).toEqual({ tabId: 88, text: "" });
	});
});
