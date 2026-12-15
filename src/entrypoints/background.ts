import {
	type CancelFillMessage,
	type FillFrameMessage,
	type FocusFieldMessage,
	type GetResumeFileMessage,
	type LogApplicationMessage,
	PipoMessageSchema,
	type ResumeFileResponse,
	type SaveDictionaryEntryMessage,
	type ScanFrameMessage,
	type ScanResultMessage,
	type UpdateApplicationStatusMessage,
} from "../core/messaging/protocol";
import type { ApplicationHistoryEntry, DictionaryEntry, FrameScanSummary } from "../core/schema";
import { blobVault, localStore } from "../core/storage";
import {
	buildRoleFingerprint,
	extractJobKey,
	findDuplicateApplication,
	normalizeCanonicalUrl,
} from "../features/history/utils/historyDedup";

const ELECTED_FRAMES_KEY = "pipoapply_elected_frames";

interface ElectedFrameRecord {
	frameId: number;
	url: string;
	company: string;
	role: string;
	jobKey: string;
	atsPlatform: FrameScanSummary["atsPlatform"];
	updatedAt: number;
}

const GENERIC_TITLES = new Set([
	"",
	"application",
	"job application",
	"apply",
	"careers",
	"jobs",
	"greenhouse",
	"lever",
	"ashby",
]);

function configureSidePanelBehavior(): void {
	void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
		// Ignore if sidePanel API is unavailable in a non-standard environment.
	});
}

chrome.runtime.onInstalled.addListener(() => {
	configureSidePanelBehavior();
});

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

async function setElectedFrame(tabId: number, summary: FrameScanSummary): Promise<void> {
	if (!chrome.storage?.session) return;
	const map = await getElectedFramesMap();
	map[String(tabId)] = {
		frameId: summary.frameId,
		url: summary.url,
		company: summary.company,
		role: summary.role,
		jobKey: summary.jobKey,
		atsPlatform: summary.atsPlatform,
		updatedAt: Date.now(),
	};
	await chrome.storage.session.set({ [ELECTED_FRAMES_KEY]: map });
}

async function getElectedFrameId(tabId: number): Promise<number> {
	const map = await getElectedFramesMap();
	return map[String(tabId)]?.frameId ?? 0;
}

chrome.tabs?.onRemoved?.addListener((tabId) => {
	void (async () => {
		if (!chrome.storage?.session) return;
		const map = await getElectedFramesMap();
		if (String(tabId) in map) {
			delete map[String(tabId)];
			await chrome.storage.session.set({ [ELECTED_FRAMES_KEY]: map });
		}
	})();
});

async function resolveTargetTabId(explicitTabId?: number): Promise<number | null> {
	if (typeof explicitTabId === "number") {
		return explicitTabId;
	}
	const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
	return typeof activeTab?.id === "number" ? activeTab.id : null;
}

async function discoverFrameIds(tabId: number): Promise<number[]> {
	try {
		const results = await chrome.scripting.executeScript({
			target: { tabId, allFrames: true },
			func: () => true,
		});
		const ids = results.map((r) => r.frameId).filter((id): id is number => typeof id === "number");
		if (ids.length > 0) {
			return Array.from(new Set(ids));
		}
	} catch {
		// Fall back to top frame if executeScript is restricted on this tab.
	}
	return [0];
}

async function scanSingleFrame(tabId: number, frameId: number): Promise<FrameScanSummary | null> {
	try {
		const response = (await chrome.tabs.sendMessage(
			tabId,
			{ type: "SCAN_FRAME", tabId } satisfies ScanFrameMessage,
			{ frameId },
		)) as ScanResultMessage | undefined;
		if (response?.type === "SCAN_RESULT" && response.summary) {
			return { ...response.summary, frameId };
		}
	} catch {
		// Frame may not have content script loaded yet.
	}
	return null;
}

function isGenericLabel(value: string): boolean {
	return GENERIC_TITLES.has(value.trim().toLowerCase());
}

