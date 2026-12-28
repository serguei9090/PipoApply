import { describe, expect, it } from "bun:test";
import { FillCompleteMessageSchema } from "../../src/core/messaging/protocol";
import {
	GENERIC_SCAN_TITLES,
	getFillCompleteManualFailureLabels,
	getFillCompleteReviewLabels,
	isBlockingGate,
	isGenericScanTitle,
	resolveEffectiveGateSeverity,
} from "../../src/core/messaging/scanHelpers";
import { createBackgroundQueueOrchestrator } from "../../src/core/queue/backgroundQueueOrchestrator";
import { type QueueChromeApi, createTabQueueEngine } from "../../src/core/queue/tabQueueEngine";
import { DetectedFieldSchema, FrameScanSummarySchema } from "../../src/core/schema";
import { createLocalStore, createMemoryStorageBackend } from "../../src/core/storage";
import { buildFillCompleteToast } from "../../src/entrypoints/sidepanel/SidePanelApp";

describe("scanHelpers", () => {
	describe("GENERIC_SCAN_TITLES and isGenericScanTitle", () => {
		it("contains the exact 9 canonical generic scan titles", () => {
			expect(GENERIC_SCAN_TITLES.size).toBe(9);
			expect(Array.from(GENERIC_SCAN_TITLES)).toEqual([
				"",
				"application",
				"job application",
				"apply",
				"careers",
				"jobs",
				"greenhouse",
				"lever",
				"ashby",
			]);
		});

		it("matches generic titles case-insensitively and ignores surrounding whitespace", () => {
			expect(isGenericScanTitle("")).toBe(true);
			expect(isGenericScanTitle("   ")).toBe(true);
			expect(isGenericScanTitle("Application")).toBe(true);
			expect(isGenericScanTitle("  Job Application  ")).toBe(true);
			expect(isGenericScanTitle("APPLY")).toBe(true);
			expect(isGenericScanTitle("Careers")).toBe(true);
			expect(isGenericScanTitle("Jobs")).toBe(true);
			expect(isGenericScanTitle("Greenhouse")).toBe(true);
			expect(isGenericScanTitle("LEVER")).toBe(true);
			expect(isGenericScanTitle("  Ashby\t")).toBe(true);
		});

		it("returns false for specific company names and job roles", () => {
			expect(isGenericScanTitle("Acme Corp")).toBe(false);
			expect(isGenericScanTitle("Senior Software Engineer")).toBe(false);
			expect(isGenericScanTitle("Greenhouse Software")).toBe(false);
			expect(isGenericScanTitle("Workday")).toBe(false);
		});
	});

	describe("resolveEffectiveGateSeverity and isBlockingGate", () => {
		it("returns 'none' and non-blocking for nullish inputs", () => {
			expect(resolveEffectiveGateSeverity(null)).toBe("none");
			expect(resolveEffectiveGateSeverity(undefined)).toBe("none");
			expect(isBlockingGate(null)).toBe(false);
			expect(isBlockingGate(undefined)).toBe(false);
		});

		it("returns 'none' when no gate flags or severity are active", () => {
			const summary = FrameScanSummarySchema.parse({ url: "https://example.com/apply" });
			expect(resolveEffectiveGateSeverity(summary)).toBe("none");
			expect(isBlockingGate(summary)).toBe(false);
			expect(
				resolveEffectiveGateSeverity({
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: undefined,
				}),
			).toBe("none");
		});

		it("returns 'advisory' and non-blocking for passive/advisory gates without captcha or login wall", () => {
			const summary = FrameScanSummarySchema.parse({
				url: "https://example.com/apply",
				gateSeverity: "advisory",
				hasCaptcha: false,
				hasLoginWall: false,
			});
			expect(resolveEffectiveGateSeverity(summary)).toBe("advisory");
			expect(isBlockingGate(summary)).toBe(false);

			const bannerProps = {
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "advisory" as const,
			};
			expect(resolveEffectiveGateSeverity(bannerProps)).toBe("advisory");
			expect(isBlockingGate(bannerProps)).toBe(false);
		});

		it("returns 'blocking' when gateSeverity is blocking, hasCaptcha is true, or hasLoginWall is true", () => {
			expect(
				resolveEffectiveGateSeverity({
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "blocking",
				}),
			).toBe("blocking");
			expect(
				isBlockingGate({
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "blocking",
				}),
			).toBe(true);

			expect(
				resolveEffectiveGateSeverity({
					hasCaptcha: true,
					hasLoginWall: false,
					gateSeverity: "advisory",
				}),
			).toBe("blocking");
			expect(
				isBlockingGate({
					hasCaptcha: true,
					hasLoginWall: false,
					gateSeverity: "none",
				}),
			).toBe(true);

			expect(
				resolveEffectiveGateSeverity({
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "none",
				}),
			).toBe("blocking");
			expect(
				isBlockingGate({
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "advisory",
				}),
			).toBe(true);
		});
	});

	describe("getFillCompleteReviewLabels", () => {
		it("derives review labels from message.summary.fields via getAttentionSummary when non-empty", () => {
			const message = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 3,
				totalCount: 4,
				summary: FrameScanSummarySchema.parse({
					url: "https://example.com/apply",
					fields: [
						DetectedFieldSchema.parse({
							fieldId: "f1",
							label: "Work Authorization",
							name: "work_auth",
							id: "work-auth-id",
							kind: "select",
							filled: true,
							needsReview: true,
							reviewStatus: "pending",
						}),
						DetectedFieldSchema.parse({
							fieldId: "f2",
							label: "",
							name: "salary_expectation",
							id: "salary-id",
							kind: "text",
							filled: true,
							needsReview: true,
							reviewStatus: "none",
						}),
						DetectedFieldSchema.parse({
							fieldId: "f3",
							label: "",
							name: "",
							id: "notice-period-id",
							kind: "text",
							filled: true,
							needsReview: true,
						}),
						DetectedFieldSchema.parse({
							fieldId: "f4",
							label: "Already Confirmed",
							kind: "text",
							filled: true,
							needsReview: true,
							reviewStatus: "confirmed",
						}),
						DetectedFieldSchema.parse({
							fieldId: "f5",
							label: "Missing Required",
							kind: "text",
							required: true,
							filled: false,
							needsReview: false,
						}),
					],
				}),
				outcomes: [
					{
						fieldId: "ignored-outcome",
						label: "Should Not Be Used When Summary Has Fields",
						status: "filled",
						source: "dictionary",
						needsReview: true,
					},
				],
			});

			expect(getFillCompleteReviewLabels(message)).toEqual([
				"Work Authorization",
				"salary_expectation",
				"notice-period-id",
			]);
		});

		it("falls back to message.outcomes when summary is empty", () => {
			const message = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 2,
				totalCount: 3,
				summary: FrameScanSummarySchema.parse({
					url: "https://example.com/apply",
					fields: [],
				}),
				outcomes: [
					{
						fieldId: "f1",
						label: "Relocation",
						status: "filled",
						source: "dictionary",
						needsReview: true,
					},
					{
						fieldId: "f2",
						label: "",
						status: "filled",
						source: "dictionary",
						needsReview: true,
					},
					{
						fieldId: "f3",
						label: "Skipped Review",
						status: "skipped",
						source: "none",
						needsReview: true,
					},
					{
						fieldId: "f4",
						label: "Filled Confident",
						status: "filled",
						source: "profile",
						needsReview: false,
					},
				],
			});

			expect(getFillCompleteReviewLabels(message)).toEqual(["Relocation", "f2"]);
		});

		it("falls back to message.outcomes when summary is absent and returns [] when outcomes are absent", () => {
			const withOutcomes = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 1,
				totalCount: 1,
				outcomes: [
					{
						fieldId: "f1",
						label: "Visa Sponsorship",
						status: "filled",
						source: "dictionary",
						needsReview: true,
					},
				],
			});
			expect(getFillCompleteReviewLabels(withOutcomes)).toEqual(["Visa Sponsorship"]);

			const empty = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 0,
				totalCount: 0,
			});
			expect(getFillCompleteReviewLabels(empty)).toEqual([]);
		});

		it("excludes truncated fields in both summary.fields and outcomes fallback paths", () => {
			const withSummary = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 2,
				totalCount: 2,
				truncatedFields: [
					{
						fieldId: "f-trunc",
						label: "First Name",
						originalLength: 30,
						maxLength: 10,
					},
				],
				summary: FrameScanSummarySchema.parse({
					url: "https://example.com/apply",
					fields: [
						DetectedFieldSchema.parse({
							fieldId: "f-trunc",
							label: "First Name",
							kind: "text",
							filled: true,
							needsReview: true,
							reviewStatus: "pending",
							attentionReason: "truncated",
						}),
						DetectedFieldSchema.parse({
							fieldId: "f-uncertain",
							label: "Work Authorization",
							kind: "select",
							filled: true,
							needsReview: true,
							reviewStatus: "pending",
							attentionReason: "uncertain",
						}),
					],
				}),
			});

			expect(getFillCompleteReviewLabels(withSummary)).toEqual(["Work Authorization"]);

			const withOutcomesOnly = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 2,
				totalCount: 2,
				truncatedFields: [
					{
						fieldId: "f-trunc",
						label: "Bio",
						originalLength: 300,
						maxLength: 100,
					},
				],
				outcomes: [
					{
						fieldId: "f-trunc",
						label: "Bio",
						status: "filled",
						source: "profile",
						needsReview: true,
						truncated: true,
						originalLength: 300,
						maxLength: 100,
						attentionReason: "truncated",
					},
					{
						fieldId: "f-uncertain",
						label: "Notice Period",
						status: "filled",
						source: "dictionary",
						needsReview: true,
					},
				],
			});

			expect(getFillCompleteReviewLabels(withOutcomesOnly)).toEqual(["Notice Period"]);
		});

		it("reports a truncated field only once in buildFillCompleteToast and queue hold reasons", async () => {
			const message = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 1,
				totalCount: 1,
				truncatedFields: [
					{
						fieldId: "f-first",
						label: "First Name",
						originalLength: 24,
						maxLength: 10,
					},
				],
				summary: FrameScanSummarySchema.parse({
					url: "https://example.com/apply",
					fields: [
						DetectedFieldSchema.parse({
							fieldId: "f-first",
							label: "First Name",
							kind: "text",
							filled: true,
							needsReview: true,
							reviewStatus: "pending",
							attentionReason: "truncated",
						}),
					],
				}),
				outcomes: [
					{
						fieldId: "f-first",
						label: "First Name",
						status: "filled",
						source: "profile",
						needsReview: true,
						truncated: true,
						originalLength: 24,
						maxLength: 10,
						attentionReason: "truncated",
					},
				],
			});

			const toast = buildFillCompleteToast(message);
			expect(toast.variant).toBe("warning");
			expect(toast.message).toContain("1 truncated (First Name)");
			expect(toast.message).not.toContain("needs review");
			expect(toast.message).not.toContain("need review");

			const store = createLocalStore(createMemoryStorageBackend());
			const chromeApi: QueueChromeApi = {
				tabs: {
					create: async () => ({ id: 77 }),
					group: async () => 500,
				},
				tabGroups: { update: async () => {} },
				alarms: { create: async () => {}, clear: async () => true },
				action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
			};
			const engine = createTabQueueEngine({ store, chromeApi });
			const orchestrator = createBackgroundQueueOrchestrator({
				engine,
				alarms: chromeApi.alarms,
				scanTab: async () => ({
					type: "SCAN_RESULT",
					summary: FrameScanSummarySchema.parse({
						url: "https://example.com/apply",
						fieldCount: 1,
						fields: [],
					}),
				}),
				forwardFillFrame: async () => ({ ok: true }),
			});

			await orchestrator.addUrls(["https://example.com/apply"]);
			await orchestrator.startQueue();
			await orchestrator.handleTabUpdated(77, { status: "complete" });
			await orchestrator.handleFillComplete(message, 77);
			const state = await engine.getState();
			const held = state.items[0];
			expect(held?.status).toBe("needs_user_check");
			expect(held?.reason).toContain("Truncated fields (1): First Name");
			expect(held?.reason).not.toContain("Needs review");
			expect(held?.reason).not.toContain("needs review");
			expect(held?.reason).not.toContain("need review");
		});
	});

	describe("getFillCompleteManualFailureLabels", () => {
		it("extracts optional manual-failure labels from summary.fields and excludes missingFields by fieldId or selector", () => {
			const missingById = DetectedFieldSchema.parse({
				fieldId: "req-1",
				selector: "#req-by-id",
				label: "Required By ID",
				kind: "select",
				required: true,
				filled: false,
				needsManual: true,
			});
			const missingBySelector = DetectedFieldSchema.parse({
				fieldId: "req-2-orig",
				selector: "#req-by-selector",
				label: "Required By Selector",
				kind: "text",
				required: true,
				filled: false,
				needsManual: true,
			});

			const message = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 1,
				totalCount: 5,
				missingFields: [missingById, missingBySelector],
				summary: FrameScanSummarySchema.parse({
					url: "https://example.com/apply",
					fields: [
						missingById,
						DetectedFieldSchema.parse({
							fieldId: "req-2-post",
							selector: "#req-by-selector",
							label: "Required By Selector",
							kind: "text",
							required: true,
							filled: false,
							needsManual: true,
						}),
						DetectedFieldSchema.parse({
							fieldId: "opt-1",
							selector: "#opt-1",
							label: "Referral Source",
							kind: "select",
							required: false,
							filled: false,
							needsManual: true,
							attentionReason: "needs_manual",
						}),
						DetectedFieldSchema.parse({
							fieldId: "opt-2",
							selector: "#opt-2",
							label: "",
							name: "portfolio_note",
							kind: "text",
							required: false,
							filled: false,
							needsManual: true,
							attentionReason: "value_mismatch",
						}),
						DetectedFieldSchema.parse({
							fieldId: "opt-review",
							selector: "#opt-review",
							label: "Uncertain Field",
							kind: "text",
							required: false,
							filled: true,
							needsReview: true,
						}),
					],
				}),
				outcomes: [
					{
						fieldId: "ignored-outcome",
						label: "Should Not Be Used When Summary Has Fields",
						status: "needs_manual",
						source: "none",
					},
				],
			});

			expect(getFillCompleteManualFailureLabels(message)).toEqual([
				"Referral Source",
				"portfolio_note",
			]);
		});

		it("falls back to outcomes when summary is empty or absent and deduplicates against missingFields", () => {
			const missingReq = DetectedFieldSchema.parse({
				fieldId: "req-1",
				selector: "#req-1",
				label: "Required Dropdown",
				kind: "select",
				required: true,
				filled: false,
			});

			const message = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 1,
				totalCount: 3,
				missingFields: [missingReq],
				outcomes: [
					{
						fieldId: "req-1",
						selector: "#req-1",
						label: "Required Dropdown",
						status: "needs_manual",
						source: "none",
						attentionReason: "needs_manual",
					},
					{
						fieldId: "req-1-alt",
						selector: "#req-1",
						label: "Required Dropdown Duplicate By Selector",
						status: "needs_manual",
						source: "none",
					},
					{
						fieldId: "opt-1",
						selector: "#opt-1",
						label: "Optional Select",
						status: "needs_manual",
						source: "none",
						attentionReason: "needs_manual",
					},
					{
						fieldId: "opt-2",
						selector: "#opt-2",
						label: "",
						status: "needs_manual",
						source: "none",
						attentionReason: "value_mismatch",
					},
					{
						fieldId: "filled-1",
						label: "First Name",
						status: "filled",
						source: "profile",
					},
				],
			});

			expect(getFillCompleteManualFailureLabels(message)).toEqual(["Optional Select", "opt-2"]);

			const empty = FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				filledCount: 1,
				totalCount: 1,
			});
			expect(getFillCompleteManualFailureLabels(empty)).toEqual([]);
		});
	});
});
