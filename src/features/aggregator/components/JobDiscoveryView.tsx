import {
	Bookmark,
	Compass,
	ExternalLink,
	ListPlus,
	Plus,
	RefreshCw,
	RotateCcw,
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
	type ToastAction,
	ToggleChip,
} from "../../../components/ui";
import {
	type AggregatorCache,
	type AggregatorConfig,
	DEFAULT_AGGREGATOR_CACHE,
	DEFAULT_AGGREGATOR_CONFIG,
	type DiscoveredJob,
	type PublicJobSourceId,
	type SavedSearchProfile,
	type WatchlistPlatform,
} from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { normalizeCanonicalUrl } from "../../history/utils/historyDedup";
import { filterDiscoveredJobs } from "../utils/jobPipeline";
import { CountrySelect } from "./CountrySelect";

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
		action?: ToastAction;
		durationMs?: number;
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
	const dismissedSessionRef = useRef<Map<string, { job: DiscoveredJob; index: number }>>(new Map());

	const dismissToast = useCallback(() => setToast(null), []);

	const loadData = useCallback(async () => {
		const [cfg, cached, history, queue] = await Promise.all([
			localStore.getAggregatorConfig(),
			localStore.getAggregatorCache(),
			localStore.getHistory(),
			localStore.getQueueState(),
		]);
		configRef.current = cfg;
		cacheRef.current = cached;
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
		configRef.current = next;
		setConfig(next);
		await localStore.setAggregatorConfig(next);
	}, []);

	const activeProfile = useMemo(
		() => config.savedSearches.find((s) => s.id === config.activeSearchId) ?? null,
		[config.savedSearches, config.activeSearchId],
	);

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
		const profile: SavedSearchProfile = {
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
			savedSearches: [...config.savedSearches, profile],
			activeSearchId: profile.id,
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

	const handleUndoDismiss = useCallback(async (jobKey: string) => {
		const entry = dismissedSessionRef.current.get(jobKey);
		if (!entry) return;
		dismissedSessionRef.current.delete(jobKey);

		const currentConfig = configRef.current;
		const currentCache = cacheRef.current;
		const nextConfig: AggregatorConfig = {
			...currentConfig,
			dismissedJobKeys: currentConfig.dismissedJobKeys.filter((k) => k !== jobKey),
		};
		const nextJobs = [...currentCache.jobs];
		if (!nextJobs.some((j) => j.jobKey === entry.job.jobKey)) {
			const insertAt = Math.min(Math.max(0, entry.index), nextJobs.length);
			nextJobs.splice(insertAt, 0, entry.job);
		}
		const nextCache: AggregatorCache = {
			...currentCache,
			jobs: nextJobs,
		};

		pendingFocusTargetRef.current = { type: "job", jobKey: entry.job.jobKey };
		configRef.current = nextConfig;
		cacheRef.current = nextCache;
		setConfig(nextConfig);
		setCache(nextCache);
		setToast(null);

		await Promise.all([
			localStore.setAggregatorConfig(nextConfig),
			localStore.setAggregatorCache(nextCache),
		]);
	}, []);

	const handleRestoreDismissed = useCallback(async () => {
		const currentConfig = configRef.current;
		const currentCache = cacheRef.current;
		const totalCleared = currentConfig.dismissedJobKeys.length;
		if (totalCleared === 0) return;

		const dismissedKeySet = new Set(currentConfig.dismissedJobKeys);
		// Reinsert in reverse dismissal order (LIFO) so sequential removals restore their original positions
		const sessionEntries = Array.from(dismissedSessionRef.current.values())
			.filter((entry) => dismissedKeySet.has(entry.job.jobKey))
			.reverse();

		const nextJobs = [...currentCache.jobs];
		const existingKeys = new Set(nextJobs.map((j) => j.jobKey));
		const restoredKeys = new Set<string>();
		for (const entry of sessionEntries) {
			if (existingKeys.has(entry.job.jobKey)) continue;
			const insertAt = Math.min(Math.max(0, entry.index), nextJobs.length);
			nextJobs.splice(insertAt, 0, entry.job);
			existingKeys.add(entry.job.jobKey);
			restoredKeys.add(entry.job.jobKey);
		}
		dismissedSessionRef.current.clear();

		const restoredCount = restoredKeys.size;
		const olderCount = totalCleared - restoredCount;
		const nextConfig: AggregatorConfig = {
			...currentConfig,
			dismissedJobKeys: [],
		};
		const nextCache: AggregatorCache = {
			...currentCache,
			jobs: nextJobs,
		};

		const firstRestoredJob = nextJobs.find((j) => restoredKeys.has(j.jobKey));
		if (firstRestoredJob) {
			pendingFocusTargetRef.current = { type: "job", jobKey: firstRestoredJob.jobKey };
		} else if (nextJobs.length === 0) {
			pendingFocusTargetRef.current = { type: "empty" };
		}

		configRef.current = nextConfig;
		cacheRef.current = nextCache;
		setConfig(nextConfig);
		setCache(nextCache);

		await Promise.all([
			localStore.setAggregatorConfig(nextConfig),
			localStore.setAggregatorCache(nextCache),
		]);

		const message =
			restoredCount > 0 && olderCount > 0
				? `Restored ${restoredCount} dismissed job${restoredCount === 1 ? "" : "s"}. ${olderCount} older dismissed job${olderCount === 1 ? "" : "s"} will return on the next refresh.`
				: restoredCount > 0
					? `Restored ${restoredCount} dismissed job${restoredCount === 1 ? "" : "s"}. Any older dismissed jobs will return on the next refresh.`
					: `Cleared ${totalCleared} dismissed job${totalCleared === 1 ? "" : "s"}. Older dismissed jobs will return on the next refresh.`;

		setToast({ message, variant: "success" });
	}, []);

	const handleDismissJob = async (job: DiscoveredJob) => {
		const currentIndex = filteredJobs.findIndex((j) => j.jobKey === job.jobKey);
		const nextJob =
			currentIndex >= 0
				? (filteredJobs[currentIndex + 1] ?? filteredJobs[currentIndex - 1] ?? null)
				: null;
		pendingFocusTargetRef.current = nextJob
			? { type: "job", jobKey: nextJob.jobKey }
			: { type: "empty" };

		const currentConfig = configRef.current;
		const currentCache = cacheRef.current;
		const priorIndex = currentCache.jobs.findIndex((j) => j.jobKey === job.jobKey);
		dismissedSessionRef.current.set(job.jobKey, {
			job,
			index: priorIndex >= 0 ? priorIndex : currentCache.jobs.length,
		});

		const nextConfig: AggregatorConfig = {
			...currentConfig,
			dismissedJobKeys: Array.from(new Set([...currentConfig.dismissedJobKeys, job.jobKey])),
		};
		const nextCache: AggregatorCache = {
			...currentCache,
			jobs: currentCache.jobs.filter((j) => j.jobKey !== job.jobKey),
		};

		configRef.current = nextConfig;
		cacheRef.current = nextCache;
		setConfig(nextConfig);
		setCache(nextCache);

		await Promise.all([
			localStore.setAggregatorConfig(nextConfig),
			localStore.setAggregatorCache(nextCache),
		]);

		setToast({
			message: `Dismissed "${job.title}".`,
			variant: "info",
			durationMs: 6000,
			action: {
				label: "Undo",
				onClick: () => void handleUndoDismiss(job.jobKey),
			},
		});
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
					{cache.updatedAt ? (
						<span className="text-[11px] text-ink-muted">
							Last updated {new Date(cache.updatedAt).toLocaleString()}
						</span>
					) : null}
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
					</select>
					<Switch label="Remote" checked={remoteOnly} onChange={setRemoteOnly} />
					<Switch label="Hide Applied" checked={hideApplied} onChange={setHideApplied} />
				</div>
			</Card>

			{cache.jobs.length > 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2">
					{/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" live region for filtered job count */}
					<p role="status" aria-live="polite" aria-atomic="true" className="text-xs text-ink-muted">
						Showing {filteredJobs.length} of {cache.jobs.length} cached jobs
					</p>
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
				</div>
			) : null}

			{filteredJobs.length === 0 ? (
				<EmptyState
					headingRef={emptyStateHeadingRef}
					icon={<Compass className="h-6 w-6" aria-hidden="true" />}
					title={cache.jobs.length === 0 ? "No jobs fetched yet" : "No jobs match your filters"}
					description={
						cache.jobs.length === 0
							? "Click Refresh Jobs to pull openings from your watchlist and public remote boards."
							: "Try loosening your search profile, minimum score, or live filter chips."
					}
					action={
						cache.jobs.length === 0 || config.dismissedJobKeys.length > 0 ? (
							<div className="flex flex-wrap items-center justify-center gap-2">
								{cache.jobs.length === 0 ? (
									<Button variant="primary" size="sm" onClick={() => void handleRefresh(false)}>
										Refresh Jobs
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
