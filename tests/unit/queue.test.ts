import { describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import type {
	FillCompleteMessage,
	FillFrameMessage,
	ScanResultMessage,
} from "../../src/core/messaging/protocol";
import {
	DEFAULT_SCAN_RETRY_DELAYS_MS,
	DEFAULT_TAB_TIMEOUT_MS,
	MAX_COOLDOWN_MS,
	MIN_COOLDOWN_MS,
	QUEUE_ALARM_NAME,
	QUEUE_TAB_GROUP_COLOR,
	QUEUE_TAB_GROUP_TITLE,
	QUEUE_TIMEOUT_ALARM_NAME,
	type QueueChromeApi,
	computeCooldownMs,
	createBackgroundQueueOrchestrator,
	createTabQueueEngine,
} from "../../src/core/queue";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	ExtensionSettingsSchema,
	type QueueState,
	QueueStateSchema,
} from "../../src/core/schema";
import {
	STORAGE_KEYS,
	type StorageBackend,
	createLocalStore,
	createMemoryStorageBackend,
} from "../../src/core/storage/localStore";
import {
	TabQueueView,
	type TabQueueViewProps,
} from "../../src/features/queue/components/TabQueueView";

interface MockChromeRecorder {
	chromeApi: QueueChromeApi;
	createdTabs: Array<{ id: number; url: string; active?: boolean }>;
	groupCalls: Array<{ groupId?: number; tabIds: number | [number, ...number[]] }>;
	groupUpdates: Array<{ groupId: number; title?: string; color?: string }>;
	alarmsCreated: Array<{ name: string; delayInMinutes?: number; when?: number }>;
	alarmsCleared: Array<string | undefined>;
	badgeTexts: string[];
	failNextGroupReuse: boolean;
}

function createMockChromeApi(): MockChromeRecorder {
	let nextTabId = 100;
	let nextGroupId = 500;

	const recorder: MockChromeRecorder = {
		createdTabs: [],
		groupCalls: [],
		groupUpdates: [],
		alarmsCreated: [],
		alarmsCleared: [],
		badgeTexts: [],
		failNextGroupReuse: false,
		chromeApi: {
			tabs: {
				async create(props) {
					const id = nextTabId++;
					recorder.createdTabs.push({ id, url: props.url, active: props.active });
					return { id };
				},
				async group(opts) {
					recorder.groupCalls.push(opts);
					if (opts.groupId !== undefined && recorder.failNextGroupReuse) {
						recorder.failNextGroupReuse = false;
						throw new Error("No group with id");
					}
					if (opts.groupId !== undefined) {
						return opts.groupId;
					}
					return nextGroupId++;
				},
			},
			tabGroups: {
				async update(groupId, props) {
					recorder.groupUpdates.push({ groupId, title: props.title, color: props.color });
				},
			},
			alarms: {
				async create(name, info) {
					recorder.alarmsCreated.push({ name, ...info });
				},
				async clear(name) {
					recorder.alarmsCleared.push(name);
					return true;
				},
			},
			action: {
				async setBadgeText(details) {
					recorder.badgeTexts.push(details.text);
				},
				async setBadgeBackgroundColor() {},
			},
		},
	};

	return recorder;
}

describe("tabQueueEngine", () => {
	it("persists state across service worker restarts with zero global mutable state", async () => {
		const backend = createMemoryStorageBackend();
		const mock1 = createMockChromeApi();
		let currentTime = 1_700_000_000_000;

		const engineBeforeRestart = createTabQueueEngine({
			store: createLocalStore(backend),
			chromeApi: mock1.chromeApi,
			now: () => currentTime,
			random: () => 0.5,
		});

		await engineBeforeRestart.addUrls([
			"https://boards.greenhouse.io/acme/jobs/101",
			"https://jobs.lever.co/beta/abc-123",
		]);

		const started = await engineBeforeRestart.startQueue();
		expect(started.status).toBe("running");
		expect(started.groupId).toBe(500);
		expect(started.items[0]?.status).toBe("opening");
		expect(started.items[0]?.tabId).toBe(100);
		expect(mock1.groupUpdates).toEqual([
			{ groupId: 500, title: QUEUE_TAB_GROUP_TITLE, color: QUEUE_TAB_GROUP_COLOR },
		]);

		// Simulate Service Worker termination & cold restart with a fresh engine + store instance
		const mock2 = createMockChromeApi();
		currentTime += 2_000;
		const engineAfterRestart = createTabQueueEngine({
			store: createLocalStore(backend),
			chromeApi: mock2.chromeApi,
			now: () => currentTime,
			random: () => 0.5,
		});

		const restored = await engineAfterRestart.getState();
		expect(restored.status).toBe("running");
		expect(restored.groupId).toBe(500);
		expect(restored.items).toHaveLength(2);
		expect(restored.items[0]?.tabId).toBe(100);

		const afterFilled = await engineAfterRestart.markTabFilled(100);
		expect(afterFilled.items[0]?.status).toBe("filled");
		expect(afterFilled.nextRunAt).toBe(currentTime + 5_500);
		expect(mock2.alarmsCreated).toHaveLength(1);
		expect(mock2.alarmsCreated[0]?.name).toBe(QUEUE_ALARM_NAME);

		// Alarm fires in the restarted worker
		const afterAlarm = await engineAfterRestart.processNextAlarm();
		expect(afterAlarm.items[1]?.status).toBe("opening");
		expect(afterAlarm.items[1]?.tabId).toBe(100);
		expect(mock2.groupCalls[0]).toEqual({ groupId: 500, tabIds: [100] });
	});

	it("schedules randomized 3-8s cooldowns via chrome.alarms.create", async () => {
		expect(computeCooldownMs(() => 0)).toBe(MIN_COOLDOWN_MS);
		expect(computeCooldownMs(() => 1)).toBe(MAX_COOLDOWN_MS);
		expect(computeCooldownMs(() => 0.5)).toBe(5_500);

		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const randomValues = [0, 1];
		let randIdx = 0;

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => randomValues[randIdx++] ?? 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://boards.greenhouse.io/acme/jobs/2",
			"https://boards.greenhouse.io/acme/jobs/3",
		]);

		const s1 = await engine.startQueue();
		const tab1 = s1.items[0]?.tabId ?? -1;

		await engine.markTabFilled(tab1);
		expect(mock.alarmsCreated[0]).toEqual({
			name: QUEUE_ALARM_NAME,
			delayInMinutes: MIN_COOLDOWN_MS / 60_000,
		});

		const s2 = await engine.processNextAlarm();
		const tab2 = s2.items[1]?.tabId ?? -1;

		await engine.markTabFilled(tab2);
		expect(mock.alarmsCreated[1]).toEqual({
			name: QUEUE_ALARM_NAME,
			delayInMinutes: MAX_COOLDOWN_MS / 60_000,
		});
	});

	it("advances non-blockingly on NEEDS_USER_CHECK and updates badge count", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.2,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.ashbyhq.com/beta/00000000-0000-0000-0000-000000000001",
			"https://acme.wd5.myworkdayjobs.com/careers/job/data-analyst/R123",
		]);

		const s1 = await engine.startQueue();
		const tab1 = s1.items[0]?.tabId ?? -1;

		// Tab 1 hits CAPTCHA -> marked needs_user_check, badge = "1", alarm scheduled immediately
		const afterCaptcha = await engine.markTabNeedsUserCheck(tab1, "CAPTCHA detected");
		expect(afterCaptcha.items[0]?.status).toBe("needs_user_check");
		expect(afterCaptcha.items[0]?.reason).toBe("CAPTCHA detected");
		expect(afterCaptcha.status).toBe("running");
		expect(mock.badgeTexts.at(-1)).toBe("1");
		expect(mock.alarmsCreated).toHaveLength(1);
		expect(mock.alarmsCreated[0]?.name).toBe(QUEUE_ALARM_NAME);

		// Alarm fires -> opens Tab 2 without blocking on Tab 1
		const s2 = await engine.processNextAlarm();
		const tab2 = s2.items[1]?.tabId ?? -1;
		expect(s2.items[1]?.status).toBe("opening");

		// Tab 2 hits login wall -> badge = "2", alarm scheduled for Tab 3
		const afterLoginWall = await engine.markTabNeedsUserCheck(tab2, "Login required");
		expect(afterLoginWall.items[1]?.status).toBe("needs_user_check");
		expect(mock.badgeTexts.at(-1)).toBe("2");
		expect(mock.alarmsCreated).toHaveLength(2);

		// Tab 3 opens and finishes -> queue completes, badge still shows "2" unresolved
		const s3 = await engine.processNextAlarm();
		const tab3 = s3.items[2]?.tabId ?? -1;
		const completed = await engine.markTabFilled(tab3);
		expect(completed.status).toBe("completed");
		expect(mock.badgeTexts.at(-1)).toBe("2");

		// Clear queue resets state and clears badge
		const cleared = await engine.clearQueue();
		expect(cleared.status).toBe("idle");
		expect(cleared.items).toHaveLength(0);
		expect(mock.badgeTexts.at(-1)).toBe("");
	});

	it("supports pause, resume, URL deduplication, and tab group recovery", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.4,
		});

		const added = await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1/",
			"https://boards.greenhouse.io/acme/jobs/1", // duplicate
			"not-a-valid-url",
			{
				url: "https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111",
				company: "Acme",
				role: "Senior Data Analyst",
			},
		]);

		expect(added.items).toHaveLength(2);
		expect(added.items[0]?.atsPlatform).toBe("greenhouse");
		expect(added.items[1]?.atsPlatform).toBe("lever");
		expect(added.items[1]?.company).toBe("Acme");

		const started = await engine.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;

		const paused = await engine.pauseQueue();
		expect(paused.status).toBe("paused");
		expect(mock.alarmsCleared).toContain(QUEUE_ALARM_NAME);

		// Alarm firing while paused is a no-op
		const ignoredAlarm = await engine.processNextAlarm();
		expect(ignoredAlarm.status).toBe("paused");
		expect(mock.createdTabs).toHaveLength(1);

		// Finish tab 1 while paused, then resume -> schedules alarm for tab 2
		await engine.markTabFilled(tab1);
		const resumed = await engine.resumeQueue();
		expect(resumed.status).toBe("running");
		expect(mock.alarmsCreated).toHaveLength(1);

		// Simulate user having closed the previous tab group -> engine recreates group cleanly
		mock.failNextGroupReuse = true;
		const reopened = await engine.processNextAlarm();
		expect(reopened.groupId).toBe(501);
		expect(mock.groupUpdates.at(-1)).toEqual({
			groupId: 501,
			title: QUEUE_TAB_GROUP_TITLE,
			color: QUEUE_TAB_GROUP_COLOR,
		});
	});

	it("preserves markTabFilling badge-skip, markTabFailed default reason, and groupId when tabGroups.update throws", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const chromeApiWithFailingGroupUpdate: QueueChromeApi = {
			...mock.chromeApi,
			tabGroups: {
				update: async () => {
					throw new Error("Tab group metadata update failed");
				},
			},
		};

		const engine = createTabQueueEngine({
			store,
			chromeApi: chromeApiWithFailingGroupUpdate,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			{
				url: "https://boards.greenhouse.io/acme/jobs/1",
				company: "Acme",
				role: "Engineer",
			},
			"https://jobs.lever.co/beta/2",
		]);

		// tabs.group succeeds while tabGroups.update throws -> freshGroupId is preserved
		const started = await engine.startQueue();
		expect(started.groupId).toBe(500);
		const tab1 = started.items[0]?.tabId ?? -1;
		const badgeCountBeforeFilling = mock.badgeTexts.length;
		const alarmCountBeforeFilling = mock.alarmsCreated.length;

		// markTabFilling skips syncBadge and alarm scheduling, and preserves non-custom atsPlatform
		const filling = await engine.markTabFilling(tab1, {
			company: "  ",
			role: "Staff Engineer",
			atsPlatform: "custom",
		});
		expect(filling.items[0]?.status).toBe("filling");
		expect(filling.items[0]?.company).toBe("Acme");
		expect(filling.items[0]?.role).toBe("Staff Engineer");
		expect(filling.items[0]?.atsPlatform).toBe("greenhouse");
		expect(mock.badgeTexts).toHaveLength(badgeCountBeforeFilling);
		expect(mock.alarmsCreated).toHaveLength(alarmCountBeforeFilling);

		// markTabFailed falls back to default reason on whitespace and schedules next pending item
		const failed = await engine.markTabFailed(tab1, "   ");
		expect(failed.items[0]?.status).toBe("failed");
		expect(failed.items[0]?.reason).toBe("Could not process job tab.");
		expect(mock.alarmsCreated).toHaveLength(alarmCountBeforeFilling + 1);
		expect(mock.alarmsCreated.at(-1)?.name).toBe(QUEUE_ALARM_NAME);
	});

	it("generates UUIDs by default and supports custom idGenerator injection in addUrls", async () => {
		const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

		const defaultStore = createLocalStore(createMemoryStorageBackend());
		const defaultMock = createMockChromeApi();
		const defaultEngine = createTabQueueEngine({
			store: defaultStore,
			chromeApi: defaultMock.chromeApi,
		});

		const defaultState = await defaultEngine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1001",
			"https://jobs.lever.co/beta/1002",
		]);
		expect(defaultState.items).toHaveLength(2);
		expect(defaultState.items[0]?.id).toMatch(uuidV4Pattern);
		expect(defaultState.items[1]?.id).toMatch(uuidV4Pattern);
		expect(defaultState.items[0]?.id).not.toBe(defaultState.items[1]?.id);

		const customStore = createLocalStore(createMemoryStorageBackend());
		const customMock = createMockChromeApi();
		let sequence = 0;
		const customEngine = createTabQueueEngine({
			store: customStore,
			chromeApi: customMock.chromeApi,
			idGenerator: () => `custom-item-${++sequence}`,
		});

		const customState = await customEngine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/2001",
			"https://jobs.lever.co/beta/2002",
		]);
		expect(customState.items.map((item) => item.id)).toEqual(["custom-item-1", "custom-item-2"]);
	});
});

function makeScanResult(overrides: Partial<ScanResultMessage["summary"]> = {}): ScanResultMessage {
	return {
		type: "SCAN_RESULT",
		summary: {
			frameId: 0,
			url: "https://boards.greenhouse.io/acme/jobs/1",
			atsPlatform: "greenhouse",
			company: "Acme Corp",
			role: "Staff Engineer",
			jobKey: "greenhouse:acme:1",
			jobDescription: "",
			fieldCount: 5,
			requiredCount: 3,
			hasFileInput: true,
			hasAttachmentChip: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
			fields: [],
			...overrides,
		},
	};
}

function makeFillComplete(overrides: Partial<FillCompleteMessage> = {}): FillCompleteMessage {
	return {
		type: "FILL_COMPLETE",
		frameId: 0,
		filledCount: 5,
		totalCount: 5,
		missingFields: [],
		cancelled: false,
		hasCaptcha: false,
		hasLoginWall: false,
		blockedByGate: false,
		...overrides,
	};
}

