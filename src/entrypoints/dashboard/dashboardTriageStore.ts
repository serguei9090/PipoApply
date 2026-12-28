import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type AggregatorCache,
	AggregatorCacheSchema,
	type AggregatorConfig,
	AggregatorConfigSchema,
	type CandidateProfile,
	DEFAULT_AGGREGATOR_CACHE,
	DEFAULT_AGGREGATOR_CONFIG,
	type HistoryStore,
	QueueItemSchema,
	type QueueState,
	QueueStateSchema,
} from "../../core/schema";
import { STORAGE_KEYS, localStore } from "../../core/storage";
import {
	type JobDiscoveryDataState,
	type JobDiscoveryStore,
	type JobDiscoveryTriageState,
	createDefaultJobDiscoveryTriageState,
	syncRescoreAggregatorCache,
} from "../../features/aggregator/components/JobDiscoveryView";
import { computeResumeVariantHash } from "../../features/aggregator/utils/jobPipeline";
import {
	type HistoryTriageState,
	type HistoryTriageStore,
	createDefaultHistoryTriageState,
} from "../../features/history/components/HistoryView";
import { normalizeCanonicalUrl } from "../../features/history/utils/historyDedup";

export const DASHBOARD_TRIAGE_STORAGE_KEY = "pipoapply:dashboard-triage:v1";

export interface PersistedDashboardTriageFilters {
	discovery: {
		searchText: string;
		countryFilter: string;
		sourceFilter: string;
		remoteOnly: boolean;
		hideApplied: boolean;
		minScore: number;
		showHidden: boolean;
	};
	history: {
		query: string;
		statusFilter: string;
	};
}

export interface UseDashboardTriageStoreOptions {
	profile: CandidateProfile | null;
	history: HistoryStore | null;
}

export interface DashboardTriageStore {
	discovery: JobDiscoveryStore;
	history: HistoryTriageStore;
}

function getSessionStorage(): Storage | null {
	try {
		if (typeof window !== "undefined" && window.sessionStorage) {
			return window.sessionStorage;
		}
	} catch {
		return null;
	}
	return null;
}

function sanitizePersistedFilters(raw: unknown): PersistedDashboardTriageFilters | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const candidate = raw as Record<string, unknown>;
	const rawDiscovery =
		candidate.discovery &&
		typeof candidate.discovery === "object" &&
		!Array.isArray(candidate.discovery)
			? (candidate.discovery as Record<string, unknown>)
			: null;
	const rawHistory =
		candidate.history && typeof candidate.history === "object" && !Array.isArray(candidate.history)
			? (candidate.history as Record<string, unknown>)
			: null;

	const defaultDiscovery = createDefaultJobDiscoveryTriageState();
	const defaultHistory = createDefaultHistoryTriageState();

	return {
		discovery: {
			searchText:
				typeof rawDiscovery?.searchText === "string"
					? rawDiscovery.searchText
					: defaultDiscovery.searchText,
			countryFilter:
				typeof rawDiscovery?.countryFilter === "string"
					? rawDiscovery.countryFilter
					: defaultDiscovery.countryFilter,
			sourceFilter:
				typeof rawDiscovery?.sourceFilter === "string" && rawDiscovery.sourceFilter.length > 0
					? rawDiscovery.sourceFilter
					: defaultDiscovery.sourceFilter,
			remoteOnly:
				typeof rawDiscovery?.remoteOnly === "boolean"
					? rawDiscovery.remoteOnly
					: defaultDiscovery.remoteOnly,
			hideApplied:
				typeof rawDiscovery?.hideApplied === "boolean"
					? rawDiscovery.hideApplied
					: defaultDiscovery.hideApplied,
			minScore:
				typeof rawDiscovery?.minScore === "number" &&
				Number.isFinite(rawDiscovery.minScore) &&
				rawDiscovery.minScore >= 0
					? rawDiscovery.minScore
					: defaultDiscovery.minScore,
			showHidden:
				typeof rawDiscovery?.showHidden === "boolean"
					? rawDiscovery.showHidden
					: defaultDiscovery.showHidden,
		},
		history: {
			query: typeof rawHistory?.query === "string" ? rawHistory.query : defaultHistory.query,
			statusFilter:
				typeof rawHistory?.statusFilter === "string" && rawHistory.statusFilter.length > 0
					? rawHistory.statusFilter
					: defaultHistory.statusFilter,
		},
	};
}

