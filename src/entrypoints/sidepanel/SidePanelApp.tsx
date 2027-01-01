import {
	ArrowRight,
	BookOpen,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	CircleCheck,
	Compass,
	ExternalLink,
	FileText,
	FileUp,
	Flag,
	Moon,
	Pause,
	Play,
	SkipForward,
	Square,
	Sun,
	SunMoon,
	TriangleAlert,
	Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type PillStatus,
	PrivacyBadge,
	StatusPill,
	applyDocumentTheme,
	getMatchBadgeVariant,
	nextThemeMode,
	subscribeToSystemTheme,
} from "../../components/common";
import {
	Badge,
	Button,
	Card,
	ProgressBar,
	Select,
	Tab,
	TabList,
	TabPanel,
	Tabs,
	Toast,
	type ToastVariant,
	useTransitionFocus,
} from "../../components/ui";
import type { CoverLetterTone } from "../../core/ai";
import {
	type ResumeFilePayload,
	type ResumeMatchResult,
	isCoverLetterFileField,
	isMissingRequiredField,
	scoreResumeAgainstJd,
} from "../../core/engine";
import type {
	FillCompleteMessage,
	PipoMessage,
	SyncElectedFrameMessage,
	SyncTabGateStateMessage,
} from "../../core/messaging/protocol";
import {
	type GateState,
	getFillCompleteManualFailureLabels,
	getFillCompleteReviewLabels,
	isGenericScanTitle,
	mergeGateStates,
	resolveEffectiveGateSeverity,
} from "../../core/messaging/scanHelpers";
import { openOrFocusDashboard } from "../../core/navigation";
import { isBuiltinAtsUrl } from "../../core/permissions/originRegistry";
import { PROFILE_INCOMPLETE_NOTICE, evaluateFillReadiness } from "../../core/profile/fillReadiness";
import type { ProfileStrengthSectionId } from "../../core/profile/profileStrength";
import { evaluateQueueStartPreflight } from "../../core/queue";
import {
	type AutofillCategories,
	type AutofillCategoryKey,
	type CandidateProfile,
	DEFAULT_AUTOFILL_CATEGORIES,
	type DetectedField,
	type DictionaryEntry,
	type DictionaryFieldType,
	type ExtensionSettings,
	type FrameScanSummary,
	type HistoryStore,
	type QueueState,
	QueueStateSchema,
} from "../../core/schema";
import { STORAGE_KEYS, localStore } from "../../core/storage";
import { SUPPORTED_RESUME_FORMATS_TEXT } from "../../core/ui";
import { DuplicateWarningBanner } from "../../features/history/components/DuplicateWarningBanner";
import {
	findDuplicateApplication,
	isSafeHttpUrl,
	normalizeCanonicalUrl,
} from "../../features/history/utils/historyDedup";
import { ProfileStrengthCard } from "../../features/onboarding/components/ProfileStrengthCard";
import { CoverLetterCard } from "./CoverLetterCard";
import { FieldAssistantCard } from "./FieldAssistantCard";
import { GateAlertBanner } from "./GateAlertBanner";
import { PageStatusCard } from "./PageStatusCard";
import { QuickCopyProfileTab } from "./QuickCopyProfileTab";
import {
	type PermissionRequestState,
	classifyTabUrl,
	getFillDisabledHelper,
	getHttpsOriginPattern,
	resolvePageEligibility,
} from "./pageEligibility";
import { findMatchingQueueItem, findNextQueueItem, isQueueSessionActive } from "./queueSession";
import { buildDiagnosticReportText, buildDiagnosticReportUrl } from "./reportIssue";

export function mergePushedScanResult(params: {
	currentScan: FrameScanSummary | null;
	activeTabId: number | null;
	incoming: FrameScanSummary;
	senderTabId?: number;
	senderFrameId?: number;
	topFrameGate?: GateState | null;
}): FrameScanSummary | null {
	const { currentScan, activeTabId, incoming, senderTabId, senderFrameId, topFrameGate } = params;

	if (typeof senderTabId === "number" && activeTabId !== null && senderTabId !== activeTabId) {
		return null;
	}

	const resolvedFrameId = typeof senderFrameId === "number" ? senderFrameId : incoming.frameId;

	if (currentScan !== null && currentScan.frameId !== resolvedFrameId) {
		return null;
	}

	const stampedFields = incoming.fields.map((field) => ({
		...field,
		frameId: resolvedFrameId,
	}));

	const company =
		currentScan && isGenericScanTitle(incoming.company) && currentScan.company
			? currentScan.company
			: incoming.company;
	const role =
		currentScan && isGenericScanTitle(incoming.role) && currentScan.role
			? currentScan.role
			: incoming.role;
	const jobKey = incoming.jobKey || currentScan?.jobKey || "";
	const jobDescription = incoming.jobDescription || currentScan?.jobDescription || "";
	const mergedGate =
		resolvedFrameId !== 0
			? mergeGateStates(incoming, topFrameGate)
			: {
					hasCaptcha: incoming.hasCaptcha,
					hasLoginWall: incoming.hasLoginWall,
					gateSeverity: incoming.gateSeverity,
					gateReasons: incoming.gateReasons,
				};

	return {
		...incoming,
		frameId: resolvedFrameId,
		company,
		role,
		jobKey,
		jobDescription,
		hasCaptcha: mergedGate.hasCaptcha,
		hasLoginWall: mergedGate.hasLoginWall,
		gateSeverity: mergedGate.gateSeverity,
		gateReasons: mergedGate.gateReasons,
		fields: stampedFields,
	};
}

export function applySyncedElectedFrame(params: {
	activeTabId: number | null;
	message: SyncElectedFrameMessage;
}): { nextScan: FrameScanSummary; topFrameGate: GateState | null } | null {
	const { activeTabId, message } = params;
	if (typeof message.tabId !== "number" || activeTabId === null || message.tabId !== activeTabId) {
		return null;
	}

	const resolvedFrameId = message.summary.frameId;
	const stampedFields = message.summary.fields.map((field) => ({
		...field,
		frameId: resolvedFrameId,
	}));

	const topFrameGate: GateState | null = message.topFrameGate
		? {
				hasCaptcha: Boolean(message.topFrameGate.hasCaptcha),
				hasLoginWall: Boolean(message.topFrameGate.hasLoginWall),
				gateSeverity: resolveEffectiveGateSeverity(message.topFrameGate),
				gateReasons: [...(message.topFrameGate.gateReasons ?? [])],
			}
		: resolvedFrameId === 0
			? {
					hasCaptcha: Boolean(message.summary.hasCaptcha),
					hasLoginWall: Boolean(message.summary.hasLoginWall),
					gateSeverity: resolveEffectiveGateSeverity(message.summary),
					gateReasons: [...(message.summary.gateReasons ?? [])],
				}
			: null;

	const mergedGate =
		resolvedFrameId !== 0 && topFrameGate
			? mergeGateStates(message.summary, topFrameGate)
			: {
					hasCaptcha: Boolean(message.summary.hasCaptcha),
					hasLoginWall: Boolean(message.summary.hasLoginWall),
					gateSeverity: resolveEffectiveGateSeverity(message.summary),
					gateReasons: [...(message.summary.gateReasons ?? [])],
				};

	return {
		topFrameGate,
		nextScan: {
			...message.summary,
			frameId: resolvedFrameId,
			hasCaptcha: mergedGate.hasCaptcha,
			hasLoginWall: mergedGate.hasLoginWall,
			gateSeverity: mergedGate.gateSeverity,
			gateReasons: mergedGate.gateReasons,
			fields: stampedFields,
		},
	};
}

export function applySyncedTabGateState(params: {
	currentScan: FrameScanSummary | null;
	activeTabId: number | null;
	message: SyncTabGateStateMessage;
}): { topFrameGate: GateState; nextScan: FrameScanSummary | null } | null {
	const { currentScan, activeTabId, message } = params;
	if (typeof message.tabId !== "number" || activeTabId === null || message.tabId !== activeTabId) {
		return null;
	}

	const topFrameGate: GateState = message.topFrameGate
		? {
				hasCaptcha: Boolean(message.topFrameGate.hasCaptcha),
				hasLoginWall: Boolean(message.topFrameGate.hasLoginWall),
				gateSeverity: resolveEffectiveGateSeverity(message.topFrameGate),
				gateReasons: [...(message.topFrameGate.gateReasons ?? [])],
			}
		: {
				hasCaptcha: Boolean(message.hasCaptcha),
				hasLoginWall: Boolean(message.hasLoginWall),
				gateSeverity: resolveEffectiveGateSeverity(message),
				gateReasons: [...(message.gateReasons ?? [])],
			};

	if (!currentScan) {
		return { topFrameGate, nextScan: null };
	}

	return {
		topFrameGate,
		nextScan: {
			...currentScan,
			hasCaptcha: Boolean(message.hasCaptcha),
			hasLoginWall: Boolean(message.hasLoginWall),
			gateSeverity: resolveEffectiveGateSeverity(message),
			gateReasons: [...(message.gateReasons ?? [])],
		},
	};
}
function isBuiltinHost(rawUrl: string): boolean {
	return isBuiltinAtsUrl(rawUrl);
}

function formatFieldLabelPreview(labels: readonly string[]): string {
	const clean = labels.map((l) => l.trim()).filter(Boolean);
	if (clean.length === 0) return "";
	const preview = clean.slice(0, 2).join(", ");
	return clean.length > 2 ? `${preview}, +${clean.length - 2} more` : preview;
}

export function isEmptyProfile(profile: CandidateProfile | null): boolean {
	if (!profile) return false;
	return (
		profile.variants.length === 0 &&
		profile.personal.firstName.trim() === "" &&
		profile.personal.email.trim() === ""
	);
}

export function buildFillCompleteToast(
	message: FillCompleteMessage,
	options?: { activeCategoryCount?: number },
): {
	message: string;
	variant: ToastVariant;
	shouldReloadStores: boolean;
} {
	if (message.error) {
		return { message: message.error, variant: "danger", shouldReloadStores: false };
	}
	if (message.cancelled) {
		return { message: "Autofill cancelled.", variant: "info", shouldReloadStores: false };
	}

	const missingCount = message.missingFields.length;
	const manualFailureLabels = getFillCompleteManualFailureLabels(message);
	const manualFailureCount = manualFailureLabels.length;
	const reviewLabels = getFillCompleteReviewLabels(message);
	const reviewCount = reviewLabels.length;
	const truncatedFields = message.truncatedFields ?? [];
	const truncatedCount = truncatedFields.length;
	const warnings = (message.warnings ?? []).map((w) => w.trim()).filter(Boolean);
	const isZeroFill = message.filledCount === 0;
	const isCaptcha = message.hasCaptcha;
	const isLoginWall = message.hasLoginWall;
	const isBlockedByGate = message.blockedByGate || isCaptcha || isLoginWall;

	if (
		isBlockedByGate ||
		missingCount > 0 ||
		manualFailureCount > 0 ||
		reviewCount > 0 ||
		truncatedCount > 0 ||
		warnings.length > 0 ||
		isZeroFill
	) {
		const issues: string[] = [];
		if (isCaptcha) {
			issues.push("CAPTCHA detected");
		}
		if (isLoginWall) {
			issues.push("Sign-in required");
		}
		if (missingCount > 0) {
			const missingPreview = formatFieldLabelPreview(
				message.missingFields.map((f) => f.label || f.name || f.id),
			);
			issues.push(
				missingPreview
					? `${missingCount} required missing (${missingPreview})`
					: `${missingCount} required missing`,
			);
		}
		if (manualFailureCount > 0) {
			const manualPreview = formatFieldLabelPreview(manualFailureLabels);
			const manualPrefix =
				manualFailureCount === 1
					? "1 needs manual entry"
					: `${manualFailureCount} need manual entry`;
			issues.push(manualPreview ? `${manualPrefix} (${manualPreview})` : manualPrefix);
		}
		if (reviewCount > 0) {
			const reviewPreview = formatFieldLabelPreview(reviewLabels);
			const reviewPrefix = reviewCount === 1 ? "1 needs review" : `${reviewCount} need review`;
			issues.push(reviewPreview ? `${reviewPrefix} (${reviewPreview})` : reviewPrefix);
		}
		if (truncatedCount > 0) {
			const truncPreview = formatFieldLabelPreview(truncatedFields.map((f) => f.label));
			issues.push(
				truncPreview
					? `${truncatedCount} truncated (${truncPreview})`
					: `${truncatedCount} truncated`,
			);
		}
		for (const warning of warnings) {
			issues.push(warning);
		}

		const summaryText = isZeroFill
			? issues.length > 0
				? `No fields filled — ${issues.join("; ")}.`
				: options?.activeCategoryCount === 0
					? "No fields filled because all autofill categories are turned off. Enable at least one category and try again."
					: `No fields matched (0 of ${message.totalCount}). Update your Profile or Dictionary in the Dashboard and try again.`
			: `Filled ${message.filledCount} of ${message.totalCount} fields — ${issues.join("; ")}.`;

		return {
			message: summaryText,
			variant: "warning",
			shouldReloadStores: message.filledCount > 0,
		};
	}

	return {
		message: `Filled ${message.filledCount} of ${message.totalCount} fields.`,
		variant: "success",
		shouldReloadStores: true,
	};
}

