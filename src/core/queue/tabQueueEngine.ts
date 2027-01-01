import { detectAtsPlatformFromUrl, parseAtsUrl } from "../ats";
import {
	type AtsPlatform,
	type NeedsUserCheckKind,
	type QueueItem,
	type QueueState,
	QueueStateSchema,
} from "../schema";
import { type LocalStore, localStore as defaultLocalStore } from "../storage/localStore";

export const QUEUE_ALARM_NAME = "pipoapply-queue-next";
export const QUEUE_TIMEOUT_ALARM_NAME = "pipoapply-queue-timeout";
export const QUEUE_TAB_GROUP_TITLE = "PipoApply Queue";
export const QUEUE_TAB_GROUP_COLOR = "blue" as const;
export const MIN_COOLDOWN_MS = 3_000;
export const MAX_COOLDOWN_MS = 8_000;
export const DEFAULT_TAB_TIMEOUT_MS = 45_000;

export type QueueTabGroupColor =
	| "grey"
	| "blue"
	| "red"
	| "yellow"
	| "green"
	| "pink"
	| "purple"
	| "cyan"
	| "orange";

export interface QueueChromeTabsApi {
	create(createProperties: {
		url: string;
		active?: boolean;
	}): Promise<{ id?: number; status?: string }>;
	get?(tabId: number): Promise<{ id?: number; status?: string }>;
	update?(
		tabId: number,
		updateProperties: { active?: boolean },
	): Promise<{ id?: number; status?: string } | undefined>;
	group(options: { groupId?: number; tabIds: number | [number, ...number[]] }): Promise<number>;
}

export interface QueueChromeTabGroupsApi {
	update(
		groupId: number,
		updateProperties: { title?: string; color?: QueueTabGroupColor },
	): Promise<unknown>;
}

export interface QueueChromeAlarmsApi {
	create(name: string, alarmInfo: { delayInMinutes?: number; when?: number }): Promise<void> | void;
	clear(name?: string): Promise<boolean> | boolean;
}

export interface QueueChromeActionApi {
	setBadgeText(details: { text: string }): Promise<void> | void;
	setBadgeBackgroundColor?(details: { color: string }): Promise<void> | void;
}

export interface QueueChromeApi {
	tabs: QueueChromeTabsApi;
	tabGroups: QueueChromeTabGroupsApi;
	alarms: QueueChromeAlarmsApi;
	action: QueueChromeActionApi;
}

export interface QueueUrlInput {
	url: string;
	company?: string;
	role?: string;
	atsPlatform?: AtsPlatform;
}

export interface QueueTabMetadata {
	company?: string;
	role?: string;
	atsPlatform?: AtsPlatform;
}

export type QueueRetryOutcome =
	| "started"
	| "queued_running"
	| "requeued_paused"
	| "requeued_blocked";

export interface QueueRetryItemOptions {
	canStart?: boolean;
}

export interface QueueRetryItemResult {
	state: QueueState;
	outcome: QueueRetryOutcome;
}

export interface MarkTabNeedsUserCheckOptions {
	hasCompletedFill?: boolean;
}

export interface TabQueueEngineDeps {
	store?: LocalStore;
	chromeApi?: QueueChromeApi;
	onBadgeCountChange?: (needsUserCheckCount: number) => Promise<void> | void;
	now?: () => number;
	random?: () => number;
	idGenerator?: () => string;
}

