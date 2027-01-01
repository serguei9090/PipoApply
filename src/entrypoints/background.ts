import {
	AiProviderError,
	ParsedResumeOutputSchema,
	buildCoverLetterMessages,
	buildFieldDraftMessages,
	buildResumeParseMessages,
	chatCompletion,
	fetchAvailableModels,
	structuredCompletion,
	testConnection,
} from "../core/ai";
import { isSameApplicationUrl } from "../core/ats";
import { MAX_JOB_DESCRIPTION_CHARS } from "../core/engine/adapters/types";
import { getAttentionSummary } from "../core/engine/attention";
import { LAST_AUTO_SAVE_UNDO_KEY } from "../core/engine/autoSaveConstants";
import { upsertDictionaryBatch, upsertDictionaryEntry } from "../core/engine/dictionaryUpsert";
import {
	type AskAiCoverLetterMessage,
	type AskAiDraftMessage,
	type AttachGeneratedFileMessage,
	type AttachVaultResumeMessage,
	type CancelFillMessage,
	type ConfirmFieldReviewMessage,
	type DictionaryBatchUndoItem,
	type FillCompleteMessage,
	type FillFrameMessage,
	type FillSingleFieldMessage,
	type FocusFieldMessage,
	type GetResumeFileMessage,
	type LogApplicationMessage,
	type OpenDashboardMessage,
	type ParseResumeAiMessage,
	type PipoMessage,
	PipoMessageSchema,
	type ReadFieldValueMessage,
	type ResumeFileResponse,
	type RouteChangedMessage,
	type SaveDictionaryBatchMessage,
	type SaveDictionaryEntryMessage,
	type ScanFrameMessage,
	type ScanResultMessage,
	type SyncElectedFrameMessage,
	type SyncTabCategoryOverridesMessage,
	type SyncTabGateStateMessage,
	type TestAiConnectionMessage,
	type UndoDictionaryBatchMessage,
	type UndoLastFillMessage,
	type UpdateApplicationStatusMessage,
} from "../core/messaging/protocol";
import {
	type GateState,
	isBlockingGate,
	isGenericScanTitle,
	mergeGateStates,
	resolveEffectiveGateSeverity,
	stripUrlHash,
} from "../core/messaging/scanHelpers";
import { openOrFocusDashboard } from "../core/navigation";
import { handleExtensionInstalled } from "../core/onboarding/installHandler";
import {
	registerCustomOriginScript,
	syncCustomOriginContentScripts,
	unregisterCustomOriginScript,
} from "../core/permissions/dynamicScripts";
import { PROFILE_INCOMPLETE_NOTICE, evaluateFillReadiness } from "../core/profile/fillReadiness";
import {
	type HandleFillCompleteContext,
	type HandleScanResultContext,
	QUEUE_ALARM_NAME,
	QUEUE_TIMEOUT_ALARM_NAME,
	type QueuePreflightBlockerKind,
	createBackgroundQueueOrchestrator,
	createTabQueueEngine,
	evaluateQueueStartPreflight,
} from "../core/queue";
import {
	type ApplicationHistoryEntry,
	type AutofillCategories,
	DEFAULT_AUTOFILL_CATEGORIES,
	type DictionaryEntry,
	type ExtensionSettings,
	type FrameScanSummary,
	type GateSeverity,
	type QueueState,
} from "../core/schema";
import { STORAGE_KEYS, blobVault, localStore } from "../core/storage";
import { rescoreCachedJobs, runAggregatorRefresh } from "../features/aggregator/utils/jobPipeline";
import {
	buildRoleFingerprint,
	extractJobKey,
	findDuplicateApplication,
	isSafeHttpUrl,
	normalizeCanonicalUrl,
} from "../features/history/utils/historyDedup";
import { createBadgeCoordinator } from "./badgeCoordinator";

export const ELECTED_FRAMES_KEY = "pipoapply_elected_frames";
export const FRAME_REGISTRY_KEY = "pipoapply_frame_registry";
export const LAST_KNOWN_TAB_URLS_KEY = "pipoapply_last_known_tab_urls";
export const TAB_CATEGORY_OVERRIDES_KEY = "pipoapply_tab_category_overrides";
export const ZERO_CATEGORIES_ACTIVE_NOTICE =
	"Autofill paused: enable at least one category in the Side Panel or Settings.";
export { LAST_AUTO_SAVE_UNDO_KEY };

export interface TabCategoryOverrideRecord {
	canonicalUrl: string;
	overrides: Partial<AutofillCategories>;
	updatedAt: number;
}

export interface LastAutoSaveUndoRecord {
	undoItems: DictionaryBatchUndoItem[];
	savedCount: number;
	savedAt: number;
	tabId?: number;
}
const SIDEPANEL_PORT_NAME = "pipoapply-sidepanel";
const openSidePanelPorts = new Map<chrome.runtime.Port, number | null>();
const lastKnownTabUrls = new Map<number, string>();
const allFramesInjectedTabs = new Set<number>();
let lastKnownTabUrlsStorageRef: unknown = null;
const badgeCoordinator = createBadgeCoordinator();
const tabQueueEngine = createTabQueueEngine({
	onBadgeCountChange: (count) => badgeCoordinator.setQueueNeedsCheckCount(count),
});
const queueOrchestrator = createBackgroundQueueOrchestrator({
	engine: tabQueueEngine,
	scanTab: (tabId) => handleScanTab({ type: "SCAN_FRAME", tabId }),
	forwardFillFrame: (message) => forwardToElectedFrame(message),
});

interface RegisteredFrameRecord {
	frameId: number;
	url: string;
	atsPlatform: FrameScanSummary["atsPlatform"];
	updatedAt: number;
}

interface TopFrameJobMetadata {
	company: string;
	role: string;
	jobKey: string;
	jobDescription: string;
}

interface ElectedFrameRecord {
	frameId: number;
	url: string;
	company: string;
	role: string;
	jobKey: string;
	jobDescription?: string;
	atsPlatform: FrameScanSummary["atsPlatform"];
	fieldCount?: number;
	electionScore?: number;
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	gateSeverity: GateSeverity;
	gateReasons: string[];
	topFrameGate?: GateState;
	frameGate?: GateState;
	topFrameMetadata?: TopFrameJobMetadata;
	updatedAt: number;
}

const EMPTY_GATE_STATE: GateState = {
	hasCaptcha: false,
	hasLoginWall: false,
	gateSeverity: "none",
	gateReasons: [],
};

function extractGateState(summary: FrameScanSummary): GateState {
	return {
		hasCaptcha: summary.hasCaptcha,
		hasLoginWall: summary.hasLoginWall,
		gateSeverity: resolveEffectiveGateSeverity(summary),
		gateReasons: [...summary.gateReasons],
	};
}

function extractFillCompleteGateState(message: FillCompleteMessage): GateState {
	const summaryGate = message.summary ? extractGateState(message.summary) : EMPTY_GATE_STATE;
	const messageGate: GateState = {
		hasCaptcha: Boolean(message.hasCaptcha),
		hasLoginWall: Boolean(message.hasLoginWall),
		gateSeverity:
			message.blockedByGate || message.hasCaptcha || message.hasLoginWall ? "blocking" : "none",
		gateReasons: [],
	};
	return mergeGateStates(summaryGate, messageGate);
}

async function syncTabGateStateToChildFrame(
	tabId: number,
	frameId: number,
	topFrameGate: GateState | undefined,
): Promise<void> {
	if (
		frameId === 0 ||
		typeof chrome === "undefined" ||
		typeof chrome.tabs?.sendMessage !== "function"
	) {
		return;
	}
	const gate = topFrameGate ?? EMPTY_GATE_STATE;
	const syncMsg: SyncTabGateStateMessage = {
		type: "SYNC_TAB_GATE_STATE",
		tabId,
		hasCaptcha: gate.hasCaptcha,
		hasLoginWall: gate.hasLoginWall,
		gateSeverity: gate.gateSeverity,
		gateReasons: [...gate.gateReasons],
	};
	try {
		await chrome.tabs.sendMessage(tabId, syncMsg, { frameId });
	} catch {
		// Ignore if child iframe is unavailable or uninjected.
	}
}

function sendRuntimeFireAndForget(msg: unknown): void {
	if (typeof chrome === "undefined" || typeof chrome.runtime?.sendMessage !== "function") {
		return;
	}
	try {
		const pending = chrome.runtime.sendMessage(msg);
		if (pending && typeof (pending as Promise<unknown>).catch === "function") {
			void (pending as Promise<unknown>).catch(() => {
				// Ignore when side panel is closed.
			});
		}
	} catch {
		// Ignore when side panel is closed or runtime messaging is unavailable.
	}
}

function cloneGateState(gate: GateState): GateState {
	return {
		hasCaptcha: gate.hasCaptcha,
		hasLoginWall: gate.hasLoginWall,
		gateSeverity: gate.gateSeverity,
		gateReasons: [...gate.gateReasons],
	};
}

function broadcastTabGateStateToSidePanel(
	tabId: number,
	frameId: number,
	mergedGate: GateState,
	topFrameGate: GateState,
): void {
	const syncMsg: SyncTabGateStateMessage = {
		type: "SYNC_TAB_GATE_STATE",
		tabId,
		frameId,
		...cloneGateState(mergedGate),
		topFrameGate: cloneGateState(topFrameGate),
	};
	sendRuntimeFireAndForget(syncMsg);
}

function broadcastElectedFrameToSidePanel(params: {
	tabId: number;
	summary: FrameScanSummary;
	topFrameGate?: GateState;
	editedFieldId?: string;
	canUndo?: boolean;
	undoableFieldCount?: number;
}): void {
	const syncMsg: SyncElectedFrameMessage = {
		type: "SYNC_ELECTED_FRAME",
		tabId: params.tabId,
		summary: params.summary,
	};
	if (params.topFrameGate) syncMsg.topFrameGate = cloneGateState(params.topFrameGate);
	if (params.editedFieldId) syncMsg.editedFieldId = params.editedFieldId;
	if (typeof params.canUndo === "boolean") syncMsg.canUndo = params.canUndo;
	if (typeof params.undoableFieldCount === "number") {
		syncMsg.undoableFieldCount = params.undoableFieldCount;
	}
	sendRuntimeFireAndForget(syncMsg);
}

const AUTOFILL_CATEGORY_KEYS: ReadonlyArray<keyof AutofillCategories> = [
	"contactPersonal",
	"experienceEducation",
	"documents",
	"workAuthEeo",
	"customQa",
];

function sanitizeCategoryOverrides(
	raw: Partial<AutofillCategories> | null | undefined,
): Partial<AutofillCategories> | null {
	if (!raw || typeof raw !== "object") return null;
	const cleaned: Partial<AutofillCategories> = {};
	for (const key of AUTOFILL_CATEGORY_KEYS) {
		if (typeof raw[key] === "boolean") {
			cleaned[key] = raw[key];
		}
	}
	return Object.keys(cleaned).length > 0 ? cleaned : null;
}

async function getTabCategoryOverridesMap(): Promise<Record<string, TabCategoryOverrideRecord>> {
	if (typeof chrome === "undefined" || !chrome.storage?.session) return {};
	try {
		const data = await chrome.storage.session.get(TAB_CATEGORY_OVERRIDES_KEY);
		const raw = data[TAB_CATEGORY_OVERRIDES_KEY];
		if (raw && typeof raw === "object" && !Array.isArray(raw)) {
			return raw as Record<string, TabCategoryOverrideRecord>;
		}
	} catch {
		// Fall back cleanly when chrome.storage.session is unavailable or throws.
	}
	return {};
}

export { isSameApplicationUrl };

function resolveTabCategoryOverridesFromMap(
	map: Record<string, TabCategoryOverrideRecord>,
	tabId: number,
	currentUrl?: string,
): Partial<AutofillCategories> | null {
	const record = map[String(tabId)];
	if (!record || typeof record !== "object") return null;
	if (currentUrl && record.canonicalUrl) {
		if (!isSameApplicationUrl(currentUrl, record.canonicalUrl)) {
			return null;
		}
	}
	return sanitizeCategoryOverrides(record.overrides);
}

async function getTabCategoryOverrides(
	tabId: number,
	currentUrl?: string,
): Promise<Partial<AutofillCategories> | null> {
	const map = await getTabCategoryOverridesMap();
	return resolveTabCategoryOverridesFromMap(map, tabId, currentUrl);
}

async function getTabBroadcastFrameIds(tabId: number): Promise<number[]> {
	if (typeof chrome === "undefined" || !chrome.storage?.session) {
		return [0];
	}
	try {
		const data = await chrome.storage.session.get([FRAME_REGISTRY_KEY, ELECTED_FRAMES_KEY]);
		const tabKey = String(tabId);
		const registryMap = extractFrameRegistryMap(data[FRAME_REGISTRY_KEY]);
		const electedMap = extractElectedFramesMap(data[ELECTED_FRAMES_KEY]);
		const registeredFrameIds = extractRegisteredFrameIdsFromMap(registryMap, tabKey);
		const electedFrameId = electedMap[tabKey]?.frameId ?? 0;
		return Array.from(new Set<number>([...registeredFrameIds, electedFrameId, 0]));
	} catch {
		return [0];
	}
}

export async function syncTabCategoryOverridesToFrames(
	tabId: number,
	overrides: Partial<AutofillCategories> | null,
	specificFrameId?: number,
	preloadedFrameIds?: number[],
): Promise<void> {
	if (typeof chrome === "undefined" || typeof chrome.tabs?.sendMessage !== "function") {
		return;
	}
	const syncMsg: SyncTabCategoryOverridesMessage = {
		type: "SYNC_TAB_CATEGORY_OVERRIDES",
		tabId,
		overrides,
	};
	const targetFrameIds =
		typeof specificFrameId === "number"
			? [specificFrameId]
			: preloadedFrameIds
				? Array.from(new Set<number>([...preloadedFrameIds, 0]))
				: await getTabBroadcastFrameIds(tabId);
	await Promise.allSettled(
		targetFrameIds.map(async (frameId) => {
			try {
				await chrome.tabs.sendMessage(tabId, syncMsg, { frameId });
			} catch {
				// Ignore if frame is unavailable or uninjected.
			}
		}),
	);
}

async function setTabCategoryOverrides(
	tabId: number,
	url: string,
	overrides: Partial<AutofillCategories> | null,
): Promise<Partial<AutofillCategories> | null> {
	const cleaned = sanitizeCategoryOverrides(overrides);
	if (typeof chrome !== "undefined" && chrome.storage?.session) {
		try {
			const map = await getTabCategoryOverridesMap();
			const tabKey = String(tabId);
			if (cleaned) {
				map[tabKey] = {
					canonicalUrl: url ? normalizeCanonicalUrl(url) : "",
					overrides: cleaned,
					updatedAt: Date.now(),
				};
			} else {
				delete map[tabKey];
			}
			await chrome.storage.session.set({ [TAB_CATEGORY_OVERRIDES_KEY]: map });
		} catch {
			// Fall back cleanly when chrome.storage.session write fails.
		}
	}
	await syncTabCategoryOverridesToFrames(tabId, cleaned);
	return cleaned;
}

