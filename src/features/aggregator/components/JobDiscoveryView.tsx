import {
	ChevronDown,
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
	type KeyboardEvent as ReactKeyboardEvent,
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
	type QueueState,
	QueueStateSchema,
	type SavedSearchProfile,
	type WatchlistPlatform,
} from "../../../core/schema";
import { STORAGE_KEYS, localStore } from "../../../core/storage";
import { normalizeCanonicalUrl } from "../../history/utils/historyDedup";
import {
	JOB_SOURCE_LABELS,
	buildDiscoveredJobIndex,
	computeResumeVariantHash,
	filterIndexedDiscoveredJobs,
	getAvailableSourceOptions,
	rescoreCachedJobs,
} from "../utils/jobPipeline";
import { CountrySelect } from "./CountrySelect";
import { JobInspectorPane } from "./JobInspectorPane";

export const JOB_DISCOVERY_PAGE_SIZE = 40;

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

function isDesktopViewport(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
		return true;
	}
	return window.matchMedia("(min-width: 1024px)").matches;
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

const FOCUSABLE_SELECTOR =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusableElements(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
		(el) => !el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true",
	);
}

interface ToastState {
	message: string;
	variant: ToastVariant;
	durationMs?: number;
	action?: ToastAction;
}

export function JobDiscoveryView() {
	const [initialLoading, setInitialLoading] = useState(true);
	const [config, setConfig] = useState<AggregatorConfig>(DEFAULT_AGGREGATOR_CONFIG);
	const [cache, setCache] = useState<AggregatorCache>(DEFAULT_AGGREGATOR_CACHE);
	const [profile, setProfile] = useState<CandidateProfile | null>(null);
	const [savedUrls, setSavedUrls] = useState<Set<string>>(new Set());
	const [appliedUrls, setAppliedUrls] = useState<Set<string>>(new Set());
	const [queuedUrls, setQueuedUrls] = useState<Set<string>>(new Set());
	const [refreshing, setRefreshing] = useState(false);
	const [toast, setToast] = useState<ToastState | null>(null);

	// Split-pane selection & batch state
	const [selectedJobKey, setSelectedJobKey] = useState<string | null>(null);
	const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
	const [selectedJobKeys, setSelectedJobKeys] = useState<Set<string>>(new Set());
	const [showHidden, setShowHidden] = useState(false);

	// Live filter state
	const [searchText, setSearchText] = useState("");
	const deferredSearchText = useDeferredValue(searchText);
	const [countryFilter, setCountryFilter] = useState("");
	const [sourceFilter, setSourceFilter] = useState("all");
	const [remoteOnly, setRemoteOnly] = useState(false);
	const [hideApplied, setHideApplied] = useState(true);
	const [minScore, setMinScore] = useState(0);
	const [pagination, setPagination] = useState({
		filterKey: "",
		visibleCount: JOB_DISCOVERY_PAGE_SIZE,
	});

	// Watchlist form state
	const [showSourcesPanel, setShowSourcesPanel] = useState(false);
	const [newPlatform, setNewPlatform] = useState<WatchlistPlatform>("greenhouse");
	const [newSlug, setNewSlug] = useState("");
	const [newCompanyLabel, setNewCompanyLabel] = useState("");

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
	const [showRefreshMenu, setShowRefreshMenu] = useState(false);

	const idPrefix = useId();
	const sourcesPanelId = `${idPrefix}-sources-panel`;
	const newSearchPanelId = `${idPrefix}-new-search-panel`;
	const filterInputId = `${idPrefix}-filter-input`;
	const refreshMenuId = `${idPrefix}-refresh-menu`;

	const searchNameInputRef = useRef<HTMLInputElement | null>(null);
	const refreshMenuContainerRef = useRef<HTMLDivElement | null>(null);
	const refreshMenuTriggerRef = useRef<HTMLButtonElement | null>(null);

	const jobRowButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const mobileDialogRef = useRef<HTMLDialogElement | null>(null);
	const emptyStateHeadingRef = useRef<HTMLHeadingElement | null>(null);
	const pendingFocusTargetRef = useRef<{ type: "job"; jobKey: string } | { type: "empty" } | null>(
		null,
	);
	const configRef = useRef<AggregatorConfig>(config);
	configRef.current = config;
	const cacheRef = useRef<AggregatorCache>(cache);
	cacheRef.current = cache;

	const dismissToast = useCallback(() => setToast(null), []);

	const syncRescoreIfNeeded = useCallback(
		async (cached: AggregatorCache, currentProfile: CandidateProfile | null) => {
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
			if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
				try {
					await chrome.runtime.sendMessage({ type: "AGGREGATOR_RESCORE", force: false });
					const updated = await localStore.getAggregatorCache();
					setCache(updated);
					return updated;
				} catch {
					// Fall back to local rescore below when background worker is unavailable.
				}
			}
			const rescored = rescoreCachedJobs(cached, resumeVariant);
			if (rescored.rescored) {
				await localStore.setAggregatorCache(rescored.cache);
				setCache(rescored.cache);
				return rescored.cache;
			}
			return cached;
		},
		[],
	);

	const loadData = useCallback(async () => {
		try {
			const [cfg, cached, history, queue, loadedProfile] = await Promise.all([
				localStore.getAggregatorConfig(),
				localStore.getAggregatorCache(),
				localStore.getHistory(),
				localStore.getQueueState(),
				localStore.getProfile(),
			]);
			configRef.current = cfg;
			cacheRef.current = cached;
			setConfig(cfg);
			setCache(cached);
			setProfile(loadedProfile);
			const { savedUrls: nextSavedUrls, appliedUrls: nextAppliedUrls } =
				deriveHistoryUrlSets(history);
			setSavedUrls(nextSavedUrls);
			setAppliedUrls(nextAppliedUrls);
			setQueuedUrls(deriveQueueUrlSet(queue));
			await syncRescoreIfNeeded(cached, loadedProfile);
		} finally {
			setInitialLoading(false);
		}
	}, [syncRescoreIfNeeded]);

	useEffect(() => {
		let active = true;
		void loadData();
		if (typeof chrome === "undefined" || !chrome.storage?.onChanged) {
			return () => {
				active = false;
			};
		}
		const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName?: string) => {
			if (areaName !== "local") return;
			if (STORAGE_KEYS.profile in changes) {
				void Promise.all([localStore.getProfile(), localStore.getAggregatorCache()]).then(
					async ([nextProfile, latestCache]) => {
						if (!active) return;
						setProfile(nextProfile);
						setCache(latestCache);
						await syncRescoreIfNeeded(latestCache, nextProfile);
					},
				);
			} else {
				const cacheChange = changes[STORAGE_KEYS.aggregatorCache];
				if (cacheChange) {
					if (cacheChange.newValue !== undefined) {
						const parsed = AggregatorCacheSchema.safeParse(cacheChange.newValue);
						if (parsed.success && active) {
							setCache(parsed.data);
						} else {
							void localStore.getAggregatorCache().then((cached) => {
								if (active) setCache(cached);
							});
						}
					} else {
						void localStore.getAggregatorCache().then((cached) => {
							if (active) setCache(cached);
						});
					}
				}
			}
			const configChange = changes[STORAGE_KEYS.aggregatorConfig];
			if (configChange) {
				if (configChange.newValue !== undefined) {
					const parsed = AggregatorConfigSchema.safeParse(configChange.newValue);
					if (parsed.success && active) {
						setConfig(parsed.data);
					} else {
						void localStore.getAggregatorConfig().then((cfg) => {
							if (active) setConfig(cfg);
						});
					}
				} else {
					void localStore.getAggregatorConfig().then((cfg) => {
						if (active) setConfig(cfg);
					});
				}
			}
			const historyChange = changes[STORAGE_KEYS.history];
			if (historyChange) {
				const applyHistory = (history: HistoryStore) => {
					if (!active) return;
					const { savedUrls: nextSavedUrls, appliedUrls: nextAppliedUrls } =
						deriveHistoryUrlSets(history);
					setSavedUrls(nextSavedUrls);
					setAppliedUrls(nextAppliedUrls);
				};
				if (historyChange.newValue !== undefined) {
					const parsed = HistoryStoreSchema.safeParse(historyChange.newValue);
					if (parsed.success) {
						applyHistory(parsed.data);
					} else {
						void localStore.getHistory().then(applyHistory);
					}
				} else {
					void localStore.getHistory().then(applyHistory);
				}
			}
			const queueChange = changes[STORAGE_KEYS.queueState];
			if (queueChange) {
				const applyQueue = (queue: QueueState) => {
					if (!active) return;
					setQueuedUrls(deriveQueueUrlSet(queue));
				};
				if (queueChange.newValue !== undefined) {
					const parsed = QueueStateSchema.safeParse(queueChange.newValue);
					if (parsed.success) {
						applyQueue(parsed.data);
					} else {
						void localStore.getQueueState().then(applyQueue);
					}
				} else {
					void localStore.getQueueState().then(applyQueue);
				}
			}
		};
		chrome.storage.onChanged.addListener(listener);
		return () => {
			active = false;
			chrome.storage.onChanged.removeListener(listener);
		};
	}, [loadData, syncRescoreIfNeeded]);

	const saveConfig = useCallback(async (next: AggregatorConfig) => {
		configRef.current = next;
		setConfig(next);
		await localStore.setAggregatorConfig(next);
	}, []);

	const activeVariant = useMemo(
		() =>
			profile?.variants.find((v) => v.id === profile.activeVariantId) ??
			profile?.variants[0] ??
			null,
		[profile],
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
		if (sourceFilter !== "all" && !sourceOptions.some((opt) => opt.value === sourceFilter)) {
			setSourceFilter("all");
		}
	}, [sourceFilter, sourceOptions]);

	useEffect(() => {
		if (!showRefreshMenu) return;
		const handleMouseDown = (event: MouseEvent) => {
			if (
				refreshMenuContainerRef.current &&
				!refreshMenuContainerRef.current.contains(event.target as Node)
			) {
				setShowRefreshMenu(false);
			}
		};
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setShowRefreshMenu(false);
				refreshMenuTriggerRef.current?.focus();
			}
		};
		document.addEventListener("mousedown", handleMouseDown);
		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("mousedown", handleMouseDown);
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [showRefreshMenu]);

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
		return pills;
	}, [searchText, countryFilter, sourceFilter, minScore, remoteOnly]);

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
		() => filteredJobs.filter((j) => selectedJobKeys.has(j.jobKey)),
		[filteredJobs, selectedJobKeys],
	);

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

	useEffect(() => {
		if (!isMobileDialogOpen) return;
		const dialog = mobileDialogRef.current;
		if (!dialog) return;

		const previousActive =
			document.activeElement instanceof HTMLElement ? document.activeElement : null;

		if (typeof dialog.showModal === "function") {
			if (!dialog.open) {
				dialog.showModal();
			}
		} else {
			dialog.setAttribute("open", "");
		}

		if (!dialog.contains(document.activeElement)) {
			dialog.focus();
		}

		const handleCancel = (event: Event) => {
			event.preventDefault();
			setMobileInspectorOpen(false);
		};

		dialog.addEventListener("cancel", handleCancel);

		return () => {
			dialog.removeEventListener("cancel", handleCancel);
			if (dialog.open) {
				if (typeof dialog.close === "function") {
					dialog.close();
				} else {
					dialog.removeAttribute("open");
				}
			}
			if (!pendingFocusTargetRef.current && previousActive?.isConnected) {
				previousActive.focus();
			}
		};
	}, [isMobileDialogOpen]);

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

	const handleMobileDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
		if (event.key === "Escape") {
			event.preventDefault();
			setMobileInspectorOpen(false);
			return;
		}
		if (event.key !== "Tab") return;
		const dialog = mobileDialogRef.current;
		if (!dialog) return;
		const focusable = getFocusableElements(dialog);
		if (focusable.length === 0) {
			event.preventDefault();
			dialog.focus();
			return;
		}
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		const active = document.activeElement;
		if (event.shiftKey) {
			if (active === first || active === dialog || !dialog.contains(active)) {
				event.preventDefault();
				last?.focus();
			}
		} else if (active === last || !dialog.contains(active)) {
			event.preventDefault();
			first?.focus();
		}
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
				await loadData();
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

	const handleAddWatchlist = async () => {
		const slug = newSlug.trim();
		if (!slug) return;
		const next: AggregatorConfig = {
			...config,
			watchlist: [
				...config.watchlist,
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
		setNewSlug("");
		setNewCompanyLabel("");
		setToast({
			message: `Added ${newCompanyLabel.trim() || slug} to watchlist.`,
			variant: "success",
		});
	};

	const handleRemoveWatchlist = async (id: string) => {
		await saveConfig({
			...config,
			watchlist: config.watchlist.filter((c) => c.id !== id),
		});
	};

	const handleTogglePublicSource = async (source: PublicJobSourceId) => {
		const exists = config.enabledPublicSources.includes(source);
		const nextSources = exists
			? config.enabledPublicSources.filter((s) => s !== source)
			: [...config.enabledPublicSources, source];
		await saveConfig({ ...config, enabledPublicSources: nextSources });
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

	const handleDeleteSearch = async (id: string) => {
		if (editingSearchId === id) {
			resetSearchForm();
			setShowNewSearch(false);
		}
		const remaining = config.savedSearches.filter((s) => s.id !== id);
		await saveConfig({
			...config,
			savedSearches: remaining,
			activeSearchId:
				config.activeSearchId === id ? (remaining[0]?.id ?? null) : config.activeSearchId,
		});
	};

	const handleSendToQueue = async (job: DiscoveredJob) => {
		const canonical =
			jobIndex.canonicalUrlByJobKey.get(job.jobKey) ?? normalizeCanonicalUrl(job.url);
		if (appliedUrls.has(canonical) || queuedUrls.has(canonical)) return;
		if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
			setToast({
				message: `Failed to send "${job.title}" to Tab Queue.`,
				variant: "danger",
			});
			return;
		}
		try {
			const response = (await chrome.runtime.sendMessage({
				type: "QUEUE_ADD_URLS",
				urls: [job.url],
			})) as { ok?: boolean; error?: string } | undefined;
			if (response?.ok) {
				setQueuedUrls((prev) => new Set([...prev, canonical]));
				setToast({ message: `Sent "${job.title}" to Tab Queue.`, variant: "success" });
				return;
			}
			setToast({
				message: response?.error ?? `Failed to send "${job.title}" to Tab Queue.`,
				variant: "danger",
			});
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : `Failed to send "${job.title}" to Tab Queue.`,
				variant: "danger",
			});
		}
	};

	const handleBatchSendToQueue = async () => {
		if (selectedQueueableJobs.length === 0) return;
		const jobsToQueue = selectedQueueableJobs;
		const urls = jobsToQueue.map((j) => j.url);
		if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
			setToast({
				message: `Failed to send ${urls.length} job${urls.length === 1 ? "" : "s"} to Tab Queue.`,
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
				setQueuedUrls((prev) => {
					const next = new Set(prev);
					for (const job of jobsToQueue) {
						next.add(
							jobIndex.canonicalUrlByJobKey.get(job.jobKey) ?? normalizeCanonicalUrl(job.url),
						);
					}
					return next;
				});
				setSelectedJobKeys(new Set());
				setToast({
					message: `Sent ${urls.length} job${urls.length === 1 ? "" : "s"} to Tab Queue.`,
					variant: "success",
				});
				return;
			}
			setToast({
				message:
					response?.error ??
					`Failed to send ${urls.length} job${urls.length === 1 ? "" : "s"} to Tab Queue.`,
				variant: "danger",
			});
		} catch (err) {
			setToast({
				message:
					err instanceof Error
						? err.message
						: `Failed to send ${urls.length} job${urls.length === 1 ? "" : "s"} to Tab Queue.`,
				variant: "danger",
			});
		}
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
				setSavedUrls((prev) => new Set([...prev, canonical]));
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
		[saveConfig],
	);

	const handleRestoreDismissed = useCallback(async () => {
		const latestConfig = configRef.current;
		const latestCache = cacheRef.current;
		const totalCleared = latestConfig.dismissedJobKeys.length;
		if (totalCleared === 0) return;

		const dismissedKeySet = new Set(latestConfig.dismissedJobKeys);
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

		await saveConfig({ ...latestConfig, dismissedJobKeys: [] });

		const message =
			restoredCount > 0 && olderCount > 0
				? `Restored ${restoredCount} dismissed job${restoredCount === 1 ? "" : "s"}. ${olderCount} older dismissed job${olderCount === 1 ? "" : "s"} will return on the next refresh.`
				: restoredCount > 0
					? `Restored ${restoredCount} dismissed job${restoredCount === 1 ? "" : "s"}. Any older dismissed jobs will return on the next refresh.`
					: `Cleared ${totalCleared} dismissed job${totalCleared === 1 ? "" : "s"}. Older dismissed jobs will return on the next refresh.`;

		setToast({ message, variant: "success" });
	}, [saveConfig]);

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
			durationMs: 6000,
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

	// biome-ignore lint/correctness/useExhaustiveDependencies: focus transfer runs when filteredJobs updates after dismissal
	useEffect(() => {
		const target = pendingFocusTargetRef.current;
		if (!target) return;
		pendingFocusTargetRef.current = null;
		if (target.type === "job") {
			jobRowButtonRefs.current.get(target.jobKey)?.focus();
		} else {
			emptyStateHeadingRef.current?.focus();
		}
	}, [filteredJobs]);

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
						<div ref={refreshMenuContainerRef} className="relative inline-flex">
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
							<button
								ref={refreshMenuTriggerRef}
								type="button"
								disabled={refreshing}
								aria-label="Refresh options"
								aria-expanded={showRefreshMenu}
								aria-controls={refreshMenuId}
								aria-haspopup="true"
								onClick={() => setShowRefreshMenu((v) => !v)}
								className="inline-flex h-8 items-center justify-center rounded-r-[var(--radius-sm)] border-l border-white/20 bg-brand px-2 text-[var(--color-primary-text)] shadow-[var(--shadow-sm)] transition-colors hover:bg-brand-hover cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
							>
								<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
							</button>
							{showRefreshMenu ? (
								<div
									id={refreshMenuId}
									className="absolute right-0 top-full z-20 mt-1.5 w-72 rounded-[var(--radius-lg)] border border-border-strong bg-surface p-3 shadow-[var(--shadow-md)]"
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
								</div>
							) : null}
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
								<div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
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
										label="Board Slug"
										placeholder="e.g. stripe, linear"
										value={newSlug}
										onChange={(e) => setNewSlug(e.target.value)}
									/>
									<Input
										label="Company Name (Optional)"
										placeholder="e.g. Stripe"
										value={newCompanyLabel}
										onChange={(e) => setNewCompanyLabel(e.target.value)}
									/>
									<div className="flex items-end">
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
						</div>
					</Card>
				</div>
			) : null}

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
									onClick={() => setPendingDeleteSearch(s)}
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
						{activeVariant ? (
							<span className="inline-flex items-center gap-1.5 rounded-full border border-brand/25 bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
								<FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
								<span>Active Resume: {activeVariant.name}</span>
							</span>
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
				// biome-ignore lint/a11y/useSemanticElements: explicit role="status" loading skeleton for assistive technologies
				<div
					role="status"
					aria-label="Loading cached jobs"
					className="flex flex-col items-start gap-4 lg:flex-row"
				>
					<span className="sr-only">Loading cached jobs...</span>
					<div className="flex w-full flex-col gap-2.5 lg:w-[42%]">
						<p aria-hidden="true" className="px-0.5 text-xs text-ink-muted">
							Loading cached jobs...
						</p>
						<div className="space-y-2">
							{["job-1", "job-2", "job-3", "job-4"].map((id, idx) => (
								<div
									key={id}
									className="min-h-[104px] space-y-2.5 rounded-[var(--radius-lg)] border border-border bg-surface p-3.5 shadow-[var(--shadow-sm)] animate-pulse"
								>
									<div className="flex items-center justify-between gap-2">
										<div
											className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${
												idx === 0 ? "w-3/5" : idx === 1 ? "w-2/3" : idx === 2 ? "w-1/2" : "w-3/4"
											}`}
										/>
										<div className="h-5 w-16 shrink-0 rounded-[var(--radius-sm)] bg-subtle" />
									</div>
									<div
										className={`h-3.5 rounded-[var(--radius-sm)] bg-subtle ${
											idx % 2 === 0 ? "w-2/3" : "w-1/2"
										}`}
									/>
									<div className="flex items-center gap-1.5 pt-0.5">
										<div className="h-5 w-16 rounded-[var(--radius-sm)] bg-subtle" />
										<div className="h-5 w-20 rounded-[var(--radius-sm)] bg-subtle" />
									</div>
								</div>
							))}
						</div>
					</div>
					<div className="hidden w-full lg:block lg:w-[58%]">
						<div className="min-h-[420px] space-y-5 rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] animate-pulse">
							<div className="space-y-2">
								<div className="h-6 w-2/3 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-4 w-1/3 rounded-[var(--radius-sm)] bg-subtle" />
							</div>
							<div className="flex items-center gap-2">
								<div className="h-8 w-28 rounded-[var(--radius-md)] bg-subtle" />
								<div className="h-8 w-24 rounded-[var(--radius-md)] bg-subtle" />
								<div className="h-8 w-24 rounded-[var(--radius-md)] bg-subtle" />
							</div>
							<div className="space-y-2.5 border-t border-border pt-4">
								<div className="h-3.5 w-full rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3.5 w-11/12 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3.5 w-4/5 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3.5 w-5/6 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3.5 w-2/3 rounded-[var(--radius-sm)] bg-subtle" />
							</div>
						</div>
					</div>
				</div>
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
									onClick={() => void handleRestoreDismissed()}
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
										onClick={() => void handleRestoreDismissed()}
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
										className={`rounded-[var(--radius-lg)] border p-3.5 shadow-[var(--shadow-sm)] transition-colors ${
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
												className="mt-0.5 h-4 w-4 shrink-0 rounded border-border-strong accent-[var(--color-primary)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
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
															className="block max-w-full truncate rounded text-left text-sm font-semibold text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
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

					{selectedJob ? (
						<div className="hidden w-full lg:sticky lg:top-6 lg:block lg:max-h-[calc(100vh-2rem)] lg:w-[58%] lg:overflow-y-auto">
							<JobInspectorPane
								job={selectedJob}
								activeResumeName={activeVariant?.name ?? null}
								isQueued={queuedUrls.has(selectedJobCanonicalUrl)}
								isApplied={appliedUrls.has(selectedJobCanonicalUrl)}
								isSaved={savedUrls.has(selectedJobCanonicalUrl)}
								isDismissed={dismissedSet.has(selectedJob.jobKey)}
								onSendToQueue={(job) => void handleSendToQueue(job)}
								onSave={(job) => void handleSaveJob(job)}
								onDismiss={(job) => void handleDismissJob(job)}
								onRestore={(job) => void handleRestoreJobs([job.jobKey], job.title)}
							/>
						</div>
					) : null}
				</div>
			)}

			{isMobileDialogOpen && selectedJob ? (
				<dialog
					ref={mobileDialogRef}
					aria-modal="true"
					aria-label={`Job details for ${selectedJob.title}`}
					tabIndex={-1}
					onKeyDown={handleMobileDialogKeyDown}
					onMouseDown={(event) => {
						if (event.target === event.currentTarget) {
							event.preventDefault();
							setMobileInspectorOpen(false);
						}
					}}
					className="fixed inset-y-0 right-0 left-auto z-40 m-0 h-full max-h-none w-full max-w-lg border-0 bg-canvas p-0 text-ink shadow-[var(--shadow-overlay)] backdrop:bg-black/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] lg:hidden"
				>
					<div className="h-full space-y-3 overflow-y-auto bg-canvas p-4">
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
							job={selectedJob}
							activeResumeName={activeVariant?.name ?? null}
							isQueued={queuedUrls.has(selectedJobCanonicalUrl)}
							isApplied={appliedUrls.has(selectedJobCanonicalUrl)}
							isSaved={savedUrls.has(selectedJobCanonicalUrl)}
							isDismissed={dismissedSet.has(selectedJob.jobKey)}
							onSendToQueue={(job) => void handleSendToQueue(job)}
							onSave={(job) => void handleSaveJob(job)}
							onDismiss={(job) => void handleDismissJob(job)}
							onRestore={(job) => void handleRestoreJobs([job.jobKey], job.title)}
							onCloseMobile={() => setMobileInspectorOpen(false)}
						/>
					</div>
				</dialog>
			) : null}

			<ConfirmDialog
				open={pendingDeleteSearch !== null}
				title="Delete saved search"
				message={
					pendingDeleteSearch ? `Delete "${pendingDeleteSearch.name}"? This cannot be undone.` : ""
				}
				confirmLabel="Delete"
				cancelLabel="Cancel"
				danger
				onCancel={() => setPendingDeleteSearch(null)}
				onConfirm={() => {
					if (!pendingDeleteSearch) return;
					const target = pendingDeleteSearch;
					setPendingDeleteSearch(null);
					void handleDeleteSearch(target.id);
				}}
			/>
		</div>
	);
}