const SIDE_PANEL_CATEGORY_ITEMS: ReadonlyArray<{
	key: AutofillCategoryKey;
	label: string;
	subtext?: string;
}> = [
	{ key: "contactPersonal", label: "Contact & Personal" },
	{
		key: "experienceEducation",
		label: "Work Experience & Education",
		subtext: "Includes Workday repeaters",
	},
	{ key: "documents", label: "Resume & Cover Letter" },
	{ key: "workAuthEeo", label: "Work Authorization & EEO" },
	{ key: "customQa", label: "Custom Q&A Dictionary" },
];

export function SidePanelApp() {
	const [initialLoading, setInitialLoading] = useState(true);
	const [profile, setProfile] = useState<CandidateProfile | null>(null);
	const [dictionaryEntries, setDictionaryEntries] = useState<DictionaryEntry[]>([]);
	const [history, setHistory] = useState<HistoryStore | null>(null);
	const [settings, setSettings] = useState<ExtensionSettings | null>(null);
	const [tabId, setTabId] = useState<number | null>(null);
	const [tabUrl, setTabUrl] = useState<string>("");
	const [customOriginPattern, setCustomOriginPattern] = useState<string | null>(null);
	const [needsPermission, setNeedsPermission] = useState(false);
	const [permissionState, setPermissionState] = useState<PermissionRequestState>("idle");
	const [permissionError, setPermissionError] = useState<string | null>(null);
	const [scan, setScan] = useState<FrameScanSummary | null>(null);
	const [scanning, setScanning] = useState(false);
	const [filling, setFilling] = useState(false);
	const [canUndo, setCanUndo] = useState(false);
	const [undoableFieldCount, setUndoableFieldCount] = useState(0);
	const [undoing, setUndoing] = useState(false);
	const [lastEditedFieldId, setLastEditedFieldId] = useState<string | null>(null);
	const [lastEditedTick, setLastEditedTick] = useState(0);
	const [progress, setProgress] = useState<{ completed: number; total: number; label: string }>({
		completed: 0,
		total: 0,
		label: "",
	});
	const [missingFields, setMissingFields] = useState<DetectedField[]>([]);
	const [keywordsExpanded, setKeywordsExpanded] = useState(false);
	const [categoriesExpanded, setCategoriesExpanded] = useState(false);
	const [categoryOverrides, setCategoryOverrides] = useState<Partial<AutofillCategories> | null>(
		null,
	);
	const [savingJob, setSavingJob] = useState(false);
	const [swappingResume, setSwappingResume] = useState(false);
	const [markingSubmitted, setMarkingSubmitted] = useState(false);
	const [queueState, setQueueState] = useState<QueueState>(() => QueueStateSchema.parse({}));
	const [queueActionBusy, setQueueActionBusy] = useState(false);
	const swappingResumeRef = useRef(false);
	const markingSubmittedRef = useRef(false);
	const queueActionBusyRef = useRef(false);
	const activeTabIdRef = useRef<number | null>(null);
	const scanRef = useRef<FrameScanSummary | null>(null);
	const topFrameGateRef = useRef<GateState | null>(null);
	const fillingFrameIdRef = useRef<number | null>(null);
	const activeCanonicalUrlRef = useRef<string>("");
	const scanRequestIdRef = useRef(0);
	const handledFillRunIdsRef = useRef<Set<string>>(new Set());
	const categoryOverridesRef = useRef<Partial<AutofillCategories> | null>(null);
	const activeCategoryCountRef = useRef<number>(SIDE_PANEL_CATEGORY_ITEMS.length);
	const [toast, setToast] = useState<{
		message: string;
		variant: ToastVariant;
	} | null>(null);
	const [activeTab, setActiveTab] = useState<"autofill" | "profile">("autofill");
	const sidepanelMainRef = useRef<HTMLElement>(null);
	const profileTabPanelRef = useRef<HTMLDivElement>(null);
	const { requestFocus: requestProfileTabFocus } = useTransitionFocus({
		targetRef: profileTabPanelRef,
		transitionKey: activeTab,
		preventScroll: true,
	});

	const updateScan = useCallback((next: FrameScanSummary | null) => {
		scanRef.current = next;
		setScan(next);
	}, []);

	const themeMode = settings?.theme;
	useEffect(() => {
		if (!themeMode) return;
		return subscribeToSystemTheme(themeMode);
	}, [themeMode]);

	const loadStores = useCallback(async () => {
		try {
			const [p, d, h, s, q] = await Promise.all([
				localStore.getProfile(),
				localStore.getDictionary(),
				localStore.getHistory(),
				localStore.getSettings(),
				localStore.getQueueState(),
			]);
			setProfile(p);
			setDictionaryEntries(d.entries);
			setHistory(h);
			setSettings(s);
			setQueueState(q);
			applyDocumentTheme(s.theme);
		} finally {
			setInitialLoading(false);
		}
	}, []);

	const handleFillComplete = useCallback(
		(message: FillCompleteMessage, sender?: { tabId?: number; frameId?: number }) => {
			const senderTabId = sender?.tabId ?? message.tabId;
			const resolvedFrameId =
				typeof sender?.frameId === "number" ? sender.frameId : message.frameId;
			const previousScan = scanRef.current;
			const isFrameMatch =
				previousScan === null ||
				typeof resolvedFrameId !== "number" ||
				previousScan.frameId === resolvedFrameId;
			const matchesFillingFrame =
				typeof resolvedFrameId === "number" &&
				fillingFrameIdRef.current !== null &&
				fillingFrameIdRef.current === resolvedFrameId;

			if (!isFrameMatch && !matchesFillingFrame) {
				return;
			}

			if (message.fillRunId) {
				if (handledFillRunIdsRef.current.has(message.fillRunId)) {
					return;
				}
				handledFillRunIdsRef.current.add(message.fillRunId);
			}
			fillingFrameIdRef.current = null;
			setFilling(false);

			if (isFrameMatch) {
				if (typeof message.canUndo === "boolean") {
					setCanUndo(message.canUndo);
					if (!message.canUndo) {
						setUndoableFieldCount(0);
					}
				}
				if (typeof message.undoableFieldCount === "number") {
					setUndoableFieldCount(message.undoableFieldCount);
				}
				if (message.summary) {
					const merged = mergePushedScanResult({
						currentScan: previousScan,
						activeTabId: activeTabIdRef.current,
						incoming: message.summary,
						senderTabId,
						senderFrameId: resolvedFrameId,
						topFrameGate: topFrameGateRef.current,
					});
					if (merged) {
						if (merged.frameId === 0) {
							topFrameGateRef.current = {
								hasCaptcha: Boolean(merged.hasCaptcha),
								hasLoginWall: Boolean(merged.hasLoginWall),
								gateSeverity: resolveEffectiveGateSeverity(merged),
								gateReasons: [...(merged.gateReasons ?? [])],
							};
						}
						updateScan(merged);
						setMissingFields(merged.fields.filter(isMissingRequiredField));
					}
				} else {
					setMissingFields(
						message.missingFields.map((field) =>
							typeof resolvedFrameId === "number" ? { ...field, frameId: resolvedFrameId } : field,
						),
					);
				}
			}
			const nextToast = buildFillCompleteToast(message, {
				activeCategoryCount: activeCategoryCountRef.current,
			});
			setToast({ message: nextToast.message, variant: nextToast.variant });
			const hasStorageChangeListener =
				typeof chrome !== "undefined" &&
				typeof chrome.storage?.onChanged?.addListener === "function";
			if (nextToast.shouldReloadStores && !hasStorageChangeListener) {
				void loadStores();
			}
		},
		[loadStores, updateScan],
	);

	const scanActiveTab = useCallback(async () => {
		if (typeof chrome === "undefined" || !chrome.tabs?.query) return;
		const requestId = ++scanRequestIdRef.current;
		const isStale = () => requestId !== scanRequestIdRef.current;
		setScanning(true);
		try {
			const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
			if (isStale()) return;

			const activeId = tab?.id ?? null;
			const activeUrl = tab?.url ?? "";
			const canonicalUrl = activeUrl ? normalizeCanonicalUrl(activeUrl) : "";
			const tabContextChanged =
				activeTabIdRef.current !== activeId || activeCanonicalUrlRef.current !== canonicalUrl;

			activeTabIdRef.current = activeId;
			activeCanonicalUrlRef.current = canonicalUrl;
			setTabId(activeId);
			setTabUrl(activeUrl);

			if (tabContextChanged) {
				setLastEditedFieldId(null);
				setLastEditedTick(0);
				setProgress({ completed: 0, total: 0, label: "" });
				fillingFrameIdRef.current = null;
				setFilling(false);
				setCanUndo(false);
				setUndoableFieldCount(0);
				setPermissionState("idle");
				setPermissionError(null);
				categoryOverridesRef.current = null;
				setCategoryOverrides(null);
				topFrameGateRef.current = null;
				updateScan(null);
				setMissingFields([]);
			}

			const urlKind = activeId && activeUrl ? classifyTabUrl(activeUrl) : "unsupported";
			if (urlKind !== "https") {
				setCustomOriginPattern(null);
				setNeedsPermission(false);
				setPermissionState("idle");
				setPermissionError(null);
				setCanUndo(false);
				setUndoableFieldCount(0);
				topFrameGateRef.current = null;
				updateScan(null);
				setMissingFields([]);
				return;
			}

			if (tabContextChanged && typeof chrome.runtime?.sendMessage === "function") {
				try {
					const overrideRes = (await chrome.runtime.sendMessage({
						type: "GET_TAB_CATEGORY_OVERRIDES",
						tabId: activeId,
						url: activeUrl,
					})) as { ok?: boolean; overrides?: Partial<AutofillCategories> | null } | undefined;
					if (isStale()) return;
					if (overrideRes && typeof overrideRes === "object" && "overrides" in overrideRes) {
						const hydrated =
							overrideRes.overrides && Object.keys(overrideRes.overrides).length > 0
								? overrideRes.overrides
								: null;
						categoryOverridesRef.current = hydrated;
						setCategoryOverrides(hydrated);
					}
				} catch {
					// Fall back cleanly to saved defaults if session overrides cannot be hydrated.
				}
			}

			const originPattern = getHttpsOriginPattern(activeUrl);
			setCustomOriginPattern(originPattern);

			if (!isBuiltinHost(activeUrl) && originPattern && chrome.permissions?.contains) {
				const hasPerm = await chrome.permissions.contains({ origins: [originPattern] });
				if (isStale()) return;
				if (!hasPerm) {
					try {
						const embeddedResponse = (await chrome.runtime.sendMessage({
							type: "SCAN_FRAME",
							tabId: activeId,
						})) as PipoMessage | undefined;
						if (isStale()) return;
						const hasEmbeddedAtsFrame =
							embeddedResponse?.type === "SCAN_RESULT" &&
							(typeof embeddedResponse.tabId !== "number" || embeddedResponse.tabId === activeId) &&
							embeddedResponse.summary.frameId !== 0 &&
							(embeddedResponse.summary.fieldCount > 0 ||
								embeddedResponse.summary.atsPlatform !== "custom" ||
								embeddedResponse.summary.hasCaptcha ||
								embeddedResponse.summary.hasLoginWall);
						if (hasEmbeddedAtsFrame) {
							setNeedsPermission(false);
							topFrameGateRef.current = embeddedResponse.topFrameGate ?? null;
							setPermissionState("idle");
							setPermissionError(null);
							updateScan(embeddedResponse.summary);
							setMissingFields(embeddedResponse.summary.fields.filter(isMissingRequiredField));
							setCanUndo(Boolean(embeddedResponse.canUndo));
							setUndoableFieldCount(embeddedResponse.undoableFieldCount ?? 0);
							return;
						}
					} catch {
						// Fall through to custom-site permission prompt if background query fails.
					}
					if (isStale()) return;
					setNeedsPermission(true);
					setCanUndo(false);
					setUndoableFieldCount(0);
					topFrameGateRef.current = null;
					updateScan(null);
					setMissingFields([]);
					return;
				}
			}

			setNeedsPermission(false);
			setPermissionState("idle");
			setPermissionError(null);
			const response = (await chrome.runtime.sendMessage({
				type: "SCAN_FRAME",
				tabId: activeId,
			})) as PipoMessage | undefined;
			if (isStale()) return;

			if (
				response &&
				response.type === "SCAN_RESULT" &&
				(typeof response.tabId !== "number" || response.tabId === activeId)
			) {
				topFrameGateRef.current =
					response.topFrameGate ??
					(response.summary.frameId === 0
						? {
								hasCaptcha: Boolean(response.summary.hasCaptcha),
								hasLoginWall: Boolean(response.summary.hasLoginWall),
								gateSeverity: resolveEffectiveGateSeverity(response.summary),
								gateReasons: [...(response.summary.gateReasons ?? [])],
							}
						: null);
				updateScan(response.summary);
				setMissingFields(response.summary.fields.filter(isMissingRequiredField));
				setCanUndo(Boolean(response.canUndo));
				setUndoableFieldCount(response.undoableFieldCount ?? 0);
			} else {
				setCanUndo(false);
				setUndoableFieldCount(0);
				topFrameGateRef.current = null;
				updateScan(null);
				setMissingFields([]);
			}
		} catch {
			if (isStale()) return;
			setCanUndo(false);
			setUndoableFieldCount(0);
			topFrameGateRef.current = null;
			updateScan(null);
			setMissingFields([]);
		} finally {
			if (!isStale()) {
				setScanning(false);
			}
		}
	}, [updateScan]);

	useEffect(() => {
		void loadStores();
		void scanActiveTab();

		if (typeof chrome === "undefined") return;
		const onMessage = (message: PipoMessage, sender?: chrome.runtime.MessageSender) => {
			if (!message || typeof message !== "object") return;
			if (
				message.type === "SCAN_RESULT" ||
				message.type === "FILL_PROGRESS" ||
				message.type === "FILL_COMPLETE" ||
				message.type === "SYNC_TAB_GATE_STATE" ||
				message.type === "SYNC_ELECTED_FRAME"
			) {
				const messageTabId = sender?.tab?.id ?? message.tabId;
				if (
					typeof messageTabId !== "number" ||
					activeTabIdRef.current === null ||
					messageTabId !== activeTabIdRef.current
				) {
					return;
				}
			}

			if (message.type === "SYNC_ELECTED_FRAME") {
				if (sender?.tab) return;
				const synced = applySyncedElectedFrame({
					activeTabId: activeTabIdRef.current,
					message,
				});
				if (!synced) return;
				topFrameGateRef.current = synced.topFrameGate;
				updateScan(synced.nextScan);
				setMissingFields(synced.nextScan.fields.filter(isMissingRequiredField));
				if (typeof message.canUndo === "boolean") {
					setCanUndo(message.canUndo);
					if (!message.canUndo) {
						setUndoableFieldCount(0);
					}
				}
				if (typeof message.undoableFieldCount === "number") {
					setUndoableFieldCount(message.undoableFieldCount);
				}
				if (message.editedFieldId) {
					setLastEditedFieldId(message.editedFieldId);
					setLastEditedTick((t) => t + 1);
				}
			} else if (message.type === "SCAN_RESULT") {
				const previousScan = scanRef.current;
				const merged = mergePushedScanResult({
					currentScan: previousScan,
					activeTabId: activeTabIdRef.current,
					incoming: message.summary,
					senderTabId: sender?.tab?.id ?? message.tabId,
					senderFrameId: sender?.frameId,
					topFrameGate: topFrameGateRef.current,
				});
				if (!merged) return;
				if (merged.frameId === 0) {
					topFrameGateRef.current = {
						hasCaptcha: Boolean(merged.hasCaptcha),
						hasLoginWall: Boolean(merged.hasLoginWall),
						gateSeverity: resolveEffectiveGateSeverity(merged),
						gateReasons: [...(merged.gateReasons ?? [])],
					};
				}
				updateScan(merged);
				setMissingFields(merged.fields.filter(isMissingRequiredField));
				if (typeof message.canUndo === "boolean") {
					setCanUndo(message.canUndo);
					if (!message.canUndo) {
						setUndoableFieldCount(0);
					}
				}
				if (typeof message.undoableFieldCount === "number") {
					setUndoableFieldCount(message.undoableFieldCount);
				}
				if (message.editedFieldId) {
					setLastEditedFieldId(message.editedFieldId);
					setLastEditedTick((t) => t + 1);
				}
			} else if (message.type === "SYNC_TAB_GATE_STATE") {
				const synced = applySyncedTabGateState({
					currentScan: scanRef.current,
					activeTabId: activeTabIdRef.current,
					message,
				});
				if (!synced) return;
				topFrameGateRef.current = synced.topFrameGate;
				if (synced.nextScan) {
					updateScan(synced.nextScan);
				}
			} else if (message.type === "FILL_PROGRESS") {
				const resolvedFrameId =
					typeof sender?.frameId === "number" ? sender.frameId : message.frameId;
				const currentScan = scanRef.current;
				const isAcceptedProgressFrame =
					typeof resolvedFrameId !== "number" ||
					currentScan === null ||
					currentScan.frameId === resolvedFrameId ||
					fillingFrameIdRef.current === resolvedFrameId ||
					(currentScan.frameId === 0 &&
						resolvedFrameId !== 0 &&
						(fillingFrameIdRef.current === null || fillingFrameIdRef.current === 0));
				if (!isAcceptedProgressFrame) return;
				if (typeof resolvedFrameId === "number") {
					fillingFrameIdRef.current = resolvedFrameId;
				}
				setFilling(true);
				setProgress({
					completed: message.completed,
					total: message.total,
					label: message.currentLabel,
				});
			} else if (message.type === "FILL_COMPLETE") {
				handleFillComplete(message, {
					tabId: sender?.tab?.id ?? message.tabId,
					frameId: sender?.frameId,
				});
			}
		};

		const onStorageChanged = (
			changes: Record<string, chrome.storage.StorageChange>,
			areaName: string,
		) => {
			if (areaName !== "local") return;
			if (STORAGE_KEYS.profile in changes) {
				void localStore.getProfile().then(setProfile);
			}
			if (STORAGE_KEYS.dictionary in changes) {
				void localStore.getDictionary().then((d) => setDictionaryEntries(d.entries));
			}
			if (STORAGE_KEYS.history in changes) {
				void localStore.getHistory().then(setHistory);
			}
			if (STORAGE_KEYS.settings in changes) {
				void localStore.getSettings().then((s) => {
					setSettings(s);
					applyDocumentTheme(s.theme);
				});
			}
			if (STORAGE_KEYS.queueState in changes) {
				const queueChange = changes[STORAGE_KEYS.queueState];
				const parsed =
					queueChange?.newValue !== undefined
						? QueueStateSchema.safeParse(queueChange.newValue)
						: null;
				if (parsed?.success) {
					setQueueState(parsed.data);
				} else {
					void localStore.getQueueState().then(setQueueState);
				}
			}
		};

		let pendingUrlScanTimer: ReturnType<typeof setTimeout> | null = null;
		const clearPendingUrlScan = () => {
			if (pendingUrlScanTimer !== null) {
				clearTimeout(pendingUrlScanTimer);
				pendingUrlScanTimer = null;
			}
		};

		const onTabActivated = () => {
			clearPendingUrlScan();
			void scanActiveTab();
		};

		const onTabUpdated = (
			_id: number,
			changeInfo: { status?: string; url?: string },
			tab: chrome.tabs.Tab,
		) => {
			if (!tab.active) return;
			if (changeInfo.status === "complete") {
				clearPendingUrlScan();
				void scanActiveTab();
				return;
			}
			if (typeof changeInfo.url === "string") {
				if (tab.status === "loading" || changeInfo.status === "loading") {
					clearPendingUrlScan();
					return;
				}
				clearPendingUrlScan();
				pendingUrlScanTimer = setTimeout(() => {
					pendingUrlScanTimer = null;
					void scanActiveTab();
				}, 100);
			}
		};

		chrome.runtime?.onMessage?.addListener(onMessage);
		chrome.storage?.onChanged?.addListener(onStorageChanged);
		chrome.tabs?.onActivated?.addListener(onTabActivated);
		chrome.tabs?.onUpdated?.addListener(onTabUpdated);

		let sidePanelPort: chrome.runtime.Port | null = null;
		if (typeof chrome.runtime?.connect === "function") {
			try {
				sidePanelPort = chrome.runtime.connect({ name: "pipoapply-sidepanel" });
				sidePanelPort.onMessage.addListener((msg: { type?: string; message?: string }) => {
					if (msg?.type === "CLOSE_SIDEPANEL") {
						window.close();
					} else if (msg?.type === "COMMAND_ERROR" && typeof msg.message === "string") {
						setToast({ message: msg.message, variant: "danger" });
					}
				});

				const registerWindowId = async () => {
					try {
						let windowId: number | undefined;
						if (typeof chrome.windows?.getCurrent === "function") {
							const currentWindow = await chrome.windows.getCurrent();
							windowId = currentWindow?.id;
						}
						if (typeof windowId !== "number" && typeof chrome.tabs?.query === "function") {
							const [activeTabInfo] = await chrome.tabs.query({
								active: true,
								currentWindow: true,
							});
							windowId = activeTabInfo?.windowId;
						}
						if (typeof windowId === "number") {
							sidePanelPort?.postMessage({ type: "REGISTER_SIDEPANEL", windowId });
						}
					} catch {
						// Ignore if window lookup is unavailable.
					}
				};
				void registerWindowId();
			} catch {
				sidePanelPort = null;
			}
		}

		return () => {
			clearPendingUrlScan();
			chrome.runtime?.onMessage?.removeListener(onMessage);
			chrome.storage?.onChanged?.removeListener(onStorageChanged);
			chrome.tabs?.onActivated?.removeListener(onTabActivated);
			chrome.tabs?.onUpdated?.removeListener(onTabUpdated);
			sidePanelPort?.disconnect();
		};
	}, [handleFillComplete, loadStores, scanActiveTab, updateScan]);

	const duplicate = useMemo(() => {
		if (!history || !tabUrl) {
			return { matchType: "none" as const, matchedBy: null, matchedEntry: null };
		}
		return findDuplicateApplication(
			{ url: tabUrl, company: scan?.company, role: scan?.role },
			history.entries,
		);
	}, [history, tabUrl, scan]);

	const activeVariant = useMemo(() => {
		if (!profile) return null;
		return (
			profile.variants.find((v) => v.id === profile.activeVariantId) ?? profile.variants[0] ?? null
		);
	}, [profile]);

	const matchByVariantId = useMemo(() => {
		const map = new Map<string, ResumeMatchResult>();
		if (!profile) return map;
		const jd = scan?.jobDescription ?? "";
		for (const variant of profile.variants) {
			map.set(variant.id, scoreResumeAgainstJd(jd, variant));
		}
		return map;
	}, [profile, scan?.jobDescription]);

	const activeVariantMatch = useMemo<ResumeMatchResult | null>(() => {
		if (!activeVariant) return null;
		return (
			matchByVariantId.get(activeVariant.id) ??
			scoreResumeAgainstJd(scan?.jobDescription ?? "", activeVariant)
		);
	}, [activeVariant, matchByVariantId, scan?.jobDescription]);

	const matchedEntryStatus = duplicate.matchedEntry?.status ?? null;
	const isJobBookmarked = matchedEntryStatus === "saved";
	const isJobTracked = matchedEntryStatus !== null;
	const matchedStatusLabel = matchedEntryStatus
		? matchedEntryStatus.charAt(0).toUpperCase() + matchedEntryStatus.slice(1)
		: null;

	const readiness = useMemo(
		() =>
			evaluateFillReadiness({
				profile,
				hasCaptcha: Boolean(scan?.hasCaptcha),
				hasLoginWall: Boolean(scan?.hasLoginWall),
				gateSeverity: scan?.gateSeverity,
			}),
		[profile, scan?.hasCaptcha, scan?.hasLoginWall, scan?.gateSeverity],
	);
	const profileStrength = readiness.profileStrength;
	const emptyProfile = useMemo(() => isEmptyProfile(profile), [profile]);
	const canFillProfile = readiness.canFillProfile;
	const isBlockedByGate = readiness.isBlockedByGate;

	const savedCategories = settings?.autofillCategories ?? DEFAULT_AUTOFILL_CATEGORIES;
	const effectiveCategories = useMemo<AutofillCategories>(
		() => ({
			...savedCategories,
			...categoryOverrides,
		}),
		[savedCategories, categoryOverrides],
	);
	const activeCategoryCount = useMemo(
		() => SIDE_PANEL_CATEGORY_ITEMS.filter((item) => effectiveCategories[item.key]).length,
		[effectiveCategories],
	);
	activeCategoryCountRef.current = activeCategoryCount;
	const hasNoActiveCategories = activeCategoryCount === 0;
	const hasCategoryOverrides = useMemo(
		() =>
			SIDE_PANEL_CATEGORY_ITEMS.some(
				(item) => effectiveCategories[item.key] !== savedCategories[item.key],
			),
		[effectiveCategories, savedCategories],
	);

	const syncCategoryOverridesToBackground = useCallback(
		(nextOverrides: Partial<AutofillCategories> | null) => {
			const currentTabId = activeTabIdRef.current;
			if (
				typeof currentTabId !== "number" ||
				typeof chrome === "undefined" ||
				typeof chrome.runtime?.sendMessage !== "function"
			) {
				return;
			}
			void chrome.runtime
				.sendMessage({
					type: "SET_TAB_CATEGORY_OVERRIDES",
					tabId: currentTabId,
					url: tabUrl || undefined,
					overrides: nextOverrides,
				})
				.catch(() => {
					// Ignore if background worker or session storage is unavailable.
				});
		},
		[tabUrl],
	);

	const handleToggleCategory = (key: AutofillCategoryKey) => {
		const prev = categoryOverridesRef.current;
		const currentValue = prev?.[key] ?? savedCategories[key];
		const nextValue = !currentValue;
		const next: Partial<AutofillCategories> = { ...(prev ?? {}), [key]: nextValue };
		if (nextValue === savedCategories[key]) {
			delete next[key];
		}
		const resolved = Object.keys(next).length > 0 ? next : null;
		categoryOverridesRef.current = resolved;
		setCategoryOverrides(resolved);
		syncCategoryOverridesToBackground(resolved);
	};

	const handleResetCategories = () => {
		categoryOverridesRef.current = null;
		setCategoryOverrides(null);
		syncCategoryOverridesToBackground(null);
	};

	const handleEnableAllCategoriesForTab = () => {
		const next: Partial<AutofillCategories> = {};
		for (const item of SIDE_PANEL_CATEGORY_ITEMS) {
			if (!savedCategories[item.key]) {
				next[item.key] = true;
			}
		}
		const resolved = Object.keys(next).length > 0 ? next : null;
		categoryOverridesRef.current = resolved;
		setCategoryOverrides(resolved);
		syncCategoryOverridesToBackground(resolved);
	};

	const handleToggleTheme = async () => {
		if (!settings) return;
		const nextTheme = nextThemeMode(settings.theme);
		const updated: ExtensionSettings = { ...settings, theme: nextTheme };
		await localStore.setSettings(updated);
		setSettings(updated);
		applyDocumentTheme(nextTheme);
	};

	const handleOpenDashboard = (section?: string, sectionId?: ProfileStrengthSectionId) => {
		void openOrFocusDashboard({ section, sectionId });
	};

	const handleReportIssue = async () => {
		const reportInput = {
			tabUrl,
			atsPlatform: scan?.atsPlatform ?? null,
			fieldCount: scan?.fieldCount ?? 0,
			company: scan?.company ?? null,
			role: scan?.role ?? null,
		};
		const reportUrl = buildDiagnosticReportUrl(reportInput);
		const reportText = buildDiagnosticReportText(reportInput);

		if (typeof chrome !== "undefined" && chrome.tabs?.create) {
			try {
				await chrome.tabs.create({ url: reportUrl });
				return;
			} catch {
				// Fall back to copying diagnostic report text below.
			}
		}

		try {
			if (!navigator.clipboard?.writeText) {
				throw new Error("Clipboard unavailable");
			}
			await navigator.clipboard.writeText(reportText);
			setToast({
				message: "Copied diagnostic report to clipboard.",
				variant: "info",
			});
		} catch {
			setToast({
				message: "Could not open GitHub issue or copy diagnostic report.",
				variant: "danger",
			});
		}
	};

	// Synchronously calls chrome.permissions.request before any await to preserve user gesture.
	const handleAllowSite = () => {
		if (permissionState === "requesting" || !customOriginPattern) {
			return;
		}
		if (typeof chrome === "undefined" || !chrome.permissions?.request) {
			setPermissionState("error");
			setPermissionError(
				"Site permission prompt is unavailable in this browser context. Copy fields from Profile instead.",
			);
			return;
		}
		const originToGrant = customOriginPattern;
		const targetTabId = activeTabIdRef.current;
		const targetCanonicalUrl = activeCanonicalUrlRef.current;
		setPermissionState("requesting");
		setPermissionError(null);

		let requestPromise: Promise<boolean>;
		try {
			requestPromise = chrome.permissions.request({ origins: [originToGrant] });
		} catch (err) {
			setPermissionState("error");
			setPermissionError(
				err instanceof Error && err.message.trim()
					? err.message.trim()
					: "Could not request site access. Try again or copy fields from Profile.",
			);
			return;
		}

		requestPromise
			.then(async (granted) => {
				if (
					activeTabIdRef.current !== targetTabId ||
					activeCanonicalUrlRef.current !== targetCanonicalUrl
				) {
					return;
				}
				if (granted) {
					setPermissionState("idle");
					setPermissionError(null);
					setNeedsPermission(false);
					try {
						await chrome.runtime.sendMessage({
							type: "REGISTER_CUSTOM_ORIGIN_SCRIPT",
							origin: originToGrant,
						});
					} catch {
						// Background permissions.onAdded listener will also handle registration.
					}
					void scanActiveTab();
				} else {
					setPermissionState("denied");
					setPermissionError(null);
				}
			})
			.catch((err: unknown) => {
				if (
					activeTabIdRef.current !== targetTabId ||
					activeCanonicalUrlRef.current !== targetCanonicalUrl
				) {
					return;
				}
				setPermissionState("error");
				setPermissionError(
					err instanceof Error && err.message.trim()
						? err.message.trim()
						: "Could not request site access. Try again or copy fields from Profile.",
				);
			});
	};

	const handleVariantChange = async (variantId: string) => {
		if (!profile) return;
		const next: CandidateProfile = { ...profile, activeVariantId: variantId || null };
		await localStore.setProfile(next);
		setProfile(next);
	};

	const handleFillPage = async (options?: {
		ignoreGate?: boolean;
		replaceDocuments?: boolean;
	}) => {
		const ignoreGate = Boolean(options?.ignoreGate);
		const replaceDocuments = Boolean(options?.replaceDocuments);
		if (isBlockedByGate && !ignoreGate) {
			return;
		}
		if (!canFillProfile) {
			setToast({
				message: readiness.profileBlockedReason ?? PROFILE_INCOMPLETE_NOTICE,
				variant: "info",
			});
			return;
		}
		if (activeCategoryCount === 0) {
			setToast({
				message: "Enable at least one autofill category before filling.",
				variant: "warning",
			});
			return;
		}
		if (!tabId || pageEligibility !== "ready" || typeof chrome === "undefined") {
			setToast({
				message:
					getFillDisabledHelper(pageEligibility) ??
					"Open a supported job application tab before filling.",
				variant: "info",
			});
			return;
		}
		const targetTabId = tabId;
		fillingFrameIdRef.current = scan?.frameId ?? null;
		setFilling(true);
		setProgress({ completed: 0, total: scan?.fieldCount ?? 0, label: "Starting..." });
		try {
			const response = (await chrome.runtime.sendMessage({
				type: "FILL_FRAME",
				tabId: targetTabId,
				frameId: scan?.frameId,
				variantId: activeVariant?.id ?? null,
				overwriteExisting: false,
				replaceDocuments,
				enabledCategories: effectiveCategories,
				...(ignoreGate ? { ignoreGate: true } : {}),
			})) as (PipoMessage | { ok?: boolean; error?: string }) | undefined;

			if (activeTabIdRef.current !== targetTabId) return;

			if (response && "type" in response && response.type === "FILL_COMPLETE") {
				handleFillComplete(response, {
					tabId: targetTabId,
					frameId: scanRef.current?.frameId ?? response.frameId,
				});
			} else if (!response) {
				fillingFrameIdRef.current = null;
				setFilling(false);
				setToast({
					message: "No fillable form responded on this tab. Click Refresh and try again.",
					variant: "danger",
				});
			} else {
				const errorMessage =
					typeof response === "object" &&
					"error" in response &&
					typeof response.error === "string" &&
					response.error.trim()
						? response.error.trim()
						: "Failed to start autofill.";
				fillingFrameIdRef.current = null;
				setFilling(false);
				setToast({
					message: errorMessage,
					variant: "danger",
				});
			}
		} catch (err) {
			if (activeTabIdRef.current !== targetTabId) return;
			fillingFrameIdRef.current = null;
			setFilling(false);
			setToast({
				message: err instanceof Error ? err.message : "Failed to start autofill.",
				variant: "danger",
			});
		}
	};

	const handleCancelFill = async () => {
		if (!tabId || typeof chrome === "undefined") return;
		const targetTabId = tabId;
		try {
			await chrome.runtime.sendMessage({
				type: "CANCEL_FILL",
				tabId: targetTabId,
				frameId: fillingFrameIdRef.current ?? scan?.frameId,
			});
		} catch {
			// Ensure the UI recovers even if the messaging channel rejects.
		} finally {
			if (activeTabIdRef.current === targetTabId) {
				fillingFrameIdRef.current = null;
				setFilling(false);
			}
		}
	};

	const handleUndoLastFill = async () => {
		if (!tabId || !canUndo || undoing || filling || typeof chrome === "undefined") return;
		const targetTabId = tabId;
		setUndoing(true);
		try {
			const response = (await chrome.runtime.sendMessage({
				type: "UNDO_LAST_FILL",
				tabId: targetTabId,
				frameId: scan?.frameId,
			})) as
				| {
						ok?: boolean;
						restoredCount?: number;
						skippedCount?: number;
						totalCount?: number;
						notice?: string;
						canUndo?: boolean;
						summary?: FrameScanSummary;
						error?: string;
				  }
				| undefined;
			if (activeTabIdRef.current !== targetTabId) return;

			if (response?.ok) {
				setCanUndo(Boolean(response.canUndo));
				setUndoableFieldCount(0);
				if (response.summary) {
					const merged = mergePushedScanResult({
						currentScan: scanRef.current,
						activeTabId: activeTabIdRef.current,
						incoming: response.summary,
						senderTabId: targetTabId,
						senderFrameId: scanRef.current?.frameId ?? response.summary.frameId,
						topFrameGate: topFrameGateRef.current,
					});
					if (merged) {
						updateScan(merged);
						setMissingFields(merged.fields.filter(isMissingRequiredField));
					}
				}
				const restored = response.restoredCount;
				const skipped = response.skippedCount ?? 0;
				const total =
					response.totalCount ?? (typeof restored === "number" ? restored + skipped : 0);
				const toastMessage =
					typeof restored === "number"
						? skipped > 0
							? `Restored ${restored} of ${total} fields (${skipped} skipped).`
							: `Restored ${restored} ${restored === 1 ? "field" : "fields"} from the last fill run.`
						: (response.notice ?? "Restored fields from the last fill run.");
				setToast({
					message: toastMessage,
					variant: skipped > 0 ? "warning" : "success",
				});
			} else {
				setCanUndo(false);
				setUndoableFieldCount(0);
				setToast({
					message: response?.error ?? response?.notice ?? "No recent fill run to undo.",
					variant: response?.error ? "danger" : "info",
				});
			}
		} catch (err) {
			if (activeTabIdRef.current !== targetTabId) return;
			setToast({
				message: err instanceof Error ? err.message : "Failed to undo last fill.",
				variant: "danger",
			});
		} finally {
			if (activeTabIdRef.current === targetTabId) {
				setUndoing(false);
			}
		}
	};

	const handleFocusField = async (field: DetectedField) => {
		if (!tabId || typeof chrome === "undefined") return;
		await chrome.runtime.sendMessage({
			type: "FOCUS_FIELD",
			tabId,
			frameId: field.frameId ?? scan?.frameId,
			fieldId: field.fieldId,
			selector: field.selector,
		});
	};

	const handleConfirmFieldReview = async (field: DetectedField) => {
		setScan((prev) => {
			if (!prev) return prev;
			const next = {
				...prev,
				fields: prev.fields.map((f) =>
					f.fieldId === field.fieldId
						? { ...f, needsReview: false, reviewStatus: "confirmed" as const }
						: f,
				),
			};
			scanRef.current = next;
			return next;
		});

		if (!tabId || typeof chrome === "undefined") return;
		const targetTabId = tabId;
		const targetFrameId = field.frameId ?? scanRef.current?.frameId;
		try {
			const res = (await chrome.runtime.sendMessage({
				type: "CONFIRM_FIELD_REVIEW",
				tabId: targetTabId,
				frameId: targetFrameId,
				fieldId: field.fieldId,
				selector: field.selector,
			})) as { ok?: boolean; summary?: FrameScanSummary } | undefined;
			if (activeTabIdRef.current !== targetTabId) return;
			if (res?.ok && res.summary) {
				const merged = mergePushedScanResult({
					currentScan: scanRef.current,
					activeTabId: activeTabIdRef.current,
					incoming: res.summary,
					senderTabId: targetTabId,
					senderFrameId: targetFrameId,
					topFrameGate: topFrameGateRef.current,
				});
				if (merged) {
					updateScan(merged);
					setMissingFields(merged.fields.filter(isMissingRequiredField));
				}
			}
		} catch {
			// Optimistic update already applied.
		}
	};

	const handleAskPipoField = async (
		field: DetectedField,
	): Promise<{ ok: boolean; text?: string; error?: string; code?: string }> => {
		if (!tabId || typeof chrome === "undefined") {
			return { ok: false, error: "No active tab." };
		}
		const targetTabId = tabId;
		try {
			const aiRes = (await chrome.runtime.sendMessage({
				type: "ASK_AI_DRAFT",
				fieldId: field.fieldId,
				label: field.label || field.name || field.fieldId,
				maxLength: field.maxLength ?? null,
				jobTitle: scan?.role ?? "",
				company: scan?.company ?? "",
				jobDescriptionSnippet: scan?.jobDescription ?? "",
			})) as
				| {
						ok?: boolean;
						text?: string;
						truncated?: boolean;
						maxLength?: number;
						error?: string;
						code?: string;
				  }
				| undefined;

			if (!aiRes?.ok || !aiRes.text) {
				const err = aiRes?.error ?? "AI drafting failed.";
				if (activeTabIdRef.current === targetTabId) {
					setToast({ message: err, variant: "danger" });
				}
				return { ok: false, error: err, code: aiRes?.code };
			}

			const fillRes = (await chrome.runtime.sendMessage({
				type: "FILL_SINGLE_FIELD",
				tabId: targetTabId,
				frameId: field.frameId ?? scan?.frameId,
				fieldId: field.fieldId,
				selector: field.selector,
				value: aiRes.text,
				fillSource: "ai",
				needsReview: true,
				...(aiRes.truncated ? { truncated: true, attentionReason: "truncated" as const } : {}),
			})) as
				| { ok?: boolean; truncated?: boolean; originalLength?: number; maxLength?: number }
				| undefined;

			if (fillRes?.ok) {
				if (activeTabIdRef.current === targetTabId) {
					const label = field.label || field.fieldId;
					const wasTruncated = Boolean(aiRes.truncated || fillRes.truncated);
					const effectiveMaxLength = fillRes.maxLength ?? aiRes.maxLength ?? field.maxLength;
					setToast({
						message: wasTruncated
							? effectiveMaxLength
								? `Pipo drafted "${label}" (trimmed to ${effectiveMaxLength} chars) — review before submitting.`
								: `Pipo drafted "${label}" (trimmed to max length) — review before submitting.`
							: `Pipo drafted "${label}" — review before submitting.`,
						variant: "warning",
					});
				}
				return { ok: true, text: aiRes.text };
			}
			const fillErr = "Could not fill drafted text into page field.";
			if (activeTabIdRef.current === targetTabId) {
				setToast({ message: fillErr, variant: "danger" });
			}
			return { ok: false, error: fillErr };
		} catch (err) {
			const msg = err instanceof Error ? err.message : "AI drafting failed.";
			if (activeTabIdRef.current === targetTabId) {
				setToast({ message: msg, variant: "danger" });
			}
			return { ok: false, error: msg };
		}
	};

	const detectedCoverLetterFileField = useMemo(() => {
		const fields = scan?.fields ?? [];
		return (
			fields.find(
				(f) =>
					f.kind === "file" &&
					(f.fileCategory !== undefined
						? f.fileCategory === "cover_letter"
						: isCoverLetterFileField(f)),
			) ?? null
		);
	}, [scan?.fields]);

	const detectedCoverLetterTextField = useMemo(() => {
		const fields = scan?.fields ?? [];
		return (
			fields.find(
				(f) =>
					(f.kind === "textarea" || f.kind === "text") &&
					/\bcover\s*letter\b/i.test(`${f.normalizedLabel} ${f.label} ${f.name} ${f.id}`),
			) ?? null
		);
	}, [scan?.fields]);

	const isAiConfigured = useMemo(() => {
		if (!settings || settings.aiProvider === "none") return false;
		const provider = settings.aiProvider;
		if (provider === "ollama" || provider === "openai-compat") {
			return true;
		}
		return Boolean(settings.apiKeys[provider]?.trim());
	}, [settings]);

	const handleGenerateCoverLetter = async (
		tone: CoverLetterTone,
	): Promise<{ ok: boolean; text?: string; error?: string; code?: string }> => {
		if (typeof chrome === "undefined") {
			return { ok: false, error: "Extension messaging unavailable." };
		}
		try {
			const res = (await chrome.runtime.sendMessage({
				type: "ASK_AI_COVER_LETTER",
				company: scan?.company ?? "",
				role: scan?.role ?? "",
				jobDescription: scan?.jobDescription ?? "",
				tone,
				variantId: activeVariant?.id ?? null,
			})) as { ok?: boolean; text?: string; error?: string; code?: string } | undefined;

			if (!res?.ok || !res.text) {
				const errMsg = res?.error ?? "AI cover letter generation failed.";
				return { ok: false, error: errMsg, code: res?.code };
			}
			return { ok: true, text: res.text };
		} catch (err) {
			const msg = err instanceof Error ? err.message : "AI cover letter generation failed.";
			return { ok: false, error: msg };
		}
	};

	const handleAttachCoverLetterPdf = async (
		payload: ResumeFilePayload,
		targetField?: DetectedField | null,
		replacedCharCount = 0,
	): Promise<{
		ok: boolean;
		status?: "attached" | "already_same";
		info?: string;
		error?: string;
	}> => {
		if (!tabId || typeof chrome === "undefined") {
			return { ok: false, error: "No active tab." };
		}
		const targetTabId = tabId;
		try {
			const res = (await chrome.runtime.sendMessage({
				type: "ATTACH_GENERATED_FILE",
				tabId: targetTabId,
				frameId: targetField?.frameId ?? scan?.frameId,
				...(targetField?.fieldId ? { fieldId: targetField.fieldId } : {}),
				...(targetField?.selector ? { selector: targetField.selector } : {}),
				targetKind: "cover_letter",
				fileName: payload.fileName,
				mimeType: payload.mimeType,
				base64Chunks: payload.base64Chunks,
			})) as
				| {
						ok?: boolean;
						status?: "attached" | "already_same" | "failed";
						fileName?: string;
						error?: string;
				  }
				| undefined;

			if (res?.ok && res.status === "attached") {
				if (activeTabIdRef.current === targetTabId) {
					const attachedName = res.fileName ?? payload.fileName;
					setToast(
						replacedCharCount > 0
							? {
									message: `Attached ${attachedName} (${replacedCharCount} unsupported ${replacedCharCount === 1 ? "character" : "characters"} replaced with '?').`,
									variant: "warning",
								}
							: {
									message: `Attached ${attachedName} to the cover letter field.`,
									variant: "success",
								},
					);
				}
				return { ok: true, status: "attached" };
			}
			if (res?.ok && res.status === "already_same") {
				const infoMsg = `${res.fileName ?? payload.fileName} is already attached to the cover letter field.`;
				if (activeTabIdRef.current === targetTabId) {
					setToast({ message: infoMsg, variant: "info" });
				}
				return { ok: true, status: "already_same", info: infoMsg };
			}
			const errMsg = res?.error ?? "No cover letter upload field detected on this page.";
			return { ok: false, error: errMsg };
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Could not attach cover letter PDF.";
			return { ok: false, error: msg };
		}
	};

	const handleFillCoverLetterTextBox = async (
		text: string,
		targetField?: DetectedField | null,
	): Promise<{ ok: boolean; error?: string }> => {
		if (!tabId || typeof chrome === "undefined") {
			return { ok: false, error: "No active tab." };
		}
		const field = targetField ?? detectedCoverLetterTextField;
		if (!field) {
			const msg = "No cover letter text box detected on this page.";
			return { ok: false, error: msg };
		}
		const targetTabId = tabId;
		try {
			const fillRes = (await chrome.runtime.sendMessage({
				type: "FILL_SINGLE_FIELD",
				tabId: targetTabId,
				frameId: field.frameId ?? scan?.frameId,
				fieldId: field.fieldId,
				selector: field.selector,
				value: text,
				fillSource: "ai",
				needsReview: true,
			})) as
				| { ok?: boolean; truncated?: boolean; originalLength?: number; maxLength?: number }
				| undefined;

			if (fillRes?.ok) {
				if (activeTabIdRef.current === targetTabId) {
					const effectiveMaxLength = fillRes.maxLength ?? field.maxLength;
					setToast(
						fillRes.truncated
							? {
									message: effectiveMaxLength
										? `Filled cover letter text box (trimmed to ${effectiveMaxLength} chars) — review before submitting.`
										: "Filled cover letter text box (trimmed to max length) — review before submitting.",
									variant: "warning",
								}
							: {
									message: "Filled cover letter text box — review before submitting.",
									variant: "success",
								},
					);
				}
				return {
					ok: true,
					...(fillRes.truncated ? { truncated: true } : {}),
					...(fillRes.maxLength !== undefined ? { maxLength: fillRes.maxLength } : {}),
				};
			}
			const errMsg = "Could not fill cover letter text box on this page.";
			return { ok: false, error: errMsg };
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Could not fill cover letter text box.";
			return { ok: false, error: msg };
		}
	};

	const handleSaveFieldToDictionary = async (
		field: DetectedField,
	): Promise<{ ok: boolean; error?: string }> => {
		if (!tabId || typeof chrome === "undefined") {
			return { ok: false, error: "No active tab." };
		}
		const targetTabId = tabId;
		try {
			const readRes = (await chrome.runtime.sendMessage({
				type: "READ_FIELD_VALUE",
				tabId: targetTabId,
				frameId: field.frameId ?? scan?.frameId,
				fieldId: field.fieldId,
				selector: field.selector,
			})) as { ok?: boolean; value?: string } | undefined;

			const liveValue = readRes?.value?.trim() ?? "";
			if (!liveValue) {
				const msg = "Fill or select an answer on the page first before saving.";
				if (activeTabIdRef.current === targetTabId) {
					setToast({ message: msg, variant: "info" });
				}
				return { ok: false, error: msg };
			}

			const fieldTypeMap: Record<DetectedField["kind"], DictionaryFieldType> = {
				text: "text",
				textarea: "textarea",
				select: "select",
				combobox: "combobox",
				radio: "radio",
				checkbox: "checkbox",
				number: "number",
				date: "date",
				tel: "text",
				url: "text",
				email: "text",
				file: "text",
			};

			const saveRes = (await chrome.runtime.sendMessage({
				type: "SAVE_DICTIONARY_ENTRY",
				label: field.label || field.name || field.fieldId,
				answerValue: liveValue,
				fieldType: fieldTypeMap[field.kind] ?? "text",
			})) as { ok?: boolean; error?: string } | undefined;

			if (saveRes?.ok) {
				await loadStores();
				if (activeTabIdRef.current === targetTabId) {
					setToast({ message: "Saved answer to Dictionary.", variant: "success" });
				}
				return { ok: true };
			}
			const errMsg = saveRes?.error ?? "Failed to save to Dictionary.";
			if (activeTabIdRef.current === targetTabId) {
				setToast({ message: errMsg, variant: "danger" });
			}
			return { ok: false, error: errMsg };
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Failed to save to Dictionary.";
			if (activeTabIdRef.current === targetTabId) {
				setToast({ message: msg, variant: "danger" });
			}
			return { ok: false, error: msg };
		}
	};

	const handleSaveJob = async () => {
		if (!tabUrl || !isSafeHttpUrl(tabUrl) || typeof chrome === "undefined") {
			setToast({
				message: "Open a supported web page to save this job.",
				variant: "info",
			});
			return;
		}
		const jd = scan?.jobDescription?.trim() ?? "";
		const previousStatus = matchedEntryStatus;
		setSavingJob(true);
		try {
			const response = (await chrome.runtime.sendMessage({
				type: "LOG_APPLICATION",
				url: tabUrl,
				company: scan?.company ?? "",
				role: scan?.role ?? "",
				atsPlatform: scan?.atsPlatform ?? "custom",
				jobKey: scan?.jobKey ?? "",
				resumeVariantId: activeVariant?.id ?? null,
				status: duplicate.matchedEntry?.status ?? "saved",
				...(jd ? { jobDescription: jd } : {}),
				...(activeVariantMatch?.score !== null && activeVariantMatch?.score !== undefined
					? { matchScore: activeVariantMatch.score }
					: {}),
			})) as { ok?: boolean; error?: string } | undefined;
			if (response?.ok) {
				await loadStores();
				setToast({
					message:
						previousStatus === null
							? "Job saved to History."
							: previousStatus === "saved"
								? "Saved job updated in History."
								: "Application details updated in History.",
					variant: "success",
				});
				return;
			}
			setToast({
				message: response?.error ?? "Failed to save job.",
				variant: "danger",
			});
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to save job.",
				variant: "danger",
			});
		} finally {
			setSavingJob(false);
		}
	};

	const isQueueActiveOrPaused = isQueueSessionActive(queueState);
	const queuePreflight = useMemo(
		() => evaluateQueueStartPreflight({ profile, settings }),
		[profile, settings],
	);
	const matchedQueueTab = useMemo(
		() =>
			isQueueActiveOrPaused
				? findMatchingQueueItem(queueState, {
						tabId,
						url: tabUrl,
						jobKey: scan?.jobKey,
					})
				: null,
		[isQueueActiveOrPaused, queueState, tabId, tabUrl, scan?.jobKey],
	);
	const matchedQueueItem = matchedQueueTab?.item ?? null;
	const nextQueueItem = useMemo(
		() =>
			isQueueActiveOrPaused ? findNextQueueItem(queueState, matchedQueueItem?.id ?? null) : null,
		[isQueueActiveOrPaused, queueState, matchedQueueItem?.id],
	);
	const queueDisplayPosition = matchedQueueTab
		? matchedQueueTab.index + 1
		: Math.min(queueState.items.length, Math.max(1, queueState.activeIndex + 1));

	const sendQueueAction = async (
		message: PipoMessage,
		fallbackError: string,
	): Promise<QueueState | null> => {
		if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
			setToast({ message: fallbackError, variant: "danger" });
			return null;
		}
		const response = (await chrome.runtime.sendMessage(message)) as
			| { ok?: boolean; state?: unknown; error?: string }
			| undefined;
		if (response?.ok && response.state) {
			const parsed = QueueStateSchema.safeParse(response.state);
			if (parsed.success) {
				setQueueState(parsed.data);
				return parsed.data;
			}
		}
		setToast({ message: response?.error ?? fallbackError, variant: "danger" });
		return null;
	};

	const handleQueueStripAction = async (action: "next" | "skip" | "pause" | "resume") => {
		if (queueActionBusyRef.current) return;
		queueActionBusyRef.current = true;
		setQueueActionBusy(true);
		try {
			if (action === "next") {
				if (!nextQueueItem) return;
				await sendQueueAction(
					{ type: "QUEUE_OPEN_ITEM_TAB", itemId: nextQueueItem.id },
					"Could not switch to the next queued job tab.",
				);
			} else if (action === "skip") {
				if (!matchedQueueItem) return;
				await sendQueueAction(
					{ type: "QUEUE_SKIP_ITEM", itemId: matchedQueueItem.id },
					"Could not skip this queued job.",
				);
			} else if (action === "pause") {
				await sendQueueAction({ type: "QUEUE_PAUSE" }, "Could not pause the queue.");
			} else {
				if (!queuePreflight.canStart) return;
				await sendQueueAction({ type: "QUEUE_RESUME" }, "Could not resume the queue.");
			}
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Could not update the queue.",
				variant: "danger",
			});
		} finally {
			queueActionBusyRef.current = false;
			setQueueActionBusy(false);
		}
	};

	const handleMarkSubmitted = async () => {
		if (
			markingSubmittedRef.current ||
			markingSubmitted ||
			!tabUrl ||
			!isSafeHttpUrl(tabUrl) ||
			typeof chrome === "undefined"
		) {
			return;
		}
		const targetTabId = tabId;
		const activeQueuedItem = matchedQueueItem;
		const existingEntryId = duplicate.matchedEntry?.id;
		const message: PipoMessage = existingEntryId
			? {
					type: "UPDATE_APPLICATION_STATUS",
					...(typeof tabId === "number" ? { tabId } : {}),
					entryId: existingEntryId,
					url: tabUrl,
					status: "submitted",
				}
			: {
					type: "LOG_APPLICATION",
					...(typeof tabId === "number" ? { tabId } : {}),
					url: tabUrl,
					company: scan?.company ?? "",
					role: scan?.role ?? "",
					atsPlatform: scan?.atsPlatform ?? "custom",
					jobKey: scan?.jobKey ?? "",
					resumeVariantId: activeVariant?.id ?? null,
					status: "submitted",
					...(scan?.jobDescription ? { jobDescription: scan.jobDescription } : {}),
					...(activeVariantMatch?.score !== null && activeVariantMatch?.score !== undefined
						? { matchScore: activeVariantMatch.score }
						: {}),
				};

		markingSubmittedRef.current = true;
		setMarkingSubmitted(true);
		try {
			const response = (await chrome.runtime.sendMessage(message)) as
				| { ok?: boolean; error?: string }
				| undefined;
			if (response?.ok) {
				let openedNextQueuedTab = false;
				if (isQueueActiveOrPaused && activeQueuedItem) {
					let latestQueueState = await localStore.getQueueState();
					const currentInStore = latestQueueState.items.find((i) => i.id === activeQueuedItem.id);
					if (currentInStore && currentInStore.status !== "submitted") {
						const reconciled = (await chrome.runtime.sendMessage({
							type: "QUEUE_MARK_SUBMITTED",
							itemId: activeQueuedItem.id,
						})) as { ok?: boolean; state?: unknown } | undefined;
						const parsed = reconciled?.state ? QueueStateSchema.safeParse(reconciled.state) : null;
						if (parsed?.success) {
							latestQueueState = parsed.data;
							setQueueState(parsed.data);
						}
					}
					const nextItem = findNextQueueItem(latestQueueState, activeQueuedItem.id);
					if (nextItem) {
						const opened = (await chrome.runtime.sendMessage({
							type: "QUEUE_OPEN_ITEM_TAB",
							itemId: nextItem.id,
						})) as { ok?: boolean; state?: unknown } | undefined;
						if (opened?.ok) {
							openedNextQueuedTab = true;
							const parsed = opened.state ? QueueStateSchema.safeParse(opened.state) : null;
							if (parsed?.success) {
								setQueueState(parsed.data);
							}
						}
					}
				}
				await loadStores();
				if (activeTabIdRef.current === targetTabId) {
					setToast({
						message: openedNextQueuedTab
							? "Marked submitted and moved to the next queued job."
							: "Marked application as Submitted.",
						variant: "success",
					});
				}
				return;
			}
			if (activeTabIdRef.current === targetTabId) {
				setToast({
					message: response?.error ?? "Failed to mark application as Submitted.",
					variant: "danger",
				});
			}
		} catch (err) {
			if (activeTabIdRef.current === targetTabId) {
				setToast({
					message: err instanceof Error ? err.message : "Failed to mark application as Submitted.",
					variant: "danger",
				});
			}
		} finally {
			markingSubmittedRef.current = false;
			setMarkingSubmitted(false);
		}
	};

	const canonicalTabUrl = useMemo(() => (tabUrl ? normalizeCanonicalUrl(tabUrl) : ""), [tabUrl]);
	const fieldAssistantKey = `${tabId ?? "none"}:${canonicalTabUrl}`;
	const currentStatus: PillStatus = duplicate.matchedEntry?.status ?? "not_logged";
	const ThemeIcon = settings?.theme === "dark" ? Moon : settings?.theme === "light" ? Sun : SunMoon;
	const progressPct =
		progress.total > 0 ? Math.min(100, Math.round((progress.completed / progress.total) * 100)) : 0;
	const pageEligibility = resolvePageEligibility({
		tabId,
		tabUrl,
		scanning,
		needsPermission,
		scan,
	});
	const isPageReady = pageEligibility === "ready";
	const pageDisabledHelper = getFillDisabledHelper(pageEligibility);
	const showStickyFooter =
		activeTab === "autofill" &&
		Boolean(profile) &&
		!emptyProfile &&
		pageEligibility !== "unsupported_url" &&
		pageEligibility !== "https_required";

	const handleSwapResumeOnPage = async () => {
		if (
			swappingResumeRef.current ||
			swappingResume ||
			!isPageReady ||
			!tabId ||
			!canFillProfile ||
			isBlockedByGate ||
			typeof chrome === "undefined"
		) {
			return;
		}
		const targetTabId = tabId;
		const fallbackFileName = activeVariant?.fileName || "resume.pdf";
		swappingResumeRef.current = true;
		setSwappingResume(true);
		try {
			const attachRes = (await chrome.runtime.sendMessage({
				type: "ATTACH_VAULT_RESUME",
				tabId: targetTabId,
				...(typeof scan?.frameId === "number" ? { frameId: scan.frameId } : {}),
				variantId: activeVariant?.id ?? null,
				kind: "resume",
			})) as
				| {
						ok?: boolean;
						status?: "attached" | "already_same" | "failed";
						fileName?: string;
						error?: string;
				  }
				| undefined;

			if (activeTabIdRef.current !== targetTabId) {
				return;
			}

			if (attachRes?.ok && attachRes.status === "attached") {
				setToast({
					message: `Attached ${attachRes.fileName ?? fallbackFileName} to the resume field.`,
					variant: "success",
				});
				return;
			}
			if (attachRes?.ok && attachRes.status === "already_same") {
				setToast({
					message: `${attachRes.fileName ?? fallbackFileName} is already attached to the resume field.`,
					variant: "info",
				});
				return;
			}
			setToast({
				message: attachRes?.error ?? "No resume upload field detected on this page.",
				variant: "danger",
			});
		} catch (err) {
			if (activeTabIdRef.current === targetTabId) {
				setToast({
					message: err instanceof Error ? err.message : "Failed to swap resume on page.",
					variant: "danger",
				});
			}
		} finally {
			swappingResumeRef.current = false;
			setSwappingResume(false);
		}
	};

	return (
		<div className="sidepanel-shell flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
			<header className="flex shrink-0 flex-nowrap items-center justify-between gap-1 border-b border-border bg-surface px-2 py-2">
				<div className="flex min-w-0 items-center gap-1">
					<h1 className="shrink-0 text-sm font-bold tracking-tight text-brand whitespace-nowrap">
						PipoApply
					</h1>
					<PrivacyBadge aiProvider={settings?.aiProvider} compact />
				</div>
				<div className="flex shrink-0 items-center gap-0.5">
					<Button
						variant="ghost"
						size="xs"
						aria-label="Report broken form"
						title="Report broken form"
						onClick={() => void handleReportIssue()}
						className="h-7! px-1!"
					>
						<Flag className="h-3.5 w-3.5" />
					</Button>
					<Button
						variant="ghost"
						size="xs"
						aria-label={`Theme: ${settings?.theme ?? "system"}`}
						title={`Theme: ${settings?.theme ?? "system"}`}
						onClick={handleToggleTheme}
						className="h-7! px-1!"
					>
						<ThemeIcon className="h-3.5 w-3.5" />
					</Button>
					<Button
						variant="secondary"
						size="xs"
						aria-label="Open Dashboard"
						rightIcon={<ExternalLink className="h-3 w-3" />}
						onClick={() => handleOpenDashboard()}
						className="h-7! px-1.5! whitespace-nowrap"
					>
						Dashboard
					</Button>
				</div>
			</header>

			<div className="flex min-h-0 flex-1 flex-col">
				<Tabs value={activeTab} onChange={setActiveTab} idPrefix="sidepanel">
					<nav
						aria-label="Side panel sections"
						className="shrink-0 border-b border-border bg-surface px-3 py-2"
					>
						<TabList aria-label="Side panel view" className="grid-cols-2">
							<Tab value="autofill">Autofill</Tab>
							<Tab value="profile">Profile</Tab>
						</TabList>
					</nav>

					<main
						ref={sidepanelMainRef}
						tabIndex={-1}
						className="scroll-safe-container sidepanel-main min-h-0 flex-1 space-y-3 overflow-y-auto p-3 focus:outline-none"
					>
						{toast ? (
							<Toast
								message={toast.message}
								variant={toast.variant}
								onDismiss={() => setToast(null)}
							/>
						) : null}

						<TabPanel ref={profileTabPanelRef} value="profile" className="space-y-3">
							<QuickCopyProfileTab
								profile={profile}
								activeVariant={activeVariant}
								onOpenDashboard={handleOpenDashboard}
								onCopied={(label) => setToast({ message: `Copied ${label}.`, variant: "success" })}
								onCopyError={() =>
									setToast({ message: "Could not copy to clipboard.", variant: "danger" })
								}
							/>
						</TabPanel>

						<TabPanel value="autofill" keepMounted className="space-y-3">
							<PageStatusCard
								eligibility={pageEligibility}
								tabUrl={tabUrl}
								scan={scan}
								scanning={scanning}
								savingJob={savingJob}
								canSaveJob={Boolean(tabUrl && isSafeHttpUrl(tabUrl))}
								isJobBookmarked={isJobBookmarked}
								isJobTracked={isJobTracked}
								matchedStatusLabel={matchedStatusLabel}
								permissionState={permissionState}
								permissionError={permissionError}
								canAllowSite={Boolean(customOriginPattern)}
								onSaveJob={() => void handleSaveJob()}
								onRescan={() => void scanActiveTab()}
								onAllowSite={handleAllowSite}
								onOpenProfile={() => {
									requestProfileTabFocus();
									setActiveTab("profile");
								}}
							/>

							<GateAlertBanner
								hasCaptcha={Boolean(scan?.hasCaptcha)}
								hasLoginWall={Boolean(scan?.hasLoginWall)}
								gateSeverity={scan?.gateSeverity ?? (isBlockedByGate ? "blocking" : "none")}
								scanning={scanning}
								filling={filling}
								canFillAnyway={isPageReady && Boolean(tabId) && !emptyProfile && canFillProfile}
								onRescan={() => void scanActiveTab()}
								onFillAnyway={() => void handleFillPage({ ignoreGate: true })}
							/>

							<DuplicateWarningBanner duplicate={duplicate} />

							{initialLoading ? (
								<Card padding="sm">
									{/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" loading skeleton for assistive technologies */}
									<div
										role="status"
										aria-label="Loading resume and profile"
										className="min-h-[104px] space-y-2.5 animate-pulse"
									>
										<span className="sr-only">Loading resume and profile...</span>
										<div className="h-3.5 w-32 rounded-[var(--radius-sm)] bg-subtle" />
										<div className="h-9 w-full rounded-[var(--radius-md)] bg-subtle" />
										<div className="flex items-center justify-between gap-2">
											<div className="h-4 w-1/2 rounded-[var(--radius-sm)] bg-subtle" />
											<div className="h-5 w-14 rounded-[var(--radius-sm)] bg-subtle" />
										</div>
										<div className="h-3.5 w-3/4 rounded-[var(--radius-sm)] bg-subtle" />
									</div>
								</Card>
							) : !profile || emptyProfile ? (
								<Card padding="md">
									<div className="space-y-3.5">
										<div className="space-y-1">
											<h2 className="text-sm font-semibold text-ink">
												Set up autofill in one step
											</h2>
											<p className="text-xs leading-relaxed text-ink-muted">
												Upload a {SUPPORTED_RESUME_FORMATS_TEXT} resume and confirm work
												authorization in one guided flow.
											</p>
										</div>
										<div className="space-y-2.5">
											<Button
												variant="primary"
												size="md"
												fullWidth
												leftIcon={<Compass className="h-4 w-4" />}
												onClick={() => handleOpenDashboard("onboarding")}
											>
												Start Guided Setup
											</Button>
											<div className="text-center">
												<button
													type="button"
													onClick={() => handleOpenDashboard("profile")}
													className="text-xs font-medium text-ink-muted underline underline-offset-2 hover:text-brand transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] rounded"
												>
													Open Profile
												</button>
											</div>
										</div>
									</div>
								</Card>
							) : !canFillProfile ? (
								profileStrength ? (
									<ProfileStrengthCard
										profile={profile}
										compact
										strengthOverride={profileStrength}
										onNavigate={(section, sectionId) => handleOpenDashboard(section, sectionId)}
									/>
								) : null
							) : (
								<>
									<Card padding="sm">
										{profile.variants.length > 0 ? (
											<>
												<Select
													label="Active Resume Variant"
													value={activeVariant?.id ?? ""}
													options={profile.variants.map((v) => {
														const match = matchByVariantId.get(v.id);
														const scoreSuffix =
															match && match.score !== null ? ` (${match.score}%)` : "";
														return { value: v.id, label: `${v.name}${scoreSuffix}` };
													})}
													onChange={(e) => void handleVariantChange(e.target.value)}
												/>
												{activeVariantMatch ? (
													<div className="mt-2.5 rounded-[var(--radius-sm)] border border-border bg-subtle/40 p-2">
														{activeVariantMatch.score !== null ? (
															<>
																<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
																	<div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
																		<Badge
																			variant={getMatchBadgeVariant(activeVariantMatch.score)}
																			data-match-band={activeVariantMatch.band}
																		>
																			{activeVariantMatch.band === "low"
																				? `${activeVariantMatch.score}% Low Match`
																				: `${activeVariantMatch.score}% Match`}
																		</Badge>
																		<span className="text-[11px] text-ink-muted whitespace-nowrap">
																			{activeVariantMatch.matchedKeywords.length}/
																			{activeVariantMatch.totalKeywords} keywords
																		</span>
																	</div>
																	<Button
																		variant="ghost"
																		size="xs"
																		aria-expanded={keywordsExpanded}
																		rightIcon={
																			keywordsExpanded ? (
																				<ChevronUp className="h-3 w-3" />
																			) : (
																				<ChevronDown className="h-3 w-3" />
																			)
																		}
																		onClick={() => setKeywordsExpanded((prev) => !prev)}
																		className="ml-auto shrink-0"
																	>
																		Keywords
																	</Button>
																</div>
																{keywordsExpanded ? (
																	<div className="mt-2 space-y-2 border-t border-border pt-2">
																		<div>
																			<p className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
																				Matched ({activeVariantMatch.matchedKeywords.length})
																			</p>
																			{activeVariantMatch.matchedKeywords.length > 0 ? (
																				<div className="mt-1 flex flex-wrap gap-1">
																					{activeVariantMatch.matchedKeywords.map((kw) => (
																						<span
																							key={`matched-${kw}`}
																							className="inline-flex items-center rounded-[var(--radius-full)] border border-[var(--color-success-border)] bg-[var(--color-success-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-success)]"
																						>
																							{kw}
																						</span>
																					))}
																				</div>
																			) : (
																				<p className="mt-0.5 text-[11px] text-ink-muted">
																					No matching keywords found.
																				</p>
																			)}
																		</div>
																		<div>
																			<p className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
																				Missing ({activeVariantMatch.missingKeywords.length})
																			</p>
																			{activeVariantMatch.missingKeywords.length > 0 ? (
																				<div className="mt-1 flex flex-wrap gap-1">
																					{activeVariantMatch.missingKeywords.map((kw) => (
																						<span
																							key={`missing-${kw}`}
																							className="inline-flex items-center rounded-[var(--radius-full)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-danger)]"
																						>
																							{kw}
																						</span>
																					))}
																				</div>
																			) : (
																				<p className="mt-0.5 text-[11px] text-ink-muted">
																					All detected keywords matched.
																				</p>
																			)}
																		</div>
																	</div>
																) : null}
															</>
														) : (
															<div className="flex flex-wrap items-center gap-2">
																<Badge variant="neutral" data-match-band="unavailable">
																	No Score
																</Badge>
																<span className="text-[11px] text-ink-muted">
																	{activeVariantMatch.reason === "no_resume_text"
																		? "Add or re-upload resume text to calculate match score."
																		: "No job description detected on this page."}
																</span>
															</div>
														)}
													</div>
												) : null}
												{activeVariant?.fileName ? (
													<div className="mt-2 space-y-1.5">
														<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-ink-muted">
															<div className="flex items-center gap-1.5 min-w-0">
																<FileText className="h-3.5 w-3.5 shrink-0 text-brand" />
																<span className="font-mono truncate">{activeVariant.fileName}</span>
															</div>
															{((scan?.hasDocumentFileInput ?? scan?.hasFileInput) ||
																scan?.hasAttachmentChip) &&
															!filling ? (
																<Button
																	variant="ghost"
																	size="sm"
																	disabled={
																		!isPageReady || !tabId || isBlockedByGate || swappingResume
																	}
																	onClick={() => void handleSwapResumeOnPage()}
																	className="ml-auto px-2! py-0.5! text-[11px]! shrink-0 text-brand"
																>
																	{swappingResume ? "Swapping..." : "Swap on Page"}
																</Button>
															) : null}
														</div>
														{activeVariant.coverLetterFileName ? (
															<div className="flex items-center gap-1.5 text-[11px] text-ink-muted">
																<span className="font-medium text-ink-secondary">Cover:</span>
																<span className="font-mono truncate">
																	{activeVariant.coverLetterFileName}
																</span>
															</div>
														) : null}
													</div>
												) : null}
											</>
										) : (
											<div className="space-y-2.5">
												<div className="flex items-start gap-2">
													<FileUp className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
													<div className="min-w-0">
														<p className="text-xs font-semibold text-ink">No resume uploaded yet</p>
														<p className="mt-0.5 text-[11px] text-ink-muted">
															Upload a {SUPPORTED_RESUME_FORMATS_TEXT} resume to attach it
															automatically and pre-fill your profile.
														</p>
													</div>
												</div>
												<div className="flex flex-wrap gap-2">
													<Button
														variant="secondary"
														size="sm"
														leftIcon={<FileUp className="h-3.5 w-3.5" />}
														onClick={() => handleOpenDashboard("vault")}
													>
														Upload Resume
													</Button>
													<Button
														variant="ghost"
														size="sm"
														onClick={() => handleOpenDashboard("onboarding")}
													>
														Complete Setup
													</Button>
												</div>
											</div>
										)}
										<div className="mt-2.5 border-t border-border pt-2">
											<button
												type="button"
												onClick={() => handleOpenDashboard("dictionary")}
												className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] py-0.5 text-xs font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
											>
												<span className="inline-flex min-w-0 items-center gap-1.5">
													<BookOpen className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
													<span className="truncate">
														Dictionary ({dictionaryEntries.length} saved)
													</span>
												</span>
												<ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
											</button>
										</div>
									</Card>

									<section
										aria-label="Autofill Categories"
										className="rounded-[var(--radius-md)] border border-border bg-surface overflow-hidden"
									>
										<button
											type="button"
											aria-expanded={categoriesExpanded}
											onClick={() => setCategoriesExpanded((prev) => !prev)}
											className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-subtle/40 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-focus-ring)]"
										>
											<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
												<span className="text-xs font-semibold text-ink shrink-0">
													Autofill Categories
												</span>
												<span
													className={`inline-flex max-w-full items-center rounded-[var(--radius-full)] border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
														hasNoActiveCategories
															? "border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] text-[var(--color-warning)]"
															: hasCategoryOverrides
																? "border-brand/30 bg-brand-soft text-brand"
																: "border-border bg-subtle/60 text-ink-secondary"
													}`}
												>
													{hasNoActiveCategories
														? `0 of ${SIDE_PANEL_CATEGORY_ITEMS.length} active`
														: hasCategoryOverrides
															? `${activeCategoryCount} of ${SIDE_PANEL_CATEGORY_ITEMS.length} active · Custom`
															: `${activeCategoryCount} of ${SIDE_PANEL_CATEGORY_ITEMS.length} active`}
												</span>
											</div>
											{categoriesExpanded ? (
												<ChevronUp className="h-4 w-4 shrink-0 text-ink-muted" />
											) : (
												<ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" />
											)}
										</button>
										{categoriesExpanded ? (
											<div className="border-t border-border divide-y divide-border/70">
												<div className="bg-subtle/50 px-3 py-1.5">
													<p className="text-[11px] text-ink-secondary">
														Tab overrides apply to Fill Page, Alt+Shift+F, and overlay.
													</p>
												</div>
												{SIDE_PANEL_CATEGORY_ITEMS.map((item) => {
													const enabled = effectiveCategories[item.key];
													const switchId = `sidepanel-category-${item.key}`;
													const descriptionId = item.subtext
														? `${switchId}-description`
														: undefined;
													return (
														<div
															key={item.key}
															className={`flex items-center justify-between gap-2 px-3 py-2 transition-colors ${
																enabled
																	? "bg-surface hover:bg-subtle/30"
																	: "bg-subtle/60 hover:bg-subtle/80"
															}`}
														>
															<label
																htmlFor={switchId}
																className="min-w-0 flex-1 pr-1 cursor-pointer select-none"
															>
																<span
																	className={`block text-xs font-medium truncate ${
																		enabled ? "text-ink" : "text-ink-muted"
																	}`}
																>
																	{item.label}
																</span>
																{item.subtext ? (
																	<span
																		id={descriptionId}
																		className="block text-[11px] text-ink-muted truncate"
																	>
																		{item.subtext}
																	</span>
																) : null}
															</label>
															<button
																id={switchId}
																type="button"
																role="switch"
																aria-checked={enabled}
																aria-label={item.label}
																aria-describedby={descriptionId}
																onClick={() => handleToggleCategory(item.key)}
																className={`relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-[var(--radius-full)] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${
																	enabled ? "bg-brand" : "bg-border-strong"
																}`}
															>
																<span
																	className={`inline-block h-[14px] w-[14px] transform rounded-[var(--radius-full)] bg-surface shadow-[var(--shadow-sm)] transition-transform ${
																		enabled ? "translate-x-[16px]" : "translate-x-[2px]"
																	}`}
																/>
															</button>
														</div>
													);
												})}
												<div className="flex items-center justify-between gap-2 bg-surface px-3 py-2">
													<button
														type="button"
														onClick={handleResetCategories}
														disabled={!hasCategoryOverrides}
														className="text-[11px] font-medium text-brand hover:text-brand-hover disabled:text-ink-secondary disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] rounded"
													>
														Reset to defaults
													</button>
													<button
														type="button"
														onClick={() => handleOpenDashboard("settings")}
														className="text-[11px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] rounded"
													>
														Settings
													</button>
												</div>
											</div>
										) : null}
									</section>

									<div className="space-y-2">
										{filling ? (
											<Card padding="sm">
												<div aria-live="polite" className="space-y-2">
													<div className="flex items-center justify-between text-xs">
														<span className="font-medium text-ink">
															Filling {progress.completed} / {progress.total} fields...
														</span>
														<span className="font-mono text-ink-muted">{progressPct}%</span>
													</div>
													<ProgressBar
														value={progressPct}
														label="Autofill progress"
														variant="primary"
														size="sm"
													/>
													{progress.label ? (
														<p className="text-xs text-ink-muted truncate">{progress.label}</p>
													) : null}
													<Button
														variant="secondary"
														size="sm"
														fullWidth
														leftIcon={<Square className="h-3 w-3" />}
														onClick={handleCancelFill}
													>
														Cancel
													</Button>
												</div>
											</Card>
										) : (
											<>
												<Button
													variant="primary"
													size="md"
													fullWidth
													disabled={
														!isPageReady || !tabId || isBlockedByGate || hasNoActiveCategories
													}
													leftIcon={
														isBlockedByGate ? (
															<Pause className="h-4 w-4" />
														) : (
															<Play className="h-4 w-4" />
														)
													}
													onClick={() => void handleFillPage()}
												>
													{isBlockedByGate ? "Autofill Paused" : "Fill Page"}
												</Button>
												{hasNoActiveCategories ? (
													<output className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-2.5 py-2 text-[11px] text-[var(--color-warning)]">
														<span>At least one category is required to fill this page.</span>
														<button
															type="button"
															onClick={
																hasCategoryOverrides
																	? handleResetCategories
																	: handleEnableAllCategoriesForTab
															}
															className="ml-auto shrink-0 font-semibold underline underline-offset-2 hover:opacity-80 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] rounded"
														>
															{hasCategoryOverrides ? "Reset to defaults" : "Enable all"}
														</button>
													</output>
												) : null}
												{!isPageReady && pageDisabledHelper ? (
													<p className="text-center text-[11px] text-ink-muted">
														{pageDisabledHelper}
													</p>
												) : isBlockedByGate && readiness.sidePanelPausedHelper ? (
													<p className="text-center text-[11px] text-ink-muted">
														{readiness.sidePanelPausedHelper}
													</p>
												) : null}
												<p className="text-center text-[11px] text-ink-muted">
													Shortcut:{" "}
													<kbd className="rounded border border-border bg-subtle px-1 py-0.5 font-mono text-[10px] text-ink-secondary">
														Alt+Shift+F
													</kbd>
												</p>
												{canUndo ? (
													<div className="space-y-1">
														<Button
															variant="secondary"
															size="sm"
															fullWidth
															disabled={undoing}
															leftIcon={<Undo2 className="h-3.5 w-3.5" />}
															onClick={() => void handleUndoLastFill()}
														>
															{undoing ? "Undoing..." : "Undo Last Fill"}
														</Button>
														<p className="text-center text-[11px] text-ink-muted">
															{undoableFieldCount > 0
																? `Restores ${undoableFieldCount} ${undoableFieldCount === 1 ? "field" : "fields"} from the last fill run`
																: "Restores fields from the last fill run"}
														</p>
													</div>
												) : null}
											</>
										)}
									</div>

									{profileStrength && profileStrength.score < 100 ? (
										<ProfileStrengthCard
											profile={profile}
											compact
											strengthOverride={profileStrength}
											dismissFallbackFocusRef={sidepanelMainRef}
											onNavigate={(section, sectionId) => handleOpenDashboard(section, sectionId)}
										/>
									) : null}

									<CoverLetterCard
										key={`cover-letter:${fieldAssistantKey}`}
										company={scan?.company}
										role={scan?.role}
										candidateName={
											profile.personal.fullName ||
											`${profile.personal.firstName} ${profile.personal.lastName}`.trim()
										}
										staticCoverLetterFileName={activeVariant?.coverLetterFileName ?? null}
										hasActiveResume={Boolean(activeVariant?.fileName)}
										hasJobDescription={Boolean(scan?.jobDescription?.trim())}
										aiConfigured={isAiConfigured}
										hasActiveTab={Boolean(tabId)}
										coverLetterFileField={detectedCoverLetterFileField}
										coverLetterTextField={detectedCoverLetterTextField}
										onGenerate={handleGenerateCoverLetter}
										onAttachPdf={handleAttachCoverLetterPdf}
										onFillTextBox={handleFillCoverLetterTextBox}
										onOpenAiSettings={() => handleOpenDashboard("ai")}
										onCopySuccess={() =>
											setToast({ message: "Copied cover letter to clipboard.", variant: "success" })
										}
										onCopyError={() =>
											setToast({ message: "Could not copy cover letter.", variant: "danger" })
										}
										onDownloadSuccess={(fileName, replacedCharCount = 0) =>
											setToast(
												replacedCharCount > 0
													? {
															message: `Downloaded ${fileName} (${replacedCharCount} unsupported ${replacedCharCount === 1 ? "character" : "characters"} replaced with '?').`,
															variant: "warning",
														}
													: { message: `Downloaded ${fileName}.`, variant: "success" },
											)
										}
									/>

									<FieldAssistantCard
										key={fieldAssistantKey}
										fields={scan?.fields ?? missingFields}
										company={scan?.company}
										dictionaryEntries={dictionaryEntries}
										aiConfigured={isAiConfigured}
										isAutoFilling={filling}
										lastEditedFieldId={lastEditedFieldId}
										lastEditedTick={lastEditedTick}
										onFocusField={(field) => void handleFocusField(field)}
										onConfirmField={(field) => void handleConfirmFieldReview(field)}
										onAskPipo={handleAskPipoField}
										onSaveField={handleSaveFieldToDictionary}
										onOpenAiSettings={() => handleOpenDashboard("ai")}
									/>
								</>
							)}
						</TabPanel>
					</main>
				</Tabs>
			</div>

			{isQueueActiveOrPaused || showStickyFooter ? (
				<footer className="shrink-0 border-t border-border bg-surface">
					{isQueueActiveOrPaused ? (
						<>
							<div
								data-testid="sidepanel-queue-strip"
								className={`flex flex-wrap items-center justify-between gap-2 bg-[var(--color-primary-soft)] px-3 py-2${
									showStickyFooter ? " border-b border-border" : ""
								}`}
							>
								<div className="flex items-center gap-2">
									<span className="text-xs font-semibold text-ink">
										Queue {queueDisplayPosition} of {queueState.items.length}
									</span>
									<span
										className={`inline-flex items-center gap-1 rounded-[var(--radius-full)] px-2 py-0.5 text-[11px] font-medium ${
											queueState.status === "running"
												? "bg-[var(--color-success-soft)] text-[var(--color-success)]"
												: "bg-[var(--color-warning-soft)] text-[var(--color-warning)]"
										}`}
									>
										<span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
										{queueState.status === "running" ? "Running" : "Paused"}
									</span>
								</div>
								<div className="flex flex-wrap items-center gap-1.5">
									{queueState.status === "running" ? (
										<Button
											type="button"
											variant="secondary"
											size="sm"
											disabled={queueActionBusy}
											leftIcon={<Pause className="h-3 w-3" />}
											onClick={() => void handleQueueStripAction("pause")}
										>
											Pause
										</Button>
									) : (
										<Button
											type="button"
											variant="secondary"
											size="sm"
											disabled={queueActionBusy || !queuePreflight.canStart}
											leftIcon={<Play className="h-3 w-3" />}
											onClick={() => void handleQueueStripAction("resume")}
										>
											Resume
										</Button>
									)}
									<Button
										type="button"
										variant="secondary"
										size="sm"
										disabled={
											queueActionBusy ||
											!matchedQueueItem ||
											matchedQueueItem.status === "submitted" ||
											matchedQueueItem.status === "skipped"
										}
										leftIcon={<SkipForward className="h-3 w-3" />}
										onClick={() => void handleQueueStripAction("skip")}
									>
										Skip
									</Button>
									<Button
										type="button"
										variant="secondary"
										size="sm"
										disabled={queueActionBusy || !nextQueueItem}
										rightIcon={<ArrowRight className="h-3 w-3" />}
										onClick={() => void handleQueueStripAction("next")}
									>
										Next
									</Button>
								</div>
							</div>
							{!queuePreflight.canStart && queuePreflight.targetSection ? (
								<div
									data-testid="sidepanel-queue-preflight-warning"
									className={`flex items-center justify-between gap-2 border-t border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-3 py-2 text-xs text-[var(--color-warning)]${
										showStickyFooter ? " border-b border-border" : ""
									}`}
								>
									<div className="flex min-w-0 items-center gap-1.5">
										<TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
										<span className="min-w-0 truncate font-medium">
											{queuePreflight.blocker === "profile_incomplete"
												? "Profile incomplete"
												: "Autofill blocked"}
										</span>
									</div>
									<button
										type="button"
										onClick={() => {
											if (queuePreflight.targetSection) {
												handleOpenDashboard(queuePreflight.targetSection);
											}
										}}
										className="shrink-0 font-semibold underline underline-offset-2 hover:opacity-80 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
									>
										{queuePreflight.blocker === "profile_incomplete"
											? "Complete Profile"
											: "Open Settings"}
									</button>
								</div>
							) : null}
						</>
					) : null}
					{showStickyFooter ? (
						<div className="space-y-1.5 px-3 py-2.5">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex items-center gap-2">
									<span className="text-xs text-ink-muted">Status:</span>
									<StatusPill status={currentStatus} />
								</div>
								{currentStatus === "submitted" ? (
									<Badge
										variant="success"
										icon={<CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />}
										className="ml-auto"
										data-testid="footer-submitted-badge"
									>
										Submitted
									</Badge>
								) : isQueueActiveOrPaused && matchedQueueItem ? (
									<Button
										variant="primary"
										size="sm"
										disabled={markingSubmitted || !tabUrl || !isSafeHttpUrl(tabUrl)}
										leftIcon={nextQueueItem ? undefined : <CircleCheck className="h-3.5 w-3.5" />}
										rightIcon={nextQueueItem ? <ArrowRight className="h-3.5 w-3.5" /> : undefined}
										onClick={handleMarkSubmitted}
										className="ml-auto"
									>
										{markingSubmitted
											? "Marking..."
											: nextQueueItem
												? "Mark Submitted & Next"
												: "Mark Submitted"}
									</Button>
								) : (
									<Button
										variant="secondary"
										size="sm"
										disabled={markingSubmitted || !tabUrl || !isSafeHttpUrl(tabUrl)}
										leftIcon={<CircleCheck className="h-3.5 w-3.5" />}
										onClick={handleMarkSubmitted}
										className="ml-auto"
									>
										{markingSubmitted ? "Marking..." : "Mark Submitted"}
									</Button>
								)}
							</div>
							<p className="text-[11px] text-ink-muted">
								Toggle panel:{" "}
								<kbd className="rounded border border-border bg-subtle px-1 py-0.5 font-mono text-[10px] text-ink-secondary">
									Alt+Shift+P
								</kbd>
							</p>
						</div>
					) : null}
				</footer>
			) : null}
		</div>
	);
}