describe("backgroundQueueOrchestrator integration", () => {
	it("drives a 3-URL queue end-to-end via tabs.onUpdated, FILL_FRAME, FILL_COMPLETE, and alarms with idempotency", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const scanCalls: number[] = [];
		const fillCalls: FillFrameMessage[] = [];

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async (tabId) => {
				scanCalls.push(tabId);
				return makeScanResult({
					frameId: tabId === 101 ? 7 : 0,
					company: `Company ${tabId}`,
					role: `Role ${tabId}`,
					atsPlatform: tabId === 101 ? "lever" : "greenhouse",
				});
			},
			forwardFillFrame: async (msg) => {
				fillCalls.push(msg);
				return { ok: true };
			},
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
			"https://boards.greenhouse.io/gamma/jobs/3",
		]);

		const started = await orchestrator.startQueue();
		expect(started.status).toBe("running");
		expect(started.items[0]?.status).toBe("opening");
		const tab1 = started.items[0]?.tabId ?? -1;
		expect(mock.alarmsCreated.at(-1)?.name).toBe(QUEUE_TIMEOUT_ALARM_NAME);

		// Non-complete updates are ignored
		await orchestrator.handleTabUpdated(tab1, { status: "loading" });
		expect(scanCalls).toHaveLength(0);

		// Tab 1 finishes loading -> scans, marks filling with metadata, sends FILL_FRAME
		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		const filling1 = await orchestrator.getState();
		expect(filling1.items[0]?.status).toBe("filling");
		expect(filling1.items[0]?.company).toBe(`Company ${tab1}`);
		expect(filling1.items[0]?.role).toBe(`Role ${tab1}`);
		expect(filling1.items[0]?.atsPlatform).toBe("greenhouse");
		expect(fillCalls).toHaveLength(1);
		expect(fillCalls[0]).toMatchObject({ type: "FILL_FRAME", tabId: tab1, frameId: 0 });

		// Duplicate tabs.onUpdated("complete") does NOT re-scan or re-fill
		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		expect(scanCalls).toHaveLength(1);
		expect(fillCalls).toHaveLength(1);

		// Tab 1 finishes filling -> marked filled, cooldown alarm scheduled
		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab1 }));
		const afterTab1 = await orchestrator.getState();
		expect(afterTab1.items[0]?.status).toBe("filled");
		const cooldownAlarmsAfterTab1 = mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME);
		expect(cooldownAlarmsAfterTab1).toHaveLength(1);

		// Duplicate FILL_COMPLETE broadcast does NOT schedule a second cooldown alarm
		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab1 }));
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);

		// Cooldown alarm opens Tab 2 (elected frameId = 7)
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const afterAlarm1 = await orchestrator.getState();
		const tab2 = afterAlarm1.items[1]?.tabId ?? -1;
		expect(afterAlarm1.items[1]?.status).toBe("opening");

		await orchestrator.handleTabUpdated(tab2, { status: "complete" });
		expect(fillCalls[1]).toMatchObject({ type: "FILL_FRAME", tabId: tab2, frameId: 7 });
		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab2 }));

		// Cooldown alarm opens Tab 3 -> completes queue
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const afterAlarm2 = await orchestrator.getState();
		const tab3 = afterAlarm2.items[2]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab3, { status: "complete" });
		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab3 }));

		const finalState = await orchestrator.getState();
		expect(finalState.status).toBe("completed");
		expect(finalState.items.map((item) => item.status)).toEqual(["filled", "filled", "filled"]);
	});

	it("marks tabs needs_user_check on CAPTCHA, zero fields after bounded retry, and FILL_COMPLETE issues", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.3,
		});

		const scanCounts = new Map<number, number>();
		const fillCalls: FillFrameMessage[] = [];

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			maxScanRetries: 2,
			scanRetryDelayMs: 0,
			scanTab: async (tabId) => {
				const count = (scanCounts.get(tabId) ?? 0) + 1;
				scanCounts.set(tabId, count);
				if (tabId === 100) {
					return makeScanResult({ hasCaptcha: true, fieldCount: 2 });
				}
				if (tabId === 101) {
					return makeScanResult({ fieldCount: 0, hasCaptcha: false });
				}
				// Tab 102: zero fields on first scan, succeeds on retry
				if (count === 1) {
					return makeScanResult({ fieldCount: 0, hasCaptcha: false });
				}
				return makeScanResult({ fieldCount: 4, hasCaptcha: false });
			},
			forwardFillFrame: async (msg) => {
				fillCalls.push(msg);
				return { ok: true };
			},
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://boards.greenhouse.io/acme/jobs/2",
			"https://boards.greenhouse.io/acme/jobs/3",
		]);

		// Tab 1 (100): CAPTCHA detected during scan
		const s1 = await orchestrator.startQueue();
		const tab1 = s1.items[0]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		const after1 = await orchestrator.getState();
		expect(after1.items[0]?.status).toBe("needs_user_check");
		expect(after1.items[0]?.reason).toContain("CAPTCHA");
		expect(fillCalls).toHaveLength(0);
		expect(mock.badgeTexts.at(-1)).toBe("1");

		// Tab 2 (101): zero fields across 1 initial + 2 retries = 3 scans
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const s2 = await orchestrator.getState();
		const tab2 = s2.items[1]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab2, { status: "complete" });
		const after2 = await orchestrator.getState();
		expect(scanCounts.get(tab2)).toBe(3);
		expect(after2.items[1]?.status).toBe("needs_user_check");
		expect(after2.items[1]?.reason).toContain("No fillable");
		expect(fillCalls).toHaveLength(0);
		expect(mock.badgeTexts.at(-1)).toBe("2");

		// Tab 3 (102): succeeds on retry, then FILL_COMPLETE resolves tabId from senderTabId with missingFields
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const s3 = await orchestrator.getState();
		const tab3 = s3.items[2]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab3, { status: "complete" });
		expect(scanCounts.get(tab3)).toBe(2);
		expect(fillCalls).toHaveLength(1);

		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId: undefined,
				missingFields: [
					{
						fieldId: "f1",
						frameId: 0,
						id: "f1",
						automationId: "",
						selector: "#work-auth",
						kind: "select",
						label: "Work Authorization",
						normalizedLabel: "work authorization",
						name: "work_auth",
						placeholder: "",
						ariaLabel: "",
						required: true,
						maxLength: null,
						currentValue: "",
						options: ["Yes", "No"],
						isEeo: false,
						isOpenEnded: false,
						filled: false,
						fillSource: "none",
					},
				],
			}),
			tab3,
		);

		const finalState = await orchestrator.getState();
		expect(finalState.status).toBe("completed");
		expect(finalState.items[2]?.status).toBe("needs_user_check");
		expect(finalState.items[2]?.reason).toContain("Work Authorization");
		expect(mock.badgeTexts.at(-1)).toBe("3");
	});

	it("proceeds on advisory gates without ignoreGate and pauses only on blocking gates", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.1,
		});
		const fillCalls: FillFrameMessage[] = [];

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async (tabId) => {
				if (tabId === 100) {
					return makeScanResult({
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "advisory",
						gateReasons: ["recaptcha_invisible"],
						fieldCount: 4,
					});
				}
				return makeScanResult({
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "blocking",
					gateReasons: ["passwordless_login_wall"],
					fieldCount: 1,
				});
			},
			forwardFillFrame: async (msg) => {
				fillCalls.push(msg);
				return { ok: true };
			},
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/advisory",
			"https://acme.wd5.myworkdayjobs.com/login-otp",
		]);

		// Tab 1 (100): advisory passive CAPTCHA -> proceeds to fill without ignoreGate
		const s1 = await orchestrator.startQueue();
		const tab1 = s1.items[0]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		await orchestrator.handleFillComplete(
			makeFillComplete({ tabId: tab1, filledCount: 4, totalCount: 4 }),
		);
		const after1 = await orchestrator.getState();
		expect(after1.items[0]?.status).toBe("filled");
		expect(fillCalls).toHaveLength(1);
		expect(fillCalls[0]?.ignoreGate).toBeUndefined();

		// Tab 2 (101): blocking passwordless login wall -> pauses in needs_user_check
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const s2 = await orchestrator.getState();
		const tab2 = s2.items[1]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab2, { status: "complete" });
		const after2 = await orchestrator.getState();
		expect(after2.items[1]?.status).toBe("needs_user_check");
		expect(after2.items[1]?.reason).toBe("Sign-in required");
		expect(fillCalls).toHaveLength(1);
	});

	it("recovers from timeout alarms (opening and filling) and early tab closure without stalling", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.1,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async () => makeScanResult(),
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://boards.greenhouse.io/acme/jobs/2",
			"https://boards.greenhouse.io/acme/jobs/3",
		]);

		// Tab 1 stalls in "opening" -> timeout alarm marks needs_user_check and schedules Tab 2
		await orchestrator.startQueue();
		await orchestrator.handleAlarm(QUEUE_TIMEOUT_ALARM_NAME);
		const afterTimeout1 = await orchestrator.getState();
		expect(afterTimeout1.items[0]?.status).toBe("needs_user_check");
		expect(afterTimeout1.items[0]?.reason).toContain("Timed out");
		expect(afterTimeout1.status).toBe("running");

		// Tab 2 enters "filling" and stalls -> timeout alarm marks needs_user_check and schedules Tab 3
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const s2 = await orchestrator.getState();
		const tab2 = s2.items[1]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab2, { status: "complete" });
		expect((await orchestrator.getState()).items[1]?.status).toBe("filling");

		await orchestrator.handleAlarm(QUEUE_TIMEOUT_ALARM_NAME);
		const afterTimeout2 = await orchestrator.getState();
		expect(afterTimeout2.items[1]?.status).toBe("needs_user_check");
		expect(afterTimeout2.items[1]?.reason).toContain("Timed out");

		// Tab 3 opens and is closed by the user before FILL_COMPLETE -> tabs.onRemoved recovers
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const s3 = await orchestrator.getState();
		const tab3 = s3.items[2]?.tabId ?? -1;
		await orchestrator.handleTabRemoved(tab3);

		const finalState = await orchestrator.getState();
		expect(finalState.status).toBe("completed");
		expect(finalState.items[2]?.status).toBe("needs_user_check");
		expect(finalState.items[2]?.reason).toContain("closed");
		expect(mock.badgeTexts.at(-1)).toBe("3");
	});

	it("suppresses scanning and autofill on opening tabs while queue is paused, and scans already-loaded tabs immediately on resume", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const scanCalls: number[] = [];
		const fillCalls: FillFrameMessage[] = [];
		let tabStatus: "loading" | "complete" = "loading";

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			getTab: async (tabId) => ({ id: tabId, status: tabStatus }),
			scanTab: async (tabId) => {
				scanCalls.push(tabId);
				return makeScanResult({
					frameId: 0,
					company: "Acme Corp",
					role: "Staff Engineer",
				});
			},
			forwardFillFrame: async (msg) => {
				fillCalls.push(msg);
				return { ok: true };
			},
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);

		const started = await orchestrator.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;
		expect(started.status).toBe("running");
		expect(started.items[0]?.status).toBe("opening");

		// Pause while tab1 is still opening
		const paused = await orchestrator.pauseQueue();
		expect(paused.status).toBe("paused");
		expect(paused.items[0]?.status).toBe("opening");

		// Tab finishes loading while paused -> MUST NOT scan, mark filling, or dispatch FILL_FRAME
		tabStatus = "complete";
		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		expect(scanCalls).toHaveLength(0);
		expect(fillCalls).toHaveLength(0);
		const stillPaused = await orchestrator.getState();
		expect(stillPaused.status).toBe("paused");
		expect(stillPaused.items[0]?.status).toBe("opening");

		// Resume queue -> MUST immediately scan already-loaded tab1 and advance to filling without waiting for timeout
		const resumed = await orchestrator.resumeQueue();
		expect(resumed.status).toBe("running");
		expect(resumed.items[0]?.status).toBe("filling");
		expect(scanCalls).toEqual([tab1]);
		expect(fillCalls).toHaveLength(1);
		expect(fillCalls[0]).toMatchObject({ type: "FILL_FRAME", tabId: tab1, frameId: 0 });
	});
});

