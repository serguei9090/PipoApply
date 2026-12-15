import { describe, expect, it } from "bun:test";
import {
	MAX_COOLDOWN_MS,
	MIN_COOLDOWN_MS,
	QUEUE_ALARM_NAME,
	QUEUE_TAB_GROUP_COLOR,
	QUEUE_TAB_GROUP_TITLE,
	type QueueChromeApi,
	computeCooldownMs,
	createTabQueueEngine,
} from "../../src/core/queue";
import { createLocalStore, createMemoryStorageBackend } from "../../src/core/storage/localStore";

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
