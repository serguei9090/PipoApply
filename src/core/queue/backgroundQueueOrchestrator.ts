import type {
	FillCompleteMessage,
	FillFrameMessage,
	ScanResultMessage,
} from "../messaging/protocol";
import { getFillCompleteReviewLabels, isBlockingGate } from "../messaging/scanHelpers";
import type { QueueItem, QueueState } from "../schema";
import {
	DEFAULT_TAB_TIMEOUT_MS,
	QUEUE_ALARM_NAME,
	QUEUE_TIMEOUT_ALARM_NAME,
	type QueueChromeAlarmsApi,
	type QueueUrlInput,
	type TabQueueEngine,
} from "./tabQueueEngine";

export const DEFAULT_MAX_SCAN_RETRIES = 2;
export const DEFAULT_SCAN_RETRY_DELAY_MS = 500;
const MAX_HANDLED_FILL_RUN_IDS = 100;

export interface BackgroundQueueOrchestratorDeps {
	engine: TabQueueEngine;
	scanTab: (tabId: number) => Promise<ScanResultMessage>;
	forwardFillFrame: (message: FillFrameMessage) => Promise<unknown>;
	getTab?: (tabId: number) => Promise<{ id?: number; status?: string } | undefined>;
	alarms?: QueueChromeAlarmsApi;
	tabTimeoutMs?: number;
	maxScanRetries?: number;
	scanRetryDelayMs?: number;
	wait?: (ms: number) => Promise<void>;
}

export interface BackgroundQueueOrchestrator {
	getState(): Promise<QueueState>;
	addUrls(inputs: Array<string | QueueUrlInput>): Promise<QueueState>;
	startQueue(): Promise<QueueState>;
	pauseQueue(): Promise<QueueState>;
	resumeQueue(): Promise<QueueState>;
	clearQueue(): Promise<QueueState>;
	removeItem(itemId: string): Promise<QueueState>;
	retryItem(itemId: string): Promise<QueueState>;
	skipItem(itemId: string): Promise<QueueState>;
	openItemTab(itemId: string): Promise<QueueState>;
	markItemSubmitted(
		tabIdOrItemId: number | string,
		matchUrl?: string,
		matchJobKey?: string,
	): Promise<QueueState>;
	handleTabUpdated(tabId: number, changeInfo: { status?: string }): Promise<void>;
	handleTabRemoved(tabId: number): Promise<void>;
	handleFillComplete(message: FillCompleteMessage, senderTabId?: number): Promise<void>;
	handleAlarm(alarmName: string): Promise<void>;
}

function getDefaultAlarmsApi(): QueueChromeAlarmsApi {
	return {
		create: (name, info) => chrome.alarms?.create?.(name, info),
		clear: (name) =>
			chrome.alarms?.clear ? (name ? chrome.alarms.clear(name) : chrome.alarms.clear()) : false,
	};
}

function defaultWait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function findInFlightItem(state: QueueState): QueueItem | undefined {
	const active = state.items[state.activeIndex];
	if (active && (active.status === "opening" || active.status === "filling")) {
		return active;
	}
	return state.items.find((item) => item.status === "opening" || item.status === "filling");
}

function formatLabelListReason(
	prefix: string,
	singularFallback: string,
	pluralFallback: string,
	labels: string[],
	count: number,
): string {
	const clean = labels.map((l) => l.trim()).filter(Boolean);
	if (clean.length === 0) {
		return count === 1 ? singularFallback : pluralFallback;
	}
	const preview = clean.slice(0, 3).join(", ");
	const suffix = clean.length > 3 ? ", ..." : "";
	return `${prefix} (${count}): ${preview}${suffix}`;
}

function formatMissingFieldsReason(message: FillCompleteMessage): string {
	const labels = message.missingFields.map((field) => field.label || field.name || field.id);
	const count = message.missingFields.length;
	return formatLabelListReason(
		"Missing required fields",
		"Missing 1 required field",
		`Missing ${count} required fields`,
		labels,
		count,
	);
}

