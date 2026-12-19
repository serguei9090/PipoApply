import { Compass, FileText, Plus, RefreshCw, RotateCcw, Search, Send, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
	type PublicJobSourceId,
	type SavedSearchProfile,
	type WatchlistPlatform,
} from "../../../core/schema";
import { STORAGE_KEYS, localStore } from "../../../core/storage";
import { normalizeCanonicalUrl } from "../../history/utils/historyDedup";
import {
	computeResumeVariantHash,
	filterDiscoveredJobs,
	rescoreCachedJobs,
} from "../utils/jobPipeline";
import { CountrySelect } from "./CountrySelect";
import { JobInspectorPane } from "./JobInspectorPane";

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

interface ToastState {
	message: string;
	variant: ToastVariant;
	durationMs?: number;
	action?: ToastAction;
}

export function JobDiscoveryView() {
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
	const [countryFilter, setCountryFilter] = useState("");
	const [sourceFilter, setSourceFilter] = useState("all");
	const [remoteOnly, setRemoteOnly] = useState(false);
	const [hideApplied, setHideApplied] = useState(true);
	const [minScore, setMinScore] = useState(0);

	// Watchlist form state
	const [showSourcesPanel, setShowSourcesPanel] = useState(false);
	const [newPlatform, setNewPlatform] = useState<WatchlistPlatform>("greenhouse");
	const [newSlug, setNewSlug] = useState("");
	const [newCompanyLabel, setNewCompanyLabel] = useState("");

	// Saved search form state
	const [showNewSearch, setShowNewSearch] = useState(false);
	const [newSearchName, setNewSearchName] = useState("");
	const [newSearchKeywords, setNewSearchKeywords] = useState("");
	const [newSearchLocation, setNewSearchLocation] = useState("");
	const [newSearchExcluded, setNewSearchExcluded] = useState("");
	const [newSearchRemoteOnly, setNewSearchRemoteOnly] = useState(false);
	const [pendingDeleteSearch, setPendingDeleteSearch] = useState<SavedSearchProfile | null>(null);

	const idPrefix = useId();
	const sourcesPanelId = `${idPrefix}-sources-panel`;
	const newSearchPanelId = `${idPrefix}-new-search-panel`;
	const filterInputId = `${idPrefix}-filter-input`;

	const jobHeadingRefs = useRef<Map<string, HTMLHeadingElement>>(new Map());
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
		setSavedUrls(nextSavedUrls);
		setAppliedUrls(nextAppliedUrls);
		setQueuedUrls(new Set(queue.items.map((i) => normalizeCanonicalUrl(i.url))));
		await syncRescoreIfNeeded(cached, loadedProfile);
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
		};
		chrome.storage.onChanged.addListener(listener);
		return () => {
			active = false;
			chrome.storage.onChanged.removeListener(listener);
		};
	}, [loadData, syncRescoreIfNeeded]);

	useEffect(() => {
		if (!mobileInspectorOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setMobileInspectorOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [mobileInspectorOpen]);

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

	const dismissedSet = useMemo(() => new Set(config.dismissedJobKeys), [config.dismissedJobKeys]);

	const hiddenCount = useMemo(
		() => cache.jobs.filter((job) => dismissedSet.has(job.jobKey)).length,
		[cache.jobs, dismissedSet],
	);

	const visiblePoolCount = showHidden ? cache.jobs.length : cache.jobs.length - hiddenCount;

	const filteredJobs = useMemo(
		() =>
			filterDiscoveredJobs(cache.jobs, activeProfile, {
				searchText,
				countryFilter,
				sourceFilter,
				remoteOnly,
				minScore,
				hideApplied,
				appliedUrls,
				queuedUrls,
				dismissedJobKeys: dismissedSet,
				showHidden,
			}),
		[
			cache.jobs,
			activeProfile,
			searchText,
			countryFilter,
			sourceFilter,
			remoteOnly,
			minScore,
			hideApplied,
			appliedUrls,
			queuedUrls,
			dismissedSet,
			showHidden,
		],
	);

	const selectedJob = useMemo(() => {
		if (filteredJobs.length === 0) return null;
		return filteredJobs.find((j) => j.jobKey === selectedJobKey) ?? filteredJobs[0] ?? null;
	}, [filteredJobs, selectedJobKey]);

	const selectedVisibleJobs = useMemo(
		() => filteredJobs.filter((j) => selectedJobKeys.has(j.jobKey)),
		[filteredJobs, selectedJobKeys],
	);

	const handleSelectRow = (job: DiscoveredJob) => {
		setSelectedJobKey(job.jobKey);
		if (!isDesktopViewport()) {
			setMobileInspectorOpen(true);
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
				setToast({
					message:
						errCount > 0
							? `Refreshed ${res?.fetchedSources ?? 0} sources (${res?.jobCount ?? 0} jobs, ${errCount} source error${errCount === 1 ? "" : "s"}).`
							: `Updated: ${res?.jobCount ?? 0} jobs (${res?.fetchedSources ?? 0} fetched, ${res?.skippedSources ?? 0} cached).`,
					variant: errCount > 0 ? "warning" : "success",
				});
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

	const handleCreateSearch = async () => {
		const name = newSearchName.trim();
		if (!name) return;
		const profileItem: SavedSearchProfile = {
			id: `search-${Date.now()}`,
			name,
			keywords: parseCsvTerms(newSearchKeywords),
			location: newSearchLocation.trim(),
			remoteOnly: newSearchRemoteOnly,
			excludedTerms: parseCsvTerms(newSearchExcluded),
			minMatchScore: 0,
		};
		await saveConfig({
			...config,
			savedSearches: [...config.savedSearches, profileItem],
			activeSearchId: profileItem.id,
		});
		setNewSearchName("");
		setNewSearchKeywords("");
		setNewSearchLocation("");
		setNewSearchExcluded("");
		setNewSearchRemoteOnly(false);
		setShowNewSearch(false);
		setToast({ message: `Saved search "${name}".`, variant: "success" });
	};

	const handleDeleteSearch = async (id: string) => {
		const remaining = config.savedSearches.filter((s) => s.id !== id);
		await saveConfig({
			...config,
			savedSearches: remaining,
			activeSearchId:
				config.activeSearchId === id ? (remaining[0]?.id ?? null) : config.activeSearchId,
		});
	};

	const handleSendToQueue = async (job: DiscoveredJob) => {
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
				setQueuedUrls((prev) => new Set([...prev, normalizeCanonicalUrl(job.url)]));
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
		if (selectedVisibleJobs.length === 0) return;
		const urls = selectedVisibleJobs.map((j) => j.url);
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
					for (const url of urls) {
						next.add(normalizeCanonicalUrl(url));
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
				setSavedUrls((prev) => new Set([...prev, normalizeCanonicalUrl(job.url)]));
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
		if (jobsToDismiss.length === 0) return;
		const dismissKeys = jobsToDismiss.map((j) => j.jobKey);
		const dismissKeySet = new Set(dismissKeys);

		if (jobsToDismiss.length === 1 && jobsToDismiss[0]) {
			const currentIndex = filteredJobs.findIndex((j) => j.jobKey === jobsToDismiss[0]?.jobKey);
			const nextJob =
				currentIndex >= 0
					? (filteredJobs[currentIndex + 1] ?? filteredJobs[currentIndex - 1] ?? null)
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

		const latest = configRef.current;
		const nextDismissed = Array.from(new Set([...latest.dismissedJobKeys, ...dismissKeys]));
		await saveConfig({ ...latest, dismissedJobKeys: nextDismissed });

		setSelectedJobKeys((prev) => {
			const next = new Set(prev);
			for (const key of dismissKeys) next.delete(key);
			return next;
		});
		setMobileInspectorOpen(false);

		const singleJob = jobsToDismiss.length === 1 ? jobsToDismiss[0] : null;
		setToast({
			message: singleJob
				? `Dismissed "${singleJob.title}".`
				: `Dismissed ${jobsToDismiss.length} jobs.`,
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
			jobHeadingRefs.current.get(target.jobKey)?.focus();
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
				: "Try loosening your search profile, minimum score, or live filter chips.";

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
						<Button
							variant="secondary"
							size="sm"
							disabled={refreshing}
							onClick={() => void handleRefresh(true)}
						>
							Force Refresh
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={refreshing}
							leftIcon={<RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />}
							onClick={() => void handleRefresh(false)}
						>
							{refreshing ? "Refreshing..." : "Refresh Jobs"}
						</Button>
					</div>
				}
			/>

			{toast ? (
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

			<Card padding="sm">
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
							<span key={s.id} className="inline-flex items-center gap-1">
								<ToggleChip
									pressed={config.activeSearchId === s.id}
									variant="solid"
									onClick={() => void saveConfig({ ...config, activeSearchId: s.id })}
								>
									{s.name}
								</ToggleChip>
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
							aria-expanded={showNewSearch}
							aria-controls={newSearchPanelId}
							leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
							onClick={() => setShowNewSearch((v) => !v)}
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
					<div
						id={newSearchPanelId}
						className="mt-3 grid grid-cols-1 gap-2 border-t border-border pt-3 sm:grid-cols-3"
					>
						<Input
							label="Profile Name"
							placeholder="e.g. Senior Data Analyst - Remote"
							value={newSearchName}
							onChange={(e) => setNewSearchName(e.target.value)}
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
						<div className="flex items-end pb-1">
							<Switch
								label="Remote only"
								checked={newSearchRemoteOnly}
								onChange={setNewSearchRemoteOnly}
							/>
						</div>
						<div className="flex items-end gap-2">
							<Button variant="primary" size="sm" onClick={() => void handleCreateSearch()}>
								Save Search
							</Button>
							<Button variant="ghost" size="sm" onClick={() => setShowNewSearch(false)}>
								Cancel
							</Button>
						</div>
					</div>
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
					<select
						aria-label="Filter by source"
						value={sourceFilter}
						onChange={(e) => setSourceFilter(e.target.value)}
						className="rounded-[var(--radius-md)] border border-border bg-surface px-2.5 py-1.5 text-xs text-ink"
					>
						<option value="all">All Sources</option>
						<option value="greenhouse">Greenhouse</option>
						<option value="lever">Lever</option>
						<option value="ashby">Ashby</option>
						<option value="remotive">Remotive</option>
						<option value="arbeitnow">Arbeitnow</option>
						<option value="themuse">The Muse</option>
						<option value="adzuna">Adzuna</option>
						<option value="jsearch">JSearch</option>
					</select>
					<select
						aria-label="Minimum match score"
						value={String(minScore)}
						onChange={(e) => setMinScore(Number(e.target.value))}
						className="rounded-[var(--radius-md)] border border-border bg-surface px-2.5 py-1.5 text-xs text-ink"
					>
						<option value="0">Any Score</option>
						<option value="40">40%+ Match</option>
						<option value="60">60%+ Match</option>
						<option value="75">75%+ Match</option>
						<option value="85">85%+ Match</option>
					</select>
					<Switch label="Remote" checked={remoteOnly} onChange={setRemoteOnly} />
					<Switch label="Hide Applied" checked={hideApplied} onChange={setHideApplied} />
				</div>
			</Card>

			{filteredJobs.length === 0 ? (
				<EmptyState
					headingRef={emptyStateHeadingRef}
					icon={<Compass className="h-6 w-6" aria-hidden="true" />}
					title={emptyTitle}
					description={emptyDescription}
					action={
						cache.jobs.length === 0 ||
						(!showHidden && visiblePoolCount === 0 && hiddenCount > 0) ||
						config.dismissedJobKeys.length > 0 ? (
							<div className="flex flex-wrap items-center justify-center gap-2">
								{cache.jobs.length === 0 ? (
									<Button variant="primary" size="sm" onClick={() => void handleRefresh(false)}>
										Refresh Jobs
									</Button>
								) : null}
								{!showHidden && visiblePoolCount === 0 && hiddenCount > 0 ? (
									<Button variant="secondary" size="sm" onClick={() => setShowHidden(true)}>
										Show Hidden ({hiddenCount})
									</Button>
								) : null}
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
						) : undefined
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
								Showing {filteredJobs.length} of {visiblePoolCount} cached jobs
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
							{filteredJobs.map((job) => {
								const canonical = normalizeCanonicalUrl(job.url);
								const isQueued = queuedUrls.has(canonical);
								const isSaved = savedUrls.has(canonical) || appliedUrls.has(canonical);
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
												<button
													type="button"
													aria-current={isSelected ? "true" : undefined}
													onClick={() => handleSelectRow(job)}
													className="block w-full text-left cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
												>
													<div className="flex items-start justify-between gap-2">
														<h3
															ref={(el) => {
																if (el) {
																	jobHeadingRefs.current.set(job.jobKey, el);
																} else {
																	jobHeadingRefs.current.delete(job.jobKey);
																}
															}}
															tabIndex={-1}
															className="truncate rounded text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
														>
															{job.title}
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
												</button>

												<div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
													<div className="flex flex-wrap items-center gap-1.5">
														<span className="text-[11px] font-medium text-ink-muted">
															{hasKeywords
																? `${job.matchedKeywords.length} matched · ${job.missingKeywords.length} missing`
																: "Unscored"}
														</span>
														{isQueued ? <Badge variant="primary">Queued</Badge> : null}
														{isSaved ? <Badge variant="success">Saved</Badge> : null}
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
									<Button
										variant="primary"
										size="sm"
										leftIcon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
										onClick={() => void handleBatchSendToQueue()}
									>
										Send {selectedVisibleJobs.length} to Queue
									</Button>
									<Button
										variant="secondary"
										size="sm"
										onClick={() => void handleDismissJobs(selectedVisibleJobs)}
									>
										Dismiss
									</Button>
									<Button variant="ghost" size="sm" onClick={() => setSelectedJobKeys(new Set())}>
										Clear
									</Button>
								</div>
							</section>
						) : null}
					</div>

					{selectedJob ? (
						<div className="hidden w-full lg:sticky lg:top-6 lg:block lg:w-[58%]">
							<JobInspectorPane
								job={selectedJob}
								activeResumeName={activeVariant?.name ?? null}
								isQueued={queuedUrls.has(normalizeCanonicalUrl(selectedJob.url))}
								isSaved={
									savedUrls.has(normalizeCanonicalUrl(selectedJob.url)) ||
									appliedUrls.has(normalizeCanonicalUrl(selectedJob.url))
								}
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

			{mobileInspectorOpen && selectedJob ? (
				<dialog
					open
					aria-modal="true"
					aria-label={`Job details for ${selectedJob.title}`}
					className="fixed inset-0 z-40 m-0 flex h-full w-full max-w-none justify-end border-0 bg-black/40 p-0 lg:hidden"
					onCancel={(e) => {
						e.preventDefault();
						setMobileInspectorOpen(false);
					}}
				>
					<div className="h-full w-full max-w-lg overflow-y-auto bg-canvas p-4 shadow-[var(--shadow-overlay)]">
						<JobInspectorPane
							job={selectedJob}
							activeResumeName={activeVariant?.name ?? null}
							isQueued={queuedUrls.has(normalizeCanonicalUrl(selectedJob.url))}
							isSaved={
								savedUrls.has(normalizeCanonicalUrl(selectedJob.url)) ||
								appliedUrls.has(normalizeCanonicalUrl(selectedJob.url))
							}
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