async function resolveEffectiveCategoriesForTab(
	tabId: number,
	currentUrl?: string,
): Promise<AutofillCategories> {
	const [settings, overrides] = await Promise.all([
		localStore.getSettings(),
		getTabCategoryOverrides(tabId, currentUrl),
	]);
	return {
		...DEFAULT_AUTOFILL_CATEGORIES,
		...settings.autofillCategories,
		...(overrides ?? {}),
	};
}

function hasAnyActiveCategory(categories: AutofillCategories): boolean {
	return AUTOFILL_CATEGORY_KEYS.some((key) => categories[key]);
}

export async function hydrateStartupBadge(): Promise<void> {
	await badgeCoordinator.hydrateQueueBadge();
}

function configureSidePanelBehavior(): void {
	if (typeof chrome === "undefined") return;
	void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
		// Ignore if sidePanel API is unavailable in a non-standard environment.
	});
}

if (typeof chrome !== "undefined") {
	chrome.runtime?.onInstalled?.addListener((details) => {
		configureSidePanelBehavior();
		void handleExtensionInstalled(details);
		void syncCustomOriginContentScripts();
		void syncAggregatorAlarm();
		void hydrateStartupBadge();
	});

	chrome.runtime?.onStartup?.addListener(() => {
		configureSidePanelBehavior();
		void syncCustomOriginContentScripts();
		void syncAggregatorAlarm();
		void hydrateStartupBadge();
	});

	chrome.permissions?.onAdded?.addListener((permissions) => {
		for (const origin of permissions.origins ?? []) {
			void registerCustomOriginScript(origin);
		}
	});

	chrome.permissions?.onRemoved?.addListener((permissions) => {
		for (const origin of permissions.origins ?? []) {
			void unregisterCustomOriginScript(origin);
		}
	});
}

configureSidePanelBehavior();

async function getElectedFramesMap(): Promise<Record<string, ElectedFrameRecord>> {
	if (!chrome.storage?.session) return {};
	const data = await chrome.storage.session.get(ELECTED_FRAMES_KEY);
	const raw = data[ELECTED_FRAMES_KEY];
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, ElectedFrameRecord>;
	}
	return {};
}

type ElectedFrameRecordBase = Pick<
	ElectedFrameRecord,
	"frameId" | "url" | "company" | "role" | "jobKey" | "atsPlatform"
> &
	Partial<ElectedFrameRecord>;

interface PersistElectedFrameGateStateParams {
	tabId: number;
	electedMap: Record<string, ElectedFrameRecord>;
	record: ElectedFrameRecordBase;
	topFrameGate: GateState;
	frameGate?: GateState;
	syncChildFrame?: boolean;
	broadcastToSidePanel?: boolean;
}

interface ApplyElectedFrameGateStateParams {
	tabId: number;
	electedMap: Record<string, ElectedFrameRecord>;
	record: ElectedFrameRecordBase;
	topFrameGate: GateState;
	frameGate?: GateState;
}

function applyElectedFrameGateState({
	tabId,
	electedMap,
	record,
	topFrameGate,
	frameGate,
}: ApplyElectedFrameGateStateParams): GateState {
	const effectiveFrameGate = frameGate ?? record.frameGate ?? EMPTY_GATE_STATE;
	const mergedGate =
		record.frameId === 0 ? topFrameGate : mergeGateStates(effectiveFrameGate, topFrameGate);
	electedMap[String(tabId)] = {
		...record,
		hasCaptcha: mergedGate.hasCaptcha,
		hasLoginWall: mergedGate.hasLoginWall,
		gateSeverity: mergedGate.gateSeverity,
		gateReasons: mergedGate.gateReasons,
		topFrameGate,
		...(frameGate !== undefined ? { frameGate } : {}),
		updatedAt: Date.now(),
	};
	return mergedGate;
}

async function persistElectedFrameGateState({
	tabId,
	electedMap,
	record,
	topFrameGate,
	frameGate,
	syncChildFrame = false,
	broadcastToSidePanel = false,
}: PersistElectedFrameGateStateParams): Promise<GateState> {
	const mergedGate = applyElectedFrameGateState({
		tabId,
		electedMap,
		record,
		topFrameGate,
		frameGate,
	});
	if (chrome.storage?.session) {
		await chrome.storage.session.set({ [ELECTED_FRAMES_KEY]: electedMap });
	}
	if (syncChildFrame && record.frameId !== 0) {
		await syncTabGateStateToChildFrame(tabId, record.frameId, topFrameGate);
	}
	if (broadcastToSidePanel) {
		broadcastTabGateStateToSidePanel(tabId, record.frameId, mergedGate, topFrameGate);
	}
	return mergedGate;
}

function extractTopFrameMetadata(summary: FrameScanSummary): TopFrameJobMetadata {
	return {
		company: summary.company,
		role: summary.role,
		jobKey: summary.jobKey,
		jobDescription: summary.jobDescription,
	};
}

function resolveStoredTopFrameMetadata(
	record: ElectedFrameRecord,
): TopFrameJobMetadata | undefined {
	if (record.topFrameMetadata) {
		return record.topFrameMetadata;
	}
	if (record.frameId === 0) {
		return {
			company: record.company,
			role: record.role,
			jobKey: record.jobKey,
			jobDescription: record.jobDescription ?? "",
		};
	}
	return undefined;
}

function mergeChildSummaryWithTopFrame(
	child: FrameScanSummary,
	topFrameMetadata: TopFrameJobMetadata | undefined,
	topFrameGate: GateState | undefined,
): FrameScanSummary {
	const mergedGate = mergeGateStates(child, topFrameGate);
	return {
		...child,
		company:
			isGenericScanTitle(child.company) && topFrameMetadata?.company
				? topFrameMetadata.company
				: child.company,
		role:
			isGenericScanTitle(child.role) && topFrameMetadata?.role ? topFrameMetadata.role : child.role,
		jobKey: child.jobKey || topFrameMetadata?.jobKey || "",
		jobDescription: child.jobDescription || topFrameMetadata?.jobDescription || "",
		hasCaptcha: mergedGate.hasCaptcha,
		hasLoginWall: mergedGate.hasLoginWall,
		gateSeverity: mergedGate.gateSeverity,
		gateReasons: mergedGate.gateReasons,
	};
}

function stampSummaryFrameId(summary: FrameScanSummary, frameId: number): FrameScanSummary {
	return {
		...summary,
		frameId,
		fields: summary.fields.map((field) => ({ ...field, frameId })),
	};
}

function resolveTopFrameGateFromRecord(record: ElectedFrameRecord): GateState {
	if (record.topFrameGate) return record.topFrameGate;
	if (record.frameId === 0) {
		return {
			hasCaptcha: record.hasCaptcha,
			hasLoginWall: record.hasLoginWall,
			gateSeverity: record.gateSeverity,
			gateReasons: [...record.gateReasons],
		};
	}
	return EMPTY_GATE_STATE;
}

function buildElectedRecordBase(
	summary: FrameScanSummary,
	scoreSource: FrameScanSummary,
	topFrameMetadata?: TopFrameJobMetadata,
	base?: Partial<ElectedFrameRecord>,
) {
	return {
		...base,
		frameId: summary.frameId,
		url: summary.url,
		company: summary.company,
		role: summary.role,
		jobKey: summary.jobKey,
		jobDescription: summary.jobDescription,
		atsPlatform: summary.atsPlatform,
		fieldCount: summary.fieldCount,
		electionScore: scoreFrameSummary(scoreSource),
		...(topFrameMetadata ? { topFrameMetadata } : {}),
	};
}

async function setElectedFrame(
	tabId: number,
	summary: FrameScanSummary,
	gateContext?: {
		topFrameGate?: GateState;
		frameGate?: GateState;
		topFrameMetadata?: TopFrameJobMetadata;
	},
): Promise<GateState> {
	const summaryGate = extractGateState(summary);
	const topFrameGate =
		gateContext?.topFrameGate ?? (summary.frameId === 0 ? summaryGate : EMPTY_GATE_STATE);
	const frameGate = gateContext?.frameGate ?? summaryGate;
	if (!chrome.storage?.session) {
		return summary.frameId === 0 ? topFrameGate : mergeGateStates(frameGate, topFrameGate);
	}
	const electedMap = await getElectedFramesMap();
	const topFrameMetadata =
		gateContext?.topFrameMetadata ??
		(summary.frameId === 0 ? extractTopFrameMetadata(summary) : undefined);
	return persistElectedFrameGateState({
		tabId,
		electedMap,
		record: buildElectedRecordBase(summary, summary, topFrameMetadata),
		topFrameGate,
		frameGate,
	});
}

async function getFrameRegistryMap(): Promise<
	Record<string, Record<string, RegisteredFrameRecord>>
> {
	if (!chrome.storage?.session) return {};
	const data = await chrome.storage.session.get(FRAME_REGISTRY_KEY);
	const raw = data[FRAME_REGISTRY_KEY];
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, Record<string, RegisteredFrameRecord>>;
	}
	return {};
}

async function registerTabFrame(
	tabId: number,
	frameId: number,
	info: Pick<FrameScanSummary, "url" | "atsPlatform">,
): Promise<void> {
	if (!chrome.storage?.session) return;
	const map = await getFrameRegistryMap();
	const tabKey = String(tabId);
	const existing = map[tabKey] ?? {};
	map[tabKey] = {
		...existing,
		[String(frameId)]: {
			frameId,
			url: info.url,
			atsPlatform: info.atsPlatform,
			updatedAt: Date.now(),
		},
	};
	await chrome.storage.session.set({ [FRAME_REGISTRY_KEY]: map });
}

async function getRegisteredFrameIds(tabId: number): Promise<number[]> {
	const map = await getFrameRegistryMap();
	const entries = map[String(tabId)];
	if (!entries) return [];
	return Object.values(entries)
		.map((entry) => entry.frameId)
		.filter((id): id is number => typeof id === "number");
}

async function removeRegisteredFrame(tabId: number, frameId: number): Promise<void> {
	if (!chrome.storage?.session) return;
	const map = await getFrameRegistryMap();
	const tabKey = String(tabId);
	const entries = map[tabKey];
	if (!entries || !(String(frameId) in entries)) return;
	delete entries[String(frameId)];
	if (Object.keys(entries).length === 0) {
		delete map[tabKey];
	}
	await chrome.storage.session.set({ [FRAME_REGISTRY_KEY]: map });
}

async function clearElectedFrame(tabId: number): Promise<void> {
	if (!chrome.storage?.session) return;
	const map = await getElectedFramesMap();
	if (String(tabId) in map) {
		delete map[String(tabId)];
		await chrome.storage.session.set({ [ELECTED_FRAMES_KEY]: map });
	}
}

function extractElectedFramesMap(raw: unknown): Record<string, ElectedFrameRecord> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, ElectedFrameRecord>;
	}
	return {};
}

function extractFrameRegistryMap(
	raw: unknown,
): Record<string, Record<string, RegisteredFrameRecord>> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, Record<string, RegisteredFrameRecord>>;
	}
	return {};
}

function extractLastKnownTabUrlsMap(raw: unknown): Record<string, string> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		const result: Record<string, string> = {};
		for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
			if (typeof value === "string") {
				result[key] = value;
			}
		}
		return result;
	}
	return {};
}

function extractTabCategoryOverridesMap(raw: unknown): Record<string, TabCategoryOverrideRecord> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, TabCategoryOverrideRecord>;
	}
	return {};
}

function extractRegisteredFrameIdsFromMap(
	registryMap: Record<string, Record<string, RegisteredFrameRecord>>,
	tabKey: string,
): number[] {
	const entries = registryMap[tabKey];
	if (!entries) return [];
	return Object.values(entries)
		.map((entry) => entry.frameId)
		.filter((id): id is number => typeof id === "number");
}

export { stripUrlHash };

const RESTRICTED_ROUTE_URL_RE = /^(chrome|chrome-extension|edge|about|devtools):/i;

async function notifyTabRouteChanged(
	tabId: number,
	url: string,
	registeredFrameIds: number[],
	isSameApplication?: boolean,
): Promise<void> {
	if (
		typeof chrome === "undefined" ||
		typeof chrome.tabs?.sendMessage !== "function" ||
		RESTRICTED_ROUTE_URL_RE.test(url)
	) {
		return;
	}
	const frameIds = Array.from(new Set<number>([0, ...registeredFrameIds]));
	const msg: RouteChangedMessage = {
		type: "ROUTE_CHANGED",
		tabId,
		url,
		...(typeof isSameApplication === "boolean" ? { isSameApplication } : {}),
	};
	await Promise.all(
		frameIds.map(async (frameId) => {
			try {
				await chrome.tabs.sendMessage(tabId, msg, { frameId });
			} catch {
				// Ignore missing, uninjected, or restricted frames.
			}
		}),
	);
}

async function getElectedFrameId(tabId: number): Promise<number> {
	const map = await getElectedFramesMap();
	return map[String(tabId)]?.frameId ?? 0;
}

export async function updateTabAttentionBadge(
	tabId: number | undefined,
	count: number,
): Promise<void> {
	if (typeof tabId !== "number") return;
	await badgeCoordinator.setTabAttentionCount(tabId, count);
}

function computeFillCompleteAttentionCount(message: FillCompleteMessage): number {
	if (message.summary) {
		return getAttentionSummary(message.summary.fields).attentionCount;
	}
	const uncertainCount = (message.outcomes ?? []).filter(
		(outcome) => outcome.status === "filled" && (outcome.needsReview || outcome.truncated),
	).length;
	const missingFieldIds = new Set(message.missingFields.map((field) => field.fieldId));
	const optionalManualCount = (message.outcomes ?? []).filter(
		(outcome) => outcome.status === "needs_manual" && !missingFieldIds.has(outcome.fieldId),
	).length;
	return message.missingFields.length + uncertainCount + optionalManualCount;
}

function syncLastKnownTabUrlsCacheRef(): void {
	const currentRef = typeof chrome !== "undefined" ? (chrome.storage?.session ?? null) : null;
	if (currentRef !== lastKnownTabUrlsStorageRef) {
		lastKnownTabUrls.clear();
		allFramesInjectedTabs.clear();
		lastKnownTabUrlsStorageRef = currentRef;
	}
}

