import { afterEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { FillCompleteMessage, PipoMessage } from "../../src/core/messaging/protocol";
import {
	CandidateProfileSchema,
	type DetectedField,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	FrameScanSummarySchema,
	HistoryStoreSchema,
	QueueStateSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import {
	BADGE_COORDINATOR_STATE_KEY,
	DEFAULT_ACTION_TITLE,
	QUEUE_REVIEW_BADGE_COLOR,
	TAB_ATTENTION_BADGE_COLOR,
	createBadgeCoordinator,
} from "../../src/entrypoints/badgeCoordinator";

function makeField(overrides: Partial<DetectedField> = {}): DetectedField {
	return DetectedFieldSchema.parse({
		fieldId: "f-42-1",
		frameId: 42,
		label: "Email",
		name: "email",
		id: "email",
		kind: "email",
		required: true,
		filled: false,
		selector: "#email",
		...overrides,
	});
}

function makeSummary(overrides: Partial<FrameScanSummary> = {}): FrameScanSummary {
	const frameId = overrides.frameId ?? 42;
	const fields = overrides.fields ?? [makeField({ frameId })];
	return FrameScanSummarySchema.parse({
		frameId,
		url: "https://boards.greenhouse.io/embed/job_app?for=acme",
		atsPlatform: "greenhouse",
		company: "Acme Corp",
		role: "Staff Engineer",
		jobKey: "greenhouse:acme/999",
		jobDescription: "Build reliable distributed systems.",
		fieldCount: fields.length,
		requiredCount: fields.filter((f) => f.required).length,
		hasFileInput: fields.some((f) => f.kind === "file"),
		hasCaptcha: false,
		hasLoginWall: false,
		gateReasons: [],
		fields,
		...overrides,
	});
}

function createMockSessionStorage() {
	const store: Record<string, unknown> = {};
	return {
		store,
		api: {
			get: async (keys?: string | string[] | Record<string, unknown> | null) => {
				if (typeof keys === "string") {
					return { [keys]: store[keys] };
				}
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

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("badgeCoordinator arbitration", () => {
	it("renders per-tab amber counts and global Tab Queue blue Q-prefixed counts with distinct tooltips without overwriting each other", async () => {
		const badgeTextCalls: Array<{ tabId?: number; text: string }> = [];
		const badgeColorCalls: Array<{ tabId?: number; color: string }> = [];
		const titleCalls: Array<{ tabId?: number; title: string }> = [];

		const coordinator = createBadgeCoordinator(() => ({
			setBadgeText: async (details) => {
				badgeTextCalls.push(details);
			},
			setBadgeBackgroundColor: async (details) => {
				badgeColorCalls.push(details);
			},
			setTitle: async (details) => {
				titleCalls.push(details);
			},
		}));

		// Tab 10 has 3 fields needing attention -> amber per-tab badge
		await coordinator.setTabAttentionCount(10, 3);
		expect(badgeTextCalls.at(-1)).toEqual({ tabId: 10, text: "3" });
		expect(badgeColorCalls.at(-1)).toEqual({ tabId: 10, color: TAB_ATTENTION_BADGE_COLOR });
		expect(titleCalls.at(-1)).toEqual({
			tabId: 10,
			title: "PipoApply — 3 fields need attention on this tab",
		});

		// Global Tab Queue has 2 tabs needing review -> blue Q2 global badge; Tab 10 is NOT overwritten
		const tab10CallsBeforeQueue = badgeTextCalls.filter((c) => c.tabId === 10).length;
		await coordinator.setQueueNeedsCheckCount(2);
		expect(badgeTextCalls.at(-1)).toEqual({ text: "Q2" });
		expect(badgeColorCalls.at(-1)).toEqual({ color: QUEUE_REVIEW_BADGE_COLOR });
		expect(titleCalls.at(-1)).toEqual({
			title: "PipoApply — 2 queued tabs need review",
		});
		expect(badgeTextCalls.filter((c) => c.tabId === 10).length).toBe(tab10CallsBeforeQueue);

		// When Tab 10's per-tab attention drops to 0 while queue has 2 -> Tab 10 falls back to Q2 blue
		await coordinator.setTabAttentionCount(10, 0);
		expect(badgeTextCalls.at(-1)).toEqual({ tabId: 10, text: "Q2" });
		expect(badgeColorCalls.at(-1)).toEqual({ tabId: 10, color: QUEUE_REVIEW_BADGE_COLOR });
		expect(titleCalls.at(-1)).toEqual({
			tabId: 10,
			title: "PipoApply — 2 queued tabs need review",
		});

		// When queue clears to 0 -> global badge AND cleared Tab 10 reset to "" and default title
		await coordinator.setQueueNeedsCheckCount(0);
		expect(badgeTextCalls).toContainEqual({ text: "" });
		expect(badgeTextCalls.at(-1)).toEqual({ tabId: 10, text: "" });
		expect(titleCalls.at(-1)).toEqual({ tabId: 10, title: DEFAULT_ACTION_TITLE });

		// Distinct colors verified
		expect(TAB_ATTENTION_BADGE_COLOR).not.toBe(QUEUE_REVIEW_BADGE_COLOR);
	});

	it("persists queue and tab counts in session storage across simulated MV3 service worker restarts", async () => {
		const session = createMockSessionStorage();
		const calls1: Array<{ tabId?: number; text: string }> = [];
		const coordinator1 = createBadgeCoordinator(
			() => ({
				setBadgeText: async (details) => {
					calls1.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			}),
			{ getSessionStorage: () => session.api },
		);

		await coordinator1.setQueueNeedsCheckCount(2);
		await coordinator1.setTabAttentionCount(10, 3);
		await coordinator1.setTabAttentionCount(11, 0);
		expect(session.store[BADGE_COORDINATOR_STATE_KEY]).toEqual({
			queueNeedsCheckCount: 2,
			tabAttentionCounts: { "10": 3, "11": 0 },
		});

		// Simulate MV3 service worker restart with a brand new coordinator instance against the same session store
		const calls2: Array<{ tabId?: number; text: string }> = [];
		const colorCalls2: Array<{ tabId?: number; color: string }> = [];
		const coordinator2 = createBadgeCoordinator(
			() => ({
				setBadgeText: async (details) => {
					calls2.push(details);
				},
				setBadgeBackgroundColor: async (details) => {
					colorCalls2.push(details);
				},
				setTitle: async () => {},
			}),
			{ getSessionStorage: () => session.api },
		);

		// Clearing Tab 10 after restart MUST hydrate queueNeedsCheckCount=2 and restore "Q2" instead of ""
		await coordinator2.setTabAttentionCount(10, 0);
		expect(calls2.at(-1)).toEqual({ tabId: 10, text: "Q2" });
		expect(colorCalls2.at(-1)).toEqual({ tabId: 10, color: QUEUE_REVIEW_BADGE_COLOR });

		// Updating queue count to 1 after restart MUST update ALL hydrated zero-attention tabs (10 and 11)
		calls2.length = 0;
		await coordinator2.setQueueNeedsCheckCount(1);
		expect(calls2).toContainEqual({ text: "Q1" });
		expect(calls2).toContainEqual({ tabId: 10, text: "Q1" });
		expect(calls2).toContainEqual({ tabId: 11, text: "Q1" });

		// Clearing tab 11 persists removal to session storage
		await coordinator2.clearTab(11);
		expect(session.store[BADGE_COORDINATOR_STATE_KEY]).toEqual({
			queueNeedsCheckCount: 1,
			tabAttentionCounts: { "10": 0 },
		});
	});

	it("hydrates queueNeedsCheckCount from localStore.getQueueState when session storage is empty", async () => {
		const session = createMockSessionStorage();
		const origGetQueueState = localStore.getQueueState;
		try {
			localStore.getQueueState = async () =>
				QueueStateSchema.parse({
					status: "running",
					items: [
						{
							id: "q1",
							url: "https://boards.greenhouse.io/a/jobs/1",
							status: "needs_user_check",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
						{
							id: "q2",
							url: "https://boards.greenhouse.io/a/jobs/2",
							status: "filled",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
						{
							id: "q3",
							url: "https://boards.greenhouse.io/a/jobs/3",
							status: "needs_user_check",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
					],
				});

			const badgeTextCalls: Array<{ tabId?: number; text: string }> = [];
			const badgeColorCalls: Array<{ tabId?: number; color: string }> = [];
			const coordinator = createBadgeCoordinator(
				() => ({
					setBadgeText: async (details) => {
						badgeTextCalls.push(details);
					},
					setBadgeBackgroundColor: async (details) => {
						badgeColorCalls.push(details);
					},
					setTitle: async () => {},
				}),
				{ getSessionStorage: () => session.api },
			);

			// First write is tab-scoped 0 -> must hydrate Q2 from localStore before writing tab badge
			await coordinator.setTabAttentionCount(55, 0);
			expect(badgeTextCalls.at(-1)).toEqual({ tabId: 55, text: "Q2" });
			expect(badgeColorCalls.at(-1)).toEqual({ tabId: 55, color: QUEUE_REVIEW_BADGE_COLOR });
			expect(coordinator.getState()).toEqual({
				queueNeedsCheckCount: 2,
				tabAttentionCounts: { 55: 0 },
			});
		} finally {
			localStore.getQueueState = origGetQueueState;
		}
	});

	it("serializes concurrent hydration and updates without losing state", async () => {
		const session = createMockSessionStorage();
		let hydrationReads = 0;
		const slowSessionApi = {
			get: async (keys: string | string[]) => {
				hydrationReads += 1;
				await new Promise((resolve) => setTimeout(resolve, 10));
				return session.api.get(keys);
			},
			set: async (items: Record<string, unknown>) => {
				await session.api.set(items);
			},
		};

		const badgeTextCalls: Array<{ tabId?: number; text: string }> = [];
		const coordinator = createBadgeCoordinator(
			() => ({
				setBadgeText: async (details) => {
					badgeTextCalls.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			}),
			{
				getSessionStorage: () => slowSessionApi,
				getQueueNeedsCheckCount: async () => 0,
			},
		);

		await Promise.all([
			coordinator.setQueueNeedsCheckCount(3),
			coordinator.setTabAttentionCount(70, 0),
			coordinator.setTabAttentionCount(71, 2),
		]);

		expect(hydrationReads).toBe(1);
		expect(coordinator.getState()).toEqual({
			queueNeedsCheckCount: 3,
			tabAttentionCounts: { 70: 0, 71: 2 },
		});
		expect(badgeTextCalls).toContainEqual({ tabId: 70, text: "Q3" });
		expect(badgeTextCalls).toContainEqual({ tabId: 71, text: "2" });
	});
});

describe("background push-based frame registry, lifecycle cleanup, FILL_COMPLETE guard, and dead-frame recovery", () => {
	const prevChrome = (globalThis as { chrome?: unknown }).chrome;
	const origGetProfile = localStore.getProfile;
	const origGetDictionary = localStore.getDictionary;
	const origSetDictionary = localStore.setDictionary;

	afterEach(() => {
		(globalThis as { chrome?: unknown }).chrome = prevChrome;
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.setDictionary = origSetDictionary;
	});

	it("discovers a registered ATS iframe on an unpermitted parent origin even when executeScript throws", async () => {
		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];
		const iframeSummary = makeSummary({
			frameId: 42,
			fields: [
				makeField({ fieldId: "f-42-1", frameId: 42, label: "Email", required: true }),
				makeField({ fieldId: "f-42-2", frameId: 42, label: "Phone", required: true }),
			],
		});

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeCalls.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async () => {
					throw new Error("Cannot access contents of url https://careers.unpermitted.example/");
				},
			},
			tabs: {
				sendMessage: async (_tabId: number, _msg: unknown, options?: { frameId?: number }) => {
					if (options?.frameId === 42) {
						return { type: "SCAN_RESULT", summary: iframeSummary };
					}
					throw new Error("Could not establish connection. Receiving end does not exist.");
				},
				get: async (tabId: number) => ({
					id: tabId,
					url: "https://careers.unpermitted.example/jobs/1",
					title: "Careers",
				}),
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};

		const { handleBackgroundMessage, handleScanTab, FRAME_REGISTRY_KEY } = await import(
			"../../src/entrypoints/background"
		);

		// 1. Content script in iframe 42 pushes initial SCAN_RESULT on load (with payload frameId: 0)
		const ack = await new Promise<{ ok?: boolean; frameId?: number }>((resolve) => {
			handleBackgroundMessage(
				{ type: "SCAN_RESULT", summary: { ...iframeSummary, frameId: 0 } },
				{
					tab: {
						id: 10,
						url: "https://careers.unpermitted.example/jobs/1",
					} as chrome.tabs.Tab,
					frameId: 42,
				},
				(res) => resolve(res as { ok?: boolean; frameId?: number }),
			);
		});

		// Background returns trusted sender.frameId in ack and records frame 42 in session registry
		expect(ack).toEqual({ ok: true, frameId: 42 });
		const registry = session.store[FRAME_REGISTRY_KEY] as Record<
			string,
			Record<string, { frameId: number }>
		>;
		expect(registry["10"]?.["42"]?.frameId).toBe(42);
		expect(badgeCalls.at(-1)).toEqual({ tabId: 10, text: "2" });

		// 2. handleScanTab discovers registered iframe 42 despite executeScript throwing
		const scanResult = await handleScanTab({ type: "SCAN_FRAME", tabId: 10 });
		expect(scanResult.summary.frameId).toBe(42);
		expect(scanResult.summary.atsPlatform).toBe("greenhouse");
		expect(scanResult.summary.fields).toHaveLength(2);
		expect(scanResult.summary.fields.every((f) => f.frameId === 42)).toBe(true);
	});

	it("clears both ELECTED_FRAMES_KEY and FRAME_REGISTRY_KEY on loading or non-hash URL change, while preserving them on hash-only anchor changes", async () => {
		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];
		const iframeSummary = makeSummary({ frameId: 42 });

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeCalls.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			tabs: {},
			alarms: {},
		};

		const {
			handleBackgroundMessage,
			handleTabUpdatedEvent,
			ELECTED_FRAMES_KEY,
			FRAME_REGISTRY_KEY,
		} = await import("../../src/entrypoints/background");

		// Seed tab 20 with elected iframe 42
		await new Promise<void>((resolve) => {
			handleBackgroundMessage(
				{ type: "SCAN_RESULT", summary: iframeSummary },
				{
					tab: { id: 20, url: "https://careers.acme.com/jobs/1" } as chrome.tabs.Tab,
					frameId: 42,
				},
				() => resolve(),
			);
		});

		expect((session.store[ELECTED_FRAMES_KEY] as Record<string, unknown>)["20"]).toBeDefined();
		expect((session.store[FRAME_REGISTRY_KEY] as Record<string, unknown>)["20"]).toBeDefined();

		// Hash-only anchor change on same document -> MUST preserve frame registry and elected frame
		await handleTabUpdatedEvent(20, { url: "https://careers.acme.com/jobs/1#apply-section" });
		expect((session.store[ELECTED_FRAMES_KEY] as Record<string, unknown>)["20"]).toBeDefined();
		expect((session.store[FRAME_REGISTRY_KEY] as Record<string, unknown>)["20"]).toBeDefined();

		// Non-hash URL navigation -> MUST delete both entries and clear badge
		await handleTabUpdatedEvent(20, { url: "https://boards.greenhouse.io/other/jobs/2" });
		expect((session.store[ELECTED_FRAMES_KEY] as Record<string, unknown>)["20"]).toBeUndefined();
		expect((session.store[FRAME_REGISTRY_KEY] as Record<string, unknown>)["20"]).toBeUndefined();
		expect(badgeCalls.at(-1)).toEqual({ tabId: 20, text: "" });

		// Re-seed and verify status: "loading" also clears both entries
		await new Promise<void>((resolve) => {
			handleBackgroundMessage(
				{ type: "SCAN_RESULT", summary: iframeSummary },
				{
					tab: { id: 20, url: "https://boards.greenhouse.io/other/jobs/2" } as chrome.tabs.Tab,
					frameId: 42,
				},
				() => resolve(),
			);
		});
		await handleTabUpdatedEvent(20, { status: "loading" });
		expect((session.store[ELECTED_FRAMES_KEY] as Record<string, unknown>)["20"]).toBeUndefined();
		expect((session.store[FRAME_REGISTRY_KEY] as Record<string, unknown>)["20"]).toBeUndefined();
	});

	it("preserves embedded iframe frame state and attention badge on hash-only URL changes after MV3 restart via persisted LAST_KNOWN_TAB_URLS_KEY", async () => {
		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeCalls.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			tabs: {},
			alarms: {},
		};

		const {
			handleTabUpdatedEvent,
			handleTabRemovedEvent,
			ELECTED_FRAMES_KEY,
			FRAME_REGISTRY_KEY,
			LAST_KNOWN_TAB_URLS_KEY,
		} = await import("../../src/entrypoints/background");

		// Simulate cold MV3 service worker restart: in-memory maps have never seen tab 88,
		// only chrome.storage.session holds the persisted elected iframe (frameId !== 0),
		// frame registry, and last known tab URL.
		session.store[ELECTED_FRAMES_KEY] = {
			"88": {
				frameId: 42,
				url: "https://boards.greenhouse.io/embed/job_app?for=acme",
				company: "Acme Corp",
				role: "Staff Engineer",
				jobKey: "greenhouse:acme/999",
				atsPlatform: "greenhouse",
				updatedAt: Date.now(),
			},
		};
		session.store[FRAME_REGISTRY_KEY] = {
			"88": {
				"42": {
					frameId: 42,
					url: "https://boards.greenhouse.io/embed/job_app?for=acme",
					atsPlatform: "greenhouse",
					updatedAt: Date.now(),
				},
			},
		};
		session.store[LAST_KNOWN_TAB_URLS_KEY] = {
			"88": "https://careers.acme.com/jobs/88",
		};

		// Hash-only URL change on host page with embedded ATS iframe -> MUST preserve state and badge
		await handleTabUpdatedEvent(88, { url: "https://careers.acme.com/jobs/88#apply-now" });
		expect((session.store[ELECTED_FRAMES_KEY] as Record<string, unknown>)["88"]).toBeDefined();
		expect((session.store[FRAME_REGISTRY_KEY] as Record<string, unknown>)["88"]).toBeDefined();
		expect(badgeCalls).toHaveLength(0);

		// Closing the tab cleans up LAST_KNOWN_TAB_URLS_KEY along with frame state
		await handleTabRemovedEvent(88);
		expect(
			(session.store[LAST_KNOWN_TAB_URLS_KEY] as Record<string, unknown>)["88"],
		).toBeUndefined();
		expect((session.store[ELECTED_FRAMES_KEY] as Record<string, unknown>)["88"]).toBeUndefined();
		expect((session.store[FRAME_REGISTRY_KEY] as Record<string, unknown>)["88"]).toBeUndefined();
	});

	it("guards FILL_COMPLETE badge updates against non-elected frames and allows unelected frame with fields to become elected when no election exists", async () => {
		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];
		const electedSummary = makeSummary({
			frameId: 42,
			fields: [
				makeField({ fieldId: "f-42-1", frameId: 42, required: true, filled: false }),
				makeField({ fieldId: "f-42-2", frameId: 42, required: true, filled: false }),
			],
		});

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async (details: { tabId?: number; text: string }) => {
					badgeCalls.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			tabs: {},
			alarms: {},
		};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.setDictionary = async () => {};

		const { handleBackgroundMessage, ELECTED_FRAMES_KEY } = await import(
			"../../src/entrypoints/background"
		);

		// Elect iframe 42 with 2 missing required fields (badge = "2")
		await new Promise<void>((resolve) => {
			handleBackgroundMessage(
				{ type: "SCAN_RESULT", summary: electedSummary },
				{ tab: { id: 30 } as chrome.tabs.Tab, frameId: 42 },
				() => resolve(),
			);
		});
		expect(badgeCalls.at(-1)).toEqual({ tabId: 30, text: "2" });

		// Non-elected frame 0 sends FILL_COMPLETE with 0 missing fields -> MUST NOT overwrite badge!
		const callsBeforeNonElected = badgeCalls.length;
		await new Promise<void>((resolve) => {
			handleBackgroundMessage(
				{
					type: "FILL_COMPLETE",
					frameId: 0,
					filledCount: 0,
					totalCount: 0,
					missingFields: [],
					summary: makeSummary({ frameId: 0, fields: [] }),
				},
				{ tab: { id: 30 } as chrome.tabs.Tab, frameId: 0 },
				() => resolve(),
			);
		});
		expect(badgeCalls.length).toBe(callsBeforeNonElected);

		// On Tab 31 with NO existing election, frame 55 sends FILL_COMPLETE with fields -> becomes elected and updates badge
		const tab31Summary = makeSummary({
			frameId: 55,
			fields: [makeField({ fieldId: "f-55-1", frameId: 55, required: true, filled: false })],
		});
		await new Promise<void>((resolve) => {
			handleBackgroundMessage(
				{
					type: "FILL_COMPLETE",
					frameId: 0,
					filledCount: 1,
					totalCount: 2,
					missingFields: tab31Summary.fields,
					summary: tab31Summary,
				},
				{ tab: { id: 31 } as chrome.tabs.Tab, frameId: 55 },
				() => resolve(),
			);
		});
		const elected31 = (session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)[
			"31"
		];
		expect(elected31?.frameId).toBe(55);
		expect(badgeCalls.at(-1)).toEqual({ tabId: 31, text: "1" });
	});

	it("recovers from dead frame targets on handleFillPageCommand by clearing stale election, re-scanning, and retrying once", async () => {
		const session = createMockSessionStorage();
		const fillTargets: number[] = [];
		const topFrameSummary = makeSummary({ frameId: 0, fields: [makeField({ frameId: 0 })] });

		session.store.pipoapply_elected_frames = {
			"40": {
				frameId: 42,
				url: "https://boards.greenhouse.io/embed/old",
				company: "Old",
				role: "Old",
				jobKey: "old",
				atsPlatform: "greenhouse",
				updatedAt: Date.now(),
			},
		};
		session.store.pipoapply_frame_registry = {
			"40": {
				"42": {
					frameId: 42,
					url: "https://boards.greenhouse.io/embed/old",
					atsPlatform: "greenhouse",
					updatedAt: Date.now(),
				},
			},
		};

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			scripting: {
				executeScript: async () => [{ frameId: 0, result: true }],
			},
			tabs: {
				sendMessage: async (
					_tabId: number,
					msg: { type: string },
					options?: { frameId?: number },
				) => {
					const fid = options?.frameId ?? 0;
					if (msg.type === "FILL_FRAME") {
						fillTargets.push(fid);
						if (fid === 42) {
							throw new Error("Could not establish connection. Receiving end does not exist.");
						}
						return { type: "FILL_COMPLETE", frameId: fid, filledCount: 1, totalCount: 1 };
					}
					if (msg.type === "SCAN_FRAME" && fid === 0) {
						return { type: "SCAN_RESULT", summary: topFrameSummary };
					}
					throw new Error("Frame gone");
				},
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});

		const { handleFillPageCommand, ELECTED_FRAMES_KEY } = await import(
			"../../src/entrypoints/background"
		);

		await handleFillPageCommand({ id: 40 } as chrome.tabs.Tab);

		// First attempted stale frame 42, recovered by re-scanning, and retried once on live frame 0
		expect(fillTargets).toEqual([42, 0]);
		const elected40 = (session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)[
			"40"
		];
		expect(elected40?.frameId).toBe(0);
	});
});

describe("SidePanelApp embedded ATS iframe discovery and frame-aware FILL_COMPLETE / CONFIRM_FIELD_REVIEW", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Event: globalThis.Event,
		CSS: globalThis.CSS,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		setHistory: localStore.setHistory,
		getSettings: localStore.getSettings,
	};

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container?.remove();
		await happyWindow?.close();
		Object.assign(localStore, originalLocalStore);
		Object.assign(globalThis, originalGlobals);
	});

	async function setupDomAndStore() {
		happyWindow = new Window({ url: "https://example.com/sidepanel.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Event: happyWindow.Event,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			IS_REACT_ACT_ENVIRONMENT: true,
		});

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "+1-555-0100",
				country: "United States",
			},
			workAuthorization: { authorizedInUS: true, requiresSponsorship: false },
		});
		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;
		container = document.createElement("div");
		document.body.appendChild(container);
	}

	it("displays embedded ATS iframe fields instead of the permission prompt on an unpermitted parent URL", async () => {
		await setupDomAndStore();

		const iframeField = makeField({
			fieldId: "f-42-1",
			frameId: 42,
			label: "Why do you want to join Acme?",
			kind: "textarea",
			required: true,
			filled: false,
		});
		const iframeSummary = makeSummary({
			frameId: 42,
			company: "Acme Corp",
			role: "Staff Engineer",
			fields: [iframeField],
		});

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [
					{ id: 10, url: "https://careers.unpermitted-company.com/roles/123", active: true },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: {
				contains: async () => false,
				request: async () => true,
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				id: "test-ext",
				onMessage: { addListener: () => {}, removeListener: () => {} },
				getURL: (p: string) => `chrome-extension://test/${p}`,
				sendMessage: async (msg: PipoMessage) => {
					if (msg.type === "SCAN_FRAME") {
						return { type: "SCAN_RESULT", tabId: 10, summary: iframeSummary };
					}
					return { ok: true };
				},
			},
		};

		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");
		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.textContent).not.toContain("Allow This Site & Scan");
		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).toContain("Why do you want to join Acme?");
	});

	it("preserves sender.frameId and merged top-frame metadata across overlay-triggered iframe FILL_COMPLETE and handleConfirmFieldReview", async () => {
		await setupDomAndStore();

		type Listener = (msg: PipoMessage, sender?: chrome.runtime.MessageSender) => void;
		const listeners = new Set<Listener>();
		const sentMessages: PipoMessage[] = [];

		const uncertainField = makeField({
			fieldId: "f-42-1",
			frameId: 42,
			label: "Work Authorization Details",
			kind: "text",
			required: true,
			filled: true,
			currentValue: "Authorized",
			needsReview: true,
			reviewStatus: "pending",
		});

		const initialScan = makeSummary({
			frameId: 42,
			company: "Acme Corp",
			role: "Staff Engineer",
			jobKey: "greenhouse:acme/999",
			fields: [uncertainField],
		});

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [
					{ id: 10, url: "https://boards.greenhouse.io/acme/jobs/999", active: true },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: { contains: async () => true },
			storage: { onChanged: { addListener: () => {}, removeListener: () => {} } },
			runtime: {
				id: "test-ext",
				onMessage: {
					addListener: (fn: Listener) => listeners.add(fn),
					removeListener: (fn: Listener) => listeners.delete(fn),
				},
				getURL: (p: string) => `chrome-extension://test/${p}`,
				sendMessage: async (msg: PipoMessage) => {
					sentMessages.push(msg);
					if (msg.type === "SCAN_FRAME") {
						return { type: "SCAN_RESULT", tabId: 10, summary: initialScan };
					}
					if (msg.type === "CONFIRM_FIELD_REVIEW") {
						// Iframe returns generic metadata and frameId: 0 in its raw summary
						return {
							ok: true,
							summary: makeSummary({
								frameId: 0,
								company: "Greenhouse",
								role: "Job Application",
								jobKey: "",
								fields: [
									{
										...uncertainField,
										frameId: 0,
										needsReview: false,
										reviewStatus: "confirmed",
									},
								],
							}),
						};
					}
					return { ok: true };
				},
			},
		};

		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");
		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		// 1. Overlay-triggered iframe FILL_COMPLETE with payload frameId: 0 and generic titles, but sender.frameId: 42
		const overlayFillComplete: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			tabId: 10,
			fillRunId: "overlay-run-1",
			frameId: 0,
			filledCount: 1,
			totalCount: 1,
			missingFields: [],
			summary: makeSummary({
				frameId: 0,
				company: "Greenhouse",
				role: "Job Application",
				jobKey: "",
				fields: [{ ...uncertainField, frameId: 0 }],
			}),
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
		};

		await act(async () => {
			for (const listener of listeners) {
				listener(overlayFillComplete, { tab: { id: 10 } as chrome.tabs.Tab, frameId: 42 });
			}
		});
		await flushMicrotasks();

		// Top-frame metadata preserved after FILL_COMPLETE
		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).toContain("Staff Engineer");

		// 2. Click Confirm on the uncertain field -> CONFIRM_FIELD_REVIEW MUST route to frameId 42 (not 0)
		const confirmBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Confirm",
		);
		expect(confirmBtn).toBeDefined();
		await act(async () => {
			confirmBtn?.click();
		});
		await flushMicrotasks();

		const confirmMsg = sentMessages.find((m) => m.type === "CONFIRM_FIELD_REVIEW");
		expect(confirmMsg).toBeDefined();
		if (confirmMsg?.type === "CONFIRM_FIELD_REVIEW") {
			expect(confirmMsg.frameId).toBe(42);
		}

		// Top-frame metadata STILL preserved after handleConfirmFieldReview
		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).toContain("Staff Engineer");
	});
});