export interface TabQueueEngine {
	getState(): Promise<QueueState>;
	addUrls(inputs: Array<string | QueueUrlInput>): Promise<QueueState>;
	startQueue(): Promise<QueueState>;
	pauseQueue(): Promise<QueueState>;
	resumeQueue(): Promise<QueueState>;
	clearQueue(): Promise<QueueState>;
	removeItem(itemId: string): Promise<QueueState>;
	retryItem(itemId: string, options?: QueueRetryItemOptions): Promise<QueueRetryItemResult>;
	skipItem(itemId: string): Promise<QueueState>;
	openItemTab(itemId: string): Promise<QueueState>;
	markItemSubmitted(
		tabIdOrItemId: number | string,
		matchUrl?: string,
		matchJobKey?: string,
	): Promise<QueueState>;
	markTabFilling(tabIdOrItemId: number | string, metadata?: QueueTabMetadata): Promise<QueueState>;
	markTabNeedsUserCheck(
		tabIdOrItemId: number | string,
		reason: string,
		kind?: NeedsUserCheckKind,
		options?: MarkTabNeedsUserCheckOptions,
	): Promise<QueueState>;
	markTabFailed(tabIdOrItemId: number | string, reason: string): Promise<QueueState>;
	markTabFilled(tabIdOrItemId: number | string): Promise<QueueState>;
	processNextAlarm(): Promise<QueueState>;
}

function getDefaultChromeApi(): QueueChromeApi {
	return {
		tabs: {
			create: (props) => chrome.tabs.create(props),
			get: (tabId) => chrome.tabs.get(tabId),
			update: (tabId, props) => chrome.tabs.update(tabId, props),
			group: (opts) => chrome.tabs.group(opts),
		},
		tabGroups: {
			update: (groupId, props) => chrome.tabGroups.update(groupId, props),
		},
		alarms: {
			create: (name, info) => chrome.alarms.create(name, info as chrome.alarms.AlarmCreateInfo),
			clear: (name) => (name ? chrome.alarms.clear(name) : chrome.alarms.clear()),
		},
		action: {
			setBadgeText: (details) => chrome.action.setBadgeText(details),
			setBadgeBackgroundColor: (details) => chrome.action.setBadgeBackgroundColor(details),
		},
	};
}

function canonicalizeQueueUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) return "";
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return "";
		}
		parsed.hostname = parsed.hostname.toLowerCase();
		parsed.hash = "";
		let pathname = parsed.pathname.replace(/\/+$/, "");
		if (!pathname) pathname = "/";
		parsed.pathname = pathname;
		const serialized = parsed.toString();
		return serialized.endsWith("/") && parsed.search === "" ? serialized.slice(0, -1) : serialized;
	} catch {
		return "";
	}
}

export function computeCooldownMs(randomFn: () => number = Math.random): number {
	const clamped = Math.min(1, Math.max(0, randomFn()));
	return Math.round(MIN_COOLDOWN_MS + clamped * (MAX_COOLDOWN_MS - MIN_COOLDOWN_MS));
}

function findItemIndex(items: QueueItem[], tabIdOrItemId: number | string): number {
	if (typeof tabIdOrItemId === "number") {
		return items.findIndex((item) => item.tabId === tabIdOrItemId);
	}
	return items.findIndex((item) => item.id === tabIdOrItemId);
}

function countNeedsUserCheck(items: QueueItem[]): number {
	return items.filter((item) => item.status === "needs_user_check").length;
}

function isInFlightStatus(status: QueueItem["status"] | undefined): boolean {
	return status === "opening" || status === "filling";
}

function hasInFlightItem(items: QueueItem[]): boolean {
	return items.some((item) => isInFlightStatus(item.status));
}

function canReconcileTabStatus(status: QueueItem["status"]): boolean {
	return (
		isInFlightStatus(status) ||
		status === "filled" ||
		status === "needs_user_check" ||
		status === "failed"
	);
}

function clearNeedsUserCheckKind(item: QueueItem): Omit<QueueItem, "needsUserCheckKind"> {
	const { needsUserCheckKind: _cleared, ...rest } = item;
	return rest;
}

interface TransitionQueueItemOptions {
	resolveIndex: (items: QueueItem[]) => number;
	canTransition?: (target: QueueItem) => boolean;
	updateItem: (target: QueueItem, timestamp: string) => QueueItem;
	nextQueueStatus?: (state: QueueState) => QueueState["status"];
	shouldScheduleNext?: (context: { target: QueueItem; updatedState: QueueState }) => boolean;
	shouldSyncBadge?: boolean;
}