async function getLastKnownTabUrlsMap(): Promise<Record<string, string>> {
	if (!chrome.storage?.session) return {};
	try {
		const data = await chrome.storage.session.get(LAST_KNOWN_TAB_URLS_KEY);
		return extractLastKnownTabUrlsMap(data[LAST_KNOWN_TAB_URLS_KEY]);
	} catch {
		// Fall back to empty map if session storage read fails.
	}
	return {};
}

async function getLastKnownTabUrl(tabId: number): Promise<string | undefined> {
	syncLastKnownTabUrlsCacheRef();
	if (chrome.storage?.session) {
		const map = await getLastKnownTabUrlsMap();
		const persisted = map[String(tabId)];
		if (typeof persisted === "string") {
			lastKnownTabUrls.set(tabId, persisted);
			return persisted;
		}
		return undefined;
	}
	return lastKnownTabUrls.get(tabId);
}

async function setLastKnownTabUrl(tabId: number, rawUrl: string): Promise<void> {
	const baseUrl = stripUrlHash(rawUrl);
	syncLastKnownTabUrlsCacheRef();
	if (chrome.storage?.session) {
		if (lastKnownTabUrls.get(tabId) === baseUrl) {
			return;
		}
		try {
			const map = await getLastKnownTabUrlsMap();
			lastKnownTabUrls.set(tabId, baseUrl);
			if (map[String(tabId)] === baseUrl) {
				return;
			}
			map[String(tabId)] = baseUrl;
			await chrome.storage.session.set({ [LAST_KNOWN_TAB_URLS_KEY]: map });
			return;
		} catch {
			// Fall back to in-memory map if session storage write fails.
		}
	}
	lastKnownTabUrls.set(tabId, baseUrl);
}

const tabSessionLocks = new Map<number, Promise<void>>();

async function withTabSessionLock<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
	const previous = tabSessionLocks.get(tabId) ?? Promise.resolve();
	let release: () => void = () => {};
	const current = new Promise<void>((resolve) => {
		release = resolve;
	});
	const chain = previous.then(() => current);
	tabSessionLocks.set(tabId, chain);

	await previous;
	try {
		return await fn();
	} finally {
		release();
		if (tabSessionLocks.get(tabId) === chain) {
			tabSessionLocks.delete(tabId);
		}
	}
}

interface TabLifecycleSessionSnapshot {
	lastKnownMap: Record<string, string>;
	electedMap: Record<string, ElectedFrameRecord>;
	registryMap: Record<string, Record<string, RegisteredFrameRecord>>;
	overridesMap: Record<string, TabCategoryOverrideRecord>;
}

async function readTabLifecycleSessionSnapshot(): Promise<TabLifecycleSessionSnapshot> {
	if (typeof chrome === "undefined" || !chrome.storage?.session) {
		return {
			lastKnownMap: {},
			electedMap: {},
			registryMap: {},
			overridesMap: {},
		};
	}
	try {
		const data = await chrome.storage.session.get([
			LAST_KNOWN_TAB_URLS_KEY,
			ELECTED_FRAMES_KEY,
			FRAME_REGISTRY_KEY,
			TAB_CATEGORY_OVERRIDES_KEY,
		]);
		return {
			lastKnownMap: extractLastKnownTabUrlsMap(data[LAST_KNOWN_TAB_URLS_KEY]),
			electedMap: extractElectedFramesMap(data[ELECTED_FRAMES_KEY]),
			registryMap: extractFrameRegistryMap(data[FRAME_REGISTRY_KEY]),
			overridesMap: extractTabCategoryOverridesMap(data[TAB_CATEGORY_OVERRIDES_KEY]),
		};
	} catch {
		return {
			lastKnownMap: {},
			electedMap: {},
			registryMap: {},
			overridesMap: {},
		};
	}
}

interface TabNavigationSessionMutationParams {
	tabId: number;
	tabKey: string;
	hasSessionStorage: boolean;
	snapshot: TabLifecycleSessionSnapshot;
	sessionUpdates: Record<string, unknown>;
	prevBaseUrl: string | undefined;
	nextBaseUrl: string | undefined;
}

interface TabNavigationCleanupResult {
	registeredFrameIds: number[];
	electedFrameId: number;
	shouldSyncClearedCategoryOverrides: boolean;
	isSameApplication: boolean;
}

async function persistTabNavigationSessionCleanup({
	tabId,
	tabKey,
	hasSessionStorage,
	snapshot,
	sessionUpdates,
	prevBaseUrl,
	nextBaseUrl,
}: TabNavigationSessionMutationParams): Promise<TabNavigationCleanupResult> {
	allFramesInjectedTabs.delete(tabId);
	const registeredFrameIds = extractRegisteredFrameIdsFromMap(snapshot.registryMap, tabKey);
	const electedFrameId = snapshot.electedMap[tabKey]?.frameId ?? 0;

	if (tabKey in snapshot.electedMap) {
		delete snapshot.electedMap[tabKey];
		sessionUpdates[ELECTED_FRAMES_KEY] = snapshot.electedMap;
	}
	if (tabKey in snapshot.registryMap) {
		delete snapshot.registryMap[tabKey];
		sessionUpdates[FRAME_REGISTRY_KEY] = snapshot.registryMap;
	}

	const overrideRecord = snapshot.overridesMap[tabKey];
	const overrideComparisonUrl =
		prevBaseUrl ??
		(overrideRecord && typeof overrideRecord === "object"
			? overrideRecord.canonicalUrl
			: undefined);
	const isSameApp = Boolean(
		overrideComparisonUrl &&
			nextBaseUrl &&
			isSameApplicationUrl(overrideComparisonUrl, nextBaseUrl),
	);
	let shouldSyncClearedCategoryOverrides = false;
	if (!isSameApp && tabKey in snapshot.overridesMap) {
		delete snapshot.overridesMap[tabKey];
		sessionUpdates[TAB_CATEGORY_OVERRIDES_KEY] = snapshot.overridesMap;
		shouldSyncClearedCategoryOverrides = true;
	}

	if (hasSessionStorage && Object.keys(sessionUpdates).length > 0) {
		try {
			await chrome.storage.session.set(sessionUpdates);
		} catch {
			// Ignore session storage write failures during tab navigation cleanup.
		}
	}

	return {
		registeredFrameIds,
		electedFrameId,
		shouldSyncClearedCategoryOverrides,
		isSameApplication: isSameApp,
	};
}

async function runTabNavigationSideEffects(
	tabId: number,
	badgeResetMode: "clear" | "zero",
	cleanup: TabNavigationCleanupResult,
): Promise<void> {
	if (badgeResetMode === "clear") {
		await badgeCoordinator.clearTab(tabId);
	} else {
		await updateTabAttentionBadge(tabId, 0);
	}

	if (cleanup.shouldSyncClearedCategoryOverrides) {
		await syncTabCategoryOverridesToFrames(tabId, null, undefined, [
			...cleanup.registeredFrameIds,
			cleanup.electedFrameId,
		]);
	}
}

export async function handleTabUpdatedEvent(
	tabId: number,
	changeInfo: { status?: string; url?: string },
	tab?: chrome.tabs.Tab,
): Promise<void> {
	const tabKey = String(tabId);
	const hasSessionStorage = typeof chrome !== "undefined" && Boolean(chrome.storage?.session);

	if (changeInfo.status === "loading") {
		const cleanup = await withTabSessionLock(tabId, async () => {
			syncLastKnownTabUrlsCacheRef();
			const snapshot = await readTabLifecycleSessionSnapshot();
			const nextUrl = changeInfo.url ?? tab?.url;
			const nextBaseUrl =
				typeof nextUrl === "string" && nextUrl ? stripUrlHash(nextUrl) : undefined;
			const prevBaseUrl = hasSessionStorage
				? snapshot.lastKnownMap[tabKey]
				: lastKnownTabUrls.get(tabId);
			const sessionUpdates: Record<string, unknown> = {};

			if (nextBaseUrl) {
				lastKnownTabUrls.set(tabId, nextBaseUrl);
				if (hasSessionStorage && prevBaseUrl !== nextBaseUrl) {
					snapshot.lastKnownMap[tabKey] = nextBaseUrl;
					sessionUpdates[LAST_KNOWN_TAB_URLS_KEY] = snapshot.lastKnownMap;
				}
			}

			return persistTabNavigationSessionCleanup({
				tabId,
				tabKey,
				hasSessionStorage,
				snapshot,
				sessionUpdates,
				prevBaseUrl,
				nextBaseUrl,
			});
		});

		await runTabNavigationSideEffects(tabId, "clear", cleanup);
	} else if (typeof changeInfo.url === "string") {
		const nextBaseUrl = stripUrlHash(changeInfo.url);
		const cleanup = await withTabSessionLock(tabId, async () => {
			syncLastKnownTabUrlsCacheRef();
			const snapshot = await readTabLifecycleSessionSnapshot();
			let prevBaseUrl = hasSessionStorage
				? snapshot.lastKnownMap[tabKey]
				: lastKnownTabUrls.get(tabId);
			if (prevBaseUrl === undefined) {
				const elected = snapshot.electedMap[tabKey];
				if (elected && elected.frameId === 0 && elected.url) {
					prevBaseUrl = stripUrlHash(elected.url);
				}
			}

			const sessionUpdates: Record<string, unknown> = {};
			lastKnownTabUrls.set(tabId, nextBaseUrl);
			if (hasSessionStorage && snapshot.lastKnownMap[tabKey] !== nextBaseUrl) {
				snapshot.lastKnownMap[tabKey] = nextBaseUrl;
				sessionUpdates[LAST_KNOWN_TAB_URLS_KEY] = snapshot.lastKnownMap;
			}

			const isHashOnlyChange = prevBaseUrl !== undefined && prevBaseUrl === nextBaseUrl;
			if (!isHashOnlyChange) {
				return persistTabNavigationSessionCleanup({
					tabId,
					tabKey,
					hasSessionStorage,
					snapshot,
					sessionUpdates,
					prevBaseUrl,
					nextBaseUrl,
				});
			}

			if (hasSessionStorage && Object.keys(sessionUpdates).length > 0) {
				try {
					await chrome.storage.session.set(sessionUpdates);
				} catch {
					// Ignore session storage write failures on hash-only URL update.
				}
			}
			return null;
		});

		if (cleanup) {
			await runTabNavigationSideEffects(tabId, "zero", cleanup);
			await notifyTabRouteChanged(
				tabId,
				nextBaseUrl,
				cleanup.registeredFrameIds,
				cleanup.isSameApplication,
			);
		}
	}

	if (changeInfo.status === "complete") {
		if (typeof tab?.url === "string" && tab.url) {
			const completeUrl = tab.url;
			await withTabSessionLock(tabId, () => setLastKnownTabUrl(tabId, completeUrl));
		}
		await queueOrchestrator.handleTabUpdated(tabId, changeInfo);
	}
}

export async function handleTabRemovedEvent(tabId: number): Promise<void> {
	await withTabSessionLock(tabId, async () => {
		syncLastKnownTabUrlsCacheRef();
		lastKnownTabUrls.delete(tabId);
		allFramesInjectedTabs.delete(tabId);
		if (typeof chrome === "undefined" || !chrome.storage?.session) {
			return;
		}
		const snapshot = await readTabLifecycleSessionSnapshot();
		const tabKey = String(tabId);
		const sessionUpdates: Record<string, unknown> = {};
		if (tabKey in snapshot.lastKnownMap) {
			delete snapshot.lastKnownMap[tabKey];
			sessionUpdates[LAST_KNOWN_TAB_URLS_KEY] = snapshot.lastKnownMap;
		}
		if (tabKey in snapshot.electedMap) {
			delete snapshot.electedMap[tabKey];
			sessionUpdates[ELECTED_FRAMES_KEY] = snapshot.electedMap;
		}
		if (tabKey in snapshot.registryMap) {
			delete snapshot.registryMap[tabKey];
			sessionUpdates[FRAME_REGISTRY_KEY] = snapshot.registryMap;
		}
		if (tabKey in snapshot.overridesMap) {
			delete snapshot.overridesMap[tabKey];
			sessionUpdates[TAB_CATEGORY_OVERRIDES_KEY] = snapshot.overridesMap;
		}
		if (Object.keys(sessionUpdates).length > 0) {
			try {
				await chrome.storage.session.set(sessionUpdates);
			} catch {
				// Ignore session storage write failures on tab cleanup.
			}
		}
	});
	await badgeCoordinator.clearTab(tabId);
	await queueOrchestrator.handleTabRemoved(tabId);
}

if (typeof chrome !== "undefined") {
	chrome.tabs?.onUpdated?.addListener((tabId, changeInfo, tab) => {
		void handleTabUpdatedEvent(tabId, changeInfo, tab);
	});

	chrome.tabs?.onRemoved?.addListener((tabId) => {
		void handleTabRemovedEvent(tabId);
	});
}

async function resolveTargetTabId(explicitTabId?: number): Promise<number | null> {
	if (typeof explicitTabId === "number") {
		return explicitTabId;
	}
	const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
	return typeof activeTab?.id === "number" ? activeTab.id : null;
}

async function discoverFrameIds(tabId: number): Promise<number[]> {
	const registeredIds = await getRegisteredFrameIds(tabId);
	const discoveredIds: number[] = [];
	try {
		const results = await chrome.scripting.executeScript({
			target: { tabId, allFrames: true },
			func: () => true,
		});
		for (const result of results) {
			if (typeof result.frameId === "number") {
				discoveredIds.push(result.frameId);
			}
		}
	} catch {
		// Fall back to registered frames + top frame if executeScript is restricted on this tab.
	}
	const combined = new Set<number>([...registeredIds, ...discoveredIds, 0]);
	return Array.from(combined);
}

interface SingleFrameScanResult {
	summary: FrameScanSummary;
	canUndo?: boolean;
	undoableFieldCount?: number;
}

async function scanSingleFrame(
	tabId: number,
	frameId: number,
): Promise<SingleFrameScanResult | null> {
	try {
		const response = (await chrome.tabs.sendMessage(
			tabId,
			{ type: "SCAN_FRAME", tabId, frameId } satisfies ScanFrameMessage,
			{ frameId },
		)) as ScanResultMessage | undefined;
		if (response?.type === "SCAN_RESULT" && response.summary) {
			return {
				summary: {
					...response.summary,
					frameId,
					fields: response.summary.fields.map((field) => ({ ...field, frameId })),
				},
				...(typeof response.canUndo === "boolean" ? { canUndo: response.canUndo } : {}),
				...(typeof response.undoableFieldCount === "number"
					? { undoableFieldCount: response.undoableFieldCount }
					: {}),
			};
		}
	} catch {
		// Frame may not have content script loaded yet.
	}
	return null;
}