describe("content.ts initial load SCAN_RESULT push and frameId ack sync", () => {
	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		CSS: globalThis.CSS,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		chrome: (globalThis as Record<string, unknown>).chrome,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		getDictionary: localStore.getDictionary,
		getSettings: localStore.getSettings,
	};

	afterEach(() => {
		Object.assign(localStore, originalLocalStore);
		Object.assign(globalThis, originalGlobals);
	});

	it("emits SCAN_RESULT on startup even when showOverlay is false so background sets the badge and returns sender frameId", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/embed/job_app?for=acme" });
		win.document.write(`
			<html><body>
				<form>
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		win.document.close();

		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];
		const sentMessages: PipoMessage[] = [];

		Object.assign(globalThis, {
			window: win,
			document: win.document,
			HTMLElement: win.HTMLElement,
			HTMLInputElement: win.HTMLInputElement,
			HTMLTextAreaElement: win.HTMLTextAreaElement,
			HTMLSelectElement: win.HTMLSelectElement,
			Node: win.Node,
			Event: win.Event,
			CSS: win.CSS ?? { escape: (v: string) => v },
			CSSStyleSheet: win.CSSStyleSheet,
			chrome: {
				storage: {
					session: session.api,
					onChanged: { addListener: () => {} },
				},
				action: {
					setBadgeText: async (details: { tabId?: number; text: string }) => {
						badgeCalls.push(details);
					},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				runtime: {
					id: "test-ext",
					onMessage: { addListener: () => {} },
					sendMessage: async (msg: PipoMessage) => {
						sentMessages.push(msg);
						const { handleBackgroundMessage } = await import("../../src/entrypoints/background");
						return new Promise((resolve) => {
							handleBackgroundMessage(
								msg,
								{
									tab: {
										id: 88,
										url: "https://careers.company.example/jobs/1",
									} as chrome.tabs.Tab,
									frameId: 42,
								},
								resolve,
							);
						});
					},
				},
				sidePanel: { setPanelBehavior: async () => {} },
				tabs: {},
				alarms: {},
			},
		});

		localStore.getProfile = async () => CandidateProfileSchema.parse({});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getSettings = async () =>
			ExtensionSettingsSchema.parse({ showOverlay: false, autoLogOnFill: false });

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Wait for async startup scan push + background handler to complete
		await new Promise((resolve) => setTimeout(resolve, 25));

		const initialScan = sentMessages.find((m) => m.type === "SCAN_RESULT");
		expect(initialScan).toBeDefined();
		if (initialScan?.type === "SCAN_RESULT") {
			expect(initialScan.summary.fields.length).toBeGreaterThan(0);
		}
		// Background set the toolbar badge for tab 88 even though overlay is disabled and Side Panel is closed
		expect(badgeCalls.at(-1)).toEqual({ tabId: 88, text: "1" });

		await win.close();
	});
});
