import { describe, expect, test } from "bun:test";
import {
	ScanFrameMessageSchema,
	ScanResultMessageSchema,
	SyncElectedFrameMessageSchema,
	SyncTabGateStateMessageSchema,
} from "../../src/core/messaging/protocol";
import type { FrameScanSummary } from "../../src/core/schema";
import {
	applySyncedElectedFrame,
	applySyncedTabGateState,
	mergePushedScanResult,
} from "../../src/entrypoints/sidepanel/SidePanelApp";

async function loadElectBestFrame() {
	const prevChrome = (globalThis as { chrome?: unknown }).chrome;
	if (!prevChrome) {
		(globalThis as { chrome?: unknown }).chrome = { runtime: {} };
	}
	try {
		const mod = await import("../../src/entrypoints/background");
		return mod.electBestFrame;
	} finally {
		if (!prevChrome) {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	}
}

function makeSummary(overrides: Partial<FrameScanSummary> = {}): FrameScanSummary {
	const frameId = overrides.frameId ?? 0;
	return {
		frameId,
		url: "https://boards.greenhouse.io/embed/job_app?for=acmegames",
		atsPlatform: "greenhouse",
		company: "Acme Games",
		role: "Senior Data Analyst",
		jobKey: "greenhouse:1234567",
		fieldCount: 1,
		jobDescription: "",
		requiredCount: 1,
		hasFileInput: false,
		hasAttachmentChip: false,
		hasCaptcha: false,
		hasLoginWall: false,
		gateSeverity: "none",
		gateReasons: [],
		fields: [
			{
				fieldId: `f-${frameId}-1`,
				frameId,
				name: "email",
				id: "email",
				automationId: "",
				label: "Email",
				normalizedLabel: "email",
				placeholder: "",
				ariaLabel: "",
				kind: "email",
				required: true,
				maxLength: null,
				options: [],
				currentValue: "",
				selector: "#email",
				isEeo: false,
				isOpenEnded: false,
				filled: false,
				fillSource: "none",
			},
		],
		...overrides,
	};
}

describe("iframe scan frameId preservation", () => {
	test("ScanFrameMessageSchema accepts optional frameId", () => {
		expect(ScanFrameMessageSchema.parse({ type: "SCAN_FRAME", tabId: 7, frameId: 42 })).toEqual({
			type: "SCAN_FRAME",
			tabId: 7,
			frameId: 42,
		});
		expect(ScanFrameMessageSchema.parse({ type: "SCAN_FRAME", tabId: 7 })).toEqual({
			type: "SCAN_FRAME",
			tabId: 7,
		});
	});

	test("stamps sender.frameId onto summary and all fields and preserves elected metadata on generic iframe rescans", () => {
		const elected = makeSummary({
			frameId: 42,
			company: "Acme Games",
			role: "Senior Data Analyst",
			jobKey: "greenhouse:1234567",
		});

		const firstField = elected.fields[0];
		if (!firstField) throw new Error("Expected elected field");

		// Iframe pushes a debounced rescan with frameId 0 in payload and generic titles
		const pushedFromElectedIframe = makeSummary({
			frameId: 0,
			company: "Greenhouse",
			role: "Job Application",
			jobKey: "",
			fields: [
				{
					...firstField,
					frameId: 0,
					currentValue: "cinthya@example.com",
					filled: true,
				},
			],
		});

		const merged = mergePushedScanResult({
			currentScan: elected,
			activeTabId: 10,
			incoming: pushedFromElectedIframe,
			senderTabId: 10,
			senderFrameId: 42,
		});

		expect(merged).not.toBeNull();
		expect(merged?.frameId).toBe(42);
		expect(merged?.fields[0]?.frameId).toBe(42);
		expect(merged?.fields[0]?.filled).toBe(true);
		expect(merged?.company).toBe("Acme Games");
		expect(merged?.role).toBe("Senior Data Analyst");
		expect(merged?.jobKey).toBe("greenhouse:1234567");
	});

	test("ignores pushed SCAN_RESULT from non-elected frames and other tabs", () => {
		const elected = makeSummary({ frameId: 42 });

		// Non-elected top frame (frameId 0) pushes a scan on the same tab -> ignored
		const fromTopFrame = mergePushedScanResult({
			currentScan: elected,
			activeTabId: 10,
			incoming: makeSummary({ frameId: 0, fieldCount: 0, fields: [] }),
			senderTabId: 10,
			senderFrameId: 0,
		});
		expect(fromTopFrame).toBeNull();

		// Same frameId 42 but from a different tab -> ignored
		const fromOtherTab = mergePushedScanResult({
			currentScan: elected,
			activeTabId: 10,
			incoming: makeSummary({ frameId: 42 }),
			senderTabId: 99,
			senderFrameId: 42,
		});
		expect(fromOtherTab).toBeNull();
	});

	test("electBestFrame merges top-frame blocking gate flags, severity, and reasons onto winning child iframe", async () => {
		const electBestFrame = await loadElectBestFrame();
		const topFrame = makeSummary({
			frameId: 0,
			atsPlatform: "custom",
			company: "Stripe",
			role: "Senior Frontend Engineer",
			jobKey: "stripe:123",
			fieldCount: 0,
			requiredCount: 0,
			hasCaptcha: true,
			hasLoginWall: true,
			gateSeverity: "blocking",
			gateReasons: ["recaptcha", "login_wall"],
			fields: [],
		});
		const childIframe = makeSummary({
			frameId: 42,
			atsPlatform: "greenhouse",
			company: "Greenhouse",
			role: "Job Application",
			jobKey: "",
			fieldCount: 5,
			requiredCount: 2,
			hasFileInput: true,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
		});

		const elected = electBestFrame([topFrame, childIframe]);
		expect(elected).not.toBeNull();
		expect(elected?.frameId).toBe(42);
		expect(elected?.company).toBe("Stripe");
		expect(elected?.role).toBe("Senior Frontend Engineer");
		expect(elected?.hasCaptcha).toBe(true);
		expect(elected?.hasLoginWall).toBe(true);
		expect(elected?.gateSeverity).toBe("blocking");
		expect(elected?.gateReasons).toEqual(["recaptcha", "login_wall"]);
	});

	test("electBestFrame propagates advisory gate severity from top frame without setting blocking flags", async () => {
		const electBestFrame = await loadElectBestFrame();
		const topFrame = makeSummary({
			frameId: 0,
			atsPlatform: "custom",
			fieldCount: 0,
			requiredCount: 0,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "advisory",
			gateReasons: ["recaptcha_invisible"],
			fields: [],
		});
		const childIframe = makeSummary({
			frameId: 7,
			atsPlatform: "greenhouse",
			fieldCount: 4,
			requiredCount: 1,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
		});

		const elected = electBestFrame([topFrame, childIframe]);
		expect(elected?.frameId).toBe(7);
		expect(elected?.hasCaptcha).toBe(false);
		expect(elected?.hasLoginWall).toBe(false);
		expect(elected?.gateSeverity).toBe("advisory");
		expect(elected?.gateReasons).toEqual(["recaptcha_invisible"]);
	});

	test("ScanResultMessageSchema and SyncTabGateStateMessageSchema accept optional topFrameGate and frameId", () => {
		const topFrameGate = {
			hasCaptcha: true,
			hasLoginWall: false,
			gateSeverity: "blocking" as const,
			gateReasons: ["recaptcha"],
		};
		const parsedScan = ScanResultMessageSchema.parse({
			type: "SCAN_RESULT",
			tabId: 7,
			summary: makeSummary({ frameId: 42 }),
			topFrameGate,
		});
		expect(parsedScan.topFrameGate).toEqual(topFrameGate);

		const parsedSync = SyncTabGateStateMessageSchema.parse({
			type: "SYNC_TAB_GATE_STATE",
			tabId: 7,
			frameId: 42,
			hasCaptcha: true,
			hasLoginWall: false,
			gateSeverity: "blocking",
			gateReasons: ["recaptcha"],
			topFrameGate,
		});
		expect(parsedSync.frameId).toBe(42);
		expect(parsedSync.topFrameGate).toEqual(topFrameGate);

		// Backward-compatible minimal payload for child iframe content script
		const legacySync = SyncTabGateStateMessageSchema.parse({
			type: "SYNC_TAB_GATE_STATE",
			tabId: 7,
		});
		expect(legacySync).toEqual({
			type: "SYNC_TAB_GATE_STATE",
			tabId: 7,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
		});
	});

	test("mergePushedScanResult preserves active top-frame gate, clears child-iframe gate when topFrameGate is clear, and clears on frame 0 updates", () => {
		const activeTopFrameGate = {
			hasCaptcha: true,
			hasLoginWall: false,
			gateSeverity: "blocking" as const,
			gateReasons: ["recaptcha"],
		};
		const clearTopFrameGate = {
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none" as const,
			gateReasons: [],
		};

		const electedWithGate = makeSummary({
			frameId: 42,
			hasCaptcha: true,
			hasLoginWall: false,
			gateSeverity: "blocking",
			gateReasons: ["recaptcha"],
		});

		const cleanChildScan = makeSummary({
			frameId: 42,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
		});

		// 1. Active top-frame gate stays blocking across child-iframe updates
		const preservedWithTopGate = mergePushedScanResult({
			currentScan: electedWithGate,
			activeTabId: 10,
			incoming: cleanChildScan,
			senderTabId: 10,
			senderFrameId: 42,
			topFrameGate: activeTopFrameGate,
		});
		expect(preservedWithTopGate?.hasCaptcha).toBe(true);
		expect(preservedWithTopGate?.gateSeverity).toBe("blocking");
		expect(preservedWithTopGate?.gateReasons).toEqual(["recaptcha"]);

		// 2. Child-iframe CAPTCHA clears immediately when topFrameGate is clear
		const clearedChildGate = mergePushedScanResult({
			currentScan: electedWithGate,
			activeTabId: 10,
			incoming: cleanChildScan,
			senderTabId: 10,
			senderFrameId: 42,
			topFrameGate: clearTopFrameGate,
		});
		expect(clearedChildGate?.hasCaptcha).toBe(false);
		expect(clearedChildGate?.hasLoginWall).toBe(false);
		expect(clearedChildGate?.gateSeverity).toBe("none");
		expect(clearedChildGate?.gateReasons).toEqual([]);

		// 3. Top-frame gate clears on frame 0 updates
		const topFrameWithGate = makeSummary({
			frameId: 0,
			hasCaptcha: true,
			gateSeverity: "blocking",
			gateReasons: ["recaptcha"],
		});
		const topFrameCleared = makeSummary({
			frameId: 0,
			hasCaptcha: false,
			gateSeverity: "none",
			gateReasons: [],
		});
		const mergedTop = mergePushedScanResult({
			currentScan: topFrameWithGate,
			activeTabId: 10,
			incoming: topFrameCleared,
			senderTabId: 10,
			senderFrameId: 0,
		});
		expect(mergedTop?.hasCaptcha).toBe(false);
		expect(mergedTop?.gateSeverity).toBe("none");
		expect(mergedTop?.gateReasons).toEqual([]);
	});

	test("applySyncedTabGateState clears and activates Side Panel gates for the active tab and ignores inactive tabs", () => {
		const blockedChildScan = makeSummary({
			frameId: 42,
			hasCaptcha: true,
			hasLoginWall: false,
			gateSeverity: "blocking",
			gateReasons: ["recaptcha"],
		});

		// 1. Clearing top-frame gate via SYNC_TAB_GATE_STATE unblocks Side Panel immediately
		const cleared = applySyncedTabGateState({
			currentScan: blockedChildScan,
			activeTabId: 10,
			message: {
				type: "SYNC_TAB_GATE_STATE",
				tabId: 10,
				frameId: 42,
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "none",
				gateReasons: [],
				topFrameGate: {
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
				},
			},
		});
		expect(cleared?.topFrameGate).toEqual({
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
		});
		expect(cleared?.nextScan?.hasCaptcha).toBe(false);
		expect(cleared?.nextScan?.hasLoginWall).toBe(false);
		expect(cleared?.nextScan?.gateSeverity).toBe("none");
		expect(cleared?.nextScan?.gateReasons).toEqual([]);

		// 2. New top-frame gate via SYNC_TAB_GATE_STATE transitions Side Panel into Autofill Paused
		const activated = applySyncedTabGateState({
			currentScan: cleared?.nextScan ?? null,
			activeTabId: 10,
			message: {
				type: "SYNC_TAB_GATE_STATE",
				tabId: 10,
				frameId: 42,
				hasCaptcha: false,
				hasLoginWall: true,
				gateSeverity: "blocking",
				gateReasons: ["login_wall"],
				topFrameGate: {
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "blocking",
					gateReasons: ["login_wall"],
				},
			},
		});
		expect(activated?.topFrameGate.hasLoginWall).toBe(true);
		expect(activated?.nextScan?.hasLoginWall).toBe(true);
		expect(activated?.nextScan?.gateSeverity).toBe("blocking");
		expect(activated?.nextScan?.gateReasons).toEqual(["login_wall"]);

		// 3. Inactive tab SYNC_TAB_GATE_STATE is ignored
		const ignoredOtherTab = applySyncedTabGateState({
			currentScan: activated?.nextScan ?? null,
			activeTabId: 10,
			message: {
				type: "SYNC_TAB_GATE_STATE",
				tabId: 99,
				frameId: 42,
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "none",
				gateReasons: [],
			},
		});
		expect(ignoredOtherTab).toBeNull();
	});
});

describe("centralized tab gate state, dynamic iframe injection, and shortcut blocking", () => {
	function createMockSessionStorage() {
		const store: Record<string, unknown> = {};
		return {
			store,
			api: {
				get: async (keys?: string | string[] | Record<string, unknown> | null) => {
					if (typeof keys === "string") return { [keys]: store[keys] };
					if (Array.isArray(keys)) {
						const out: Record<string, unknown> = {};
						for (const k of keys) out[k] = store[k];
						return out;
					}
					return { ...store };
				},
				set: async (items: Record<string, unknown>) => {
					Object.assign(store, items);
				},
			},
		};
	}

	test("handleScanTab injects content.js when frame 0 has fieldCount: 0, discovers child ATS iframe, persists merged gate state, and syncs SYNC_TAB_GATE_STATE", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		let injected = false;
		let injectCallCount = 0;
		const sentTabMessages: Array<{
			tabId: number;
			msg: Record<string, unknown>;
			opts?: { frameId?: number };
		}> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async (injection: { files?: string[]; func?: () => boolean }) => {
					if (injection.files?.includes("content.js")) {
						injectCallCount += 1;
						injected = true;
						return [];
					}
					return injected ? [{ frameId: 0 }, { frameId: 42 }] : [{ frameId: 0 }];
				},
			},
			tabs: {
				sendMessage: async (
					tabId: number,
					msg: Record<string, unknown>,
					opts?: { frameId?: number },
				) => {
					sentTabMessages.push({ tabId, msg, opts });
					if (msg.type === "SCAN_FRAME") {
						if (opts?.frameId === 0) {
							return {
								type: "SCAN_RESULT",
								summary: makeSummary({
									frameId: 0,
									atsPlatform: "custom",
									company: "Host Corp",
									role: "Staff Engineer",
									fieldCount: 0,
									requiredCount: 0,
									hasCaptcha: true,
									gateSeverity: "blocking",
									gateReasons: ["recaptcha"],
									fields: [],
								}),
							};
						}
						if (opts?.frameId === 42 && injected) {
							return {
								type: "SCAN_RESULT",
								summary: makeSummary({
									frameId: 42,
									atsPlatform: "greenhouse",
									company: "Greenhouse",
									role: "Job Application",
									fieldCount: 3,
									requiredCount: 1,
									hasCaptcha: false,
									hasLoginWall: false,
									gateSeverity: "none",
									gateReasons: [],
								}),
							};
						}
					}
					return { ok: true };
				},
				get: async () => ({ id: 77, url: "https://careers.hostcorp.com/apply", title: "Apply" }),
			},
			runtime: {
				sendMessage: async () => ({ ok: true }),
			},
		};

		try {
			const { handleScanTab, ELECTED_FRAMES_KEY } = await import(
				"../../src/entrypoints/background"
			);
			const result = await handleScanTab({ type: "SCAN_FRAME", tabId: 77 });
			expect(injectCallCount).toBe(1);
			expect(result.summary.frameId).toBe(42);
			expect(result.summary.fieldCount).toBe(3);
			expect(result.summary.hasCaptcha).toBe(true);
			expect(result.summary.gateSeverity).toBe("blocking");
			expect(result.summary.gateReasons).toEqual(["recaptcha"]);
			expect(result.topFrameGate).toEqual({
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
			});

			const electedMap = session.store[ELECTED_FRAMES_KEY] as Record<
				string,
				{
					frameId: number;
					hasCaptcha: boolean;
					hasLoginWall: boolean;
					gateSeverity: string;
					gateReasons: string[];
					topFrameGate?: { hasCaptcha: boolean };
				}
			>;
			expect(electedMap["77"]?.frameId).toBe(42);
			expect(electedMap["77"]?.hasCaptcha).toBe(true);
			expect(electedMap["77"]?.gateSeverity).toBe("blocking");
			expect(electedMap["77"]?.gateReasons).toEqual(["recaptcha"]);
			expect(electedMap["77"]?.topFrameGate?.hasCaptcha).toBe(true);

			const syncMsg = sentTabMessages.find(
				(entry) => entry.msg.type === "SYNC_TAB_GATE_STATE" && entry.opts?.frameId === 42,
			);
			expect(syncMsg?.msg).toMatchObject({
				type: "SYNC_TAB_GATE_STATE",
				tabId: 77,
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
			});
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("handleScanTab runs re-injection at most once and preserves top-frame scan if executeScript throws", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		let injectAttempts = 0;

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async (injection: { files?: string[] }) => {
					if (injection.files?.includes("content.js")) {
						injectAttempts += 1;
						throw new Error("Cannot access chrome:// URL");
					}
					return [{ frameId: 0 }];
				},
			},
			tabs: {
				sendMessage: async (_tabId: number, msg: Record<string, unknown>) => {
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							summary: makeSummary({
								frameId: 0,
								atsPlatform: "custom",
								company: "Host Corp",
								role: "Careers",
								fieldCount: 0,
								requiredCount: 0,
								hasCaptcha: true,
								gateSeverity: "blocking",
								gateReasons: ["recaptcha"],
								fields: [],
							}),
						};
					}
					return { ok: true };
				},
				get: async () => ({ id: 78, url: "https://careers.hostcorp.com", title: "Careers" }),
			},
		};

		try {
			const { handleScanTab } = await import("../../src/entrypoints/background");
			const result = await handleScanTab({ type: "SCAN_FRAME", tabId: 78 });
			expect(injectAttempts).toBe(1);
			expect(result.summary.company).toBe("Host Corp");
			expect(result.summary.hasCaptcha).toBe(true);
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("handleScanTab selectively injects content.js into unresponsive child ATS iframe when frame 0 has fieldCount >= 1, elects child frame, and merges top-frame gate and metadata", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		let childInjected = false;
		const injectTargets: Array<{ tabId: number; allFrames?: boolean; frameIds?: number[] }> = [];
		const scannedFrameIds: number[] = [];
		const sentTabMessages: Array<{
			tabId: number;
			msg: Record<string, unknown>;
			opts?: { frameId?: number };
		}> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async (injection: {
					target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
					files?: string[];
					func?: () => boolean;
				}) => {
					if (injection.files?.includes("content.js")) {
						injectTargets.push(injection.target);
						if (injection.target.frameIds?.includes(42)) {
							childInjected = true;
						}
						return [];
					}
					return [{ frameId: 0 }, { frameId: 42 }];
				},
			},
			tabs: {
				sendMessage: async (
					tabId: number,
					msg: Record<string, unknown>,
					opts?: { frameId?: number },
				) => {
					sentTabMessages.push({ tabId, msg, opts });
					if (msg.type === "SCAN_FRAME") {
						if (typeof opts?.frameId === "number") {
							scannedFrameIds.push(opts.frameId);
						}
						if (opts?.frameId === 0) {
							return {
								type: "SCAN_RESULT",
								summary: makeSummary({
									frameId: 0,
									atsPlatform: "custom",
									company: "Host Corp",
									role: "Staff Engineer",
									fieldCount: 1,
									requiredCount: 0,
									hasCaptcha: true,
									gateSeverity: "blocking",
									gateReasons: ["recaptcha"],
									fields: [
										{
											fieldId: "search-box",
											frameId: 0,
											selector: "#career-search",
											kind: "text",
											label: "Search jobs",
											normalizedLabel: "search jobs",
											name: "q",
											id: "career-search",
											automationId: "",
											placeholder: "Search open roles",
											ariaLabel: "Search jobs",
											required: false,
											filled: false,
											currentValue: "",
											fillSource: "none",
											isEeo: false,
											isOpenEnded: false,
											maxLength: null,
											options: [],
										},
									],
								}),
							};
						}
						if (opts?.frameId === 42) {
							if (!childInjected) {
								throw new Error("Could not establish connection. Receiving end does not exist.");
							}
							return {
								type: "SCAN_RESULT",
								summary: makeSummary({
									frameId: 42,
									atsPlatform: "greenhouse",
									company: "Greenhouse",
									role: "Job Application",
									fieldCount: 3,
									requiredCount: 2,
									hasCaptcha: false,
									hasLoginWall: false,
									gateSeverity: "none",
									gateReasons: [],
								}),
							};
						}
					}
					return { ok: true };
				},
				get: async () => ({
					id: 79,
					url: "https://careers.hostcorp.com/jobs/staff-engineer",
					title: "Staff Engineer - Host Corp",
				}),
			},
			runtime: {
				sendMessage: async () => ({ ok: true }),
			},
		};

		try {
			const { handleScanTab, ELECTED_FRAMES_KEY } = await import(
				"../../src/entrypoints/background"
			);
			const result = await handleScanTab({ type: "SCAN_FRAME", tabId: 79 });

			expect(injectTargets).toEqual([{ tabId: 79, frameIds: [42] }]);
			expect(scannedFrameIds).toEqual([0, 42, 42]);
			expect(result.summary.frameId).toBe(42);
			expect(result.summary.atsPlatform).toBe("greenhouse");
			expect(result.summary.fieldCount).toBe(3);
			expect(result.summary.company).toBe("Host Corp");
			expect(result.summary.role).toBe("Staff Engineer");
			expect(result.summary.hasCaptcha).toBe(true);
			expect(result.summary.gateSeverity).toBe("blocking");
			expect(result.summary.gateReasons).toEqual(["recaptcha"]);
			expect(result.topFrameGate).toEqual({
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
			});

			const electedMap = session.store[ELECTED_FRAMES_KEY] as Record<
				string,
				{
					frameId: number;
					company: string;
					role: string;
					hasCaptcha: boolean;
					gateSeverity: string;
					gateReasons: string[];
				}
			>;
			expect(electedMap["79"]?.frameId).toBe(42);
			expect(electedMap["79"]?.company).toBe("Host Corp");
			expect(electedMap["79"]?.role).toBe("Staff Engineer");
			expect(electedMap["79"]?.hasCaptcha).toBe(true);
			expect(electedMap["79"]?.gateSeverity).toBe("blocking");
			expect(electedMap["79"]?.gateReasons).toEqual(["recaptcha"]);

			const syncMsg = sentTabMessages.find(
				(entry) => entry.msg.type === "SYNC_TAB_GATE_STATE" && entry.opts?.frameId === 42,
			);
			expect(syncMsg?.msg).toMatchObject({
				type: "SYNC_TAB_GATE_STATE",
				tabId: 79,
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
			});
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("handleScanTab preserves responsive frame 0 results without throwing when selective child-frame executeScript rejects", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		const injectTargets: Array<{ tabId: number; allFrames?: boolean; frameIds?: number[] }> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async (injection: {
					target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
					files?: string[];
					func?: () => boolean;
				}) => {
					if (injection.files?.includes("content.js")) {
						injectTargets.push(injection.target);
						throw new Error("Cannot access contents of restricted child frame");
					}
					return [{ frameId: 0 }, { frameId: 99 }];
				},
			},
			tabs: {
				sendMessage: async (
					_tabId: number,
					msg: Record<string, unknown>,
					opts?: { frameId?: number },
				) => {
					if (msg.type === "SCAN_FRAME") {
						if (opts?.frameId === 0) {
							return {
								type: "SCAN_RESULT",
								summary: makeSummary({
									frameId: 0,
									atsPlatform: "custom",
									company: "Host Corp",
									role: "Careers Search",
									fieldCount: 1,
									requiredCount: 0,
								}),
							};
						}
						throw new Error("Frame 99 unresponsive");
					}
					return { ok: true };
				},
				get: async () => ({
					id: 80,
					url: "https://careers.hostcorp.com/search",
					title: "Careers Search",
				}),
			},
			runtime: {
				sendMessage: async () => ({ ok: true }),
			},
		};

		try {
			const { handleScanTab } = await import("../../src/entrypoints/background");
			const result = await handleScanTab({ type: "SCAN_FRAME", tabId: 80 });

			expect(injectTargets).toEqual([{ tabId: 80, frameIds: [99] }]);
			expect(result.summary.frameId).toBe(0);
			expect(result.summary.fieldCount).toBe(1);
			expect(result.summary.company).toBe("Host Corp");
			expect(result.summary.role).toBe("Careers Search");
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	for (const batchOrder of [
		{
			label: "[99, 42] (stale frame first)",
			tabId: 81,
			registeredFrames: {
				"99": {
					frameId: 99,
					url: "https://stale.example.com/embed",
					atsPlatform: "custom",
					updatedAt: 1,
				},
			},
			expectedInjectOrder: [99, 42],
			expectedRemainingRegistryKeys: null as string[] | null,
		},
		{
			label: "[42, 99] (valid frame first)",
			tabId: 82,
			registeredFrames: {
				"42": {
					frameId: 42,
					url: "https://boards.greenhouse.io/embed/job_app?for=hostcorp",
					atsPlatform: "greenhouse",
					updatedAt: 1,
				},
				"99": {
					frameId: 99,
					url: "https://stale.example.com/embed",
					atsPlatform: "custom",
					updatedAt: 1,
				},
			},
			expectedInjectOrder: [42, 99],
			expectedRemainingRegistryKeys: ["42"] as string[] | null,
		},
	]) {
		test(`handleScanTab injects unresponsive frames individually for mixed batch ${batchOrder.label}, elects frame 42, syncs top-frame gate, and prunes stale frame 99`, async () => {
			const prevChrome = (globalThis as { chrome?: unknown }).chrome;
			const session = createMockSessionStorage();
			const { handleScanTab, ELECTED_FRAMES_KEY, FRAME_REGISTRY_KEY } = await import(
				"../../src/entrypoints/background"
			);
			session.store[FRAME_REGISTRY_KEY] = {
				[String(batchOrder.tabId)]: { ...batchOrder.registeredFrames },
			};

			let frame42Injected = false;
			const injectTargets: Array<{ tabId: number; allFrames?: boolean; frameIds?: number[] }> = [];
			const scannedFrameIds: number[] = [];
			const sentTabMessages: Array<{
				tabId: number;
				msg: Record<string, unknown>;
				opts?: { frameId?: number };
			}> = [];

			(globalThis as { chrome?: unknown }).chrome = {
				storage: { session: session.api },
				action: {
					setBadgeText: async () => {},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				scripting: {
					executeScript: async (injection: {
						target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
						files?: string[];
						func?: () => boolean;
					}) => {
						if (injection.files?.includes("content.js")) {
							injectTargets.push(injection.target);
							if (injection.target.frameIds?.includes(99)) {
								throw new Error("No frame with id 99 in tab");
							}
							if (injection.target.frameIds?.includes(42)) {
								frame42Injected = true;
							}
							return [];
						}
						return [{ frameId: 0 }, { frameId: 42 }];
					},
				},
				tabs: {
					sendMessage: async (
						tabId: number,
						msg: Record<string, unknown>,
						opts?: { frameId?: number },
					) => {
						sentTabMessages.push({ tabId, msg, opts });
						if (msg.type === "SCAN_FRAME") {
							if (typeof opts?.frameId === "number") {
								scannedFrameIds.push(opts.frameId);
							}
							if (opts?.frameId === 0) {
								return {
									type: "SCAN_RESULT",
									summary: makeSummary({
										frameId: 0,
										atsPlatform: "custom",
										company: "Host Corp",
										role: "Staff Engineer",
										fieldCount: 1,
										requiredCount: 0,
										hasCaptcha: true,
										gateSeverity: "blocking",
										gateReasons: ["recaptcha"],
									}),
								};
							}
							if (opts?.frameId === 42) {
								if (!frame42Injected) {
									throw new Error("Could not establish connection. Receiving end does not exist.");
								}
								return {
									type: "SCAN_RESULT",
									summary: makeSummary({
										frameId: 42,
										atsPlatform: "greenhouse",
										company: "Greenhouse",
										role: "Job Application",
										fieldCount: 3,
										requiredCount: 2,
										hasCaptcha: false,
										hasLoginWall: false,
										gateSeverity: "none",
										gateReasons: [],
									}),
								};
							}
							throw new Error(`Frame ${String(opts?.frameId)} unresponsive`);
						}
						return { ok: true };
					},
					get: async () => ({
						id: batchOrder.tabId,
						url: "https://careers.hostcorp.com/jobs/staff-engineer",
						title: "Staff Engineer - Host Corp",
					}),
				},
				runtime: {
					sendMessage: async () => ({ ok: true }),
				},
			};

			try {
				const result = await handleScanTab({ type: "SCAN_FRAME", tabId: batchOrder.tabId });

				expect(injectTargets).toEqual(
					batchOrder.expectedInjectOrder.map((frameId) => ({
						tabId: batchOrder.tabId,
						frameIds: [frameId],
					})),
				);
				// Retry SCAN_FRAME must target only fulfilled frame 42 (not rejected frame 99).
				expect(scannedFrameIds.filter((id) => id === 99)).toHaveLength(1);
				expect(scannedFrameIds.filter((id) => id === 42)).toHaveLength(2);

				expect(result.summary.frameId).toBe(42);
				expect(result.summary.atsPlatform).toBe("greenhouse");
				expect(result.summary.fieldCount).toBe(3);
				expect(result.summary.company).toBe("Host Corp");
				expect(result.summary.role).toBe("Staff Engineer");
				expect(result.summary.hasCaptcha).toBe(true);
				expect(result.summary.gateSeverity).toBe("blocking");
				expect(result.summary.gateReasons).toEqual(["recaptcha"]);

				const electedMap = session.store[ELECTED_FRAMES_KEY] as Record<
					string,
					{ frameId: number; company: string; role: string; hasCaptcha: boolean }
				>;
				expect(electedMap[String(batchOrder.tabId)]?.frameId).toBe(42);
				expect(electedMap[String(batchOrder.tabId)]?.company).toBe("Host Corp");
				expect(electedMap[String(batchOrder.tabId)]?.role).toBe("Staff Engineer");
				expect(electedMap[String(batchOrder.tabId)]?.hasCaptcha).toBe(true);

				const syncMsg = sentTabMessages.find(
					(entry) => entry.msg.type === "SYNC_TAB_GATE_STATE" && entry.opts?.frameId === 42,
				);
				expect(syncMsg?.msg).toMatchObject({
					type: "SYNC_TAB_GATE_STATE",
					tabId: batchOrder.tabId,
					hasCaptcha: true,
					hasLoginWall: false,
					gateSeverity: "blocking",
					gateReasons: ["recaptcha"],
				});

				const registryMap = session.store[FRAME_REGISTRY_KEY] as Record<
					string,
					Record<string, unknown>
				>;
				const tabRegistry = registryMap[String(batchOrder.tabId)];
				if (batchOrder.expectedRemainingRegistryKeys === null) {
					expect(tabRegistry).toBeUndefined();
				} else {
					expect(Object.keys(tabRegistry ?? {})).toEqual(batchOrder.expectedRemainingRegistryKeys);
				}
			} finally {
				(globalThis as { chrome?: unknown }).chrome = prevChrome;
			}
		});
	}

	test("background updates tab gate state on frame 0 and elected iframe SCAN_RESULT and blocks handleFillPageCommand when gated", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		const sentTabMessages: Array<{
			tabId: number;
			msg: Record<string, unknown>;
			opts?: { frameId?: number };
		}> = [];
		const runtimeMessages: Array<Record<string, unknown>> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			tabs: {
				sendMessage: async (
					tabId: number,
					msg: Record<string, unknown>,
					opts?: { frameId?: number },
				) => {
					sentTabMessages.push({ tabId, msg, opts });
					return { ok: true };
				},
			},
			runtime: {
				sendMessage: async (msg: Record<string, unknown>) => {
					runtimeMessages.push(msg);
					return { ok: true };
				},
			},
		};

		const { localStore } = await import("../../src/core/storage");
		const { CandidateProfileSchema } = await import("../../src/core/schema");
		const origGetProfile = localStore.getProfile;
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Jane",
					lastName: "Doe",
					email: "jane@example.com",
					phone: "555-0100",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});

		try {
			const { handleBackgroundMessage, handleFillPageCommand, ELECTED_FRAMES_KEY } = await import(
				"../../src/entrypoints/background"
			);

			// Seed elected child iframe (frame 42) with no gate initially
			session.store[ELECTED_FRAMES_KEY] = {
				"81": {
					frameId: 42,
					url: "https://boards.greenhouse.io/embed/job_app",
					company: "Acme",
					role: "Engineer",
					jobKey: "greenhouse:1",
					atsPlatform: "greenhouse",
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
					topFrameGate: {
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
					},
					frameGate: {
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
					},
					updatedAt: Date.now(),
				},
			};

			// 1. Frame 0 pushes SCAN_RESULT with active login wall -> updates stored gate & syncs to frame 42
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "SCAN_RESULT",
						summary: makeSummary({
							frameId: 0,
							fieldCount: 0,
							requiredCount: 0,
							hasCaptcha: false,
							hasLoginWall: true,
							gateSeverity: "blocking",
							gateReasons: ["login_wall"],
							fields: [],
						}),
					},
					{ tab: { id: 81, url: "https://careers.acme.com" } as chrome.tabs.Tab, frameId: 0 },
					() => resolve(),
				);
			});

			const electedAfterTopGate = (
				session.store[ELECTED_FRAMES_KEY] as Record<
					string,
					{ hasLoginWall: boolean; gateSeverity: string }
				>
			)["81"];
			expect(electedAfterTopGate?.hasLoginWall).toBe(true);
			expect(electedAfterTopGate?.gateSeverity).toBe("blocking");
			expect(sentTabMessages.at(-1)).toMatchObject({
				tabId: 81,
				opts: { frameId: 42 },
				msg: {
					type: "SYNC_TAB_GATE_STATE",
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "blocking",
					gateReasons: ["login_wall"],
				},
			});
			expect(runtimeMessages.at(-1)).toMatchObject({
				type: "SYNC_TAB_GATE_STATE",
				tabId: 81,
				frameId: 42,
				hasCaptcha: false,
				hasLoginWall: true,
				gateSeverity: "blocking",
				gateReasons: ["login_wall"],
				topFrameGate: {
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "blocking",
					gateReasons: ["login_wall"],
				},
			});

			// 2. Child iframe pushes a clean SCAN_RESULT mutation -> top-frame login wall stays preserved
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "SCAN_RESULT",
						summary: makeSummary({
							frameId: 42,
							hasCaptcha: false,
							hasLoginWall: false,
							gateSeverity: "none",
							gateReasons: [],
						}),
					},
					{ tab: { id: 81, url: "https://careers.acme.com" } as chrome.tabs.Tab, frameId: 42 },
					() => resolve(),
				);
			});

			const electedAfterIframeMutation = (
				session.store[ELECTED_FRAMES_KEY] as Record<string, { hasLoginWall: boolean }>
			)["81"];
			expect(electedAfterIframeMutation?.hasLoginWall).toBe(true);

			// 3. Pressing fill-page shortcut is blocked before forwardToElectedFrame and emits FILL_COMPLETE
			const fillCmdResult = await handleFillPageCommand({
				id: 81,
				url: "https://careers.acme.com",
			} as chrome.tabs.Tab);
			expect(fillCmdResult.ok).toBe(false);
			expect(fillCmdResult.blocked).toBe(true);
			expect(sentTabMessages.some((m) => m.msg.type === "FILL_FRAME")).toBe(false);
			expect(runtimeMessages.at(-1)).toMatchObject({
				type: "FILL_COMPLETE",
				tabId: 81,
				frameId: 42,
				blockedByGate: true,
				hasLoginWall: true,
				completionStatus: "blocked_captcha",
			});

			// 4. Frame 0 clears the login wall -> stored gate clears and SYNC_TAB_GATE_STATE clears child iframe
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "SCAN_RESULT",
						summary: makeSummary({
							frameId: 0,
							fieldCount: 0,
							requiredCount: 0,
							hasCaptcha: false,
							hasLoginWall: false,
							gateSeverity: "none",
							gateReasons: [],
							fields: [],
						}),
					},
					{ tab: { id: 81, url: "https://careers.acme.com" } as chrome.tabs.Tab, frameId: 0 },
					() => resolve(),
				);
			});

			const electedAfterClear = (
				session.store[ELECTED_FRAMES_KEY] as Record<string, { hasLoginWall: boolean }>
			)["81"];
			expect(electedAfterClear?.hasLoginWall).toBe(false);
			expect(sentTabMessages.at(-1)).toMatchObject({
				tabId: 81,
				opts: { frameId: 42 },
				msg: {
					type: "SYNC_TAB_GATE_STATE",
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
				},
			});
			expect(runtimeMessages.at(-1)).toMatchObject({
				type: "SYNC_TAB_GATE_STATE",
				tabId: 81,
				frameId: 42,
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "none",
				gateReasons: [],
				topFrameGate: {
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
				},
			});
		} finally {
			localStore.getProfile = origGetProfile;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("background updates top-frame elected gate state without syncing child frames and preserves undefined frameGate fallback", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		const sentTabMessages: Array<{
			tabId: number;
			msg: Record<string, unknown>;
			opts?: { frameId?: number };
		}> = [];
		const badgeUpdates: Array<{ tabId?: number; text: string }> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeUpdates.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			tabs: {
				sendMessage: async (
					tabId: number,
					msg: Record<string, unknown>,
					opts?: { frameId?: number },
				) => {
					sentTabMessages.push({ tabId, msg, opts });
					return { ok: true };
				},
			},
			runtime: {
				sendMessage: async () => ({ ok: true }),
			},
		};

		try {
			const { handleBackgroundMessage, ELECTED_FRAMES_KEY } = await import(
				"../../src/entrypoints/background"
			);

			// Case A: Top frame (frameId 0) is elected; SCAN_RESULT updates merged/top/frame gate without SYNC_TAB_GATE_STATE
			session.store[ELECTED_FRAMES_KEY] = {
				"91": {
					frameId: 0,
					url: "https://careers.acme.com/apply",
					company: "Acme",
					role: "Engineer",
					jobKey: "custom:1",
					atsPlatform: "custom",
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
					topFrameGate: {
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
					},
					frameGate: {
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
					},
					updatedAt: Date.now(),
				},
				// Case B: Child frame (frameId 55) is elected with frameGate undefined
				"92": {
					frameId: 55,
					url: "https://boards.greenhouse.io/embed/job_app",
					company: "Acme",
					role: "Engineer",
					jobKey: "greenhouse:2",
					atsPlatform: "greenhouse",
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
					updatedAt: Date.now(),
				},
			};

			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "SCAN_RESULT",
						summary: makeSummary({
							frameId: 0,
							hasCaptcha: true,
							hasLoginWall: false,
							gateSeverity: "blocking",
							gateReasons: ["recaptcha"],
						}),
					},
					{
						tab: { id: 91, url: "https://careers.acme.com/apply" } as chrome.tabs.Tab,
						frameId: 0,
					},
					() => resolve(),
				);
			});

			const electedTop = (
				session.store[ELECTED_FRAMES_KEY] as Record<
					string,
					{
						hasCaptcha: boolean;
						hasLoginWall: boolean;
						gateSeverity: string;
						gateReasons: string[];
						topFrameGate?: { hasCaptcha: boolean; gateReasons: string[] };
						frameGate?: { hasCaptcha: boolean; gateReasons: string[] };
					}
				>
			)["91"];
			expect(electedTop?.hasCaptcha).toBe(true);
			expect(electedTop?.hasLoginWall).toBe(false);
			expect(electedTop?.gateSeverity).toBe("blocking");
			expect(electedTop?.gateReasons).toEqual(["recaptcha"]);
			expect(electedTop?.topFrameGate).toMatchObject({
				hasCaptcha: true,
				gateReasons: ["recaptcha"],
			});
			expect(electedTop?.frameGate).toMatchObject({
				hasCaptcha: true,
				gateReasons: ["recaptcha"],
			});
			expect(sentTabMessages).toHaveLength(0);
			expect(badgeUpdates.some((b) => b.tabId === 91)).toBe(true);

			// Case B: Frame 0 pushes SCAN_RESULT while child frame 55 has undefined frameGate
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "SCAN_RESULT",
						summary: makeSummary({
							frameId: 0,
							fieldCount: 0,
							requiredCount: 0,
							hasCaptcha: false,
							hasLoginWall: true,
							gateSeverity: "blocking",
							gateReasons: ["login_wall"],
							fields: [],
						}),
					},
					{
						tab: { id: 92, url: "https://careers.acme.com/apply" } as chrome.tabs.Tab,
						frameId: 0,
					},
					() => resolve(),
				);
			});

			const electedChild = (
				session.store[ELECTED_FRAMES_KEY] as Record<
					string,
					{
						hasCaptcha: boolean;
						hasLoginWall: boolean;
						gateSeverity: string;
						gateReasons: string[];
						topFrameGate?: { hasLoginWall: boolean; gateReasons: string[] };
						frameGate?: unknown;
					}
				>
			)["92"];
			expect(electedChild?.hasCaptcha).toBe(false);
			expect(electedChild?.hasLoginWall).toBe(true);
			expect(electedChild?.gateSeverity).toBe("blocking");
			expect(electedChild?.gateReasons).toEqual(["login_wall"]);
			expect(electedChild?.topFrameGate).toMatchObject({
				hasLoginWall: true,
				gateReasons: ["login_wall"],
			});
			expect(electedChild?.frameGate).toBeUndefined();
			expect("frameGate" in (electedChild ?? {})).toBe(false);
			expect(sentTabMessages.at(-1)).toMatchObject({
				tabId: 92,
				opts: { frameId: 55 },
				msg: {
					type: "SYNC_TAB_GATE_STATE",
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "blocking",
					gateReasons: ["login_wall"],
				},
			});
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("background swallows runtime.sendMessage errors when Side Panel is closed during gate broadcast", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			tabs: {
				sendMessage: async () => ({ ok: true }),
			},
			runtime: {
				sendMessage: async () => {
					throw new Error("Could not establish connection. Receiving end does not exist.");
				},
			},
		};

		try {
			const { handleBackgroundMessage, ELECTED_FRAMES_KEY } = await import(
				"../../src/entrypoints/background"
			);

			session.store[ELECTED_FRAMES_KEY] = {
				"95": {
					frameId: 42,
					url: "https://boards.greenhouse.io/embed/job_app",
					company: "Acme",
					role: "Engineer",
					jobKey: "greenhouse:95",
					atsPlatform: "greenhouse",
					hasCaptcha: true,
					hasLoginWall: false,
					gateSeverity: "blocking",
					gateReasons: ["recaptcha"],
					topFrameGate: {
						hasCaptcha: true,
						hasLoginWall: false,
						gateSeverity: "blocking",
						gateReasons: ["recaptcha"],
					},
					frameGate: {
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
					},
					updatedAt: Date.now(),
				},
			};

			const ack = await new Promise<Record<string, unknown>>((resolve) => {
				handleBackgroundMessage(
					{
						type: "SCAN_RESULT",
						summary: makeSummary({
							frameId: 0,
							fieldCount: 0,
							requiredCount: 0,
							hasCaptcha: false,
							hasLoginWall: false,
							gateSeverity: "none",
							gateReasons: [],
							fields: [],
						}),
					},
					{
						tab: { id: 95, url: "https://careers.acme.com/apply" } as chrome.tabs.Tab,
						frameId: 0,
					},
					(response) => resolve((response ?? {}) as Record<string, unknown>),
				);
			});

			expect(ack.ok).toBe(true);
			const updated = (
				session.store[ELECTED_FRAMES_KEY] as Record<
					string,
					{ hasCaptcha: boolean; gateSeverity: string }
				>
			)["95"];
			expect(updated?.hasCaptcha).toBe(false);
			expect(updated?.gateSeverity).toBe("none");
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("scoreFrameSummary adds no +20 boost when a frame has only non-document file inputs", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		if (!prevChrome) {
			(globalThis as { chrome?: unknown }).chrome = { runtime: {} };
		}
		try {
			const { scoreFrameSummary } = await import("../../src/entrypoints/background");
			const baseFrame = makeSummary({
				frameId: 1,
				atsPlatform: "custom",
				fieldCount: 2,
				requiredCount: 0,
				hasFileInput: false,
				hasDocumentFileInput: false,
				hasAttachmentChip: false,
			});
			const photoOnlyFrame = makeSummary({
				frameId: 1,
				atsPlatform: "custom",
				fieldCount: 2,
				requiredCount: 0,
				hasFileInput: true,
				hasDocumentFileInput: false,
				hasAttachmentChip: false,
			});
			const documentFrame = makeSummary({
				frameId: 1,
				atsPlatform: "custom",
				fieldCount: 2,
				requiredCount: 0,
				hasFileInput: true,
				hasDocumentFileInput: true,
				hasAttachmentChip: false,
			});
			const chipFrame = makeSummary({
				frameId: 1,
				atsPlatform: "custom",
				fieldCount: 2,
				requiredCount: 0,
				hasFileInput: false,
				hasDocumentFileInput: false,
				hasAttachmentChip: true,
			});

			expect(scoreFrameSummary(photoOnlyFrame)).toBe(scoreFrameSummary(baseFrame));
			expect(scoreFrameSummary(documentFrame)).toBe(scoreFrameSummary(baseFrame) + 20);
			expect(scoreFrameSummary(chipFrame)).toBe(scoreFrameSummary(baseFrame) + 20);
		} finally {
			if (!prevChrome) {
				(globalThis as { chrome?: unknown }).chrome = prevChrome;
			}
		}
	});

	test("background promotes higher-scoring late child iframe over frame 0, merges top-frame gate and metadata, updates badge on FILL_COMPLETE, and routes fill-page and frameless FOCUS_FIELD to child", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		const sentTabMessages: Array<{
			tabId: number;
			msg: Record<string, unknown>;
			opts?: { frameId?: number };
		}> = [];
		const runtimeMessages: Array<Record<string, unknown>> = [];
		const badgeUpdates: Array<{ tabId?: number; text: string }> = [];

		const { localStore } = await import("../../src/core/storage");
		const { CandidateProfileSchema, ExtensionSettingsSchema } = await import(
			"../../src/core/schema"
		);
		const origGetProfile = localStore.getProfile;
		const origGetSettings = localStore.getSettings;
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					fullName: "Ada Lovelace",
					email: "ada@example.com",
					phone: "555-0100",
					country: "United States",
					location: "Austin, TX",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
				activeVariantId: "v1",
				variants: [
					{
						id: "v1",
						name: "Default",
						fileName: "ada-resume.pdf",
						mimeType: "application/pdf",
						sizeBytes: 1024,
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
						rawText: "Ada Lovelace Software Engineer",
						blobKey: "blob-v1",
						skills: ["TypeScript"],
					},
				],
			});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeUpdates.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async () => [{ frameId: 0 }],
			},
			tabs: {
				sendMessage: async (
					tabId: number,
					msg: Record<string, unknown>,
					opts?: { frameId?: number },
				) => {
					sentTabMessages.push({ tabId, msg, opts });
					if (msg.type === "SCAN_FRAME" && opts?.frameId === 0) {
						return {
							type: "SCAN_RESULT",
							summary: makeSummary({
								frameId: 0,
								url: "https://careers.acme.com/jobs/123",
								atsPlatform: "custom",
								company: "Acme Corp",
								role: "Staff Platform Engineer",
								jobKey: "acme:123",
								jobDescription: "Build distributed cloud infrastructure.",
								fieldCount: 0,
								requiredCount: 0,
								hasCaptcha: false,
								hasLoginWall: false,
								gateSeverity: "none",
								gateReasons: [],
								fields: [],
							}),
						};
					}
					return { ok: true };
				},
			},
			runtime: {
				getURL: (p: string) => `chrome-extension://test/${p}`,
				sendMessage: async (msg: Record<string, unknown>) => {
					runtimeMessages.push(msg);
					return { ok: true };
				},
			},
		};

		try {
			const { handleScanTab, handleBackgroundMessage, handleFillPageCommand, ELECTED_FRAMES_KEY } =
				await import("../../src/entrypoints/background");

			// 1. Initial scan elects frame 0 with zero fields and top-frame job metadata
			const initialScan = await handleScanTab({ type: "SCAN_FRAME", tabId: 77 });
			expect(initialScan.summary.frameId).toBe(0);
			expect(initialScan.summary.fieldCount).toBe(0);
			const initialElected = (
				session.store[ELECTED_FRAMES_KEY] as Record<
					string,
					{ frameId: number; fieldCount?: number; electionScore?: number }
				>
			)["77"];
			expect(initialElected?.frameId).toBe(0);
			expect(initialElected?.fieldCount).toBe(0);
			expect(initialElected?.electionScore).toBe(1);

			// 2. Late Greenhouse child iframe (frame 42) pushes SCAN_RESULT with generic titles
			const childField1 = makeSummary({ frameId: 42 }).fields[0];
			if (!childField1) throw new Error("Expected child field");
			const childField2 = {
				...childField1,
				fieldId: "f-42-2",
				name: "phone",
				id: "phone",
				label: "Phone",
				normalizedLabel: "phone",
				kind: "tel" as const,
				required: true,
				filled: false,
			};
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "SCAN_RESULT",
						summary: makeSummary({
							frameId: 0, // content script often reports 0 before ack
							url: "https://boards.greenhouse.io/embed/job_app?for=acme",
							atsPlatform: "greenhouse",
							company: "Greenhouse",
							role: "Application",
							jobKey: "",
							jobDescription: "",
							fieldCount: 2,
							requiredCount: 2,
							fields: [
								{ ...childField1, frameId: 0 },
								{ ...childField2, frameId: 0 },
							],
						}),
					},
					{
						tab: { id: 77, url: "https://careers.acme.com/jobs/123" } as chrome.tabs.Tab,
						frameId: 42,
					},
					() => resolve(),
				);
			});

			const promoted = (
				session.store[ELECTED_FRAMES_KEY] as Record<
					string,
					{
						frameId: number;
						company: string;
						role: string;
						jobKey: string;
						jobDescription?: string;
						fieldCount?: number;
					}
				>
			)["77"];
			expect(promoted?.frameId).toBe(42);
			expect(promoted?.company).toBe("Acme Corp");
			expect(promoted?.role).toBe("Staff Platform Engineer");
			expect(promoted?.jobKey).toBe("acme:123");
			expect(promoted?.jobDescription).toBe("Build distributed cloud infrastructure.");
			expect(promoted?.fieldCount).toBe(2);

			// SYNC_TAB_GATE_STATE synced to promoted child frame 42 and broadcast to Side Panel
			expect(
				sentTabMessages.some(
					(m) => m.tabId === 77 && m.opts?.frameId === 42 && m.msg.type === "SYNC_TAB_GATE_STATE",
				),
			).toBe(true);
			expect(
				runtimeMessages.some(
					(m) => m.type === "SYNC_TAB_GATE_STATE" && m.tabId === 77 && m.frameId === 42,
				),
			).toBe(true);
			expect(badgeUpdates.at(-1)).toEqual({ tabId: 77, text: "2" });

			// 3. Lower-scoring child iframe (frame 99, 0 fields custom) must NOT displace frame 42
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "SCAN_RESULT",
						summary: makeSummary({
							frameId: 99,
							atsPlatform: "custom",
							fieldCount: 0,
							requiredCount: 0,
							fields: [],
						}),
					},
					{
						tab: { id: 77, url: "https://careers.acme.com/jobs/123" } as chrome.tabs.Tab,
						frameId: 99,
					},
					() => resolve(),
				);
			});
			expect(
				(session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)["77"]?.frameId,
			).toBe(42);

			// 4. Promoted child iframe sends FILL_COMPLETE with 1 missing required + 1 review item -> badge = "2"
			badgeUpdates.length = 0;
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "FILL_COMPLETE",
						tabId: 77,
						frameId: 42,
						filledCount: 1,
						totalCount: 2,
						missingFields: [{ ...childField1, frameId: 42, required: true, filled: false }],
						outcomes: [
							{
								fieldId: "f-42-2",
								label: "Phone",
								status: "filled",
								source: "profile",
								needsReview: true,
							},
						],
						cancelled: false,
						hasCaptcha: false,
						hasLoginWall: false,
						blockedByGate: false,
						canUndo: true,
						undoableFieldCount: 1,
					},
					{
						tab: { id: 77, url: "https://careers.acme.com/jobs/123" } as chrome.tabs.Tab,
						frameId: 42,
					},
					() => resolve(),
				);
			});
			expect(badgeUpdates.at(-1)).toEqual({ tabId: 77, text: "2" });

			// 5. fill-page shortcut and frameless FOCUS_FIELD route to promoted child frame 42
			sentTabMessages.length = 0;
			const fillCmd = await handleFillPageCommand({
				id: 77,
				url: "https://careers.acme.com/jobs/123",
			} as chrome.tabs.Tab);
			expect(fillCmd.ok).toBe(true);
			expect(sentTabMessages.at(-1)).toMatchObject({
				tabId: 77,
				opts: { frameId: 42 },
				msg: { type: "FILL_FRAME", tabId: 77, frameId: 42 },
			});

			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "FOCUS_FIELD",
						tabId: 77,
						fieldId: "f-42-1",
						selector: "#email",
					},
					{ url: "chrome-extension://test/sidepanel.html" },
					() => resolve(),
				);
			});
			expect(sentTabMessages.at(-1)).toMatchObject({
				tabId: 77,
				opts: { frameId: 42 },
				msg: { type: "FOCUS_FIELD", tabId: 77, frameId: 42, fieldId: "f-42-1" },
			});
		} finally {
			localStore.getProfile = origGetProfile;
			localStore.getSettings = origGetSettings;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("mergePushedScanResult does not run local child promotion; applySyncedElectedFrame applies background-authoritative SYNC_ELECTED_FRAME", () => {
		const emptyTopFrame = makeSummary({
			frameId: 0,
			atsPlatform: "custom",
			company: "Stripe",
			role: "Staff Engineer",
			jobKey: "stripe:789",
			jobDescription: "Build payments APIs.",
			fieldCount: 0,
			requiredCount: 0,
			hasCaptcha: true,
			hasLoginWall: false,
			gateSeverity: "blocking",
			gateReasons: ["recaptcha"],
			fields: [],
		});

		const childPush = makeSummary({
			frameId: 0,
			atsPlatform: "greenhouse",
			company: "Greenhouse",
			role: "Application",
			jobKey: "",
			jobDescription: "",
			fieldCount: 1,
			requiredCount: 1,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
		});

		// Side panel must not promote child frames locally on raw SCAN_RESULT pushes.
		const merged = mergePushedScanResult({
			currentScan: emptyTopFrame,
			activeTabId: 10,
			incoming: childPush,
			senderTabId: 10,
			senderFrameId: 42,
		});
		expect(merged).toBeNull();

		// Background-authoritative SYNC_ELECTED_FRAME switches the active tab to frame 42.
		const syncMessage = SyncElectedFrameMessageSchema.parse({
			type: "SYNC_ELECTED_FRAME",
			tabId: 10,
			summary: {
				...childPush,
				frameId: 42,
				company: "Stripe",
				role: "Staff Engineer",
				jobKey: "stripe:789",
				jobDescription: "Build payments APIs.",
			},
			topFrameGate: {
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
			},
			canUndo: true,
			undoableFieldCount: 1,
		});
		const synced = applySyncedElectedFrame({
			activeTabId: 10,
			message: syncMessage,
		});
		expect(synced).not.toBeNull();
		expect(synced?.nextScan.frameId).toBe(42);
		expect(synced?.nextScan.fieldCount).toBe(1);
		expect(synced?.nextScan.fields[0]?.frameId).toBe(42);
		expect(synced?.nextScan.company).toBe("Stripe");
		expect(synced?.nextScan.role).toBe("Staff Engineer");
		expect(synced?.nextScan.jobKey).toBe("stripe:789");
		expect(synced?.nextScan.jobDescription).toBe("Build payments APIs.");
		expect(synced?.nextScan.hasCaptcha).toBe(true);
		expect(synced?.nextScan.gateSeverity).toBe("blocking");
		expect(synced?.nextScan.gateReasons).toEqual(["recaptcha"]);
		expect(synced?.topFrameGate?.hasCaptcha).toBe(true);

		// Inactive tab SYNC_ELECTED_FRAME is ignored.
		expect(
			applySyncedElectedFrame({
				activeTabId: 99,
				message: syncMessage,
			}),
		).toBeNull();
	});

	test("background promotes higher-scoring child iframe over non-empty frame 0, promotes second higher-scoring child iframe, and promotes/guards overlay FILL_COMPLETE", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		const runtimeMessages: Array<Record<string, unknown>> = [];
		const sentTabMessages: Array<{
			tabId: number;
			msg: Record<string, unknown>;
			opts?: { frameId?: number };
		}> = [];
		const badgeUpdates: Array<{ tabId?: number; text: string }> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeUpdates.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			runtime: {
				sendMessage: async (msg: Record<string, unknown>) => {
					runtimeMessages.push(msg);
					return { ok: true };
				},
			},
			tabs: {
				sendMessage: async (
					tabId: number,
					msg: Record<string, unknown>,
					opts?: { frameId?: number },
				) => {
					sentTabMessages.push({ tabId, msg, opts });
					return { ok: true };
				},
			},
		};

		try {
			const { handleBackgroundMessage, ELECTED_FRAMES_KEY } = await import(
				"../../src/entrypoints/background"
			);
			const dispatch = (msg: unknown, sender: chrome.runtime.MessageSender) =>
				new Promise<void>((resolve) => {
					handleBackgroundMessage(msg, sender, () => resolve());
				});

			const topSearchField = makeSummary({ frameId: 0 }).fields[0];
			if (!topSearchField) throw new Error("Expected top field");

			// 1. Frame 0 has 1 input (search bar), top-frame job metadata, and a blocking gate.
			await dispatch(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({
						frameId: 0,
						url: "https://careers.acme.com/jobs/900",
						atsPlatform: "custom",
						company: "Acme Corp",
						role: "Principal Engineer",
						jobKey: "acme:900",
						jobDescription: "Lead core platform architecture.",
						fieldCount: 1,
						requiredCount: 0,
						hasCaptcha: true,
						hasLoginWall: false,
						gateSeverity: "blocking",
						gateReasons: ["recaptcha"],
						fields: [{ ...topSearchField, fieldId: "f-0-search", required: false, filled: false }],
					}),
				},
				{
					tab: { id: 90, url: "https://careers.acme.com/jobs/900" } as chrome.tabs.Tab,
					frameId: 0,
				},
			);

			expect(
				(session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)["90"]?.frameId,
			).toBe(0);
			expect(
				runtimeMessages.some(
					(m) =>
						m.type === "SYNC_ELECTED_FRAME" &&
						m.tabId === 90 &&
						(m.summary as { frameId?: number })?.frameId === 0,
				),
			).toBe(true);

			// 2. Late child iframe 42 (marketing widget, 2 custom fields) outscores non-empty frame 0 -> promoted + SYNC_ELECTED_FRAME broadcast
			const child42Field1 = { ...topSearchField, fieldId: "f-42-1", frameId: 0, required: true };
			const child42Field2 = { ...topSearchField, fieldId: "f-42-2", frameId: 0, required: false };
			runtimeMessages.length = 0;
			badgeUpdates.length = 0;
			await dispatch(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({
						frameId: 0,
						url: "https://widget.example.com/embed",
						atsPlatform: "custom",
						company: "Job Application",
						role: "Application",
						jobKey: "",
						jobDescription: "",
						fieldCount: 2,
						requiredCount: 1,
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
						fields: [child42Field1, child42Field2],
					}),
				},
				{
					tab: { id: 90, url: "https://careers.acme.com/jobs/900" } as chrome.tabs.Tab,
					frameId: 42,
				},
			);

			expect(
				(session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)["90"]?.frameId,
			).toBe(42);
			expect(badgeUpdates.at(-1)).toEqual({ tabId: 90, text: "1" });
			const promoted42Broadcast = runtimeMessages.find(
				(m) =>
					m.type === "SYNC_ELECTED_FRAME" &&
					m.tabId === 90 &&
					(m.summary as { frameId?: number })?.frameId === 42,
			);
			expect(promoted42Broadcast).toBeDefined();
			expect(promoted42Broadcast?.summary).toMatchObject({
				frameId: 42,
				company: "Acme Corp",
				role: "Principal Engineer",
				jobKey: "acme:900",
				jobDescription: "Lead core platform architecture.",
				hasCaptcha: true,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
			});

			// 3. Second child iframe 77 (Greenhouse ATS, 3 required fields) outscores child 42 -> child-to-child promotion!
			const child77Fields = [
				{ ...topSearchField, fieldId: "f-77-1", frameId: 0, required: true, filled: false },
				{ ...topSearchField, fieldId: "f-77-2", frameId: 0, required: true, filled: false },
				{ ...topSearchField, fieldId: "f-77-3", frameId: 0, required: true, filled: false },
			];
			runtimeMessages.length = 0;
			badgeUpdates.length = 0;
			await dispatch(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({
						frameId: 0,
						url: "https://boards.greenhouse.io/embed/job_app?for=acme",
						atsPlatform: "greenhouse",
						company: "Greenhouse",
						role: "Job Application",
						jobKey: "",
						jobDescription: "",
						fieldCount: 3,
						requiredCount: 3,
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
						fields: child77Fields,
					}),
				},
				{
					tab: { id: 90, url: "https://careers.acme.com/jobs/900" } as chrome.tabs.Tab,
					frameId: 77,
				},
			);

			expect(
				(session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)["90"]?.frameId,
			).toBe(77);
			expect(badgeUpdates.at(-1)).toEqual({ tabId: 90, text: "3" });
			const promoted77Broadcast = runtimeMessages.find(
				(m) =>
					m.type === "SYNC_ELECTED_FRAME" &&
					m.tabId === 90 &&
					(m.summary as { frameId?: number })?.frameId === 77,
			);
			expect(promoted77Broadcast).toBeDefined();
			expect(promoted77Broadcast?.summary).toMatchObject({
				frameId: 77,
				company: "Acme Corp",
				role: "Principal Engineer",
				jobKey: "acme:900",
				jobDescription: "Lead core platform architecture.",
				hasCaptcha: true,
				gateSeverity: "blocking",
			});

			// 4. Cancelled and errored FILL_COMPLETE from non-elected child frame 88 MUST NOT promote or alter badge
			runtimeMessages.length = 0;
			badgeUpdates.length = 0;
			await dispatch(
				{
					type: "FILL_COMPLETE",
					tabId: 90,
					frameId: 88,
					filledCount: 0,
					totalCount: 2,
					missingFields: [],
					summary: makeSummary({ frameId: 0, fieldCount: 2, requiredCount: 2 }),
					cancelled: true,
					hasCaptcha: false,
					hasLoginWall: false,
					blockedByGate: false,
				},
				{
					tab: { id: 90, url: "https://careers.acme.com/jobs/900" } as chrome.tabs.Tab,
					frameId: 88,
				},
			);
			await dispatch(
				{
					type: "FILL_COMPLETE",
					tabId: 90,
					frameId: 88,
					filledCount: 0,
					totalCount: 2,
					missingFields: [],
					summary: makeSummary({ frameId: 0, fieldCount: 2, requiredCount: 2 }),
					cancelled: false,
					hasCaptcha: false,
					hasLoginWall: false,
					blockedByGate: false,
					error: "Iframe detached",
				},
				{
					tab: { id: 90, url: "https://careers.acme.com/jobs/900" } as chrome.tabs.Tab,
					frameId: 88,
				},
			);
			expect(
				(session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)["90"]?.frameId,
			).toBe(77);
			expect(badgeUpdates.length).toBe(0);
			expect(runtimeMessages.some((m) => m.type === "SYNC_ELECTED_FRAME")).toBe(false);

			// 5. Successful non-cancelled, non-errored overlay FILL_COMPLETE from non-elected child frame 88 promotes frame 88, preserves top-frame metadata/gate, updates badge, and broadcasts SYNC_ELECTED_FRAME
			const overlayMissingField = {
				...topSearchField,
				fieldId: "f-88-missing",
				frameId: 0,
				required: true,
				filled: false,
			};
			const overlayFilledField = {
				...topSearchField,
				fieldId: "f-88-filled",
				frameId: 0,
				required: true,
				filled: true,
			};
			await dispatch(
				{
					type: "FILL_COMPLETE",
					tabId: 90,
					fillRunId: "overlay-fill-88",
					frameId: 0,
					filledCount: 1,
					totalCount: 2,
					missingFields: [overlayMissingField],
					summary: makeSummary({
						frameId: 0,
						url: "https://jobs.ashbyhq.com/acme/embed",
						atsPlatform: "ashby",
						company: "Ashby",
						role: "Application",
						jobKey: "",
						jobDescription: "",
						fieldCount: 2,
						requiredCount: 2,
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
						fields: [overlayFilledField, overlayMissingField],
					}),
					cancelled: false,
					hasCaptcha: false,
					hasLoginWall: false,
					blockedByGate: false,
					canUndo: true,
					undoableFieldCount: 1,
				},
				{
					tab: { id: 90, url: "https://careers.acme.com/jobs/900" } as chrome.tabs.Tab,
					frameId: 88,
				},
			);

			expect(
				(session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)["90"]?.frameId,
			).toBe(88);
			expect(badgeUpdates.at(-1)).toEqual({ tabId: 90, text: "1" });
			const overlayBroadcast = runtimeMessages.find(
				(m) =>
					m.type === "SYNC_ELECTED_FRAME" &&
					m.tabId === 90 &&
					(m.summary as { frameId?: number })?.frameId === 88,
			);
			expect(overlayBroadcast).toBeDefined();
			expect(overlayBroadcast).toMatchObject({
				type: "SYNC_ELECTED_FRAME",
				tabId: 90,
				canUndo: true,
				undoableFieldCount: 1,
				topFrameGate: {
					hasCaptcha: true,
					hasLoginWall: false,
					gateSeverity: "blocking",
					gateReasons: ["recaptcha"],
				},
				summary: {
					frameId: 88,
					company: "Acme Corp",
					role: "Principal Engineer",
					jobKey: "acme:900",
					jobDescription: "Lead core platform architecture.",
					hasCaptcha: true,
					gateSeverity: "blocking",
				},
			});
			expect(
				sentTabMessages.some(
					(m) => m.tabId === 90 && m.opts?.frameId === 88 && m.msg.type === "SYNC_TAB_GATE_STATE",
				),
			).toBe(true);

			// 6. Closed side panel (chrome.runtime.sendMessage rejects) fails silently without breaking promotion
			const mockChrome = (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } })
				.chrome;
			if (mockChrome?.runtime) {
				mockChrome.runtime.sendMessage = async () => {
					throw new Error("Could not establish connection. Receiving end does not exist.");
				};
			}
			await dispatch(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({
						frameId: 0,
						url: "https://jobs.lever.co/acme/embed",
						atsPlatform: "lever",
						company: "Lever",
						role: "Application",
						fieldCount: 5,
						requiredCount: 5,
						fields: [
							{ ...topSearchField, fieldId: "f-99-1", frameId: 0, required: true, filled: false },
						],
					}),
				},
				{
					tab: { id: 90, url: "https://careers.acme.com/jobs/900" } as chrome.tabs.Tab,
					frameId: 99,
				},
			);
			expect(
				(session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)["90"]?.frameId,
			).toBe(99);
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("handleScanTab runs allFrames injection at most once per navigation on repeated zero-field scans and resets on navigation or tab removal", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		const allFramesInjectCalls: number[] = [];
		const scannedFrameIds: number[] = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async (injection: {
					target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
					files?: string[];
					func?: () => boolean;
				}) => {
					if (injection.files?.includes("content.js")) {
						if (injection.target.allFrames) {
							allFramesInjectCalls.push(injection.target.tabId);
						}
						return [];
					}
					return [{ frameId: 0 }];
				},
			},
			tabs: {
				sendMessage: async (
					_tabId: number,
					msg: Record<string, unknown>,
					opts?: { frameId?: number },
				) => {
					if (msg.type === "SCAN_FRAME") {
						if (typeof opts?.frameId === "number") {
							scannedFrameIds.push(opts.frameId);
						}
						return {
							type: "SCAN_RESULT",
							summary: makeSummary({
								frameId: 0,
								atsPlatform: "custom",
								company: "Zero Fields Co",
								role: "Landing Page",
								fieldCount: 0,
								requiredCount: 0,
								fields: [],
							}),
						};
					}
					return { ok: true };
				},
				get: async () => ({
					id: 185,
					url: "https://careers.zerofields.example.com/about",
					title: "About",
				}),
			},
			runtime: {
				sendMessage: async () => ({ ok: true }),
			},
		};

		try {
			const { handleScanTab, handleTabRemovedEvent, handleTabUpdatedEvent } = await import(
				"../../src/entrypoints/background"
			);

			// First zero-field scan performs one allFrames injection and one rescan.
			await handleScanTab({ type: "SCAN_FRAME", tabId: 185 });
			expect(allFramesInjectCalls).toEqual([185]);
			expect(scannedFrameIds).toEqual([0, 0]);

			// Second zero-field scan in the same navigation skips allFrames injection and rescans once.
			await handleScanTab({ type: "SCAN_FRAME", tabId: 185 });
			expect(allFramesInjectCalls).toEqual([185]);
			expect(scannedFrameIds).toEqual([0, 0, 0]);

			// Navigation clears the per-tab guard so the next zero-field scan can inject once again.
			await handleTabUpdatedEvent(
				185,
				{ status: "loading", url: "https://careers.zerofields.example.com/apply" },
				{ id: 185, url: "https://careers.zerofields.example.com/apply" } as chrome.tabs.Tab,
			);
			await handleScanTab({ type: "SCAN_FRAME", tabId: 185 });
			expect(allFramesInjectCalls).toEqual([185, 185]);

			// Tab removal also clears the per-tab guard.
			await handleTabRemovedEvent(185);
			await handleScanTab({ type: "SCAN_FRAME", tabId: 185 });
			expect(allFramesInjectCalls).toEqual([185, 185, 185]);
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	test("handleScanTab still allows allFrames injection after a zero-response scan when host permission is later granted", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const session = createMockSessionStorage();
		let permissionGranted = false;
		let contentInjected = false;
		let allFramesAttempts = 0;

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async (injection: {
					target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
					files?: string[];
					func?: () => boolean;
				}) => {
					if (injection.files?.includes("content.js")) {
						allFramesAttempts += 1;
						if (!permissionGranted) {
							throw new Error("Cannot access contents of the page");
						}
						contentInjected = true;
						return [];
					}
					return [{ frameId: 0 }];
				},
			},
			tabs: {
				sendMessage: async (_tabId: number, msg: Record<string, unknown>) => {
					if (msg.type === "SCAN_FRAME") {
						if (!contentInjected) {
							throw new Error("Receiving end does not exist.");
						}
						return {
							type: "SCAN_RESULT",
							summary: makeSummary({
								frameId: 0,
								atsPlatform: "custom",
								company: "Custom Corp",
								role: "Engineer",
								fieldCount: 2,
								requiredCount: 1,
							}),
						};
					}
					return { ok: true };
				},
				get: async () => ({
					id: 186,
					url: "https://jobs.customcorp.example.com/apply",
					title: "Apply",
				}),
			},
			runtime: {
				sendMessage: async () => ({ ok: true }),
			},
		};

		try {
			const { handleScanTab } = await import("../../src/entrypoints/background");

			// Scan 1 before permission: zero frames respond, executeScript throws.
			const first = await handleScanTab({ type: "SCAN_FRAME", tabId: 186 });
			expect(first.summary.fieldCount).toBe(0);
			expect(allFramesAttempts).toBe(1);

			// Scan 2 after permission is granted: still allows allFrames injection and succeeds.
			permissionGranted = true;
			const second = await handleScanTab({ type: "SCAN_FRAME", tabId: 186 });
			expect(allFramesAttempts).toBe(2);
			expect(second.summary.fieldCount).toBe(2);
			expect(second.summary.company).toBe("Custom Corp");
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});
});
