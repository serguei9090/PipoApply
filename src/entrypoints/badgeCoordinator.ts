import { localStore } from "../core/storage";

export const TAB_ATTENTION_BADGE_COLOR = "#D97706";
export const QUEUE_REVIEW_BADGE_COLOR = "#2563EB";
export const DEFAULT_ACTION_TITLE = "PipoApply";
export const BADGE_COORDINATOR_STATE_KEY = "pipoapply_badge_coordinator_state";

export interface BadgeActionApi {
	setBadgeText(details: { tabId?: number; text: string }): Promise<void> | void;
	setBadgeBackgroundColor?(details: { tabId?: number; color: string }): Promise<void> | void;
	setTitle?(details: { tabId?: number; title: string }): Promise<void> | void;
}

export interface BadgeSessionStorageApi {
	get(keys: string | string[]): Promise<Record<string, unknown>>;
	set(items: Record<string, unknown>): Promise<void>;
}

export interface BadgeCoordinatorDeps {
	getSessionStorage?: () => BadgeSessionStorageApi | undefined;
	getQueueNeedsCheckCount?: () => Promise<number>;
}

export interface BadgeCoordinatorState {
	queueNeedsCheckCount: number;
	tabAttentionCounts: Record<number, number>;
}

export interface BadgeCoordinator {
	hydrateQueueBadge(): Promise<void>;
	setTabAttentionCount(tabId: number, count: number): Promise<void>;
	setQueueNeedsCheckCount(count: number): Promise<void>;
	clearTab(tabId: number): Promise<void>;
	getState(): BadgeCoordinatorState;
}

export function formatTabAttentionBadgeText(count: number): string {
	return count > 0 ? String(count) : "";
}

export function formatTabAttentionTooltip(count: number): string {
	if (count <= 0) return DEFAULT_ACTION_TITLE;
	return count === 1
		? "PipoApply — 1 field needs attention on this tab"
		: `PipoApply — ${count} fields need attention on this tab`;
}

export function formatQueueBadgeText(count: number): string {
	return count > 0 ? `Q${count}` : "";
}

export function formatQueueTooltip(count: number): string {
	if (count <= 0) return DEFAULT_ACTION_TITLE;
	return count === 1
		? "PipoApply — 1 queued tab needs review"
		: `PipoApply — ${count} queued tabs need review`;
}

function defaultGetActionApi(): BadgeActionApi | undefined {
	if (typeof chrome === "undefined" || !chrome.action?.setBadgeText) {
		return undefined;
	}
	return chrome.action;
}

function defaultGetSessionStorage(): BadgeSessionStorageApi | undefined {
	if (
		typeof chrome === "undefined" ||
		typeof chrome.storage?.session?.get !== "function" ||
		typeof chrome.storage?.session?.set !== "function"
	) {
		return undefined;
	}
	return chrome.storage.session;
}

async function defaultGetQueueNeedsCheckCount(): Promise<number> {
	try {
		const queueState = await localStore.getQueueState();
		return queueState.items.filter((item) => item.status === "needs_user_check").length;
	} catch {
		return 0;
	}
}

