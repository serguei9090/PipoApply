import { type AttentionSummary, getAttentionSummary } from "../engine/attention";
import {
	type FillCompleteMessage,
	FillCompleteMessageSchema,
	type FillFrameMessage,
	type ScanResultMessage,
} from "../messaging/protocol";
import {
	type GateState,
	getFillCompleteManualFailureLabels,
	getFillCompleteReviewLabels,
	isBlockingGate,
	mergeGateStates,
} from "../messaging/scanHelpers";
import type { NeedsUserCheckKind, QueueItem, QueueState } from "../schema";
import { STORAGE_KEYS } from "../storage/localStore";
import {
	DEFAULT_TAB_TIMEOUT_MS,
	QUEUE_ALARM_NAME,
	QUEUE_TIMEOUT_ALARM_NAME,
	type QueueChromeAlarmsApi,
	type QueueRetryItemOptions,
	type QueueRetryItemResult,
	type QueueUrlInput,
	type TabQueueEngine,
} from "./tabQueueEngine";

export const DEFAULT_SCAN_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 4_000] as const;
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
	scanRetryDelaysMs?: readonly number[];
	wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface HandleScanResultContext {
	isElectedFrame?: boolean;
	isTopFrameGateUpdate?: boolean;
	mergedGate?: GateState;
}

export interface HandleFillCompleteContext {
	isElectedFrame?: boolean;
	isTopFrameGateUpdate?: boolean;
	mergedGate?: GateState;
}

export interface BackgroundQueueOrchestrator {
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
	handleTabUpdated(tabId: number, changeInfo: { status?: string }): Promise<void>;
	handleTabRemoved(tabId: number): Promise<void>;
	handleScanResult(
		message: ScanResultMessage,
		senderTabId?: number,
		context?: HandleScanResultContext,
	): Promise<void>;
	handleFillComplete(
		message: FillCompleteMessage,
		senderTabId?: number,
		context?: HandleFillCompleteContext,
	): Promise<void>;
	handleAlarm(alarmName: string): Promise<void>;
}

type ReadinessWaitOutcome =
	| { kind: "ready"; scanResult: ScanResultMessage }
	| { kind: "timeout" }
	| { kind: "cancelled" };

interface TabReadinessController {
	tabId: number;
	itemId: string;
	cancelled: boolean;
	wokenResult: ScanResultMessage | null;
	notifyReady(scanResult: ScanResultMessage): void;
	cancel(): void;
	waitForStep(delayMs: number): Promise<ReadinessWaitOutcome>;
}

function getDefaultAlarmsApi(): QueueChromeAlarmsApi {
	return {
		create: (name, info) => chrome.alarms?.create?.(name, info as chrome.alarms.AlarmCreateInfo),
		clear: (name) =>
			chrome.alarms?.clear ? (name ? chrome.alarms.clear(name) : chrome.alarms.clear()) : false,
	};
}

function resolveScanRetryDelaysMs(deps: BackgroundQueueOrchestratorDeps): number[] {
	if (deps.scanRetryDelaysMs !== undefined) {
		return deps.scanRetryDelaysMs.map((ms) => Math.max(0, ms));
	}
	if (deps.maxScanRetries !== undefined || deps.scanRetryDelayMs !== undefined) {
		const count = Math.max(0, deps.maxScanRetries ?? DEFAULT_SCAN_RETRY_DELAYS_MS.length);
		if (deps.scanRetryDelayMs !== undefined) {
			const delay = Math.max(0, deps.scanRetryDelayMs);
			return Array.from({ length: count }, () => delay);
		}
		const lastDefault =
			DEFAULT_SCAN_RETRY_DELAYS_MS[DEFAULT_SCAN_RETRY_DELAYS_MS.length - 1] ?? 4_000;
		return Array.from(
			{ length: count },
			(_, idx) => DEFAULT_SCAN_RETRY_DELAYS_MS[idx] ?? lastDefault,
		);
	}
	return [...DEFAULT_SCAN_RETRY_DELAYS_MS];
}