describe("TabQueueView single-writer and storage.onChanged integration", () => {
	it("routes pause/resume through background messages and reflects chrome.storage.onChanged live", async () => {
		const happyWindow = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevNavigator = globalThis.navigator;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;

		(globalThis as { window: unknown }).window = happyWindow;
		(globalThis as { document: unknown }).document = happyWindow.document;
		(globalThis as { navigator: unknown }).navigator = happyWindow.navigator;
		(globalThis as { HTMLElement: unknown }).HTMLElement = happyWindow.HTMLElement;
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

		type StorageChangeListener = (
			changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
			areaName: string,
		) => void;
		const storageListeners = new Set<StorageChangeListener>();
		const baseBackend = createMemoryStorageBackend();
		let directUiWriteAttempted = false;
		let inBackgroundHandler = false;

		const reactiveBackend: StorageBackend = {
			get: (keys) => baseBackend.get(keys),
			set: async (items) => {
				if (STORAGE_KEYS.queueState in items && !inBackgroundHandler) {
					directUiWriteAttempted = true;
				}
				const keys = Object.keys(items);
				const prev = await baseBackend.get(keys);
				await baseBackend.set(items);
				const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
				for (const key of keys) {
					changes[key] = { oldValue: prev[key], newValue: structuredClone(items[key]) };
				}
				for (const listener of storageListeners) {
					listener(changes, "local");
				}
			},
			remove: (keys) => baseBackend.remove(keys),
			clear: () => baseBackend.clear(),
		};

		const store = createLocalStore(reactiveBackend);
		const mockChrome = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mockChrome.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});
		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mockChrome.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async () => makeScanResult({ company: "Acme Corp", role: "Data Engineer" }),
			forwardFillFrame: async () => ({ ok: true }),
		});

		const sentMessages: string[] = [];
		const runAsBackground = async <T>(fn: () => Promise<T>): Promise<T> => {
			inBackgroundHandler = true;
			try {
				return await fn();
			} finally {
				inBackgroundHandler = false;
			}
		};

		(globalThis as { chrome?: unknown }).chrome = {
			storage: {
				local: reactiveBackend,
				onChanged: {
					addListener: (fn: StorageChangeListener) => storageListeners.add(fn),
					removeListener: (fn: StorageChangeListener) => storageListeners.delete(fn),
				},
			},
			runtime: {
				sendMessage: async (msg: { type: string; urls?: string[]; itemId?: string }) => {
					sentMessages.push(msg.type);
					return runAsBackground(async () => {
						switch (msg.type) {
							case "QUEUE_ADD_URLS":
								return { ok: true, state: await orchestrator.addUrls(msg.urls ?? []) };
							case "QUEUE_START":
								return { ok: true, state: await orchestrator.startQueue() };
							case "QUEUE_PAUSE":
								return { ok: true, state: await orchestrator.pauseQueue() };
							case "QUEUE_RESUME":
								return { ok: true, state: await orchestrator.resumeQueue() };
							case "QUEUE_CLEAR":
								return { ok: true, state: await orchestrator.clearQueue() };
							case "QUEUE_REMOVE_ITEM":
								return { ok: true, state: await orchestrator.removeItem(msg.itemId ?? "") };
							case "QUEUE_GET_STATE":
								return { ok: true, state: await orchestrator.getState() };
							default:
								return { ok: false };
						}
					});
				},
			},
		};

		const { createRoot } = await import("react-dom/client");
		const container = happyWindow.document.createElement("div");
		happyWindow.document.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		const findButton = (label: string): HTMLButtonElement => {
			const buttons = Array.from(container.querySelectorAll("button"));
			const match = buttons.find((btn) => btn.textContent?.trim().includes(label));
			if (!match) throw new Error(`Button "${label}" not found`);
			return match as unknown as HTMLButtonElement;
		};

		const { localStore: singletonLocalStore } = await import("../../src/core/storage");
		const origGetProfile = singletonLocalStore.getProfile;
		const origGetSettings = singletonLocalStore.getSettings;
		try {
			const readyProfile = await store.getProfile();
			const hydratedProfile = {
				...readyProfile,
				personal: {
					...readyProfile.personal,
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					country: "United States",
				},
				workAuthorization: {
					...readyProfile.workAuthorization,
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			};
			singletonLocalStore.getProfile = async () => hydratedProfile;
			singletonLocalStore.getSettings = async () => ExtensionSettingsSchema.parse({});
			// Seed 2 URLs via background orchestrator before mount
			await runAsBackground(() =>
				orchestrator.addUrls([
					"https://boards.greenhouse.io/acme/jobs/1",
					"https://jobs.lever.co/beta/2",
				]),
			);

			await act(async () => {
				root.render(createElement(TabQueueView));
				await Promise.resolve();
			});
			await act(async () => {
				await new Promise((r) => setTimeout(r, 10));
			});

			expect(container.textContent).toContain("Queue (2 items)");

			// Click Start -> routes QUEUE_START to background
			await act(async () => {
				findButton("Start").click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(sentMessages).toContain("QUEUE_START");
			expect(container.textContent).toContain("Running");
			expect(container.textContent).not.toContain("RUNNING");

			// Tab 1 finishes loading while running -> scans and begins filling
			const tab1 = (await orchestrator.getState()).items[0]?.tabId ?? -1;
			await act(async () => {
				await runAsBackground(async () => {
					await orchestrator.handleTabUpdated(tab1, { status: "complete" });
				});
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(container.textContent).toContain("Acme Corp — Data Engineer");

			// Click Pause -> routes QUEUE_PAUSE to background
			await act(async () => {
				findButton("Pause").click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(sentMessages).toContain("QUEUE_PAUSE");
			expect(container.textContent).toContain("Paused");
			expect(container.textContent).not.toContain("PAUSED");

			// In-flight Tab 1 finishes filling while paused -> UI updates live via chrome.storage.onChanged
			await act(async () => {
				await runAsBackground(async () => {
					await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab1 }));
				});
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(container.textContent).toContain("Acme Corp — Data Engineer");
			expect(container.textContent).toContain("Filled");

			// Click Resume -> routes QUEUE_RESUME without mutating localStore directly!
			await act(async () => {
				findButton("Resume").click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(sentMessages).toContain("QUEUE_RESUME");
			expect((await orchestrator.getState()).status).toBe("running");
			expect(mockChrome.alarmsCreated.some((a) => a.name === QUEUE_ALARM_NAME)).toBe(true);
			expect(container.textContent).toContain("Running");
			expect(container.textContent).not.toContain("RUNNING");

			// Click remove button on first item -> routes QUEUE_REMOVE_ITEM to background
			const removeBtn = container.querySelector(
				'button[aria-label^="Remove "]',
			) as HTMLButtonElement | null;
			expect(removeBtn).not.toBeNull();
			await act(async () => {
				removeBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(sentMessages).toContain("QUEUE_REMOVE_ITEM");
			expect(container.textContent).toContain("Queue (1 item)");

			// Verify single-writer invariant: TabQueueView never wrote directly to storage
			expect(directUiWriteAttempted).toBe(false);
		} finally {
			singletonLocalStore.getProfile = origGetProfile;
			singletonLocalStore.getSettings = origGetSettings;
			await act(async () => {
				root.unmount();
			});
			(globalThis as { window: unknown }).window = prevWindow;
			(globalThis as { document: unknown }).document = prevDocument;
			(globalThis as { navigator: unknown }).navigator = prevNavigator;
			(globalThis as { HTMLElement: unknown }).HTMLElement = prevHTMLElement;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
			(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
		}
	});
});

describe("queue recovery actions and guarded transitions", () => {
	it("supports retryItem, skipItem, markItemSubmitted, and markTabFilled reconciliation on needs_user_check and failed items", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/stripe/jobs/1",
			"https://jobs.lever.co/linear/2",
			"https://boards.greenhouse.io/figma/jobs/3",
		]);

		const s1 = await engine.startQueue();
		const tab1 = s1.items[0]?.tabId ?? -1;
		const id1 = s1.items[0]?.id ?? "";
		const id2 = s1.items[1]?.id ?? "";

		// Item 1 hits login wall -> badge "1", schedules Item 2
		await engine.markTabNeedsUserCheck(tab1, "Sign-in required");
		expect(mock.badgeTexts.at(-1)).toBe("1");

		// Open Item 2 (now in-flight)
		const s2 = await engine.processNextAlarm();
		const tab2 = s2.items[1]?.tabId ?? -1;
		expect(s2.items[1]?.status).toBe("opening");

		// User resolves Item 1 manually and completes autofill -> transitions to filled, clears reason,
		// decrements badge, and does NOT disrupt Item 2's in-flight opening state.
		const afterResolve1 = await engine.markTabFilled(tab1);
		expect(afterResolve1.items[0]?.status).toBe("filled");
		expect(afterResolve1.items[0]?.reason).toBe("");
		expect(afterResolve1.items[1]?.status).toBe("opening");
		expect(mock.badgeTexts.at(-1)).toBe("");

		// Mark Item 1 submitted by URL
		const afterSubmitted1 = await engine.markItemSubmitted(
			"",
			"https://boards.greenhouse.io/stripe/jobs/1/",
		);
		expect(afterSubmitted1.items[0]?.status).toBe("submitted");

		// Item 2 fails -> skip Item 2 -> schedules Item 3
		await engine.markTabFailed(tab2, "Could not scan job page.");
		const afterSkip2 = await engine.skipItem(id2);
		expect(afterSkip2.items[1]?.status).toBe("skipped");
		expect(afterSkip2.items[1]?.reason).toBe("");

		// Retry skipped Item 2 -> resets to pending with cleared tabId
		const retryResult2 = await engine.retryItem(id2);
		expect(retryResult2.outcome).toBe("queued_running");
		const afterRetry2 = retryResult2.state;
		expect(afterRetry2.items[1]?.status).toBe("pending");
		expect(afterRetry2.items[1]?.tabId).toBeNull();
		expect(afterRetry2.items[1]?.reason).toBe("");

		// Mark Item 1 done by ID is idempotent
		const afterMarkDone1 = await engine.markItemSubmitted(id1);
		expect(afterMarkDone1.items[0]?.status).toBe("submitted");
	});

	it("guards tabs.create and tabs.group/tabGroups.update failures without getting stuck", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		let createCallCount = 0;

		const guardedChromeApi: QueueChromeApi = {
			...mock.chromeApi,
			tabs: {
				create: async (props) => {
					createCallCount += 1;
					if (createCallCount === 1) {
						throw new Error("Tab creation blocked");
					}
					return mock.chromeApi.tabs.create(props);
				},
				group: async () => {
					throw new Error("Tab groups unavailable");
				},
			},
			tabGroups: {
				update: async () => {
					throw new Error("Tab group update failed");
				},
			},
		};

		const engine = createTabQueueEngine({
			store,
			chromeApi: guardedChromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);

		// Item 1 fails tabs.create -> marked failed with readable reason and schedules Item 2
		const afterFirst = await engine.startQueue();
		expect(afterFirst.items[0]?.status).toBe("failed");
		expect(afterFirst.items[0]?.reason).toContain("Could not open job tab");
		expect(afterFirst.status).toBe("running");
		expect(mock.alarmsCreated.at(-1)?.name).toBe(QUEUE_ALARM_NAME);

		// Item 2 opens despite tabs.group throwing -> falls back to ungrouped tab (groupId: null)
		const afterSecond = await engine.processNextAlarm();
		expect(afterSecond.items[1]?.status).toBe("opening");
		expect(afterSecond.items[1]?.tabId).toBe(100);
		expect(afterSecond.groupId).toBeNull();
	});

	it("reconciles needs_user_check/failed tabs on handleFillComplete and marks failed on scanTab error", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async (tabId) => {
				if (tabId === 100) {
					throw new Error("No tab with id 100");
				}
				return makeScanResult({ hasLoginWall: true, fieldCount: 2 });
			},
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);

		// Tab 1 (100): scanTab throws -> marked failed and schedules Tab 2
		const s1 = await orchestrator.startQueue();
		const tab1 = s1.items[0]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		const afterScanErr = await orchestrator.getState();
		expect(afterScanErr.items[0]?.status).toBe("failed");
		expect(afterScanErr.items[0]?.reason).toContain("Could not scan job page");
		expect(afterScanErr.status).toBe("running");

		// Tab 2 (101): login wall -> needs_user_check -> completes queue
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const tab2 = (await orchestrator.getState()).items[1]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab2, { status: "complete" });
		expect((await orchestrator.getState()).items[1]?.status).toBe("needs_user_check");

		// User solves login wall on Tab 2 and runs autofill -> handleFillComplete transitions to filled
		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab2 }));
		const resolved2 = await orchestrator.getState();
		expect(resolved2.items[1]?.status).toBe("filled");
		expect(resolved2.items[1]?.reason).toBe("");
		expect(mock.badgeTexts.at(-1)).toBe("");

		// User also runs autofill on previously failed Tab 1 -> handleFillComplete transitions to filled
		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab1 }));
		const resolved1 = await orchestrator.getState();
		expect(resolved1.items[0]?.status).toBe("filled");
		expect(resolved1.items[0]?.reason).toBe("");
	});

	it("transitions matching queue item to submitted on UPDATE_APPLICATION_STATUS", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const backend = createMemoryStorageBackend();

		(globalThis as { chrome?: unknown }).chrome = {
			storage: { local: backend },
			alarms: {
				create: async () => {},
				clear: async () => true,
				onAlarm: { addListener: () => {} },
			},
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			runtime: {
				onInstalled: { addListener: () => {} },
				onMessage: { addListener: () => {} },
				onConnect: { addListener: () => {} },
			},
			tabs: {
				onUpdated: { addListener: () => {} },
				onRemoved: { addListener: () => {} },
				query: async () => [],
			},
			commands: { onCommand: { addListener: () => {} } },
		};

		const { localStore } = await import("../../src/core/storage");
		const prevGetHistory = localStore.getHistory;
		const prevSetHistory = localStore.setHistory;
		const prevGetQueueState = localStore.getQueueState;
		const prevSetQueueState = localStore.setQueueState;
		const testStore = createLocalStore(backend);

		try {
			localStore.getHistory = () => testStore.getHistory();
			localStore.setHistory = (next) => testStore.setHistory(next);
			localStore.getQueueState = () => testStore.getQueueState();
			localStore.setQueueState = (next) => testStore.setQueueState(next);

			const { handleUpdateApplicationStatus } = await import("../../src/entrypoints/background");
			const jobUrl = "https://boards.greenhouse.io/vercel/jobs/3847192";
			const nowIso = new Date().toISOString();

			await localStore.setHistory({
				schemaVersion: 2,
				entries: [
					{
						id: "hist-1",
						canonicalUrl: jobUrl,
						rawUrl: jobUrl,
						jobKey: "greenhouse:vercel:3847192",
						roleFingerprint: "vercel:design engineer",
						company: "Vercel",
						role: "Design Engineer",
						atsPlatform: "greenhouse",
						resumeVariantId: null,
						status: "filled",
						createdAt: nowIso,
						updatedAt: nowIso,
						notes: "",
						jobDescription: "",
						matchScore: null,
					},
				],
			});
			await localStore.setQueueState({
				schemaVersion: 2,
				groupId: null,
				activeIndex: 0,
				status: "completed",
				nextRunAt: null,
				items: [
					{
						id: "q-vercel",
						url: jobUrl,
						canonicalUrl: jobUrl,
						company: "Vercel",
						role: "Design Engineer",
						atsPlatform: "greenhouse",
						tabId: 42,
						status: "filled",
						reason: "",
						hasCompletedFill: true,
						updatedAt: nowIso,
					},
				],
			});

			const res = await handleUpdateApplicationStatus({
				type: "UPDATE_APPLICATION_STATUS",
				entryId: "hist-1",
				status: "submitted",
			});

			expect(res.ok).toBe(true);
			const updatedQueue = await localStore.getQueueState();
			expect(updatedQueue.items[0]?.status).toBe("submitted");
		} finally {
			localStore.getHistory = prevGetHistory;
			localStore.setHistory = prevSetHistory;
			localStore.getQueueState = prevGetQueueState;
			localStore.setQueueState = prevSetQueueState;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	it("renders contextual row recovery actions, reports skipped URL counts, and shows retryable inline error banner on failure", async () => {
		const happyWindow = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevNavigator = globalThis.navigator;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;

		(globalThis as { window: unknown }).window = happyWindow;
		(globalThis as { document: unknown }).document = happyWindow.document;
		(globalThis as { navigator: unknown }).navigator = happyWindow.navigator;
		(globalThis as { HTMLElement: unknown }).HTMLElement = happyWindow.HTMLElement;
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

		const nowIso = new Date().toISOString();
		let currentState: QueueState = {
			schemaVersion: 2,
			groupId: null,
			activeIndex: 0,
			status: "paused",
			nextRunAt: null,
			items: [
				{
					id: "item-check",
					url: "https://boards.greenhouse.io/stripe/jobs/1",
					canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/1",
					company: "Stripe",
					role: "Staff Frontend Engineer",
					atsPlatform: "greenhouse",
					tabId: 10,
					status: "needs_user_check",
					reason: "Sign-in required",
					hasCompletedFill: false,
					updatedAt: nowIso,
				},
				{
					id: "item-failed",
					url: "https://jobs.lever.co/linear/2",
					canonicalUrl: "https://jobs.lever.co/linear/2",
					company: "Linear",
					role: "Product Engineer",
					atsPlatform: "lever",
					tabId: 11,
					status: "failed",
					reason: "Could not scan job page.",
					hasCompletedFill: false,
					updatedAt: nowIso,
				},
				{
					id: "item-filled",
					url: "https://boards.greenhouse.io/figma/jobs/3",
					canonicalUrl: "https://boards.greenhouse.io/figma/jobs/3",
					company: "Figma",
					role: "Senior Systems Engineer",
					atsPlatform: "greenhouse",
					tabId: 12,
					status: "filled",
					reason: "",
					hasCompletedFill: true,
					updatedAt: nowIso,
				},
				{
					id: "item-skipped",
					url: "https://jobs.lever.co/notion/4",
					canonicalUrl: "https://jobs.lever.co/notion/4",
					company: "Notion",
					role: "Full Stack Engineer",
					atsPlatform: "lever",
					tabId: null,
					status: "skipped",
					reason: "",
					hasCompletedFill: false,
					updatedAt: nowIso,
				},
			],
		};

		const sentMessages: Array<{ type: string; itemId?: string; urls?: string[] }> = [];
		let failNextResume = true;

		(globalThis as { chrome?: unknown }).chrome = {
			storage: {
				local: createMemoryStorageBackend(),
				onChanged: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
			runtime: {
				sendMessage: async (msg: { type: string; itemId?: string; urls?: string[] }) => {
					sentMessages.push(msg);
					if (msg.type === "QUEUE_GET_STATE") {
						return { ok: true, state: currentState };
					}
					if (msg.type === "QUEUE_RESUME") {
						if (failNextResume) {
							failNextResume = false;
							throw new Error("Could not establish connection");
						}
						currentState = { ...currentState, status: "paused" };
						return { ok: true, state: { ...currentState, status: "running" } };
					}
					if (msg.type === "QUEUE_ADD_URLS") {
						const existing = new Set(currentState.items.map((item) => item.url));
						const added = (msg.urls ?? [])
							.filter((url) => !existing.has(url))
							.map((url, idx) => ({
								id: `added-${idx}`,
								url,
								canonicalUrl: url,
								company: "",
								role: "",
								atsPlatform: "custom" as const,
								tabId: null,
								status: "pending" as const,
								reason: "",
								hasCompletedFill: false,
								updatedAt: nowIso,
							}));
						currentState = { ...currentState, items: [...currentState.items, ...added] };
						return { ok: true, state: currentState };
					}
					if (msg.type === "QUEUE_RETRY_ITEM") {
						currentState = {
							...currentState,
							items: currentState.items.map((item) =>
								item.id === msg.itemId
									? { ...item, status: "pending" as const, tabId: null, reason: "" }
									: item,
							),
						};
						return { ok: true, state: currentState };
					}
					if (msg.type === "QUEUE_SKIP_ITEM") {
						currentState = {
							...currentState,
							items: currentState.items.map((item) =>
								item.id === msg.itemId ? { ...item, status: "skipped" as const, reason: "" } : item,
							),
						};
						return { ok: true, state: currentState };
					}
					if (msg.type === "QUEUE_MARK_SUBMITTED") {
						currentState = {
							...currentState,
							items: currentState.items.map((item) =>
								item.id === msg.itemId
									? { ...item, status: "submitted" as const, reason: "" }
									: item,
							),
						};
						return { ok: true, state: currentState };
					}
					return { ok: false, error: "Unsupported" };
				},
			},
		};

		const { createRoot } = await import("react-dom/client");
		const container = happyWindow.document.createElement("div");
		happyWindow.document.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		const getRowButtons = (rowIdx: number): string[] => {
			const rows = Array.from(container.querySelectorAll("li"));
			const row = rows[rowIdx];
			if (!row) return [];
			return Array.from(row.querySelectorAll("button"))
				.map((btn) => btn.textContent?.trim() || btn.getAttribute("aria-label") || "")
				.filter(Boolean);
		};

		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Alex",
				lastName: "Morgan",
				email: "alex@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Primary Resume",
					fileName: "resume.pdf",
					blobKey: "blob-1",
					mimeType: "application/pdf",
					sizeBytes: 1024,
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		const tabQueueProps: TabQueueViewProps = {
			profile: readyProfile,
			settings: ExtensionSettingsSchema.parse({}),
		};

		try {
			await act(async () => {
				root.render(createElement<TabQueueViewProps>(TabQueueView, tabQueueProps));
				await new Promise((r) => setTimeout(r, 15));
			});

			// Row 0 (needs_user_check): Retry, Skip, Mark Done, Open Tab, Remove
			const row0Buttons = getRowButtons(0);
			expect(row0Buttons).toContain("Retry");
			expect(row0Buttons).toContain("Skip");
			expect(row0Buttons).toContain("Mark Done");
			expect(row0Buttons).toContain("Open Tab");

			// Row 1 (failed): Retry, Skip, Mark Done, Open Tab, Remove
			const row1Buttons = getRowButtons(1);
			expect(row1Buttons).toContain("Retry");
			expect(row1Buttons).toContain("Skip");
			expect(row1Buttons).toContain("Mark Done");
			expect(row1Buttons).toContain("Open Tab");

			// Row 2 (filled): Mark Done, Open Tab, Remove (no Retry/Skip)
			const row2Buttons = getRowButtons(2);
			expect(row2Buttons).not.toContain("Retry");
			expect(row2Buttons).not.toContain("Skip");
			expect(row2Buttons).toContain("Mark Done");
			expect(row2Buttons).toContain("Open Tab");

			// Row 3 (skipped): Retry, Open Tab, Remove (no Skip/Mark Done)
			const row3Buttons = getRowButtons(3);
			expect(row3Buttons).toContain("Retry");
			expect(row3Buttons).not.toContain("Skip");
			expect(row3Buttons).not.toContain("Mark Done");

			// Click Skip on row 0 -> sends QUEUE_SKIP_ITEM
			const row0 = container.querySelectorAll("li")[0];
			const skipBtn = Array.from(row0?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent?.trim() === "Skip",
			) as HTMLButtonElement | undefined;
			await act(async () => {
				skipBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(
				sentMessages.some((m) => m.type === "QUEUE_SKIP_ITEM" && m.itemId === "item-check"),
			).toBe(true);

			// Click Mark Done on row 2 (filled) -> sends QUEUE_MARK_SUBMITTED and shows Submitted pill
			const row2 = container.querySelectorAll("li")[2];
			const markDoneBtn = Array.from(row2?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent?.trim() === "Mark Done",
			) as HTMLButtonElement | undefined;
			await act(async () => {
				markDoneBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(
				sentMessages.some((m) => m.type === "QUEUE_MARK_SUBMITTED" && m.itemId === "item-filled"),
			).toBe(true);
			expect(container.textContent).toContain("Submitted");

			// Click Retry on row 3 (skipped) -> sends QUEUE_RETRY_ITEM
			const row3 = container.querySelectorAll("li")[3];
			const retryRowBtn = Array.from(row3?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent?.trim() === "Retry",
			) as HTMLButtonElement | undefined;
			await act(async () => {
				retryRowBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(
				sentMessages.some((m) => m.type === "QUEUE_RETRY_ITEM" && m.itemId === "item-skipped"),
			).toBe(true);

			// Paste mixed valid, invalid, and duplicate URLs -> toast shows exact counts
			const textarea = container.querySelector("textarea") as HTMLTextAreaElement | null;
			expect(textarea).not.toBeNull();
			const valueSetter = Object.getOwnPropertyDescriptor(
				happyWindow.HTMLTextAreaElement.prototype,
				"value",
			)?.set;
			await act(async () => {
				if (textarea && valueSetter) {
					valueSetter.call(
						textarea,
						[
							"https://boards.greenhouse.io/newco/jobs/101",
							"https://boards.greenhouse.io/newco/jobs/101",
							"not-a-url",
							"ftp://invalid.example.com/job",
							"https://boards.greenhouse.io/stripe/jobs/1",
						].join("\n"),
					);
					textarea.dispatchEvent(
						new happyWindow.Event("input", { bubbles: true }) as unknown as Event,
					);
					textarea.dispatchEvent(
						new happyWindow.Event("change", { bubbles: true }) as unknown as Event,
					);
				}
				await new Promise((r) => setTimeout(r, 10));
			});

			const addBtn = Array.from(container.querySelectorAll("button")).find((b) =>
				b.textContent?.trim().includes("Add to Queue"),
			) as HTMLButtonElement | undefined;
			await act(async () => {
				addBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(container.textContent).toContain(
				"Added 1 job. Skipped 2 invalid lines and 2 duplicates.",
			);

			// Trigger Resume while background rejects -> inline error banner appears with Retry button
			const resumeBtn = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Resume",
			) as HTMLButtonElement | undefined;
			await act(async () => {
				resumeBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});
			const alertBanner = container.querySelector('[role="alert"]');
			expect(alertBanner).not.toBeNull();
			expect(alertBanner?.textContent).toContain("Could not reach PipoApply to resume the queue.");
			expect(alertBanner?.textContent).not.toContain("Could not establish connection");
			expect(alertBanner?.textContent).not.toContain("background worker");

			// Click Retry inside error banner -> succeeds and clears banner
			const bannerRetryBtn = Array.from(alertBanner?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent?.trim() === "Retry",
			) as HTMLButtonElement | undefined;
			expect(bannerRetryBtn).not.toBeUndefined();
			await act(async () => {
				bannerRetryBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(container.querySelector('[role="alert"]')).toBeNull();
			expect(container.textContent).toContain("Running");
			expect(container.textContent).not.toContain("RUNNING");
		} finally {
			await act(async () => {
				root.unmount();
			});
			(globalThis as { window: unknown }).window = prevWindow;
			(globalThis as { document: unknown }).document = prevDocument;
			(globalThis as { navigator: unknown }).navigator = prevNavigator;
			(globalThis as { HTMLElement: unknown }).HTMLElement = prevHTMLElement;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
			(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
		}
	});
});

describe("backgroundQueueOrchestrator gateOverridden handling", () => {
	it("marks a gated queued tab as filled when gateOverridden is true and no other blockers exist, while keeping non-overridden gated tabs in needs_user_check", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async () =>
				makeScanResult({
					hasCaptcha: true,
					gateSeverity: "blocking",
					gateReasons: ["recaptcha"],
				}),
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/override-1"]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;

		// Initial scan hits CAPTCHA gate -> tab transitions to needs_user_check
		await orchestrator.handleTabUpdated(tabId, { status: "complete" });
		const gatedState = await orchestrator.getState();
		expect(gatedState.items[0]?.status).toBe("needs_user_check");

		// Unoverridden FILL_COMPLETE with hasCaptcha: true stays in needs_user_check
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				filledCount: 5,
				totalCount: 5,
				hasCaptcha: true,
				blockedByGate: false,
			}),
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("needs_user_check");

		// Fill Anyway override (gateOverridden: true) with no missing/review fields transitions to filled
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				filledCount: 5,
				totalCount: 5,
				hasCaptcha: true,
				hasLoginWall: false,
				blockedByGate: false,
				gateOverridden: true,
			}),
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");
	});
});

describe("serialized queue mutations, tab rebinding, and single-channel FILL_COMPLETE", () => {
	it("serializes concurrent engine mutations so overlapping operations never lose updates or double-schedule alarms", async () => {
		const baseBackend = createMemoryStorageBackend();
		// Inject artificial async latency on get/set to expose any unlocked read-modify-write race.
		const delayedBackend: StorageBackend = {
			get: async (keys) => {
				await new Promise((resolve) => setTimeout(resolve, 5));
				return baseBackend.get(keys);
			},
			set: async (items) => {
				await new Promise((resolve) => setTimeout(resolve, 5));
				return baseBackend.set(items);
			},
			remove: (keys) => baseBackend.remove(keys),
			clear: () => baseBackend.clear(),
		};

		const store = createLocalStore(delayedBackend);
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
			"https://boards.greenhouse.io/gamma/jobs/3",
			"https://jobs.lever.co/delta/4",
		]);
		const started = await engine.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;
		const item2Id = started.items[1]?.id ?? "";
		const item3Id = started.items[2]?.id ?? "";

		// Fire concurrent mutations simultaneously:
		// - markTabFilled(tab1) transitions item 0 and schedules next alarm
		// - skipItem(item2Id) skips item 1
		// - removeItem(item3Id) removes item 2
		// - addUrls adds a 5th URL
		await Promise.all([
			engine.markTabFilled(tab1),
			engine.skipItem(item2Id),
			engine.removeItem(item3Id),
			engine.addUrls(["https://boards.greenhouse.io/epsilon/jobs/5"]),
		]);

		const finalState = await engine.getState();
		expect(finalState.items).toHaveLength(4);
		expect(finalState.items.find((i) => i.tabId === tab1)?.status).toBe("filled");
		expect(finalState.items.find((i) => i.id === item2Id)?.status).toBe("skipped");
		expect(finalState.items.find((i) => i.id === item3Id)).toBeUndefined();
		expect(finalState.items.some((i) => i.url.endsWith("/jobs/5"))).toBe(true);
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);
	});

	it("rebinds item.tabId when reopening a closed tab via openItemTab so subsequent autofills reconcile", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const updatedTabs: number[] = [];
		const closedTabIds = new Set<number>();

		const chromeApi: QueueChromeApi = {
			...mock.chromeApi,
			tabs: {
				...mock.chromeApi.tabs,
				update: async (tabId) => {
					if (closedTabIds.has(tabId)) {
						throw new Error(`No tab with id: ${tabId}`);
					}
					updatedTabs.push(tabId);
					return { id: tabId };
				},
			},
		};

		const engine = createTabQueueEngine({
			store,
			chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});
		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async () => makeScanResult({ hasLoginWall: true, fieldCount: 2 }),
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/rebind-1"]);
		const started = await orchestrator.startQueue();
		const itemId = started.items[0]?.id ?? "";
		const originalTabId = started.items[0]?.tabId ?? -1;

		// Scan hits login wall -> needs_user_check, badge "1"
		await orchestrator.handleTabUpdated(originalTabId, { status: "complete" });
		expect((await orchestrator.getState()).items[0]?.status).toBe("needs_user_check");
		expect(mock.badgeTexts.at(-1)).toBe("1");

		// 1. Open Tab while original tab is still open -> focuses existing tab, does NOT create new tab
		const focused = await orchestrator.openItemTab(itemId);
		expect(updatedTabs).toEqual([originalTabId]);
		expect(focused.items[0]?.tabId).toBe(originalTabId);
		expect(mock.createdTabs).toHaveLength(1);

		// 2. Close original tab, then click Open Tab -> creates fresh active tab and rebinds item.tabId
		closedTabIds.add(originalTabId);
		const reopened = await orchestrator.openItemTab(itemId);
		const reboundTabId = reopened.items[0]?.tabId ?? -1;
		expect(reboundTabId).not.toBe(originalTabId);
		expect(mock.createdTabs.at(-1)).toEqual({
			id: reboundTabId,
			url: "https://boards.greenhouse.io/acme/jobs/rebind-1",
			active: true,
		});
		expect(reopened.items[0]?.status).toBe("needs_user_check");

		// 3. Subsequent autofill on the reopened tab reconciles the queue item to filled and clears badge
		await orchestrator.handleFillComplete(
			makeFillComplete({ tabId: reboundTabId, fillRunId: "run-rebound-1" }),
		);
		const afterFill = await orchestrator.getState();
		expect(afterFill.items[0]?.status).toBe("filled");
		expect(afterFill.items[0]?.reason).toBe("");
		expect(mock.badgeTexts.at(-1)).toBe("");
	});

	it("routes Open Tab in TabQueueView through QUEUE_OPEN_ITEM_TAB background message", async () => {
		const happyWindow = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevNavigator = globalThis.navigator;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;

		(globalThis as { window: unknown }).window = happyWindow;
		(globalThis as { document: unknown }).document = happyWindow.document;
		(globalThis as { navigator: unknown }).navigator = happyWindow.navigator;
		(globalThis as { HTMLElement: unknown }).HTMLElement = happyWindow.HTMLElement;
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

		const sentMessages: Array<{ type: string; itemId?: string }> = [];
		let currentState: QueueState = {
			schemaVersion: 2,
			groupId: null,
			activeIndex: 0,
			status: "completed",
			nextRunAt: null,
			items: [
				{
					id: "item-reopen-1",
					url: "https://boards.greenhouse.io/acme/jobs/99",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/99",
					company: "Acme",
					role: "Engineer",
					atsPlatform: "greenhouse",
					tabId: 10,
					status: "needs_user_check",
					reason: "Tab closed",
					hasCompletedFill: false,
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		};

		(globalThis as { chrome?: unknown }).chrome = {
			storage: {
				local: createMemoryStorageBackend(),
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				sendMessage: async (msg: { type: string; itemId?: string }) => {
					sentMessages.push(msg);
					if (msg.type === "QUEUE_GET_STATE") {
						return { ok: true, state: currentState };
					}
					if (msg.type === "QUEUE_OPEN_ITEM_TAB") {
						currentState = {
							...currentState,
							items: currentState.items.map((item) =>
								item.id === msg.itemId ? { ...item, tabId: 777 } : item,
							),
						};
						return { ok: true, state: currentState };
					}
					return { ok: false };
				},
			},
		};

		const { createRoot } = await import("react-dom/client");
		const container = happyWindow.document.createElement("div");
		happyWindow.document.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(createElement(TabQueueView));
				await new Promise((r) => setTimeout(r, 15));
			});

			const openBtn = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Open Tab",
			) as HTMLButtonElement | undefined;
			expect(openBtn).toBeDefined();

			await act(async () => {
				openBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});

			expect(sentMessages).toContainEqual({
				type: "QUEUE_OPEN_ITEM_TAB",
				itemId: "item-reopen-1",
			});
		} finally {
			await act(async () => {
				root.unmount();
			});
			(globalThis as { window: unknown }).window = prevWindow;
			(globalThis as { document: unknown }).document = prevDocument;
			(globalThis as { navigator: unknown }).navigator = prevNavigator;
			(globalThis as { HTMLElement: unknown }).HTMLElement = prevHTMLElement;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
			(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
		}
	});

	it("routes resolved FillCompleteMessage from forwardFillFrame through handleFillComplete and deduplicates broadcasts by fillRunId", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async () => makeScanResult(),
			forwardFillFrame: async (msg) =>
				makeFillComplete({
					tabId: msg.tabId,
					fillRunId: "run-single-1",
					filledCount: 5,
					totalCount: 5,
				}),
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);
		const started = await orchestrator.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;

		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		// Resolved FillCompleteMessage transitions immediately on the same turn
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);

		// Concurrent duplicate broadcasts with the same fillRunId are deduplicated (still 1 alarm)
		const completeMsg = makeFillComplete({
			tabId: tab1,
			fillRunId: "run-single-1",
			filledCount: 5,
			totalCount: 5,
		});
		await Promise.all([
			orchestrator.handleFillComplete(completeMsg, tab1),
			orchestrator.handleFillComplete(completeMsg, tab1),
		]);

		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);
	});

	it("handles early-exit FILL_COMPLETE payloads (incomplete profile and gate-blocked) immediately and deduplicates broadcasts", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async () => makeScanResult(),
			forwardFillFrame: async (msg) =>
				msg.tabId === 100
					? makeFillComplete({
							tabId: msg.tabId,
							fillRunId: "run-profile-blocked",
							filledCount: 0,
							totalCount: 5,
							error: "Complete your profile first.",
						})
					: makeFillComplete({
							tabId: msg.tabId,
							fillRunId: "run-gate-blocked",
							filledCount: 0,
							totalCount: 5,
							hasCaptcha: true,
							blockedByGate: true,
						}),
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);
		const s1 = await orchestrator.startQueue();
		const tab1 = s1.items[0]?.tabId ?? -1;

		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		expect((await orchestrator.getState()).items[0]?.status).toBe("needs_user_check");
		expect((await orchestrator.getState()).items[0]?.reason).toBe("Complete your profile first.");
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);

		// Subsequent runtime broadcast with the same fillRunId is deduplicated
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId: tab1,
				fillRunId: "run-profile-blocked",
				filledCount: 0,
				totalCount: 5,
				error: "Complete your profile first.",
			}),
			tab1,
		);
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);

		// Tab 2: gate-blocked early exit
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const tab2 = (await orchestrator.getState()).items[1]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab2, { status: "complete" });
		expect((await orchestrator.getState()).items[1]?.status).toBe("needs_user_check");
		expect((await orchestrator.getState()).items[1]?.reason).toBe("CAPTCHA detected");
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId: tab2,
				fillRunId: "run-gate-blocked",
				filledCount: 0,
				totalCount: 5,
				hasCaptcha: true,
				blockedByGate: true,
			}),
			tab2,
		);
		expect((await orchestrator.getState()).status).toBe("completed");
	});
});

