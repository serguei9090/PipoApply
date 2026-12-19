import {
	type PreparedResumeIndex,
	prepareResumeIndex,
	scorePreparedResumeAgainstJd,
	scoreResumeAgainstJd,
} from "../../../core/engine/jdScorer";
import type {
	AggregatorCache,
	AggregatorConfig,
	DiscoveredJob,
	JobSourceId,
	SavedSearchProfile,
	SourceFetchMeta,
} from "../../../core/schema";
import { normalizeCanonicalUrl } from "../../history/utils/historyDedup";
import {
	type FetchLike,
	type RawDiscoveredJob,
	fetchAdzunaJobs,
	fetchArbeitnowJobs,
	fetchJSearchJobs,
	fetchRemotiveJobs,
	fetchTheMuseJobs,
	fetchWatchlistBoard,
} from "./boardFetchers";

export const ZERO_KEY_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const PAID_API_COOLDOWN_MS = 12 * 60 * 60 * 1000;
export const JOB_RETENTION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_CACHED_JOBS = 500;
const MAX_SNIPPET_LENGTH = 280;

const CANONICAL_SOURCE_ORDER: readonly JobSourceId[] = [
	"greenhouse",
	"lever",
	"ashby",
	"remotive",
	"arbeitnow",
	"themuse",
	"adzuna",
	"jsearch",
];

export const JOB_SOURCE_LABELS: Readonly<Record<JobSourceId, string>> = {
	greenhouse: "Greenhouse",
	lever: "Lever",
	ashby: "Ashby",
	remotive: "Remotive",
	arbeitnow: "Arbeitnow",
	themuse: "The Muse",
	adzuna: "Adzuna",
	jsearch: "JSearch",
};

export function getAvailableSourceOptions(
	config: AggregatorConfig,
	cachedJobs: readonly DiscoveredJob[],
): Array<{ value: string; label: string }> {
	const available = new Set<JobSourceId>();

	for (const pub of config.enabledPublicSources) {
		available.add(pub);
	}
	for (const company of config.watchlist) {
		if (company.enabled) {
			available.add(company.platform);
		}
	}
	if (config.apiKeys.adzunaEnabled && config.apiKeys.adzunaAppId && config.apiKeys.adzunaAppKey) {
		available.add("adzuna");
	}
	if (config.apiKeys.jsearchEnabled && config.apiKeys.jsearchApiKey) {
		available.add("jsearch");
	}
	for (const job of cachedJobs) {
		available.add(job.source);
	}

	const options: Array<{ value: string; label: string }> = [{ value: "all", label: "All Sources" }];
	for (const src of CANONICAL_SOURCE_ORDER) {
		if (available.has(src)) {
			options.push({ value: src, label: JOB_SOURCE_LABELS[src] });
		}
	}
	return options;
}

export function buildJobDedupKey(job: { url: string; company: string; title: string }): string {
	const canonical = normalizeCanonicalUrl(job.url);
	if (canonical) return canonical;
	const normCompany = job.company.trim().toLowerCase().replace(/\s+/g, " ");
	const normTitle = job.title.trim().toLowerCase().replace(/\s+/g, " ");
	return `${normCompany}::${normTitle}`;
}

export function shouldFetchSource(
	meta: SourceFetchMeta | undefined,
	nowMs: number,
	isPaidSource: boolean,
	force: boolean,
): boolean {
	if (!meta?.lastFetchedAt) return true;
	const lastMs = Date.parse(meta.lastFetchedAt);
	if (!Number.isFinite(lastMs)) return true;
	const elapsed = nowMs - lastMs;
	if (isPaidSource) {
		return elapsed >= PAID_API_COOLDOWN_MS;
	}
	if (force) return true;
	return elapsed >= ZERO_KEY_CACHE_TTL_MS;
}

