import {
	type PreparedResumeIndex,
	type ScoreableResumeVariant,
	prepareResumeIndex,
	scorePreparedResumeAgainstJd,
	scoreResumeAgainstJd,
} from "../../../core/engine/jdScorer";
import {
	type AggregatorCache,
	type AggregatorConfig,
	type DiscoveredJob,
	type JobSourceId,
	MAX_JOB_DESCRIPTION_LENGTH,
	type SavedSearchProfile,
	type SourceFetchMeta,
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
export const MAX_DESCRIPTION_LENGTH = MAX_JOB_DESCRIPTION_LENGTH;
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

export function sanitizeJobDescription(raw: string): string {
	if (!raw) return "";
	const plain = raw
		.replace(/<style[\s\S]*?<\/style>/gi, "\n")
		.replace(/<script[\s\S]*?<\/script>/gi, "\n")
		.replace(/<(?:br\s*\/?|\/(?:p|div|li|h[1-6]|tr|section|article))>/gi, "\n")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'")
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	if (plain.length <= MAX_DESCRIPTION_LENGTH) {
		return plain;
	}
	return `${plain.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
}

function normalizeScoreableResumeVariant(
	input: string | ScoreableResumeVariant | null | undefined,
): ScoreableResumeVariant | null {
	if (!input) return null;
	if (typeof input === "string") {
		return input.trim() ? { rawText: input, skills: [], summary: "" } : null;
	}
	if (!input.rawText.trim()) return null;
	return {
		rawText: input.rawText,
		skills: input.skills ?? [],
		summary: input.summary ?? "",
	};
}

export function computeResumeVariantHash(
	variant: ScoreableResumeVariant | null | undefined,
): string | null {
	const normalized = normalizeScoreableResumeVariant(variant);
	if (!normalized) return null;
	const canonicalSkills = normalized.skills
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean)
		.sort()
		.join("|");
	const payload = `${normalized.summary.trim()}\u0000${canonicalSkills}\u0000${normalized.rawText.trim()}`;
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b9;
	for (let i = 0; i < payload.length; i += 1) {
		const code = payload.charCodeAt(i);
		h1 ^= code;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= code;
		h2 = Math.imul(h2, 0x85ebca6b);
	}
	return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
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
	resumeInput: string | ScoreableResumeVariant | null,
	fetchedAtIso: string,
	preparedResume?: PreparedResumeIndex | null,
): DiscoveredJob {
	const sanitizedDescription = sanitizeJobDescription(raw.description);
	const variant = normalizeScoreableResumeVariant(resumeInput);
	const jdText = `${raw.title}\n${sanitizedDescription}`;
	const score =
		preparedResume !== undefined
			? preparedResume
				? scorePreparedResumeAgainstJd(jdText, preparedResume)
				: null
			: variant
				? scoreResumeAgainstJd(jdText, variant)
				: null;
	const singleLineDescription = sanitizedDescription.replace(/\s+/g, " ").trim();
	const snippet =
		singleLineDescription.length > MAX_SNIPPET_LENGTH
			? `${singleLineDescription.slice(0, MAX_SNIPPET_LENGTH - 1).trimEnd()}…`
			: singleLineDescription;
	return {
		jobKey: buildJobDedupKey(raw),
		source: raw.source,
		title: raw.title,
		company: raw.company,
		location: raw.location,
		remote: raw.remote,
		url: raw.url,
		snippet,
		...(sanitizedDescription ? { description: sanitizedDescription } : {}),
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
	dismissedJobKeys?: ReadonlySet<string>;
	showHidden?: boolean;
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

export interface IndexedDiscoveredJob {
	job: DiscoveredJob;
	canonicalUrl: string;
	haystack: string;
}

export interface DiscoveredJobIndex {
	entries: readonly IndexedDiscoveredJob[];
	canonicalUrlByJobKey: ReadonlyMap<string, string>;
}

export function buildDiscoveredJobIndex(jobs: readonly DiscoveredJob[]): DiscoveredJobIndex {
	const entries: IndexedDiscoveredJob[] = [];
	const canonicalUrlByJobKey = new Map<string, string>();
	for (const job of jobs) {
		const canonicalUrl = normalizeCanonicalUrl(job.url);
		const bodyText = job.description ?? job.snippet;
		const haystack = `${job.title} ${job.company} ${job.location} ${bodyText}`.toLowerCase();
		entries.push({ job, canonicalUrl, haystack });
		canonicalUrlByJobKey.set(job.jobKey, canonicalUrl);
	}
	return { entries, canonicalUrlByJobKey };
}

export function filterIndexedDiscoveredJobs(
	index: DiscoveredJobIndex,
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
	const checkApplied = Boolean(options.hideApplied && appliedUrls && appliedUrls.size > 0);
	const checkDismissed = Boolean(options.dismissedJobKeys && !options.showHidden);
	const sourceFilter =
		options.sourceFilter && options.sourceFilter !== "all" ? options.sourceFilter : null;
	const countryFilter = options.countryFilter ?? "";

	const results: DiscoveredJob[] = [];
	for (const entry of index.entries) {
		const { job } = entry;
		if (checkDismissed && options.dismissedJobKeys?.has(job.jobKey)) {
			continue;
		}
		if (checkApplied && appliedUrls?.has(entry.canonicalUrl)) {
			continue;
		}
		if (sourceFilter && job.source !== sourceFilter) {
			continue;
		}
		if (effectiveRemoteOnly && !job.remote) {
			continue;
		}
		if (effectiveMinScore > 0 && (job.matchScore === null || job.matchScore < effectiveMinScore)) {
			continue;
		}
		if (excludedTerms.length > 0 && excludedTerms.some((term) => entry.haystack.includes(term))) {
			continue;
		}
		if (profileKeywords.length > 0 && !profileKeywords.some((kw) => entry.haystack.includes(kw))) {
			continue;
		}
		if (countryFilter && !matchesCountryFilter(job.location, countryFilter)) {
			continue;
		}
		if (profileLocation && !matchesCountryFilter(job.location, profileLocation)) {
			continue;
		}
		if (queryLower && !entry.haystack.includes(queryLower)) {
			continue;
		}
		results.push(job);
	}
	return results;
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
	const checkApplied = Boolean(options.hideApplied && appliedUrls && appliedUrls.size > 0);
	const needsHaystack =
		excludedTerms.length > 0 || profileKeywords.length > 0 || queryLower.length > 0;

	return jobs.filter((job) => {
		if (
			options.dismissedJobKeys &&
			!options.showHidden &&
			options.dismissedJobKeys.has(job.jobKey)
		) {
			return false;
		}
		if (checkApplied && appliedUrls?.has(normalizeCanonicalUrl(job.url))) {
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
		if (needsHaystack) {
			const bodyText = job.description ?? job.snippet;
			const haystack = `${job.title} ${job.company} ${job.location} ${bodyText}`.toLowerCase();
			if (excludedTerms.some((term) => haystack.includes(term))) {
				return false;
			}
			if (profileKeywords.length > 0 && !profileKeywords.some((kw) => haystack.includes(kw))) {
				return false;
			}
			if (queryLower && !haystack.includes(queryLower)) {
				return false;
			}
		}
		if (options.countryFilter && !matchesCountryFilter(job.location, options.countryFilter)) {
			return false;
		}
		if (profileLocation && !matchesCountryFilter(job.location, profileLocation)) {
			return false;
		}
		return true;
	});
}

export interface RescoreCachedJobsOptions {
	force?: boolean;
	preparedResume?: PreparedResumeIndex | null;
}

export interface RescoreCachedJobsResult {
	cache: AggregatorCache;
	rescored: boolean;
	rescoredCount: number;
}

export function rescoreCachedJobs(
	cache: AggregatorCache,
	resumeVariant: ScoreableResumeVariant | null | undefined,
	options: RescoreCachedJobsOptions = {},
): RescoreCachedJobsResult {
	const normalizedVariant = normalizeScoreableResumeVariant(resumeVariant);
	const nextHash = computeResumeVariantHash(normalizedVariant);
	if (!options.force && cache.scoredResumeHash === nextHash) {
		return {
			cache,
			rescored: false,
			rescoredCount: 0,
		};
	}

	const prepared =
		options.preparedResume !== undefined
			? options.preparedResume
			: normalizedVariant
				? prepareResumeIndex(normalizedVariant)
				: null;

	const rescoredJobs = cache.jobs
		.map((job): DiscoveredJob => {
			if (!prepared) {
				return {
					...job,
					matchScore: null,
					matchedKeywords: [],
					missingKeywords: [],
				};
			}
			const jdText = `${job.title}\n${job.description || job.snippet}`;
			const result = scorePreparedResumeAgainstJd(jdText, prepared);
			return {
				...job,
				matchScore: result.score,
				matchedKeywords: result.matchedKeywords.slice(0, 12),
				missingKeywords: result.missingKeywords.slice(0, 12),
			};
		})
		.sort((a, b) => {
			const scoreDiff = (b.matchScore ?? -1) - (a.matchScore ?? -1);
			if (scoreDiff !== 0) return scoreDiff;
			return (
				(Date.parse(b.postedAt || b.fetchedAt) || 0) - (Date.parse(a.postedAt || a.fetchedAt) || 0)
			);
		});

	return {
		cache: {
			...cache,
			jobs: rescoredJobs,
			scoredResumeHash: nextHash,
		},
		rescored: true,
		rescoredCount: rescoredJobs.length,
	};
}

export interface RefreshAggregatorOptions {
	config: AggregatorConfig;
	cache: AggregatorCache;
	resumeText?: string;
	resumeVariant?: ScoreableResumeVariant | null;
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
	const { config, cache } = options;
	const effectiveVariant = normalizeScoreableResumeVariant(
		options.resumeVariant ?? options.resumeText ?? null,
	);
	const nextResumeHash = computeResumeVariantHash(effectiveVariant);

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

	const needsRescoreExisting = cache.jobs.length > 0 && cache.scoredResumeHash !== nextResumeHash;
	const preparedResume =
		(dedupedRawByKey.size > 0 || needsRescoreExisting) && effectiveVariant
			? prepareResumeIndex(effectiveVariant)
			: null;

	for (const raw of dedupedRawByKey.values()) {
		incoming.push(toDiscoveredJob(raw, effectiveVariant, nowIso, preparedResume));
	}

	const existingForMerge = needsRescoreExisting
		? rescoreCachedJobs(cache, effectiveVariant, { force: true, preparedResume }).cache.jobs
		: cache.jobs;

	const mergedJobs = mergeAndPruneJobs(existingForMerge, incoming, config.dismissedJobKeys, nowMs);
	return {
		cache: {
			jobs: mergedJobs,
			sourceMeta: nextMeta,
			updatedAt: nowIso,
			scoredResumeHash: nextResumeHash,
		},
		fetchedSources,
		skippedSources,
		errors,
	};
}