export function scoreFrameSummary(summary: FrameScanSummary): number {
	let score = summary.fieldCount * 10;
	if (summary.atsPlatform !== "custom") score += 50;
	if ((summary.hasDocumentFileInput ?? summary.hasFileInput) || summary.hasAttachmentChip) {
		score += 20;
	}
	if (summary.requiredCount > 0) score += 10;
	if (summary.frameId === 0) score += 1;
	return score;
}

function scoreElectedFrameRecord(record: ElectedFrameRecord): number {
	if (typeof record.electionScore === "number") {
		return record.electionScore;
	}
	let score = (record.fieldCount ?? 0) * 10;
	if (record.atsPlatform !== "custom") score += 50;
	if (record.frameId === 0) score += 1;
	return score;
}

export function electBestFrame(summaries: FrameScanSummary[]): FrameScanSummary | null {
	if (summaries.length === 0) return null;

	const sorted = [...summaries].sort((a, b) => scoreFrameSummary(b) - scoreFrameSummary(a));
	const winner = sorted[0];
	if (!winner) return null;

	const topFrame = summaries.find((s) => s.frameId === 0);
	if (winner.frameId !== 0 && topFrame) {
		return mergeChildSummaryWithTopFrame(
			winner,
			extractTopFrameMetadata(topFrame),
			extractGateState(topFrame),
		);
	}

	return winner;
}

export async function handleScanTab(message: ScanFrameMessage): Promise<ScanResultMessage> {
	const tabId = await resolveTargetTabId(message.tabId);
	if (tabId === null) {
		return {
			type: "SCAN_RESULT",
			summary: {
				frameId: 0,
				url: "",
				atsPlatform: "custom",
				company: "",
				role: "",
				jobKey: "",
				jobDescription: "",
				fieldCount: 0,
				requiredCount: 0,
				hasFileInput: false,
				hasDocumentFileInput: false,
				hasAttachmentChip: false,
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "none",
				gateReasons: [],
				fields: [],
			},
		};
	}

	syncLastKnownTabUrlsCacheRef();
	let frameIds = await discoverFrameIds(tabId);
	const initialScanEntries = await Promise.all(
		frameIds.map(async (frameId) => ({
			frameId,
			result: await scanSingleFrame(tabId, frameId),
		})),
	);
	let scanResults = initialScanEntries
		.map((entry) => entry.result)
		.filter((s): s is SingleFrameScanResult => s !== null);
	const unresponsiveFrameIds = initialScanEntries
		.filter((entry) => entry.result === null)
		.map((entry) => entry.frameId);

	// If no frame responded, or on the first zero-field scan for this navigation
	// (e.g. newly permitted custom domain or dynamically mounted child ATS iframe),
	// inject content.js across all frames and re-scan once.
	const hadInitialResponses = scanResults.length > 0;
	const needsAllFramesInjection =
		!hadInitialResponses ||
		(!allFramesInjectedTabs.has(tabId) && scanResults.every((r) => r.summary.fieldCount === 0));
	if (needsAllFramesInjection) {
		if (hadInitialResponses) {
			allFramesInjectedTabs.add(tabId);
		}
		try {
			await chrome.scripting.executeScript({
				target: { tabId, allFrames: true },
				files: ["content.js"],
			});
			frameIds = await discoverFrameIds(tabId);
			const retryResults = (
				await Promise.all(frameIds.map((frameId) => scanSingleFrame(tabId, frameId)))
			).filter((s): s is SingleFrameScanResult => s !== null);
			if (retryResults.length > 0) {
				allFramesInjectedTabs.add(tabId);
				scanResults = retryResults;
			}
		} catch {
			// Permission not granted or restricted URL (chrome://, etc.) — keep existing scanResults.
		}
	} else if (unresponsiveFrameIds.length > 0) {
		// One or more frames responded with fields (e.g. top-frame search bar), while
		// discovered child frames did not respond to SCAN_FRAME. Inject content.js
		// individually per unresponsive frame so a stale or restricted sibling cannot
		// abort injection into valid ATS iframes, and prune rejected stale frame IDs.
		const injectionResults = await Promise.allSettled(
			unresponsiveFrameIds.map((frameId) =>
				chrome.scripting.executeScript({
					target: { tabId, frameIds: [frameId] },
					files: ["content.js"],
				}),
			),
		);
		const injectedFrameIds: number[] = [];
		const rejectedFrameIds: number[] = [];
		for (let i = 0; i < unresponsiveFrameIds.length; i++) {
			const frameId = unresponsiveFrameIds[i];
			const result = injectionResults[i];
			if (frameId === undefined || !result) continue;
			if (result.status === "fulfilled") {
				injectedFrameIds.push(frameId);
			} else if (frameId !== 0) {
				rejectedFrameIds.push(frameId);
			}
		}
		for (const staleFrameId of rejectedFrameIds) {
			try {
				await removeRegisteredFrame(tabId, staleFrameId);
			} catch {
				// Best-effort pruning of stale frame registry entries.
			}
		}
		if (injectedFrameIds.length > 0) {
			const retryResults = (
				await Promise.all(injectedFrameIds.map((frameId) => scanSingleFrame(tabId, frameId)))
			).filter((s): s is SingleFrameScanResult => s !== null);
			if (retryResults.length > 0) {
				const mergedByFrameId = new Map<number, SingleFrameScanResult>();
				for (const existing of scanResults) {
					mergedByFrameId.set(existing.summary.frameId, existing);
				}
				for (const retried of retryResults) {
					mergedByFrameId.set(retried.summary.frameId, retried);
				}
				scanResults = Array.from(mergedByFrameId.values());
			}
		}
	}

	const elected = electBestFrame(scanResults.map((r) => r.summary));
	if (elected) {
		const topFrameSummary = scanResults.find((r) => r.summary.frameId === 0)?.summary;
		const electedResult = scanResults.find((r) => r.summary.frameId === elected.frameId);
		const topFrameGate = topFrameSummary ? extractGateState(topFrameSummary) : EMPTY_GATE_STATE;
		const frameGate = electedResult
			? extractGateState(electedResult.summary)
			: extractGateState(elected);
		const topFrameMetadata = topFrameSummary ? extractTopFrameMetadata(topFrameSummary) : undefined;
		await setElectedFrame(tabId, elected, { topFrameGate, frameGate, topFrameMetadata });
		if (elected.frameId !== 0) {
			await syncTabGateStateToChildFrame(tabId, elected.frameId, topFrameGate);
		}
		broadcastElectedFrameToSidePanel({
			tabId,
			summary: elected,
			topFrameGate,
			canUndo: electedResult?.canUndo,
			undoableFieldCount: electedResult?.undoableFieldCount,
		});
		void updateTabAttentionBadge(tabId, getAttentionSummary(elected.fields).attentionCount);
		return {
			type: "SCAN_RESULT",
			tabId,
			summary: elected,
			topFrameGate,
			...(typeof electedResult?.canUndo === "boolean" ? { canUndo: electedResult.canUndo } : {}),
			...(typeof electedResult?.undoableFieldCount === "number"
				? { undoableFieldCount: electedResult.undoableFieldCount }
				: {}),
		};
	}

	void updateTabAttentionBadge(tabId, 0);
	const tab = await chrome.tabs.get(tabId).catch(() => null);
	return {
		type: "SCAN_RESULT",
		tabId,
		summary: {
			frameId: 0,
			url: tab?.url ?? "",
			atsPlatform: "custom",
			company: "",
			role: tab?.title ?? "",
			jobKey: "",
			jobDescription: "",
			fieldCount: 0,
			requiredCount: 0,
			hasFileInput: false,
			hasDocumentFileInput: false,
			hasAttachmentChip: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
			fields: [],
		},
	};
}

type ForwardableMessage =
	| FillFrameMessage
	| CancelFillMessage
	| UndoLastFillMessage
	| FocusFieldMessage
	| FillSingleFieldMessage
	| AttachGeneratedFileMessage
	| ReadFieldValueMessage
	| ConfirmFieldReviewMessage;

async function forwardToElectedFrame(message: ForwardableMessage): Promise<unknown> {
	const tabId = await resolveTargetTabId(message.tabId);
	if (tabId === null) {
		return { error: "No active tab found." };
	}
	const frameId =
		typeof message.frameId === "number" ? message.frameId : await getElectedFrameId(tabId);
	return chrome.tabs.sendMessage(tabId, { ...message, tabId, frameId }, { frameId });
}

async function handleGetResumeFile(message: GetResumeFileMessage): Promise<ResumeFileResponse> {
	const profile = await localStore.getProfile();
	const targetVariantId = message.variantId ?? profile.activeVariantId;
	const variant =
		profile.variants.find((v) => v.id === targetVariantId) ?? profile.variants[0] ?? null;

	const isCoverLetter = message.kind === "cover_letter";
	const targetBlobKey = isCoverLetter ? variant?.coverLetterBlobKey : variant?.blobKey;

	if (!variant || !targetBlobKey) {
		return {
			type: "RESUME_FILE_RESPONSE",
			found: false,
			fileName: "",
			mimeType: "application/pdf",
			base64Chunks: [],
		};
	}

	try {
		const payload = await blobVault.getFilePayload(targetBlobKey);
		if (!payload) {
			return {
				type: "RESUME_FILE_RESPONSE",
				found: false,
				fileName: variant.fileName,
				mimeType: variant.mimeType,
				base64Chunks: [],
				error: "Resume PDF blob not found in local vault.",
			};
		}
		return {
			type: "RESUME_FILE_RESPONSE",
			found: true,
			fileName: payload.fileName,
			mimeType: payload.mimeType,
			base64Chunks: payload.base64Chunks,
		};
	} catch (err) {
		return {
			type: "RESUME_FILE_RESPONSE",
			found: false,
			fileName: variant.fileName,
			mimeType: variant.mimeType,
			base64Chunks: [],
			error: err instanceof Error ? err.message : "Failed to read resume PDF.",
		};
	}
}

export async function handleAttachVaultResume(message: AttachVaultResumeMessage): Promise<unknown> {
	const profile = await localStore.getProfile();
	const targetVariantId = message.variantId ?? profile.activeVariantId;
	const variant =
		profile.variants.find((v) => v.id === targetVariantId) ?? profile.variants[0] ?? null;

	const isCoverLetter = message.kind === "cover_letter";
	const targetBlobKey = isCoverLetter ? variant?.coverLetterBlobKey : variant?.blobKey;

	if (!variant || !targetBlobKey) {
		return {
			ok: false,
			error: isCoverLetter
				? "Active cover letter file not found in local vault."
				: "Active resume file not found in local vault.",
		};
	}

	try {
		const payload = await blobVault.getFilePayload(targetBlobKey);
		if (!payload || !payload.base64Chunks.length) {
			return {
				ok: false,
				error: isCoverLetter
					? "Cover letter PDF blob not found in local vault."
					: "Resume PDF blob not found in local vault.",
			};
		}

		const fileName =
			payload.fileName ||
			message.fileName ||
			(isCoverLetter ? variant.coverLetterFileName : variant.fileName) ||
			(isCoverLetter ? "cover-letter.pdf" : "resume.pdf");
		const mimeType =
			payload.mimeType ||
			(isCoverLetter ? "application/pdf" : variant.mimeType) ||
			"application/pdf";

		const attachMessage: AttachGeneratedFileMessage = {
			type: "ATTACH_GENERATED_FILE",
			...(typeof message.tabId === "number" ? { tabId: message.tabId } : {}),
			...(typeof message.frameId === "number" ? { frameId: message.frameId } : {}),
			...(message.fieldId ? { fieldId: message.fieldId } : {}),
			...(message.selector ? { selector: message.selector } : {}),
			targetKind: message.kind,
			fileName,
			mimeType,
			base64Chunks: payload.base64Chunks,
		};

		return forwardToElectedFrame(attachMessage);
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : "Failed to read resume PDF.",
		};
	}
}

async function handleSaveDictionaryEntry(
	message: SaveDictionaryEntryMessage,
): Promise<{ ok: boolean; entry?: DictionaryEntry }> {
	if (!message.label.trim() || !message.answerValue.trim()) {
		return { ok: false };
	}

	const store = await localStore.getDictionary();
	const result = upsertDictionaryEntry(store.entries, {
		label: message.label,
		answerValue: message.answerValue,
		fieldType: message.fieldType,
		keywords: message.keywords,
	});
	if (result.action === "skipped" || !result.entry) {
		return { ok: false };
	}

	await localStore.setDictionary({ ...store, entries: result.entries });
	return { ok: true, entry: result.entry };
}

export interface SaveDictionaryBatchResult {
	ok: boolean;
	createdCount: number;
	updatedCount: number;
	savedCount: number;
	undoItems: DictionaryBatchUndoItem[];
}

export async function handleSaveDictionaryBatch(
	message: SaveDictionaryBatchMessage,
	sender?: chrome.runtime.MessageSender,
): Promise<SaveDictionaryBatchResult> {
	if (message.items.length === 0) {
		return { ok: true, createdCount: 0, updatedCount: 0, savedCount: 0, undoItems: [] };
	}

	const store = await localStore.getDictionary();
	const result = upsertDictionaryBatch(store.entries, message.items, {
		overwriteExisting: message.overwriteExisting === true,
		skipUnchanged: true,
	});

	if (result.savedCount > 0) {
		await localStore.setDictionary({ ...store, entries: result.entries });
		if (
			result.undoItems.length > 0 &&
			typeof chrome !== "undefined" &&
			chrome.storage?.session?.set
		) {
			const undoRecord: LastAutoSaveUndoRecord = {
				undoItems: result.undoItems,
				savedCount: result.savedCount,
				savedAt: Date.now(),
				...(typeof sender?.tab?.id === "number" ? { tabId: sender.tab.id } : {}),
			};
			await chrome.storage.session.set({ [LAST_AUTO_SAVE_UNDO_KEY]: undoRecord });
		}
	}

	return {
		ok: true,
		createdCount: result.createdCount,
		updatedCount: result.updatedCount,
		savedCount: result.savedCount,
		undoItems: result.undoItems,
	};
}