describe("event-driven SPA readiness and explicit fill error handling", () => {
	it("transitions immediately to needs_user_check, clears timeout alarm, and schedules next item when forwardFillFrame resolves with an error object", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async () => makeScanResult(),
			forwardFillFrame: async () => ({ error: "No active tab found." }),
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);
		const started = await orchestrator.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;

		await orchestrator.handleTabUpdated(tab1, { status: "complete" });

		const state = await orchestrator.getState();
		expect(state.items[0]?.status).toBe("needs_user_check");
		expect(state.items[0]?.reason).toBe("No active tab found.");
		expect(mock.alarmsCleared).toContain(QUEUE_TIMEOUT_ALARM_NAME);
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);
	});

	it("broadcasts error FillCompleteMessage from content.ts catch block with fillRunId and deduplicates in orchestrator", async () => {
		const happyWindow = new Window({ url: "https://boards.greenhouse.io/acme/jobs/1" });
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevNavigator = globalThis.navigator;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevElement = globalThis.Element;
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;

		(globalThis as { window: unknown }).window = happyWindow;
		(globalThis as { document: unknown }).document = happyWindow.document;
		(globalThis as { navigator: unknown }).navigator = happyWindow.navigator;
		(globalThis as { HTMLElement: unknown }).HTMLElement = happyWindow.HTMLElement;
		(globalThis as { Element: unknown }).Element = happyWindow.Element;
		happyWindow.document.body.innerHTML = `<form><label for="name">Name</label><input id="name" name="name" type="text" /></form>`;

		const runtimeListeners: Array<
			(
				message: unknown,
				sender: chrome.runtime.MessageSender,
				sendResponse: (response?: unknown) => void,
			) => boolean | undefined
		> = [];
		const broadcastedMessages: unknown[] = [];

		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-ext-id",
				sendMessage: async (msg: unknown) => {
					broadcastedMessages.push(msg);
					return { ok: true };
				},
				onMessage: {
					addListener: (fn: (typeof runtimeListeners)[number]) => {
						runtimeListeners.push(fn);
					},
					removeListener: () => {},
				},
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
				},
				onChanged: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
		};

		const { localStore } = await import("../../src/core/storage");
		const prevGetProfile = localStore.getProfile;
		const prevGetSettings = localStore.getSettings;

		try {
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoLogOnFill: false,
					autoSaveAnswers: false,
				});
			localStore.getProfile = async () => {
				throw new Error("Simulated profile read failure");
			};

			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			await new Promise((r) => setTimeout(r, 10));

			const dispatchFillFrame = (msg: FillFrameMessage): Promise<unknown> =>
				new Promise((resolve) => {
					for (const listener of runtimeListeners) {
						listener(msg, {} as chrome.runtime.MessageSender, (res) => resolve(res));
					}
				});

			const store = createLocalStore(createMemoryStorageBackend());
			const mock = createMockChromeApi();
			const engine = createTabQueueEngine({
				store,
				chromeApi: mock.chromeApi,
				now: () => 1_700_000_000_000,
				random: () => 0.5,
			});

			const orchestrator = createBackgroundQueueOrchestrator({
				engine,
				alarms: mock.chromeApi.alarms,
				scanRetryDelayMs: 0,
				scanTab: async () => makeScanResult(),
				forwardFillFrame: async (msg) => dispatchFillFrame(msg),
			});

			await orchestrator.addUrls([
				"https://boards.greenhouse.io/acme/jobs/1",
				"https://jobs.lever.co/beta/2",
			]);
			const started = await orchestrator.startQueue();
			const tab1 = started.items[0]?.tabId ?? -1;

			await orchestrator.handleTabUpdated(tab1, { status: "complete" });

			const errorBroadcasts = broadcastedMessages.filter(
				(m): m is FillCompleteMessage =>
					typeof m === "object" &&
					m !== null &&
					(m as { type?: string }).type === "FILL_COMPLETE" &&
					typeof (m as { error?: unknown }).error === "string",
			);
			expect(errorBroadcasts).toHaveLength(1);
			expect(errorBroadcasts[0]?.error).toBe("Simulated profile read failure");
			expect(errorBroadcasts[0]?.fillRunId).toBeTruthy();

			// State already transitioned on the same turn from the resolved response
			const stateAfterResponse = await orchestrator.getState();
			expect(stateAfterResponse.items[0]?.status).toBe("needs_user_check");
			expect(stateAfterResponse.items[0]?.reason).toBe("Simulated profile read failure");
			expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);

			// Delivering the broadcasted error FILL_COMPLETE with the same fillRunId is deduplicated
			if (errorBroadcasts[0]) {
				await orchestrator.handleFillComplete(errorBroadcasts[0], tab1);
			}
			expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);
		} finally {
			happyWindow.dispatchEvent(new happyWindow.Event("pagehide"));
			await happyWindow.close();
			localStore.getProfile = prevGetProfile;
			localStore.getSettings = prevGetSettings;
			(globalThis as { window: unknown }).window = prevWindow;
			(globalThis as { document: unknown }).document = prevDocument;
			(globalThis as { navigator: unknown }).navigator = prevNavigator;
			(globalThis as { HTMLElement: unknown }).HTMLElement = prevHTMLElement;
			(globalThis as { Element: unknown }).Element = prevElement;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	it("wakes pending SPA readiness wait immediately when SCAN_RESULT reports fields or a blocking gate", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const scanCalls: number[] = [];
		const fillCalls: FillFrameMessage[] = [];
		const waitSignals: AbortSignal[] = [];

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelaysMs: [5_000, 5_000],
			wait: (_ms, signal) =>
				new Promise<void>((_resolve, reject) => {
					if (signal) {
						waitSignals.push(signal);
						signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
					}
				}),
			scanTab: async (tabId) => {
				scanCalls.push(tabId);
				return makeScanResult({ fieldCount: 0 });
			},
			forwardFillFrame: async (msg) => {
				fillCalls.push(msg);
				return { ok: true };
			},
		});

		await orchestrator.addUrls([
			"https://acme.wd5.myworkdayjobs.com/careers/job/1",
			"https://jobs.ashbyhq.com/beta/2",
		]);

		// Tab 1: initial scan finds 0 fields -> wakes immediately on live SCAN_RESULT with fieldCount > 0
		const started = await orchestrator.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;

		const tab1Promise = orchestrator.handleTabUpdated(tab1, { status: "complete" });
		await new Promise((r) => setTimeout(r, 10));
		expect(scanCalls).toEqual([tab1]);
		expect(fillCalls).toHaveLength(0);

		// Zero-field SCAN_RESULT does not wake prematurely
		await orchestrator.handleScanResult(makeScanResult({ fieldCount: 0 }), tab1);
		expect(fillCalls).toHaveLength(0);

		// Live SPA SCAN_RESULT with fields wakes immediately and dispatches FILL_FRAME once
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 9, fieldCount: 6, company: "Workday Co", role: "Frontend" }),
			tab1,
		);
		await tab1Promise;

		expect(waitSignals[0]?.aborted).toBe(true);
		expect(scanCalls).toEqual([tab1, tab1]);
		expect(fillCalls).toHaveLength(1);
		expect(fillCalls[0]).toMatchObject({ type: "FILL_FRAME", tabId: tab1, frameId: 9 });
		expect((await orchestrator.getState()).items[0]?.status).toBe("filling");

		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab1 }));
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);

		// Tab 2: wakes immediately on blocking gate SCAN_RESULT and marks needs_user_check
		const tab2 = (await orchestrator.getState()).items[1]?.tabId ?? -1;
		const tab2Promise = orchestrator.handleTabUpdated(tab2, { status: "complete" });
		await new Promise((r) => setTimeout(r, 10));

		await orchestrator.handleScanResult(
			makeScanResult({ fieldCount: 0, hasLoginWall: true, gateSeverity: "blocking" }),
			tab2,
		);
		await tab2Promise;

		const finalState = await orchestrator.getState();
		expect(finalState.items[1]?.status).toBe("needs_user_check");
		expect(finalState.items[1]?.reason).toBe("Sign-in required");
		expect(fillCalls).toHaveLength(1);
	});

	it("re-scans on late child iframe wake to enforce top-frame CAPTCHA/login gates and preserve merged metadata", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const scanCalls: number[] = [];
		const fillCalls: FillFrameMessage[] = [];
		let tab1ScanCount = 0;
		let tab2ScanCount = 0;

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelaysMs: [5_000, 5_000],
			wait: (_ms, signal) =>
				new Promise<void>((_resolve, reject) => {
					if (signal) {
						signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
					}
				}),
			scanTab: async (tabId) => {
				scanCalls.push(tabId);
				if (tabId === 100) {
					tab1ScanCount += 1;
					if (tab1ScanCount === 1) {
						return makeScanResult({
							frameId: 0,
							fieldCount: 0,
							company: "Acme Corp",
							role: "Staff Engineer",
						});
					}
					// Authoritative re-scan after wake detects top-frame CAPTCHA merged onto child iframe
					return makeScanResult({
						frameId: 42,
						fieldCount: 5,
						company: "Acme Corp",
						role: "Staff Engineer",
						hasCaptcha: true,
						gateSeverity: "blocking",
						gateReasons: ["recaptcha"],
					});
				}
				tab2ScanCount += 1;
				if (tab2ScanCount === 1) {
					return makeScanResult({
						frameId: 0,
						fieldCount: 0,
						company: "Beta Labs",
						role: "Principal Engineer",
					});
				}
				// Authoritative re-scan after wake returns promoted child with top-frame metadata
				return makeScanResult({
					frameId: 42,
					fieldCount: 5,
					atsPlatform: "greenhouse",
					company: "Beta Labs",
					role: "Principal Engineer",
				});
			},
			forwardFillFrame: async (msg) => {
				fillCalls.push(msg);
				return { ok: true };
			},
		});

		await orchestrator.addUrls([
			"https://careers.acme.com/jobs/1",
			"https://careers.beta.com/jobs/2",
		]);

		// Tab 1: frame 0 initially 0 fields, child iframe pushes fields while top frame gains CAPTCHA
		const started = await orchestrator.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;
		const tab1Promise = orchestrator.handleTabUpdated(tab1, { status: "complete" });
		await new Promise((r) => setTimeout(r, 10));

		// Raw unmerged child iframe SCAN_RESULT wakes Tab Queue without CAPTCHA
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 42,
				fieldCount: 5,
				company: "Greenhouse",
				role: "Application",
				hasCaptcha: false,
				gateSeverity: "none",
			}),
			tab1,
		);
		await tab1Promise;

		const afterTab1 = await orchestrator.getState();
		expect(scanCalls).toEqual([tab1, tab1]);
		expect(afterTab1.items[0]?.status).toBe("needs_user_check");
		expect(afterTab1.items[0]?.reason).toBe("CAPTCHA detected");
		expect(fillCalls).toHaveLength(0);

		// Tab 2: clean top frame + late child iframe -> re-scans, records top-frame metadata, fills child frame 42
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const tab2 = (await orchestrator.getState()).items[1]?.tabId ?? -1;
		const tab2Promise = orchestrator.handleTabUpdated(tab2, { status: "complete" });
		await new Promise((r) => setTimeout(r, 10));

		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 42,
				fieldCount: 5,
				company: "Greenhouse",
				role: "Application",
			}),
			tab2,
		);
		await tab2Promise;

		const afterTab2 = await orchestrator.getState();
		expect(afterTab2.items[1]?.status).toBe("filling");
		expect(afterTab2.items[1]?.company).toBe("Beta Labs");
		expect(afterTab2.items[1]?.role).toBe("Principal Engineer");
		expect(fillCalls).toHaveLength(1);
		expect(fillCalls[0]).toMatchObject({ type: "FILL_FRAME", tabId: tab2, frameId: 42 });
	});

	it("respects cancellation and pause during wake re-scan without dispatching FILL_FRAME", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const fillCalls: FillFrameMessage[] = [];
		let scanAttempt = 0;
		let resolveWakeRescan: ((res: ScanResultMessage) => void) | null = null;

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelaysMs: [5_000],
			wait: (_ms, signal) =>
				new Promise<void>((_resolve, reject) => {
					if (signal) {
						signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
					}
				}),
			scanTab: async () => {
				scanAttempt += 1;
				if (scanAttempt === 1) {
					return makeScanResult({ frameId: 0, fieldCount: 0 });
				}
				return new Promise<ScanResultMessage>((resolve) => {
					resolveWakeRescan = resolve;
				});
			},
			forwardFillFrame: async (msg) => {
				fillCalls.push(msg);
				return { ok: true };
			},
		});

		await orchestrator.addUrls(["https://careers.acme.com/jobs/1"]);
		const started = await orchestrator.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;

		const tab1Promise = orchestrator.handleTabUpdated(tab1, { status: "complete" });
		await new Promise((r) => setTimeout(r, 10));

		// Trigger wake so orchestrator enters wake re-scan
		await orchestrator.handleScanResult(makeScanResult({ frameId: 42, fieldCount: 4 }), tab1);
		await new Promise((r) => setTimeout(r, 10));
		expect(resolveWakeRescan).not.toBeNull();

		// Pause the queue while wake re-scan is in flight
		await orchestrator.pauseQueue();

		// Complete wake re-scan -> must NOT mark filling or dispatch FILL_FRAME
		(resolveWakeRescan as ((res: ScanResultMessage) => void) | null)?.(
			makeScanResult({ frameId: 42, fieldCount: 4 }),
		);
		await tab1Promise;

		const state = await orchestrator.getState();
		expect(state.status).toBe("paused");
		expect(state.items[0]?.status).toBe("opening");
		expect(fillCalls).toHaveLength(0);
	});

	it("uses bounded adaptive fallback scans (11.5s < 45s) for slow SPA forms and exits cleanly when no fields ever mount", async () => {
		const totalDefaultWindowMs = DEFAULT_SCAN_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
		expect(totalDefaultWindowMs).toBe(11_500);
		expect(totalDefaultWindowMs).toBeLessThan(DEFAULT_TAB_TIMEOUT_MS);

		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		let elapsedMs = 0;
		const recordedDelays: number[] = [];
		const fillCalls: FillFrameMessage[] = [];

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			wait: async (ms) => {
				recordedDelays.push(ms);
				elapsedMs += ms;
			},
			scanTab: async (tabId) => {
				// Tab 100: fields mount at 1500ms
				if (tabId === 100 && elapsedMs >= 1_500) {
					return makeScanResult({ fieldCount: 4 });
				}
				// Tab 101: fields mount at 5000ms
				if (tabId === 101 && elapsedMs >= 5_000) {
					return makeScanResult({ fieldCount: 3 });
				}
				// Tab 102: never mounts fields
				return makeScanResult({ fieldCount: 0 });
			},
			forwardFillFrame: async (msg) => {
				fillCalls.push(msg);
				return { ok: true };
			},
		});

		await orchestrator.addUrls([
			"https://acme.wd5.myworkdayjobs.com/careers/job/1",
			"https://ats.rippling.com/acme/jobs/2",
			"https://boards.greenhouse.io/acme/jobs/no-form",
		]);

		// Tab 1 (100): mounts at 1500ms (after 500 + 1000ms fallback delays)
		const s1 = await orchestrator.startQueue();
		const tab1 = s1.items[0]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab1, { status: "complete" });
		expect(recordedDelays).toEqual([500, 1_000]);
		expect(fillCalls).toHaveLength(1);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filling");
		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab1 }));

		// Tab 2 (101): mounts at 5000ms (after 500 + 1000 + 2000 + 4000ms fallback delays)
		elapsedMs = 0;
		recordedDelays.length = 0;
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const tab2 = (await orchestrator.getState()).items[1]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab2, { status: "complete" });
		expect(recordedDelays).toEqual([500, 1_000, 2_000, 4_000]);
		expect(fillCalls).toHaveLength(2);
		expect((await orchestrator.getState()).items[1]?.status).toBe("filling");
		await orchestrator.handleFillComplete(makeFillComplete({ tabId: tab2 }));

		// Tab 3 (102): never mounts fields -> exhausts full 11.5s schedule and marks needs_user_check
		elapsedMs = 0;
		recordedDelays.length = 0;
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const tab3 = (await orchestrator.getState()).items[2]?.tabId ?? -1;
		await orchestrator.handleTabUpdated(tab3, { status: "complete" });
		expect(recordedDelays).toEqual([...DEFAULT_SCAN_RETRY_DELAYS_MS]);
		const finalState = await orchestrator.getState();
		expect(finalState.status).toBe("completed");
		expect(finalState.items[2]?.status).toBe("needs_user_check");
		expect(finalState.items[2]?.reason).toBe("No fillable form fields detected");
		expect(fillCalls).toHaveLength(2);
	});

	it("cancels active readiness waits immediately on pauseQueue, skipItem, removeItem, and handleTabRemoved", async () => {
		const scenarios = ["pause", "skip", "remove", "close"] as const;

		for (const scenario of scenarios) {
			const store = createLocalStore(createMemoryStorageBackend());
			const mock = createMockChromeApi();
			const engine = createTabQueueEngine({
				store,
				chromeApi: mock.chromeApi,
				now: () => 1_700_000_000_000,
				random: () => 0.5,
			});

			let scanCount = 0;
			let fillCount = 0;
			let aborted = false;

			const orchestrator = createBackgroundQueueOrchestrator({
				engine,
				alarms: mock.chromeApi.alarms,
				scanRetryDelaysMs: [5_000, 5_000],
				wait: (_ms, signal) =>
					new Promise<void>((_resolve, reject) => {
						signal?.addEventListener(
							"abort",
							() => {
								aborted = true;
								reject(new Error("aborted"));
							},
							{ once: true },
						);
					}),
				scanTab: async () => {
					scanCount += 1;
					return makeScanResult({ fieldCount: 0 });
				},
				forwardFillFrame: async () => {
					fillCount += 1;
					return { ok: true };
				},
			});

			await orchestrator.addUrls([
				"https://boards.greenhouse.io/acme/jobs/1",
				"https://jobs.lever.co/beta/2",
			]);
			const started = await orchestrator.startQueue();
			const item1 = started.items[0];
			const tab1 = item1?.tabId ?? -1;
			const itemId1 = item1?.id ?? "";

			const updatePromise = orchestrator.handleTabUpdated(tab1, { status: "complete" });
			await new Promise((r) => setTimeout(r, 10));
			expect(scanCount).toBe(1);
			expect(aborted).toBe(false);

			if (scenario === "pause") {
				await orchestrator.pauseQueue();
			} else if (scenario === "skip") {
				await orchestrator.skipItem(itemId1);
			} else if (scenario === "remove") {
				await orchestrator.removeItem(itemId1);
			} else {
				await orchestrator.handleTabRemoved(tab1);
			}

			await updatePromise;
			expect(aborted).toBe(true);
			expect(scanCount).toBe(1);
			expect(fillCount).toBe(0);

			const state = await orchestrator.getState();
			if (scenario === "pause") {
				expect(state.status).toBe("paused");
				expect(state.items[0]?.status).toBe("opening");
			} else if (scenario === "skip") {
				expect(state.items[0]?.status).toBe("skipped");
			} else if (scenario === "remove") {
				expect(state.items).toHaveLength(1);
			} else {
				expect(state.items[0]?.status).toBe("needs_user_check");
				expect(state.items[0]?.reason).toContain("Tab closed");
			}
		}
	});
});