function scoreFrameSummary(summary: FrameScanSummary): number {
	let score = summary.fieldCount * 10;
	if (summary.atsPlatform !== "custom") score += 50;
	if (summary.hasFileInput) score += 20;
	if (summary.requiredCount > 0) score += 10;
	if (summary.frameId === 0) score += 1;
	return score;
}

function electBestFrame(summaries: FrameScanSummary[]): FrameScanSummary | null {
	if (summaries.length === 0) return null;

	const sorted = [...summaries].sort((a, b) => scoreFrameSummary(b) - scoreFrameSummary(a));
	const winner = sorted[0];
	if (!winner) return null;

	const topFrame = summaries.find((s) => s.frameId === 0);
	if (winner.frameId !== 0 && topFrame) {
		return {
			...winner,
			company:
				isGenericLabel(winner.company) && topFrame.company ? topFrame.company : winner.company,
			role: isGenericLabel(winner.role) && topFrame.role ? topFrame.role : winner.role,
			jobKey: winner.jobKey || topFrame.jobKey,
		};
	}

	return winner;
}

async function handleScanTab(message: ScanFrameMessage): Promise<ScanResultMessage> {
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
				fieldCount: 0,
				requiredCount: 0,
				hasFileInput: false,
				hasCaptcha: false,
				fields: [],
			},
		};
	}

	let frameIds = await discoverFrameIds(tabId);
	let summaries = (
		await Promise.all(frameIds.map((frameId) => scanSingleFrame(tabId, frameId)))
	).filter((s): s is FrameScanSummary => s !== null);

	// If no frame responded (e.g. newly permitted custom domain), inject content.js and retry once.
	if (summaries.length === 0) {
		try {
			await chrome.scripting.executeScript({
				target: { tabId, allFrames: true },
				files: ["content.js"],
			});
			frameIds = await discoverFrameIds(tabId);
			summaries = (
				await Promise.all(frameIds.map((frameId) => scanSingleFrame(tabId, frameId)))
			).filter((s): s is FrameScanSummary => s !== null);
		} catch {
			// Permission not granted or restricted URL (chrome://, etc.)
		}
	}

	const elected = electBestFrame(summaries);
	if (elected) {
		await setElectedFrame(tabId, elected);
		return { type: "SCAN_RESULT", summary: elected };
	}

	const tab = await chrome.tabs.get(tabId).catch(() => null);
	return {
		type: "SCAN_RESULT",
		summary: {
			frameId: 0,
			url: tab?.url ?? "",
			atsPlatform: "custom",
			company: "",
			role: tab?.title ?? "",
			jobKey: "",
			fieldCount: 0,
			requiredCount: 0,
			hasFileInput: false,
			hasCaptcha: false,
			fields: [],
		},
	};
}