export async function handleUndoDictionaryBatch(
	_message: UndoDictionaryBatchMessage,
	sender?: chrome.runtime.MessageSender,
): Promise<{ ok: boolean; revertedCount: number }> {
	if (typeof chrome === "undefined" || !chrome.storage?.session?.get) {
		return { ok: false, revertedCount: 0 };
	}

	const sessionResult = await chrome.storage.session.get(LAST_AUTO_SAVE_UNDO_KEY);
	const undoRecord = sessionResult?.[LAST_AUTO_SAVE_UNDO_KEY] as
		| Partial<LastAutoSaveUndoRecord>
		| undefined;
	const recordedUndoItems = Array.isArray(undoRecord?.undoItems) ? undoRecord.undoItems : [];
	if (recordedUndoItems.length === 0) {
		return { ok: false, revertedCount: 0 };
	}

	if (isContentScriptSender(sender)) {
		const senderTabId = sender?.tab?.id;
		if (
			typeof senderTabId !== "number" ||
			typeof undoRecord?.tabId !== "number" ||
			undoRecord.tabId !== senderTabId
		) {
			return { ok: false, revertedCount: 0 };
		}
	}

	const store = await localStore.getDictionary();
	const createdIdsToRemove = new Set<string>();
	const restoredById = new Map<string, DictionaryEntry>();

	for (const undo of recordedUndoItems) {
		if (undo.action === "created") {
			createdIdsToRemove.add(undo.entryId);
		} else if (undo.action === "updated" && undo.previousEntry) {
			restoredById.set(undo.entryId, undo.previousEntry);
		}
	}

	let revertedCount = 0;
	const nextEntries: DictionaryEntry[] = [];
	for (const entry of store.entries) {
		if (createdIdsToRemove.has(entry.id)) {
			revertedCount += 1;
			continue;
		}
		const prev = restoredById.get(entry.id);
		if (prev) {
			nextEntries.push(prev);
			revertedCount += 1;
			continue;
		}
		nextEntries.push(entry);
	}

	if (revertedCount > 0) {
		await localStore.setDictionary({
			...store,
			entries: nextEntries,
		});
	}

	if (chrome.storage.session.remove) {
		await chrome.storage.session.remove(LAST_AUTO_SAVE_UNDO_KEY);
	}

	return { ok: true, revertedCount };
}

export async function handleIncrementDictionaryUsage(
	entryIds?: readonly string[],
): Promise<{ ok: boolean; incrementedCount: number }> {
	if (!entryIds || entryIds.length === 0) {
		return { ok: true, incrementedCount: 0 };
	}

	const uniqueIds = new Set(entryIds.filter((id) => id.length > 0));
	if (uniqueIds.size === 0) {
		return { ok: true, incrementedCount: 0 };
	}

	const store = await localStore.getDictionary();
	let incrementedCount = 0;
	const nextEntries = store.entries.map((entry) => {
		if (!uniqueIds.has(entry.id)) return entry;
		incrementedCount += 1;
		return {
			...entry,
			usageCount: (entry.usageCount ?? 0) + 1,
		};
	});

	if (incrementedCount > 0) {
		await localStore.setDictionary({
			...store,
			entries: nextEntries,
		});
	}

	return { ok: true, incrementedCount };
}

const PROTECTED_FROM_BOOKMARK_DOWNGRADE = new Set<ApplicationHistoryEntry["status"]>([
	"filled",
	"submitted",
	"interview",
	"offer",
	"rejected",
]);

const POST_SUBMIT_STATUSES = new Set<ApplicationHistoryEntry["status"]>([
	"submitted",
	"interview",
	"offer",
	"rejected",
]);

async function reconcileSubmittedQueueItem(
	tabId: number | undefined,
	matchUrl: string | undefined,
	matchJobKey?: string,
): Promise<void> {
	if (typeof tabId !== "number" && !matchUrl && !matchJobKey) {
		return;
	}
	try {
		await queueOrchestrator.markItemSubmitted(tabId ?? "", matchUrl, matchJobKey);
	} catch {
		// Best-effort queue reconciliation should not block saving application history or status responses.
	}
}

interface ApplicationMessageSenderContext {
	isFromContentScript?: boolean;
	senderTabUrl?: string;
	senderFrameUrl?: string;
}

function matchesContentScriptSenderUrl(
	messageUrl: string,
	senderContext?: ApplicationMessageSenderContext,
): boolean {
	if (!isSafeHttpUrl(messageUrl)) {
		return false;
	}
	const candidates = [senderContext?.senderTabUrl, senderContext?.senderFrameUrl].filter(
		(candidate): candidate is string =>
			typeof candidate === "string" && candidate.trim().length > 0 && isSafeHttpUrl(candidate),
	);
	if (candidates.length === 0) {
		return false;
	}
	const messageCanonical = normalizeCanonicalUrl(messageUrl);
	return candidates.some((candidate) => {
		const candidateCanonical = normalizeCanonicalUrl(candidate);
		return (
			(Boolean(messageCanonical) && messageCanonical === candidateCanonical) ||
			isSameApplicationUrl(messageUrl, candidate)
		);
	});
}

export async function handleLogApplication(
	message: LogApplicationMessage,
	senderTabId?: number,
	senderContext?: ApplicationMessageSenderContext,
): Promise<{ ok: boolean; entry?: ApplicationHistoryEntry; error?: string }> {
	if (!isSafeHttpUrl(message.url)) {
		return { ok: false, error: "Invalid application URL." };
	}

	const isFromContentScript = Boolean(senderContext?.isFromContentScript);
	if (isFromContentScript && !matchesContentScriptSenderUrl(message.url, senderContext)) {
		return { ok: false, error: "Application URL does not match sender tab." };
	}

	const history = await localStore.getHistory();
	const canonicalUrl = normalizeCanonicalUrl(message.url);
	const extracted = extractJobKey(message.url);
	const jobKey = message.jobKey || extracted.jobKey;
	const atsPlatform =
		message.atsPlatform !== "custom" ? message.atsPlatform : extracted.atsPlatform;
	const roleFingerprint = buildRoleFingerprint(message.company, message.role);
	const now = new Date().toISOString();
	const targetTabId = isFromContentScript ? senderTabId : (message.tabId ?? senderTabId);

	const incomingJobDescription = (message.jobDescription ?? "")
		.trim()
		.slice(0, MAX_JOB_DESCRIPTION_CHARS);
	const incomingMatchScore =
		typeof message.matchScore === "number" && Number.isFinite(message.matchScore)
			? Math.max(0, Math.min(100, Math.round(message.matchScore)))
			: null;
	const incomingStatus = message.status ?? "saved";

	const dup = findDuplicateApplication(
		{
			url: message.url,
			company: message.company,
			role: message.role,
		},
		history.entries,
	);

	if (dup.matchType === "exact" && dup.matchedEntry) {
		const idx = history.entries.findIndex((e) => e.id === dup.matchedEntry?.id);
		if (idx >= 0) {
			const existing = history.entries[idx];
			if (existing) {
				const shouldPreserveExisting =
					(POST_SUBMIT_STATUSES.has(existing.status) &&
						(incomingStatus === "saved" ||
							incomingStatus === "filled" ||
							incomingStatus === "submitted" ||
							incomingStatus === "archived")) ||
					(PROTECTED_FROM_BOOKMARK_DOWNGRADE.has(existing.status) &&
						(incomingStatus === "saved" || incomingStatus === "archived")) ||
					(incomingStatus === "archived" && existing.status !== "archived");
				const nextStatus = shouldPreserveExisting ? existing.status : incomingStatus;
				const updated: ApplicationHistoryEntry = {
					...existing,
					company: message.company || existing.company,
					role: message.role || existing.role,
					resumeVariantId: message.resumeVariantId ?? existing.resumeVariantId,
					status: nextStatus,
					jobDescription: incomingJobDescription || existing.jobDescription,
					matchScore: incomingMatchScore !== null ? incomingMatchScore : existing.matchScore,
					updatedAt: now,
				};
				history.entries[idx] = updated;
				await localStore.setHistory(history);
				if (updated.status === "submitted") {
					await reconcileSubmittedQueueItem(
						targetTabId,
						updated.rawUrl || updated.canonicalUrl || message.url,
						isFromContentScript ? extracted.jobKey || undefined : updated.jobKey || jobKey,
					);
				}
				return { ok: true, entry: updated };
			}
		}
	}

	const entry: ApplicationHistoryEntry = {
		id: crypto.randomUUID(),
		canonicalUrl,
		rawUrl: message.url,
		jobKey,
		roleFingerprint,
		company: message.company,
		role: message.role,
		atsPlatform,
		resumeVariantId: message.resumeVariantId,
		status: incomingStatus,
		createdAt: now,
		updatedAt: now,
		notes: "",
		jobDescription: incomingJobDescription,
		matchScore: incomingMatchScore,
	};

	history.entries.unshift(entry);
	await localStore.setHistory(history);
	if (entry.status === "submitted") {
		await reconcileSubmittedQueueItem(
			targetTabId,
			entry.rawUrl || entry.canonicalUrl || message.url,
			isFromContentScript ? extracted.jobKey || undefined : entry.jobKey || jobKey,
		);
	}
	return { ok: true, entry };
}

export async function handleUpdateApplicationStatus(
	message: UpdateApplicationStatusMessage,
	senderTabId?: number,
	senderContext?: ApplicationMessageSenderContext,
): Promise<{ ok: boolean; entry?: ApplicationHistoryEntry; error?: string }> {
	const isFromContentScript = Boolean(senderContext?.isFromContentScript);

	if (message.url !== undefined && !isSafeHttpUrl(message.url)) {
		return { ok: false, error: "Invalid application URL." };
	}

	if (isFromContentScript) {
		if (message.entryId !== undefined) {
			return { ok: false, error: "Content scripts cannot target application entries by entryId." };
		}
		if (message.status !== "submitted") {
			return { ok: false, error: "Content scripts can only mark applications as submitted." };
		}
		if (!message.url) {
			return { ok: false, error: "Invalid application URL." };
		}
		if (!matchesContentScriptSenderUrl(message.url, senderContext)) {
			return { ok: false, error: "Application URL does not match sender tab." };
		}
	}

	const history = await localStore.getHistory();
	const now = new Date().toISOString();
	const targetTabId = isFromContentScript ? senderTabId : (message.tabId ?? senderTabId);

	let idx = -1;
	if (!isFromContentScript && message.entryId) {
		idx = history.entries.findIndex((e) => e.id === message.entryId);
	} else if (message.url) {
		const canonical = normalizeCanonicalUrl(message.url);
		const { jobKey } = extractJobKey(message.url);
		idx = history.entries.findIndex(
			(e) => (jobKey && e.jobKey === jobKey) || (canonical && e.canonicalUrl === canonical),
		);
	}

	if (idx < 0) {
		if (message.status === "submitted" && (typeof targetTabId === "number" || message.url)) {
			const matchJobKey = message.url ? extractJobKey(message.url).jobKey : undefined;
			await reconcileSubmittedQueueItem(targetTabId, message.url, matchJobKey);
		}
		return { ok: false, error: "No matching application entry found." };
	}

	const existing = history.entries[idx];
	if (!existing) {
		return { ok: false, error: "No matching application entry found." };
	}

	const updated: ApplicationHistoryEntry = {
		...existing,
		status: message.status,
		notes: !isFromContentScript && message.notes !== undefined ? message.notes : existing.notes,
		updatedAt: now,
	};
	history.entries[idx] = updated;
	await localStore.setHistory(history);
	if (updated.status === "submitted") {
		const matchJobKey =
			updated.jobKey || (message.url ? extractJobKey(message.url).jobKey : undefined);
		await reconcileSubmittedQueueItem(
			targetTabId,
			updated.rawUrl || updated.canonicalUrl || message.url,
			matchJobKey,
		);
	}
	return { ok: true, entry: updated };
}

function normalizeEndpointForComparison(raw: string | undefined): string {
	const trimmed = (raw ?? "").trim().replace(/\/+$/u, "");
	if (!trimmed) return "";
	const normalizedPath = trimmed.endsWith("/v1") ? `${trimmed}/chat/completions` : trimmed;
	try {
		const parsed = new URL(normalizedPath);
		parsed.pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
		return parsed.toString().replace(/\/+$/u, "");
	} catch {
		return normalizedPath;
	}
}

export async function handleTestAiConnection(message: TestAiConnectionMessage): Promise<{
	ok: boolean;
	message?: string;
	error?: string;
	code?: string;
	status?: number;
	models?: string[];
}> {
	const stored = await localStore.getSettings();
	const provider = message.provider ?? stored.aiProvider;
	const hasEndpointOverride =
		message.endpoint !== undefined &&
		provider !== "none" &&
		normalizeEndpointForComparison(message.endpoint) !==
			normalizeEndpointForComparison(stored.endpoints[provider]);
	const effectiveApiKeys =
		provider !== "none"
			? message.apiKey !== undefined
				? { ...stored.apiKeys, [provider]: message.apiKey }
				: hasEndpointOverride
					? { ...stored.apiKeys, [provider]: "" }
					: stored.apiKeys
			: stored.apiKeys;
	const effectiveSettings: ExtensionSettings = {
		...stored,
		aiProvider: provider,
		apiKeys: effectiveApiKeys,
		endpoints:
			message.endpoint !== undefined && provider !== "none"
				? { ...stored.endpoints, [provider]: message.endpoint }
				: stored.endpoints,
		models:
			message.model !== undefined && provider !== "none"
				? { ...stored.models, [provider]: message.model }
				: stored.models,
	};

	const modelsResult = await fetchAvailableModels(effectiveSettings);
	if (modelsResult.ok) {
		return {
			ok: true,
			message: `${modelsResult.message ?? "Connected"} (${modelsResult.latencyMs}ms)`,
			models: modelsResult.models,
		};
	}

	// Fallback to testConnection only if /models endpoint isn't supported on a custom endpoint (e.g. 404).
	if (provider === "openai-compat" && modelsResult.status === 404) {
		const result = await testConnection(effectiveSettings);
		return {
			ok: result.ok,
			message: result.ok ? `${result.message} (${result.latencyMs}ms)` : undefined,
			error: result.ok ? undefined : result.message,
			code: result.errorCode,
			models: [],
		};
	}

	return {
		ok: false,
		error: modelsResult.error ?? "Connection test failed.",
		code: modelsResult.code,
		status: modelsResult.status,
		models: [],
	};
}

async function handleParseResumeAi(message: ParseResumeAiMessage): Promise<{
	ok: boolean;
	data?: unknown;
	error?: string;
	code?: string;
}> {
	try {
		const settings = await localStore.getSettings();
		const messages = buildResumeParseMessages(message.rawText);
		const data = await structuredCompletion(settings, messages, ParsedResumeOutputSchema);
		return { ok: true, data };
	} catch (err) {
		if (err instanceof AiProviderError) {
			return { ok: false, error: err.message, code: err.code };
		}
		return {
			ok: false,
			error: err instanceof Error ? err.message : "AI resume parsing failed.",
		};
	}
}