export function toDiscoveredJob(
	raw: RawDiscoveredJob,
	resumeText: string,
	fetchedAtIso: string,
	preparedResume?: PreparedResumeIndex | null,
): DiscoveredJob {
	const score =
		preparedResume !== undefined
			? preparedResume
				? scorePreparedResumeAgainstJd(`${raw.title}\n${raw.description}`, preparedResume)
				: null
			: resumeText.trim()
				? scoreResumeAgainstJd(`${raw.title}\n${raw.description}`, {
						rawText: resumeText,
						skills: [],
						summary: "",
					})
				: null;
	const snippet =
		raw.description.length > MAX_SNIPPET_LENGTH
			? `${raw.description.slice(0, MAX_SNIPPET_LENGTH - 1).trimEnd()}…`
			: raw.description;
	return {
		jobKey: buildJobDedupKey(raw),
		source: raw.source,
		title: raw.title,
		company: raw.company,
		location: raw.location,
		remote: raw.remote,
		url: raw.url,
		snippet,
		postedAt: raw.postedAt,
		fetchedAt: fetchedAtIso,
		matchScore: score?.score ?? null,
		matchedKeywords: score?.matchedKeywords.slice(0, 12) ?? [],
		missingKeywords: score?.missingKeywords.slice(0, 12) ?? [],
		atsPlatform: raw.atsPlatform,
	};
}

export function mergeAndPruneJobs(
	existingJobs: DiscoveredJob[],
	incomingJobs: DiscoveredJob[],
	dismissedJobKeys: readonly string[],
	nowMs: number = Date.now(),
): DiscoveredJob[] {
	const dismissed = new Set(dismissedJobKeys);
	const byKey = new Map<string, DiscoveredJob>();
	const byCompanyTitle = new Set<string>();

	const addIfValid = (job: DiscoveredJob) => {
		if (dismissed.has(job.jobKey)) return;
		const fetchedMs = Date.parse(job.fetchedAt);
		if (Number.isFinite(fetchedMs) && nowMs - fetchedMs > JOB_RETENTION_TTL_MS) return;

		const ctKey = `${job.company.trim().toLowerCase()}::${job.title.trim().toLowerCase()}`;
		const existing = byKey.get(job.jobKey);
		if (!existing && !byCompanyTitle.has(ctKey)) {
			byKey.set(job.jobKey, job);
			if (job.company.trim()) byCompanyTitle.add(ctKey);
		} else if (existing) {
			byKey.set(job.jobKey, { ...existing, ...job });
		}
	};

	for (const job of incomingJobs) addIfValid(job);
	for (const job of existingJobs) addIfValid(job);

	return Array.from(byKey.values())
		.sort((a, b) => {
			const scoreDiff = (b.matchScore ?? -1) - (a.matchScore ?? -1);
			if (scoreDiff !== 0) return scoreDiff;
			return (
				(Date.parse(b.postedAt || b.fetchedAt) || 0) - (Date.parse(a.postedAt || a.fetchedAt) || 0)
			);
		})
		.slice(0, MAX_CACHED_JOBS);
}

export interface JobFilterOptions {
	searchText?: string;
	countryFilter?: string;
	sourceFilter?: string;
	remoteOnly?: boolean;
	minScore?: number;
	hideApplied?: boolean;
	appliedUrls?: ReadonlySet<string>;
	historyUrls?: ReadonlySet<string>;
	queuedUrls?: ReadonlySet<string>;
}