export function readPersistedDashboardTriageFilters(): PersistedDashboardTriageFilters | null {
	const storage = getSessionStorage();
	if (!storage) return null;
	try {
		const raw = storage.getItem(DASHBOARD_TRIAGE_STORAGE_KEY);
		if (!raw) return null;
		return sanitizePersistedFilters(JSON.parse(raw));
	} catch {
		return null;
	}
}

export function writePersistedDashboardTriageFilters(
	filters: PersistedDashboardTriageFilters,
): void {
	const storage = getSessionStorage();
	if (!storage) return;
	try {
		storage.setItem(DASHBOARD_TRIAGE_STORAGE_KEY, JSON.stringify(filters));
	} catch {
		// Fall back silently to in-memory React state when sessionStorage is unavailable or full.
	}
}

function appendOptimisticQueueUrls(queue: QueueState, urls: string[]): QueueState {
	const existing = new Set(queue.items.map((item) => normalizeCanonicalUrl(item.url)));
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

export function useDashboardTriageStore({
	profile,
	history,
}: UseDashboardTriageStoreOptions): DashboardTriageStore {
	const [discoveryTriage, setDiscoveryTriage] = useState<JobDiscoveryTriageState>(() => {
		const defaults = createDefaultJobDiscoveryTriageState();
		const persisted = readPersistedDashboardTriageFilters();
		if (!persisted) return defaults;
		return {
			...defaults,
			...persisted.discovery,
		};
	});

	const [historyTriage, setHistoryTriage] = useState<HistoryTriageState>(() => {
		const defaults = createDefaultHistoryTriageState();
		const persisted = readPersistedDashboardTriageFilters();
		if (!persisted) return defaults;
		return {
			...defaults,
			...persisted.history,
		};
	});

	const [discoveryData, setDiscoveryData] = useState<JobDiscoveryDataState>(() => ({
		aggregatorConfig: DEFAULT_AGGREGATOR_CONFIG,
		aggregatorCache: DEFAULT_AGGREGATOR_CACHE,
		queueState: QueueStateSchema.parse({}),
		hasLoaded: false,
	}));

	const profileRef = useRef<CandidateProfile | null>(profile);
	profileRef.current = profile;
	const cacheRef = useRef<AggregatorCache>(discoveryData.aggregatorCache);
	cacheRef.current = discoveryData.aggregatorCache;
	const hasLoadedRef = useRef<boolean>(discoveryData.hasLoaded);
	hasLoadedRef.current = discoveryData.hasLoaded;
	const inFlightLoadRef = useRef<Promise<void> | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	// Persist serializable filter fields to sessionStorage (falling back silently to in-memory state).
	useEffect(() => {
		writePersistedDashboardTriageFilters({
			discovery: {
				searchText: discoveryTriage.searchText,
				countryFilter: discoveryTriage.countryFilter,
				sourceFilter: discoveryTriage.sourceFilter,
				remoteOnly: discoveryTriage.remoteOnly,
				hideApplied: discoveryTriage.hideApplied,
				minScore: discoveryTriage.minScore,
				showHidden: discoveryTriage.showHidden,
			},
			history: {
				query: historyTriage.query,
				statusFilter: historyTriage.statusFilter,
			},
		});
	}, [
		discoveryTriage.searchText,
		discoveryTriage.countryFilter,
		discoveryTriage.sourceFilter,
		discoveryTriage.remoteOnly,
		discoveryTriage.hideApplied,
		discoveryTriage.minScore,
		discoveryTriage.showHidden,
		historyTriage.query,
		historyTriage.statusFilter,
	]);

	const reloadData = useCallback(async () => {
		const [cfg, cached, queue] = await Promise.all([
			localStore.getAggregatorConfig(),
			localStore.getAggregatorCache(),
			localStore.getQueueState(),
		]);
		const rescored = await syncRescoreAggregatorCache(cached, profileRef.current);
		if (!mountedRef.current) return;
		cacheRef.current = rescored;
		hasLoadedRef.current = true;
		setDiscoveryData({
			aggregatorConfig: cfg,
			aggregatorCache: rescored,
			queueState: queue,
			hasLoaded: true,
		});
	}, []);

	const ensureLoaded = useCallback(async () => {
		if (hasLoadedRef.current) return;
		if (inFlightLoadRef.current) {
			return inFlightLoadRef.current;
		}
		const promise = reloadData().finally(() => {
			inFlightLoadRef.current = null;
		});
		inFlightLoadRef.current = promise;
		return promise;
	}, [reloadData]);

	const saveConfig = useCallback(async (next: AggregatorConfig) => {
		setDiscoveryData((prev) => ({ ...prev, aggregatorConfig: next }));
		await localStore.setAggregatorConfig(next);
	}, []);

	const markUrlsQueued = useCallback((urls: string[]) => {
		setDiscoveryData((prev) => {
			const nextQueue = appendOptimisticQueueUrls(prev.queueState, urls);
			if (nextQueue === prev.queueState) return prev;
			return { ...prev, queueState: nextQueue };
		});
	}, []);

	// Keep hydrated aggregatorConfig, aggregatorCache, and queueState in sync across section switches.
	useEffect(() => {
		if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
		let active = true;
		const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName?: string) => {
			if (areaName !== "local") return;

			const cacheChange = changes[STORAGE_KEYS.aggregatorCache];
			if (cacheChange) {
				const applyCache = (nextCache: AggregatorCache) => {
					if (!active) return;
					cacheRef.current = nextCache;
					setDiscoveryData((prev) => ({ ...prev, aggregatorCache: nextCache }));
				};
				if (cacheChange.newValue !== undefined) {
					const parsed = AggregatorCacheSchema.safeParse(cacheChange.newValue);
					if (parsed.success) {
						applyCache(parsed.data);
					} else {
						void localStore.getAggregatorCache().then(applyCache);
					}
				} else {
					void localStore.getAggregatorCache().then(applyCache);
				}
			}

			const configChange = changes[STORAGE_KEYS.aggregatorConfig];
			if (configChange) {
				const applyConfig = (nextConfig: AggregatorConfig) => {
					if (!active) return;
					setDiscoveryData((prev) => ({ ...prev, aggregatorConfig: nextConfig }));
				};
				if (configChange.newValue !== undefined) {
					const parsed = AggregatorConfigSchema.safeParse(configChange.newValue);
					if (parsed.success) {
						applyConfig(parsed.data);
					} else {
						void localStore.getAggregatorConfig().then(applyConfig);
					}
				} else {
					void localStore.getAggregatorConfig().then(applyConfig);
				}
			}

			const queueChange = changes[STORAGE_KEYS.queueState];
			if (queueChange) {
				const applyQueue = (nextQueue: QueueState) => {
					if (!active) return;
					setDiscoveryData((prev) => ({ ...prev, queueState: nextQueue }));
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
	}, []);

	// Rescore cached jobs when the active resume variant changes while hydrated.
	const activeVariant = useMemo(
		() =>
			profile?.variants.find((v) => v.id === profile.activeVariantId) ??
			profile?.variants[0] ??
			null,
		[profile],
	);
	const activeVariantHash = useMemo(
		() =>
			computeResumeVariantHash(
				activeVariant
					? {
							rawText: activeVariant.rawText,
							skills: activeVariant.skills,
							summary: activeVariant.summary,
						}
					: null,
			),
		[activeVariant],
	);

	useEffect(() => {
		if (!discoveryData.hasLoaded) return;
		const currentCache = cacheRef.current;
		if (currentCache.jobs.length === 0 || currentCache.scoredResumeHash === activeVariantHash) {
			return;
		}
		let active = true;
		void syncRescoreAggregatorCache(currentCache, profileRef.current).then((rescored) => {
			if (!active || rescored === currentCache) return;
			cacheRef.current = rescored;
			setDiscoveryData((prev) => ({ ...prev, aggregatorCache: rescored }));
		});
		return () => {
			active = false;
		};
	}, [discoveryData.hasLoaded, activeVariantHash]);

	// Clear History's selectedEntryId if that entry was deleted from storage.
	useEffect(() => {
		if (!history) return;
		setHistoryTriage((prev) => {
			if (prev.selectedEntryId === null) return prev;
			const stillExists = history.entries.some((entry) => entry.id === prev.selectedEntryId);
			return stillExists ? prev : { ...prev, selectedEntryId: null };
		});
	}, [history]);

	const discovery = useMemo<JobDiscoveryStore>(
		() => ({
			triage: discoveryTriage,
			setTriage: setDiscoveryTriage,
			data: discoveryData,
			ensureLoaded,
			reloadData,
			saveConfig,
			markUrlsQueued,
		}),
		[discoveryTriage, discoveryData, ensureLoaded, reloadData, saveConfig, markUrlsQueued],
	);

	const historySlice = useMemo<HistoryTriageStore>(
		() => ({
			state: historyTriage,
			setState: setHistoryTriage,
		}),
		[historyTriage],
	);

	return useMemo(
		() => ({
			discovery,
			history: historySlice,
		}),
		[discovery, historySlice],
	);
}