export async function handleAskAiDraft(message: AskAiDraftMessage): Promise<{
	ok: boolean;
	fieldId: string;
	text?: string;
	truncated?: boolean;
	originalLength?: number;
	maxLength?: number;
	error?: string;
	code?: string;
}> {
	try {
		const [settings, profile] = await Promise.all([
			localStore.getSettings(),
			localStore.getProfile(),
		]);
		const activeVariant =
			profile.variants.find((v) => v.id === profile.activeVariantId) ?? profile.variants[0] ?? null;
		const jobContext = [message.company, message.jobTitle, message.jobDescriptionSnippet]
			.filter(Boolean)
			.join(" — ");
		const messages = buildFieldDraftMessages({
			fieldLabel: message.label,
			maxLength: message.maxLength ?? undefined,
			jobDescription: jobContext || undefined,
			variant: activeVariant,
			profile,
		});
		const rawText = await chatCompletion(settings, messages);
		const maxLength =
			typeof message.maxLength === "number" && message.maxLength > 0 ? message.maxLength : null;
		const truncated = maxLength !== null && rawText.length > maxLength;
		const text = truncated ? rawText.slice(0, maxLength) : rawText;
		return {
			ok: true,
			fieldId: message.fieldId,
			text,
			truncated,
			...(truncated ? { originalLength: rawText.length, maxLength } : {}),
		};
	} catch (err) {
		if (err instanceof AiProviderError) {
			return { ok: false, fieldId: message.fieldId, error: err.message, code: err.code };
		}
		return {
			ok: false,
			fieldId: message.fieldId,
			error: err instanceof Error ? err.message : "AI draft failed.",
		};
	}
}

export async function handleAskAiCoverLetter(message: AskAiCoverLetterMessage): Promise<{
	ok: boolean;
	text?: string;
	error?: string;
	code?: string;
}> {
	try {
		const [settings, profile] = await Promise.all([
			localStore.getSettings(),
			localStore.getProfile(),
		]);
		const targetVariantId = message.variantId ?? profile.activeVariantId;
		const activeVariant =
			profile.variants.find((v) => v.id === targetVariantId) ?? profile.variants[0] ?? null;
		const messages = buildCoverLetterMessages({
			company: message.company,
			role: message.role,
			jobDescription: message.jobDescription,
			tone: message.tone,
			variant: activeVariant,
			profile,
		});
		const rawText = await chatCompletion(settings, messages, {
			maxTokens: message.tone === "concise" ? 550 : 850,
		});
		const text = rawText.trim();
		if (!text) {
			return { ok: false, error: "AI returned an empty cover letter draft." };
		}
		return { ok: true, text };
	} catch (err) {
		if (err instanceof AiProviderError) {
			return { ok: false, error: err.message, code: err.code };
		}
		return {
			ok: false,
			error: err instanceof Error ? err.message : "AI cover letter generation failed.",
		};
	}
}

export const AGGREGATOR_REFRESH_ALARM_NAME = "pipoapply-aggregator-refresh";

export async function syncAggregatorAlarm(): Promise<void> {
	if (typeof chrome === "undefined" || !chrome.alarms) return;
	const config = await localStore.getAggregatorConfig();
	if (config.autoRefreshEnabled) {
		const periodInMinutes = Math.max(360, config.autoRefreshHours * 60);
		const existing =
			typeof chrome.alarms.get === "function"
				? await chrome.alarms.get(AGGREGATOR_REFRESH_ALARM_NAME)
				: undefined;
		if (existing?.periodInMinutes === periodInMinutes) {
			return;
		}
		await chrome.alarms.create(AGGREGATOR_REFRESH_ALARM_NAME, {
			periodInMinutes,
		});
	} else {
		await chrome.alarms.clear(AGGREGATOR_REFRESH_ALARM_NAME);
	}
}

export async function handleAggregatorRefresh(force = false) {
	const [config, cache, profile] = await Promise.all([
		localStore.getAggregatorConfig(),
		localStore.getAggregatorCache(),
		localStore.getProfile(),
	]);
	const activeVariant =
		profile.variants.find((v) => v.id === profile.activeVariantId) ?? profile.variants[0] ?? null;
	const resumeVariant = activeVariant
		? {
				rawText: activeVariant.rawText,
				skills: activeVariant.skills,
				summary: activeVariant.summary,
			}
		: null;
	const result = await runAggregatorRefresh({
		config,
		cache,
		resumeVariant,
		force,
	});
	await localStore.setAggregatorCache(result.cache);
	await syncAggregatorAlarm();
	return {
		ok: true,
		jobCount: result.cache.jobs.length,
		fetchedSources: result.fetchedSources,
		skippedSources: result.skippedSources,
		errors: result.errors,
		updatedAt: result.cache.updatedAt,
	};
}

export async function handleAggregatorRescore(force = false) {
	const [cache, profile] = await Promise.all([
		localStore.getAggregatorCache(),
		localStore.getProfile(),
	]);
	const activeVariant =
		profile.variants.find((v) => v.id === profile.activeVariantId) ?? profile.variants[0] ?? null;
	const resumeVariant = activeVariant
		? {
				rawText: activeVariant.rawText,
				skills: activeVariant.skills,
				summary: activeVariant.summary,
			}
		: null;
	const result = rescoreCachedJobs(cache, resumeVariant, { force });
	if (result.rescored) {
		await localStore.setAggregatorCache(result.cache);
	}
	return {
		ok: true,
		rescored: result.rescored,
		rescoredCount: result.rescoredCount,
		jobCount: result.cache.jobs.length,
		scoredResumeHash: result.cache.scoredResumeHash,
	};
}

async function handleAggregatorRefreshAlarm(): Promise<void> {
	const config = await localStore.getAggregatorConfig();
	if (!config.autoRefreshEnabled) {
		await syncAggregatorAlarm();
		return;
	}
	await handleAggregatorRefresh(false);
}

if (typeof chrome !== "undefined") {
	chrome.storage?.onChanged?.addListener((changes, areaName) => {
		if (areaName !== "local") return;
		if (STORAGE_KEYS.aggregatorConfig in changes) {
			void syncAggregatorAlarm();
		}
		if (STORAGE_KEYS.profile in changes) {
			void handleAggregatorRescore(false).catch(() => {
				// Ignore background rescore errors during storage churn.
			});
		}
	});

	chrome.alarms?.onAlarm?.addListener((alarm) => {
		if (alarm.name === QUEUE_ALARM_NAME || alarm.name === QUEUE_TIMEOUT_ALARM_NAME) {
			void queueOrchestrator.handleAlarm(alarm.name);
		} else if (alarm.name === AGGREGATOR_REFRESH_ALARM_NAME) {
			void handleAggregatorRefreshAlarm();
		}
	});
}

function getPortsForWindow(windowId?: number): chrome.runtime.Port[] {
	if (typeof windowId === "number") {
		const matching: chrome.runtime.Port[] = [];
		for (const [port, portWindowId] of openSidePanelPorts.entries()) {
			if (portWindowId === windowId) {
				matching.push(port);
			}
		}
		return matching;
	}
	return Array.from(openSidePanelPorts.keys());
}

async function notifyFillCommandError(
	message: string,
	target?: { id?: number; windowId?: number },
): Promise<void> {
	const ports = getPortsForWindow(target?.windowId);
	for (const port of ports) {
		try {
			port.postMessage({ type: "COMMAND_ERROR", message });
		} catch {
			openSidePanelPorts.delete(port);
		}
	}

	if (typeof target?.id === "number" && typeof chrome.tabs?.sendMessage === "function") {
		try {
			await chrome.tabs.sendMessage(target.id, {
				type: "SHOW_STATUS_NOTICE",
				message,
				durationMs: 4500,
			});
		} catch {
			// Restricted or non-injectable pages cannot receive content script notices.
		}
	}
}

function isUnauthorizedRuntimeSender(sender?: chrome.runtime.MessageSender): boolean {
	const runtimeId =
		typeof chrome !== "undefined" && typeof chrome.runtime?.id === "string"
			? chrome.runtime.id
			: "";
	return Boolean(runtimeId) && sender?.id !== runtimeId;
}

export function isContentScriptSender(sender?: chrome.runtime.MessageSender): boolean {
	const extensionOrigin =
		typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function"
			? chrome.runtime.getURL("")
			: "";
	const isExtensionPage =
		Boolean(extensionOrigin) &&
		typeof sender?.url === "string" &&
		sender.url.startsWith(extensionOrigin);
	return Boolean(sender?.tab) && !isExtensionPage;
}

export function handleSidePanelPortConnect(port: chrome.runtime.Port): void {
	if (port.name !== SIDEPANEL_PORT_NAME) return;
	if (isUnauthorizedRuntimeSender(port.sender) || isContentScriptSender(port.sender)) {
		port.disconnect?.();
		return;
	}
	openSidePanelPorts.set(port, null);
	port.onMessage?.addListener((msg: unknown) => {
		if (
			msg &&
			typeof msg === "object" &&
			(msg as { type?: unknown }).type === "REGISTER_SIDEPANEL" &&
			typeof (msg as { windowId?: unknown }).windowId === "number"
		) {
			openSidePanelPorts.set(port, (msg as { windowId: number }).windowId);
		}
	});
	port.onDisconnect?.addListener(() => {
		openSidePanelPorts.delete(port);
	});
}

if (typeof chrome !== "undefined") {
	chrome.runtime?.onConnect?.addListener(handleSidePanelPortConnect);
}

export async function handleFillPageCommand(tab?: chrome.tabs.Tab): Promise<{
	ok: boolean;
	blocked?: boolean;
	notice?: string;
}> {
	const tabId = await resolveTargetTabId(tab?.id);
	if (tabId === null) {
		const notice = "No active tab available to autofill.";
		await notifyFillCommandError(notice, tab);
		return { ok: false, notice };
	}

	const targetTab = { id: tabId, windowId: tab?.windowId };
	if (typeof tab?.url === "string" && tab.url.length > 0 && !isSafeHttpUrl(tab.url)) {
		const notice = "PipoApply cannot autofill this page. Open a supported web page and try again.";
		await notifyFillCommandError(notice, targetTab);
		return { ok: false, notice };
	}

	const profile = await localStore.getProfile();
	const readiness = evaluateFillReadiness({ profile });
	if (!readiness.canFillProfile) {
		const notice = readiness.profileBlockedReason ?? PROFILE_INCOMPLETE_NOTICE;
		const blockedMsg: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			tabId,
			frameId: 0,
			filledCount: 0,
			totalCount: 0,
			missingFields: [],
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
			canUndo: false,
			undoableFieldCount: 0,
			error: notice,
		};
		if (typeof chrome !== "undefined" && typeof chrome.runtime?.sendMessage === "function") {
			void chrome.runtime.sendMessage(blockedMsg).catch(() => {
				// Ignore when side panel is closed.
			});
		}
		return { ok: false, blocked: true, notice };
	}

	const emitGateBlockedIfActive = (
		record: ElectedFrameRecord | undefined,
	): { ok: false; blocked: true; notice: string } | null => {
		if (!record || (!record.hasCaptcha && !record.hasLoginWall)) {
			return null;
		}
		const notice =
			record.hasLoginWall && !record.hasCaptcha
				? "Autofill blocked: sign-in required on this page."
				: "Autofill blocked: CAPTCHA or security check detected on this page.";
		const blockedMsg: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			tabId,
			frameId: record.frameId,
			filledCount: 0,
			totalCount: 0,
			missingFields: [],
			outcomes: [],
			truncatedFields: [],
			completionStatus: "blocked_captcha",
			cancelled: false,
			hasCaptcha: record.hasCaptcha,
			hasLoginWall: record.hasLoginWall,
			blockedByGate: true,
			canUndo: false,
			undoableFieldCount: 0,
		};
		if (typeof chrome !== "undefined" && typeof chrome.runtime?.sendMessage === "function") {
			void chrome.runtime.sendMessage(blockedMsg).catch(() => {
				// Ignore when side panel is closed.
			});
		}
		return { ok: false, blocked: true, notice };
	};

	let electedMap = await getElectedFramesMap();
	const currentElected = electedMap[String(tabId)];
	const shouldRescanForLateChild =
		currentElected !== undefined &&
		currentElected.frameId === 0 &&
		currentElected.fieldCount === 0 &&
		!currentElected.hasCaptcha &&
		!currentElected.hasLoginWall;
	if (!(String(tabId) in electedMap) || shouldRescanForLateChild) {
		await handleScanTab({ type: "SCAN_FRAME", tabId });
		electedMap = await getElectedFramesMap();
	}

	const blockedBeforeFill = emitGateBlockedIfActive(electedMap[String(tabId)]);
	if (blockedBeforeFill) {
		return blockedBeforeFill;
	}

	const effectiveUrl =
		tab?.url || (await getLastKnownTabUrl(tabId)) || electedMap[String(tabId)]?.url;
	const effectiveCategories = await resolveEffectiveCategoriesForTab(tabId, effectiveUrl);
	if (!hasAnyActiveCategory(effectiveCategories)) {
		await notifyFillCommandError(ZERO_CATEGORIES_ACTIVE_NOTICE, targetTab);
		return { ok: false, blocked: true, notice: ZERO_CATEGORIES_ACTIVE_NOTICE };
	}

	const fillMessage: FillFrameMessage = {
		type: "FILL_FRAME",
		tabId,
		variantId: profile.activeVariantId ?? null,
		overwriteExisting: false,
		replaceDocuments: false,
		enabledCategories: effectiveCategories,
	};

	const surfaceResponseError = async (response: unknown): Promise<string | null> => {
		if (
			response &&
			typeof response === "object" &&
			typeof (response as { error?: unknown }).error === "string" &&
			(response as { error: string }).error.trim().length > 0
		) {
			const errorText = (response as { error: string }).error;
			await notifyFillCommandError(errorText, targetTab);
			return errorText;
		}
		return null;
	};

	try {
		const response = await forwardToElectedFrame(fillMessage);
		const responseError = await surfaceResponseError(response);
		if (responseError) {
			return { ok: false, notice: responseError };
		}
		return { ok: true };
	} catch (firstErr) {
		// Recover from stale/dead frame targets: clear stale election, re-scan once, and retry once.
		const staleFrameId = await getElectedFrameId(tabId);
		await clearElectedFrame(tabId);
		await removeRegisteredFrame(tabId, staleFrameId);
		await handleScanTab({ type: "SCAN_FRAME", tabId });
		const refreshedMap = await getElectedFramesMap();
		if (String(tabId) in refreshedMap) {
			const blockedAfterRescan = emitGateBlockedIfActive(refreshedMap[String(tabId)]);
			if (blockedAfterRescan) {
				return blockedAfterRescan;
			}
			try {
				const retryResponse = await forwardToElectedFrame(fillMessage);
				const retryError = await surfaceResponseError(retryResponse);
				if (retryError) {
					return { ok: false, notice: retryError };
				}
				return { ok: true };
			} catch (retryErr) {
				const errMsg =
					retryErr instanceof Error && retryErr.message
						? retryErr.message
						: "Could not autofill this page. Open a supported job application form and try again.";
				await notifyFillCommandError(errMsg, targetTab);
				return { ok: false, notice: errMsg };
			}
		}

		const fallbackMsg =
			firstErr instanceof Error && firstErr.message
				? `Could not autofill this page: ${firstErr.message}`
				: "Could not autofill this page. No fillable form was detected or access is restricted.";
		await notifyFillCommandError(fallbackMsg, targetTab);
		return { ok: false, notice: fallbackMsg };
	}
}