export function createTabQueueEngine(deps: TabQueueEngineDeps = {}): TabQueueEngine {
	const store = deps.store ?? defaultLocalStore;
	const chromeApi = deps.chromeApi ?? getDefaultChromeApi();
	const now = deps.now ?? (() => Date.now());
	const random = deps.random ?? Math.random;
	const idGenerator = deps.idGenerator ?? (() => crypto.randomUUID());

	let mutationChain: Promise<void> = Promise.resolve();

	function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
		const result = mutationChain.then(task, task);
		mutationChain = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	async function syncBadge(state: QueueState): Promise<void> {
		const count = countNeedsUserCheck(state.items);
		if (deps.onBadgeCountChange) {
			await deps.onBadgeCountChange(count);
			return;
		}
		await chromeApi.action.setBadgeText({ text: count > 0 ? String(count) : "" });
		if (count > 0 && chromeApi.action.setBadgeBackgroundColor) {
			await chromeApi.action.setBadgeBackgroundColor({ color: "#D97706" });
		}
	}

	async function completeEmptyPendingQueue(state: QueueState): Promise<QueueState> {
		await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
		if (hasInFlightItem(state.items)) {
			const runningState: QueueState = {
				...state,
				status: state.status === "paused" ? "paused" : "running",
				nextRunAt: null,
			};
			await store.setQueueState(runningState);
			await syncBadge(runningState);
			return runningState;
		}
		const completedState: QueueState = {
			...state,
			status: state.items.length > 0 ? "completed" : "idle",
			nextRunAt: null,
		};
		await store.setQueueState(completedState);
		await syncBadge(completedState);
		return completedState;
	}

	async function createFreshTabGroup(tabId: number): Promise<number | null> {
		try {
			const freshGroupId = await chromeApi.tabs.group({ tabIds: [tabId] });
			try {
				await chromeApi.tabGroups.update(freshGroupId, {
					title: QUEUE_TAB_GROUP_TITLE,
					color: QUEUE_TAB_GROUP_COLOR,
				});
			} catch {
				// Keep the grouped tab even if updating tab group metadata fails
			}
			return freshGroupId;
		} catch {
			// Fall back to an ungrouped tab if tab grouping fails
			return null;
		}
	}

	async function scheduleNextPending(state: QueueState): Promise<QueueState> {
		if (hasInFlightItem(state.items)) {
			if (state.nextRunAt !== null) {
				await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
			}
			const runningState: QueueState = {
				...state,
				status: state.status === "paused" ? "paused" : "running",
				nextRunAt: null,
			};
			await store.setQueueState(runningState);
			await syncBadge(runningState);
			return runningState;
		}

		const nextPendingIdx = state.items.findIndex((item) => item.status === "pending");
		if (nextPendingIdx === -1) {
			return completeEmptyPendingQueue(state);
		}

		const cooldownMs = computeCooldownMs(random);
		const delayInMinutes = cooldownMs / 60_000;
		const nextRunAt = now() + cooldownMs;

		const updatedState: QueueState = {
			...state,
			activeIndex: nextPendingIdx,
			status: "running",
			nextRunAt,
		};
		await store.setQueueState(updatedState);
		await chromeApi.alarms.create(QUEUE_ALARM_NAME, { delayInMinutes });
		await syncBadge(updatedState);
		return updatedState;
	}

	type OpenNextPhase1Result =
		| { done: true; state: QueueState }
		| { done: false; tabId: number | null; existingGroupId: number | null };

	async function openNextPendingItemPhase1(state: QueueState): Promise<OpenNextPhase1Result> {
		if (hasInFlightItem(state.items)) {
			return { done: true, state };
		}

		const nextPendingIdx = state.items.findIndex((item) => item.status === "pending");
		if (nextPendingIdx === -1) {
			return { done: true, state: await completeEmptyPendingQueue(state) };
		}

		const targetItem = state.items[nextPendingIdx];
		if (!targetItem) {
			return { done: true, state };
		}

		let createdTab: { id?: number };
		try {
			createdTab = await chromeApi.tabs.create({ url: targetItem.url, active: false });
		} catch {
			const timestamp = new Date(now()).toISOString();
			const failedItems = state.items.map((item, idx) =>
				idx === nextPendingIdx
					? {
							...item,
							tabId: null,
							status: "failed" as const,
							reason: "Could not open job tab. Open it manually or retry.",
							updatedAt: timestamp,
						}
					: item,
			);
			const failedState: QueueState = {
				...state,
				items: failedItems,
				activeIndex: nextPendingIdx,
				nextRunAt: null,
			};
			return { done: true, state: await scheduleNextPending(failedState) };
		}
		const tabId = typeof createdTab.id === "number" ? createdTab.id : null;

		const timestamp = new Date(now()).toISOString();
		const updatedItems = state.items.map((item, idx) =>
			idx === nextPendingIdx
				? {
						...item,
						tabId,
						status: "opening" as const,
						updatedAt: timestamp,
					}
				: item,
		);

		const openingState: QueueState = {
			...state,
			items: updatedItems,
			activeIndex: nextPendingIdx,
			status: "running",
			nextRunAt: null,
		};

		// Persist tabId and "opening" status immediately before grouping so early
		// tabs.onUpdated("complete") events are never dropped while tabs.group awaits.
		await store.setQueueState(openingState);
		return { done: false, tabId, existingGroupId: state.groupId };
	}

	async function finalizeOpenedTabGrouping(
		tabId: number | null,
		existingGroupId: number | null,
	): Promise<QueueState> {
		let groupId = existingGroupId;
		if (tabId !== null) {
			if (groupId !== null) {
				try {
					groupId = await chromeApi.tabs.group({ groupId, tabIds: [tabId] });
				} catch {
					groupId = await createFreshTabGroup(tabId);
				}
			} else {
				groupId = await createFreshTabGroup(tabId);
			}
		}

		return enqueueMutation(async () => {
			const latestState = await store.getQueueState();
			const shouldUpdateGroup = latestState.items.length > 0 && groupId !== latestState.groupId;
			const finalState: QueueState = shouldUpdateGroup ? { ...latestState, groupId } : latestState;
			if (shouldUpdateGroup) {
				await store.setQueueState(finalState);
			}
			await syncBadge(finalState);
			return finalState;
		});
	}

	async function getState(): Promise<QueueState> {
		return store.getQueueState();
	}

	async function addUrls(inputs: Array<string | QueueUrlInput>): Promise<QueueState> {
		return enqueueMutation(async () => {
			const state = await store.getQueueState();
			const existingCanonical = new Set(
				state.items.map((item) => item.canonicalUrl || canonicalizeQueueUrl(item.url)),
			);
			const timestamp = new Date(now()).toISOString();
			const newItems: QueueItem[] = [];

			for (const input of inputs) {
				const rawUrl = typeof input === "string" ? input : input.url;
				const canonicalUrl = canonicalizeQueueUrl(rawUrl);
				if (!canonicalUrl || existingCanonical.has(canonicalUrl)) {
					continue;
				}
				existingCanonical.add(canonicalUrl);

				newItems.push({
					id: idGenerator(),
					url: rawUrl.trim(),
					canonicalUrl,
					company: typeof input === "string" ? "" : (input.company ?? ""),
					role: typeof input === "string" ? "" : (input.role ?? ""),
					atsPlatform:
						typeof input === "string"
							? detectAtsPlatformFromUrl(canonicalUrl)
							: (input.atsPlatform ?? detectAtsPlatformFromUrl(canonicalUrl)),
					tabId: null,
					status: "pending",
					reason: "",
					hasCompletedFill: false,
					updatedAt: timestamp,
				});
			}

			if (newItems.length === 0) {
				return state;
			}

			const nextStatus = state.status === "completed" ? "idle" : state.status;
			const nextState: QueueState = {
				...state,
				items: [...state.items, ...newItems],
				status: nextStatus,
			};
			await store.setQueueState(nextState);
			return nextState;
		});
	}

	async function startQueue(): Promise<QueueState> {
		const phase1 = await enqueueMutation(async (): Promise<OpenNextPhase1Result> => {
			const state = await store.getQueueState();
			if (hasInFlightItem(state.items)) {
				if (state.nextRunAt !== null) {
					await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
				}
				const runningState: QueueState = {
					...state,
					status: "running",
					nextRunAt: null,
				};
				if (state.status !== "running" || state.nextRunAt !== null) {
					await store.setQueueState(runningState);
				}
				return { done: true, state: runningState };
			}

			const hasPending = state.items.some((item) => item.status === "pending");
			if (!hasPending) {
				return { done: true, state: await completeEmptyPendingQueue(state) };
			}

			await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
			const runningState: QueueState = {
				...state,
				status: "running",
				nextRunAt: null,
			};
			await store.setQueueState(runningState);
			return openNextPendingItemPhase1(runningState);
		});

		if (phase1.done) {
			return phase1.state;
		}
		return finalizeOpenedTabGrouping(phase1.tabId, phase1.existingGroupId);
	}

	async function pauseQueue(): Promise<QueueState> {
		return enqueueMutation(async () => {
			const state = await store.getQueueState();
			await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
			const pausedState: QueueState = {
				...state,
				status: state.status === "running" ? "paused" : state.status,
				nextRunAt: null,
			};
			await store.setQueueState(pausedState);
			return pausedState;
		});
	}

	async function resumeQueue(): Promise<QueueState> {
		return enqueueMutation(async () => {
			const state = await store.getQueueState();
			if (state.status !== "paused") {
				return state;
			}

			if (hasInFlightItem(state.items)) {
				const runningState: QueueState = {
					...state,
					status: "running",
				};
				await store.setQueueState(runningState);
				return runningState;
			}

			return scheduleNextPending({
				...state,
				status: "running",
			});
		});
	}

	async function clearQueue(): Promise<QueueState> {
		return enqueueMutation(async () => {
			await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
			const emptyState = QueueStateSchema.parse({});
			await store.setQueueState(emptyState);
			await syncBadge(emptyState);
			return emptyState;
		});
	}

	async function removeItem(itemId: string): Promise<QueueState> {
		return enqueueMutation(async () => {
			const state = await store.getQueueState();
			const idx = state.items.findIndex((item) => item.id === itemId);
			if (idx === -1) {
				return state;
			}

			const removedItem = state.items[idx];
			const remainingItems = state.items.filter((item) => item.id !== itemId);

			if (remainingItems.length === 0) {
				await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
				const idleState: QueueState = {
					...state,
					items: [],
					activeIndex: 0,
					status: "idle",
					nextRunAt: null,
				};
				await store.setQueueState(idleState);
				await syncBadge(idleState);
				return idleState;
			}

			const nextActiveIndex = Math.max(0, Math.min(state.activeIndex, remainingItems.length - 1));
			const updatedState: QueueState = {
				...state,
				items: remainingItems,
				activeIndex: nextActiveIndex,
			};

			const wasInFlight = isInFlightStatus(removedItem?.status);
			if (wasInFlight && updatedState.status === "running") {
				return scheduleNextPending(updatedState);
			}

			await store.setQueueState(updatedState);
			await syncBadge(updatedState);
			return updatedState;
		});
	}

	async function openItemTab(itemId: string): Promise<QueueState> {
		return enqueueMutation(async () => {
			const state = await store.getQueueState();
			const idx = state.items.findIndex((item) => item.id === itemId);
			if (idx === -1) {
				return state;
			}

			const target = state.items[idx];
			if (!target) {
				return state;
			}

			if (target.tabId !== null && chromeApi.tabs.update) {
				try {
					await chromeApi.tabs.update(target.tabId, { active: true });
					return state;
				} catch {
					// Tab was closed; fall through to create a fresh active tab and rebind tabId.
				}
			}

			const createdTab = await chromeApi.tabs.create({ url: target.url, active: true });
			const newTabId = typeof createdTab.id === "number" ? createdTab.id : null;
			const timestamp = new Date(now()).toISOString();
			const updatedItems = state.items.map((item, i) =>
				i === idx
					? {
							...item,
							tabId: newTabId,
							updatedAt: timestamp,
						}
					: item,
			);
			const updatedState: QueueState = {
				...state,
				items: updatedItems,
			};
			await store.setQueueState(updatedState);
			return updatedState;
		});
	}

	async function transitionQueueItem(options: TransitionQueueItemOptions): Promise<QueueState> {
		return enqueueMutation(async () => {
			const state = await store.getQueueState();
			const idx = options.resolveIndex(state.items);
			if (idx === -1) {
				return state;
			}

			const target = state.items[idx];
			if (!target || (options.canTransition && !options.canTransition(target))) {
				return state;
			}

			const timestamp = new Date(now()).toISOString();
			const updatedItems = state.items.map((item, i) =>
				i === idx ? options.updateItem(item, timestamp) : item,
			);

			const updatedState: QueueState = options.nextQueueStatus
				? {
						...state,
						items: updatedItems,
						status: options.nextQueueStatus(state),
					}
				: {
						...state,
						items: updatedItems,
					};

			if (options.shouldScheduleNext?.({ target, updatedState })) {
				return scheduleNextPending(updatedState);
			}

			await store.setQueueState(updatedState);
			if (options.shouldSyncBadge !== false) {
				await syncBadge(updatedState);
			}
			return updatedState;
		});
	}

	async function retryItem(
		itemId: string,
		options?: QueueRetryItemOptions,
	): Promise<QueueRetryItemResult> {
		const canStart = options?.canStart === true;
		const pausedBlocked = options?.canStart === false;
		type RetryPhase1Result =
			| { done: true; state: QueueState; outcome: QueueRetryOutcome }
			| { done: false; tabId: number | null; existingGroupId: number | null };

		const phase1 = await enqueueMutation(async (): Promise<RetryPhase1Result> => {
			const state = await store.getQueueState();
			const idx = state.items.findIndex((item) => item.id === itemId);
			if (idx === -1) {
				const fallbackOutcome: QueueRetryOutcome =
					state.status === "running"
						? "queued_running"
						: state.status === "paused"
							? pausedBlocked
								? "requeued_blocked"
								: "requeued_paused"
							: "requeued_blocked";
				return { done: true, state, outcome: fallbackOutcome };
			}

			const timestamp = new Date(now()).toISOString();
			const updatedItems = state.items.map((item, i) =>
				i === idx
					? {
							...clearNeedsUserCheckKind(item),
							tabId: null,
							status: "pending" as const,
							reason: "",
							hasCompletedFill: false,
							updatedAt: timestamp,
						}
					: item,
			);

			if (state.status === "running") {
				const updatedState: QueueState = {
					...state,
					items: updatedItems,
				};
				const hasOtherInFlight = hasInFlightItem(updatedState.items);
				if (!hasOtherInFlight && updatedState.nextRunAt === null) {
					const scheduledState = await scheduleNextPending(updatedState);
					return { done: true, state: scheduledState, outcome: "queued_running" };
				}
				await store.setQueueState(updatedState);
				await syncBadge(updatedState);
				return { done: true, state: updatedState, outcome: "queued_running" };
			}

			if (state.status === "paused") {
				const updatedState: QueueState = {
					...state,
					items: updatedItems,
				};
				await store.setQueueState(updatedState);
				await syncBadge(updatedState);
				return {
					done: true,
					state: updatedState,
					outcome: pausedBlocked ? "requeued_blocked" : "requeued_paused",
				};
			}

			// Queue was "completed" or "idle"
			if (!canStart) {
				const idleState: QueueState = {
					...state,
					items: updatedItems,
					status: "idle",
				};
				await store.setQueueState(idleState);
				await syncBadge(idleState);
				return { done: true, state: idleState, outcome: "requeued_blocked" };
			}

			await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
			const runningState: QueueState = {
				...state,
				items: updatedItems,
				status: "running",
				nextRunAt: null,
			};
			await store.setQueueState(runningState);
			const opened = await openNextPendingItemPhase1(runningState);
			if (opened.done) {
				return { done: true, state: opened.state, outcome: "started" };
			}
			return {
				done: false,
				tabId: opened.tabId,
				existingGroupId: opened.existingGroupId,
			};
		});

		if (phase1.done) {
			return { state: phase1.state, outcome: phase1.outcome };
		}
		const groupedState = await finalizeOpenedTabGrouping(phase1.tabId, phase1.existingGroupId);
		return { state: groupedState, outcome: "started" };
	}

	async function skipItem(itemId: string): Promise<QueueState> {
		return transitionQueueItem({
			resolveIndex: (items) => items.findIndex((item) => item.id === itemId),
			updateItem: (item, timestamp) => ({
				...clearNeedsUserCheckKind(item),
				status: "skipped",
				reason: "",
				updatedAt: timestamp,
			}),
			shouldScheduleNext: ({ target, updatedState }) => {
				const wasInFlight = isInFlightStatus(target.status);
				const hasOtherInFlight = hasInFlightItem(updatedState.items);
				return (
					updatedState.status === "running" &&
					(wasInFlight || (!hasOtherInFlight && updatedState.nextRunAt === null))
				);
			},
		});
	}

	async function markItemSubmitted(
		tabIdOrItemId: number | string,
		matchUrl?: string,
		matchJobKey?: string,
	): Promise<QueueState> {
		return transitionQueueItem({
			resolveIndex: (items) => {
				let idx =
					typeof tabIdOrItemId === "number" || tabIdOrItemId.length > 0
						? findItemIndex(items, tabIdOrItemId)
						: -1;

				if (idx === -1) {
					const targetJobKeys = new Set<string>();
					if (matchJobKey?.trim()) {
						targetJobKeys.add(matchJobKey.trim());
					}
					if (matchUrl) {
						const extractedJobKey = parseAtsUrl(matchUrl).jobKey.trim();
						if (extractedJobKey) {
							targetJobKeys.add(extractedJobKey);
						}
					}
					if (targetJobKeys.size > 0) {
						idx = items.findIndex((item) => {
							const itemJobKey = parseAtsUrl(item.canonicalUrl || item.url).jobKey.trim();
							return Boolean(itemJobKey) && targetJobKeys.has(itemJobKey);
						});
					}
				}

				if (idx === -1 && matchUrl) {
					const canonicalTarget = canonicalizeQueueUrl(matchUrl);
					idx = items.findIndex((item) => {
						if (canonicalTarget) {
							const itemCanonical = item.canonicalUrl || canonicalizeQueueUrl(item.url);
							if (itemCanonical === canonicalTarget) return true;
						}
						return item.url === matchUrl;
					});
				}

				return idx;
			},
			updateItem: (item, timestamp) => ({
				...clearNeedsUserCheckKind(item),
				status: "submitted",
				reason: "",
				updatedAt: timestamp,
			}),
			shouldScheduleNext: ({ target, updatedState }) =>
				isInFlightStatus(target.status) && updatedState.status === "running",
		});
	}

	async function markTabFilling(
		tabIdOrItemId: number | string,
		metadata?: QueueTabMetadata,
	): Promise<QueueState> {
		return transitionQueueItem({
			resolveIndex: (items) => findItemIndex(items, tabIdOrItemId),
			canTransition: (target) => target.status === "opening",
			updateItem: (item, timestamp) => ({
				...clearNeedsUserCheckKind(item),
				status: "filling",
				company: metadata?.company?.trim() || item.company,
				role: metadata?.role?.trim() || item.role,
				atsPlatform:
					metadata?.atsPlatform && metadata.atsPlatform !== "custom"
						? metadata.atsPlatform
						: item.atsPlatform,
				reason: "",
				updatedAt: timestamp,
			}),
			shouldSyncBadge: false,
		});
	}

	async function markTabNeedsUserCheck(
		tabIdOrItemId: number | string,
		reason: string,
		kind: NeedsUserCheckKind = "other",
		options?: MarkTabNeedsUserCheckOptions,
	): Promise<QueueState> {
		return transitionQueueItem({
			resolveIndex: (items) => findItemIndex(items, tabIdOrItemId),
			canTransition: (target) => canReconcileTabStatus(target.status),
			updateItem: (item, timestamp) => ({
				...item,
				status: "needs_user_check",
				reason: reason.trim(),
				needsUserCheckKind: kind,
				hasCompletedFill:
					options?.hasCompletedFill !== undefined
						? options.hasCompletedFill
						: kind === "attention"
							? true
							: (item.hasCompletedFill ?? false),
				updatedAt: timestamp,
			}),
			shouldScheduleNext: ({ target, updatedState }) =>
				isInFlightStatus(target.status) && updatedState.status === "running",
		});
	}

	async function markTabFailed(
		tabIdOrItemId: number | string,
		reason: string,
	): Promise<QueueState> {
		return transitionQueueItem({
			resolveIndex: (items) => findItemIndex(items, tabIdOrItemId),
			canTransition: (target) => target.status === "pending" || isInFlightStatus(target.status),
			updateItem: (item, timestamp) => ({
				...clearNeedsUserCheckKind(item),
				status: "failed",
				reason: reason.trim() || "Could not process job tab.",
				updatedAt: timestamp,
			}),
			shouldScheduleNext: ({ target, updatedState }) =>
				updatedState.status === "running" &&
				isInFlightStatus(target.status) &&
				!hasInFlightItem(updatedState.items),
		});
	}

	async function markTabFilled(tabIdOrItemId: number | string): Promise<QueueState> {
		return transitionQueueItem({
			resolveIndex: (items) => findItemIndex(items, tabIdOrItemId),
			canTransition: (target) => canReconcileTabStatus(target.status),
			updateItem: (item, timestamp) => ({
				...clearNeedsUserCheckKind(item),
				status: "filled",
				reason: "",
				hasCompletedFill: true,
				updatedAt: timestamp,
			}),
			shouldScheduleNext: ({ target, updatedState }) =>
				isInFlightStatus(target.status) && updatedState.status === "running",
		});
	}

	async function processNextAlarm(): Promise<QueueState> {
		const phase1 = await enqueueMutation(async (): Promise<OpenNextPhase1Result> => {
			const state = await store.getQueueState();
			if (state.status !== "running" || hasInFlightItem(state.items)) {
				return { done: true, state };
			}
			return openNextPendingItemPhase1(state);
		});
		if (phase1.done) {
			return phase1.state;
		}
		return finalizeOpenedTabGrouping(phase1.tabId, phase1.existingGroupId);
	}

	return {
		getState,
		addUrls,
		startQueue,
		pauseQueue,
		resumeQueue,
		clearQueue,
		removeItem,
		retryItem,
		skipItem,
		openItemTab,
		markItemSubmitted,
		markTabFilling,
		markTabNeedsUserCheck,
		markTabFailed,
		markTabFilled,
		processNextAlarm,
	};
}
