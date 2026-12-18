export const TAB_ATTENTION_BADGE_COLOR = "#D97706";
export const QUEUE_REVIEW_BADGE_COLOR = "#2563EB";
export const DEFAULT_ACTION_TITLE = "PipoApply";

export interface BadgeActionApi {
	setBadgeText(details: { tabId?: number; text: string }): Promise<void> | void;
	setBadgeBackgroundColor?(details: { tabId?: number; color: string }): Promise<void> | void;
	setTitle?(details: { tabId?: number; title: string }): Promise<void> | void;
}

export interface BadgeCoordinatorState {
	queueNeedsCheckCount: number;
	tabAttentionCounts: Record<number, number>;
}

export interface BadgeCoordinator {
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

export function createBadgeCoordinator(
	getActionApi: () => BadgeActionApi | undefined = defaultGetActionApi,
): BadgeCoordinator {
	let queueNeedsCheckCount = 0;
	const tabAttentionCounts = new Map<number, number>();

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

	async function setTabAttentionCount(tabId: number, rawCount: number): Promise<void> {
		const count = Math.max(0, Math.floor(rawCount));
		tabAttentionCounts.set(tabId, count);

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
	}

	async function setQueueNeedsCheckCount(rawCount: number): Promise<void> {
		queueNeedsCheckCount = Math.max(0, Math.floor(rawCount));

		const action = getActionApi();
		if (!action?.setBadgeText) return;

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
		for (const [tabId, tabCount] of tabAttentionCounts.entries()) {
			if (tabCount === 0) {
				await applyQueueBadgeToTab(action, tabId);
			}
		}
	}

	async function clearTab(tabId: number): Promise<void> {
		tabAttentionCounts.delete(tabId);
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
		setTabAttentionCount,
		setQueueNeedsCheckCount,
		clearTab,
		getState,
	};
}
