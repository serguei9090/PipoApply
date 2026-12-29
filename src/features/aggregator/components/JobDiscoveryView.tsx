import {
	Check,
	ChevronDown,
	CircleAlert,
	Compass,
	FileText,
	Info,
	Pencil,
	Plus,
	RefreshCw,
	RotateCcw,
	Search,
	Send,
	Trash2,
} from "lucide-react";
import {
	type Dispatch,
	type KeyboardEvent as ReactKeyboardEvent,
	type SetStateAction,
	useCallback,
	useDeferredValue,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	ConfirmDialog,
	EmptyState,
	PageHeader,
	getMatchBadgeVariant,
} from "../../../components/common";
import {
	Badge,
	Button,
	Card,
	ChipRemoveButton,
	Input,
	Modal,
	Popover,
	Select,
	Switch,
	Toast,
	type ToastAction,
	type ToastVariant,
	ToggleChip,
} from "../../../components/ui";
import {
	type AggregatorCache,
	AggregatorCacheSchema,
	type AggregatorConfig,
	AggregatorConfigSchema,
	type CandidateProfile,
	DEFAULT_AGGREGATOR_CACHE,
	DEFAULT_AGGREGATOR_CONFIG,
	type DiscoveredJob,
	type HistoryStore,
	HistoryStoreSchema,
	type JobSourceId,
	type PublicJobSourceId,
	QueueItemSchema,
	type QueueState,
	QueueStateSchema,
	type SavedSearchProfile,
	WATCHLIST_SLUG_REGEX,
	type WatchlistPlatform,
} from "../../../core/schema";
import { STORAGE_KEYS, localStore, syncStorageChange } from "../../../core/storage";
import { normalizeCanonicalUrl } from "../../history/utils/historyDedup";
import { AggregatorKeysPanel } from "../../settings/components/AggregatorKeysPanel";
import {
	JOB_SOURCE_LABELS,
	buildDiscoveredJobIndex,
	computeResumeVariantHash,
	filterIndexedDiscoveredJobs,
	getAvailableSourceOptions,
	rescoreCachedJobs,
} from "../utils/jobPipeline";
import { CountrySelect } from "./CountrySelect";
import { JobDiscoverySkeleton } from "./JobDiscoverySkeleton";
import { JobInspectorPane, type JobInspectorPaneProps } from "./JobInspectorPane";

export const JOB_DISCOVERY_PAGE_SIZE = 40;

export interface JobDiscoveryPaginationState {
	filterKey: string;
	visibleCount: number;
}

export interface JobDiscoveryTriageState {
	searchText: string;
	countryFilter: string;
	sourceFilter: string;
	remoteOnly: boolean;
	hideApplied: boolean;
	minScore: number;
	showHidden: boolean;
	selectedJobKey: string | null;
	selectedJobKeys: Set<string>;
	pagination: JobDiscoveryPaginationState;
}

export interface JobDiscoveryDataState {
	aggregatorConfig: AggregatorConfig;
	aggregatorCache: AggregatorCache;
	queueState: QueueState;
	hasLoaded: boolean;
}

export interface JobDiscoveryStore {
	triage: JobDiscoveryTriageState;
	setTriage: Dispatch<SetStateAction<JobDiscoveryTriageState>>;
	data: JobDiscoveryDataState;
	ensureLoaded: () => Promise<void>;
	reloadData: () => Promise<void>;
	saveConfig: (next: AggregatorConfig) => Promise<void>;
	markUrlsQueued: (urls: string[]) => void;
}

export interface JobDiscoveryViewProps {
	profile?: CandidateProfile | null;
	history?: HistoryStore | null;
	store?: JobDiscoveryStore;
	onProfileChange?: (profile: CandidateProfile) => void;
	onNavigate?: (section: "vault" | "settings") => void;
}

export function createDefaultJobDiscoveryTriageState(): JobDiscoveryTriageState {
	return {
		searchText: "",
		countryFilter: "",
		sourceFilter: "all",
		remoteOnly: false,
		hideApplied: true,
		minScore: 0,
		showHidden: false,
		selectedJobKey: null,
		selectedJobKeys: new Set<string>(),
		pagination: {
			filterKey: "",
			visibleCount: JOB_DISCOVERY_PAGE_SIZE,
		},
	};
}

export async function syncRescoreAggregatorCache(
	cached: AggregatorCache,
	currentProfile: CandidateProfile | null,
): Promise<AggregatorCache> {
	if (cached.jobs.length === 0) return cached;
	const activeVariant =
		currentProfile?.variants.find((v) => v.id === currentProfile.activeVariantId) ??
		currentProfile?.variants[0] ??
		null;
	const resumeVariant = activeVariant
		? {
				rawText: activeVariant.rawText,
				skills: activeVariant.skills,
				summary: activeVariant.summary,
			}
		: null;
	const expectedHash = computeResumeVariantHash(resumeVariant);
	if (cached.scoredResumeHash === expectedHash) {
		return cached;
	}
	let candidateCache = cached;
	if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
		try {
			await chrome.runtime.sendMessage({ type: "AGGREGATOR_RESCORE", force: false });
			const updated = await localStore.getAggregatorCache();
			candidateCache = updated;
			if (updated.scoredResumeHash === expectedHash) {
				return updated;
			}
		} catch {
			// Fall back to local rescore below when background worker is unavailable.
		}
	}
	const rescored = rescoreCachedJobs(candidateCache, resumeVariant);
	if (rescored.rescored) {
		await localStore.setAggregatorCache(rescored.cache);
		return rescored.cache;
	}
	return candidateCache;
}

function appendOptimisticQueueUrls(queue: QueueState, urls: string[]): QueueState {
	const existing = deriveQueueUrlSet(queue);
	const now = new Date().toISOString();
	const additions = [];
	for (const url of urls) {
		const canonical = normalizeCanonicalUrl(url);
		if (!existing.has(canonical)) {
			existing.add(canonical);
			additions.push(
				QueueItemSchema.parse({
					id: `optimistic:${canonical}`,
					url,
					canonicalUrl: canonical,
					status: "pending",
					updatedAt: now,
				}),
			);
		}
	}
	if (additions.length === 0) return queue;
	return {
		...queue,
		items: [...queue.items, ...additions],
	};
}

const MATCH_SCORE_OPTIONS = [
	{ value: "0", label: "Any Score" },
	{ value: "40", label: "40%+ Match" },
	{ value: "60", label: "60%+ Match" },
	{ value: "75", label: "75%+ Match" },
	{ value: "85", label: "85%+ Match" },
];