export function handleToggleSidePanelCommand(tab?: chrome.tabs.Tab): void {
	const targetWindowId = typeof tab?.windowId === "number" ? tab.windowId : undefined;
	const matchingPorts = getPortsForWindow(targetWindowId);
	if (matchingPorts.length > 0) {
		for (const port of matchingPorts) {
			try {
				port.postMessage({ type: "CLOSE_SIDEPANEL" });
			} catch {
				openSidePanelPorts.delete(port);
			}
		}
		return;
	}

	// Preserve synchronous user gesture for chrome.sidePanel.open
	if (typeof tab?.windowId === "number") {
		void chrome.sidePanel?.open({ windowId: tab.windowId }).catch(() => {
			// Ignore if sidePanel API is unavailable.
		});
	} else if (typeof tab?.id === "number") {
		void chrome.sidePanel?.open({ tabId: tab.id }).catch(() => {
			// Ignore if sidePanel API is unavailable.
		});
	} else {
		void chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([activeTab]) => {
			if (typeof activeTab?.windowId === "number") {
				void chrome.sidePanel?.open({ windowId: activeTab.windowId }).catch(() => {});
			}
		});
	}
}

if (typeof chrome !== "undefined") {
	chrome.commands?.onCommand?.addListener((command, tab) => {
		if (command === "fill-page") {
			void handleFillPageCommand(tab).catch((err) => {
				const msg =
					err instanceof Error && err.message
						? err.message
						: "Could not autofill this page. Open a supported job application form and try again.";
				void notifyFillCommandError(msg, tab);
			});
			return;
		}

		if (command === "toggle-sidepanel") {
			handleToggleSidePanelCommand(tab);
		}
	});
}

export const CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES: ReadonlySet<PipoMessage["type"]> = new Set([
	"SCAN_RESULT",
	"FILL_PROGRESS",
	"FILL_COMPLETE",
	"OPEN_DASHBOARD",
	"GET_RESUME_FILE",
	"SAVE_DICTIONARY_BATCH",
	"UNDO_DICTIONARY_BATCH",
	"LOG_APPLICATION",
	"UPDATE_APPLICATION_STATUS",
	"ASK_AI_DRAFT",
	"GET_TAB_CATEGORY_OVERRIDES",
]);

export const EXTENSION_ONLY_MESSAGE_TYPES: ReadonlySet<PipoMessage["type"]> = new Set([
	// Frame control
	"SCAN_FRAME",
	"FILL_FRAME",
	"CANCEL_FILL",
	"UNDO_LAST_FILL",
	"FOCUS_FIELD",
	"FILL_SINGLE_FIELD",
	"ATTACH_GENERATED_FILE",
	"ATTACH_VAULT_RESUME",
	"READ_FIELD_VALUE",
	"CONFIRM_FIELD_REVIEW",
	"SET_TAB_CATEGORY_OVERRIDES",
	// AI and parsing
	"TEST_AI_CONNECTION",
	"PARSE_RESUME_AI",
	"ASK_AI_COVER_LETTER",
	// Queue orchestration
	"QUEUE_ADD_URLS",
	"QUEUE_START",
	"QUEUE_PAUSE",
	"QUEUE_RESUME",
	"QUEUE_CLEAR",
	"QUEUE_REMOVE_ITEM",
	"QUEUE_RETRY_ITEM",
	"QUEUE_SKIP_ITEM",
	"QUEUE_MARK_SUBMITTED",
	"QUEUE_OPEN_ITEM_TAB",
	"QUEUE_GET_STATE",
	// Dynamic scripting
	"REGISTER_CUSTOM_ORIGIN_SCRIPT",
	"UNREGISTER_CUSTOM_ORIGIN_SCRIPT",
	// Aggregator and dictionary
	"AGGREGATOR_REFRESH",
	"AGGREGATOR_RESCORE",
	"SAVE_DICTIONARY_ENTRY",
]);

async function checkQueuePreflightGate(): Promise<
	| { ok: true }
	| {
			ok: false;
			blocked: true;
			blocker: QueuePreflightBlockerKind | null;
			error: string;
			state: QueueState;
	  }
> {
	const [profile, settings] = await Promise.all([
		localStore.getProfile(),
		localStore.getSettings(),
	]);
	const preflight = evaluateQueueStartPreflight({ profile, settings });
	if (!preflight.canStart) {
		return {
			ok: false,
			blocked: true,
			blocker: preflight.blocker,
			error: preflight.message ?? PROFILE_INCOMPLETE_NOTICE,
			state: await queueOrchestrator.getState(),
		};
	}
	return { ok: true };
}

