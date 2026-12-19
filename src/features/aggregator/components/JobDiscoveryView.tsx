import {
	Bookmark,
	ChevronDown,
	Compass,
	ExternalLink,
	Info,
	ListPlus,
	Pencil,
	Plus,
	RefreshCw,
	Search,
	Trash2,
	X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import {
	Badge,
	Button,
	Card,
	ChipRemoveButton,
	Input,
	Select,
	Switch,
	Toast,
	ToggleChip,
} from "../../../components/ui";
import {
	type AggregatorCache,
	type AggregatorConfig,
	DEFAULT_AGGREGATOR_CACHE,
	DEFAULT_AGGREGATOR_CONFIG,
	type DiscoveredJob,
	type JobSourceId,
	type PublicJobSourceId,
	type SavedSearchProfile,
	type WatchlistPlatform,
} from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { normalizeCanonicalUrl } from "../../history/utils/historyDedup";
import {
	JOB_SOURCE_LABELS,
	filterDiscoveredJobs,
	getAvailableSourceOptions,
} from "../utils/jobPipeline";
import { CountrySelect } from "./CountrySelect";

const MATCH_SCORE_OPTIONS = [
	{ value: "0", label: "Any Score" },
	{ value: "40", label: "40%+ Match" },
	{ value: "60", label: "60%+ Match" },
	{ value: "75", label: "75%+ Match" },
];

function getScoreVariant(score: number | null): "success" | "warning" | "neutral" {
	if (score === null) return "neutral";
	if (score >= 70) return "success";
	if (score >= 40) return "warning";
	return "neutral";
}

function parseCsvTerms(raw: string): string[] {
	return raw
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

export function JobDiscoveryView() {
	const [config, setConfig] = useState<AggregatorConfig>(DEFAULT_AGGREGATOR_CONFIG);
	const [cache, setCache] = useState<AggregatorCache>(DEFAULT_AGGREGATOR_CACHE);
	const [savedUrls, setSavedUrls] = useState<Set<string>>(new Set());
	const [appliedUrls, setAppliedUrls] = useState<Set<string>>(new Set());
	const [queuedUrls, setQueuedUrls] = useState<Set<string>>(new Set());
	const [refreshing, setRefreshing] = useState(false);
	const [toast, setToast] = useState<{
		message: string;
		variant: "success" | "info" | "warning" | "danger";
	} | null>(null);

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
	const jobHeadingRefs = useRef<Map<string, HTMLHeadingElement>>(new Map());
	const emptyStateHeadingRef = useRef<HTMLHeadingElement | null>(null);
	const pendingFocusTargetRef = useRef<{ type: "job"; jobKey: string } | { type: "empty" } | null>(
		null,
	);

	const loadData = useCallback(async () => {
		const [cfg, cached, history, queue] = await Promise.all([
			localStore.getAggregatorConfig(),
			localStore.getAggregatorCache(),
			localStore.getHistory(),
			localStore.getQueueState(),
		]);
		setConfig(cfg);
		setCache(cached);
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
	}, []);

	useEffect(() => {
		void loadData();
	}, [loadData]);

	const saveConfig = useCallback(async (next: AggregatorConfig) => {
		setConfig(next);
		await localStore.setAggregatorConfig(next);
	}, []);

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
		],
	);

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
				jobDescription: job.snippet,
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

	const handleDismissJob = async (job: DiscoveredJob) => {
		const currentIndex = filteredJobs.findIndex((j) => j.jobKey === job.jobKey);
		const nextJob =
			currentIndex >= 0
				? (filteredJobs[currentIndex + 1] ?? filteredJobs[currentIndex - 1] ?? null)
				: null;
		pendingFocusTargetRef.current = nextJob
			? { type: "job", jobKey: nextJob.jobKey }
			: { type: "empty" };

		const nextDismissed = Array.from(new Set([...config.dismissedJobKeys, job.jobKey]));
		const nextCache: AggregatorCache = {
			...cache,
			jobs: cache.jobs.filter((j) => j.jobKey !== job.jobKey),
		};
		await Promise.all([
			saveConfig({ ...config, dismissedJobKeys: nextDismissed }),
			localStore.setAggregatorCache(nextCache),
		]);
		setCache(nextCache);
		setToast({ message: `Dismissed "${job.title}".`, variant: "info" });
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

	return (
		<div className="space-y-5">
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

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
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
					{cache.updatedAt ? (
						<span className="text-[11px] text-ink-muted">
							Last updated {new Date(cache.updatedAt).toLocaleString()}
						</span>
					) : null}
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
					<div className="relative min-w-[200px] flex-1">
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

			{cache.jobs.length > 0 ? (
				// biome-ignore lint/a11y/useSemanticElements: explicit role="status" live region for filtered job count
				<p role="status" aria-live="polite" aria-atomic="true" className="text-xs text-ink-muted">
					Showing {filteredJobs.length} of {cache.jobs.length} cached jobs
				</p>
			) : null}

			{filteredJobs.length === 0 ? (
				<EmptyState
					headingRef={emptyStateHeadingRef}
					icon={<Compass className="h-6 w-6" aria-hidden="true" />}
					title={cache.jobs.length === 0 ? "No jobs fetched yet" : "No jobs match your filters"}
					description={
						cache.jobs.length === 0
							? "Click Refresh Jobs to pull openings from your watchlist and public remote boards."
							: activeFilterCount > 0
								? `${activeFilterCount} active ${activeFilterCount === 1 ? "filter is" : "filters are"} hiding all ${cache.jobs.length} cached ${cache.jobs.length === 1 ? "job" : "jobs"}. Clear filters to view all jobs.`
								: `All ${cache.jobs.length} cached ${cache.jobs.length === 1 ? "job is" : "jobs are"} hidden by your current view settings. Clear filters to view all jobs.`
					}
					action={
						cache.jobs.length === 0 ? (
							<Button variant="primary" size="sm" onClick={() => void handleRefresh(false)}>
								Refresh Jobs
							</Button>
						) : (
							<Button variant="primary" size="sm" onClick={() => void handleClearAllFilters()}>
								Clear Filters
							</Button>
						)
					}
				/>
			) : (
				<div className="space-y-2.5">
					{filteredJobs.map((job) => {
						const canonical = normalizeCanonicalUrl(job.url);
						const isQueued = queuedUrls.has(canonical);
						const isSaved = savedUrls.has(canonical) || appliedUrls.has(canonical);
						return (
							<Card key={job.jobKey} padding="sm">
								<div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
									<div className="min-w-0 flex-1 space-y-1">
										<div className="flex flex-wrap items-center gap-1.5">
											<h3
												ref={(el) => {
													if (el) {
														jobHeadingRefs.current.set(job.jobKey, el);
													} else {
														jobHeadingRefs.current.delete(job.jobKey);
													}
												}}
												tabIndex={-1}
												className="rounded text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
											>
												{job.title}
											</h3>
											<Badge variant={getScoreVariant(job.matchScore)}>
												{job.matchScore !== null ? `${job.matchScore}% Match` : "Unscored"}
											</Badge>
											<Badge variant="neutral">{job.source.toUpperCase()}</Badge>
											{job.remote ? <Badge variant="primary">Remote</Badge> : null}
										</div>
										<p className="text-xs text-ink-secondary">
											{job.company}
											{job.location ? ` · ${job.location}` : ""}
										</p>
										{job.snippet ? (
											<p className="line-clamp-2 text-xs text-ink-muted">{job.snippet}</p>
										) : null}
										{job.matchedKeywords.length > 0 ? (
											<div className="flex flex-wrap gap-1 pt-0.5">
												{job.matchedKeywords.slice(0, 6).map((kw) => (
													<span
														key={`${job.jobKey}-${kw}`}
														className="rounded-full bg-[var(--color-success-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-success)]"
													>
														{kw}
													</span>
												))}
											</div>
										) : null}
									</div>
									<div className="flex shrink-0 flex-wrap items-center gap-1.5">
										<Button
											variant="primary"
											size="sm"
											disabled={isQueued}
											leftIcon={<ListPlus className="h-3.5 w-3.5" />}
											onClick={() => void handleSendToQueue(job)}
										>
											{isQueued ? "Queued" : "Send to Queue"}
										</Button>
										<Button
											variant="secondary"
											size="sm"
											disabled={isSaved}
											leftIcon={<Bookmark className="h-3.5 w-3.5" />}
											onClick={() => void handleSaveJob(job)}
										>
											{isSaved ? "Saved" : "Save"}
										</Button>
										<a
											href={job.url}
											target="_blank"
											rel="noreferrer"
											className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-md)] border border-border px-2.5 text-xs font-medium text-ink-secondary hover:bg-subtle hover:text-ink"
										>
											<ExternalLink className="h-3.5 w-3.5" />
											Open
										</a>
										<Button
											variant="ghost"
											size="sm"
											aria-label={`Dismiss ${job.title}`}
											onClick={() => void handleDismissJob(job)}
										>
											<X className="h-3.5 w-3.5" aria-hidden="true" />
										</Button>
									</div>
								</div>
							</Card>
						);
					})}
				</div>
			)}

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
