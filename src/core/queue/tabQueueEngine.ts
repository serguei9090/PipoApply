import { type AtsPlatform, type QueueItem, type QueueState, QueueStateSchema } from "../schema";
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
	retryItem(itemId: string): Promise<QueueState>;
	skipItem(itemId: string): Promise<QueueState>;
	markItemSubmitted(tabIdOrItemId: number | string, matchUrl?: string): Promise<QueueState>;
	markTabFilling(tabIdOrItemId: number | string, metadata?: QueueTabMetadata): Promise<QueueState>;
	markTabNeedsUserCheck(tabIdOrItemId: number | string, reason: string): Promise<QueueState>;
	markTabFailed(tabIdOrItemId: number | string, reason: string): Promise<QueueState>;
	markTabFilled(tabIdOrItemId: number | string): Promise<QueueState>;
	processNextAlarm(): Promise<QueueState>;
}

function getDefaultChromeApi(): QueueChromeApi {
	return {
		tabs: {
			create: (props) => chrome.tabs.create(props),
			get: (tabId) => chrome.tabs.get(tabId),
			group: (opts) => chrome.tabs.group(opts),
		},
		tabGroups: {
			update: (groupId, props) => chrome.tabGroups.update(groupId, props),
		},
		alarms: {
			create: (name, info) => chrome.alarms.create(name, info),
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

function detectAtsPlatform(url: string): AtsPlatform {
	try {
		const host = new URL(url).hostname.toLowerCase();
		if (host.endsWith("greenhouse.io")) return "greenhouse";
		if (host.endsWith("lever.co")) return "lever";
		if (host.endsWith("ashbyhq.com")) return "ashby";
		if (host.endsWith("myworkdayjobs.com")) return "workday";
		if (host.endsWith("icims.com")) return "icims";
		if (host.endsWith("smartrecruiters.com")) return "smartrecruiters";
		if (host.endsWith("bamboohr.com")) return "bamboohr";
		if (host.endsWith("taleo.net")) return "taleo";
		if (host === "ats.rippling.com" || host.endsWith(".ats.rippling.com")) return "rippling";
		if (host.endsWith("workable.com")) return "workable";
		return "custom";
	} catch {
		return "custom";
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

export function createTabQueueEngine(deps: TabQueueEngineDeps = {}): TabQueueEngine {
	const store = deps.store ?? defaultLocalStore;
	const chromeApi = deps.chromeApi ?? getDefaultChromeApi();
	const now = deps.now ?? (() => Date.now());
	const random = deps.random ?? Math.random;
	const idGenerator =
		deps.idGenerator ??
		(() =>
			typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
				? crypto.randomUUID()
				: `q-${now()}-${Math.floor(random() * 1_000_000)}`);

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

	async function scheduleNextPending(state: QueueState): Promise<QueueState> {
		const nextPendingIdx = state.items.findIndex((item) => item.status === "pending");
		if (nextPendingIdx === -1) {
			await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
			const completedState: QueueState = {
				...state,
				status: state.items.length > 0 ? "completed" : "idle",
				nextRunAt: null,
			};
			await store.setQueueState(completedState);
			await syncBadge(completedState);
			return completedState;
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

	async function openNextPendingItem(state: QueueState): Promise<QueueState> {
		const nextPendingIdx = state.items.findIndex((item) => item.status === "pending");
		if (nextPendingIdx === -1) {
			await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
			const completedState: QueueState = {
				...state,
				status: state.items.length > 0 ? "completed" : "idle",
				nextRunAt: null,
			};
			await store.setQueueState(completedState);
			await syncBadge(completedState);
			return completedState;
		}

		const targetItem = state.items[nextPendingIdx];
		if (!targetItem) {
			return state;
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
			return scheduleNextPending(failedState);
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

		let groupId = state.groupId;
		if (tabId !== null) {
			if (groupId !== null) {
				try {
					groupId = await chromeApi.tabs.group({ groupId, tabIds: [tabId] });
				} catch {
					try {
						const freshGroupId = await chromeApi.tabs.group({ tabIds: [tabId] });
						groupId = freshGroupId;
						try {
							await chromeApi.tabGroups.update(freshGroupId, {
								title: QUEUE_TAB_GROUP_TITLE,
								color: QUEUE_TAB_GROUP_COLOR,
							});
						} catch {
							// Keep the grouped tab even if updating tab group metadata fails
						}
					} catch {
						// Fall back to an ungrouped tab if tab grouping fails
						groupId = null;
					}
				}
			} else {
				try {
					const freshGroupId = await chromeApi.tabs.group({ tabIds: [tabId] });
					groupId = freshGroupId;
					try {
						await chromeApi.tabGroups.update(freshGroupId, {
							title: QUEUE_TAB_GROUP_TITLE,
							color: QUEUE_TAB_GROUP_COLOR,
						});
					} catch {
						// Keep the grouped tab even if updating tab group metadata fails
					}
				} catch {
					// Fall back to an ungrouped tab if tab grouping fails
					groupId = null;
				}
			}
		}

		const latestState = await store.getQueueState();
		const finalState: QueueState =
			groupId !== latestState.groupId ? { ...latestState, groupId } : latestState;
		if (groupId !== latestState.groupId) {
			await store.setQueueState(finalState);
		}
		await syncBadge(finalState);
		return finalState;
	}

	async function getState(): Promise<QueueState> {
		return store.getQueueState();
	}

	async function addUrls(inputs: Array<string | QueueUrlInput>): Promise<QueueState> {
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
						? detectAtsPlatform(canonicalUrl)
						: (input.atsPlatform ?? detectAtsPlatform(canonicalUrl)),
				tabId: null,
				status: "pending",
				reason: "",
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
	}

	async function startQueue(): Promise<QueueState> {
		const state = await store.getQueueState();
		const hasPending = state.items.some((item) => item.status === "pending");
		if (!hasPending) {
			const finalState: QueueState = {
				...state,
				status: state.items.length > 0 ? "completed" : "idle",
				nextRunAt: null,
			};
			await store.setQueueState(finalState);
			await syncBadge(finalState);
			return finalState;
		}

		const runningState: QueueState = {
			...state,
			status: "running",
		};
		await store.setQueueState(runningState);
		return openNextPendingItem(runningState);
	}

	async function pauseQueue(): Promise<QueueState> {
		const state = await store.getQueueState();
		await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
		const pausedState: QueueState = {
			...state,
			status: state.status === "running" ? "paused" : state.status,
			nextRunAt: null,
		};
		await store.setQueueState(pausedState);
		return pausedState;
	}

	async function resumeQueue(): Promise<QueueState> {
		const state = await store.getQueueState();
		if (state.status !== "paused") {
			return state;
		}

		const hasInFlight = state.items.some(
			(item) => item.status === "opening" || item.status === "filling",
		);
		if (hasInFlight) {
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
	}

	async function clearQueue(): Promise<QueueState> {
		await chromeApi.alarms.clear(QUEUE_ALARM_NAME);
		const emptyState = QueueStateSchema.parse({});
		await store.setQueueState(emptyState);
		await syncBadge(emptyState);
		return emptyState;
	}

	async function removeItem(itemId: string): Promise<QueueState> {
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

		const wasInFlight = removedItem?.status === "opening" || removedItem?.status === "filling";
		if (wasInFlight && updatedState.status === "running") {
			return scheduleNextPending(updatedState);
		}

		await store.setQueueState(updatedState);
		await syncBadge(updatedState);
		return updatedState;
	}

	async function retryItem(itemId: string): Promise<QueueState> {
		const state = await store.getQueueState();
		const idx = state.items.findIndex((item) => item.id === itemId);
		if (idx === -1) {
			return state;
		}

		const timestamp = new Date(now()).toISOString();
		const updatedItems = state.items.map((item, i) =>
			i === idx
				? {
						...item,
						tabId: null,
						status: "pending" as const,
						reason: "",
						updatedAt: timestamp,
					}
				: item,
		);

		const nextStatus = state.status === "completed" ? "idle" : state.status;
		const updatedState: QueueState = {
			...state,
			items: updatedItems,
			status: nextStatus,
		};

		const hasOtherInFlight = updatedItems.some(
			(item) => item.status === "opening" || item.status === "filling",
		);
		if (updatedState.status === "running" && !hasOtherInFlight && updatedState.nextRunAt === null) {
			return scheduleNextPending(updatedState);
		}

		await store.setQueueState(updatedState);
		await syncBadge(updatedState);
		return updatedState;
	}

	async function skipItem(itemId: string): Promise<QueueState> {
		const state = await store.getQueueState();
		const idx = state.items.findIndex((item) => item.id === itemId);
		if (idx === -1) {
			return state;
		}

		const target = state.items[idx];
		const wasInFlight = target?.status === "opening" || target?.status === "filling";
		const timestamp = new Date(now()).toISOString();
		const updatedItems = state.items.map((item, i) =>
			i === idx
				? {
						...item,
						status: "skipped" as const,
						reason: "",
						updatedAt: timestamp,
					}
				: item,
		);

		const updatedState: QueueState = {
			...state,
			items: updatedItems,
		};

		const hasOtherInFlight = updatedItems.some(
			(item) => item.status === "opening" || item.status === "filling",
		);
		if (
			updatedState.status === "running" &&
			(wasInFlight || (!hasOtherInFlight && updatedState.nextRunAt === null))
		) {
			return scheduleNextPending(updatedState);
		}

		await store.setQueueState(updatedState);
		await syncBadge(updatedState);
		return updatedState;
	}

	async function markItemSubmitted(
		tabIdOrItemId: number | string,
		matchUrl?: string,
	): Promise<QueueState> {
		const state = await store.getQueueState();
		let idx =
			typeof tabIdOrItemId === "number" || tabIdOrItemId.length > 0
				? findItemIndex(state.items, tabIdOrItemId)
				: -1;

		if (idx === -1 && matchUrl) {
			const canonicalTarget = canonicalizeQueueUrl(matchUrl);
			idx = state.items.findIndex((item) => {
				if (canonicalTarget) {
					const itemCanonical = item.canonicalUrl || canonicalizeQueueUrl(item.url);
					if (itemCanonical === canonicalTarget) return true;
				}
				return item.url === matchUrl;
			});
		}

		if (idx === -1) {
			return state;
		}

		const target = state.items[idx];
		if (!target) {
			return state;
		}

		const wasInFlight = target.status === "opening" || target.status === "filling";
		const timestamp = new Date(now()).toISOString();
		const updatedItems = state.items.map((item, i) =>
			i === idx
				? {
						...item,
						status: "submitted" as const,
						reason: "",
						updatedAt: timestamp,
					}
				: item,
		);

		const updatedState: QueueState = {
			...state,
			items: updatedItems,
		};

		if (wasInFlight && updatedState.status === "running") {
			return scheduleNextPending(updatedState);
		}

		await store.setQueueState(updatedState);
		await syncBadge(updatedState);
		return updatedState;
	}

	async function markTabFilling(
		tabIdOrItemId: number | string,
		metadata?: QueueTabMetadata,
	): Promise<QueueState> {
		const state = await store.getQueueState();
		const idx = findItemIndex(state.items, tabIdOrItemId);
		if (idx === -1) {
			return state;
		}

		const target = state.items[idx];
		if (!target || target.status !== "opening") {
			return state;
		}

		const timestamp = new Date(now()).toISOString();
		const nextCompany = metadata?.company?.trim() || target.company;
		const nextRole = metadata?.role?.trim() || target.role;
		const nextAtsPlatform =
			metadata?.atsPlatform && metadata.atsPlatform !== "custom"
				? metadata.atsPlatform
				: target.atsPlatform;

		const updatedItems = state.items.map((item, i) =>
			i === idx
				? {
						...item,
						status: "filling" as const,
						company: nextCompany,
						role: nextRole,
						atsPlatform: nextAtsPlatform,
						reason: "",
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
	}

	async function markTabNeedsUserCheck(
		tabIdOrItemId: number | string,
		reason: string,
	): Promise<QueueState> {
		const state = await store.getQueueState();
		const idx = findItemIndex(state.items, tabIdOrItemId);
		if (idx === -1) {
			return state;
		}

		const target = state.items[idx];
		if (
			!target ||
			(target.status !== "opening" &&
				target.status !== "filling" &&
				target.status !== "needs_user_check" &&
				target.status !== "failed")
		) {
			return state;
		}

		const wasInFlight = target.status === "opening" || target.status === "filling";
		const timestamp = new Date(now()).toISOString();
		const updatedItems = state.items.map((item, i) =>
			i === idx
				? {
						...item,
						status: "needs_user_check" as const,
						reason: reason.trim(),
						updatedAt: timestamp,
					}
				: item,
		);

		const updatedState: QueueState = {
			...state,
			items: updatedItems,
		};

		if (wasInFlight && updatedState.status === "running") {
			return scheduleNextPending(updatedState);
		}

		await store.setQueueState(updatedState);
		await syncBadge(updatedState);
		return updatedState;
	}

	async function markTabFailed(
		tabIdOrItemId: number | string,
		reason: string,
	): Promise<QueueState> {
		const state = await store.getQueueState();
		const idx = findItemIndex(state.items, tabIdOrItemId);
		if (idx === -1) {
			return state;
		}

		const target = state.items[idx];
		if (
			!target ||
			(target.status !== "pending" && target.status !== "opening" && target.status !== "filling")
		) {
			return state;
		}

		const timestamp = new Date(now()).toISOString();
		const updatedItems = state.items.map((item, i) =>
			i === idx
				? {
						...item,
						status: "failed" as const,
						reason: reason.trim() || "Could not process job tab.",
						updatedAt: timestamp,
					}
				: item,
		);

		const updatedState: QueueState = {
			...state,
			items: updatedItems,
		};

		if (updatedState.status === "running") {
			return scheduleNextPending(updatedState);
		}

		await store.setQueueState(updatedState);
		await syncBadge(updatedState);
		return updatedState;
	}

	async function markTabFilled(tabIdOrItemId: number | string): Promise<QueueState> {
		const state = await store.getQueueState();
		const idx = findItemIndex(state.items, tabIdOrItemId);
		if (idx === -1) {
			return state;
		}

		const target = state.items[idx];
		if (
			!target ||
			(target.status !== "opening" &&
				target.status !== "filling" &&
				target.status !== "needs_user_check" &&
				target.status !== "failed")
		) {
			return state;
		}

		const wasInFlight = target.status === "opening" || target.status === "filling";
		const timestamp = new Date(now()).toISOString();
		const updatedItems = state.items.map((item, i) =>
			i === idx
				? {
						...item,
						status: "filled" as const,
						reason: "",
						updatedAt: timestamp,
					}
				: item,
		);

		const updatedState: QueueState = {
			...state,
			items: updatedItems,
		};

		if (wasInFlight && updatedState.status === "running") {
			return scheduleNextPending(updatedState);
		}

		await store.setQueueState(updatedState);
		await syncBadge(updatedState);
		return updatedState;
	}

	async function processNextAlarm(): Promise<QueueState> {
		const state = await store.getQueueState();
		if (state.status !== "running") {
			return state;
		}
		return openNextPendingItem(state);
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
		markItemSubmitted,
		markTabFilling,
		markTabNeedsUserCheck,
		markTabFailed,
		markTabFilled,
		processNextAlarm,
	};
}