export function handleBackgroundMessage(
	rawMessage: unknown,
	sender: chrome.runtime.MessageSender,
	sendResponse: (response?: unknown) => void,
): boolean {
	const parsed = PipoMessageSchema.safeParse(rawMessage);
	if (!parsed.success) {
		return false;
	}

	const message = parsed.data;
	if (isUnauthorizedRuntimeSender(sender)) {
		sendResponse({
			ok: false,
			error: "Unauthorized message sender.",
		});
		return false;
	}

	const isFromContentScript = isContentScriptSender(sender);

	if (
		isFromContentScript &&
		(EXTENSION_ONLY_MESSAGE_TYPES.has(message.type) ||
			!CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES.has(message.type))
	) {
		sendResponse({
			ok: false,
			error: `${message.type} from content script is not allowed.`,
		});
		return false;
	}

	void (async () => {
		try {
			switch (message.type) {
				case "SCAN_FRAME": {
					sendResponse(await handleScanTab(message));
					break;
				}
				case "FILL_FRAME":
				case "CANCEL_FILL":
				case "UNDO_LAST_FILL":
				case "FOCUS_FIELD":
				case "FILL_SINGLE_FIELD":
				case "ATTACH_GENERATED_FILE":
				case "READ_FIELD_VALUE":
				case "CONFIRM_FIELD_REVIEW": {
					sendResponse(await forwardToElectedFrame(message));
					break;
				}
				case "ATTACH_VAULT_RESUME": {
					sendResponse(await handleAttachVaultResume(message));
					break;
				}
				case "OPEN_DASHBOARD": {
					const openMsg = message as OpenDashboardMessage;
					const result = await openOrFocusDashboard({
						section: openMsg.section,
						sectionId: openMsg.sectionId,
					});
					sendResponse(
						result.ok
							? { ok: true, reused: result.reused }
							: { ok: false, error: result.error ?? "Tabs API unavailable." },
					);
					break;
				}
				case "GET_RESUME_FILE": {
					sendResponse(await handleGetResumeFile(message));
					break;
				}
				case "SAVE_DICTIONARY_ENTRY": {
					sendResponse(await handleSaveDictionaryEntry(message));
					break;
				}
				case "SAVE_DICTIONARY_BATCH": {
					sendResponse(await handleSaveDictionaryBatch(message, sender));
					break;
				}
				case "UNDO_DICTIONARY_BATCH": {
					sendResponse(await handleUndoDictionaryBatch(message, sender));
					break;
				}
				case "LOG_APPLICATION": {
					sendResponse(
						await handleLogApplication(message, sender.tab?.id, {
							isFromContentScript,
							senderTabUrl: sender.tab?.url,
							senderFrameUrl: sender.url,
						}),
					);
					break;
				}
				case "UPDATE_APPLICATION_STATUS": {
					sendResponse(
						await handleUpdateApplicationStatus(message, sender.tab?.id, {
							isFromContentScript,
							senderTabUrl: sender.tab?.url,
							senderFrameUrl: sender.url,
						}),
					);
					break;
				}
				case "TEST_AI_CONNECTION": {
					sendResponse(await handleTestAiConnection(message));
					break;
				}
				case "PARSE_RESUME_AI": {
					sendResponse(await handleParseResumeAi(message));
					break;
				}
				case "ASK_AI_DRAFT": {
					sendResponse(await handleAskAiDraft(message));
					break;
				}
				case "ASK_AI_COVER_LETTER": {
					sendResponse(await handleAskAiCoverLetter(message));
					break;
				}
				case "QUEUE_ADD_URLS": {
					sendResponse({ ok: true, state: await queueOrchestrator.addUrls(message.urls) });
					break;
				}
				case "QUEUE_START": {
					const preflightGate = await checkQueuePreflightGate();
					if (!preflightGate.ok) {
						sendResponse(preflightGate);
						break;
					}
					sendResponse({ ok: true, state: await queueOrchestrator.startQueue() });
					break;
				}
				case "QUEUE_PAUSE": {
					sendResponse({ ok: true, state: await queueOrchestrator.pauseQueue() });
					break;
				}
				case "QUEUE_RESUME": {
					const preflightGate = await checkQueuePreflightGate();
					if (!preflightGate.ok) {
						sendResponse(preflightGate);
						break;
					}
					sendResponse({ ok: true, state: await queueOrchestrator.resumeQueue() });
					break;
				}
				case "QUEUE_CLEAR": {
					sendResponse({ ok: true, state: await queueOrchestrator.clearQueue() });
					break;
				}
				case "QUEUE_REMOVE_ITEM": {
					sendResponse({ ok: true, state: await queueOrchestrator.removeItem(message.itemId) });
					break;
				}
				case "QUEUE_RETRY_ITEM": {
					const [profile, settings] = await Promise.all([
						localStore.getProfile(),
						localStore.getSettings(),
					]);
					const preflight = evaluateQueueStartPreflight({ profile, settings });
					const retryResult = await queueOrchestrator.retryItem(message.itemId, {
						canStart: preflight.canStart,
					});
					sendResponse({
						ok: true,
						state: retryResult.state,
						outcome: retryResult.outcome,
						...(retryResult.outcome === "requeued_blocked"
							? {
									blocked: true,
									blocker: preflight.blocker,
									error: preflight.message ?? PROFILE_INCOMPLETE_NOTICE,
								}
							: {}),
					});
					break;
				}
				case "QUEUE_SKIP_ITEM": {
					sendResponse({ ok: true, state: await queueOrchestrator.skipItem(message.itemId) });
					break;
				}
				case "QUEUE_MARK_SUBMITTED": {
					const currentQueueState = await queueOrchestrator.getState();
					const targetItem = currentQueueState.items.find((item) => item.id === message.itemId);
					if (targetItem) {
						const profile = await localStore.getProfile();
						await handleLogApplication({
							type: "LOG_APPLICATION",
							...(typeof targetItem.tabId === "number" ? { tabId: targetItem.tabId } : {}),
							url: targetItem.url,
							company: targetItem.company ?? "",
							role: targetItem.role ?? "",
							atsPlatform: targetItem.atsPlatform ?? "custom",
							jobKey: "",
							resumeVariantId: profile.activeVariantId ?? null,
							status: "submitted",
						});
					}
					sendResponse({
						ok: true,
						state: await queueOrchestrator.markItemSubmitted(message.itemId),
					});
					break;
				}
				case "QUEUE_OPEN_ITEM_TAB": {
					sendResponse({
						ok: true,
						state: await queueOrchestrator.openItemTab(message.itemId),
					});
					break;
				}
				case "QUEUE_GET_STATE": {
					sendResponse({ ok: true, state: await queueOrchestrator.getState() });
					break;
				}
				case "REGISTER_CUSTOM_ORIGIN_SCRIPT": {
					sendResponse(await registerCustomOriginScript(message.origin));
					break;
				}
				case "UNREGISTER_CUSTOM_ORIGIN_SCRIPT": {
					sendResponse(await unregisterCustomOriginScript(message.origin));
					break;
				}
				case "AGGREGATOR_REFRESH": {
					sendResponse(await handleAggregatorRefresh(Boolean(message.force)));
					break;
				}
				case "AGGREGATOR_RESCORE": {
					sendResponse(await handleAggregatorRescore(Boolean(message.force)));
					break;
				}
				case "GET_TAB_CATEGORY_OVERRIDES": {
					const targetTabId = isFromContentScript
						? (sender.tab?.id ?? message.tabId)
						: message.tabId;
					const currentUrl =
						message.url ?? sender.tab?.url ?? (await getLastKnownTabUrl(targetTabId));
					const overrides = await getTabCategoryOverrides(targetTabId, currentUrl);
					sendResponse({ ok: true, overrides });
					break;
				}
				case "SET_TAB_CATEGORY_OVERRIDES": {
					let resolvedUrl = message.url ?? (await getLastKnownTabUrl(message.tabId)) ?? "";
					if (
						!resolvedUrl &&
						typeof chrome !== "undefined" &&
						typeof chrome.tabs?.get === "function"
					) {
						try {
							const tabInfo = await chrome.tabs.get(message.tabId);
							resolvedUrl = tabInfo?.url ?? "";
						} catch {
							// Ignore if tab lookup fails.
						}
					}
					const overrides = await setTabCategoryOverrides(
						message.tabId,
						resolvedUrl,
						message.overrides,
					);
					sendResponse({ ok: true, overrides });
					break;
				}
				case "SCAN_RESULT": {
					const targetTabId = sender.tab?.id ?? message.tabId;
					const resolvedFrameId =
						typeof sender.frameId === "number" ? sender.frameId : message.summary.frameId;
					if (typeof targetTabId === "number") {
						const incomingSummary = stampSummaryFrameId(message.summary, resolvedFrameId);

						const scanUpdate = await withTabSessionLock(targetTabId, async () => {
							syncLastKnownTabUrlsCacheRef();
							const tabKey = String(targetTabId);
							const hasSessionStorage =
								typeof chrome !== "undefined" && Boolean(chrome.storage?.session);
							const snapshot = await readTabLifecycleSessionSnapshot();
							const sessionUpdates: Record<string, unknown> = {};

							if (typeof sender.tab?.id === "number" && typeof sender.frameId === "number") {
								const existingFrames = snapshot.registryMap[tabKey] ?? {};
								snapshot.registryMap[tabKey] = {
									...existingFrames,
									[String(sender.frameId)]: {
										frameId: sender.frameId,
										url: message.summary.url,
										atsPlatform: message.summary.atsPlatform,
										updatedAt: Date.now(),
									},
								};
								if (hasSessionStorage) {
									sessionUpdates[FRAME_REGISTRY_KEY] = snapshot.registryMap;
								}
								if (typeof sender.tab.url === "string" && sender.tab.url) {
									const baseUrl = stripUrlHash(sender.tab.url);
									lastKnownTabUrls.set(sender.tab.id, baseUrl);
									if (hasSessionStorage && snapshot.lastKnownMap[tabKey] !== baseUrl) {
										snapshot.lastKnownMap[tabKey] = baseUrl;
										sessionUpdates[LAST_KNOWN_TAB_URLS_KEY] = snapshot.lastKnownMap;
									}
								}
							}

							const elected = snapshot.electedMap[tabKey];
							const isElectedFrame = elected !== undefined && elected.frameId === resolvedFrameId;
							const isTopFrameWithChildElected =
								elected !== undefined && resolvedFrameId === 0 && elected.frameId !== 0;

							let summaryForQueue: FrameScanSummary = incomingSummary;
							let shouldUpdateBadge = false;
							let scanContext: HandleScanResultContext = { isElectedFrame: false };
							let pendingChildGateSync: { frameId: number; topFrameGate: GateState } | null = null;
							let pendingElectedFrameBroadcast: {
								summary: FrameScanSummary;
								topFrameGate: GateState;
							} | null = null;
							let pendingSidePanelGateBroadcast: {
								frameId: number;
								mergedGate: GateState;
								topFrameGate: GateState;
							} | null = null;

							if (isTopFrameWithChildElected) {
								const nextTopFrameGate = extractGateState(incomingSummary);
								const nextTopFrameMetadata = extractTopFrameMetadata(incomingSummary);
								const mergedGate = applyElectedFrameGateState({
									tabId: targetTabId,
									electedMap: snapshot.electedMap,
									record: {
										...elected,
										topFrameMetadata: {
											company:
												nextTopFrameMetadata.company || elected.topFrameMetadata?.company || "",
											role: nextTopFrameMetadata.role || elected.topFrameMetadata?.role || "",
											jobKey: nextTopFrameMetadata.jobKey || elected.topFrameMetadata?.jobKey || "",
											jobDescription:
												nextTopFrameMetadata.jobDescription ||
												elected.topFrameMetadata?.jobDescription ||
												"",
										},
									},
									topFrameGate: nextTopFrameGate,
								});
								if (hasSessionStorage) {
									sessionUpdates[ELECTED_FRAMES_KEY] = snapshot.electedMap;
								}
								pendingChildGateSync = {
									frameId: elected.frameId,
									topFrameGate: nextTopFrameGate,
								};
								pendingSidePanelGateBroadcast = {
									frameId: elected.frameId,
									mergedGate,
									topFrameGate: nextTopFrameGate,
								};
								scanContext = {
									isElectedFrame: false,
									isTopFrameGateUpdate: true,
									mergedGate,
								};
							} else if (
								isElectedFrame ||
								(elected !== undefined &&
									resolvedFrameId !== 0 &&
									scoreFrameSummary(incomingSummary) > scoreElectedFrameRecord(elected)) ||
								(elected === undefined &&
									(incomingSummary.fieldCount > 0 ||
										incomingSummary.hasCaptcha ||
										incomingSummary.hasLoginWall))
							) {
								const nextFrameGate = extractGateState(incomingSummary);
								const nextTopFrameGate =
									resolvedFrameId === 0
										? nextFrameGate
										: elected
											? resolveTopFrameGateFromRecord(elected)
											: EMPTY_GATE_STATE;
								const nextTopFrameMetadata =
									resolvedFrameId === 0
										? extractTopFrameMetadata(incomingSummary)
										: elected
											? resolveStoredTopFrameMetadata(elected)
											: undefined;
								const mergedElectedSummary =
									elected && resolvedFrameId !== 0
										? mergeChildSummaryWithTopFrame(
												incomingSummary,
												nextTopFrameMetadata,
												nextTopFrameGate,
											)
										: incomingSummary;
								const mergedGate = applyElectedFrameGateState({
									tabId: targetTabId,
									electedMap: snapshot.electedMap,
									record: buildElectedRecordBase(
										mergedElectedSummary,
										incomingSummary,
										nextTopFrameMetadata,
										isElectedFrame ? elected : undefined,
									),
									topFrameGate: nextTopFrameGate,
									frameGate: nextFrameGate,
								});
								if (hasSessionStorage) {
									sessionUpdates[ELECTED_FRAMES_KEY] = snapshot.electedMap;
								}
								if (elected) {
									if (resolvedFrameId !== 0) {
										pendingChildGateSync = {
											frameId: resolvedFrameId,
											topFrameGate: nextTopFrameGate,
										};
									}
									pendingSidePanelGateBroadcast = {
										frameId: resolvedFrameId,
										mergedGate,
										topFrameGate: nextTopFrameGate,
									};
								}
								pendingElectedFrameBroadcast = {
									summary: mergedElectedSummary,
									topFrameGate: nextTopFrameGate,
								};
								summaryForQueue = mergedElectedSummary;
								shouldUpdateBadge = true;
								scanContext = {
									isElectedFrame: true,
									mergedGate,
								};
							}

							const overrideComparisonUrl =
								sender.tab?.url ||
								(hasSessionStorage
									? snapshot.lastKnownMap[tabKey]
									: lastKnownTabUrls.get(targetTabId)) ||
								message.summary.url;
							const activeOverrides = resolveTabCategoryOverridesFromMap(
								snapshot.overridesMap,
								targetTabId,
								overrideComparisonUrl,
							);

							if (hasSessionStorage && Object.keys(sessionUpdates).length > 0) {
								await chrome.storage.session.set(sessionUpdates);
							}

							return {
								summaryForQueue,
								shouldUpdateBadge,
								scanContext,
								pendingChildGateSync,
								pendingElectedFrameBroadcast,
								pendingSidePanelGateBroadcast,
								activeOverrides,
							};
						});

						if (scanUpdate.pendingChildGateSync) {
							await syncTabGateStateToChildFrame(
								targetTabId,
								scanUpdate.pendingChildGateSync.frameId,
								scanUpdate.pendingChildGateSync.topFrameGate,
							);
						}
						if (scanUpdate.pendingElectedFrameBroadcast) {
							broadcastElectedFrameToSidePanel({
								tabId: targetTabId,
								summary: scanUpdate.pendingElectedFrameBroadcast.summary,
								topFrameGate: scanUpdate.pendingElectedFrameBroadcast.topFrameGate,
								editedFieldId: message.editedFieldId,
								canUndo: message.canUndo,
								undoableFieldCount: message.undoableFieldCount,
							});
						}
						if (scanUpdate.pendingSidePanelGateBroadcast) {
							broadcastTabGateStateToSidePanel(
								targetTabId,
								scanUpdate.pendingSidePanelGateBroadcast.frameId,
								scanUpdate.pendingSidePanelGateBroadcast.mergedGate,
								scanUpdate.pendingSidePanelGateBroadcast.topFrameGate,
							);
						}
						await queueOrchestrator.handleScanResult(
							{
								...message,
								tabId: targetTabId,
								summary: scanUpdate.summaryForQueue,
							},
							targetTabId,
							scanUpdate.scanContext,
						);
						if (scanUpdate.shouldUpdateBadge) {
							await updateTabAttentionBadge(
								targetTabId,
								getAttentionSummary(scanUpdate.summaryForQueue.fields).attentionCount,
							);
						}
						if (scanUpdate.activeOverrides) {
							await syncTabCategoryOverridesToFrames(
								targetTabId,
								scanUpdate.activeOverrides,
								resolvedFrameId,
							);
						}
					}
					sendResponse({
						ok: true,
						...(typeof sender.frameId === "number" ? { frameId: sender.frameId } : {}),
					});
					break;
				}
				case "FILL_PROGRESS": {
					// Broadcast from content script; side panel listens directly on chrome.runtime.onMessage.
					sendResponse({ ok: true });
					break;
				}
				case "FILL_COMPLETE": {
					const targetTabId = sender.tab?.id ?? message.tabId;
					const resolvedFrameId =
						typeof sender.frameId === "number" ? sender.frameId : message.frameId;
					if (typeof sender.tab?.id === "number" && typeof sender.frameId === "number") {
						await registerTabFrame(sender.tab.id, sender.frameId, {
							url: message.summary?.url ?? sender.url ?? "",
							atsPlatform: message.summary?.atsPlatform ?? "custom",
						});
					}
					await handleIncrementDictionaryUsage(message.matchedDictionaryEntryIds);
					let shouldUpdateBadge = false;
					let fillContext: HandleFillCompleteContext = { isElectedFrame: false };
					let pendingElectedFrameBroadcast: {
						summary: FrameScanSummary;
						topFrameGate: GateState;
					} | null = null;
					if (typeof targetTabId === "number") {
						const stampedSummary = message.summary
							? stampSummaryFrameId(message.summary, resolvedFrameId)
							: undefined;
						const fillUpdate = await withTabSessionLock(targetTabId, async () => {
							const electedMap = await getElectedFramesMap();
							const elected = electedMap[String(targetTabId)];
							const fillGate = extractFillCompleteGateState(message);
							const isNonElectedFrame =
								elected !== undefined && elected.frameId !== resolvedFrameId;
							const isTopFrameWithChildElected =
								elected !== undefined && resolvedFrameId === 0 && elected.frameId !== 0;
							const hasDetectedFields =
								(stampedSummary?.fieldCount ?? 0) > 0 ||
								message.totalCount > 0 ||
								message.filledCount > 0 ||
								message.missingFields.length > 0;
							const isPromotableChildFill =
								isNonElectedFrame &&
								resolvedFrameId !== 0 &&
								!message.cancelled &&
								!message.error &&
								hasDetectedFields;

							let nextShouldUpdateBadge = false;
							let nextFillContext: HandleFillCompleteContext = { isElectedFrame: false };
							let nextPendingElectedFrameBroadcast: {
								summary: FrameScanSummary;
								topFrameGate: GateState;
							} | null = null;

							if (isTopFrameWithChildElected && isBlockingGate(fillGate)) {
								const mergedGate = await persistElectedFrameGateState({
									tabId: targetTabId,
									electedMap,
									record: elected,
									topFrameGate: fillGate,
									syncChildFrame: true,
									broadcastToSidePanel: true,
								});
								nextFillContext = {
									isElectedFrame: false,
									isTopFrameGateUpdate: true,
									mergedGate,
								};
							} else if (isPromotableChildFill || !isNonElectedFrame) {
								let mergedGate = fillGate;
								const hasActiveForm =
									Boolean(stampedSummary) &&
									(elected !== undefined ||
										(stampedSummary?.fieldCount ?? 0) > 0 ||
										Boolean(stampedSummary?.hasCaptcha) ||
										Boolean(stampedSummary?.hasLoginWall) ||
										message.totalCount > 0);
								if (stampedSummary && hasActiveForm) {
									const nextFrameGate = mergeGateStates(extractGateState(stampedSummary), fillGate);
									const nextTopFrameGate =
										resolvedFrameId === 0
											? nextFrameGate
											: elected
												? resolveTopFrameGateFromRecord(elected)
												: EMPTY_GATE_STATE;
									const topFrameMetadata =
										resolvedFrameId === 0
											? extractTopFrameMetadata(stampedSummary)
											: elected
												? resolveStoredTopFrameMetadata(elected)
												: undefined;
									const mergedSummary =
										resolvedFrameId !== 0
											? mergeChildSummaryWithTopFrame(
													stampedSummary,
													topFrameMetadata,
													nextTopFrameGate,
												)
											: stampedSummary;
									mergedGate = await persistElectedFrameGateState({
										tabId: targetTabId,
										electedMap,
										record: buildElectedRecordBase(
											mergedSummary,
											stampedSummary,
											topFrameMetadata,
											isPromotableChildFill ? undefined : elected,
										),
										topFrameGate: nextTopFrameGate,
										frameGate: nextFrameGate,
										syncChildFrame: isPromotableChildFill,
										broadcastToSidePanel: isPromotableChildFill,
									});
									nextPendingElectedFrameBroadcast = {
										summary: { ...mergedSummary, ...mergedGate },
										topFrameGate: nextTopFrameGate,
									};
								} else if (elected !== undefined) {
									const storedTopFrameGate =
										resolvedFrameId === 0 ? fillGate : resolveTopFrameGateFromRecord(elected);
									if (isPromotableChildFill) {
										const topFrameMetadata = resolveStoredTopFrameMetadata(elected);
										mergedGate = await persistElectedFrameGateState({
											tabId: targetTabId,
											electedMap,
											record: {
												...elected,
												frameId: resolvedFrameId,
												url: sender.url ?? elected.url,
												fieldCount: Math.max(
													message.totalCount,
													message.filledCount + message.missingFields.length,
												),
												...(topFrameMetadata ? { topFrameMetadata } : {}),
											},
											topFrameGate: storedTopFrameGate,
											frameGate: fillGate,
											syncChildFrame: true,
											broadcastToSidePanel: true,
										});
									} else {
										mergedGate =
											resolvedFrameId === 0
												? fillGate
												: mergeGateStates(fillGate, storedTopFrameGate);
									}
								}
								nextFillContext = { isElectedFrame: true, mergedGate };
								nextShouldUpdateBadge = true;
							}

							return {
								shouldUpdateBadge: nextShouldUpdateBadge,
								fillContext: nextFillContext,
								pendingElectedFrameBroadcast: nextPendingElectedFrameBroadcast,
							};
						});
						shouldUpdateBadge = fillUpdate.shouldUpdateBadge;
						fillContext = fillUpdate.fillContext;
						pendingElectedFrameBroadcast = fillUpdate.pendingElectedFrameBroadcast;
					}
					if (typeof targetTabId === "number" && pendingElectedFrameBroadcast) {
						broadcastElectedFrameToSidePanel({
							tabId: targetTabId,
							summary: pendingElectedFrameBroadcast.summary,
							topFrameGate: pendingElectedFrameBroadcast.topFrameGate,
							canUndo: message.canUndo,
							undoableFieldCount: message.undoableFieldCount,
						});
					}
					await queueOrchestrator.handleFillComplete(message, targetTabId, fillContext);
					if (typeof targetTabId === "number" && shouldUpdateBadge) {
						await updateTabAttentionBadge(targetTabId, computeFillCompleteAttentionCount(message));
					}
					sendResponse({
						ok: true,
						...(typeof sender.frameId === "number" ? { frameId: sender.frameId } : {}),
					});
					break;
				}
				default: {
					sendResponse({ ok: false, error: `Unhandled message type: ${message.type}` });
				}
			}
		} catch (err) {
			sendResponse({
				ok: false,
				error: err instanceof Error ? err.message : "Background handler error",
			});
		}
	})();

	return true;
}

if (typeof chrome !== "undefined") {
	chrome.runtime?.onMessage?.addListener(handleBackgroundMessage);
}
