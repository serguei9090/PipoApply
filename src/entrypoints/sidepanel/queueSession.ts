import { parseAtsUrl } from "../../core/ats";
import type { QueueItem, QueueState } from "../../core/schema";
import { normalizeCanonicalUrl } from "../../features/history/utils/historyDedup";

export interface QueueTabMatchInput {
	tabId: number | null;
	url: string;
	jobKey?: string;
}

export interface QueueTabMatch {
	item: QueueItem;
	index: number;
}

const TERMINAL_QUEUE_STATUSES = new Set<QueueItem["status"]>(["submitted", "skipped"]);
const READY_QUEUE_STATUSES = new Set<QueueItem["status"]>(["filled", "needs_user_check"]);

export function isQueueSessionActive(queueState: QueueState | null | undefined): boolean {
	if (!queueState || queueState.items.length === 0) {
		return false;
	}
	return queueState.status === "running" || queueState.status === "paused";
}

export function findMatchingQueueItem(
	queueState: QueueState | null | undefined,
	input: QueueTabMatchInput,
): QueueTabMatch | null {
	if (!queueState || queueState.items.length === 0) {
		return null;
	}

	if (typeof input.tabId === "number") {
		const byTabIdx = queueState.items.findIndex((item) => item.tabId === input.tabId);
		if (byTabIdx !== -1) {
			const item = queueState.items[byTabIdx];
			if (item) return { item, index: byTabIdx };
		}
	}

	const targetJobKeys = new Set<string>();
	if (input.jobKey?.trim()) {
		targetJobKeys.add(input.jobKey.trim());
	}
	if (input.url) {
		const parsedJobKey = parseAtsUrl(input.url).jobKey.trim();
		if (parsedJobKey) {
			targetJobKeys.add(parsedJobKey);
		}
	}
	if (targetJobKeys.size > 0) {
		const byJobKeyIdx = queueState.items.findIndex((item) => {
			const itemJobKey = parseAtsUrl(item.canonicalUrl || item.url).jobKey.trim();
			return Boolean(itemJobKey) && targetJobKeys.has(itemJobKey);
		});
		if (byJobKeyIdx !== -1) {
			const item = queueState.items[byJobKeyIdx];
			if (item) return { item, index: byJobKeyIdx };
		}
	}

	if (input.url) {
		const canonicalTarget = normalizeCanonicalUrl(input.url);
		const byUrlIdx = queueState.items.findIndex((item) => {
			if (canonicalTarget) {
				const itemCanonical = item.canonicalUrl || normalizeCanonicalUrl(item.url);
				if (itemCanonical === canonicalTarget) {
					return true;
				}
			}
			return item.url === input.url;
		});
		if (byUrlIdx !== -1) {
			const item = queueState.items[byUrlIdx];
			if (item) return { item, index: byUrlIdx };
		}
	}

	return null;
}

export function findNextQueueItem(
	queueState: QueueState | null | undefined,
	currentItemId?: string | null,
): QueueItem | null {
	if (!queueState || queueState.items.length === 0) {
		return null;
	}

	const items = queueState.items;
	const currentIndex = currentItemId ? items.findIndex((item) => item.id === currentItemId) : -1;
	const startOffset = currentIndex >= 0 ? currentIndex + 1 : 0;

	const orderedCandidates: QueueItem[] = [];
	for (let i = 0; i < items.length; i += 1) {
		const candidate = items[(startOffset + i) % items.length];
		if (!candidate) continue;
		if (currentItemId && candidate.id === currentItemId) continue;
		if (TERMINAL_QUEUE_STATUSES.has(candidate.status)) continue;
		orderedCandidates.push(candidate);
	}

	if (orderedCandidates.length === 0) {
		return null;
	}

	const readyCandidate = orderedCandidates.find((item) => READY_QUEUE_STATUSES.has(item.status));
	return readyCandidate ?? orderedCandidates[0] ?? null;
}