function extractResponseError(response: unknown): string | null {
	if (
		response &&
		typeof response === "object" &&
		typeof (response as { error?: unknown }).error === "string"
	) {
		const trimmed = (response as { error: string }).error.trim();
		if (trimmed.length > 0) {
			return trimmed;
		}
	}
	return null;
}

function createTabReadinessController(
	tabId: number,
	itemId: string,
	customWait?: (ms: number, signal?: AbortSignal) => Promise<void>,
): TabReadinessController {
	let activeResolve: ((outcome: ReadinessWaitOutcome) => void) | null = null;
	let activeTimer: ReturnType<typeof setTimeout> | null = null;
	let activeAbortController: AbortController | null = null;

	const clearActiveWait = () => {
		if (activeTimer !== null) {
			clearTimeout(activeTimer);
			activeTimer = null;
		}
		if (activeAbortController !== null) {
			activeAbortController.abort();
			activeAbortController = null;
		}
	};

	const settleActiveWait = (outcome: ReadinessWaitOutcome) => {
		const resolve = activeResolve;
		activeResolve = null;
		clearActiveWait();
		resolve?.(outcome);
	};

	const controller: TabReadinessController = {
		tabId,
		itemId,
		cancelled: false,
		wokenResult: null,
		notifyReady(scanResult: ScanResultMessage) {
			if (controller.cancelled) {
				return;
			}
			controller.wokenResult = scanResult;
			if (activeResolve) {
				settleActiveWait({ kind: "ready", scanResult });
			}
		},
		cancel() {
			if (controller.cancelled) {
				return;
			}
			controller.cancelled = true;
			settleActiveWait({ kind: "cancelled" });
		},
		waitForStep(delayMs: number): Promise<ReadinessWaitOutcome> {
			if (controller.cancelled) {
				return Promise.resolve({ kind: "cancelled" });
			}
			if (controller.wokenResult) {
				const ready = controller.wokenResult;
				controller.wokenResult = null;
				return Promise.resolve({ kind: "ready", scanResult: ready });
			}
			if (delayMs <= 0 && !customWait) {
				return Promise.resolve({ kind: "timeout" });
			}

			return new Promise<ReadinessWaitOutcome>((resolve) => {
				activeResolve = resolve;
				if (customWait) {
					const abortController = new AbortController();
					activeAbortController = abortController;
					void Promise.resolve(customWait(delayMs, abortController.signal)).then(
						() => {
							if (activeResolve === resolve) {
								settleActiveWait({ kind: "timeout" });
							}
						},
						() => {
							if (activeResolve === resolve) {
								settleActiveWait({
									kind: controller.cancelled ? "cancelled" : "timeout",
								});
							}
						},
					);
				} else {
					activeTimer = setTimeout(() => {
						if (activeResolve === resolve) {
							settleActiveWait({ kind: "timeout" });
						}
					}, delayMs);
				}
			});
		},
	};

	return controller;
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

function formatScanAttentionReason(attentionSummary: AttentionSummary): string {
	const reasons: string[] = [];

	if (attentionSummary.missingRequiredFields.length > 0) {
		const count = attentionSummary.missingRequiredFields.length;
		const labels = attentionSummary.missingRequiredFields.map(
			(field) => field.label || field.name || field.id,
		);
		reasons.push(
			formatLabelListReason(
				"Missing required fields",
				"Missing 1 required field",
				`Missing ${count} required fields`,
				labels,
				count,
			),
		);
	}

	if (attentionSummary.manualFailureFields.length > 0) {
		const count = attentionSummary.manualFailureFields.length;
		const labels = attentionSummary.manualFailureFields.map(
			(field) => field.label || field.name || field.id,
		);
		reasons.push(
			formatLabelListReason(
				"Needs manual entry",
				"1 field needs manual entry",
				`${count} fields need manual entry`,
				labels,
				count,
			),
		);
	}

	if (attentionSummary.uncertainFields.length > 0) {
		const count = attentionSummary.uncertainFields.length;
		const labels = attentionSummary.uncertainFields.map(
			(field) => field.label || field.name || field.id,
		);
		reasons.push(
			formatLabelListReason(
				"Needs review",
				"1 field needs review",
				`${count} fields need review`,
				labels,
				count,
			),
		);
	}

	return reasons.join("; ");
}

function collectNeedsUserCheckReason(
	message: FillCompleteMessage,
): { reason: string; kind: NeedsUserCheckKind } | null {
	const reasons: string[] = [];
	let hasAttentionReason = false;

	if (message.missingFields.length > 0) {
		hasAttentionReason = true;
		reasons.push(formatMissingFieldsReason(message));
	}

	const manualFailureLabels = getFillCompleteManualFailureLabels(message);
	if (manualFailureLabels.length > 0) {
		hasAttentionReason = true;
		reasons.push(
			formatLabelListReason(
				"Needs manual entry",
				"1 field needs manual entry",
				`${manualFailureLabels.length} fields need manual entry`,
				manualFailureLabels,
				manualFailureLabels.length,
			),
		);
	}

	const reviewLabels = getFillCompleteReviewLabels(message);
	if (reviewLabels.length > 0) {
		hasAttentionReason = true;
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
		hasAttentionReason = true;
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

	if (reasons.length === 0) {
		return null;
	}

	const isAttentionOnly = hasAttentionReason && warnings.length === 0 && message.filledCount > 0;
	return {
		reason: reasons.join("; "),
		kind: isAttentionOnly ? "attention" : "other",
	};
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
	const scanRetryDelaysMs = resolveScanRetryDelaysMs(deps);

	// Prevents concurrent duplicate tabs.onUpdated("complete") scans for the same opening tab.
	const processingTabIds = new Set<number>();
	// Tracks active SPA readiness waits per opening tab so SCAN_RESULT can wake them and queue controls can cancel them.
	const activeReadinessByTabId = new Map<number, TabReadinessController>();
	// Tracks recently handled fillRunIds to guard against duplicate or replayed FILL_COMPLETE broadcasts.
	const handledFillRunIds = new Set<string>();
	// In-memory cache of currently opening queue tab IDs (while running) to avoid reading chrome.storage.local on every non-job tab load.
	let openingTabIds: Set<number> | null = null;
	// In-memory cache of active in-flight queue tab IDs ("opening" or "filling") to avoid reading chrome.storage.local on every idle tab close.
	let activeQueueTabIds: Set<number> | null = null;

	function syncTabCaches(state: QueueState): void {
		const nextOpening = new Set<number>();
		const nextActive = new Set<number>();
		for (const item of state.items) {
			if (typeof item.tabId !== "number") {
				continue;
			}
			if (item.status === "opening" || item.status === "filling") {
				nextActive.add(item.tabId);
			}
			if (state.status === "running" && item.status === "opening") {
				nextOpening.add(item.tabId);
			}
		}
		openingTabIds = nextOpening;
		activeQueueTabIds = nextActive;
	}

	function invalidateTabCaches(): void {
		openingTabIds = null;
		activeQueueTabIds = null;
	}

	if (
		typeof chrome !== "undefined" &&
		typeof chrome.storage?.onChanged?.addListener === "function"
	) {
		chrome.storage.onChanged.addListener((changes, areaName) => {
			if (areaName === "local" && STORAGE_KEYS.queueState in changes) {
				invalidateTabCaches();
			}
		});
	}

	function cancelReadinessWait(tabId: number): void {
		const controller = activeReadinessByTabId.get(tabId);
		if (controller) {
			controller.cancel();
			activeReadinessByTabId.delete(tabId);
		}
	}

	function cancelReadinessWaitByItemId(itemId: string): void {
		for (const [tabId, controller] of activeReadinessByTabId.entries()) {
			if (controller.itemId === itemId) {
				controller.cancel();
				activeReadinessByTabId.delete(tabId);
			}
		}
	}

	function cancelAllReadinessWaits(): void {
		for (const controller of activeReadinessByTabId.values()) {
			controller.cancel();
		}
		activeReadinessByTabId.clear();
	}

	async function armTimeoutAlarm(): Promise<void> {
		await alarms.create(QUEUE_TIMEOUT_ALARM_NAME, {
			delayInMinutes: tabTimeoutMs / 60_000,
		});
	}

	async function clearTimeoutAlarm(): Promise<void> {
		await alarms.clear(QUEUE_TIMEOUT_ALARM_NAME);
	}

	async function syncTimeoutAlarmForState(state: QueueState): Promise<void> {
		syncTabCaches(state);
		const inFlight = findInFlightItem(state);
		if (state.status === "running" && inFlight) {
			await armTimeoutAlarm();
		} else {
			await clearTimeoutAlarm();
		}
	}

	async function findOpeningItem(tabId: number): Promise<QueueItem | undefined> {
		const state = await engine.getState();
		syncTabCaches(state);
		if (state.status !== "running") {
			return undefined;
		}
		return state.items.find((item) => item.tabId === tabId && item.status === "opening");
	}

	async function isTabStillOpening(tabId: number): Promise<boolean> {
		return (await findOpeningItem(tabId)) !== undefined;
	}

	async function dispatchFillFrame(tabId: number, frameId: number): Promise<void> {
		const fillMessage: FillFrameMessage = {
			type: "FILL_FRAME",
			tabId,
			frameId,
			variantId: null,
			overwriteExisting: false,
			replaceDocuments: false,
		};

		try {
			const response = await forwardFillFrame(fillMessage);
			const parsedComplete = FillCompleteMessageSchema.safeParse(response);
			if (parsedComplete.success) {
				await handleFillComplete(parsedComplete.data, tabId, { isElectedFrame: true });
				return;
			}
			const responseError = extractResponseError(response);
			if (responseError) {
				const nextState = await engine.markTabNeedsUserCheck(tabId, responseError, "other");
				await syncTimeoutAlarmForState(nextState);
			}
		} catch {
			const nextState = await engine.markTabNeedsUserCheck(
				tabId,
				"Could not start autofill on this tab. Open the tab to review or retry.",
				"other",
			);
			await syncTimeoutAlarmForState(nextState);
		}
	}

	async function handleScanResult(
		message: ScanResultMessage,
		senderTabId?: number,
		context?: HandleScanResultContext,
	): Promise<void> {
		const tabId =
			typeof senderTabId === "number"
				? senderTabId
				: typeof message.tabId === "number"
					? message.tabId
					: null;
		if (tabId === null) {
			return;
		}
		const readiness = activeReadinessByTabId.get(tabId);
		if (readiness) {
			if (isBlockingGate(message.summary) || message.summary.fieldCount > 0) {
				readiness.notifyReady({
					...message,
					tabId,
				});
			}
			return;
		}

		const isElectedFrame = context?.isElectedFrame ?? false;
		const isTopFrameGateUpdate = context?.isTopFrameGateUpdate ?? false;
		if (!isElectedFrame && !isTopFrameGateUpdate) {
			return;
		}

		const effectiveGate = context?.mergedGate ?? message.summary;
		const hasBlockingGate = isBlockingGate(effectiveGate);
		if (!isElectedFrame && !hasBlockingGate) {
			return;
		}

		const attentionSummary = getAttentionSummary(message.summary.fields);
		const hasAttentionIssues =
			isElectedFrame && !hasBlockingGate && attentionSummary.attentionCount > 0;
		const canResolveNeedsCheck =
			isElectedFrame &&
			message.summary.fieldCount > 0 &&
			attentionSummary.attentionCount === 0 &&
			!hasBlockingGate;
		if (!hasBlockingGate && !hasAttentionIssues && !canResolveNeedsCheck) {
			return;
		}

		const state = await engine.getState();
		syncTabCaches(state);
		const item = state.items.find((entry) => entry.tabId === tabId);
		if (!item) {
			return;
		}

		const isPreFillGateHold =
			item.status === "needs_user_check" &&
			item.needsUserCheckKind === "gate" &&
			!item.hasCompletedFill;
		const isReconcilableNeedsCheck =
			item.status === "needs_user_check" &&
			(item.needsUserCheckKind === "attention" ||
				(item.needsUserCheckKind === "gate" && item.hasCompletedFill === true));
		const canReconcileScanItem = item.status === "filled" || isReconcilableNeedsCheck;

		const reconcileNeedsUserCheck = async (
			nextReason: string,
			nextKind: "attention" | "gate",
			hasCompletedFill?: boolean,
		): Promise<void> => {
			const trimmedReason = nextReason.trim();
			if (
				item.status === "needs_user_check" &&
				item.needsUserCheckKind === nextKind &&
				item.reason.trim() === trimmedReason &&
				(hasCompletedFill === undefined || item.hasCompletedFill === hasCompletedFill)
			) {
				return;
			}
			await engine.markTabNeedsUserCheck(
				tabId,
				trimmedReason,
				nextKind,
				hasCompletedFill !== undefined ? { hasCompletedFill } : undefined,
			);
		};

		if (isPreFillGateHold) {
			if (hasBlockingGate) {
				const gateReason =
					effectiveGate.hasLoginWall && !effectiveGate.hasCaptcha
						? "Sign-in required"
						: "CAPTCHA detected";
				await reconcileNeedsUserCheck(gateReason, "gate");
				return;
			}

			if (!isElectedFrame || message.summary.fieldCount <= 0 || processingTabIds.has(tabId)) {
				return;
			}

			processingTabIds.add(tabId);
			try {
				await dispatchFillFrame(tabId, message.summary.frameId);
			} finally {
				processingTabIds.delete(tabId);
			}
			return;
		}

		if (hasBlockingGate && canReconcileScanItem) {
			const gateReason =
				effectiveGate.hasLoginWall && !effectiveGate.hasCaptcha
					? "Sign-in required"
					: "CAPTCHA detected";
			await reconcileNeedsUserCheck(gateReason, "gate", true);
			return;
		}

		if (hasAttentionIssues && canReconcileScanItem) {
			await reconcileNeedsUserCheck(formatScanAttentionReason(attentionSummary), "attention", true);
			return;
		}

		if (canResolveNeedsCheck && isReconcilableNeedsCheck) {
			await engine.markTabFilled(tabId);
		}
	}

	async function handleFillComplete(
		message: FillCompleteMessage,
		senderTabId?: number,
		context?: HandleFillCompleteContext,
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

		const isElectedFrame = context?.isElectedFrame ?? true;
		const isTopFrameGateUpdate = context?.isTopFrameGateUpdate ?? false;
		const messageGate: GateState = {
			hasCaptcha: Boolean(message.hasCaptcha),
			hasLoginWall: Boolean(message.hasLoginWall),
			gateSeverity:
				message.blockedByGate || message.hasCaptcha || message.hasLoginWall ? "blocking" : "none",
			gateReasons: [],
		};
		const effectiveGate = context?.mergedGate
			? mergeGateStates(messageGate, context.mergedGate)
			: messageGate;
		const hasUnoverriddenBlockingGate = !message.gateOverridden && isBlockingGate(effectiveGate);

		if (!isElectedFrame && (!isTopFrameGateUpdate || !hasUnoverriddenBlockingGate)) {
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
		syncTabCaches(state);
		const item = state.items.find((entry) => entry.tabId === tabId);
		if (
			!item ||
			(item.status !== "opening" &&
				item.status !== "filling" &&
				item.status !== "filled" &&
				item.status !== "needs_user_check" &&
				item.status !== "failed")
		) {
			return;
		}

		let nextState: QueueState;
		if (!isElectedFrame) {
			nextState = await engine.markTabNeedsUserCheck(
				tabId,
				effectiveGate.hasLoginWall && !effectiveGate.hasCaptcha
					? "Sign-in required"
					: "CAPTCHA detected",
				"gate",
			);
		} else if (message.error) {
			nextState = await engine.markTabNeedsUserCheck(tabId, message.error, "other");
		} else if (hasUnoverriddenBlockingGate) {
			nextState = await engine.markTabNeedsUserCheck(
				tabId,
				effectiveGate.hasLoginWall && !effectiveGate.hasCaptcha
					? "Sign-in required"
					: "CAPTCHA detected",
				"gate",
			);
		} else if (message.cancelled) {
			nextState = await engine.markTabNeedsUserCheck(tabId, "Autofill cancelled", "other");
		} else {
			const reviewCheck = collectNeedsUserCheckReason(message);
			if (reviewCheck) {
				nextState = await engine.markTabNeedsUserCheck(
					tabId,
					reviewCheck.reason,
					reviewCheck.kind,
					{
						hasCompletedFill: true,
					},
				);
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
		if (openingTabIds !== null && !openingTabIds.has(tabId)) {
			return;
		}
		const openingItem = await findOpeningItem(tabId);
		if (!openingItem) {
			return;
		}

		processingTabIds.add(tabId);
		const readiness = createTabReadinessController(tabId, openingItem.id, deps.wait);
		activeReadinessByTabId.set(tabId, readiness);
		try {
			let scanResult: ScanResultMessage;
			try {
				scanResult = await scanTab(tabId);
				let wokenScanResult: ScanResultMessage | null = null;

				for (const delayMs of scanRetryDelaysMs) {
					if (readiness.cancelled) {
						return;
					}
					if (isBlockingGate(scanResult.summary) || scanResult.summary.fieldCount > 0) {
						break;
					}
					if (readiness.wokenResult) {
						wokenScanResult = readiness.wokenResult;
						readiness.wokenResult = null;
						break;
					}

					const outcome = await readiness.waitForStep(delayMs);
					if (outcome.kind === "cancelled" || readiness.cancelled) {
						return;
					}
					if (outcome.kind === "ready") {
						wokenScanResult = outcome.scanResult;
						readiness.wokenResult = null;
						break;
					}
					if (!(await isTabStillOpening(tabId)) || readiness.cancelled) {
						return;
					}
					scanResult = await scanTab(tabId);
				}

				if (
					!readiness.cancelled &&
					!wokenScanResult &&
					!isBlockingGate(scanResult.summary) &&
					scanResult.summary.fieldCount === 0 &&
					readiness.wokenResult
				) {
					wokenScanResult = readiness.wokenResult;
					readiness.wokenResult = null;
				}

				if (wokenScanResult) {
					if (readiness.cancelled || !(await isTabStillOpening(tabId))) {
						return;
					}
					const rescanResult = await scanTab(tabId);
					if (readiness.cancelled || !(await isTabStillOpening(tabId))) {
						return;
					}
					if (isBlockingGate(rescanResult.summary) || rescanResult.summary.fieldCount > 0) {
						scanResult = rescanResult;
					} else {
						// Child iframe may be temporarily unreachable during the wake re-scan:
						// fall back to wokenScanResult while preserving any gate state from rescanResult.
						const mergedGate = mergeGateStates(wokenScanResult.summary, rescanResult.summary);
						scanResult = {
							...wokenScanResult,
							summary: {
								...wokenScanResult.summary,
								hasCaptcha: mergedGate.hasCaptcha,
								hasLoginWall: mergedGate.hasLoginWall,
								gateSeverity: mergedGate.gateSeverity,
								gateReasons: mergedGate.gateReasons,
							},
						};
					}
				}
			} catch {
				if (!readiness.cancelled && (await isTabStillOpening(tabId))) {
					const nextState = await engine.markTabFailed(
						tabId,
						"Could not scan job page. Open the tab to inspect or retry.",
					);
					await syncTimeoutAlarmForState(nextState);
				}
				return;
			}

			if (readiness.cancelled || !(await isTabStillOpening(tabId))) {
				return;
			}

			const { summary } = scanResult;
			if (isBlockingGate(summary)) {
				const nextState = await engine.markTabNeedsUserCheck(
					tabId,
					summary.hasLoginWall && !summary.hasCaptcha ? "Sign-in required" : "CAPTCHA detected",
					"gate",
				);
				await syncTimeoutAlarmForState(nextState);
				return;
			}

			if (summary.fieldCount === 0) {
				const nextState = await engine.markTabNeedsUserCheck(
					tabId,
					"No fillable form fields detected",
					"other",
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

			await dispatchFillFrame(tabId, summary.frameId);
		} finally {
			readiness.cancel();
			if (activeReadinessByTabId.get(tabId) === readiness) {
				activeReadinessByTabId.delete(tabId);
			}
			processingTabIds.delete(tabId);
		}
	}

	async function handleTabRemoved(tabId: number): Promise<void> {
		cancelReadinessWait(tabId);
		if (activeQueueTabIds !== null && !activeQueueTabIds.has(tabId)) {
			return;
		}
		const state = await engine.getState();
		syncTabCaches(state);
		const item = state.items.find((entry) => entry.tabId === tabId);
		if (!item || (item.status !== "opening" && item.status !== "filling")) {
			return;
		}
		const nextState = await engine.markTabNeedsUserCheck(
			tabId,
			"Tab closed before autofill completed",
			"other",
		);
		await syncTimeoutAlarmForState(nextState);
	}

	async function handleTimeoutAlarm(): Promise<void> {
		const state = await engine.getState();
		syncTabCaches(state);
		const inFlight = findInFlightItem(state);
		if (!inFlight) {
			await clearTimeoutAlarm();
			return;
		}
		if (typeof inFlight.tabId === "number") {
			cancelReadinessWait(inFlight.tabId);
		}
		const reason =
			inFlight.status === "opening"
				? "Timed out waiting for job page to load"
				: "Timed out waiting for autofill to complete";
		const nextState = await engine.markTabNeedsUserCheck(inFlight.id, reason, "other");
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
			invalidateTabCaches();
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
		const state = await engine.getState();
		syncTabCaches(state);
		return state;
	}

	async function addUrls(inputs: Array<string | QueueUrlInput>): Promise<QueueState> {
		const state = await engine.addUrls(inputs);
		syncTabCaches(state);
		return state;
	}

	async function startQueue(): Promise<QueueState> {
		invalidateTabCaches();
		const nextState = await engine.startQueue();
		await syncTimeoutAlarmForState(nextState);
		return maybeScanAlreadyLoadedTab(nextState);
	}

	async function pauseQueue(): Promise<QueueState> {
		cancelAllReadinessWaits();
		await clearTimeoutAlarm();
		const nextState = await engine.pauseQueue();
		syncTabCaches(nextState);
		return nextState;
	}

	async function resumeQueue(): Promise<QueueState> {
		invalidateTabCaches();
		const nextState = await engine.resumeQueue();
		await syncTimeoutAlarmForState(nextState);
		return maybeScanAlreadyLoadedTab(nextState);
	}

	async function clearQueue(): Promise<QueueState> {
		cancelAllReadinessWaits();
		await clearTimeoutAlarm();
		const nextState = await engine.clearQueue();
		syncTabCaches(nextState);
		return nextState;
	}

	async function removeItem(itemId: string): Promise<QueueState> {
		cancelReadinessWaitByItemId(itemId);
		const nextState = await engine.removeItem(itemId);
		await syncTimeoutAlarmForState(nextState);
		return nextState;
	}

	async function retryItem(
		itemId: string,
		options?: QueueRetryItemOptions,
	): Promise<QueueRetryItemResult> {
		cancelReadinessWaitByItemId(itemId);
		invalidateTabCaches();
		const result = await engine.retryItem(itemId, options);
		await syncTimeoutAlarmForState(result.state);
		if (result.outcome === "started") {
			const scannedState = await maybeScanAlreadyLoadedTab(result.state);
			return { state: scannedState, outcome: result.outcome };
		}
		return result;
	}

	async function skipItem(itemId: string): Promise<QueueState> {
		cancelReadinessWaitByItemId(itemId);
		const nextState = await engine.skipItem(itemId);
		await syncTimeoutAlarmForState(nextState);
		return nextState;
	}

	async function openItemTab(itemId: string): Promise<QueueState> {
		const nextState = await engine.openItemTab(itemId);
		syncTabCaches(nextState);
		return nextState;
	}

	async function markItemSubmitted(
		tabIdOrItemId: number | string,
		matchUrl?: string,
		matchJobKey?: string,
	): Promise<QueueState> {
		if (typeof tabIdOrItemId === "number") {
			cancelReadinessWait(tabIdOrItemId);
		} else if (tabIdOrItemId) {
			cancelReadinessWaitByItemId(tabIdOrItemId);
		}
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
		handleScanResult,
		handleFillComplete,
		handleAlarm,
	};
}