function collectNeedsUserCheckReason(message: FillCompleteMessage): string | null {
	const reasons: string[] = [];

	if (message.missingFields.length > 0) {
		reasons.push(formatMissingFieldsReason(message));
	}

	const reviewLabels = getFillCompleteReviewLabels(message);
	if (reviewLabels.length > 0) {
		reasons.push(
			formatLabelListReason(
				"Needs review",
				"1 field needs review",
				`${reviewLabels.length} fields need review`,
				reviewLabels,
				reviewLabels.length,
			),
		);
	}

	const truncatedFields = message.truncatedFields ?? [];
	if (truncatedFields.length > 0) {
		reasons.push(
			formatLabelListReason(
				"Truncated fields",
				"1 field truncated",
				`${truncatedFields.length} fields truncated`,
				truncatedFields.map((field) => field.label || field.fieldId),
				truncatedFields.length,
			),
		);
	}

	const warnings = (message.warnings ?? []).map((w) => w.trim()).filter(Boolean);
	if (warnings.length > 0) {
		reasons.push(warnings.join("; "));
	}

	if (reasons.length === 0 && message.filledCount === 0) {
		reasons.push("No fields filled");
	}

	return reasons.length > 0 ? reasons.join("; ") : null;
}

function getDefaultGetTab():
	| ((tabId: number) => Promise<{ id?: number; status?: string } | undefined>)
	| undefined {
	if (typeof chrome !== "undefined" && typeof chrome.tabs?.get === "function") {
		return (tabId) => chrome.tabs.get(tabId);
	}
	return undefined;
}