describe("TabQueueView plain copy, error sanitization, scoped busy states, and undo toast", () => {
	it("stores plain-language reason when forwardFillFrame throws raw Error.message", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanRetryDelayMs: 0,
			scanTab: async () => makeScanResult({ fieldCount: 4 }),
			forwardFillFrame: async () => {
				throw new Error("Could not establish connection. Receiving end does not exist.");
			},
		});

		await orchestrator.addUrls(["https://jobs.ashbyhq.com/linear/92a41c"]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;

		await orchestrator.handleTabUpdated(tabId, { status: "complete" });
		const state = await orchestrator.getState();
		expect(state.items[0]?.status).toBe("needs_user_check");
		expect(state.items[0]?.reason).toBe(
			"Could not start autofill on this tab. Open the tab to review or retry.",
		);
		expect(state.items[0]?.reason).not.toContain("Could not establish connection");
	});

	it("renders plain status labels, deduplicated URLs, sanitized row reasons, scoped busy locks, action toasts, and undo restore", async () => {
		const happyWindow = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevNavigator = globalThis.navigator;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;

		(globalThis as { window: unknown }).window = happyWindow;
		(globalThis as { document: unknown }).document = happyWindow.document;
		(globalThis as { navigator: unknown }).navigator = happyWindow.navigator;
		(globalThis as { HTMLElement: unknown }).HTMLElement = happyWindow.HTMLElement;
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

		let currentState = QueueStateSchema.parse({
			status: "running",
			items: [
				{
					id: "item-1",
					url: "https://boards.greenhouse.io/acme/jobs/4102938",
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					atsPlatform: "greenhouse",
					status: "filled",
					reason: "",
					addedAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "item-2",
					url: "https://jobs.lever.co/northstar/48219",
					company: "",
					role: "",
					atsPlatform: "lever",
					status: "pending",
					reason: "",
					addedAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "item-3",
					url: "https://jobs.ashbyhq.com/linear/92a41c",
					company: "Linear",
					role: "Product Engineer",
					atsPlatform: "ashby",
					status: "needs_user_check",
					reason: "Receiving end does not exist.",
					addedAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		const sentMessages: Array<Record<string, unknown>> = [];
		let resolvePendingPause: (() => void) | null = null;
		let resolvePendingRetry: (() => void) | null = null;

		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				sendMessage: async (msg: Record<string, unknown>) => {
					sentMessages.push(msg);
					switch (msg.type) {
						case "QUEUE_GET_STATE":
							return { ok: true, state: currentState };
						case "QUEUE_PAUSE":
							await new Promise<void>((resolve) => {
								resolvePendingPause = resolve;
							});
							currentState = { ...currentState, status: "paused" };
							return { ok: true, state: currentState };
						case "QUEUE_RETRY_ITEM":
							await new Promise<void>((resolve) => {
								resolvePendingRetry = resolve;
							});
							currentState = {
								...currentState,
								items: currentState.items.map((entry) =>
									entry.id === msg.itemId ? { ...entry, status: "pending", reason: "" } : entry,
								),
							};
							return { ok: true, state: currentState };
						case "QUEUE_REMOVE_ITEM":
							currentState = {
								...currentState,
								items: currentState.items.filter((entry) => entry.id !== msg.itemId),
							};
							return { ok: true, state: currentState };
						case "QUEUE_ADD_URLS": {
							const inputs = Array.isArray(msg.urls) ? msg.urls : [];
							const restored = inputs.map((entry, idx) => {
								if (typeof entry === "string") {
									return {
										id: `restored-${idx}`,
										url: entry,
										company: "",
										role: "",
										atsPlatform: "unknown" as const,
										status: "pending" as const,
										reason: "",
										addedAt: "2026-01-01T00:00:00.000Z",
										updatedAt: "2026-01-01T00:00:00.000Z",
									};
								}
								const obj = entry as {
									url: string;
									company?: string;
									role?: string;
									atsPlatform?: QueueState["items"][number]["atsPlatform"];
								};
								return {
									id: `restored-${idx}`,
									url: obj.url,
									company: obj.company ?? "",
									role: obj.role ?? "",
									atsPlatform: obj.atsPlatform ?? "unknown",
									status: "pending" as const,
									reason: "",
									addedAt: "2026-01-01T00:00:00.000Z",
									updatedAt: "2026-01-01T00:00:00.000Z",
								};
							});
							currentState = QueueStateSchema.parse({
								...currentState,
								items: [...currentState.items, ...restored],
							});
							return { ok: true, state: currentState };
						}
						case "QUEUE_OPEN_ITEM_TAB":
							return { ok: true, state: currentState };
						default:
							return { ok: true, state: currentState };
					}
				},
			},
			storage: {
				onChanged: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
		};

		const { createRoot } = await import("react-dom/client");

		const container = happyWindow.document.createElement("div");
		happyWindow.document.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const findButton = (label: string): HTMLButtonElement => {
			const match = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === label,
			);
			if (!match) throw new Error(`Button "${label}" not found`);
			return match as unknown as HTMLButtonElement;
		};

		try {
			await act(async () => {
				root.render(createElement(TabQueueView));
				await new Promise((r) => setTimeout(r, 10));
			});

			// Plain status badge and plain copy (no engineering jargon)
			expect(container.textContent).toContain("Running");
			expect(container.textContent).not.toContain("RUNNING");
			expect(container.textContent).not.toContain("ATS");
			expect(container.textContent).not.toContain("http(s)");
			expect(container.textContent).not.toContain("background worker");

			// Row 1 (with metadata) renders title + raw URL underneath
			expect(container.textContent).toContain("Acme Corp — Senior Frontend Engineer");
			expect(container.textContent).toContain("https://boards.greenhouse.io/acme/jobs/4102938");

			// Row 2 (without metadata) renders clean host+path once without repeating raw https:// URL
			expect(container.textContent).toContain("jobs.lever.co/northstar/48219");
			expect(container.textContent).not.toContain("https://jobs.lever.co/northstar/48219");

			// Row 3 sanitizes raw IPC item.reason into plain guidance
			expect(container.textContent).toContain(
				"Could not start autofill on this tab. Open the tab to review or retry.",
			);
			expect(container.textContent).not.toContain("Receiving end does not exist");

			// Validation toast on empty Add to Queue uses plain copy (no http(s))
			await act(async () => {
				findButton("Add to Queue").click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(container.textContent).toContain("Paste at least one valid job link.");
			expect(container.textContent).not.toContain("http(s)");

			// Scoped row busy state: clicking Retry on Row 3 disables ONLY Row 3 while Rows 1 & 2 stay enabled
			const rows = Array.from(container.querySelectorAll("ul > li"));
			expect(rows).toHaveLength(3);
			const row1Buttons = Array.from(rows[0]?.querySelectorAll("button") ?? []);
			const row3RetryBtn = Array.from(rows[2]?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent?.trim() === "Retry",
			) as HTMLButtonElement | undefined;
			expect(row3RetryBtn).not.toBeUndefined();

			await act(async () => {
				row3RetryBtn?.click();
				await Promise.resolve();
			});

			const row3ActionGroup = rows[2]?.querySelector('[aria-busy="true"]');
			expect(row3ActionGroup).not.toBeNull();
			expect(rows[2]?.textContent).toContain("Retrying...");
			for (const btn of Array.from(rows[2]?.querySelectorAll("button") ?? [])) {
				expect((btn as unknown as HTMLButtonElement).disabled).toBe(true);
			}
			for (const btn of row1Buttons) {
				expect((btn as unknown as HTMLButtonElement).disabled).toBe(false);
			}

			// Settle Row 3 retry -> emits confirmation toast
			await act(async () => {
				resolvePendingRetry?.();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(container.textContent).toContain("Retrying Linear — Product Engineer.");

			// Scoped queue-level busy state: clicking Pause disables header controls and Add to Queue
			await act(async () => {
				findButton("Pause").click();
				await Promise.resolve();
			});
			expect(findButton("Pausing...").disabled).toBe(true);
			expect(findButton("Clear").disabled).toBe(true);
			expect(findButton("Add to Queue").disabled).toBe(true);

			await act(async () => {
				resolvePendingPause?.();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(container.textContent).toContain("Paused");
			expect(container.textContent).toContain("Queue paused.");
			expect(findButton("Add to Queue").disabled).toBe(false);

			// Single-item remove -> shows Undo toast and restores full item metadata via QUEUE_ADD_URLS
			const removeAcmeBtn = container.querySelector(
				'button[aria-label="Remove Acme Corp — Senior Frontend Engineer from queue"]',
			) as HTMLButtonElement | null;
			expect(removeAcmeBtn).not.toBeNull();
			await act(async () => {
				removeAcmeBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(container.textContent).toContain(
				"Removed Acme Corp — Senior Frontend Engineer from queue.",
			);
			expect(container.textContent).toContain("Queue (2 items)");

			const undoBtn = findButton("Undo");
			await act(async () => {
				undoBtn.click();
				await new Promise((r) => setTimeout(r, 10));
			});

			const addCalls = sentMessages.filter((m) => m.type === "QUEUE_ADD_URLS");
			expect(addCalls).toHaveLength(1);
			expect(addCalls[0]?.urls).toEqual([
				{
					url: "https://boards.greenhouse.io/acme/jobs/4102938",
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					atsPlatform: "greenhouse",
				},
			]);
			expect(container.textContent).toContain(
				"Restored Acme Corp — Senior Frontend Engineer to queue.",
			);
			expect(container.textContent).toContain("Queue (3 items)");
		} finally {
			await act(async () => {
				root.unmount();
			});
			await happyWindow.close();
			(globalThis as { window: unknown }).window = prevWindow;
			(globalThis as { document: unknown }).document = prevDocument;
			(globalThis as { navigator: unknown }).navigator = prevNavigator;
			(globalThis as { HTMLElement: unknown }).HTMLElement = prevHTMLElement;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
			(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
		}
	});

	it("shows fallback error banner with working retry on item action failure and ignores late responses after unmount", async () => {
		const happyWindow = new Window();
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const prevNavigator = globalThis.navigator;
		const prevHTMLElement = globalThis.HTMLElement;
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;

		(globalThis as { window: unknown }).window = happyWindow;
		(globalThis as { document: unknown }).document = happyWindow.document;
		(globalThis as { navigator: unknown }).navigator = happyWindow.navigator;
		(globalThis as { HTMLElement: unknown }).HTMLElement = happyWindow.HTMLElement;
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

		let currentState = QueueStateSchema.parse({
			status: "running",
			items: [
				{
					id: "item-1",
					url: "https://boards.greenhouse.io/acme/jobs/4102938",
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					atsPlatform: "greenhouse",
					status: "needs_user_check",
					reason: "Please verify fields.",
					addedAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		let skipAttempts = 0;
		let resolveLateRemove: (() => void) | null = null;
		const sentMessages: Array<Record<string, unknown>> = [];

		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				sendMessage: async (msg: Record<string, unknown>) => {
					sentMessages.push(msg);
					switch (msg.type) {
						case "QUEUE_GET_STATE":
							return { ok: true, state: currentState };
						case "QUEUE_SKIP_ITEM":
							skipAttempts += 1;
							if (skipAttempts === 1) {
								return {
									ok: false,
									error: "Could not establish connection. Receiving end does not exist.",
								};
							}
							currentState = {
								...currentState,
								items: currentState.items.map((entry) =>
									entry.id === msg.itemId ? { ...entry, status: "skipped", reason: "" } : entry,
								),
							};
							return { ok: true, state: currentState };
						case "QUEUE_REMOVE_ITEM":
							await new Promise<void>((resolve) => {
								resolveLateRemove = resolve;
							});
							currentState = {
								...currentState,
								items: currentState.items.filter((entry) => entry.id !== msg.itemId),
							};
							return { ok: true, state: currentState };
						default:
							return { ok: true, state: currentState };
					}
				},
			},
			storage: {
				onChanged: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
		};

		const { createRoot } = await import("react-dom/client");

		const container = happyWindow.document.createElement("div");
		happyWindow.document.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);
		let unmounted = false;

		const originalConsoleError = console.error;
		const consoleErrors: unknown[][] = [];
		console.error = (...args: unknown[]) => {
			consoleErrors.push(args);
		};

		try {
			await act(async () => {
				root.render(createElement(TabQueueView));
				await new Promise((r) => setTimeout(r, 10));
			});

			// Click Skip -> first attempt fails with unsafe IPC error, showing sanitized fallback banner
			const skipBtn = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Skip",
			) as HTMLButtonElement | undefined;
			expect(skipBtn).not.toBeUndefined();

			await act(async () => {
				skipBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});

			const alertBanner = container.querySelector('[role="alert"]');
			expect(alertBanner).not.toBeNull();
			expect(alertBanner?.textContent).toContain("Could not reach PipoApply to skip this job.");
			expect(alertBanner?.textContent).not.toContain("Could not establish connection");
			expect(alertBanner?.textContent).not.toContain("Receiving end does not exist");

			// Click Retry in the error banner -> succeeds, clears banner, updates row, shows toast
			const bannerRetryBtn = Array.from(alertBanner?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent?.trim() === "Retry",
			) as HTMLButtonElement | undefined;
			expect(bannerRetryBtn).not.toBeUndefined();

			await act(async () => {
				bannerRetryBtn?.click();
				await new Promise((r) => setTimeout(r, 10));
			});

			expect(container.querySelector('[role="alert"]')).toBeNull();
			expect(container.textContent).toContain("Skipped Acme Corp — Senior Frontend Engineer.");
			expect(container.textContent).toContain("Skipped");
			expect(sentMessages.filter((m) => m.type === "QUEUE_SKIP_ITEM")).toEqual([
				{ type: "QUEUE_SKIP_ITEM", itemId: "item-1" },
				{ type: "QUEUE_SKIP_ITEM", itemId: "item-1" },
			]);

			// Start an item mutation, unmount before it resolves, then settle late response safely
			const removeBtn = container.querySelector(
				'button[aria-label="Remove Acme Corp — Senior Frontend Engineer from queue"]',
			) as HTMLButtonElement | null;
			expect(removeBtn).not.toBeNull();

			await act(async () => {
				removeBtn?.click();
				await Promise.resolve();
			});
			expect(resolveLateRemove).not.toBeNull();

			await act(async () => {
				root.unmount();
				unmounted = true;
			});

			await act(async () => {
				resolveLateRemove?.();
				await new Promise((r) => setTimeout(r, 10));
			});

			expect(consoleErrors).toHaveLength(0);
		} finally {
			console.error = originalConsoleError;
			if (!unmounted) {
				await act(async () => {
					root.unmount();
				});
			}
			await happyWindow.close();
			(globalThis as { window: unknown }).window = prevWindow;
			(globalThis as { document: unknown }).document = prevDocument;
			(globalThis as { navigator: unknown }).navigator = prevNavigator;
			(globalThis as { HTMLElement: unknown }).HTMLElement = prevHTMLElement;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
			(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
		}
	});

	it("caches openingTabIds to skip chrome.storage.local reads while idle and invalidates on chrome.storage.onChanged", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const storageListeners: Array<(changes: Record<string, unknown>, areaName: string) => void> =
			[];
		let backendGetCalls = 0;

		try {
			(globalThis as { chrome?: unknown }).chrome = {
				storage: {
					onChanged: {
						addListener: (
							listener: (changes: Record<string, unknown>, areaName: string) => void,
						) => {
							storageListeners.push(listener);
						},
					},
				},
			};

			const baseBackend = createMemoryStorageBackend();
			const instrumentedBackend: StorageBackend = {
				get: async (keys) => {
					backendGetCalls += 1;
					return baseBackend.get(keys);
				},
				set: (items) => baseBackend.set(items),
				remove: (keys) => baseBackend.remove(keys),
				clear: () => baseBackend.clear(),
			};

			const store = createLocalStore(instrumentedBackend);
			const mock = createMockChromeApi();
			const engine = createTabQueueEngine({
				store,
				chromeApi: mock.chromeApi,
				now: () => 1_700_000_000_000,
				random: () => 0.5,
			});

			const scannedTabs: number[] = [];
			const orchestrator = createBackgroundQueueOrchestrator({
				engine,
				alarms: mock.chromeApi.alarms,
				scanTab: async (tabId) => {
					scannedTabs.push(tabId);
					return {
						...makeScanResult({
							url: "https://boards.greenhouse.io/acme/jobs/101",
							jobKey: "greenhouse:acme/101",
							fieldCount: 1,
						}),
						tabId,
					};
				},
				forwardFillFrame: async () => ({ ok: true }),
				scanRetryDelaysMs: [],
			});

			// Cold handleTabUpdated reads storage once to populate empty openingTabIds cache
			await orchestrator.handleTabUpdated(901, { status: "complete" });
			expect(backendGetCalls).toBe(1);

			// Subsequent non-job tab completions while idle read storage 0 times
			backendGetCalls = 0;
			await orchestrator.handleTabUpdated(902, { status: "complete" });
			await orchestrator.handleTabUpdated(903, { status: "complete" });
			await orchestrator.handleTabUpdated(904, { status: "complete" });
			expect(backendGetCalls).toBe(0);
			expect(scannedTabs).toHaveLength(0);

			// External queueState mutation signaled via chrome.storage.onChanged invalidates cache
			expect(storageListeners.length).toBeGreaterThan(0);
			for (const listener of storageListeners) {
				listener({ [STORAGE_KEYS.queueState]: { newValue: {} } }, "local");
			}
			await orchestrator.handleTabUpdated(905, { status: "complete" });
			expect(backendGetCalls).toBe(1);

			// Once re-cached as idle, subsequent calls again perform 0 storage reads
			backendGetCalls = 0;
			await orchestrator.handleTabUpdated(906, { status: "complete" });
			expect(backendGetCalls).toBe(0);

			// Starting a queue updates openingTabIds so the opening tab scans while unrelated tabs still short-circuit
			await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/101"]);
			const started = await orchestrator.startQueue();
			const openingTabId = started.items[0]?.tabId ?? -1;

			backendGetCalls = 0;
			await orchestrator.handleTabUpdated(999, { status: "complete" });
			expect(backendGetCalls).toBe(0);
			expect(scannedTabs).toHaveLength(0);

			await orchestrator.handleTabUpdated(openingTabId, { status: "complete" });
			expect(scannedTabs).toEqual([openingTabId]);
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});

	it("guards handleTabRemoved with activeQueueTabIds while idle and marks opening/filling tabs needs_user_check including after cold worker wake", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const storageListeners: Array<(changes: Record<string, unknown>, areaName: string) => void> =
			[];
		let backendGetCalls = 0;

		try {
			(globalThis as { chrome?: unknown }).chrome = {
				storage: {
					onChanged: {
						addListener: (
							listener: (changes: Record<string, unknown>, areaName: string) => void,
						) => {
							storageListeners.push(listener);
						},
					},
				},
			};

			const baseBackend = createMemoryStorageBackend();
			const instrumentedBackend: StorageBackend = {
				get: async (keys) => {
					backendGetCalls += 1;
					return baseBackend.get(keys);
				},
				set: (items) => baseBackend.set(items),
				remove: (keys) => baseBackend.remove(keys),
				clear: () => baseBackend.clear(),
			};

			const store = createLocalStore(instrumentedBackend);
			const mock = createMockChromeApi();
			const engine = createTabQueueEngine({
				store,
				chromeApi: mock.chromeApi,
				now: () => 1_700_000_000_000,
				random: () => 0.5,
			});

			const orchestrator = createBackgroundQueueOrchestrator({
				engine,
				alarms: mock.chromeApi.alarms,
				scanTab: async (tabId) => ({
					...makeScanResult({
						url: "https://boards.greenhouse.io/acme/jobs/201",
						jobKey: "greenhouse:acme/201",
						fieldCount: 1,
					}),
					tabId,
				}),
				forwardFillFrame: async () => ({ ok: true }),
				scanRetryDelaysMs: [],
			});

			// Cold handleTabRemoved hydrates activeQueueTabIds once
			await orchestrator.handleTabRemoved(950);
			expect(backendGetCalls).toBe(1);

			// Subsequent untracked tab closes perform 0 chrome.storage.local reads
			backendGetCalls = 0;
			await orchestrator.handleTabRemoved(951);
			await orchestrator.handleTabRemoved(952);
			expect(backendGetCalls).toBe(0);

			// External queueState mutation invalidates activeQueueTabIds cache
			for (const listener of storageListeners) {
				listener({ [STORAGE_KEYS.queueState]: { newValue: {} } }, "local");
			}
			await orchestrator.handleTabRemoved(953);
			expect(backendGetCalls).toBe(1);

			// Start queue with two items: closing an active opening tab still marks it needs_user_check
			await orchestrator.addUrls([
				"https://boards.greenhouse.io/acme/jobs/201",
				"https://boards.greenhouse.io/acme/jobs/202",
			]);
			const started = await orchestrator.startQueue();
			const openingTabId = started.items[0]?.tabId ?? -1;

			// Closing an unrelated tab while queue has an active opening tab still skips storage reads
			backendGetCalls = 0;
			await orchestrator.handleTabRemoved(9999);
			expect(backendGetCalls).toBe(0);

			// Closing the tracked opening tab marks it needs_user_check
			await orchestrator.handleTabRemoved(openingTabId);
			const afterOpeningClose = await engine.getState();
			expect(afterOpeningClose.items[0]?.status).toBe("needs_user_check");
			expect(afterOpeningClose.items[0]?.reason).toBe("Tab closed before autofill completed");

			// Simulate a cold service worker wake with a "filling" item persisted in storage
			await engine.processNextAlarm();
			const secondState = await engine.getState();
			const fillingTabId = secondState.items[1]?.tabId ?? -1;
			await engine.markTabFilling(fillingTabId, {
				company: "Acme",
				role: "Engineer",
				atsPlatform: "greenhouse",
			});

			// Brand-new orchestrator instance has unhydrated (null) cache
			const coldOrchestrator = createBackgroundQueueOrchestrator({
				engine,
				alarms: mock.chromeApi.alarms,
				scanTab: async (tabId) => ({
					...makeScanResult({ fieldCount: 1 }),
					tabId,
				}),
				forwardFillFrame: async () => ({ ok: true }),
				scanRetryDelaysMs: [],
			});

			await coldOrchestrator.handleTabRemoved(fillingTabId);
			const afterColdFillingClose = await engine.getState();
			expect(afterColdFillingClose.items[1]?.status).toBe("needs_user_check");
			expect(afterColdFillingClose.items[1]?.reason).toBe("Tab closed before autofill completed");
		} finally {
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
		}
	});
});

describe("bidirectional queue status reconciliation", () => {
	it("allows filled <-> needs_user_check transitions without scheduling next pending item and keeps submitted/skipped terminal", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const badgeCounts: number[] = [];

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			onBadgeCountChange: (count) => {
				badgeCounts.push(count);
			},
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/101",
			"https://boards.greenhouse.io/acme/jobs/102",
			"https://boards.greenhouse.io/acme/jobs/103",
		]);

		const started = await engine.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;
		await engine.markTabFilled(tab1);
		const alarmsAfterInitialFill = mock.alarmsCreated.length;
		expect(alarmsAfterInitialFill).toBe(1);

		// Post-fill transition: filled -> needs_user_check must NOT schedule next pending item
		const backToNeedsCheck = await engine.markTabNeedsUserCheck(
			tab1,
			"Missing required fields (1): Work Authorization",
		);
		expect(backToNeedsCheck.items[0]?.status).toBe("needs_user_check");
		expect(backToNeedsCheck.items[0]?.reason).toBe(
			"Missing required fields (1): Work Authorization",
		);
		expect(mock.alarmsCreated.length).toBe(alarmsAfterInitialFill);
		expect(badgeCounts.at(-1)).toBe(1);

		// Post-fill transition: needs_user_check -> filled clears reason, decrements badge, no new alarm
		const resolved = await engine.markTabFilled(tab1);
		expect(resolved.items[0]?.status).toBe("filled");
		expect(resolved.items[0]?.reason).toBe("");
		expect(mock.alarmsCreated.length).toBe(alarmsAfterInitialFill);
		expect(badgeCounts.at(-1)).toBe(0);

		// Terminal states submitted & skipped cannot be transitioned back
		const submitted = await engine.markItemSubmitted(tab1);
		expect(submitted.items[0]?.status).toBe("submitted");
		const afterSubmittedAttempt = await engine.markTabNeedsUserCheck(tab1, "Should be ignored");
		expect(afterSubmittedAttempt.items[0]?.status).toBe("submitted");
		expect(afterSubmittedAttempt.items[0]?.reason).toBe("");

		const item2Id = submitted.items[1]?.id ?? "";
		const skipped = await engine.skipItem(item2Id);
		expect(skipped.items[1]?.status).toBe("skipped");
		const afterSkippedAttempt = await engine.markTabFilled(item2Id);
		expect(afterSkippedAttempt.items[1]?.status).toBe("skipped");
		const afterSkippedNeedsCheck = await engine.markTabNeedsUserCheck(item2Id, "Ignored");
		expect(afterSkippedNeedsCheck.items[1]?.status).toBe("skipped");
	});

	it("reconciles needs_user_check back to filled on clean elected-frame SCAN_RESULT while ignoring non-elected, empty, or gated scans", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const badgeCounts: number[] = [];

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			onBadgeCountChange: (count) => {
				badgeCounts.push(count);
			},
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({ ...makeScanResult({ fieldCount: 2 }), tabId }),
			forwardFillFrame: async () => ({ ok: true }),
			scanRetryDelaysMs: [],
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/100"]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;
		await engine.markTabNeedsUserCheck(tabId, "Missing required fields (1): Email", "attention");
		expect(badgeCounts.at(-1)).toBe(1);

		const cleanFilledField = DetectedFieldSchema.parse({
			fieldId: "f-1",
			frameId: 42,
			label: "Email",
			name: "email",
			id: "email",
			kind: "email",
			required: true,
			filled: true,
			selector: "#email",
			fillSource: "profile",
			matchTier: "exact",
			matchConfidence: 1,
			needsReview: false,
			reviewStatus: "confirmed",
		});

		// 1. Non-elected auxiliary iframe clean scan -> stays needs_user_check
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 99, fieldCount: 1, fields: [cleanFilledField] }),
			tabId,
			{ isElectedFrame: false },
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("needs_user_check");

		// 2. Elected frame with fieldCount === 0 -> stays needs_user_check
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 42, fieldCount: 0, fields: [] }),
			tabId,
			{ isElectedFrame: true },
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("needs_user_check");

		// 3. Elected frame with clean fields while merged top-frame CAPTCHA is active -> stays needs_user_check
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 42, fieldCount: 1, fields: [cleanFilledField] }),
			tabId,
			{
				isElectedFrame: true,
				mergedGate: {
					hasCaptcha: true,
					hasLoginWall: false,
					gateSeverity: "blocking",
					gateReasons: ["reCAPTCHA"],
				},
			},
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("needs_user_check");

		// 4. Elected frame with remaining uncertain field -> stays needs_user_check
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 42,
				fieldCount: 1,
				fields: [
					{
						...cleanFilledField,
						needsReview: true,
						reviewStatus: "pending",
					},
				],
			}),
			tabId,
			{ isElectedFrame: true },
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("needs_user_check");

		// 5. Elected frame with fieldCount > 0, attentionCount === 0, no blocking gate -> transitions to filled
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 42, fieldCount: 1, fields: [cleanFilledField] }),
			tabId,
			{
				isElectedFrame: true,
				mergedGate: {
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
				},
			},
		);
		const afterClean = await orchestrator.getState();
		expect(afterClean.items[0]?.status).toBe("filled");
		expect(afterClean.items[0]?.reason).toBe("");
		expect(badgeCounts.at(-1)).toBe(0);

		// 6. Top-frame gate update reporting login wall on filled item -> transitions back to needs_user_check
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 0, fieldCount: 0, hasLoginWall: true, gateSeverity: "blocking" }),
			tabId,
			{
				isElectedFrame: false,
				isTopFrameGateUpdate: true,
				mergedGate: {
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "blocking",
					gateReasons: ["Sign in"],
				},
			},
		);
		const afterGate = await orchestrator.getState();
		expect(afterGate.items[0]?.status).toBe("needs_user_check");
		expect(afterGate.items[0]?.reason).toBe("Sign-in required");
		expect(badgeCounts.at(-1)).toBe(1);
	});

	it("transitions a filled tab back to needs_user_check on Step 2+ FILL_COMPLETE issues without advancing queue", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const badgeCounts: number[] = [];

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			onBadgeCountChange: (count) => {
				badgeCounts.push(count);
			},
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({ ...makeScanResult({ fieldCount: 2 }), tabId }),
			forwardFillFrame: async () => ({ ok: true }),
			scanRetryDelaysMs: [],
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/200",
			"https://boards.greenhouse.io/acme/jobs/201",
		]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;

		// Step 1 fills cleanly
		await orchestrator.handleFillComplete(
			makeFillComplete({ tabId, fillRunId: "step-1", filledCount: 3, totalCount: 3 }),
			tabId,
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");
		const cooldownAlarmsAfterStep1 = mock.alarmsCreated.filter(
			(alarm) => alarm.name === QUEUE_ALARM_NAME,
		).length;
		expect(cooldownAlarmsAfterStep1).toBe(1);

		// Step 2 reports missing required field + uncertain value
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				fillRunId: "step-2",
				filledCount: 2,
				totalCount: 3,
				missingFields: [
					DetectedFieldSchema.parse({
						fieldId: "step2-visa",
						frameId: 0,
						label: "Work Authorization",
						name: "visa",
						id: "visa",
						kind: "select",
						required: true,
						filled: false,
						selector: "#visa",
					}),
				],
				outcomes: [
					{
						fieldId: "step2-salary",
						label: "Desired Salary",
						selector: "#salary",
						status: "filled",
						source: "dictionary",
						needsReview: true,
					},
				],
			}),
			tabId,
		);

		const afterStep2 = await orchestrator.getState();
		expect(afterStep2.items[0]?.status).toBe("needs_user_check");
		expect(afterStep2.items[0]?.reason).toContain(
			"Missing required fields (1): Work Authorization",
		);
		expect(afterStep2.items[0]?.reason).toContain("Needs review (1): Desired Salary");
		expect(badgeCounts.at(-1)).toBe(1);
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownAlarmsAfterStep1,
		);

		// Step 2 re-fill succeeds cleanly -> back to filled
		await orchestrator.handleFillComplete(
			makeFillComplete({ tabId, fillRunId: "step-2-retry", filledCount: 3, totalCount: 3 }),
			tabId,
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");
		expect(badgeCounts.at(-1)).toBe(0);

		// Step 3 hits CAPTCHA -> back to needs_user_check
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				fillRunId: "step-3-captcha",
				filledCount: 0,
				totalCount: 0,
				blockedByGate: true,
				hasCaptcha: true,
			}),
			tabId,
		);
		const afterStep3 = await orchestrator.getState();
		expect(afterStep3.items[0]?.status).toBe("needs_user_check");
		expect(afterStep3.items[0]?.reason).toBe("CAPTCHA detected");
		expect(afterStep3.items[0]?.needsUserCheckKind).toBe("gate");
		expect(badgeCounts.at(-1)).toBe(1);
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownAlarmsAfterStep1,
		);
	});

	it("preserves non-attention needs_user_check holds (error, cancelled, warnings, zero-fill, mixed, legacy) across clean post-fill SCAN_RESULT", async () => {
		const cleanField = DetectedFieldSchema.parse({
			fieldId: "f-clean",
			frameId: 0,
			label: "Email",
			name: "email",
			id: "email",
			kind: "email",
			required: true,
			filled: true,
			selector: "#email",
			fillSource: "profile",
			matchTier: "exact",
			matchConfidence: 1,
			needsReview: false,
			reviewStatus: "confirmed",
		});

		const missingField = DetectedFieldSchema.parse({
			fieldId: "f-missing",
			frameId: 0,
			label: "Phone",
			name: "phone",
			id: "phone",
			kind: "tel",
			required: true,
			filled: false,
			selector: "#phone",
		});

		const holdCases: Array<{
			name: string;
			payload: Parameters<typeof makeFillComplete>[0];
			expectedReasonSubstring: string;
		}> = [
			{
				name: "error",
				payload: {
					fillRunId: "hold-error",
					filledCount: 0,
					totalCount: 2,
					error: "Complete your profile before autofilling.",
				},
				expectedReasonSubstring: "Complete your profile",
			},
			{
				name: "cancelled",
				payload: {
					fillRunId: "hold-cancelled",
					filledCount: 1,
					totalCount: 3,
					cancelled: true,
				},
				expectedReasonSubstring: "Autofill cancelled",
			},
			{
				name: "warnings",
				payload: {
					fillRunId: "hold-warnings",
					filledCount: 2,
					totalCount: 2,
					warnings: ["Resume PDF not attached"],
				},
				expectedReasonSubstring: "Resume PDF not attached",
			},
			{
				name: "filledCount === 0",
				payload: {
					fillRunId: "hold-zero-fill",
					filledCount: 0,
					totalCount: 2,
				},
				expectedReasonSubstring: "No fields filled",
			},
			{
				name: "mixed attention + warnings",
				payload: {
					fillRunId: "hold-mixed-warning",
					filledCount: 1,
					totalCount: 2,
					missingFields: [missingField],
					warnings: ["Resume PDF not attached"],
				},
				expectedReasonSubstring: "Resume PDF not attached",
			},
			{
				name: "mixed attention + filledCount === 0",
				payload: {
					fillRunId: "hold-mixed-zero-fill",
					filledCount: 0,
					totalCount: 2,
					missingFields: [missingField],
				},
				expectedReasonSubstring: "Missing required fields (1): Phone",
			},
		];

		for (const testCase of holdCases) {
			const store = createLocalStore(createMemoryStorageBackend());
			const mock = createMockChromeApi();
			const badgeCounts: number[] = [];

			const engine = createTabQueueEngine({
				store,
				chromeApi: mock.chromeApi,
				onBadgeCountChange: (count) => {
					badgeCounts.push(count);
				},
				now: () => 1_700_000_000_000,
				random: () => 0.5,
			});

			const orchestrator = createBackgroundQueueOrchestrator({
				engine,
				alarms: mock.chromeApi.alarms,
				scanTab: async (tabId) => ({ ...makeScanResult({ fieldCount: 2 }), tabId }),
				forwardFillFrame: async () => ({ ok: true }),
				scanRetryDelaysMs: [],
			});

			await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/300"]);
			const started = await orchestrator.startQueue();
			const tabId = started.items[0]?.tabId ?? -1;

			await orchestrator.handleFillComplete(
				makeFillComplete({ tabId, ...testCase.payload }),
				tabId,
			);

			const afterFill = await orchestrator.getState();
			expect(afterFill.items[0]?.status, testCase.name).toBe("needs_user_check");
			expect(afterFill.items[0]?.needsUserCheckKind, testCase.name).toBe("other");
			expect(afterFill.items[0]?.reason, testCase.name).toContain(testCase.expectedReasonSubstring);
			expect(badgeCounts.at(-1), testCase.name).toBe(1);

			// Post-fill clean elected-frame SCAN_RESULT must NOT overwrite non-attention holds
			await orchestrator.handleScanResult(
				makeScanResult({ frameId: 0, fieldCount: 1, fields: [cleanField] }),
				tabId,
				{ isElectedFrame: true },
			);

			const afterScan = await orchestrator.getState();
			expect(afterScan.items[0]?.status, `${testCase.name} after scan`).toBe("needs_user_check");
			expect(afterScan.items[0]?.needsUserCheckKind, `${testCase.name} after scan`).toBe("other");
			expect(afterScan.items[0]?.reason, `${testCase.name} after scan`).toContain(
				testCase.expectedReasonSubstring,
			);
			expect(badgeCounts.at(-1), `${testCase.name} badge after scan`).toBe(1);
		}

		// Legacy persisted needs_user_check item without needsUserCheckKind fails closed
		const legacyStore = createLocalStore(createMemoryStorageBackend());
		const legacyMock = createMockChromeApi();
		const legacyEngine = createTabQueueEngine({
			store: legacyStore,
			chromeApi: legacyMock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});
		const legacyOrchestrator = createBackgroundQueueOrchestrator({
			engine: legacyEngine,
			alarms: legacyMock.chromeApi.alarms,
			scanTab: async (tabId) => ({ ...makeScanResult({ fieldCount: 1 }), tabId }),
			forwardFillFrame: async () => ({ ok: true }),
			scanRetryDelaysMs: [],
		});
		await legacyStore.setQueueState({
			schemaVersion: 2,
			groupId: null,
			items: [
				{
					id: "legacy-1",
					url: "https://boards.greenhouse.io/acme/jobs/301",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/301",
					company: "Acme",
					role: "Engineer",
					atsPlatform: "greenhouse",
					tabId: 777,
					status: "needs_user_check",
					reason: "Legacy review reason",
					hasCompletedFill: false,
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			activeIndex: 0,
			status: "completed",
			nextRunAt: null,
		});
		await legacyOrchestrator.handleScanResult(
			makeScanResult({ frameId: 0, fieldCount: 1, fields: [cleanField] }),
			777,
			{ isElectedFrame: true },
		);
		const afterLegacyScan = await legacyOrchestrator.getState();
		expect(afterLegacyScan.items[0]?.status).toBe("needs_user_check");
		expect(afterLegacyScan.items[0]?.needsUserCheckKind).toBeUndefined();
	});

	it("downgrades filled tabs on non-gate elected-frame attentionCount > 0 and promotes attention/gate holds back to filled when cleared", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const badgeCounts: number[] = [];

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			onBadgeCountChange: (count) => {
				badgeCounts.push(count);
			},
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		let fillCalls = 0;
		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({ ...makeScanResult({ fieldCount: 3 }), tabId }),
			forwardFillFrame: async () => {
				fillCalls += 1;
				return { ok: true };
			},
			scanRetryDelaysMs: [],
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/400",
			"https://boards.greenhouse.io/acme/jobs/401",
		]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;

		await orchestrator.handleFillComplete(
			makeFillComplete({ tabId, fillRunId: "fill-clean-1", filledCount: 3, totalCount: 3 }),
			tabId,
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");
		const cooldownCountAfterFill = mock.alarmsCreated.filter(
			(alarm) => alarm.name === QUEUE_ALARM_NAME,
		).length;

		const missingEmail = DetectedFieldSchema.parse({
			fieldId: "f-email",
			frameId: 0,
			label: "Email",
			name: "email",
			id: "email",
			kind: "email",
			required: true,
			filled: false,
			selector: "#email",
		});
		const manualCountry = DetectedFieldSchema.parse({
			fieldId: "f-country",
			frameId: 0,
			label: "Country",
			name: "country",
			id: "country",
			kind: "select",
			required: false,
			filled: false,
			selector: "#country",
			needsManual: true,
		});
		const uncertainSalary = DetectedFieldSchema.parse({
			fieldId: "f-salary",
			frameId: 0,
			label: "Desired Salary",
			name: "salary",
			id: "salary",
			kind: "text",
			required: false,
			filled: true,
			selector: "#salary",
			needsReview: true,
			reviewStatus: "pending",
		});
		const cleanField = DetectedFieldSchema.parse({
			fieldId: "f-email",
			frameId: 0,
			label: "Email",
			name: "email",
			id: "email",
			kind: "email",
			required: true,
			filled: true,
			selector: "#email",
			needsReview: false,
			reviewStatus: "confirmed",
		});

		// Non-elected iframe with attention issues must NOT downgrade filled tab
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 99, fieldCount: 1, fields: [missingEmail] }),
			tabId,
			{ isElectedFrame: false },
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");

		// Elected frame with non-gate attentionCount > 0 downgrades filled -> needs_user_check ("attention")
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 0,
				fieldCount: 3,
				fields: [missingEmail, manualCountry, uncertainSalary],
			}),
			tabId,
			{ isElectedFrame: true },
		);

		const afterDowngrade = await orchestrator.getState();
		expect(afterDowngrade.items[0]?.status).toBe("needs_user_check");
		expect(afterDowngrade.items[0]?.needsUserCheckKind).toBe("attention");
		expect(afterDowngrade.items[0]?.reason).toBe(
			"Missing required fields (1): Email; Needs manual entry (1): Country; Needs review (1): Desired Salary",
		);
		expect(badgeCounts.at(-1)).toBe(1);
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownCountAfterFill,
		);

		// Clean elected-frame scan resolves attention-based needs_user_check back to filled and clears kind
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 0, fieldCount: 1, fields: [cleanField] }),
			tabId,
			{ isElectedFrame: true },
		);

		const afterResolved = await orchestrator.getState();
		expect(afterResolved.items[0]?.status).toBe("filled");
		expect(afterResolved.items[0]?.reason).toBe("");
		expect(afterResolved.items[0]?.needsUserCheckKind).toBeUndefined();
		expect(badgeCounts.at(-1)).toBe(0);

		// Post-fill gate-based needs_user_check (hasCompletedFill === true) promotes back to filled on clean scan without re-running autofill
		expect((await orchestrator.getState()).items[0]?.hasCompletedFill).toBe(true);
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				fillRunId: "fill-gate-1",
				filledCount: 0,
				totalCount: 0,
				blockedByGate: true,
				hasCaptcha: true,
			}),
			tabId,
		);
		expect((await orchestrator.getState()).items[0]?.needsUserCheckKind).toBe("gate");
		expect((await orchestrator.getState()).items[0]?.hasCompletedFill).toBe(true);

		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 0, fieldCount: 1, fields: [cleanField] }),
			tabId,
			{ isElectedFrame: true },
		);
		const afterGateResolved = await orchestrator.getState();
		expect(afterGateResolved.items[0]?.status).toBe("filled");
		expect(afterGateResolved.items[0]?.needsUserCheckKind).toBeUndefined();
		expect(afterGateResolved.items[0]?.hasCompletedFill).toBe(true);
		expect(fillCalls).toBe(0);
	});

	it("clears needsUserCheckKind on filled, filling, failed, pending, skipped, and submitted transitions", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/501",
			"https://boards.greenhouse.io/acme/jobs/502",
			"https://boards.greenhouse.io/acme/jobs/503",
			"https://boards.greenhouse.io/acme/jobs/504",
		]);
		const started = await engine.startQueue();
		const item1 = started.items[0];
		const item2 = started.items[1];
		const item3 = started.items[2];
		const item4 = started.items[3];
		if (!item1 || !item2 || !item3 || !item4 || item1.tabId === null) {
			throw new Error("Expected four queued items with first item opened");
		}

		// needs_user_check -> filled clears kind
		await engine.markTabNeedsUserCheck(item1.tabId, "Missing Email", "attention");
		expect((await engine.getState()).items[0]?.needsUserCheckKind).toBe("attention");
		await engine.markTabFilled(item1.tabId);
		expect((await engine.getState()).items[0]?.needsUserCheckKind).toBeUndefined();

		// needs_user_check -> skipped clears kind
		await engine.processNextAlarm();
		const tab2 = (await engine.getState()).items[1]?.tabId ?? -1;
		await engine.markTabNeedsUserCheck(tab2, "Warning", "other");
		expect((await engine.getState()).items[1]?.needsUserCheckKind).toBe("other");
		await engine.skipItem(item2.id);
		expect((await engine.getState()).items[1]?.status).toBe("skipped");
		expect((await engine.getState()).items[1]?.needsUserCheckKind).toBeUndefined();

		// needs_user_check -> submitted clears kind
		await engine.processNextAlarm();
		const tab3 = (await engine.getState()).items[2]?.tabId ?? -1;
		await engine.markTabNeedsUserCheck(tab3, "Missing Phone", "attention");
		expect((await engine.getState()).items[2]?.needsUserCheckKind).toBe("attention");
		await engine.markItemSubmitted(tab3);
		expect((await engine.getState()).items[2]?.status).toBe("submitted");
		expect((await engine.getState()).items[2]?.needsUserCheckKind).toBeUndefined();

		// opening with stale kind in storage -> filling -> failed clears kind
		await engine.processNextAlarm();
		const stateBeforeFilling = await engine.getState();
		const tab4 = stateBeforeFilling.items[3]?.tabId ?? -1;
		await store.setQueueState({
			...stateBeforeFilling,
			items: stateBeforeFilling.items.map((entry, idx) =>
				idx === 3 ? { ...entry, needsUserCheckKind: "other" } : entry,
			),
		});
		await engine.markTabFilling(tab4);
		expect((await engine.getState()).items[3]?.status).toBe("filling");
		expect((await engine.getState()).items[3]?.needsUserCheckKind).toBeUndefined();

		const stateBeforeFailed = await engine.getState();
		await store.setQueueState({
			...stateBeforeFailed,
			items: stateBeforeFailed.items.map((entry, idx) =>
				idx === 3 ? { ...entry, needsUserCheckKind: "gate" } : entry,
			),
		});
		await engine.markTabFailed(tab4, "Scan failed");
		expect((await engine.getState()).items[3]?.status).toBe("failed");
		expect((await engine.getState()).items[3]?.needsUserCheckKind).toBeUndefined();

		// needs_user_check -> pending (retryItem) clears kind
		await engine.markTabNeedsUserCheck(item1.tabId, "CAPTCHA detected", "gate");
		expect((await engine.getState()).items[0]?.needsUserCheckKind).toBe("gate");
		await engine.retryItem(item1.id);
		expect((await engine.getState()).items[0]?.status).toBe("pending");
		expect((await engine.getState()).items[0]?.needsUserCheckKind).toBeUndefined();
	});

	it("reconciles attention and gate needs_user_check items in place on follow-up scans and suppresses no-op writes", async () => {
		let currentTime = 1_700_000_000_000;
		const baseStore = createLocalStore(createMemoryStorageBackend());
		let setQueueStateCalls = 0;
		const store: typeof baseStore = {
			...baseStore,
			setQueueState: async (nextState) => {
				setQueueStateCalls += 1;
				return baseStore.setQueueState(nextState);
			},
		};
		const mock = createMockChromeApi();
		const badgeCounts: number[] = [];

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			onBadgeCountChange: (count) => {
				badgeCounts.push(count);
			},
			now: () => currentTime,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({ ...makeScanResult({ fieldCount: 3 }), tabId }),
			forwardFillFrame: async () => ({ ok: true }),
			scanRetryDelaysMs: [],
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/600",
			"https://boards.greenhouse.io/acme/jobs/601",
		]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;

		const missingEmail = DetectedFieldSchema.parse({
			fieldId: "f-email",
			frameId: 0,
			label: "Email",
			name: "email",
			id: "email",
			kind: "email",
			required: true,
			filled: false,
			selector: "#email",
		});
		const missingPhone = DetectedFieldSchema.parse({
			fieldId: "f-phone",
			frameId: 0,
			label: "Phone",
			name: "phone",
			id: "phone",
			kind: "tel",
			required: true,
			filled: false,
			selector: "#phone",
		});
		const missingWorkAuth = DetectedFieldSchema.parse({
			fieldId: "f-work-auth",
			frameId: 0,
			label: "Work Authorization",
			name: "work_auth",
			id: "work_auth",
			kind: "select",
			required: true,
			filled: false,
			selector: "#work_auth",
		});
		const filledEmail = DetectedFieldSchema.parse({
			...missingEmail,
			filled: true,
		});
		const filledPhone = DetectedFieldSchema.parse({
			...missingPhone,
			filled: true,
		});
		const filledWorkAuth = DetectedFieldSchema.parse({
			...missingWorkAuth,
			filled: true,
		});

		// Initial fill leaves 3 missing required fields -> needs_user_check ("attention")
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				fillRunId: "fill-partial-1",
				filledCount: 1,
				totalCount: 4,
				missingFields: [missingEmail, missingPhone, missingWorkAuth],
			}),
			tabId,
		);

		const afterFill = await orchestrator.getState();
		expect(afterFill.items[0]?.status).toBe("needs_user_check");
		expect(afterFill.items[0]?.needsUserCheckKind).toBe("attention");
		expect(afterFill.items[0]?.reason).toBe(
			"Missing required fields (3): Email, Phone, Work Authorization",
		);
		const cooldownCountAfterFill = mock.alarmsCreated.filter(
			(alarm) => alarm.name === QUEUE_ALARM_NAME,
		).length;

		// Non-elected frame without a blocking gate must NOT overwrite attention reason
		currentTime += 1_000;
		const writesBeforeNonElected = setQueueStateCalls;
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 99,
				fieldCount: 1,
				fields: [missingWorkAuth],
			}),
			tabId,
			{ isElectedFrame: false },
		);
		expect(setQueueStateCalls).toBe(writesBeforeNonElected);
		expect((await orchestrator.getState()).items[0]?.reason).toBe(
			"Missing required fields (3): Email, Phone, Work Authorization",
		);

		// Partial fix: user fills 2 of 3 fields -> elected-frame scan updates reason in place
		currentTime += 1_000;
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 0,
				fieldCount: 3,
				fields: [filledEmail, filledPhone, missingWorkAuth],
			}),
			tabId,
			{ isElectedFrame: true },
		);

		const afterPartialFix = await orchestrator.getState();
		expect(afterPartialFix.items[0]?.status).toBe("needs_user_check");
		expect(afterPartialFix.items[0]?.needsUserCheckKind).toBe("attention");
		expect(afterPartialFix.items[0]?.reason).toBe(
			"Missing required fields (1): Work Authorization",
		);
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownCountAfterFill,
		);

		// Identical follow-up attention scan -> zero storage writes, no updatedAt change, no badge update
		const partialFixUpdatedAt = afterPartialFix.items[0]?.updatedAt;
		const writesAfterPartialFix = setQueueStateCalls;
		const badgeUpdatesAfterPartialFix = badgeCounts.length;
		currentTime += 5_000;
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 0,
				fieldCount: 3,
				fields: [filledEmail, filledPhone, missingWorkAuth],
			}),
			tabId,
			{ isElectedFrame: true },
		);

		const afterDuplicateAttention = await orchestrator.getState();
		expect(setQueueStateCalls).toBe(writesAfterPartialFix);
		expect(badgeCounts.length).toBe(badgeUpdatesAfterPartialFix);
		expect(afterDuplicateAttention.items[0]?.updatedAt).toBe(partialFixUpdatedAt);

		// Blocking gate scan (top-frame gate update on non-elected frame) escalates attention -> gate ("CAPTCHA detected")
		currentTime += 1_000;
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 0,
				fieldCount: 0,
				hasCaptcha: true,
			}),
			tabId,
			{ isElectedFrame: false, isTopFrameGateUpdate: true },
		);

		const afterCaptchaEscalation = await orchestrator.getState();
		expect(afterCaptchaEscalation.items[0]?.status).toBe("needs_user_check");
		expect(afterCaptchaEscalation.items[0]?.needsUserCheckKind).toBe("gate");
		expect(afterCaptchaEscalation.items[0]?.reason).toBe("CAPTCHA detected");
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownCountAfterFill,
		);

		// Identical follow-up gate scan -> zero storage writes, no updatedAt change, no badge update
		const captchaUpdatedAt = afterCaptchaEscalation.items[0]?.updatedAt;
		const writesAfterCaptcha = setQueueStateCalls;
		const badgeUpdatesAfterCaptcha = badgeCounts.length;
		currentTime += 5_000;
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 0,
				fieldCount: 0,
				hasCaptcha: true,
			}),
			tabId,
			{ isElectedFrame: true },
		);

		const afterDuplicateGate = await orchestrator.getState();
		expect(setQueueStateCalls).toBe(writesAfterCaptcha);
		expect(badgeCounts.length).toBe(badgeUpdatesAfterCaptcha);
		expect(afterDuplicateGate.items[0]?.updatedAt).toBe(captchaUpdatedAt);

		// Gate switches from CAPTCHA detected -> Sign-in required
		currentTime += 1_000;
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 0,
				fieldCount: 0,
				hasCaptcha: false,
				hasLoginWall: true,
			}),
			tabId,
			{ isElectedFrame: true },
		);

		const afterLoginSwitch = await orchestrator.getState();
		expect(afterLoginSwitch.items[0]?.status).toBe("needs_user_check");
		expect(afterLoginSwitch.items[0]?.needsUserCheckKind).toBe("gate");
		expect(afterLoginSwitch.items[0]?.reason).toBe("Sign-in required");
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownCountAfterFill,
		);

		// Gate clears onto a form with remaining field issues -> transitions gate -> attention
		currentTime += 1_000;
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 0,
				fieldCount: 3,
				fields: [filledEmail, filledPhone, missingWorkAuth],
			}),
			tabId,
			{ isElectedFrame: true },
		);

		const afterGateToAttention = await orchestrator.getState();
		expect(afterGateToAttention.items[0]?.status).toBe("needs_user_check");
		expect(afterGateToAttention.items[0]?.needsUserCheckKind).toBe("attention");
		expect(afterGateToAttention.items[0]?.reason).toBe(
			"Missing required fields (1): Work Authorization",
		);
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownCountAfterFill,
		);

		// User fixes final field -> promotes attention -> filled
		currentTime += 1_000;
		await orchestrator.handleScanResult(
			makeScanResult({
				frameId: 0,
				fieldCount: 3,
				fields: [filledEmail, filledPhone, filledWorkAuth],
			}),
			tabId,
			{ isElectedFrame: true },
		);

		const afterCleared = await orchestrator.getState();
		expect(afterCleared.items[0]?.status).toBe("filled");
		expect(afterCleared.items[0]?.reason).toBe("");
		expect(afterCleared.items[0]?.needsUserCheckKind).toBeUndefined();
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownCountAfterFill,
		);
	});

	it("keeps other and legacy undefined needs_user_check holds unchanged across attention and gate scans", async () => {
		let currentTime = 1_700_000_000_000;
		const baseStore = createLocalStore(createMemoryStorageBackend());
		let setQueueStateCalls = 0;
		const store: typeof baseStore = {
			...baseStore,
			setQueueState: async (nextState) => {
				setQueueStateCalls += 1;
				return baseStore.setQueueState(nextState);
			},
		};
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => currentTime,
			random: () => 0.5,
		});
		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({ ...makeScanResult({ fieldCount: 1 }), tabId }),
			forwardFillFrame: async () => ({ ok: true }),
			scanRetryDelaysMs: [],
		});

		await baseStore.setQueueState({
			schemaVersion: 2,
			groupId: null,
			items: [
				{
					id: "other-hold",
					url: "https://boards.greenhouse.io/acme/jobs/701",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/701",
					company: "Acme",
					role: "Engineer",
					atsPlatform: "greenhouse",
					tabId: 801,
					status: "needs_user_check",
					reason: "Resume PDF not attached",
					needsUserCheckKind: "other",
					hasCompletedFill: false,
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "legacy-hold",
					url: "https://boards.greenhouse.io/acme/jobs/702",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/702",
					company: "Acme",
					role: "Engineer",
					atsPlatform: "greenhouse",
					tabId: 802,
					status: "needs_user_check",
					reason: "Legacy review hold",
					hasCompletedFill: false,
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			activeIndex: 0,
			status: "completed",
			nextRunAt: null,
		});

		const missingPhone = DetectedFieldSchema.parse({
			fieldId: "f-phone",
			frameId: 0,
			label: "Phone",
			name: "phone",
			id: "phone",
			kind: "tel",
			required: true,
			filled: false,
			selector: "#phone",
		});

		currentTime += 5_000;
		for (const tabId of [801, 802]) {
			await orchestrator.handleScanResult(
				makeScanResult({ frameId: 0, fieldCount: 1, fields: [missingPhone] }),
				tabId,
				{ isElectedFrame: true },
			);
			await orchestrator.handleScanResult(
				makeScanResult({ frameId: 0, fieldCount: 0, hasCaptcha: true }),
				tabId,
				{ isElectedFrame: true },
			);
		}

		expect(setQueueStateCalls).toBe(0);
		const afterScans = await orchestrator.getState();
		expect(afterScans.items[0]?.status).toBe("needs_user_check");
		expect(afterScans.items[0]?.needsUserCheckKind).toBe("other");
		expect(afterScans.items[0]?.reason).toBe("Resume PDF not attached");
		expect(afterScans.items[0]?.updatedAt).toBe("2026-01-01T00:00:00.000Z");

		expect(afterScans.items[1]?.status).toBe("needs_user_check");
		expect(afterScans.items[1]?.needsUserCheckKind).toBeUndefined();
		expect(afterScans.items[1]?.reason).toBe("Legacy review hold");
		expect(afterScans.items[1]?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
	});

	it("ignores non-elected FILL_COMPLETE without recording fillRunId, honors top-frame blocking gates, and preserves mergedGate on clean elected fills", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const badgeCounts: number[] = [];

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			onBadgeCountChange: (count) => {
				badgeCounts.push(count);
			},
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({ ...makeScanResult({ frameId: 42, fieldCount: 3 }), tabId }),
			forwardFillFrame: async () => ({ ok: true }),
			scanRetryDelaysMs: [],
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/300"]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;

		// 1. Elected child iframe finishes cleanly -> filled
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				frameId: 42,
				fillRunId: "run-elected-1",
				filledCount: 3,
				totalCount: 3,
			}),
			tabId,
			{ isElectedFrame: true },
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");

		// 2. Non-elected zero-field top wrapper frame sends FILL_COMPLETE with shared fillRunId -> ignored, does NOT overwrite filled and does NOT record fillRunId
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				frameId: 0,
				fillRunId: "shared-run-id",
				filledCount: 0,
				totalCount: 0,
			}),
			tabId,
			{ isElectedFrame: false },
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");

		// 3. Elected frame sends FILL_COMPLETE using that same fillRunId with a real warning -> processed (proving fillRunId was NOT recorded when non-elected frame was ignored)
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				frameId: 42,
				fillRunId: "shared-run-id",
				filledCount: 2,
				totalCount: 3,
				warnings: ["Resume upload failed"],
			}),
			tabId,
			{ isElectedFrame: true },
		);
		const afterElectedWarning = await orchestrator.getState();
		expect(afterElectedWarning.items[0]?.status).toBe("needs_user_check");
		expect(afterElectedWarning.items[0]?.reason).toContain("Resume upload failed");

		// 4. Non-elected frame sends clean FILL_COMPLETE -> MUST NOT clear needs_user_check
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				frameId: 0,
				fillRunId: "run-wrapper-clean",
				filledCount: 3,
				totalCount: 3,
			}),
			tabId,
			{ isElectedFrame: false },
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("needs_user_check");

		// 5. Elected frame clears warning -> back to filled
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				frameId: 42,
				fillRunId: "run-elected-clean",
				filledCount: 3,
				totalCount: 3,
			}),
			tabId,
			{ isElectedFrame: true },
		);
		expect((await orchestrator.getState()).items[0]?.status).toBe("filled");
		expect(badgeCounts.at(-1)).toBe(0);

		// 6. Non-elected top frame reports blocking login wall -> transitions to needs_user_check with kind "gate"
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				frameId: 0,
				fillRunId: "run-top-gate",
				filledCount: 0,
				totalCount: 0,
				hasLoginWall: true,
				blockedByGate: true,
			}),
			tabId,
			{
				isElectedFrame: false,
				isTopFrameGateUpdate: true,
				mergedGate: {
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "blocking",
					gateReasons: ["Sign in to apply"],
				},
			},
		);
		const afterTopGate = await orchestrator.getState();
		expect(afterTopGate.items[0]?.status).toBe("needs_user_check");
		expect(afterTopGate.items[0]?.reason).toBe("Sign-in required");
		expect(afterTopGate.items[0]?.needsUserCheckKind).toBe("gate");
		expect(badgeCounts.at(-1)).toBe(1);

		// 7. Elected child iframe finishes cleanly while mergedGate still reports active top-frame login wall -> stays needs_user_check ("gate")
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId,
				frameId: 42,
				fillRunId: "run-child-clean-while-gated",
				filledCount: 3,
				totalCount: 3,
			}),
			tabId,
			{
				isElectedFrame: true,
				mergedGate: {
					hasCaptcha: false,
					hasLoginWall: true,
					gateSeverity: "blocking",
					gateReasons: ["Sign in to apply"],
				},
			},
		);
		const afterChildWhileGated = await orchestrator.getState();
		expect(afterChildWhileGated.items[0]?.status).toBe("needs_user_check");
		expect(afterChildWhileGated.items[0]?.reason).toBe("Sign-in required");
		expect(afterChildWhileGated.items[0]?.needsUserCheckKind).toBe("gate");
	});

	it("triggers autofill on pre-fill login wall clearance for optional/unmarked forms instead of silently marking filled", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const badgeCounts: number[] = [];
		const fillMessages: FillFrameMessage[] = [];

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			onBadgeCountChange: (count) => {
				badgeCounts.push(count);
			},
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({
				...makeScanResult({ frameId: 0, fieldCount: 0, hasLoginWall: true }),
				tabId,
			}),
			forwardFillFrame: async (message) => {
				fillMessages.push(message);
				return makeFillComplete({
					tabId: message.tabId,
					frameId: message.frameId,
					fillRunId: `post-login-fill-${fillMessages.length}`,
					filledCount: 2,
					totalCount: 2,
				});
			},
			scanRetryDelaysMs: [],
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/login-only-optional"]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;

		// Initial tab load hits pre-fill login wall -> needs_user_check ("gate"), hasCompletedFill === false
		await orchestrator.handleTabUpdated(tabId, { status: "complete" });
		const afterGate = await orchestrator.getState();
		expect(afterGate.items[0]?.status).toBe("needs_user_check");
		expect(afterGate.items[0]?.needsUserCheckKind).toBe("gate");
		expect(afterGate.items[0]?.reason).toBe("Sign-in required");
		expect(afterGate.items[0]?.hasCompletedFill).toBe(false);
		expect(fillMessages).toHaveLength(0);
		expect(badgeCounts.at(-1)).toBe(1);

		// User signs in -> form has only optional/unmarked fields (attentionCount === 0)
		const optionalField = DetectedFieldSchema.parse({
			fieldId: "f-linkedin",
			frameId: 7,
			label: "LinkedIn Profile",
			name: "linkedin",
			id: "linkedin",
			kind: "url",
			required: false,
			filled: false,
			selector: "#linkedin",
		});

		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 7, fieldCount: 1, fields: [optionalField] }),
			tabId,
			{ isElectedFrame: true },
		);

		expect(fillMessages).toHaveLength(1);
		expect(fillMessages[0]?.tabId).toBe(tabId);
		expect(fillMessages[0]?.frameId).toBe(7);

		const afterClear = await orchestrator.getState();
		expect(afterClear.items[0]?.status).toBe("filled");
		expect(afterClear.items[0]?.needsUserCheckKind).toBeUndefined();
		expect(afterClear.items[0]?.hasCompletedFill).toBe(true);
		expect(badgeCounts.at(-1)).toBe(0);
	});

	it("triggers autofill on pre-fill CAPTCHA clearance even when revealed form has unfilled required fields", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const fillMessages: FillFrameMessage[] = [];

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const missingEmail = DetectedFieldSchema.parse({
			fieldId: "f-email",
			frameId: 0,
			label: "Email",
			name: "email",
			id: "email",
			kind: "email",
			required: true,
			filled: false,
			selector: "#email",
		});
		const optionalNote = DetectedFieldSchema.parse({
			fieldId: "f-note",
			frameId: 0,
			label: "Note",
			name: "note",
			id: "note",
			kind: "textarea",
			required: false,
			filled: false,
			selector: "#note",
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({
				...makeScanResult({ frameId: 0, fieldCount: 0, hasCaptcha: true }),
				tabId,
			}),
			forwardFillFrame: async (message) => {
				fillMessages.push(message);
				return makeFillComplete({
					tabId: message.tabId,
					frameId: message.frameId,
					fillRunId: `post-captcha-fill-${fillMessages.length}`,
					filledCount: 2,
					totalCount: 2,
				});
			},
			scanRetryDelaysMs: [],
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/captcha-required"]);
		const started = await orchestrator.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;

		await orchestrator.handleTabUpdated(tabId, { status: "complete" });
		const afterCaptcha = await orchestrator.getState();
		expect(afterCaptcha.items[0]?.status).toBe("needs_user_check");
		expect(afterCaptcha.items[0]?.needsUserCheckKind).toBe("gate");
		expect(afterCaptcha.items[0]?.hasCompletedFill).toBe(false);
		expect(fillMessages).toHaveLength(0);

		// CAPTCHA clears onto form with unfilled required + optional fields (attentionCount > 0)
		// Must trigger autofill instead of rewriting hold to "attention" without filling
		await orchestrator.handleScanResult(
			makeScanResult({ frameId: 0, fieldCount: 2, fields: [missingEmail, optionalNote] }),
			tabId,
			{ isElectedFrame: true },
		);

		expect(fillMessages).toHaveLength(1);
		const afterClear = await orchestrator.getState();
		expect(afterClear.items[0]?.status).toBe("filled");
		expect(afterClear.items[0]?.hasCompletedFill).toBe(true);
	});

	it("keeps hasCompletedFill false on pre-fill blockedByGate abort, deduplicates SCAN_RESULT bursts, preserves single-in-flight pacing, and resets on retryItem", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const fillMessages: FillFrameMessage[] = [];
		let resolveDelayedFill: ((value: FillCompleteMessage) => void) | null = null;

		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: mock.chromeApi.alarms,
			scanTab: async (tabId) => ({
				...makeScanResult({ frameId: 0, fieldCount: 1 }),
				tabId,
			}),
			forwardFillFrame: async (message) => {
				fillMessages.push(message);
				return await new Promise<FillCompleteMessage>((resolve) => {
					resolveDelayedFill = resolve;
				});
			},
			scanRetryDelaysMs: [],
		});

		await orchestrator.addUrls([
			"https://boards.greenhouse.io/acme/jobs/burst-1",
			"https://boards.greenhouse.io/acme/jobs/burst-2",
			"https://boards.greenhouse.io/acme/jobs/burst-3",
		]);
		const started = await orchestrator.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;

		// Pre-fill blockedByGate abort via handleFillComplete keeps hasCompletedFill === false
		await orchestrator.handleFillComplete(
			makeFillComplete({
				tabId: tab1,
				fillRunId: "prefill-blocked-1",
				filledCount: 0,
				totalCount: 0,
				blockedByGate: true,
				hasCaptcha: true,
			}),
			tab1,
		);
		const afterBlocked = await orchestrator.getState();
		expect(afterBlocked.items[0]?.status).toBe("needs_user_check");
		expect(afterBlocked.items[0]?.needsUserCheckKind).toBe("gate");
		expect(afterBlocked.items[0]?.hasCompletedFill).toBe(false);

		// Advance queue so tab 2 is currently opening (in-flight)
		await orchestrator.handleAlarm(QUEUE_ALARM_NAME);
		const whileTab2Opening = await orchestrator.getState();
		expect(whileTab2Opening.items[1]?.status).toBe("opening");
		expect(whileTab2Opening.items[2]?.status).toBe("pending");
		const createdTabCountBeforeBurst = mock.createdTabs.length;
		const cooldownCountBeforeBurst = mock.alarmsCreated.filter(
			(alarm) => alarm.name === QUEUE_ALARM_NAME,
		).length;

		// Fire rapid burst of clean SCAN_RESULT events for tab 1 while tab 2 is in flight
		const optionalField = DetectedFieldSchema.parse({
			fieldId: "f-website",
			frameId: 0,
			label: "Website",
			name: "website",
			id: "website",
			kind: "url",
			required: false,
			filled: false,
			selector: "#website",
		});
		const burstScan = makeScanResult({ frameId: 0, fieldCount: 1, fields: [optionalField] });
		const burstPromises = [
			orchestrator.handleScanResult(burstScan, tab1, { isElectedFrame: true }),
			orchestrator.handleScanResult(burstScan, tab1, { isElectedFrame: true }),
			orchestrator.handleScanResult(burstScan, tab1, { isElectedFrame: true }),
		];

		// Allow async state reads to settle so first call dispatches forwardFillFrame
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(fillMessages).toHaveLength(1);
		expect(fillMessages[0]?.tabId).toBe(tab1);

		// Complete the delayed autofill for tab 1
		const resolveFill = resolveDelayedFill as ((value: FillCompleteMessage) => void) | null;
		if (!resolveFill) {
			throw new Error("Expected delayed fill resolver");
		}
		resolveFill(
			makeFillComplete({
				tabId: tab1,
				frameId: 0,
				fillRunId: "post-blocked-fill-1",
				filledCount: 1,
				totalCount: 1,
			}),
		);
		await Promise.all(burstPromises);

		// Tab 1 is now filled with hasCompletedFill === true, while Tab 2 remains opening and Tab 3 was NOT opened
		const afterTab1Filled = await orchestrator.getState();
		expect(afterTab1Filled.items[0]?.status).toBe("filled");
		expect(afterTab1Filled.items[0]?.hasCompletedFill).toBe(true);
		expect(afterTab1Filled.items[1]?.status).toBe("opening");
		expect(afterTab1Filled.items[2]?.status).toBe("pending");
		expect(mock.createdTabs.length).toBe(createdTabCountBeforeBurst);
		expect(mock.alarmsCreated.filter((alarm) => alarm.name === QUEUE_ALARM_NAME).length).toBe(
			cooldownCountBeforeBurst,
		);

		// retryItem resets hasCompletedFill back to false
		const item1Id = afterTab1Filled.items[0]?.id ?? "";
		const retried = await orchestrator.retryItem(item1Id);
		expect(retried.state.items[0]?.status).toBe("pending");
		expect(retried.state.items[0]?.hasCompletedFill).toBe(false);

		// Legacy persisted QueueState without hasCompletedFill defaults to false
		const parsedLegacy = QueueStateSchema.parse({
			schemaVersion: 2,
			groupId: null,
			activeIndex: 0,
			status: "completed",
			nextRunAt: null,
			items: [
				{
					id: "legacy-no-flag",
					url: "https://boards.greenhouse.io/acme/jobs/legacy",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/legacy",
					tabId: 901,
					status: "needs_user_check",
					reason: "Sign-in required",
					needsUserCheckKind: "gate",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		expect(parsedLegacy.items[0]?.hasCompletedFill).toBe(false);
	});
});