async function forwardToElectedFrame(
	message: FillFrameMessage | CancelFillMessage | FocusFieldMessage,
): Promise<unknown> {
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

	if (!variant?.blobKey) {
		return {
			type: "RESUME_FILE_RESPONSE",
			found: false,
			fileName: "",
			mimeType: "application/pdf",
			base64Chunks: [],
		};
	}

	try {
		const payload = await blobVault.getFilePayload(variant.blobKey);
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

function normalizeLabel(label: string): string {
	return label
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

async function handleSaveDictionaryEntry(
	message: SaveDictionaryEntryMessage,
): Promise<{ ok: boolean; entry?: DictionaryEntry }> {
	const normalized = normalizeLabel(message.label);
	if (!normalized || !message.answerValue.trim()) {
		return { ok: false };
	}

	const store = await localStore.getDictionary();
	const now = new Date().toISOString();
	const existingIndex = store.entries.findIndex(
		(e) => e.normalizedLabel === normalized && e.fieldType === message.fieldType,
	);

	let savedEntry: DictionaryEntry;
	if (existingIndex >= 0) {
		const existing = store.entries[existingIndex];
		if (!existing) return { ok: false };
		savedEntry = {
			...existing,
			answerValue: message.answerValue.trim(),
			keywords:
				message.keywords.length > 0
					? Array.from(new Set([...existing.keywords, ...message.keywords]))
					: existing.keywords,
			updatedAt: now,
		};
		store.entries[existingIndex] = savedEntry;
	} else {
		const keywords =
			message.keywords.length > 0
				? message.keywords
				: normalized.split(" ").filter((w) => w.length > 2);
		savedEntry = {
			id: crypto.randomUUID(),
			normalizedLabel: normalized,
			keywords,
			answerValue: message.answerValue.trim(),
			fieldType: message.fieldType,
			createdAt: now,
			updatedAt: now,
			usageCount: 0,
		};
		store.entries.unshift(savedEntry);
	}

	await localStore.setDictionary(store);
	return { ok: true, entry: savedEntry };
}

async function handleLogApplication(
	message: LogApplicationMessage,
): Promise<{ ok: boolean; entry: ApplicationHistoryEntry }> {
	const history = await localStore.getHistory();
	const canonicalUrl = normalizeCanonicalUrl(message.url);
	const extracted = extractJobKey(message.url);
	const jobKey = message.jobKey || extracted.jobKey;
	const atsPlatform =
		message.atsPlatform !== "custom" ? message.atsPlatform : extracted.atsPlatform;
	const roleFingerprint = buildRoleFingerprint(message.company, message.role);
	const now = new Date().toISOString();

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
				const updated: ApplicationHistoryEntry = {
					...existing,
					company: message.company || existing.company,
					role: message.role || existing.role,
					resumeVariantId: message.resumeVariantId ?? existing.resumeVariantId,
					status: existing.status === "submitted" ? "submitted" : message.status,
					updatedAt: now,
				};
				history.entries[idx] = updated;
				await localStore.setHistory(history);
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
		status: message.status,
		createdAt: now,
		updatedAt: now,
		notes: "",
	};

	history.entries.unshift(entry);
	await localStore.setHistory(history);
	return { ok: true, entry };
}

async function handleUpdateApplicationStatus(
	message: UpdateApplicationStatusMessage,
): Promise<{ ok: boolean; entry?: ApplicationHistoryEntry }> {
	const history = await localStore.getHistory();
	const now = new Date().toISOString();

	let idx = -1;
	if (message.entryId) {
		idx = history.entries.findIndex((e) => e.id === message.entryId);
	} else if (message.url) {
		const canonical = normalizeCanonicalUrl(message.url);
		const { jobKey } = extractJobKey(message.url);
		idx = history.entries.findIndex(
			(e) => (jobKey && e.jobKey === jobKey) || (canonical && e.canonicalUrl === canonical),
		);
	}

	if (idx < 0) {
		return { ok: false };
	}

	const existing = history.entries[idx];
	if (!existing) return { ok: false };

	const updated: ApplicationHistoryEntry = {
		...existing,
		status: message.status,
		notes: message.notes !== undefined ? message.notes : existing.notes,
		updatedAt: now,
	};
	history.entries[idx] = updated;
	await localStore.setHistory(history);
	return { ok: true, entry: updated };
}

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
	const parsed = PipoMessageSchema.safeParse(rawMessage);
	if (!parsed.success) {
		return false;
	}

	const message = parsed.data;
	const isFromTab = Boolean(sender.tab);

	void (async () => {
		try {
			switch (message.type) {
				case "SCAN_FRAME": {
					if (!isFromTab) {
						sendResponse(await handleScanTab(message));
					} else {
						sendResponse({ error: "SCAN_FRAME from content script is not supported." });
					}
					break;
				}
				case "FILL_FRAME":
				case "CANCEL_FILL":
				case "FOCUS_FIELD": {
					if (!isFromTab) {
						sendResponse(await forwardToElectedFrame(message));
					} else {
						sendResponse({ ok: false });
					}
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
				case "LOG_APPLICATION": {
					sendResponse(await handleLogApplication(message));
					break;
				}
				case "UPDATE_APPLICATION_STATUS": {
					sendResponse(await handleUpdateApplicationStatus(message));
					break;
				}
				case "FILL_PROGRESS":
				case "FILL_COMPLETE": {
					// Broadcast from content script; side panel listens directly on chrome.runtime.onMessage.
					sendResponse({ ok: true });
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
});