function sanitizeCount(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) {
		return 0;
	}
	return Math.max(0, Math.floor(raw));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createBadgeCoordinator(
	getActionApi: () => BadgeActionApi | undefined = defaultGetActionApi,
	deps: BadgeCoordinatorDeps = {},
): BadgeCoordinator {
	const getSessionStorage = deps.getSessionStorage ?? defaultGetSessionStorage;
	const getQueueNeedsCheckCount = deps.getQueueNeedsCheckCount ?? defaultGetQueueNeedsCheckCount;

	let queueNeedsCheckCount = 0;
	const tabAttentionCounts = new Map<number, number>();
	let hydrationPromise: Promise<void> | null = null;
	let hydratedSessionRef: BadgeSessionStorageApi | undefined;
	let hasHydratedSessionRef = false;
	let operationChain: Promise<void> = Promise.resolve();

	function enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const next = operationChain.then(fn, fn);
		operationChain = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	async function hydrateFromStorage(): Promise<void> {
		let hydratedFromSession = false;
		const session = getSessionStorage();
		if (session) {
			try {
				const data = await session.get(BADGE_COORDINATOR_STATE_KEY);
				const raw = data[BADGE_COORDINATOR_STATE_KEY];
				if (isPlainObject(raw)) {
					hydratedFromSession = true;
					queueNeedsCheckCount = sanitizeCount(raw.queueNeedsCheckCount);
					tabAttentionCounts.clear();
					if (isPlainObject(raw.tabAttentionCounts)) {
						for (const [key, value] of Object.entries(raw.tabAttentionCounts)) {
							const tabId = Number(key);
							if (Number.isInteger(tabId) && tabId >= 0) {
								tabAttentionCounts.set(tabId, sanitizeCount(value));
							}
						}
					}
				}
			} catch {
				// Degrade gracefully if session storage is unavailable or throws.
			}
		}

		if (!hydratedFromSession) {
			try {
				queueNeedsCheckCount = sanitizeCount(await getQueueNeedsCheckCount());
			} catch {
				queueNeedsCheckCount = 0;
			}
		}
	}

	function ensureHydrated(): Promise<void> {
		const currentSession = getSessionStorage();
		if (hasHydratedSessionRef && currentSession !== hydratedSessionRef) {
			queueNeedsCheckCount = 0;
			tabAttentionCounts.clear();
			hydrationPromise = null;
		}
		if (!hydrationPromise) {
			hydratedSessionRef = currentSession;
			hasHydratedSessionRef = true;
			hydrationPromise = hydrateFromStorage();
		}
		return hydrationPromise;
	}

	async function persistState(): Promise<void> {
		const session = getSessionStorage();
		if (!session) return;
		const serializedCounts: Record<string, number> = {};
		for (const [tabId, count] of tabAttentionCounts.entries()) {
			serializedCounts[String(tabId)] = count;
		}
		try {
			await session.set({
				[BADGE_COORDINATOR_STATE_KEY]: {
					queueNeedsCheckCount,
					tabAttentionCounts: serializedCounts,
				},
			});
		} catch {
			// Ignore session storage write failures in restricted environments.
		}
	}

	async function applyQueueBadgeToTab(action: BadgeActionApi, tabId: number): Promise<void> {
		const text = formatQueueBadgeText(queueNeedsCheckCount);
		const title = formatQueueTooltip(queueNeedsCheckCount);
		try {
			await action.setBadgeText({ tabId, text });
			if (queueNeedsCheckCount > 0 && action.setBadgeBackgroundColor) {
				await action.setBadgeBackgroundColor({ tabId, color: QUEUE_REVIEW_BADGE_COLOR });
			}
			if (action.setTitle) {
				await action.setTitle({ tabId, title });
			}
		} catch {
			// Ignore if tab was closed before badge update completed.
		}
	}

	async function renderGlobalQueueBadge(action: BadgeActionApi): Promise<void> {
		const text = formatQueueBadgeText(queueNeedsCheckCount);
		const title = formatQueueTooltip(queueNeedsCheckCount);
		try {
			await action.setBadgeText({ text });
			if (queueNeedsCheckCount > 0 && action.setBadgeBackgroundColor) {
				await action.setBadgeBackgroundColor({ color: QUEUE_REVIEW_BADGE_COLOR });
			}
			if (action.setTitle) {
				await action.setTitle({ title });
			}
		} catch {
			// Ignore action API failures in restricted environments.
		}

		// Sync any tracked tabs that currently have no per-tab attention count,
		// while preserving active per-tab attention badges.
		const zeroCountTabIds: number[] = [];
		for (const [tabId, tabCount] of tabAttentionCounts.entries()) {
			if (tabCount === 0) {
				zeroCountTabIds.push(tabId);
			}
		}
		if (zeroCountTabIds.length > 0) {
			await Promise.all(zeroCountTabIds.map((tabId) => applyQueueBadgeToTab(action, tabId)));
		}
	}

	async function hydrateQueueBadge(): Promise<void> {
		return enqueue(async () => {
			await ensureHydrated();
			await persistState();

			const action = getActionApi();
			if (!action?.setBadgeText) return;

			await renderGlobalQueueBadge(action);
		});
	}

	async function setTabAttentionCount(tabId: number, rawCount: number): Promise<void> {
		return enqueue(async () => {
			await ensureHydrated();
			const count = sanitizeCount(rawCount);
			if (count === 0 && !tabAttentionCounts.has(tabId)) {
				return;
			}
			tabAttentionCounts.set(tabId, count);
			await persistState();

			const action = getActionApi();
			if (!action?.setBadgeText) return;

			if (count > 0) {
				try {
					await action.setBadgeText({ tabId, text: formatTabAttentionBadgeText(count) });
					if (action.setBadgeBackgroundColor) {
						await action.setBadgeBackgroundColor({ tabId, color: TAB_ATTENTION_BADGE_COLOR });
					}
					if (action.setTitle) {
						await action.setTitle({ tabId, title: formatTabAttentionTooltip(count) });
					}
				} catch {
					// Ignore if tab was closed before badge update completed.
				}
				return;
			}

			await applyQueueBadgeToTab(action, tabId);
		});
	}

	async function setQueueNeedsCheckCount(rawCount: number): Promise<void> {
		return enqueue(async () => {
			await ensureHydrated();
			queueNeedsCheckCount = sanitizeCount(rawCount);
			await persistState();

			const action = getActionApi();
			if (!action?.setBadgeText) return;

			await renderGlobalQueueBadge(action);
		});
	}

	async function clearTab(tabId: number): Promise<void> {
		return enqueue(async () => {
			await ensureHydrated();
			if (tabAttentionCounts.delete(tabId)) {
				await persistState();
			}
		});
	}

	function getState(): BadgeCoordinatorState {
		const counts: Record<number, number> = {};
		for (const [tabId, count] of tabAttentionCounts.entries()) {
			counts[tabId] = count;
		}
		return {
			queueNeedsCheckCount,
			tabAttentionCounts: counts,
		};
	}

	return {
		hydrateQueueBadge,
		setTabAttentionCount,
		setQueueNeedsCheckCount,
		clearTab,
		getState,
	};
}