describe("single-in-flight queue transition guards", () => {
	it("opens only one tab when startQueue is called twice sequentially or concurrently with two pending items", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);

		// Concurrent double-click startQueue
		const [concurrentFirst, concurrentSecond] = await Promise.all([
			engine.startQueue(),
			engine.startQueue(),
		]);
		expect(concurrentFirst.status).toBe("running");
		expect(concurrentSecond.status).toBe("running");
		expect(mock.createdTabs).toHaveLength(1);

		// Sequential duplicate startQueue while first item is still opening
		const duplicateStart = await engine.startQueue();
		expect(duplicateStart.status).toBe("running");
		expect(duplicateStart.activeIndex).toBe(0);
		expect(duplicateStart.items[0]?.status).toBe("opening");
		expect(duplicateStart.items[1]?.status).toBe("pending");
		expect(mock.createdTabs).toHaveLength(1);
	});

	it("keeps status running when startQueue is called with one opening or filling item and zero pending items", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls(["https://boards.greenhouse.io/acme/jobs/1"]);

		const started = await engine.startQueue();
		const tabId = started.items[0]?.tabId ?? -1;
		expect(started.status).toBe("running");
		expect(started.items[0]?.status).toBe("opening");

		// Duplicate startQueue while the only item is opening
		const whileOpening = await engine.startQueue();
		expect(whileOpening.status).toBe("running");
		expect(whileOpening.activeIndex).toBe(0);
		expect(whileOpening.items[0]?.status).toBe("opening");
		expect(mock.createdTabs).toHaveLength(1);

		// Duplicate startQueue while the only item is filling
		await engine.markTabFilling(tabId);
		const whileFilling = await engine.startQueue();
		expect(whileFilling.status).toBe("running");
		expect(whileFilling.activeIndex).toBe(0);
		expect(whileFilling.items[0]?.status).toBe("filling");
		expect(mock.createdTabs).toHaveLength(1);

		// Calling startQueue while paused with an in-flight item restores running without opening a tab
		await engine.pauseQueue();
		const resumedViaStart = await engine.startQueue();
		expect(resumedViaStart.status).toBe("running");
		expect(resumedViaStart.activeIndex).toBe(0);
		expect(resumedViaStart.items[0]?.status).toBe("filling");
		expect(mock.createdTabs).toHaveLength(1);
	});

	it("clears any pending QUEUE_ALARM_NAME when startQueue opens a pending item immediately", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);

		const started = await engine.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;
		const afterFilled = await engine.markTabFilled(tab1);
		expect(afterFilled.nextRunAt).not.toBeNull();
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);

		const clearedCountBefore = mock.alarmsCleared.filter(
			(name) => name === QUEUE_ALARM_NAME,
		).length;
		const immediateStart = await engine.startQueue();
		expect(immediateStart.status).toBe("running");
		expect(immediateStart.nextRunAt).toBeNull();
		expect(immediateStart.items[1]?.status).toBe("opening");
		expect(mock.createdTabs).toHaveLength(2);
		expect(mock.alarmsCleared.filter((name) => name === QUEUE_ALARM_NAME).length).toBe(
			clearedCountBefore + 1,
		);
	});

	it("returns state unchanged when processNextAlarm fires while an item is opening or filling", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);

		const started = await engine.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;

		// Stale alarm while item 0 is opening
		const afterAlarmOpening = await engine.processNextAlarm();
		expect(afterAlarmOpening.status).toBe("running");
		expect(afterAlarmOpening.activeIndex).toBe(0);
		expect(afterAlarmOpening.items).toEqual(started.items);
		expect(mock.createdTabs).toHaveLength(1);

		// Stale alarm while item 0 is filling
		const filling = await engine.markTabFilling(tab1);
		const afterAlarmFilling = await engine.processNextAlarm();
		expect(afterAlarmFilling.status).toBe("running");
		expect(afterAlarmFilling.activeIndex).toBe(0);
		expect(afterAlarmFilling.items).toEqual(filling.items);
		expect(mock.createdTabs).toHaveLength(1);
	});

	it("does not schedule an alarm or complete the queue when markTabFailed fails a pending item while another item is in flight", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);

		const started = await engine.startQueue();
		const item1 = started.items[0];
		const item2 = started.items[1];
		if (!item1 || !item2 || item1.tabId === null) {
			throw new Error("Expected two items with first item opened");
		}

		// Fail pending item 2 while item 1 is opening (and no other pending items remain)
		const afterPendingFail = await engine.markTabFailed(item2.id, "Blocked URL");
		expect(afterPendingFail.items[0]?.status).toBe("opening");
		expect(afterPendingFail.items[1]?.status).toBe("failed");
		expect(afterPendingFail.items[1]?.reason).toBe("Blocked URL");
		expect(afterPendingFail.status).toBe("running");
		expect(afterPendingFail.nextRunAt).toBeNull();
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(0);

		// Transition item 1 to filling, add a third pending item, and fail that pending item too
		await engine.markTabFilling(item1.tabId);
		const withThird = await engine.addUrls(["https://boards.greenhouse.io/gamma/jobs/3"]);
		const item3 = withThird.items[2];
		if (!item3) {
			throw new Error("Expected third item");
		}
		const afterThirdFail = await engine.markTabFailed(item3.id, "Invalid job");
		expect(afterThirdFail.items[0]?.status).toBe("filling");
		expect(afterThirdFail.items[2]?.status).toBe("failed");
		expect(afterThirdFail.status).toBe("running");
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(0);
	});

	it("still schedules the next pending item or completes the queue when markTabFailed fails an in-flight item", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const mock = createMockChromeApi();
		const engine = createTabQueueEngine({
			store,
			chromeApi: mock.chromeApi,
			now: () => 1_700_000_000_000,
			random: () => 0.5,
		});

		await engine.addUrls([
			"https://boards.greenhouse.io/acme/jobs/1",
			"https://jobs.lever.co/beta/2",
		]);

		// Fail opening item 1 -> schedules next pending item 2
		const started = await engine.startQueue();
		const tab1 = started.items[0]?.tabId ?? -1;
		const afterOpeningFail = await engine.markTabFailed(tab1, "Tab load failed");
		expect(afterOpeningFail.items[0]?.status).toBe("failed");
		expect(afterOpeningFail.status).toBe("running");
		expect(afterOpeningFail.nextRunAt).not.toBeNull();
		expect(mock.alarmsCreated.filter((a) => a.name === QUEUE_ALARM_NAME)).toHaveLength(1);

		// Alarm opens item 2, transition to filling, then fail -> completes queue
		const openedSecond = await engine.processNextAlarm();
		const tab2 = openedSecond.items[1]?.tabId ?? -1;
		await engine.markTabFilling(tab2);
		const afterFillingFail = await engine.markTabFailed(tab2, "Autofill crashed");
		expect(afterFillingFail.items[1]?.status).toBe("failed");
		expect(afterFillingFail.status).toBe("completed");
		expect(afterFillingFail.nextRunAt).toBeNull();
	});
});