export function createBackgroundQueueOrchestrator(
	deps: BackgroundQueueOrchestratorDeps,
): BackgroundQueueOrchestrator {
	const { engine, scanTab, forwardFillFrame } = deps;
	const getTab = deps.getTab ?? getDefaultGetTab();
	const alarms = deps.alarms ?? getDefaultAlarmsApi();
	const tabTimeoutMs = deps.tabTimeoutMs ?? DEFAULT_TAB_TIMEOUT_MS;
	const maxScanRetries = deps.maxScanRetries ?? DEFAULT_MAX_SCAN_RETRIES;
	const scanRetryDelayMs = deps.scanRetryDelayMs ?? DEFAULT_SCAN_RETRY_DELAY_MS;
	const wait = deps.wait ?? defaultWait;

	// Prevents concurrent duplicate tabs.onUpdated("complete") scans for the same opening tab.
	const processingTabIds = new Set<number>();
	// Tracks recently handled fillRunIds to guard against duplicate or replayed FILL_COMPLETE broadcasts.
	const handledFillRunIds = new Set<string>();

	async function armTimeoutAlarm(): Promise<void> {
		await alarms.create(QUEUE_TIMEOUT_ALARM_NAME, {
			delayInMinutes: tabTimeoutMs / 60_000,
		});
	}

	async function clearTimeoutAlarm(): Promise<void> {
		await alarms.clear(QUEUE_TIMEOUT_ALARM_NAME);
	}

	async function syncTimeoutAlarmForState(state: QueueState): Promise<void> {
		const inFlight = findInFlightItem(state);
		if (state.status === "running" && inFlight) {
			await armTimeoutAlarm();
		} else {
			await clearTimeoutAlarm();
		}
	}

	async function isTabStillOpening(tabId: number): Promise<boolean> {
		const state = await engine.getState();
		return (
			state.status === "running" &&
			state.items.some((item) => item.tabId === tabId && item.status === "opening")
		);
	}

	async function handleFillComplete(
		message: FillCompleteMessage,
		senderTabId?: number,
	): Promise<void> {
		const tabId =
			typeof message.tabId === "number"
				? message.tabId
				: typeof senderTabId === "number"
					? senderTabId
					: null;
		if (tabId === null) {
			return;
		}

		const fillRunId = typeof message.fillRunId === "string" ? message.fillRunId.trim() : "";
		if (fillRunId) {
			if (handledFillRunIds.has(fillRunId)) {
				return;
			}
			if (handledFillRunIds.size >= MAX_HANDLED_FILL_RUN_IDS) {
				const oldest = handledFillRunIds.values().next().value;
				if (oldest !== undefined) {
					handledFillRunIds.delete(oldest);
				}
			}
			handledFillRunIds.add(fillRunId);
		}

		const state = await engine.getState();
		const item = state.items.find((entry) => entry.tabId === tabId);
		if (
			!item ||
			(item.status !== "opening" &&
				item.status !== "filling" &&
				item.status !== "needs_user_check" &&
				item.status !== "failed")
		) {
			return;
		}

		let nextState: QueueState;
		if (message.error) {
			nextState = await engine.markTabNeedsUserCheck(tabId, message.error);
		} else if (
			!message.gateOverridden &&
			(message.blockedByGate || message.hasCaptcha || message.hasLoginWall)
		) {
			nextState = await engine.markTabNeedsUserCheck(
				tabId,
				message.hasLoginWall && !message.hasCaptcha ? "Sign-in required" : "CAPTCHA detected",
			);
		} else if (message.cancelled) {
			nextState = await engine.markTabNeedsUserCheck(tabId, "Autofill cancelled");
		} else {
			const reviewReason = collectNeedsUserCheckReason(message);
			if (reviewReason) {
				nextState = await engine.markTabNeedsUserCheck(tabId, reviewReason);
			} else {
				nextState = await engine.markTabFilled(tabId);
			}
		}

		await syncTimeoutAlarmForState(nextState);
	}

	async function handleTabUpdated(tabId: number, changeInfo: { status?: string }): Promise<void> {
		if (changeInfo.status !== "complete") {
			return;
		}
		if (processingTabIds.has(tabId)) {
			return;
		}
		if (!(await isTabStillOpening(tabId))) {
			return;
		}

		processingTabIds.add(tabId);
		try {
			let scanResult: ScanResultMessage;
			try {
				scanResult = await scanTab(tabId);
				let attempt = 0;

				while (
					!isBlockingGate(scanResult.summary) &&
					scanResult.summary.fieldCount === 0 &&
					attempt < maxScanRetries
				) {
					attempt += 1;
					if (scanRetryDelayMs > 0) {
						await wait(scanRetryDelayMs);
					}
					if (!(await isTabStillOpening(tabId))) {
						return;
					}
					scanResult = await scanTab(tabId);
				}
			} catch {
				if (await isTabStillOpening(tabId)) {
					const nextState = await engine.markTabFailed(
						tabId,
						"Could not scan job page. Open the tab to inspect or retry.",
					);
					await syncTimeoutAlarmForState(nextState);
				}
				return;
			}

			if (!(await isTabStillOpening(tabId))) {
				return;
			}

			const { summary } = scanResult;
			if (isBlockingGate(summary)) {
				const nextState = await engine.markTabNeedsUserCheck(
					tabId,
					summary.hasLoginWall && !summary.hasCaptcha ? "Sign-in required" : "CAPTCHA detected",
				);
				await syncTimeoutAlarmForState(nextState);
				return;
			}

			if (summary.fieldCount === 0) {
				const nextState = await engine.markTabNeedsUserCheck(
					tabId,
					"No fillable form fields detected",
				);
				await syncTimeoutAlarmForState(nextState);
				return;
			}

			const fillingState = await engine.markTabFilling(tabId, {
				company: summary.company,
				role: summary.role,
				atsPlatform: summary.atsPlatform,
			});
			await syncTimeoutAlarmForState(fillingState);

			const fillMessage: FillFrameMessage = {
				type: "FILL_FRAME",
				tabId,
				frameId: summary.frameId,
				variantId: null,
				overwriteExisting: false,
			};

			try {
				await forwardFillFrame(fillMessage);
			} catch (err) {
				const reason = err instanceof Error ? err.message : "Failed to start autofill on tab";
				const nextState = await engine.markTabNeedsUserCheck(tabId, reason);
				await syncTimeoutAlarmForState(nextState);
			}
		} finally {
			processingTabIds.delete(tabId);
		}
	}

	async function handleTabRemoved(tabId: number): Promise<void> {
		const state = await engine.getState();
		const item = state.items.find((entry) => entry.tabId === tabId);
		if (!item || (item.status !== "opening" && item.status !== "filling")) {
			return;
		}
		const nextState = await engine.markTabNeedsUserCheck(
			tabId,
			"Tab closed before autofill completed",
		);
		await syncTimeoutAlarmForState(nextState);
	}

	async function handleTimeoutAlarm(): Promise<void> {
		const state = await engine.getState();
		const inFlight = findInFlightItem(state);
		if (!inFlight) {
			await clearTimeoutAlarm();
			return;
		}
		const reason =
			inFlight.status === "opening"
				? "Timed out waiting for job page to load"
				: "Timed out waiting for autofill to complete";
		const nextState = await engine.markTabNeedsUserCheck(inFlight.id, reason);
		await syncTimeoutAlarmForState(nextState);
	}

	async function maybeScanAlreadyLoadedTab(state: QueueState): Promise<QueueState> {
		if (!getTab || state.status !== "running") {
			return state;
		}
		const openingItem = state.items.find(
			(item) => item.status === "opening" && typeof item.tabId === "number",
		);
		if (!openingItem || typeof openingItem.tabId !== "number") {
			return state;
		}
		try {
			const tab = await getTab(openingItem.tabId);
			if (tab?.status === "complete") {
				await handleTabUpdated(openingItem.tabId, { status: "complete" });
				return engine.getState();
			}
		} catch {
			// Ignore if tab was closed before load status could be inspected.
		}
		return state;
	}

	async function handleAlarm(alarmName: string): Promise<void> {
		if (alarmName === QUEUE_ALARM_NAME) {
			const nextState = await engine.processNextAlarm();
			await syncTimeoutAlarmForState(nextState);
			await maybeScanAlreadyLoadedTab(nextState);
			return;
		}
		if (alarmName === QUEUE_TIMEOUT_ALARM_NAME) {
			await handleTimeoutAlarm();
		}
	}

	async function getState(): Promise<QueueState> {
		return engine.getState();
	}

	async function addUrls(inputs: Array<string | QueueUrlInput>): Promise<QueueState> {
		return engine.addUrls(inputs);
	}

	async function startQueue(): Promise<QueueState> {
		const nextState = await engine.startQueue();
		await syncTimeoutAlarmForState(nextState);
		return maybeScanAlreadyLoadedTab(nextState);
	}

	async function pauseQueue(): Promise<QueueState> {
		await clearTimeoutAlarm();
		return engine.pauseQueue();
	}

	async function resumeQueue(): Promise<QueueState> {
		const nextState = await engine.resumeQueue();
		await syncTimeoutAlarmForState(nextState);
		return maybeScanAlreadyLoadedTab(nextState);
	}

	async function clearQueue(): Promise<QueueState> {
		await clearTimeoutAlarm();
		return engine.clearQueue();
	}

	async function removeItem(itemId: string): Promise<QueueState> {
		const nextState = await engine.removeItem(itemId);
		await syncTimeoutAlarmForState(nextState);
		return nextState;
	}

	async function retryItem(itemId: string): Promise<QueueState> {
		const nextState = await engine.retryItem(itemId);
		await syncTimeoutAlarmForState(nextState);
		return nextState;
	}

	async function skipItem(itemId: string): Promise<QueueState> {
		const nextState = await engine.skipItem(itemId);
		await syncTimeoutAlarmForState(nextState);
		return nextState;
	}

	async function openItemTab(itemId: string): Promise<QueueState> {
		return engine.openItemTab(itemId);
	}

	async function markItemSubmitted(
		tabIdOrItemId: number | string,
		matchUrl?: string,
		matchJobKey?: string,
	): Promise<QueueState> {
		const nextState = await engine.markItemSubmitted(tabIdOrItemId, matchUrl, matchJobKey);
		await syncTimeoutAlarmForState(nextState);
		return nextState;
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
		handleTabUpdated,
		handleTabRemoved,
		handleFillComplete,
		handleAlarm,
	};
}
