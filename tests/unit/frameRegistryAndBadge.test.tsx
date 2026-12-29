import { afterEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { FIELD_HIGHLIGHT_ATTR } from "../../src/core/engine";
import type {
	FillCompleteMessage,
	PipoMessage,
	ScanResultMessage,
} from "../../src/core/messaging/protocol";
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
import { OVERLAY_HOST_ID } from "../../src/entrypoints/contentOverlay";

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
		// Untracked tab set to 0 stays sparse and does not insert a zero-count entry
		await coordinator1.setTabAttentionCount(12, 0);
		// Previously tracked tab dropping from positive count to 0 retains its fallback entry
		await coordinator1.setTabAttentionCount(11, 1);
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

			// Untracked tab set to 0 hydrates queueNeedsCheckCount=2 from localStore without storing { 55: 0 } or calling chrome.action
			await coordinator.setTabAttentionCount(55, 0);
			expect(badgeTextCalls).toHaveLength(0);
			expect(badgeColorCalls).toHaveLength(0);
			expect(coordinator.getState()).toEqual({
				queueNeedsCheckCount: 2,
				tabAttentionCounts: {},
			});

			// Once tracked with a positive attention count, dropping to 0 falls back to hydrated Q2
			await coordinator.setTabAttentionCount(55, 1);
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
			tabAttentionCounts: { 71: 2 },
		});
		expect(badgeTextCalls).toContainEqual({ text: "Q3" });
		expect(badgeTextCalls).not.toContainEqual({ tabId: 70, text: "Q3" });
		expect(badgeTextCalls).toContainEqual({ tabId: 71, text: "2" });
	});

	it("eagerly hydrates global Q{N} badge and tooltip from localStore.getQueueState on startup via hydrateQueueBadge", async () => {
		const session = createMockSessionStorage();
		const origGetQueueState = localStore.getQueueState;
		try {
			localStore.getQueueState = async () =>
				QueueStateSchema.parse({
					status: "paused",
					items: [
						{
							id: "q-startup-1",
							url: "https://boards.greenhouse.io/a/jobs/101",
							status: "needs_user_check",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
						{
							id: "q-startup-2",
							url: "https://boards.greenhouse.io/a/jobs/102",
							status: "needs_user_check",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
						{
							id: "q-startup-3",
							url: "https://boards.greenhouse.io/a/jobs/103",
							status: "submitted",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
					],
				});

			const badgeTextCalls: Array<{ tabId?: number; text: string }> = [];
			const badgeColorCalls: Array<{ tabId?: number; color: string }> = [];
			const titleCalls: Array<{ tabId?: number; title: string }> = [];

			const coordinator = createBadgeCoordinator(
				() => ({
					setBadgeText: async (details) => {
						badgeTextCalls.push(details);
					},
					setBadgeBackgroundColor: async (details) => {
						badgeColorCalls.push(details);
					},
					setTitle: async (details) => {
						titleCalls.push(details);
					},
				}),
				{ getSessionStorage: () => session.api },
			);

			await coordinator.hydrateQueueBadge();

			expect(badgeTextCalls).toEqual([{ text: "Q2" }]);
			expect(badgeColorCalls).toEqual([{ color: QUEUE_REVIEW_BADGE_COLOR }]);
			expect(titleCalls).toEqual([{ title: "PipoApply — 2 queued tabs need review" }]);
			expect(session.store[BADGE_COORDINATOR_STATE_KEY]).toEqual({
				queueNeedsCheckCount: 2,
				tabAttentionCounts: {},
			});
			expect(coordinator.getState()).toEqual({
				queueNeedsCheckCount: 2,
				tabAttentionCounts: {},
			});
		} finally {
			localStore.getQueueState = origGetQueueState;
		}
	});

	it("hydrates from existing session storage on hydrateQueueBadge and clears badge when queue count is 0", async () => {
		const session = createMockSessionStorage();
		session.store[BADGE_COORDINATOR_STATE_KEY] = {
			queueNeedsCheckCount: 0,
			tabAttentionCounts: { "9": 0 },
		};

		const badgeTextCalls: Array<{ tabId?: number; text: string }> = [];
		const titleCalls: Array<{ tabId?: number; title: string }> = [];
		const coordinator = createBadgeCoordinator(
			() => ({
				setBadgeText: async (details) => {
					badgeTextCalls.push(details);
				},
				setBadgeBackgroundColor: async () => {},
				setTitle: async (details) => {
					titleCalls.push(details);
				},
			}),
			{
				getSessionStorage: () => session.api,
				getQueueNeedsCheckCount: async () => 99,
			},
		);

		await coordinator.hydrateQueueBadge();

		expect(badgeTextCalls).toContainEqual({ text: "" });
		expect(badgeTextCalls).toContainEqual({ tabId: 9, text: "" });
		expect(titleCalls).toContainEqual({ title: DEFAULT_ACTION_TITLE });
		expect(coordinator.getState()).toEqual({
			queueNeedsCheckCount: 0,
			tabAttentionCounts: { 9: 0 },
		});
	});

	it("keeps tabAttentionCounts sparse for untracked tabs and scales setQueueNeedsCheckCount in O(1) across T navigated non-job tabs", async () => {
		for (const tabCount of [10, 25, 50, 100]) {
			const session = createMockSessionStorage();
			let sessionSetCalls = 0;
			const instrumentedSession = {
				get: (keys: string | string[]) => session.api.get(keys),
				set: async (items: Record<string, unknown>) => {
					sessionSetCalls += 1;
					await session.api.set(items);
				},
			};

			let totalActionCalls = 0;
			const coordinator = createBadgeCoordinator(
				() => ({
					setBadgeText: async () => {
						totalActionCalls += 1;
					},
					setBadgeBackgroundColor: async () => {
						totalActionCalls += 1;
					},
					setTitle: async () => {
						totalActionCalls += 1;
					},
				}),
				{
					getSessionStorage: () => instrumentedSession,
					getQueueNeedsCheckCount: async () => 0,
				},
			);

			for (let tabId = 1; tabId <= tabCount; tabId += 1) {
				await coordinator.setTabAttentionCount(tabId, 0);
			}

			const zeroEntries = Object.values(coordinator.getState().tabAttentionCounts).filter(
				(count) => count === 0,
			).length;
			expect(zeroEntries).toBe(0);
			expect(sessionSetCalls).toBe(0);
			expect(totalActionCalls).toBe(0);

			await coordinator.setQueueNeedsCheckCount(1);
			expect(totalActionCalls).toBe(3);
			expect(
				Object.values(coordinator.getState().tabAttentionCounts).filter((count) => count === 0),
			).toHaveLength(0);
		}
	});

	it("resets cached state and re-hydrates when the session storage reference changes", async () => {
		const session1 = createMockSessionStorage();
		let activeSession: ReturnType<typeof createMockSessionStorage>["api"] | undefined =
			session1.api;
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
				getSessionStorage: () => activeSession,
				getQueueNeedsCheckCount: async () => 0,
			},
		);

		await coordinator.setQueueNeedsCheckCount(1);
		await coordinator.setTabAttentionCount(77, 2);
		expect(coordinator.getState()).toEqual({
			queueNeedsCheckCount: 1,
			tabAttentionCounts: { 77: 2 },
		});

		// Simulate switching to an environment without session storage (e.g. another test's chrome mock)
		activeSession = undefined;
		badgeTextCalls.length = 0;

		await coordinator.setTabAttentionCount(77, 3);
		await coordinator.setTabAttentionCount(77, 0);
		expect(badgeTextCalls).toEqual([
			{ tabId: 77, text: "3" },
			{ tabId: 77, text: "" },
		]);
		expect(coordinator.getState()).toEqual({
			queueNeedsCheckCount: 0,
			tabAttentionCounts: { 77: 0 },
		});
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

	it("minimizes storage, badge, and message churn on warm non-job navigations and skips unchanged URL writes", async () => {
		const session = createMockSessionStorage();
		const localStoreData: Record<string, unknown> = {};
		let sessionGetCalls = 0;
		let sessionSetCalls = 0;
		let localGetCalls = 0;
		let actionCalls = 0;
		const sentMessages: Array<{ tabId: number; message: unknown; frameId?: number }> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: {
				session: {
					get: async (keys?: string | string[] | Record<string, unknown> | null) => {
						sessionGetCalls += 1;
						return session.api.get(keys);
					},
					set: async (items: Record<string, unknown>) => {
						sessionSetCalls += 1;
						await session.api.set(items);
					},
				},
				local: {
					get: async (keys?: string | string[] | Record<string, unknown> | null) => {
						localGetCalls += 1;
						if (typeof keys === "string") {
							return { [keys]: localStoreData[keys] };
						}
						return { ...localStoreData };
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(localStoreData, items);
					},
					clear: async () => {
						for (const key of Object.keys(localStoreData)) {
							delete localStoreData[key];
						}
					},
				},
			},
			action: {
				setBadgeText: async () => {
					actionCalls += 1;
				},
				setBadgeBackgroundColor: async () => {
					actionCalls += 1;
				},
				setTitle: async () => {
					actionCalls += 1;
				},
			},
			tabs: {
				sendMessage: async (tabId: number, message: unknown, options?: { frameId?: number }) => {
					sentMessages.push({ tabId, message, frameId: options?.frameId });
					return { ok: true };
				},
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};

		const { handleTabUpdatedEvent, TAB_CATEGORY_OVERRIDES_KEY } = await import(
			"../../src/entrypoints/background"
		);

		// Cold navigation warms badgeCoordinator hydration and queueOrchestrator openingTabIds cache
		await handleTabUpdatedEvent(
			501,
			{ status: "loading", url: "https://news.example.com/article-1" },
			{ id: 501, url: "https://news.example.com/article-1" } as chrome.tabs.Tab,
		);
		await handleTabUpdatedEvent(501, { status: "complete" }, {
			id: 501,
			url: "https://news.example.com/article-1",
		} as chrome.tabs.Tab);

		// Scenario 1B: Warm non-job navigation to a new URL (loading + complete)
		sessionGetCalls = 0;
		sessionSetCalls = 0;
		localGetCalls = 0;
		actionCalls = 0;
		sentMessages.length = 0;

		await handleTabUpdatedEvent(
			501,
			{ status: "loading", url: "https://news.example.com/article-2" },
			{ id: 501, url: "https://news.example.com/article-2" } as chrome.tabs.Tab,
		);
		await handleTabUpdatedEvent(501, { status: "complete" }, {
			id: 501,
			url: "https://news.example.com/article-2",
		} as chrome.tabs.Tab);

		expect(sessionGetCalls).toBeLessThanOrEqual(1);
		expect(sessionSetCalls).toBeLessThanOrEqual(1);
		expect(localGetCalls).toBe(0);
		expect(actionCalls).toBe(0);
		expect(sentMessages).toHaveLength(0);

		// Reloading the exact same URL skips LAST_KNOWN_TAB_URLS_KEY write completely (0 session sets)
		sessionGetCalls = 0;
		sessionSetCalls = 0;
		localGetCalls = 0;
		actionCalls = 0;
		sentMessages.length = 0;

		await handleTabUpdatedEvent(
			501,
			{ status: "loading", url: "https://news.example.com/article-2" },
			{ id: 501, url: "https://news.example.com/article-2" } as chrome.tabs.Tab,
		);
		await handleTabUpdatedEvent(501, { status: "complete" }, {
			id: 501,
			url: "https://news.example.com/article-2",
		} as chrome.tabs.Tab);

		expect(sessionGetCalls).toBe(1);
		expect(sessionSetCalls).toBe(0);
		expect(localGetCalls).toBe(0);
		expect(actionCalls).toBe(0);
		expect(sentMessages).toHaveLength(0);

		// When an override actually exists, navigating to a different canonical URL clears and broadcasts SYNC_TAB_CATEGORY_OVERRIDES
		session.store[TAB_CATEGORY_OVERRIDES_KEY] = {
			"501": {
				canonicalUrl: "https://news.example.com/article-2",
				overrides: { documents: false },
				updatedAt: Date.now(),
			},
		};
		sentMessages.length = 0;

		await handleTabUpdatedEvent(
			501,
			{ status: "loading", url: "https://news.example.com/article-3" },
			{ id: 501, url: "https://news.example.com/article-3" } as chrome.tabs.Tab,
		);

		expect(
			(session.store[TAB_CATEGORY_OVERRIDES_KEY] as Record<string, unknown>)["501"],
		).toBeUndefined();
		expect(
			sentMessages.some(
				(entry) =>
					entry.tabId === 501 &&
					(entry.message as { type?: string }).type === "SYNC_TAB_CATEGORY_OVERRIDES" &&
					(entry.message as { overrides?: unknown }).overrides === null,
			),
		).toBe(true);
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

	it("reconciles needs_user_check -> filled before updating tab badge (no stale Q1 flash) and guards non-elected iframes and top-frame gates", async () => {
		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];
		const origGetQueueState = localStore.getQueueState;
		const origSetQueueState = localStore.setQueueState;

		let persistedQueue = QueueStateSchema.parse({
			status: "completed",
			items: [
				{
					id: "q-100",
					url: "https://boards.greenhouse.io/acme/jobs/100",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/100",
					tabId: 100,
					status: "needs_user_check",
					reason: "Missing required fields (1): Email",
					needsUserCheckKind: "attention",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		try {
			(globalThis as { chrome?: unknown }).chrome = {
				storage: { session: session.api },
				action: {
					setBadgeText: async (details: { tabId?: number; text: string }) => {
						badgeCalls.push(details);
					},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				runtime: {
					sendMessage: async () => ({ ok: true }),
				},
				sidePanel: { setPanelBehavior: async () => {} },
				tabs: {
					sendMessage: async () => ({ ok: true }),
				},
				alarms: {
					create: async () => {},
					clear: async () => true,
				},
			};
			localStore.getQueueState = async () => persistedQueue;
			localStore.setQueueState = async (next) => {
				persistedQueue = next;
			};
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.setDictionary = async () => {};

			const { handleBackgroundMessage, ELECTED_FRAMES_KEY } = await import(
				"../../src/entrypoints/background"
			);

			const sendMsg = (msg: PipoMessage, sender: chrome.runtime.MessageSender) =>
				new Promise<void>((resolve) => {
					handleBackgroundMessage(msg, sender, () => resolve());
				});

			// Seed elected child iframe (frameId 42) with 1 missing required field and an active top-frame CAPTCHA
			const unresolvedField = makeField({
				fieldId: "f-100-1",
				frameId: 42,
				required: true,
				filled: false,
			});
			await sendMsg(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({ frameId: 42, fields: [unresolvedField] }),
				},
				{ tab: { id: 100 } as chrome.tabs.Tab, frameId: 42 },
			);
			await sendMsg(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({
						frameId: 0,
						fields: [],
						fieldCount: 0,
						hasCaptcha: true,
						gateSeverity: "blocking",
						gateReasons: ["reCAPTCHA"],
					}),
				},
				{ tab: { id: 100 } as chrome.tabs.Tab, frameId: 0 },
			);

			const cleanField = makeField({
				fieldId: "f-100-1",
				frameId: 42,
				required: true,
				filled: true,
			});

			// 1. Non-elected auxiliary iframe (frameId 99) sends clean scan -> must NOT clear needs_user_check
			await sendMsg(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({ frameId: 99, fields: [{ ...cleanField, frameId: 99 }] }),
				},
				{ tab: { id: 100 } as chrome.tabs.Tab, frameId: 99 },
			);
			expect(persistedQueue.items[0]?.status).toBe("needs_user_check");

			// 2. Elected child iframe sends clean scan while top-frame CAPTCHA is still active -> stays needs_user_check
			await sendMsg(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({ frameId: 42, fields: [cleanField] }),
				},
				{ tab: { id: 100 } as chrome.tabs.Tab, frameId: 42 },
			);
			expect(persistedQueue.items[0]?.status).toBe("needs_user_check");

			// 3. Top-frame CAPTCHA clears, then elected child iframe sends clean scan ->
			//    queue reconciles to filled BEFORE updateTabAttentionBadge(100, 0), so NO "Q1" flash on tab 100!
			await sendMsg(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({ frameId: 0, fields: [], fieldCount: 0, hasCaptcha: false }),
				},
				{ tab: { id: 100 } as chrome.tabs.Tab, frameId: 0 },
			);
			// Restore per-tab attention badge to "1" right before final resolution scan
			await sendMsg(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({ frameId: 42, fields: [unresolvedField] }),
				},
				{ tab: { id: 100 } as chrome.tabs.Tab, frameId: 42 },
			);
			expect(
				(session.store[ELECTED_FRAMES_KEY] as Record<string, { hasCaptcha: boolean }>)["100"]
					?.hasCaptcha,
			).toBe(false);

			badgeCalls.length = 0;
			await sendMsg(
				{
					type: "SCAN_RESULT",
					summary: makeSummary({ frameId: 42, fields: [cleanField] }),
				},
				{ tab: { id: 100 } as chrome.tabs.Tab, frameId: 42 },
			);

			expect(persistedQueue.items[0]?.status).toBe("filled");
			expect(persistedQueue.items[0]?.reason).toBe("");
			const tab100Calls = badgeCalls.filter((call) => call.tabId === 100);
			expect(tab100Calls.some((call) => call.text === "Q1")).toBe(false);
			expect(tab100Calls.at(-1)).toEqual({ tabId: 100, text: "" });
			expect(badgeCalls).toContainEqual({ text: "" });
		} finally {
			localStore.getQueueState = origGetQueueState;
			localStore.setQueueState = origSetQueueState;
		}
	});

	it("transitions a filled queued tab back to needs_user_check on Step 2 FILL_COMPLETE and top-frame gate updates", async () => {
		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];
		const origGetQueueState = localStore.getQueueState;
		const origSetQueueState = localStore.setQueueState;

		let persistedQueue = QueueStateSchema.parse({
			status: "completed",
			items: [
				{
					id: "q-200",
					url: "https://boards.greenhouse.io/acme/jobs/200",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/200",
					tabId: 200,
					status: "filled",
					reason: "",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		try {
			(globalThis as { chrome?: unknown }).chrome = {
				storage: { session: session.api },
				action: {
					setBadgeText: async (details: { tabId?: number; text: string }) => {
						badgeCalls.push(details);
					},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				runtime: {
					sendMessage: async () => ({ ok: true }),
				},
				sidePanel: { setPanelBehavior: async () => {} },
				tabs: {
					sendMessage: async () => ({ ok: true }),
				},
				alarms: {
					create: async () => {},
					clear: async () => true,
				},
			};
			localStore.getQueueState = async () => persistedQueue;
			localStore.setQueueState = async (next) => {
				persistedQueue = next;
			};
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.setDictionary = async () => {};

			const { handleBackgroundMessage } = await import("../../src/entrypoints/background");
			const sendMsg = (msg: PipoMessage, sender: chrome.runtime.MessageSender) =>
				new Promise<void>((resolve) => {
					handleBackgroundMessage(msg, sender, () => resolve());
				});

			const step2Missing = makeField({
				fieldId: "f-200-missing",
				frameId: 0,
				label: "Work Authorization",
				required: true,
				filled: false,
			});
			const step2Uncertain = makeField({
				fieldId: "f-200-uncertain",
				frameId: 0,
				label: "Desired Salary",
				required: false,
				filled: true,
				needsReview: true,
				reviewStatus: "pending",
			});

			badgeCalls.length = 0;
			await sendMsg(
				{
					type: "FILL_COMPLETE",
					tabId: 200,
					frameId: 0,
					fillRunId: "bg-step-2",
					filledCount: 1,
					totalCount: 2,
					hasCaptcha: false,
					hasLoginWall: false,
					cancelled: false,
					blockedByGate: false,
					missingFields: [step2Missing],
					summary: makeSummary({ frameId: 0, fields: [step2Missing, step2Uncertain] }),
				},
				{ tab: { id: 200 } as chrome.tabs.Tab, frameId: 0 },
			);

			expect(persistedQueue.items[0]?.status).toBe("needs_user_check");
			expect(persistedQueue.items[0]?.reason).toContain(
				"Missing required fields (1): Work Authorization",
			);
			expect(persistedQueue.items[0]?.reason).toContain("Needs review (1): Desired Salary");
			expect(badgeCalls).toContainEqual({ text: "Q1" });
			expect(badgeCalls.filter((call) => call.tabId === 200).at(-1)).toEqual({
				tabId: 200,
				text: "2",
			});
		} finally {
			localStore.getQueueState = origGetQueueState;
			localStore.setQueueState = origSetQueueState;
		}
	});

	it("passes frame election and merged-gate context on FILL_COMPLETE so non-elected frames cannot flip queue status while top-frame blocking gates are enforced", async () => {
		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];
		const sentTabMessages: Array<{ tabId: number; message: unknown; options?: unknown }> = [];
		const origGetQueueState = localStore.getQueueState;
		const origSetQueueState = localStore.setQueueState;

		let persistedQueue = QueueStateSchema.parse({
			status: "completed",
			items: [
				{
					id: "q-205",
					url: "https://careers.acme.com/jobs/205",
					canonicalUrl: "https://careers.acme.com/jobs/205",
					tabId: 205,
					status: "filling",
					reason: "",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		try {
			(globalThis as { chrome?: unknown }).chrome = {
				storage: { session: session.api },
				action: {
					setBadgeText: async (details: { tabId?: number; text: string }) => {
						badgeCalls.push(details);
					},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				runtime: {
					sendMessage: async () => ({ ok: true }),
				},
				sidePanel: { setPanelBehavior: async () => {} },
				tabs: {
					sendMessage: async (tabId: number, message: unknown, options?: unknown) => {
						sentTabMessages.push({ tabId, message, options });
						return { ok: true };
					},
				},
				alarms: {
					create: async () => {},
					clear: async () => true,
				},
			};
			localStore.getQueueState = async () => persistedQueue;
			localStore.setQueueState = async (next) => {
				persistedQueue = next;
			};
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.setDictionary = async () => {};

			const { handleBackgroundMessage, ELECTED_FRAMES_KEY } = await import(
				"../../src/entrypoints/background"
			);
			const sendMsg = (msg: PipoMessage, sender: chrome.runtime.MessageSender) =>
				new Promise<void>((resolve) => {
					handleBackgroundMessage(msg, sender, () => resolve());
				});

			const childField = makeField({
				fieldId: "f-205-email",
				frameId: 42,
				label: "Email",
				required: true,
				filled: true,
			});

			// 1. Elect child iframe 42 via SCAN_RESULT
			await sendMsg(
				{
					type: "SCAN_RESULT",
					tabId: 205,
					summary: makeSummary({ frameId: 42, fields: [childField] }),
				},
				{ tab: { id: 205 } as chrome.tabs.Tab, frameId: 42 },
			);

			// 2. Elected child iframe 42 finishes cleanly -> queue item becomes filled
			await sendMsg(
				{
					type: "FILL_COMPLETE",
					tabId: 205,
					frameId: 42,
					fillRunId: "bg-frame-205-child-1",
					filledCount: 1,
					totalCount: 1,
					hasCaptcha: false,
					hasLoginWall: false,
					cancelled: false,
					blockedByGate: false,
					missingFields: [],
					summary: makeSummary({ frameId: 42, fields: [childField] }),
				},
				{ tab: { id: 205 } as chrome.tabs.Tab, frameId: 42 },
			);
			expect(persistedQueue.items[0]?.status).toBe("filled");

			// 3. Non-elected top wrapper frame (frameId 0) sends zero-field FILL_COMPLETE -> MUST NOT flip to needs_user_check or alter badge
			const badgeCountBeforeWrapper = badgeCalls.length;
			await sendMsg(
				{
					type: "FILL_COMPLETE",
					tabId: 205,
					frameId: 0,
					fillRunId: "bg-frame-205-wrapper-0",
					filledCount: 0,
					totalCount: 0,
					hasCaptcha: false,
					hasLoginWall: false,
					cancelled: false,
					blockedByGate: false,
					missingFields: [],
					summary: makeSummary({ frameId: 0, fields: [] }),
				},
				{ tab: { id: 205 } as chrome.tabs.Tab, frameId: 0 },
			);
			expect(persistedQueue.items[0]?.status).toBe("filled");
			expect(badgeCalls.length).toBe(badgeCountBeforeWrapper);

			// 4. Non-elected top frame (frameId 0) reports a blocking login wall on FILL_COMPLETE -> updates stored topFrameGate and marks queue needs_user_check ("gate")
			await sendMsg(
				{
					type: "FILL_COMPLETE",
					tabId: 205,
					frameId: 0,
					fillRunId: "bg-frame-205-top-gate",
					filledCount: 0,
					totalCount: 0,
					hasCaptcha: false,
					hasLoginWall: true,
					cancelled: false,
					blockedByGate: true,
					missingFields: [],
				},
				{ tab: { id: 205 } as chrome.tabs.Tab, frameId: 0 },
			);
			expect(persistedQueue.items[0]?.status).toBe("needs_user_check");
			expect(persistedQueue.items[0]?.reason).toBe("Sign-in required");
			expect(persistedQueue.items[0]?.needsUserCheckKind).toBe("gate");
			const electedAfterGate = (
				session.store[ELECTED_FRAMES_KEY] as Record<
					string,
					{ frameId: number; hasLoginWall: boolean; topFrameGate?: { hasLoginWall: boolean } }
				>
			)["205"];
			expect(electedAfterGate?.frameId).toBe(42);
			expect(electedAfterGate?.hasLoginWall).toBe(true);
			expect(electedAfterGate?.topFrameGate?.hasLoginWall).toBe(true);

			// 5. Elected child iframe 42 finishes cleanly while top-frame login wall remains active -> mergedGate keeps needs_user_check ("gate")
			await sendMsg(
				{
					type: "FILL_COMPLETE",
					tabId: 205,
					frameId: 42,
					fillRunId: "bg-frame-205-child-while-gated",
					filledCount: 1,
					totalCount: 1,
					hasCaptcha: false,
					hasLoginWall: false,
					cancelled: false,
					blockedByGate: false,
					missingFields: [],
					summary: makeSummary({ frameId: 42, fields: [childField] }),
				},
				{ tab: { id: 205 } as chrome.tabs.Tab, frameId: 42 },
			);
			expect(persistedQueue.items[0]?.status).toBe("needs_user_check");
			expect(persistedQueue.items[0]?.reason).toBe("Sign-in required");
			expect(persistedQueue.items[0]?.needsUserCheckKind).toBe("gate");
		} finally {
			localStore.getQueueState = origGetQueueState;
			localStore.setQueueState = origSetQueueState;
		}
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

	it("dispatches ROUTE_CHANGED to frame 0 and registered child frames on non-hash SPA URL changes while skipping hash-only and restricted URLs", async () => {
		const session = createMockSessionStorage();
		const sentRouteMessages: Array<{ tabId: number; msg: unknown; frameId?: number }> = [];
		const iframeSummary = makeSummary({ frameId: 42 });

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: session.api },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			tabs: {
				sendMessage: async (tabId: number, msg: unknown, options?: { frameId?: number }) => {
					if ((msg as { type?: string } | null)?.type === "ROUTE_CHANGED") {
						sentRouteMessages.push({ tabId, msg, frameId: options?.frameId });
					}
					if (options?.frameId === 42) {
						throw new Error("Receiving end does not exist.");
					}
					return { ok: true };
				},
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};

		const { handleBackgroundMessage, handleTabUpdatedEvent } = await import(
			"../../src/entrypoints/background"
		);

		await new Promise<void>((resolve) => {
			handleBackgroundMessage(
				{ type: "SCAN_RESULT", summary: iframeSummary },
				{
					tab: {
						id: 60,
						url: "https://jobs.ashbyhq.com/acme/role-123/application/step-1",
					} as chrome.tabs.Tab,
					frameId: 42,
				},
				() => resolve(),
			);
		});

		// Hash-only change MUST NOT send ROUTE_CHANGED
		await handleTabUpdatedEvent(60, {
			url: "https://jobs.ashbyhq.com/acme/role-123/application/step-1#summary",
		});
		expect(sentRouteMessages).toHaveLength(0);

		// Same-application SPA step change sends ROUTE_CHANGED with isSameApplication: true
		await handleTabUpdatedEvent(60, {
			url: "https://jobs.ashbyhq.com/acme/role-123/application/step-2#top",
		});
		expect(sentRouteMessages).toEqual([
			{
				tabId: 60,
				frameId: 0,
				msg: {
					type: "ROUTE_CHANGED",
					tabId: 60,
					url: "https://jobs.ashbyhq.com/acme/role-123/application/step-2",
					isSameApplication: true,
				},
			},
			{
				tabId: 60,
				frameId: 42,
				msg: {
					type: "ROUTE_CHANGED",
					tabId: 60,
					url: "https://jobs.ashbyhq.com/acme/role-123/application/step-2",
					isSameApplication: true,
				},
			},
		]);

		// Re-register child frame and verify cross-job navigation sends isSameApplication: false
		sentRouteMessages.length = 0;
		await new Promise<void>((resolve) => {
			handleBackgroundMessage(
				{ type: "SCAN_RESULT", summary: iframeSummary },
				{
					tab: {
						id: 60,
						url: "https://jobs.ashbyhq.com/acme/role-123/application/step-2",
					} as chrome.tabs.Tab,
					frameId: 42,
				},
				() => resolve(),
			);
		});
		await handleTabUpdatedEvent(60, {
			url: "https://jobs.ashbyhq.com/acme/role-999/application/step-1",
		});
		expect(sentRouteMessages).toEqual([
			{
				tabId: 60,
				frameId: 0,
				msg: {
					type: "ROUTE_CHANGED",
					tabId: 60,
					url: "https://jobs.ashbyhq.com/acme/role-999/application/step-1",
					isSameApplication: false,
				},
			},
			{
				tabId: 60,
				frameId: 42,
				msg: {
					type: "ROUTE_CHANGED",
					tabId: 60,
					url: "https://jobs.ashbyhq.com/acme/role-999/application/step-1",
					isSameApplication: false,
				},
			},
		]);

		// Restricted chrome:// URL fails silently without calling chrome.tabs.sendMessage
		sentRouteMessages.length = 0;
		await handleTabUpdatedEvent(60, { url: "chrome://extensions/" });
		expect(sentRouteMessages).toHaveLength(0);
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
									id: "test-ext",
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

	it("updates the top-level in-page overlay immediately when SCAN_FRAME is dispatched on frameId 0", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/123" });
		win.document.write(`
			<html><body>
				<form id="app-form">
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		win.document.close();

		const capturedShadows = new WeakMap<Element, ShadowRoot>();
		const origAttachShadow = win.HTMLElement.prototype.attachShadow;
		win.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const shadow = origAttachShadow.call(this, init);
			capturedShadows.set(this as unknown as Element, shadow as unknown as ShadowRoot);
			return shadow;
		};

		const messageListeners: Array<
			(
				message: unknown,
				sender: unknown,
				sendResponse: (res?: unknown) => void,
			) => boolean | undefined
		> = [];

		Object.assign(globalThis, {
			IS_REACT_ACT_ENVIRONMENT: true,
			window: win,
			document: win.document,
			Element: win.Element,
			HTMLElement: win.HTMLElement,
			HTMLInputElement: win.HTMLInputElement,
			HTMLTextAreaElement: win.HTMLTextAreaElement,
			HTMLSelectElement: win.HTMLSelectElement,
			Node: win.Node,
			Event: win.Event,
			MouseEvent: win.MouseEvent,
			FocusEvent: win.FocusEvent,
			MutationObserver: win.MutationObserver,
			CSS: win.CSS ?? { escape: (v: string) => v },
			CSSStyleSheet: win.CSSStyleSheet,
			matchMedia: () => ({
				matches: false,
				media: "",
				addEventListener: () => {},
				removeEventListener: () => {},
			}),
			chrome: {
				storage: {
					local: {
						get: async () => ({}),
						set: async () => {},
					},
					onChanged: { addListener: () => {} },
				},
				runtime: {
					id: "test-ext",
					onMessage: {
						addListener: (fn: (typeof messageListeners)[number]) => {
							messageListeners.push(fn);
						},
					},
					sendMessage: async () => ({ ok: true, frameId: 0 }),
				},
			},
		});

		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					country: "United States",
				},
				workAuthorization: { authorizedInUS: true, requiresSponsorship: false },
			});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getSettings = async () =>
			ExtensionSettingsSchema.parse({ showOverlay: true, autoLogOnFill: false });

		const { initContentScript } = await import("../../src/entrypoints/content");
		await act(async () => {
			initContentScript();
			await new Promise((resolve) => setTimeout(resolve, 35));
		});

		const host = win.document.getElementById(OVERLAY_HOST_ID);
		expect(host).not.toBeNull();
		const shadow = host ? capturedShadows.get(host as unknown as Element) : null;
		expect(shadow).not.toBeNull();
		expect(shadow?.textContent).toContain("1 fields ready (1 needs attention)");

		// Dynamically append a second required input and trigger a manual top-frame SCAN_FRAME
		const form = win.document.getElementById("app-form");
		const phoneLabel = win.document.createElement("label");
		phoneLabel.setAttribute("for", "phone");
		phoneLabel.textContent = "Phone *";
		const phoneInput = win.document.createElement("input");
		phoneInput.id = "phone";
		phoneInput.name = "phone";
		phoneInput.type = "tel";
		phoneInput.required = true;
		form?.appendChild(phoneLabel);
		form?.appendChild(phoneInput);

		let scanResponse: ScanResultMessage | undefined;
		await act(async () => {
			for (const listener of messageListeners) {
				listener({ type: "SCAN_FRAME", tabId: 12, frameId: 0 }, {}, (res) => {
					scanResponse = res as ScanResultMessage;
				});
			}
			await new Promise((resolve) => setTimeout(resolve, 20));
		});

		expect(scanResponse?.type).toBe("SCAN_RESULT");
		expect(scanResponse?.summary.fieldCount).toBe(2);
		expect(shadow?.textContent).toContain("2 fields ready (2 need attention)");

		win.dispatchEvent(new win.Event("pagehide"));
		await win.close();
	});

	it("resets route metadata, undo snapshots, highlights, and syncedTopFrameGate on non-hash ROUTE_CHANGED, debounces bursts, preserves sessionAnswerTracker, and guards active stepContinuation", async () => {
		const win = new Window({ url: "https://jobs.ashbyhq.com/acme/role-123/application/step-1" });
		win.document.write(`
			<html><body>
				<form id="wizard-form">
					<label for="step_field">Favorite System *</label>
					<input id="step_field" name="step_field" type="text" required />
				</form>
			</body></html>
		`);
		win.document.close();

		const capturedShadows = new WeakMap<Element, ShadowRoot>();
		const origAttachShadow = win.HTMLElement.prototype.attachShadow;
		win.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const shadow = origAttachShadow.call(this, init);
			capturedShadows.set(this as unknown as Element, shadow as unknown as ShadowRoot);
			return shadow;
		};

		const session = createMockSessionStorage();
		const badgeCalls: Array<{ tabId?: number; text: string }> = [];
		const sentMessages: PipoMessage[] = [];
		const messageListeners: Array<
			(
				message: unknown,
				sender: unknown,
				sendResponse: (res?: unknown) => void,
			) => boolean | undefined
		> = [];

		Object.assign(globalThis, {
			IS_REACT_ACT_ENVIRONMENT: true,
			window: win,
			document: win.document,
			Element: win.Element,
			HTMLElement: win.HTMLElement,
			HTMLInputElement: win.HTMLInputElement,
			HTMLTextAreaElement: win.HTMLTextAreaElement,
			HTMLSelectElement: win.HTMLSelectElement,
			HTMLFormElement: win.HTMLFormElement,
			Node: win.Node,
			Event: win.Event,
			MouseEvent: win.MouseEvent,
			FocusEvent: win.FocusEvent,
			MutationObserver: win.MutationObserver,
			CSS: win.CSS ?? { escape: (v: string) => v },
			CSSStyleSheet: win.CSSStyleSheet,
			matchMedia: () => ({
				matches: false,
				media: "",
				addEventListener: () => {},
				removeEventListener: () => {},
			}),
			chrome: {
				storage: {
					session: session.api,
					local: {
						get: async () => ({}),
						set: async () => {},
					},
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
					onMessage: {
						addListener: (fn: (typeof messageListeners)[number]) => {
							messageListeners.push(fn);
						},
					},
					sendMessage: async (msg: PipoMessage) => {
						sentMessages.push(msg);
						if (msg.type === "SAVE_DICTIONARY_BATCH") {
							return { ok: true, savedCount: msg.items.length, undoItems: [] };
						}
						const { handleBackgroundMessage } = await import("../../src/entrypoints/background");
						return new Promise((resolve) => {
							handleBackgroundMessage(
								msg,
								{
									id: "test-ext",
									tab: {
										id: 91,
										url: win.location.href,
									} as chrome.tabs.Tab,
									frameId: 0,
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

		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					country: "United States",
				},
				workAuthorization: { authorizedInUS: true, requiresSponsorship: false },
			});
		localStore.getDictionary = async () =>
			DictionaryStoreSchema.parse({
				entries: [
					{
						id: "d-sys",
						normalizedLabel: "favorite system",
						keywords: ["favorite", "system"],
						answerValue: "Distributed Ledger",
						fieldType: "text",
						createdAt: "2026-01-01T00:00:00Z",
						usageCount: 1,
					},
				],
			});
		localStore.getSettings = async () =>
			ExtensionSettingsSchema.parse({
				showOverlay: true,
				autoLogOnFill: false,
				autoSaveAnswers: true,
			});

		async function dispatchToContent<T = unknown>(msg: unknown): Promise<T> {
			let result!: T;
			await act(async () => {
				result = await new Promise<T>((resolve) => {
					for (const listener of messageListeners) {
						listener(msg, {}, (res) => resolve(res as T));
					}
				});
			});
			return result;
		}

		const { initContentScript } = await import("../../src/entrypoints/content");
		await act(async () => {
			initContentScript();
			await new Promise((resolve) => setTimeout(resolve, 35));
		});

		// 1. User-initiated FILL_FRAME populates #step_field, creates undo snapshots, highlights, and activates stepContinuation
		const fillRes = await dispatchToContent<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 91,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		});
		expect(fillRes.filledCount).toBe(1);
		expect(fillRes.canUndo).toBe(true);

		// Mark #step_field with AI review metadata & highlight + sync a top-frame CAPTCHA gate
		await dispatchToContent({
			type: "FILL_SINGLE_FIELD",
			selector: "#step_field",
			value: "AI drafted answer",
			fillSource: "ai",
			needsReview: true,
		});
		await dispatchToContent({
			type: "SYNC_TAB_GATE_STATE",
			tabId: 91,
			hasCaptcha: true,
			hasLoginWall: false,
			gateSeverity: "blocking",
			gateReasons: ["CAPTCHA detected"],
		});

		// Verify active stepContinuation guards against full route reset on same-application step (preserving canUndo)
		// while clearing stale fieldMetadataByKey on a new base URL
		const guardedRes = await dispatchToContent<{ ok: boolean; reset: boolean }>({
			type: "ROUTE_CHANGED",
			tabId: 91,
			url: "https://jobs.ashbyhq.com/acme/role-123/application/step-2",
		});
		expect(guardedRes).toEqual({ ok: true, reset: false });
		const guardedScan = await dispatchToContent<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 91,
			frameId: 0,
		});
		expect(guardedScan.canUndo).toBe(true);
		expect(guardedScan.summary.fields[0]?.needsReview).toBe(false);

		// Pause stepContinuation via CANCEL_FILL so subsequent non-hash route change resets state
		await dispatchToContent({ type: "CANCEL_FILL", tabId: 91, frameId: 0 });

		// Record a trusted user edit so sessionAnswerTracker holds an eligible custom answer
		const stepInput = win.document.getElementById("step_field") as unknown as HTMLInputElement;
		stepInput.value = "Custom distributed database answer";
		const trustedInput = new win.Event("input", { bubbles: true });
		Object.defineProperty(trustedInput, "isTrusted", { value: true });
		stepInput.dispatchEvent(trustedInput as unknown as Event);

		// Hash-only ROUTE_CHANGED MUST NOT reset metadata or undo snapshots
		const hashRes = await dispatchToContent<{ ok: boolean; reset: boolean }>({
			type: "ROUTE_CHANGED",
			tabId: 91,
			url: "https://jobs.ashbyhq.com/acme/role-123/application/step-2#section-2",
		});
		expect(hashRes).toEqual({ ok: true, reset: false });

		// Re-apply AI review flag & highlight before non-hash route transition to verify they get cleared
		await dispatchToContent({
			type: "FILL_SINGLE_FIELD",
			selector: "#step_field",
			value: "Stale route value",
			fillSource: "ai",
			needsReview: true,
		});
		expect(stepInput.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		// Transition to Step 2 reusing the exact same selector (#step_field) plus a second required field
		win.document.body.innerHTML = `
			<form id="wizard-form">
				<label for="step_field">Project Summary *</label>
				<input id="step_field" name="step_field" type="text" value="Prefilled step 2" required />
				<label for="step_2_extra">Portfolio Link *</label>
				<input id="step_2_extra" name="step_2_extra" type="url" required />
			</form>
		`;

		sentMessages.length = 0;
		badgeCalls.length = 0;

		// Rapid burst of non-hash ROUTE_CHANGED messages should debounce into a single SCAN_RESULT push
		const resetRes1 = await dispatchToContent<{ ok: boolean; reset: boolean }>({
			type: "ROUTE_CHANGED",
			tabId: 91,
			url: "https://jobs.ashbyhq.com/acme/role-123/application/step-3",
		});
		const resetRes2 = await dispatchToContent<{ ok: boolean; reset: boolean }>({
			type: "ROUTE_CHANGED",
			tabId: 91,
			url: "https://jobs.ashbyhq.com/acme/role-123/application/review",
		});
		expect(resetRes1).toEqual({ ok: true, reset: true });
		expect(resetRes2).toEqual({ ok: true, reset: true });

		// Wait past mutationWatcher (250ms) + SCAN_PUSH_DEBOUNCE_MS (450ms) for debounced scan
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 850));
		});

		const pushedScans = sentMessages.filter(
			(m): m is ScanResultMessage => m.type === "SCAN_RESULT",
		);
		expect(pushedScans).toHaveLength(1);
		const step3Scan = pushedScans[0];
		expect(step3Scan?.canUndo).toBe(false);
		expect(step3Scan?.undoableFieldCount).toBe(0);
		// Reused selector #step_field MUST NOT carry stale needsReview or fillSource from Step 1
		const reusedField = step3Scan?.summary.fields.find((f) => f.selector === "#step_field");
		expect(reusedField?.needsReview).toBe(false);
		expect(reusedField?.fillSource).toBe("none");
		expect(reusedField?.needsManual).toBeFalsy();
		// Toolbar badge updated for Step 3 (1 unfilled required field: #step_2_extra)
		expect(badgeCalls.at(-1)).toEqual({ tabId: 91, text: "1" });
		// Highlights cleared and syncedTopFrameGate cleared in overlay
		expect(win.document.querySelectorAll(`[${FIELD_HIGHLIGHT_ATTR}]`).length).toBe(0);
		const host = win.document.getElementById(OVERLAY_HOST_ID);
		const shadow = host ? capturedShadows.get(host as unknown as Element) : null;
		expect(shadow?.textContent).not.toContain("CAPTCHA");
		expect(shadow?.textContent).toContain("1/2 filled");

		// Submitting the form still flushes the sessionAnswerTracker edit from before the route reset
		const extraInput = win.document.getElementById("step_2_extra") as unknown as HTMLInputElement;
		extraInput.value = "https://ada.dev";
		const form = win.document.getElementById("wizard-form") as unknown as HTMLFormElement;
		form.dispatchEvent(
			new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event,
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(sentMessages.some((m) => m.type === "SAVE_DICTIONARY_BATCH")).toBe(true);

		win.dispatchEvent(new win.Event("pagehide"));
		await win.close();
	});

	it("pauses stepContinuation, resets route state, and prevents auto-fill on cross-job ROUTE_CHANGED, pushState race, popstate, child-iframe signal, and in-flight fill", async () => {
		const setupContentWindow = async (initialUrl: string, initialHtml: string) => {
			const win = new Window({ url: initialUrl });
			win.document.write(initialHtml);
			win.document.close();

			const messageListeners: Array<
				(
					message: unknown,
					sender: unknown,
					sendResponse: (res?: unknown) => void,
				) => boolean | undefined
			> = [];
			const sentMessages: PipoMessage[] = [];

			Object.assign(globalThis, {
				IS_REACT_ACT_ENVIRONMENT: true,
				window: win,
				document: win.document,
				Element: win.Element,
				HTMLElement: win.HTMLElement,
				HTMLInputElement: win.HTMLInputElement,
				HTMLTextAreaElement: win.HTMLTextAreaElement,
				HTMLSelectElement: win.HTMLSelectElement,
				HTMLFormElement: win.HTMLFormElement,
				Node: win.Node,
				Event: win.Event,
				MouseEvent: win.MouseEvent,
				FocusEvent: win.FocusEvent,
				MutationObserver: win.MutationObserver,
				CSS: win.CSS ?? { escape: (v: string) => v },
				CSSStyleSheet: win.CSSStyleSheet,
				matchMedia: () => ({
					matches: false,
					media: "",
					addEventListener: () => {},
					removeEventListener: () => {},
				}),
				chrome: {
					storage: {
						session: createMockSessionStorage().api,
						local: { get: async () => ({}), set: async () => {} },
						onChanged: { addListener: () => {} },
					},
					action: {
						setBadgeText: async () => {},
						setBadgeBackgroundColor: async () => {},
						setTitle: async () => {},
					},
					runtime: {
						id: "test-ext",
						onMessage: {
							addListener: (fn: (typeof messageListeners)[number]) => {
								messageListeners.push(fn);
							},
						},
						sendMessage: async (msg: PipoMessage) => {
							sentMessages.push(msg);
							return { ok: true, frameId: 0 };
						},
					},
					sidePanel: { setPanelBehavior: async () => {} },
					tabs: {},
					alarms: {},
				},
			});

			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					personal: {
						firstName: "Ada",
						lastName: "Lovelace",
						email: "ada@example.com",
						country: "United States",
					},
					workAuthorization: { authorizedInUS: true, requiresSponsorship: false },
				});
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({ entries: [] });
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoLogOnFill: false,
					autoSaveAnswers: false,
				});

			async function dispatchToContent<T = unknown>(msg: unknown): Promise<T> {
				let result!: T;
				await act(async () => {
					result = await new Promise<T>((resolve) => {
						for (const listener of messageListeners) {
							listener(msg, {}, (res) => resolve(res as T));
						}
					});
				});
				return result;
			}

			const { initContentScript } = await import("../../src/entrypoints/content");
			await act(async () => {
				initContentScript();
				await new Promise((resolve) => setTimeout(resolve, 25));
			});

			return { win, sentMessages, dispatchToContent };
		};

		// 1. Cross-job ROUTE_CHANGED while stepContinuation is active resets state and blocks auto-fill
		{
			const { win, dispatchToContent } = await setupContentWindow(
				"https://jobs.ashbyhq.com/acme/role-101/application/step-1",
				`<html><body><form>
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</form></body></html>`,
			);

			const fillRes = await dispatchToContent<FillCompleteMessage>({
				type: "FILL_FRAME",
				tabId: 101,
				frameId: 0,
				variantId: null,
				overwriteExisting: false,
			});
			expect(fillRes.filledCount).toBe(1);
			expect(fillRes.canUndo).toBe(true);

			await dispatchToContent({
				type: "SYNC_TAB_GATE_STATE",
				tabId: 101,
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["CAPTCHA detected"],
			});

			// Navigate to a different job on the same origin -> pauses continuation and resets
			const routeRes = await dispatchToContent<{ ok: boolean; reset: boolean }>({
				type: "ROUTE_CHANGED",
				tabId: 101,
				url: "https://jobs.ashbyhq.com/acme/role-202/application/step-1",
			});
			expect(routeRes).toEqual({ ok: true, reset: true });
			expect(win.document.querySelectorAll(`[${FIELD_HIGHLIGHT_ATTR}]`).length).toBe(0);

			// Mount new Job B form fields -> must NOT auto-fill
			win.history.pushState({}, "", "/acme/role-202/application/step-1");
			win.document.body.innerHTML = `<form>
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>`;
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 350));
			});
			const jobBEmail = win.document.getElementById("email") as unknown as HTMLInputElement;
			expect(jobBEmail.value).toBe("");
			const postScan = await dispatchToContent<ScanResultMessage>({
				type: "SCAN_FRAME",
				tabId: 101,
				frameId: 0,
			});
			expect(postScan.canUndo).toBe(false);
			expect(postScan.summary.hasCaptcha).toBe(false);

			win.dispatchEvent(new win.Event("pagehide"));
			await win.close();
		}

		// 2. Fast history.pushState cross-job race before ROUTE_CHANGED pauses inside shouldContinue
		{
			const { win, dispatchToContent } = await setupContentWindow(
				"https://jobs.ashbyhq.com/acme/role-101/application/step-1",
				`<html><body><form>
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</form></body></html>`,
			);

			const fillRes = await dispatchToContent<FillCompleteMessage>({
				type: "FILL_FRAME",
				tabId: 102,
				frameId: 0,
				variantId: null,
				overwriteExisting: false,
			});
			expect(fillRes.filledCount).toBe(1);

			// Push different job URL and mutate DOM WITHOUT sending ROUTE_CHANGED
			win.history.pushState({}, "", "/acme/role-303/application/step-1");
			win.document.body.innerHTML = `<form>
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>`;
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 350));
			});

			const jobCEmail = win.document.getElementById("email") as unknown as HTMLInputElement;
			expect(jobCEmail.value).toBe("");

			win.dispatchEvent(new win.Event("pagehide"));
			await win.close();
		}

		// 3. popstate preserves continuation on same-application step and resets on cross-job URL
		{
			const { win, dispatchToContent } = await setupContentWindow(
				"https://jobs.ashbyhq.com/acme/role-101/application/step-1",
				`<html><body><form>
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</form></body></html>`,
			);

			await dispatchToContent<FillCompleteMessage>({
				type: "FILL_FRAME",
				tabId: 103,
				frameId: 0,
				variantId: null,
				overwriteExisting: false,
			});

			// Same-application popstate keeps canUndo true
			win.history.pushState({}, "", "/acme/role-101/application/step-2");
			win.dispatchEvent(new win.Event("popstate"));
			const sameAppScan = await dispatchToContent<ScanResultMessage>({
				type: "SCAN_FRAME",
				tabId: 103,
				frameId: 0,
			});
			expect(sameAppScan.canUndo).toBe(true);

			// Cross-job popstate pauses continuation and clears canUndo
			win.history.pushState({}, "", "/acme/role-404/application/step-1");
			win.dispatchEvent(new win.Event("popstate"));
			const crossJobScan = await dispatchToContent<ScanResultMessage>({
				type: "SCAN_FRAME",
				tabId: 103,
				frameId: 0,
			});
			expect(crossJobScan.canUndo).toBe(false);

			win.document.body.innerHTML = `<form>
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>`;
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 350));
			});
			expect((win.document.getElementById("email") as unknown as HTMLInputElement).value).toBe("");

			win.dispatchEvent(new win.Event("pagehide"));
			await win.close();
		}

		// 4. Child iframe receiving ROUTE_CHANGED with isSameApplication: false resets even when iframe URL is unchanged
		{
			const { win, dispatchToContent } = await setupContentWindow(
				"https://boards.greenhouse.io/embed/job_app?for=acme&token=101",
				`<html><body><form>
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</form></body></html>`,
			);

			const fillRes = await dispatchToContent<FillCompleteMessage>({
				type: "FILL_FRAME",
				tabId: 104,
				frameId: 42,
				variantId: null,
				overwriteExisting: false,
			});
			expect(fillRes.canUndo).toBe(true);

			// Top-level SPA navigated to another job while child iframe URL did not change
			const iframeRouteRes = await dispatchToContent<{ ok: boolean; reset: boolean }>({
				type: "ROUTE_CHANGED",
				tabId: 104,
				url: "https://careers.acme.com/jobs/202",
				isSameApplication: false,
			});
			expect(iframeRouteRes).toEqual({ ok: true, reset: true });
			expect(win.document.querySelectorAll(`[${FIELD_HIGHLIGHT_ATTR}]`).length).toBe(0);

			const postIframeScan = await dispatchToContent<ScanResultMessage>({
				type: "SCAN_FRAME",
				tabId: 104,
				frameId: 42,
			});
			expect(postIframeScan.canUndo).toBe(false);

			// Mounting new fields inside the child iframe must NOT auto-fill
			win.document.body.innerHTML = `<form>
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>`;
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 350));
			});
			expect((win.document.getElementById("email") as unknown as HTMLInputElement).value).toBe("");

			win.dispatchEvent(new win.Event("pagehide"));
			await win.close();
		}

		// 5. Cross-job ROUTE_CHANGED arriving while isFilling is true defers reset until fill settles
		{
			const { win, dispatchToContent } = await setupContentWindow(
				"https://jobs.ashbyhq.com/acme/role-101/application/step-1",
				`<html><body><form>
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</form></body></html>`,
			);

			// Delay getProfile so ROUTE_CHANGED arrives while isFilling is true
			let releaseProfile!: () => void;
			const profileGate = new Promise<void>((resolve) => {
				releaseProfile = resolve;
			});
			localStore.getProfile = async () => {
				await profileGate;
				return CandidateProfileSchema.parse({
					personal: {
						firstName: "Ada",
						lastName: "Lovelace",
						email: "ada@example.com",
						country: "United States",
					},
					workAuthorization: { authorizedInUS: true, requiresSponsorship: false },
				});
			};

			const fillPromise = dispatchToContent<FillCompleteMessage>({
				type: "FILL_FRAME",
				tabId: 105,
				frameId: 0,
				variantId: null,
				overwriteExisting: false,
			});
			await new Promise((resolve) => setTimeout(resolve, 15));

			// Cross-job ROUTE_CHANGED arrives mid-fill
			const midFillRouteRes = await dispatchToContent<{ ok: boolean; reset: boolean }>({
				type: "ROUTE_CHANGED",
				tabId: 105,
				url: "https://jobs.ashbyhq.com/acme/role-505/application/step-1",
				isSameApplication: false,
			});
			expect(midFillRouteRes).toEqual({ ok: true, reset: true });

			releaseProfile();
			const settledFill = await fillPromise;
			expect(settledFill.canUndo).toBe(false);
			expect(settledFill.undoableFieldCount).toBe(0);
			expect(win.document.querySelectorAll(`[${FIELD_HIGHLIGHT_ATTR}]`).length).toBe(0);

			// Subsequent DOM mutation on new job must NOT trigger stepContinuation
			win.document.body.innerHTML = `<form>
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>`;
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 350));
			});
			expect((win.document.getElementById("email") as unknown as HTMLInputElement).value).toBe("");

			win.dispatchEvent(new win.Event("pagehide"));
			await win.close();
		}
	});
});

describe("batched session snapshots and per-tab session lock", () => {
	const originalChrome = (globalThis as { chrome?: unknown }).chrome;

	afterEach(() => {
		(globalThis as { chrome?: unknown }).chrome = originalChrome;
	});

	it("batches handleTabRemovedEvent into at most one session get/set and zero local reads when queue cache is warm and idle", async () => {
		const session = createMockSessionStorage();
		const localStoreData: Record<string, unknown> = {};
		let sessionGetCalls = 0;
		let sessionSetCalls = 0;
		let localGetCalls = 0;

		(globalThis as { chrome?: unknown }).chrome = {
			storage: {
				session: {
					get: async (keys?: string | string[] | Record<string, unknown> | null) => {
						sessionGetCalls += 1;
						return session.api.get(keys);
					},
					set: async (items: Record<string, unknown>) => {
						sessionSetCalls += 1;
						await session.api.set(items);
					},
				},
				local: {
					get: async (keys?: string | string[] | Record<string, unknown> | null) => {
						localGetCalls += 1;
						if (typeof keys === "string") {
							return { [keys]: localStoreData[keys] };
						}
						return { ...localStoreData };
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(localStoreData, items);
					},
					clear: async () => {
						for (const key of Object.keys(localStoreData)) {
							delete localStoreData[key];
						}
					},
				},
			},
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			tabs: {},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};

		const {
			handleTabUpdatedEvent,
			handleTabRemovedEvent,
			ELECTED_FRAMES_KEY,
			FRAME_REGISTRY_KEY,
			LAST_KNOWN_TAB_URLS_KEY,
			TAB_CATEGORY_OVERRIDES_KEY,
		} = await import("../../src/entrypoints/background");

		// Warm badgeCoordinator hydration and queueOrchestrator activeQueueTabIds cache
		await handleTabUpdatedEvent(700, { status: "loading", url: "https://example.com/idle" }, {
			id: 700,
			url: "https://example.com/idle",
		} as chrome.tabs.Tab);
		await handleTabUpdatedEvent(700, { status: "complete" }, {
			id: 700,
			url: "https://example.com/idle",
		} as chrome.tabs.Tab);

		// Seed all four session lifecycle keys for tab 701
		session.store[LAST_KNOWN_TAB_URLS_KEY] = { "701": "https://careers.acme.com/jobs/701" };
		session.store[ELECTED_FRAMES_KEY] = {
			"701": {
				frameId: 0,
				url: "https://careers.acme.com/jobs/701",
				company: "Acme",
				role: "Engineer",
				jobKey: "acme:701",
				atsPlatform: "custom",
				updatedAt: Date.now(),
			},
		};
		session.store[FRAME_REGISTRY_KEY] = {
			"701": {
				"0": {
					frameId: 0,
					url: "https://careers.acme.com/jobs/701",
					atsPlatform: "custom",
					updatedAt: Date.now(),
				},
			},
		};
		session.store[TAB_CATEGORY_OVERRIDES_KEY] = {
			"701": {
				canonicalUrl: "https://careers.acme.com/jobs/701",
				overrides: { documents: false },
				updatedAt: Date.now(),
			},
		};

		sessionGetCalls = 0;
		sessionSetCalls = 0;
		localGetCalls = 0;

		await handleTabRemovedEvent(701);

		expect(sessionGetCalls).toBe(1);
		expect(sessionSetCalls).toBe(1);
		expect(localGetCalls).toBe(0);
		expect(
			(session.store[LAST_KNOWN_TAB_URLS_KEY] as Record<string, unknown>)["701"],
		).toBeUndefined();
		expect((session.store[ELECTED_FRAMES_KEY] as Record<string, unknown>)["701"]).toBeUndefined();
		expect((session.store[FRAME_REGISTRY_KEY] as Record<string, unknown>)["701"]).toBeUndefined();
		expect(
			(session.store[TAB_CATEGORY_OVERRIDES_KEY] as Record<string, unknown>)["701"],
		).toBeUndefined();

		// Closing an untracked idle tab performs 1 session read, 0 session writes, and 0 local reads
		sessionGetCalls = 0;
		sessionSetCalls = 0;
		localGetCalls = 0;

		await handleTabRemovedEvent(702);

		expect(sessionGetCalls).toBe(1);
		expect(sessionSetCalls).toBe(0);
		expect(localGetCalls).toBe(0);
	});

	it("batches SCAN_RESULT into one session get and at most one session set across frame registration, URL tracking, election, and category override lookup", async () => {
		const session = createMockSessionStorage();
		let sessionGetCalls = 0;
		let sessionSetCalls = 0;
		const sentTabMessages: Array<{ tabId: number; message: unknown; frameId?: number }> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: {
				session: {
					get: async (keys?: string | string[] | Record<string, unknown> | null) => {
						sessionGetCalls += 1;
						return session.api.get(keys);
					},
					set: async (items: Record<string, unknown>) => {
						sessionSetCalls += 1;
						await session.api.set(items);
					},
				},
			},
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			tabs: {
				sendMessage: async (tabId: number, message: unknown, options?: { frameId?: number }) => {
					sentTabMessages.push({ tabId, message, frameId: options?.frameId });
					return { ok: true };
				},
			},
			runtime: {
				id: "test-ext-id",
				getURL: (p: string) => `chrome-extension://test-ext-id/${p}`,
				sendMessage: async () => ({ ok: true }),
			},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};

		const {
			handleBackgroundMessage,
			handleTabUpdatedEvent,
			ELECTED_FRAMES_KEY,
			FRAME_REGISTRY_KEY,
			LAST_KNOWN_TAB_URLS_KEY,
			TAB_CATEGORY_OVERRIDES_KEY,
		} = await import("../../src/entrypoints/background");

		// Warm badgeCoordinator hydration so untracked 0-attention badge update does not trigger extra session get
		await handleTabUpdatedEvent(710, { status: "loading", url: "https://example.com/warmup" }, {
			id: 710,
			url: "https://example.com/warmup",
		} as chrome.tabs.Tab);

		session.store[TAB_CATEGORY_OVERRIDES_KEY] = {
			"711": {
				canonicalUrl: "https://boards.greenhouse.io/acme/jobs/711",
				overrides: { documents: false },
				updatedAt: Date.now(),
			},
		};

		sessionGetCalls = 0;
		sessionSetCalls = 0;
		sentTabMessages.length = 0;

		const summary = makeSummary({
			frameId: 0,
			url: "https://boards.greenhouse.io/acme/jobs/711",
			atsPlatform: "greenhouse",
			company: "Acme Corp",
			role: "Staff Engineer",
			jobKey: "greenhouse:acme/711",
			fields: [makeField({ fieldId: "f-711", frameId: 0, required: false, filled: true })],
		});

		const response = await new Promise<unknown>((resolve) => {
			handleBackgroundMessage(
				{ type: "SCAN_RESULT", tabId: 711, summary },
				{
					id: "test-ext-id",
					tab: { id: 711, url: "https://boards.greenhouse.io/acme/jobs/711#apply" },
					frameId: 0,
					url: "https://boards.greenhouse.io/acme/jobs/711#apply",
				} as chrome.runtime.MessageSender,
				resolve,
			);
		});

		expect(response).toEqual({ ok: true, frameId: 0 });
		expect(sessionGetCalls).toBe(1);
		expect(sessionSetCalls).toBe(1);
		expect(
			(session.store[FRAME_REGISTRY_KEY] as Record<string, Record<string, unknown>>)["711"]?.["0"],
		).toBeDefined();
		expect((session.store[LAST_KNOWN_TAB_URLS_KEY] as Record<string, string>)["711"]).toBe(
			"https://boards.greenhouse.io/acme/jobs/711",
		);
		expect(
			(session.store[ELECTED_FRAMES_KEY] as Record<string, { frameId: number }>)["711"]?.frameId,
		).toBe(0);
		expect(
			sentTabMessages.some(
				(entry) =>
					entry.tabId === 711 &&
					entry.frameId === 0 &&
					(entry.message as { type?: string }).type === "SYNC_TAB_CATEGORY_OVERRIDES",
			),
		).toBe(true);
	});

	it("serializes concurrent top-frame and child-frame SCAN_RESULT messages for the same tab without losing frame registrations or gate metadata", async () => {
		const session = createMockSessionStorage();
		const syncedGateMessages: Array<{ tabId: number; frameId?: number; message: unknown }> = [];

		// Add async delay to session.get and session.set to reliably expose read-modify-write races if unlocked
		const delayedSessionApi = {
			get: async (keys?: string | string[] | Record<string, unknown> | null) => {
				await new Promise((resolve) => setTimeout(resolve, 15));
				return session.api.get(keys);
			},
			set: async (items: Record<string, unknown>) => {
				await new Promise((resolve) => setTimeout(resolve, 15));
				await session.api.set(items);
			},
		};

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { session: delayedSessionApi },
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			tabs: {
				sendMessage: async (tabId: number, message: unknown, options?: { frameId?: number }) => {
					syncedGateMessages.push({ tabId, frameId: options?.frameId, message });
					return { ok: true };
				},
			},
			runtime: {
				id: "test-ext-id",
				getURL: (p: string) => `chrome-extension://test-ext-id/${p}`,
				sendMessage: async () => ({ ok: true }),
			},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};

		const { handleBackgroundMessage, ELECTED_FRAMES_KEY, FRAME_REGISTRY_KEY } = await import(
			"../../src/entrypoints/background"
		);

		const topFrameSummary = makeSummary({
			frameId: 0,
			url: "https://careers.acme.com/jobs/720",
			atsPlatform: "custom",
			company: "Acme Corp",
			role: "Principal Engineer",
			jobKey: "acme:720",
			fields: [],
			hasCaptcha: true,
			gateSeverity: "blocking",
			gateReasons: ["reCAPTCHA challenge"],
		});

		const childFrameSummary = makeSummary({
			frameId: 42,
			url: "https://boards.greenhouse.io/embed/job_app?for=acme",
			atsPlatform: "greenhouse",
			company: "Job Application",
			role: "Apply",
			jobKey: "",
			fields: [
				makeField({ fieldId: "f-42-1", frameId: 42, required: true, filled: false }),
				makeField({ fieldId: "f-42-2", frameId: 42, required: true, filled: false }),
				makeField({ fieldId: "f-42-3", frameId: 42, required: false, filled: false }),
			],
		});

		const dispatchScan = (frameId: number, summary: FrameScanSummary) =>
			new Promise<unknown>((resolve) => {
				handleBackgroundMessage(
					{ type: "SCAN_RESULT", tabId: 720, summary },
					{
						id: "test-ext-id",
						tab: { id: 720, url: "https://careers.acme.com/jobs/720" },
						frameId,
						url: summary.url,
					} as chrome.runtime.MessageSender,
					resolve,
				);
			});

		// Dispatch top-frame and child-frame SCAN_RESULT in parallel
		const [resTop, resChild] = await Promise.all([
			dispatchScan(0, topFrameSummary),
			dispatchScan(42, childFrameSummary),
		]);

		expect(resTop).toEqual({ ok: true, frameId: 0 });
		expect(resChild).toEqual({ ok: true, frameId: 42 });

		// Both frames MUST remain registered in FRAME_REGISTRY_KEY
		const tabRegistry = (
			session.store[FRAME_REGISTRY_KEY] as Record<string, Record<string, { frameId: number }>>
		)["720"];
		expect(tabRegistry?.["0"]?.frameId).toBe(0);
		expect(tabRegistry?.["42"]?.frameId).toBe(42);

		// Child iframe MUST be elected with top-frame CAPTCHA gate and top-frame metadata preserved
		const elected = (
			session.store[ELECTED_FRAMES_KEY] as Record<
				string,
				{
					frameId: number;
					hasCaptcha: boolean;
					gateSeverity: string;
					gateReasons: string[];
					company: string;
					role: string;
					topFrameGate?: { hasCaptcha: boolean };
				}
			>
		)["720"];
		expect(elected?.frameId).toBe(42);
		expect(elected?.hasCaptcha).toBe(true);
		expect(elected?.gateSeverity).toBe("blocking");
		expect(elected?.gateReasons).toContain("reCAPTCHA challenge");
		expect(elected?.topFrameGate?.hasCaptcha).toBe(true);
		expect(elected?.company).toBe("Acme Corp");
		expect(elected?.role).toBe("Principal Engineer");
		expect(
			syncedGateMessages.some(
				(entry) =>
					entry.tabId === 720 &&
					entry.frameId === 42 &&
					(entry.message as { type?: string }).type === "SYNC_TAB_GATE_STATE",
			),
		).toBe(true);
	});

	it("reads session storage once in syncTabCategoryOverridesToFrames when preloadedFrameIds is omitted", async () => {
		const session = createMockSessionStorage();
		let sessionGetCalls = 0;
		const sessionGetKeys: unknown[] = [];
		const sentFrameIds: number[] = [];

		(globalThis as { chrome?: unknown }).chrome = {
			storage: {
				session: {
					get: async (keys?: string | string[] | Record<string, unknown> | null) => {
						sessionGetCalls += 1;
						sessionGetKeys.push(keys);
						return session.api.get(keys);
					},
					set: async (items: Record<string, unknown>) => {
						await session.api.set(items);
					},
				},
			},
			tabs: {
				sendMessage: async (_tabId: number, _message: unknown, options?: { frameId?: number }) => {
					if (typeof options?.frameId === "number") {
						sentFrameIds.push(options.frameId);
					}
					return { ok: true };
				},
			},
			runtime: {},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};

		const { syncTabCategoryOverridesToFrames, FRAME_REGISTRY_KEY, ELECTED_FRAMES_KEY } =
			await import("../../src/entrypoints/background");

		session.store[FRAME_REGISTRY_KEY] = {
			"730": {
				"11": {
					frameId: 11,
					url: "https://boards.greenhouse.io/embed/a",
					atsPlatform: "greenhouse",
					updatedAt: Date.now(),
				},
			},
		};
		session.store[ELECTED_FRAMES_KEY] = {
			"730": {
				frameId: 22,
				url: "https://boards.greenhouse.io/embed/b",
				company: "Acme",
				role: "Engineer",
				jobKey: "acme:730",
				atsPlatform: "greenhouse",
				updatedAt: Date.now(),
			},
		};

		await syncTabCategoryOverridesToFrames(730, { documents: false });

		expect(sessionGetCalls).toBe(1);
		expect(sessionGetKeys[0]).toEqual([FRAME_REGISTRY_KEY, ELECTED_FRAMES_KEY]);
		expect(sentFrameIds.sort((a, b) => a - b)).toEqual([0, 11, 22]);
	});
});