const US_STATE_ABBR_RE =
	/(?:,\s*|\b)(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/;

export function matchesCountryFilter(location: string, country: string): boolean {
	const target = country.trim().toLowerCase();
	if (!target) return true;
	const loc = location.trim();
	const locLower = loc.toLowerCase();
	if (!locLower) return false;

	if (target === "united states" || target === "usa" || target === "us") {
		if (
			/\b(united states|u\.?s\.?a?\.?|america|north america|worldwide|anywhere|global)\b/i.test(
				locLower,
			)
		) {
			return true;
		}
		return US_STATE_ABBR_RE.test(loc);
	}
	if (target === "united kingdom" || target === "uk") {
		return /\b(united kingdom|u\.?k\.?|england|scotland|wales|london|worldwide|anywhere|global)\b/i.test(
			locLower,
		);
	}
	if (target === "europe") {
		return /\b(europe|eu|emea|germany|france|spain|italy|netherlands|ireland|poland|portugal|sweden|worldwide|anywhere)\b/i.test(
			locLower,
		);
	}
	if (target === "worldwide") {
		return /\b(worldwide|anywhere|global|remote)\b/i.test(locLower);
	}
	return locLower.includes(target) || /\b(worldwide|anywhere|global)\b/i.test(locLower);
}

export function filterDiscoveredJobs(
	jobs: DiscoveredJob[],
	profile: SavedSearchProfile | null,
	options: JobFilterOptions = {},
): DiscoveredJob[] {
	const queryLower = options.searchText?.trim().toLowerCase() ?? "";
	const effectiveRemoteOnly = Boolean(options.remoteOnly || profile?.remoteOnly);
	const effectiveMinScore = Math.max(options.minScore ?? 0, profile?.minMatchScore ?? 0);
	const profileLocation = profile?.location.trim().toLowerCase() ?? "";
	const profileKeywords = (profile?.keywords ?? []).map((k) => k.toLowerCase()).filter(Boolean);
	const excludedTerms = (profile?.excludedTerms ?? []).map((k) => k.toLowerCase()).filter(Boolean);

	const appliedUrls = options.appliedUrls ?? options.historyUrls;

	return jobs.filter((job) => {
		const canonicalUrl = normalizeCanonicalUrl(job.url);
		if (options.hideApplied && appliedUrls?.has(canonicalUrl)) {
			return false;
		}
		if (
			options.sourceFilter &&
			options.sourceFilter !== "all" &&
			job.source !== options.sourceFilter
		) {
			return false;
		}
		if (effectiveRemoteOnly && !job.remote) {
			return false;
		}
		if (effectiveMinScore > 0 && (job.matchScore === null || job.matchScore < effectiveMinScore)) {
			return false;
		}
		const haystack = `${job.title} ${job.company} ${job.location} ${job.snippet}`.toLowerCase();
		if (excludedTerms.some((term) => haystack.includes(term))) {
			return false;
		}
		if (profileKeywords.length > 0 && !profileKeywords.some((kw) => haystack.includes(kw))) {
			return false;
		}
		if (options.countryFilter && !matchesCountryFilter(job.location, options.countryFilter)) {
			return false;
		}
		if (profileLocation && !matchesCountryFilter(job.location, profileLocation)) {
			return false;
		}
		if (queryLower && !haystack.includes(queryLower)) {
			return false;
		}
		return true;
	});
}

export interface RefreshAggregatorOptions {
	config: AggregatorConfig;
	cache: AggregatorCache;
	resumeText: string;
	force?: boolean;
	nowMs?: number;
	fetchFn?: FetchLike;
}

export interface RefreshAggregatorResult {
	cache: AggregatorCache;
	fetchedSources: number;
	skippedSources: number;
	errors: string[];
}

export async function runAggregatorRefresh(
	options: RefreshAggregatorOptions,
): Promise<RefreshAggregatorResult> {
	const nowMs = options.nowMs ?? Date.now();
	const nowIso = new Date(nowMs).toISOString();
	const fetchFn = options.fetchFn ?? fetch;
	const force = Boolean(options.force);
	const { config, cache, resumeText } = options;

	const nextMeta: Record<string, SourceFetchMeta> = { ...cache.sourceMeta };
	const incoming: DiscoveredJob[] = [];
	const errors: string[] = [];
	let fetchedSources = 0;
	let skippedSources = 0;

	const activeProfile =
		config.savedSearches.find((s) => s.id === config.activeSearchId) ??
		config.savedSearches[0] ??
		null;
	const activeQuery = activeProfile?.keywords.join(" ") ?? "";

	const tasks: Array<{
		metaKey: string;
		isPaid: boolean;
		run: () => Promise<RawDiscoveredJob[]>;
	}> = [];

	for (const company of config.watchlist) {
		if (!company.enabled) continue;
		tasks.push({
			metaKey: `watchlist:${company.platform}:${company.slug.toLowerCase()}`,
			isPaid: false,
			run: () => fetchWatchlistBoard(company.platform, company.slug, company.label, fetchFn),
		});
	}

	for (const pub of config.enabledPublicSources) {
		if (pub === "remotive") {
			tasks.push({
				metaKey: "public:remotive",
				isPaid: false,
				run: () => fetchRemotiveJobs(activeQuery, fetchFn),
			});
		} else if (pub === "arbeitnow") {
			tasks.push({
				metaKey: "public:arbeitnow",
				isPaid: false,
				run: () => fetchArbeitnowJobs(fetchFn),
			});
		} else if (pub === "themuse") {
			tasks.push({
				metaKey: "public:themuse",
				isPaid: false,
				run: () => fetchTheMuseJobs(fetchFn),
			});
		}
	}

	if (config.apiKeys.adzunaEnabled && config.apiKeys.adzunaAppId && config.apiKeys.adzunaAppKey) {
		tasks.push({
			metaKey: "paid:adzuna",
			isPaid: true,
			run: () =>
				fetchAdzunaJobs(
					{
						appId: config.apiKeys.adzunaAppId,
						appKey: config.apiKeys.adzunaAppKey,
						country: config.apiKeys.adzunaCountry,
						query: activeQuery,
						location: activeProfile?.location,
					},
					fetchFn,
				),
		});
	}

	if (config.apiKeys.jsearchEnabled && config.apiKeys.jsearchApiKey) {
		tasks.push({
			metaKey: "paid:jsearch",
			isPaid: true,
			run: () =>
				fetchJSearchJobs(
					{
						apiKey: config.apiKeys.jsearchApiKey,
						query: activeQuery,
						remoteOnly: activeProfile?.remoteOnly,
					},
					fetchFn,
				),
		});
	}

	const collectedRawJobs: RawDiscoveredJob[] = [];

	await Promise.all(
		tasks.map(async (task) => {
			if (!shouldFetchSource(nextMeta[task.metaKey], nowMs, task.isPaid, force)) {
				skippedSources += 1;
				return;
			}
			fetchedSources += 1;
			try {
				const rawJobs = await task.run();
				for (const raw of rawJobs) {
					collectedRawJobs.push(raw);
				}
				nextMeta[task.metaKey] = {
					lastFetchedAt: nowIso,
					lastError: null,
					itemCount: rawJobs.length,
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				errors.push(`${task.metaKey}: ${message}`);
				nextMeta[task.metaKey] = {
					lastFetchedAt: nextMeta[task.metaKey]?.lastFetchedAt ?? "",
					lastError: message,
					itemCount: nextMeta[task.metaKey]?.itemCount ?? 0,
				};
			}
		}),
	);

	// Pre-filter dismissed and duplicate raw jobs using the exact precedence rules of mergeAndPruneJobs
	const dismissedSet = new Set(config.dismissedJobKeys);
	const dedupedRawByKey = new Map<string, RawDiscoveredJob>();
	const seenCompanyTitle = new Set<string>();

	for (const raw of collectedRawJobs) {
		const jobKey = buildJobDedupKey(raw);
		if (dismissedSet.has(jobKey)) continue;

		const ctKey = `${raw.company.trim().toLowerCase()}::${raw.title.trim().toLowerCase()}`;
		const existing = dedupedRawByKey.get(jobKey);
		if (!existing && !seenCompanyTitle.has(ctKey)) {
			dedupedRawByKey.set(jobKey, raw);
			if (raw.company.trim()) seenCompanyTitle.add(ctKey);
		} else if (existing) {
			dedupedRawByKey.set(jobKey, raw);
		}
	}

	const preparedResume =
		dedupedRawByKey.size > 0 && resumeText.trim()
			? prepareResumeIndex({
					rawText: resumeText,
					skills: [],
					summary: "",
				})
			: null;

	for (const raw of dedupedRawByKey.values()) {
		incoming.push(toDiscoveredJob(raw, resumeText, nowIso, preparedResume));
	}

	const mergedJobs = mergeAndPruneJobs(cache.jobs, incoming, config.dismissedJobKeys, nowMs);
	return {
		cache: {
			jobs: mergedJobs,
			sourceMeta: nextMeta,
			updatedAt: nowIso,
		},
		fetchedSources,
		skippedSources,
		errors,
	};
}
