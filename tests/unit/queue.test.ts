import { describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import type {
	FillCompleteMessage,
	FillFrameMessage,
	ScanResultMessage,
} from "../../src/core/messaging/protocol";
import {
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
	STORAGE_KEYS,
	type StorageBackend,
	createLocalStore,
	createMemoryStorageBackend,
} from "../../src/core/storage/localStore";
import { TabQueueView } from "../../src/features/queue/components/TabQueueView";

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
				return makeFillComplete({ tabId: msg.tabId, filledCount: 4, totalCount: 4 });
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

		try {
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
			expect(container.textContent).toContain("RUNNING");

			// Click Pause -> routes QUEUE_PAUSE to background
			await act(async () => {
				findButton("Pause").click();
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(sentMessages).toContain("QUEUE_PAUSE");
			expect(container.textContent).toContain("PAUSED");

			// Background finishes Tab 1 while paused -> UI updates live via chrome.storage.onChanged
			const tab1 = (await orchestrator.getState()).items[0]?.tabId ?? -1;
			await act(async () => {
				await runAsBackground(async () => {
					await orchestrator.handleTabUpdated(tab1, { status: "complete" });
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
			expect(container.textContent).toContain("RUNNING");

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