function parseCsvTerms(raw: string): string[] {
	return raw
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

function getSourcesSignature(cfg: AggregatorConfig): string {
	const publicSources = [...cfg.enabledPublicSources].sort();
	const watchlist = cfg.watchlist
		.map((item) => ({
			platform: item.platform,
			slug: item.slug.toLowerCase(),
			label: item.label,
			enabled: item.enabled,
		}))
		.sort((a, b) =>
			`${a.platform}:${a.slug}:${a.label}`.localeCompare(`${b.platform}:${b.slug}:${b.label}`),
		);
	return JSON.stringify({ publicSources, watchlist });
}

const DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

function isDesktopViewport(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
		return true;
	}
	return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function deriveHistoryUrlSets(history: HistoryStore): {
	savedUrls: Set<string>;
	appliedUrls: Set<string>;
} {
	const nextSavedUrls = new Set<string>();
	const nextAppliedUrls = new Set<string>();
	for (const entry of history.entries) {
		const canonical = normalizeCanonicalUrl(entry.canonicalUrl);
		if (entry.status === "saved") {
			nextSavedUrls.add(canonical);
		} else {
			nextAppliedUrls.add(canonical);
		}
	}
	return { savedUrls: nextSavedUrls, appliedUrls: nextAppliedUrls };
}

function deriveQueueUrlSet(queue: QueueState): Set<string> {
	return new Set(queue.items.map((item) => normalizeCanonicalUrl(item.url)));
}

interface ToastState {
	message: string;
	variant: ToastVariant;
	durationMs?: number;
	action?: ToastAction;
}

export function JobDiscoveryView({
	profile: externalProfile,
	history: externalHistory,
	store,
	onProfileChange,
	onNavigate,
}: JobDiscoveryViewProps = {}) {
	const isManaged = store !== undefined;
	const [localInitialLoading, setLocalInitialLoading] = useState(true);
	const [localConfig, setLocalConfig] = useState<AggregatorConfig>(DEFAULT_AGGREGATOR_CONFIG);
	const [localCache, setLocalCache] = useState<AggregatorCache>(DEFAULT_AGGREGATOR_CACHE);
	const [localProfile, setLocalProfile] = useState<CandidateProfile | null>(null);
	const [localHistory, setLocalHistory] = useState<HistoryStore>(() =>
		HistoryStoreSchema.parse({}),
	);
	const [localQueueState, setLocalQueueState] = useState<QueueState>(() =>
		QueueStateSchema.parse({}),
	);
	const [localTriage, setLocalTriage] = useState<JobDiscoveryTriageState>(
		createDefaultJobDiscoveryTriageState,
	);
	const [optimisticSavedUrls, setOptimisticSavedUrls] = useState<Set<string>>(() => new Set());
	const [refreshing, setRefreshing] = useState(false);
	const [toast, setToast] = useState<ToastState | null>(null);

	// Transient mobile inspector overlay (always resets on unmount)
	const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

	const initialLoading = store ? !store.data.hasLoaded : localInitialLoading;
	const config = store ? store.data.aggregatorConfig : localConfig;
	const cache = store ? store.data.aggregatorCache : localCache;
	const queueState = store ? store.data.queueState : localQueueState;
	const profile = externalProfile !== undefined ? externalProfile : localProfile;
	const effectiveHistory = externalHistory ?? localHistory;
	const triage = store ? store.triage : localTriage;
	const setTriage = store ? store.setTriage : setLocalTriage;

	const {
		searchText,
		countryFilter,
		sourceFilter,
		remoteOnly,
		hideApplied,
		minScore,
		showHidden,
		selectedJobKey,
		selectedJobKeys,
		pagination,
	} = triage;
	const deferredSearchText = useDeferredValue(searchText);

	const setSearchText = useCallback(
		(value: string) => {
			setTriage((prev) => (prev.searchText === value ? prev : { ...prev, searchText: value }));
		},
		[setTriage],
	);
	const setCountryFilter = useCallback(
		(value: string) => {
			setTriage((prev) =>
				prev.countryFilter === value ? prev : { ...prev, countryFilter: value },
			);
		},
		[setTriage],
	);
	const setSourceFilter = useCallback(
		(value: string) => {
			setTriage((prev) => (prev.sourceFilter === value ? prev : { ...prev, sourceFilter: value }));
		},
		[setTriage],
	);
	const setRemoteOnly = useCallback(
		(value: boolean) => {
			setTriage((prev) => (prev.remoteOnly === value ? prev : { ...prev, remoteOnly: value }));
		},
		[setTriage],
	);
	const setHideApplied = useCallback(
		(value: boolean) => {
			setTriage((prev) => (prev.hideApplied === value ? prev : { ...prev, hideApplied: value }));
		},
		[setTriage],
	);
	const setMinScore = useCallback(
		(value: number) => {
			setTriage((prev) => (prev.minScore === value ? prev : { ...prev, minScore: value }));
		},
		[setTriage],
	);
	const setShowHidden = useCallback(
		(value: boolean) => {
			setTriage((prev) => (prev.showHidden === value ? prev : { ...prev, showHidden: value }));
		},
		[setTriage],
	);
	const setSelectedJobKey = useCallback(
		(value: string | null) => {
			setTriage((prev) =>
				prev.selectedJobKey === value ? prev : { ...prev, selectedJobKey: value },
			);
		},
		[setTriage],
	);
	const setSelectedJobKeys = useCallback(
		(updater: SetStateAction<Set<string>>) => {
			setTriage((prev) => {
				const next = typeof updater === "function" ? updater(prev.selectedJobKeys) : updater;
				if (next === prev.selectedJobKeys) return prev;
				return { ...prev, selectedJobKeys: next };
			});
		},
		[setTriage],
	);
	const setPagination = useCallback(
		(value: JobDiscoveryPaginationState) => {
			setTriage((prev) => ({ ...prev, pagination: value }));
		},
		[setTriage],
	);

	// Reset optimistic saved URLs whenever authoritative history changes
	const lastHistoryRef = useRef(effectiveHistory);
	if (effectiveHistory !== lastHistoryRef.current) {
		lastHistoryRef.current = effectiveHistory;
		if (optimisticSavedUrls.size > 0) {
			setOptimisticSavedUrls(new Set());
		}
	}

	const { savedUrls, appliedUrls } = useMemo(() => {
		const derived = deriveHistoryUrlSets(effectiveHistory);
		if (optimisticSavedUrls.size > 0) {
			for (const url of optimisticSavedUrls) {
				if (!derived.appliedUrls.has(url)) {
					derived.savedUrls.add(url);
				}
			}
		}
		return derived;
	}, [effectiveHistory, optimisticSavedUrls]);

	const queuedUrls = useMemo(() => deriveQueueUrlSet(queueState), [queueState]);

	// Watchlist form state
	const [showSourcesPanel, setShowSourcesPanel] = useState(false);
	const [sourcesDirty, setSourcesDirty] = useState(false);
	const [paidApiReloadTrigger, setPaidApiReloadTrigger] = useState(0);
	const [showResumeMenu, setShowResumeMenu] = useState(false);
	const [newPlatform, setNewPlatform] = useState<WatchlistPlatform>("greenhouse");
	const [newSlug, setNewSlug] = useState("");
	const [newCompanyLabel, setNewCompanyLabel] = useState("");
	const [watchlistSlugError, setWatchlistSlugError] = useState("");
	const watchlistSlugInputRef = useRef<HTMLInputElement>(null);

	// Saved search form state
	const [showNewSearch, setShowNewSearch] = useState(false);
	const [editingSearchId, setEditingSearchId] = useState<string | null>(null);
	const [newSearchName, setNewSearchName] = useState("");
	const [newSearchKeywords, setNewSearchKeywords] = useState("");
	const [newSearchLocation, setNewSearchLocation] = useState("");
	const [newSearchExcluded, setNewSearchExcluded] = useState("");
	const [newSearchRemoteOnly, setNewSearchRemoteOnly] = useState(false);
	const [newSearchMinScore, setNewSearchMinScore] = useState(0);
	const [searchFormError, setSearchFormError] = useState("");
	const [pendingDeleteSearch, setPendingDeleteSearch] = useState<SavedSearchProfile | null>(null);
	const [isDeletingSearch, setIsDeletingSearch] = useState(false);
	const [deleteSearchError, setDeleteSearchError] = useState<string | null>(null);
	const [pendingRestoreAllDismissed, setPendingRestoreAllDismissed] = useState(false);
	const [isRestoringDismissed, setIsRestoringDismissed] = useState(false);
	const [restoreDismissedError, setRestoreDismissedError] = useState<string | null>(null);
	const [showRefreshMenu, setShowRefreshMenu] = useState(false);

	const isMountedRef = useRef(true);
	const isDeletingSearchRef = useRef(false);
	const isRestoringDismissedRef = useRef(false);

	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	const idPrefix = useId();
	const sourcesPanelId = `${idPrefix}-sources-panel`;
	const newSearchPanelId = `${idPrefix}-new-search-panel`;
	const filterInputId = `${idPrefix}-filter-input`;

	const searchNameInputRef = useRef<HTMLInputElement | null>(null);

	const jobRowButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const mobileFallbackFocusRef = useRef<HTMLElement | null>(null);
	const emptyStateHeadingRef = useRef<HTMLHeadingElement | null>(null);
	const pendingFocusTargetRef = useRef<{ type: "job"; jobKey: string } | { type: "empty" } | null>(
		null,
	);
	const configRef = useRef<AggregatorConfig>(config);
	configRef.current = config;
	const sourcesBaselineRef = useRef<string | null>(null);
	const cacheRef = useRef<AggregatorCache>(cache);
	cacheRef.current = cache;
	const profileRef = useRef<CandidateProfile | null>(profile);
	profileRef.current = profile;

	const dismissToast = useCallback(() => setToast(null), []);

	const storeReloadData = store?.reloadData;

	const syncRescoreIfNeeded = useCallback(
		async (cached: AggregatorCache, currentProfile: CandidateProfile | null) => {
			const updated = await syncRescoreAggregatorCache(cached, currentProfile);
			if (updated !== cached) {
				cacheRef.current = updated;
				if (!isManaged) {
					setLocalCache(updated);
				} else if (
					storeReloadData &&
					(typeof chrome === "undefined" || !chrome.storage?.onChanged)
				) {
					await storeReloadData();
				}
			}
			return updated;
		},
		[isManaged, storeReloadData],
	);

	const loadData = useCallback(async () => {
		try {
			const [cfg, cached, loadedHistory, queue, loadedProfile] = await Promise.all([
				localStore.getAggregatorConfig(),
				localStore.getAggregatorCache(),
				externalHistory !== undefined ? Promise.resolve(externalHistory) : localStore.getHistory(),
				localStore.getQueueState(),
				externalProfile !== undefined ? Promise.resolve(externalProfile) : localStore.getProfile(),
			]);
			configRef.current = cfg;
			cacheRef.current = cached;
			setLocalConfig(cfg);
			setLocalCache(cached);
			if (externalProfile === undefined) {
				setLocalProfile(loadedProfile);
			}
			if (externalHistory === undefined && loadedHistory) {
				setLocalHistory(loadedHistory);
			}
			setLocalQueueState(queue);
			await syncRescoreIfNeeded(cached, loadedProfile);
		} finally {
			setLocalInitialLoading(false);
		}
	}, [externalHistory, externalProfile, syncRescoreIfNeeded]);

	const ensureStoreLoaded = store?.ensureLoaded;
	const storeHasLoaded = store?.data.hasLoaded ?? false;

	useEffect(() => {
		if (!isManaged) return;
		if (!storeHasLoaded && ensureStoreLoaded) {
			void ensureStoreLoaded();
		}
	}, [isManaged, storeHasLoaded, ensureStoreLoaded]);

	useEffect(() => {
		if (isManaged) return;
		let active = true;
		void loadData();
		if (typeof chrome === "undefined" || !chrome.storage?.onChanged) {
			return () => {
				active = false;
			};
		}
		const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName?: string) => {
			if (areaName !== "local") return;
			const isActive = () => active;
			if (STORAGE_KEYS.profile in changes) {
				void Promise.all([localStore.getProfile(), localStore.getAggregatorCache()]).then(
					async ([nextProfile, latestCache]) => {
						if (!active) return;
						setLocalProfile(nextProfile);
						setLocalCache(latestCache);
						await syncRescoreIfNeeded(latestCache, nextProfile);
					},
				);
			} else {
				syncStorageChange({
					change: changes[STORAGE_KEYS.aggregatorCache],
					schema: AggregatorCacheSchema,
					isActive,
					onValue: setLocalCache,
					loadFallback: () => localStore.getAggregatorCache(),
				});
			}
			syncStorageChange({
				change: changes[STORAGE_KEYS.aggregatorConfig],
				schema: AggregatorConfigSchema,
				isActive,
				onValue: setLocalConfig,
				loadFallback: () => localStore.getAggregatorConfig(),
			});
			syncStorageChange({
				change: externalHistory === undefined ? changes[STORAGE_KEYS.history] : undefined,
				schema: HistoryStoreSchema,
				isActive,
				onValue: setLocalHistory,
				loadFallback: () => localStore.getHistory(),
			});
			syncStorageChange({
				change: changes[STORAGE_KEYS.queueState],
				schema: QueueStateSchema,
				isActive,
				onValue: setLocalQueueState,
				loadFallback: () => localStore.getQueueState(),
			});
		};
		chrome.storage.onChanged.addListener(listener);
		return () => {
			active = false;
			chrome.storage.onChanged.removeListener(listener);
		};
	}, [isManaged, externalHistory, loadData, syncRescoreIfNeeded]);

	const storeSaveConfig = store?.saveConfig;
	const saveConfig = useCallback(
		async (next: AggregatorConfig) => {
			if (storeSaveConfig) {
				await storeSaveConfig(next);
				configRef.current = next;
			} else {
				await localStore.setAggregatorConfig(next);
				configRef.current = next;
				if (isMountedRef.current) {
					setLocalConfig(next);
				}
			}
			if (isMountedRef.current && (typeof chrome === "undefined" || !chrome.storage?.onChanged)) {
				setPaidApiReloadTrigger((v) => v + 1);
			}
		},
		[storeSaveConfig],
	);

	const handlePaidApiConfigSaved = useCallback(
		(next: AggregatorConfig) => {
			configRef.current = next;
			if (!isManaged) {
				setLocalConfig(next);
			} else if (storeReloadData && (typeof chrome === "undefined" || !chrome.storage?.onChanged)) {
				void storeReloadData();
			}
		},
		[isManaged, storeReloadData],
	);

	const handleOpenResumeVault = useCallback(() => {
		setShowResumeMenu(false);
		if (onNavigate) {
			onNavigate("vault");
		} else if (typeof window !== "undefined") {
			window.location.hash = "#vault";
		}
	}, [onNavigate]);

	const activeVariant = useMemo(
		() =>
			profile?.variants.find((v) => v.id === profile.activeVariantId) ??
			profile?.variants[0] ??
			null,
		[profile],
	);

	const handleSelectResumeVariant = useCallback(
		async (variantId: string) => {
			setShowResumeMenu(false);
			const currentProfile = profileRef.current;
			if (!currentProfile) return;
			const currentActiveId =
				currentProfile.variants.find((v) => v.id === currentProfile.activeVariantId)?.id ??
				currentProfile.variants[0]?.id ??
				null;
			if (variantId === currentActiveId) return;

			const nextProfile: CandidateProfile = {
				...currentProfile,
				activeVariantId: variantId,
			};
			profileRef.current = nextProfile;
			if (onProfileChange) {
				onProfileChange(nextProfile);
			} else if (externalProfile === undefined) {
				setLocalProfile(nextProfile);
			}
			try {
				await localStore.setProfile(nextProfile);
				await syncRescoreIfNeeded(cacheRef.current, nextProfile);
			} catch (err) {
				profileRef.current = currentProfile;
				if (onProfileChange) {
					onProfileChange(currentProfile);
				} else if (externalProfile === undefined) {
					setLocalProfile(currentProfile);
				}
				setToast({
					message: err instanceof Error ? err.message : "Failed to switch active resume variant.",
					variant: "danger",
				});
			}
		},
		[externalProfile, onProfileChange, syncRescoreIfNeeded],
	);

	const activeProfile = useMemo(
		() => config.savedSearches.find((s) => s.id === config.activeSearchId) ?? null,
		[config.savedSearches, config.activeSearchId],
	);

	const sourceOptions = useMemo(
		() => getAvailableSourceOptions(config, cache.jobs),
		[config, cache.jobs],
	);

	useEffect(() => {
		if (initialLoading) return;
		if (sourceFilter !== "all" && !sourceOptions.some((opt) => opt.value === sourceFilter)) {
			setSourceFilter("all");
		}
	}, [initialLoading, sourceFilter, sourceOptions, setSourceFilter]);

	const dismissedSet = useMemo(() => new Set(config.dismissedJobKeys), [config.dismissedJobKeys]);

	const hiddenCount = useMemo(
		() => cache.jobs.filter((job) => dismissedSet.has(job.jobKey)).length,
		[cache.jobs, dismissedSet],
	);

	const visiblePoolCount = showHidden ? cache.jobs.length : cache.jobs.length - hiddenCount;

	const jobIndex = useMemo(() => buildDiscoveredJobIndex(cache.jobs), [cache.jobs]);

	const filteredJobs = useMemo(
		() =>
			filterIndexedDiscoveredJobs(jobIndex, activeProfile, {
				searchText: deferredSearchText,
				countryFilter,
				sourceFilter,
				remoteOnly,
				minScore,
				hideApplied,
				appliedUrls,
				dismissedJobKeys: dismissedSet,
				showHidden,
			}),
		[
			jobIndex,
			activeProfile,
			deferredSearchText,
			countryFilter,
			sourceFilter,
			remoteOnly,
			minScore,
			hideApplied,
			appliedUrls,
			dismissedSet,
			showHidden,
		],
	);

	const activeProfileSignature = activeProfile
		? `${activeProfile.id}:${activeProfile.keywords.join(",")}:${activeProfile.excludedTerms.join(",")}:${activeProfile.location}:${activeProfile.remoteOnly}:${activeProfile.minMatchScore}`
		: "";
	const filterResetKey = `${deferredSearchText}\u0000${countryFilter}\u0000${sourceFilter}\u0000${remoteOnly}\u0000${minScore}\u0000${hideApplied}\u0000${showHidden}\u0000${activeProfileSignature}`;
	const visibleLimit =
		pagination.filterKey === filterResetKey ? pagination.visibleCount : JOB_DISCOVERY_PAGE_SIZE;

	const visibleJobs = useMemo(
		() => filteredJobs.slice(0, visibleLimit),
		[filteredJobs, visibleLimit],
	);
	const remainingCount = filteredJobs.length - visibleJobs.length;

	const presetRulePills = useMemo(() => {
		if (!activeProfile) return [];
		const pills: Array<{ key: string; label: string }> = [];
		if (activeProfile.keywords.length > 0) {
			pills.push({
				key: "preset-keywords",
				label: `Keywords: ${activeProfile.keywords.join(", ")}`,
			});
		}
		if (activeProfile.excludedTerms.length > 0) {
			pills.push({
				key: "preset-excluded",
				label: `Exclude: ${activeProfile.excludedTerms.join(", ")}`,
			});
		}
		if (activeProfile.location.trim()) {
			pills.push({
				key: "preset-location",
				label: `Preset location: ${activeProfile.location.trim()}`,
			});
		}
		if (activeProfile.remoteOnly) {
			pills.push({
				key: "preset-remote",
				label: "Preset: Remote only",
			});
		}
		if (activeProfile.minMatchScore > 0) {
			pills.push({
				key: "preset-min-score",
				label: `Preset: ${activeProfile.minMatchScore}%+ Match`,
			});
		}
		return pills;
	}, [activeProfile]);

	const liveFilterPills = useMemo(() => {
		const pills: Array<{ key: string; label: string; removeLabel: string; onRemove: () => void }> =
			[];
		const trimmedSearch = searchText.trim();
		if (trimmedSearch) {
			pills.push({
				key: "live-search",
				label: `Search: "${trimmedSearch}"`,
				removeLabel: "Clear search text filter",
				onRemove: () => setSearchText(""),
			});
		}
		const trimmedCountry = countryFilter.trim();
		if (trimmedCountry) {
			pills.push({
				key: "live-country",
				label: `Country: ${trimmedCountry}`,
				removeLabel: "Clear country filter",
				onRemove: () => setCountryFilter(""),
			});
		}
		if (sourceFilter !== "all") {
			const sourceLabel = JOB_SOURCE_LABELS[sourceFilter as JobSourceId] ?? sourceFilter;
			pills.push({
				key: "live-source",
				label: `Source: ${sourceLabel}`,
				removeLabel: "Clear source filter",
				onRemove: () => setSourceFilter("all"),
			});
		}
		if (minScore > 0) {
			pills.push({
				key: "live-min-score",
				label: `${minScore}%+ Match`,
				removeLabel: "Clear minimum match score filter",
				onRemove: () => setMinScore(0),
			});
		}
		if (remoteOnly) {
			pills.push({
				key: "live-remote",
				label: "Remote",
				removeLabel: "Clear remote only filter",
				onRemove: () => setRemoteOnly(false),
			});
		}
		if (hideApplied) {
			pills.push({
				key: "live-hide-applied",
				label: "Hide Applied",
				removeLabel: "Clear hide applied filter",
				onRemove: () => setHideApplied(false),
			});
		}
		return pills;
	}, [
		searchText,
		countryFilter,
		sourceFilter,
		minScore,
		remoteOnly,
		hideApplied,
		setSearchText,
		setCountryFilter,
		setSourceFilter,
		setMinScore,
		setRemoteOnly,
		setHideApplied,
	]);

	const hasActiveFilters = activeProfile !== null || liveFilterPills.length > 0;
	const activeFilterCount =
		(activeProfile ? Math.max(1, presetRulePills.length) : 0) + liveFilterPills.length;

	const handleClearAllFilters = async () => {
		setSearchText("");
		setCountryFilter("");
		setSourceFilter("all");
		setRemoteOnly(false);
		setHideApplied(false);
		setMinScore(0);
		if (config.activeSearchId !== null) {
			await saveConfig({ ...config, activeSearchId: null });
		}
	};

	const selectedJob = useMemo(() => {
		if (filteredJobs.length === 0) return null;
		return filteredJobs.find((j) => j.jobKey === selectedJobKey) ?? filteredJobs[0] ?? null;
	}, [filteredJobs, selectedJobKey]);

	const selectedJobCanonicalUrl = selectedJob
		? (jobIndex.canonicalUrlByJobKey.get(selectedJob.jobKey) ?? "")
		: "";

	const selectedVisibleJobs = useMemo(
		() => visibleJobs.filter((j) => selectedJobKeys.has(j.jobKey)),
		[visibleJobs, selectedJobKeys],
	);

	useEffect(() => {
		if (initialLoading) return;
		setSelectedJobKeys((prev) => {
			if (prev.size === 0) return prev;
			const visibleKeySet = new Set(visibleJobs.map((job) => job.jobKey));
			let changed = false;
			const next = new Set<string>();
			for (const key of prev) {
				if (visibleKeySet.has(key)) {
					next.add(key);
				} else {
					changed = true;
				}
			}
			return changed ? next : prev;
		});
	}, [initialLoading, visibleJobs, setSelectedJobKeys]);

	useEffect(() => {
		if (
			pendingRestoreAllDismissed &&
			!isRestoringDismissed &&
			!restoreDismissedError &&
			config.dismissedJobKeys.length === 0
		) {
			setPendingRestoreAllDismissed(false);
		}
	}, [
		pendingRestoreAllDismissed,
		isRestoringDismissed,
		restoreDismissedError,
		config.dismissedJobKeys.length,
	]);

	const selectedHiddenJobs = useMemo(
		() => selectedVisibleJobs.filter((j) => dismissedSet.has(j.jobKey)),
		[selectedVisibleJobs, dismissedSet],
	);

	const selectedActiveJobs = useMemo(
		() => selectedVisibleJobs.filter((j) => !dismissedSet.has(j.jobKey)),
		[selectedVisibleJobs, dismissedSet],
	);

	const selectedQueueableJobs = useMemo(
		() =>
			selectedActiveJobs.filter((j) => {
				const canonical = jobIndex.canonicalUrlByJobKey.get(j.jobKey) ?? "";
				return !appliedUrls.has(canonical) && !queuedUrls.has(canonical);
			}),
		[selectedActiveJobs, jobIndex, appliedUrls, queuedUrls],
	);

	const isMobileDialogOpen = mobileInspectorOpen && selectedJob !== null;
	mobileFallbackFocusRef.current =
		(selectedJob ? (jobRowButtonRefs.current.get(selectedJob.jobKey) ?? null) : null) ??
		emptyStateHeadingRef.current;

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
			return;
		}
		const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
		if (mql.matches) {
			setMobileInspectorOpen(false);
		}
		const handleChange = (event: MediaQueryListEvent) => {
			if (event.matches) {
				setMobileInspectorOpen(false);
			}
		};
		if (typeof mql.addEventListener === "function") {
			mql.addEventListener("change", handleChange);
			return () => mql.removeEventListener("change", handleChange);
		}
		return undefined;
	}, []);

	const handleSelectRow = (job: DiscoveredJob) => {
		setSelectedJobKey(job.jobKey);
		if (!isDesktopViewport()) {
			setMobileInspectorOpen(true);
		}
	};

	const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		event.preventDefault();
		const delta = event.key === "ArrowDown" ? 1 : -1;
		const nextIndex = index + delta;
		const targetJob = visibleJobs[nextIndex];
		if (!targetJob) return;
		setSelectedJobKey(targetJob.jobKey);
		jobRowButtonRefs.current.get(targetJob.jobKey)?.focus();
	};

	const handleToggleCheckbox = (jobKey: string) => {
		setSelectedJobKeys((prev) => {
			const next = new Set(prev);
			if (next.has(jobKey)) {
				next.delete(jobKey);
			} else {
				next.add(jobKey);
			}
			return next;
		});
	};
	const handleRefresh = async (force: boolean) => {
		setShowRefreshMenu(false);
		setRefreshing(true);
		try {
			if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
				const res = (await chrome.runtime.sendMessage({
					type: "AGGREGATOR_REFRESH",
					force,
				})) as {
					ok?: boolean;
					jobCount?: number;
					fetchedSources?: number;
					skippedSources?: number;
					errors?: string[];
				};
				if (store) {
					await store.reloadData();
				} else {
					await loadData();
				}
				const errCount = res?.errors?.length ?? 0;
				const fetchedSources = res?.fetchedSources ?? 0;
				const skippedSources = res?.skippedSources ?? 0;
				const jobCount = res?.jobCount ?? 0;

				if (errCount > 0) {
					setToast({
						message: `Refreshed ${fetchedSources} sources (${jobCount} jobs, ${errCount} source error${errCount === 1 ? "" : "s"}).`,
						variant: "warning",
					});
				} else if (fetchedSources === 0) {
					setToast({
						message:
							skippedSources > 0
								? `All ${skippedSources} source${skippedSources === 1 ? "" : "s"} are within their cache window (${jobCount} cached jobs). Use Force Refresh to refresh free boards now.`
								: `No sources fetched (${jobCount} cached jobs). Enable a public board or add a watchlist company in Sources.`,
						variant: "info",
					});
				} else {
					setToast({
						message: `Updated: ${jobCount} jobs (${fetchedSources} fetched, ${skippedSources} cached).`,
						variant: "success",
					});
				}
				if (res?.ok !== false) {
					sourcesBaselineRef.current = null;
					setSourcesDirty(false);
				}
			} else {
				sourcesBaselineRef.current = null;
				setSourcesDirty(false);
			}
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to refresh jobs.",
				variant: "danger",
			});
		} finally {
			setRefreshing(false);
		}
	};

	const updateSourcesDirty = useCallback(
		(beforeConfig: AggregatorConfig, nextConfig: AggregatorConfig) => {
			if (sourcesBaselineRef.current === null) {
				sourcesBaselineRef.current = getSourcesSignature(beforeConfig);
			}
			const isDirty = getSourcesSignature(nextConfig) !== sourcesBaselineRef.current;
			setSourcesDirty(isDirty);
			if (!isDirty) {
				sourcesBaselineRef.current = null;
			}
		},
		[],
	);

	const handleAddWatchlist = async () => {
		const slug = newSlug.trim();
		if (!slug) {
			setWatchlistSlugError("Enter a board slug before adding a company.");
			watchlistSlugInputRef.current?.focus();
			return;
		}
		if (!WATCHLIST_SLUG_REGEX.test(slug)) {
			setWatchlistSlugError(
				"Board slug must start with a letter or number and contain only letters, numbers, hyphens, or underscores.",
			);
			watchlistSlugInputRef.current?.focus();
			return;
		}
		setWatchlistSlugError("");
		const latest = configRef.current;
		const next: AggregatorConfig = {
			...latest,
			watchlist: [
				...latest.watchlist,
				{
					id: `${newPlatform}:${slug.toLowerCase()}:${Date.now()}`,
					platform: newPlatform,
					slug,
					label: newCompanyLabel.trim() || slug,
					enabled: true,
				},
			],
		};
		await saveConfig(next);
		updateSourcesDirty(latest, next);
		setNewSlug("");
		setNewCompanyLabel("");
		setToast({
			message: `Added ${newCompanyLabel.trim() || slug} to watchlist.`,
			variant: "success",
		});
	};

	const handleRemoveWatchlist = async (id: string) => {
		const latest = configRef.current;
		const removedIndex = latest.watchlist.findIndex((c) => c.id === id);
		if (removedIndex < 0) return;
		const removedItem = latest.watchlist[removedIndex];
		if (!removedItem) return;

		const next: AggregatorConfig = {
			...latest,
			watchlist: latest.watchlist.filter((c) => c.id !== id),
		};
		await saveConfig(next);
		updateSourcesDirty(latest, next);

		const displayName = removedItem.label || removedItem.slug;
		setToast({
			message: `Removed "${displayName}" from watchlist.`,
			variant: "info",
			action: {
				label: "Undo",
				onClick: () => {
					void (async () => {
						const currentConfig = configRef.current;
						const alreadyExists = currentConfig.watchlist.some(
							(c) =>
								c.id === removedItem.id ||
								(c.platform === removedItem.platform &&
									c.slug.toLowerCase() === removedItem.slug.toLowerCase()),
						);
						let nextConfig = currentConfig;
						if (!alreadyExists) {
							const restoredWatchlist = [...currentConfig.watchlist];
							const insertAt = Math.min(removedIndex, restoredWatchlist.length);
							restoredWatchlist.splice(insertAt, 0, removedItem);
							nextConfig = {
								...currentConfig,
								watchlist: restoredWatchlist,
							};
							await saveConfig(nextConfig);
						}
						if (sourcesBaselineRef.current !== null) {
							const stillDirty = getSourcesSignature(nextConfig) !== sourcesBaselineRef.current;
							setSourcesDirty(stillDirty);
							if (!stillDirty) {
								sourcesBaselineRef.current = null;
							}
						}
						setToast(null);
					})();
				},
			},
		});
	};

	const handleTogglePublicSource = async (source: PublicJobSourceId) => {
		const latest = configRef.current;
		const exists = latest.enabledPublicSources.includes(source);
		const nextSources = exists
			? latest.enabledPublicSources.filter((s) => s !== source)
			: [...latest.enabledPublicSources, source];
		const next: AggregatorConfig = { ...latest, enabledPublicSources: nextSources };
		await saveConfig(next);
		updateSourcesDirty(latest, next);
	};

	const resetSearchForm = () => {
		setEditingSearchId(null);
		setNewSearchName("");
		setNewSearchKeywords("");
		setNewSearchLocation("");
		setNewSearchExcluded("");
		setNewSearchRemoteOnly(false);
		setNewSearchMinScore(0);
		setSearchFormError("");
	};

	const handleToggleNewSearch = () => {
		if (showNewSearch && editingSearchId === null) {
			setShowNewSearch(false);
			resetSearchForm();
			return;
		}
		resetSearchForm();
		setShowNewSearch(true);
	};

	const handleStartEditSearch = (profile: SavedSearchProfile) => {
		setEditingSearchId(profile.id);
		setNewSearchName(profile.name);
		setNewSearchKeywords(profile.keywords.join(", "));
		setNewSearchLocation(profile.location);
		setNewSearchExcluded(profile.excludedTerms.join(", "));
		setNewSearchRemoteOnly(profile.remoteOnly);
		setNewSearchMinScore(profile.minMatchScore);
		setSearchFormError("");
		setShowNewSearch(true);
	};

	const handleSaveSearch = async () => {
		const name = newSearchName.trim();
		if (!name) {
			setSearchFormError("Profile name is required.");
			searchNameInputRef.current?.focus();
			return;
		}
		setSearchFormError("");
		const profile: SavedSearchProfile = {
			id: editingSearchId ?? `search-${Date.now()}`,
			name,
			keywords: parseCsvTerms(newSearchKeywords),
			location: newSearchLocation.trim(),
			remoteOnly: newSearchRemoteOnly,
			excludedTerms: parseCsvTerms(newSearchExcluded),
			minMatchScore: newSearchMinScore,
		};

		if (editingSearchId) {
			await saveConfig({
				...config,
				savedSearches: config.savedSearches.map((s) => (s.id === editingSearchId ? profile : s)),
				activeSearchId: profile.id,
			});
			setToast({ message: `Updated saved search "${name}".`, variant: "success" });
		} else {
			await saveConfig({
				...config,
				savedSearches: [...config.savedSearches, profile],
				activeSearchId: profile.id,
			});
			setToast({ message: `Saved search "${name}".`, variant: "success" });
		}
		resetSearchForm();
		setShowNewSearch(false);
	};

	const handleDeleteSearch = async (target: SavedSearchProfile) => {
		if (isDeletingSearchRef.current) return;
		const latestConfig = configRef.current;
		const remaining = latestConfig.savedSearches.filter((s) => s.id !== target.id);
		isDeletingSearchRef.current = true;
		setIsDeletingSearch(true);
		setDeleteSearchError(null);
		try {
			await saveConfig({
				...latestConfig,
				savedSearches: remaining,
				activeSearchId:
					latestConfig.activeSearchId === target.id
						? (remaining[0]?.id ?? null)
						: latestConfig.activeSearchId,
			});
			if (!isMountedRef.current) return;
			if (editingSearchId === target.id) {
				resetSearchForm();
				setShowNewSearch(false);
			}
			setPendingDeleteSearch(null);
			setDeleteSearchError(null);
		} catch (err) {
			if (isMountedRef.current) {
				setDeleteSearchError(
					err instanceof Error ? err.message : `Failed to delete "${target.name}".`,
				);
			}
		} finally {
			isDeletingSearchRef.current = false;
			if (isMountedRef.current) {
				setIsDeletingSearch(false);
			}
		}
	};

	const dispatchQueueAddUrls = async (
		jobs: DiscoveredJob[],
		options: {
			successMessage: string;
			failureMessage: string;
			clearSelection?: boolean;
		},
	) => {
		const urls = jobs.map((job) => job.url);
		if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
			setToast({
				message: options.failureMessage,
				variant: "danger",
			});
			return;
		}
		try {
			const response = (await chrome.runtime.sendMessage({
				type: "QUEUE_ADD_URLS",
				urls,
			})) as { ok?: boolean; error?: string } | undefined;
			if (response?.ok) {
				if (store) {
					store.markUrlsQueued(urls);
				} else {
					setLocalQueueState((prev) => appendOptimisticQueueUrls(prev, urls));
				}
				if (options.clearSelection) {
					setSelectedJobKeys(new Set());
				}
				setToast({ message: options.successMessage, variant: "success" });
				return;
			}
			setToast({
				message: response?.error ?? options.failureMessage,
				variant: "danger",
			});
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : options.failureMessage,
				variant: "danger",
			});
		}
	};

	const handleSendToQueue = async (job: DiscoveredJob) => {
		const canonical =
			jobIndex.canonicalUrlByJobKey.get(job.jobKey) ?? normalizeCanonicalUrl(job.url);
		if (appliedUrls.has(canonical) || queuedUrls.has(canonical)) return;
		await dispatchQueueAddUrls([job], {
			successMessage: `Sent "${job.title}" to Tab Queue.`,
			failureMessage: `Failed to send "${job.title}" to Tab Queue.`,
		});
	};

	const handleBatchSendToQueue = async () => {
		if (selectedQueueableJobs.length === 0) return;
		const jobsToQueue = selectedQueueableJobs;
		const countLabel = `${jobsToQueue.length} job${jobsToQueue.length === 1 ? "" : "s"}`;
		await dispatchQueueAddUrls(jobsToQueue, {
			successMessage: `Sent ${countLabel} to Tab Queue.`,
			failureMessage: `Failed to send ${countLabel} to Tab Queue.`,
			clearSelection: true,
		});
	};

	const handleSaveJob = async (job: DiscoveredJob) => {
		if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
			setToast({
				message: `Failed to save "${job.title}" to History.`,
				variant: "danger",
			});
			return;
		}
		try {
			const response = (await chrome.runtime.sendMessage({
				type: "LOG_APPLICATION",
				url: job.url,
				company: job.company,
				role: job.title,
				atsPlatform: job.atsPlatform,
				jobKey: job.jobKey,
				status: "saved",
				matchScore: job.matchScore ?? undefined,
				jobDescription: job.description || job.snippet,
			})) as { ok?: boolean; error?: string } | undefined;
			if (response?.ok) {
				const canonical =
					jobIndex.canonicalUrlByJobKey.get(job.jobKey) ?? normalizeCanonicalUrl(job.url);
				setOptimisticSavedUrls((prev) => new Set([...prev, canonical]));
				setToast({ message: `Saved "${job.title}" to History.`, variant: "success" });
				return;
			}
			setToast({
				message: response?.error ?? `Failed to save "${job.title}" to History.`,
				variant: "danger",
			});
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : `Failed to save "${job.title}" to History.`,
				variant: "danger",
			});
		}
	};

	const handleRestoreJobs = useCallback(
		async (jobKeys: string[], label?: string, options?: { closeToast?: boolean }) => {
			const keysToRestore = new Set(jobKeys);
			const latest = configRef.current;
			const nextDismissed = latest.dismissedJobKeys.filter((key) => !keysToRestore.has(key));
			const firstKey = jobKeys[0];
			if (firstKey) {
				pendingFocusTargetRef.current = { type: "job", jobKey: firstKey };
			}
			await saveConfig({ ...latest, dismissedJobKeys: nextDismissed });
			setSelectedJobKeys((prev) => {
				if (prev.size === 0) return prev;
				const next = new Set(prev);
				for (const key of jobKeys) next.delete(key);
				return next;
			});
			if (jobKeys.length === 1 && firstKey) {
				setSelectedJobKey(firstKey);
			}
			if (options?.closeToast) {
				setToast(null);
			} else {
				setToast({
					message:
						jobKeys.length === 1 && label
							? `Restored "${label}".`
							: `Restored ${jobKeys.length} job${jobKeys.length === 1 ? "" : "s"}.`,
					variant: "success",
				});
			}
		},
		[saveConfig, setSelectedJobKey, setSelectedJobKeys],
	);

	const handleRestoreDismissed = useCallback(async () => {
		if (isRestoringDismissedRef.current) return;
		const latestConfig = configRef.current;
		const latestCache = cacheRef.current;
		const previousDismissedJobKeys = [...latestConfig.dismissedJobKeys];
		const totalCleared = previousDismissedJobKeys.length;
		if (totalCleared === 0) {
			setPendingRestoreAllDismissed(false);
			setRestoreDismissedError(null);
			return;
		}

		isRestoringDismissedRef.current = true;
		setIsRestoringDismissed(true);
		setRestoreDismissedError(null);
		try {
			await saveConfig({ ...latestConfig, dismissedJobKeys: [] });
			if (!isMountedRef.current) return;

			const dismissedKeySet = new Set(previousDismissedJobKeys);
			const restoredJobs = latestCache.jobs.filter((job) => dismissedKeySet.has(job.jobKey));
			const restoredCount = restoredJobs.length;
			const olderCount = totalCleared - restoredCount;

			const firstRestoredJob = restoredJobs[0] ?? null;
			if (firstRestoredJob) {
				pendingFocusTargetRef.current = { type: "job", jobKey: firstRestoredJob.jobKey };
				setSelectedJobKey(firstRestoredJob.jobKey);
			} else if (latestCache.jobs.length === 0) {
				pendingFocusTargetRef.current = { type: "empty" };
			}

			setPendingRestoreAllDismissed(false);
			setRestoreDismissedError(null);

			const message =
				restoredCount > 0 && olderCount > 0
					? `Restored ${restoredCount} dismissed job${restoredCount === 1 ? "" : "s"}. ${olderCount} older dismissed job${olderCount === 1 ? "" : "s"} will return on the next refresh.`
					: restoredCount > 0
						? `Restored ${restoredCount} dismissed job${restoredCount === 1 ? "" : "s"}. Any older dismissed jobs will return on the next refresh.`
						: `Cleared ${totalCleared} dismissed job${totalCleared === 1 ? "" : "s"}. Older dismissed jobs will return on the next refresh.`;

			setToast({
				message,
				variant: "success",
				durationMs: 6000,
				action: {
					label: "Undo",
					onClick: () => {
						void (async () => {
							const currentConfig = configRef.current;
							const mergedDismissedJobKeys = Array.from(
								new Set([...previousDismissedJobKeys, ...currentConfig.dismissedJobKeys]),
							);
							await saveConfig({ ...currentConfig, dismissedJobKeys: mergedDismissedJobKeys });
							setToast(null);
						})();
					},
				},
			});
		} catch (err) {
			if (isMountedRef.current) {
				setRestoreDismissedError(
					err instanceof Error ? err.message : "Failed to restore dismissed jobs.",
				);
			}
		} finally {
			isRestoringDismissedRef.current = false;
			if (isMountedRef.current) {
				setIsRestoringDismissed(false);
			}
		}
	}, [saveConfig, setSelectedJobKey]);

	const handleDismissJobs = async (jobsToDismiss: DiscoveredJob[]) => {
		const latest = configRef.current;
		const existingDismissed = new Set(latest.dismissedJobKeys);
		const activeJobsToDismiss = jobsToDismiss.filter((j) => !existingDismissed.has(j.jobKey));
		if (activeJobsToDismiss.length === 0) return;
		const dismissKeys = activeJobsToDismiss.map((j) => j.jobKey);
		const dismissKeySet = new Set(dismissKeys);

		if (activeJobsToDismiss.length === 1 && activeJobsToDismiss[0]) {
			const focusPool = showHidden ? visibleJobs : filteredJobs;
			const currentIndex = focusPool.findIndex((j) => j.jobKey === activeJobsToDismiss[0]?.jobKey);
			const nextJob =
				currentIndex >= 0
					? (focusPool[currentIndex + 1] ?? focusPool[currentIndex - 1] ?? null)
					: null;
			pendingFocusTargetRef.current = nextJob
				? { type: "job", jobKey: nextJob.jobKey }
				: { type: "empty" };
		} else {
			const nextRemaining = filteredJobs.find((j) => !dismissKeySet.has(j.jobKey)) ?? null;
			pendingFocusTargetRef.current = nextRemaining
				? { type: "job", jobKey: nextRemaining.jobKey }
				: { type: "empty" };
		}

		const nextDismissed = Array.from(new Set([...latest.dismissedJobKeys, ...dismissKeys]));
		await saveConfig({ ...latest, dismissedJobKeys: nextDismissed });

		setSelectedJobKeys((prev) => {
			const next = new Set(prev);
			for (const key of dismissKeys) next.delete(key);
			return next;
		});
		setMobileInspectorOpen(false);

		const singleJob = activeJobsToDismiss.length === 1 ? activeJobsToDismiss[0] : null;
		setToast({
			message: singleJob
				? `Dismissed "${singleJob.title}".`
				: `Dismissed ${activeJobsToDismiss.length} jobs.`,
			variant: "info",
			action: {
				label: "Undo",
				onClick: () => {
					void handleRestoreJobs(dismissKeys, singleJob?.title, { closeToast: true });
				},
			},
		});
	};

	const handleDismissJob = async (job: DiscoveredJob) => {
		await handleDismissJobs([job]);
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: focus transfer runs when filteredJobs updates after dismissal or restore dialog closes
	useEffect(() => {
		if (pendingRestoreAllDismissed) return;
		const target = pendingFocusTargetRef.current;
		if (!target) return;
		pendingFocusTargetRef.current = null;
		if (target.type === "job") {
			jobRowButtonRefs.current.get(target.jobKey)?.focus();
		} else {
			emptyStateHeadingRef.current?.focus();
		}
	}, [filteredJobs, pendingRestoreAllDismissed]);

	const emptyTitle =
		cache.jobs.length === 0
			? "No jobs fetched yet"
			: !showHidden && visiblePoolCount === 0 && hiddenCount > 0
				? "All cached jobs are hidden"
				: "No jobs match your filters";

	const emptyDescription =
		cache.jobs.length === 0
			? "Click Refresh Jobs to pull openings from your watchlist and public remote boards."
			: !showHidden && visiblePoolCount === 0 && hiddenCount > 0
				? "Toggle Show Hidden to review or restore previously dismissed roles."
				: activeFilterCount > 0
					? `${activeFilterCount} active ${activeFilterCount === 1 ? "filter is" : "filters are"} hiding all ${visiblePoolCount} cached ${visiblePoolCount === 1 ? "job" : "jobs"}. Clear filters to view all jobs.`
					: `All ${visiblePoolCount} cached ${visiblePoolCount === 1 ? "job is" : "jobs are"} hidden by your current view settings. Clear filters to view all jobs.`;

	const sharedInspectorProps: Omit<JobInspectorPaneProps, "onCloseMobile"> | null = selectedJob
		? {
				job: selectedJob,
				activeResumeName: activeVariant?.name ?? null,
				isQueued: queuedUrls.has(selectedJobCanonicalUrl),
				isApplied: appliedUrls.has(selectedJobCanonicalUrl),
				isSaved: savedUrls.has(selectedJobCanonicalUrl),
				isDismissed: dismissedSet.has(selectedJob.jobKey),
				onSendToQueue: (job) => void handleSendToQueue(job),
				onSave: (job) => void handleSaveJob(job),
				onDismiss: (job) => void handleDismissJob(job),
				onRestore: (job) => void handleRestoreJobs([job.jobKey], job.title),
				onOpenResumeVault: handleOpenResumeVault,
			}
		: null;

	const staleSourcesBanner = sourcesDirty ? (
		// biome-ignore lint/a11y/useSemanticElements: explicit role="status" live region for stale source notification
		<div
			role="status"
			aria-live="polite"
			className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-3.5 py-2.5 text-xs text-[var(--color-warning)] sm:flex-row sm:items-center sm:justify-between"
		>
			<div className="flex items-start gap-2.5 sm:items-center">
				<Info className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" aria-hidden="true" />
				<p className="font-medium leading-relaxed">
					Sources changed. Refresh jobs to update your feed (free boards use a 6-hour cache).
				</p>
			</div>
			<Button
				variant="primary"
				size="sm"
				disabled={refreshing}
				className="shrink-0"
				onClick={() => void handleRefresh(false)}
			>
				{refreshing ? "Refreshing..." : "Refresh Jobs"}
			</Button>
		</div>
	) : null;

	return (
		<div className="space-y-4">
			<PageHeader
				title="Job Discovery"
				subtitle="Local, zero-key job discovery from your ATS company watchlist and public boards, scored against your active resume."
				actions={
					<div className="flex items-center gap-2">
						<Button
							variant="secondary"
							size="sm"
							aria-expanded={showSourcesPanel}
							aria-controls={sourcesPanelId}
							onClick={() => setShowSourcesPanel((v) => !v)}
						>
							{showSourcesPanel ? "Hide Sources" : `Sources (${config.watchlist.length} watchlist)`}
						</Button>
						<div className="inline-flex">
							<Button
								variant="primary"
								size="sm"
								disabled={refreshing}
								className="rounded-r-none"
								leftIcon={
									<RefreshCw
										className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
										aria-hidden="true"
									/>
								}
								onClick={() => void handleRefresh(false)}
							>
								{refreshing ? "Refreshing..." : "Refresh Jobs"}
							</Button>
							<Popover
								open={showRefreshMenu}
								onOpenChange={setShowRefreshMenu}
								align="end"
								panelClassName="w-72"
								trigger={(triggerProps) => (
									<button
										{...triggerProps}
										type="button"
										disabled={refreshing}
										aria-label="Refresh options"
										className="inline-flex h-8 items-center justify-center rounded-r-[var(--radius-sm)] border-l border-white/20 bg-brand px-2 text-[var(--color-primary-text)] shadow-[var(--shadow-sm)] transition-colors hover:bg-brand-hover cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
									>
										<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
									</button>
								)}
							>
								<div className="flex items-start gap-2 text-xs text-ink-secondary">
									<Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
									<p className="leading-relaxed">
										Refresh Jobs uses a 6-hour cache for free boards. Force Refresh refreshes free
										boards immediately, while paid APIs still observe their 12-hour cooldown.
									</p>
								</div>
								<div className="mt-2.5 border-t border-border pt-2.5">
									<Button
										variant="secondary"
										size="sm"
										fullWidth
										disabled={refreshing}
										leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
										onClick={() => void handleRefresh(true)}
									>
										Force Refresh
									</Button>
								</div>
							</Popover>
						</div>
					</div>
				}
			/>

			{toast && !isMobileDialogOpen ? (
				<Toast
					message={toast.message}
					variant={toast.variant}
					action={toast.action}
					durationMs={toast.durationMs}
					onDismiss={dismissToast}
				/>
			) : null}

			{showSourcesPanel ? (
				<div id={sourcesPanelId}>
					<Card
						padding="md"
						header={
							<div className="flex items-center justify-between">
								<h2 className="text-sm font-semibold text-ink">Sources & Company Watchlist</h2>
								<Switch
									label="Auto-refresh every 12h"
									checked={config.autoRefreshEnabled}
									onChange={(checked) =>
										void saveConfig({ ...config, autoRefreshEnabled: checked })
									}
								/>
							</div>
						}
					>
						<div className="space-y-4">
							<div>
								<p className="mb-2 text-xs font-medium text-ink-secondary">
									Public Remote Boards (Zero-Key)
								</p>
								<div className="flex flex-wrap gap-2">
									{(["remotive", "arbeitnow", "themuse"] as const).map((src) => {
										const active = config.enabledPublicSources.includes(src);
										return (
											<ToggleChip
												key={src}
												pressed={active}
												variant="outline"
												onClick={() => void handleTogglePublicSource(src)}
											>
												{src === "remotive"
													? "Remotive"
													: src === "arbeitnow"
														? "Arbeitnow"
														: "The Muse"}
											</ToggleChip>
										);
									})}
								</div>
							</div>

							<div className="border-t border-border pt-3">
								<p className="mb-2 text-xs font-medium text-ink-secondary">
									ATS Company Watchlist (Direct Autofill-Ready Links)
								</p>
								<div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-4">
									<Select
										label="ATS Platform"
										value={newPlatform}
										options={[
											{ value: "greenhouse", label: "Greenhouse" },
											{ value: "lever", label: "Lever" },
											{ value: "ashby", label: "Ashby" },
										]}
										onChange={(e) => setNewPlatform(e.target.value as WatchlistPlatform)}
									/>
									<Input
										ref={watchlistSlugInputRef}
										label="Board Slug"
										placeholder="e.g. stripe, linear"
										value={newSlug}
										required
										error={watchlistSlugError || undefined}
										onChange={(e) => {
											setNewSlug(e.target.value);
											if (watchlistSlugError) setWatchlistSlugError("");
										}}
									/>
									<Input
										label="Company Name (Optional)"
										placeholder="e.g. Stripe"
										value={newCompanyLabel}
										onChange={(e) => setNewCompanyLabel(e.target.value)}
									/>
									<div className="flex items-end sm:mt-5">
										<Button
											variant="primary"
											size="sm"
											fullWidth
											leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
											onClick={() => void handleAddWatchlist()}
										>
											Add Company
										</Button>
									</div>
								</div>

								{config.watchlist.length > 0 ? (
									<div className="mt-3 flex flex-wrap gap-2">
										{config.watchlist.map((item) => (
											<span
												key={item.id}
												className="inline-flex items-center gap-1.5 rounded-full border border-border bg-subtle pl-2.5 pr-1 py-0.5 text-xs text-ink"
											>
												<span className="font-medium">{item.label || item.slug}</span>
												<span className="text-[10px] uppercase text-ink-muted">
													{item.platform}
												</span>
												<ChipRemoveButton
													aria-label={`Remove ${item.label || item.slug}`}
													tone="danger"
													onClick={() => void handleRemoveWatchlist(item.id)}
												/>
											</span>
										))}
									</div>
								) : null}
							</div>

							<AggregatorKeysPanel
								embedded
								reloadTrigger={paidApiReloadTrigger}
								onConfigSaved={handlePaidApiConfigSaved}
							/>

							{staleSourcesBanner}
						</div>
					</Card>
				</div>
			) : (
				staleSourcesBanner
			)}

			<Card
				padding="sm"
				footer={
					hasActiveFilters ? (
						<div className="flex items-start justify-between gap-3">
							<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
								{activeProfile ? (
									<span className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-brand/30 bg-brand-soft pl-2 pr-1 py-0.5 text-xs font-medium text-brand">
										<span>Preset: {activeProfile.name}</span>
										<ChipRemoveButton
											aria-label={`Clear saved search ${activeProfile.name}`}
											onClick={() => void saveConfig({ ...config, activeSearchId: null })}
										/>
									</span>
								) : null}
								{presetRulePills.map((pill) => (
									<span
										key={pill.key}
										className="inline-flex min-h-6 items-center rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-0.5 text-xs text-ink-secondary"
									>
										{pill.label}
									</span>
								))}
								{liveFilterPills.map((pill) => (
									<span
										key={pill.key}
										className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-border-strong bg-surface pl-2 pr-1 py-0.5 text-xs text-ink"
									>
										<span>{pill.label}</span>
										<ChipRemoveButton aria-label={pill.removeLabel} onClick={pill.onRemove} />
									</span>
								))}
							</div>
							<Button
								variant="ghost"
								size="xs"
								className="shrink-0 text-brand hover:text-brand-hover"
								onClick={() => void handleClearAllFilters()}
							>
								Clear All Filters
							</Button>
						</div>
					) : undefined
				}
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-1.5">
						<ToggleChip
							pressed={config.activeSearchId === null}
							variant="solid"
							onClick={() => void saveConfig({ ...config, activeSearchId: null })}
						>
							All Jobs
						</ToggleChip>
						{config.savedSearches.map((s) => (
							<span key={s.id} className="inline-flex items-center gap-0.5">
								<ToggleChip
									pressed={config.activeSearchId === s.id}
									variant="solid"
									onClick={() => void saveConfig({ ...config, activeSearchId: s.id })}
								>
									{s.name}
								</ToggleChip>
								<ChipRemoveButton
									aria-label={`Edit saved search ${s.name}`}
									tone="neutral"
									icon={<Pencil className="h-3.5 w-3.5" aria-hidden="true" />}
									onClick={() => handleStartEditSearch(s)}
								/>
								<ChipRemoveButton
									aria-label={`Delete saved search ${s.name}`}
									tone="danger"
									icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
									onClick={() => {
										setDeleteSearchError(null);
										setPendingDeleteSearch(s);
									}}
								/>
							</span>
						))}
						<Button
							variant="ghost"
							size="sm"
							aria-expanded={showNewSearch && editingSearchId === null}
							aria-controls={newSearchPanelId}
							leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
							onClick={handleToggleNewSearch}
						>
							New Search
						</Button>
					</div>

					<div className="flex flex-wrap items-center gap-3">
						{activeVariant && profile ? (
							<Popover
								open={showResumeMenu}
								onOpenChange={setShowResumeMenu}
								align="end"
								panelClassName="w-64 p-1.5"
								trigger={(triggerProps) => (
									<button
										{...triggerProps}
										type="button"
										className="inline-flex min-h-7 items-center gap-1.5 rounded-full border border-brand/25 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand transition-colors hover:bg-brand/15 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
									>
										<FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
										<span className="max-w-[220px] truncate">
											Active Resume: {activeVariant.name}
										</span>
										<ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									</button>
								)}
							>
								<div className="space-y-1">
									<p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
										Switch Active Resume
									</p>
									<div className="max-h-56 space-y-0.5 overflow-y-auto">
										{profile.variants.map((variant) => {
											const isSelected = variant.id === activeVariant.id;
											return (
												<button
													key={variant.id}
													type="button"
													aria-pressed={isSelected}
													onClick={() => void handleSelectResumeVariant(variant.id)}
													className={`flex w-full items-center justify-between gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-left text-xs transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${
														isSelected
															? "bg-brand-soft font-medium text-brand"
															: "text-ink hover:bg-subtle"
													}`}
												>
													<span className="min-w-0 flex-1 truncate">{variant.name}</span>
													{isSelected ? (
														<Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
													) : null}
												</button>
											);
										})}
									</div>
									<div className="border-t border-border pt-1.5">
										<Button
											type="button"
											variant="ghost"
											size="xs"
											fullWidth
											leftIcon={<FileText className="h-3.5 w-3.5" aria-hidden="true" />}
											onClick={handleOpenResumeVault}
										>
											Manage in Resume Vault
										</Button>
									</div>
								</div>
							</Popover>
						) : !initialLoading ? (
							<Button
								type="button"
								variant="secondary"
								size="xs"
								leftIcon={<FileText className="h-3.5 w-3.5" aria-hidden="true" />}
								onClick={handleOpenResumeVault}
							>
								Open Resume Vault
							</Button>
						) : null}
						<Switch
							label={`Show Hidden (${hiddenCount})`}
							checked={showHidden}
							onChange={setShowHidden}
						/>
					</div>
				</div>

				{showNewSearch ? (
					<form
						id={newSearchPanelId}
						noValidate
						onSubmit={(e) => {
							e.preventDefault();
							void handleSaveSearch();
						}}
						className="mt-3 grid grid-cols-1 gap-2 border-t border-border pt-3 sm:grid-cols-3"
					>
						<Input
							ref={searchNameInputRef}
							label="Profile Name"
							placeholder="e.g. Senior Data Analyst - Remote"
							required
							value={newSearchName}
							error={searchFormError || undefined}
							onChange={(e) => {
								setNewSearchName(e.target.value);
								if (searchFormError) setSearchFormError("");
							}}
						/>
						<Input
							label="Keywords (comma-separated)"
							placeholder="data analyst, sql, python"
							value={newSearchKeywords}
							onChange={(e) => setNewSearchKeywords(e.target.value)}
						/>
						<CountrySelect
							label="Country / Region"
							value={newSearchLocation}
							onChange={setNewSearchLocation}
						/>
						<Input
							label="Exclude Terms (comma-separated)"
							placeholder="intern, staff, clearance"
							value={newSearchExcluded}
							onChange={(e) => setNewSearchExcluded(e.target.value)}
						/>
						<Select
							label="Minimum Match Score"
							value={String(newSearchMinScore)}
							options={MATCH_SCORE_OPTIONS}
							onChange={(e) => setNewSearchMinScore(Number(e.target.value))}
						/>
						<div className="flex items-end pb-1">
							<Switch
								label="Remote only"
								checked={newSearchRemoteOnly}
								onChange={setNewSearchRemoteOnly}
							/>
						</div>
						<div className="flex items-end gap-2 sm:col-span-3">
							<Button type="submit" variant="primary" size="sm">
								{editingSearchId ? "Update Search" : "Save Search"}
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => {
									setShowNewSearch(false);
									resetSearchForm();
								}}
							>
								Cancel
							</Button>
						</div>
					</form>
				) : null}

				<div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
					<div className="relative min-w-0 flex-1 sm:min-w-[200px]">
						<label htmlFor={filterInputId} className="sr-only">
							Filter jobs by title, company, or skills
						</label>
						<Search
							className="pointer-events-none absolute left-2.5 top-2.5 z-10 h-3.5 w-3.5 text-ink-muted"
							aria-hidden="true"
						/>
						<Input
							id={filterInputId}
							type="search"
							value={searchText}
							onChange={(e) => setSearchText(e.target.value)}
							placeholder="Filter titles, companies, skills..."
							className="h-8 pl-8 pr-3 text-xs"
						/>
					</div>
					<CountrySelect value={countryFilter} onChange={setCountryFilter} />
					<Select
						aria-label="Filter by source"
						value={sourceFilter}
						options={sourceOptions}
						onChange={(e) => setSourceFilter(e.target.value)}
						className="h-8 min-w-[130px] text-xs"
					/>
					<Select
						aria-label="Minimum match score"
						value={String(minScore)}
						options={MATCH_SCORE_OPTIONS}
						onChange={(e) => setMinScore(Number(e.target.value))}
						className="h-8 min-w-[125px] text-xs"
					/>
					<Switch label="Remote" checked={remoteOnly} onChange={setRemoteOnly} />
					<Switch label="Hide Applied" checked={hideApplied} onChange={setHideApplied} />
				</div>
			</Card>

			{initialLoading ? (
				<JobDiscoverySkeleton statusLabel="Loading cached jobs" caption="Loading cached jobs..." />
			) : filteredJobs.length === 0 ? (
				<EmptyState
					headingRef={emptyStateHeadingRef}
					icon={<Compass className="h-6 w-6" aria-hidden="true" />}
					title={emptyTitle}
					description={emptyDescription}
					action={
						<div className="flex flex-wrap items-center justify-center gap-2">
							{cache.jobs.length === 0 ? (
								<Button variant="primary" size="sm" onClick={() => void handleRefresh(false)}>
									Refresh Jobs
								</Button>
							) : !showHidden && visiblePoolCount === 0 && hiddenCount > 0 ? (
								<Button variant="secondary" size="sm" onClick={() => setShowHidden(true)}>
									Show Hidden ({hiddenCount})
								</Button>
							) : (
								<Button variant="primary" size="sm" onClick={() => void handleClearAllFilters()}>
									Clear Filters
								</Button>
							)}
							{config.dismissedJobKeys.length > 0 ? (
								<Button
									variant="secondary"
									size="sm"
									leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
									onClick={() => {
										setRestoreDismissedError(null);
										setPendingRestoreAllDismissed(true);
									}}
								>
									Restore dismissed ({config.dismissedJobKeys.length})
								</Button>
							) : null}
						</div>
					}
				/>
			) : (
				<div className="flex flex-col items-start gap-4 lg:flex-row">
					<div className="relative flex w-full flex-col gap-2.5 lg:w-[42%]">
						<div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
							{/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" live region for filtered job count */}
							<p
								role="status"
								aria-live="polite"
								aria-atomic="true"
								className="text-xs text-ink-muted"
							>
								{visibleJobs.length < filteredJobs.length
									? `Showing ${visibleJobs.length} of ${filteredJobs.length} matching (${visiblePoolCount} cached jobs)`
									: `Showing ${filteredJobs.length} of ${visiblePoolCount} cached jobs`}
							</p>
							<div className="flex items-center gap-2">
								{config.dismissedJobKeys.length > 0 ? (
									<Button
										variant="ghost"
										size="xs"
										leftIcon={<RotateCcw className="h-3 w-3" aria-hidden="true" />}
										onClick={() => {
											setRestoreDismissedError(null);
											setPendingRestoreAllDismissed(true);
										}}
									>
										Restore dismissed ({config.dismissedJobKeys.length})
									</Button>
								) : null}
								<span className="text-[11px] font-medium text-ink-muted">
									Sorted by Match Score
								</span>
							</div>
						</div>

						<div className={`space-y-2 ${selectedVisibleJobs.length > 0 ? "pb-16" : ""}`}>
							{visibleJobs.map((job, index) => {
								const canonical = jobIndex.canonicalUrlByJobKey.get(job.jobKey) ?? "";
								const isQueued = queuedUrls.has(canonical);
								const isApplied = appliedUrls.has(canonical);
								const isSaved = savedUrls.has(canonical);
								const isDismissed = dismissedSet.has(job.jobKey);
								const isSelected = selectedJob?.jobKey === job.jobKey;
								const isChecked = selectedJobKeys.has(job.jobKey);
								const hasKeywords =
									job.matchedKeywords.length > 0 || job.missingKeywords.length > 0;

								return (
									<div
										key={job.jobKey}
										className={`relative rounded-[var(--radius-lg)] border p-3.5 shadow-[var(--shadow-sm)] transition-colors ${
											isSelected
												? "border-brand border-l-4 border-l-brand bg-brand-soft/60"
												: "border-border bg-surface hover:bg-subtle/60"
										}`}
									>
										<div className="flex items-start gap-2.5">
											<input
												type="checkbox"
												aria-label={`Select ${job.title}`}
												checked={isChecked}
												onChange={() => handleToggleCheckbox(job.jobKey)}
												className="relative z-10 mt-0.5 h-4 w-4 shrink-0 rounded border-border-strong accent-[var(--color-primary)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
											/>
											<div className="min-w-0 flex-1">
												<div className="flex items-start justify-between gap-2">
													<h3 className="min-w-0 flex-1">
														<button
															ref={(el) => {
																if (el) {
																	jobRowButtonRefs.current.set(job.jobKey, el);
																} else {
																	jobRowButtonRefs.current.delete(job.jobKey);
																}
															}}
															type="button"
															aria-current={isSelected ? "true" : undefined}
															onClick={() => handleSelectRow(job)}
															onKeyDown={(event) => handleRowKeyDown(event, index)}
															className="block max-w-full truncate rounded text-left text-sm font-semibold text-ink cursor-pointer after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
														>
															{job.title}
														</button>
													</h3>
													<Badge
														variant={getMatchBadgeVariant(job.matchScore)}
														className="shrink-0"
													>
														{job.matchScore !== null ? `${job.matchScore}% Match` : "Unscored"}
													</Badge>
												</div>

												<p className="mt-0.5 truncate text-xs text-ink-secondary">
													{job.company}
													{job.location ? ` · ${job.location}` : ""}
												</p>

												<div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
													<div className="flex flex-wrap items-center gap-1.5">
														<span className="text-[11px] font-medium text-ink-muted">
															{hasKeywords
																? `${job.matchedKeywords.length} matched · ${job.missingKeywords.length} missing`
																: "Unscored"}
														</span>
														{isQueued ? <Badge variant="primary">Queued</Badge> : null}
														{isApplied ? (
															<Badge
																variant="success"
																icon={
																	<span
																		className="block h-1.5 w-1.5 rounded-full bg-[var(--color-success)]"
																		aria-hidden="true"
																	/>
																}
															>
																Applied
															</Badge>
														) : isSaved ? (
															<Badge variant="success">Saved</Badge>
														) : null}
														{isDismissed ? <Badge variant="warning">Hidden</Badge> : null}
													</div>

													<div className="flex items-center gap-1.5">
														{isDismissed ? (
															<Button
																variant="secondary"
																size="xs"
																className="relative z-10"
																leftIcon={<RotateCcw className="h-3 w-3" aria-hidden="true" />}
																onClick={() => void handleRestoreJobs([job.jobKey], job.title)}
															>
																Restore
															</Button>
														) : null}
														<span className="rounded bg-subtle px-1.5 py-0.5 text-[10px] font-semibold uppercase text-ink-muted">
															{job.source.toUpperCase()}
														</span>
													</div>
												</div>
											</div>
										</div>
									</div>
								);
							})}
							{remainingCount > 0 ? (
								<div className="flex justify-center pt-1">
									<Button
										variant="secondary"
										size="sm"
										onClick={() =>
											setPagination({
												filterKey: filterResetKey,
												visibleCount: visibleLimit + JOB_DISCOVERY_PAGE_SIZE,
											})
										}
									>
										Show more ({Math.min(JOB_DISCOVERY_PAGE_SIZE, remainingCount)} of{" "}
										{remainingCount} remaining)
									</Button>
								</div>
							) : null}
						</div>

						{selectedVisibleJobs.length > 0 ? (
							<section
								aria-label="Batch actions"
								className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-lg)] border border-border-strong bg-surface px-3.5 py-2.5 shadow-[var(--shadow-md)]"
							>
								<span className="text-xs font-semibold text-ink">
									{selectedVisibleJobs.length} selected
								</span>
								<div className="flex items-center gap-1.5">
									{selectedQueueableJobs.length > 0 ? (
										<Button
											variant="primary"
											size="sm"
											leftIcon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
											onClick={() => void handleBatchSendToQueue()}
										>
											Send {selectedQueueableJobs.length} to Queue
										</Button>
									) : null}
									{selectedHiddenJobs.length > 0 ? (
										<Button
											variant={selectedQueueableJobs.length === 0 ? "primary" : "secondary"}
											size="sm"
											leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
											onClick={() =>
												void handleRestoreJobs(
													selectedHiddenJobs.map((j) => j.jobKey),
													selectedHiddenJobs.length === 1
														? selectedHiddenJobs[0]?.title
														: undefined,
												)
											}
										>
											Restore {selectedHiddenJobs.length}
										</Button>
									) : null}
									{selectedActiveJobs.length > 0 ? (
										<Button
											variant="secondary"
											size="sm"
											onClick={() => void handleDismissJobs(selectedActiveJobs)}
										>
											Dismiss
										</Button>
									) : null}
									<Button variant="ghost" size="sm" onClick={() => setSelectedJobKeys(new Set())}>
										Clear
									</Button>
								</div>
							</section>
						) : null}
					</div>

					{sharedInspectorProps ? (
						<div className="hidden w-full lg:sticky lg:top-6 lg:flex lg:max-h-[calc(100vh-2rem)] lg:w-[58%] lg:flex-col">
							<JobInspectorPane {...sharedInspectorProps} />
						</div>
					) : null}
				</div>
			)}

			<Modal
				open={isMobileDialogOpen}
				variant="drawer"
				hideHeader
				ariaLabel={selectedJob ? `Job details for ${selectedJob.title}` : "Job details"}
				onClose={() => setMobileInspectorOpen(false)}
				fallbackFocusRef={mobileFallbackFocusRef}
				shouldRestoreFocus={() => !pendingFocusTargetRef.current}
				className="lg:hidden"
				contentClassName="flex h-full min-h-0 flex-col gap-3 overflow-hidden bg-canvas p-3 sm:p-4"
			>
				{sharedInspectorProps ? (
					<>
						{toast ? (
							<Toast
								message={toast.message}
								variant={toast.variant}
								action={toast.action}
								durationMs={toast.durationMs}
								onDismiss={dismissToast}
							/>
						) : null}
						<JobInspectorPane
							{...sharedInspectorProps}
							onCloseMobile={() => setMobileInspectorOpen(false)}
						/>
					</>
				) : null}
			</Modal>

			<ConfirmDialog
				open={pendingDeleteSearch !== null}
				title="Delete saved search"
				message={
					pendingDeleteSearch ? (
						<div className="space-y-3">
							<p className="text-sm text-ink-secondary">
								{`Delete "${pendingDeleteSearch.name}"? This cannot be undone.`}
							</p>
							{deleteSearchError ? (
								<div
									role="alert"
									className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-3 py-2 text-xs text-[var(--color-danger)]"
								>
									<CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
									<p className="min-w-0 flex-1 break-words leading-relaxed">{deleteSearchError}</p>
								</div>
							) : null}
						</div>
					) : null
				}
				confirmLabel="Delete"
				cancelLabel="Cancel"
				danger
				busy={isDeletingSearch}
				busyLabel="Deleting..."
				onCancel={() => {
					if (!isDeletingSearchRef.current) {
						setDeleteSearchError(null);
						setPendingDeleteSearch(null);
					}
				}}
				onConfirm={() => {
					if (!pendingDeleteSearch || isDeletingSearchRef.current) return;
					void handleDeleteSearch(pendingDeleteSearch);
				}}
			/>

			<ConfirmDialog
				open={
					pendingRestoreAllDismissed &&
					(isRestoringDismissed ||
						restoreDismissedError !== null ||
						config.dismissedJobKeys.length > 0)
				}
				title="Restore all dismissed jobs?"
				message={(() => {
					const olderCount = Math.max(0, config.dismissedJobKeys.length - hiddenCount);
					const copy =
						hiddenCount > 0 && olderCount > 0
							? `This restores ${hiddenCount} cached dismissed ${hiddenCount === 1 ? "job" : "jobs"} now and allows ${olderCount} older dismissed ${olderCount === 1 ? "job" : "jobs"} to return on the next refresh. You can undo right after restoring.`
							: hiddenCount > 0
								? `This restores ${hiddenCount} cached dismissed ${hiddenCount === 1 ? "job" : "jobs"} now. You can undo right after restoring.`
								: `This clears ${olderCount} older dismissed ${olderCount === 1 ? "job" : "jobs"} so ${olderCount === 1 ? "it" : "they"} can return on the next refresh. You can undo right after restoring.`;
					return (
						<div className="space-y-3">
							<p className="text-sm text-ink-secondary">{copy}</p>
							{restoreDismissedError ? (
								<div
									role="alert"
									className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-3 py-2 text-xs text-[var(--color-danger)]"
								>
									<CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
									<p className="min-w-0 flex-1 break-words leading-relaxed">
										{restoreDismissedError}
									</p>
								</div>
							) : null}
						</div>
					);
				})()}
				confirmLabel="Restore all"
				cancelLabel="Cancel"
				danger
				busy={isRestoringDismissed}
				busyLabel="Restoring..."
				onCancel={() => {
					if (!isRestoringDismissedRef.current) {
						setRestoreDismissedError(null);
						setPendingRestoreAllDismissed(false);
					}
				}}
				onConfirm={() => {
					if (isRestoringDismissedRef.current) return;
					void handleRestoreDismissed();
				}}
			/>
		</div>
	);
}
