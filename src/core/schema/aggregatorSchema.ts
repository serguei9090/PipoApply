import { z } from "zod";

export const WatchlistPlatformSchema = z.enum(["greenhouse", "lever", "ashby"]);
export type WatchlistPlatform = z.infer<typeof WatchlistPlatformSchema>;

export const JobSourceIdSchema = z.enum([
	"greenhouse",
	"lever",
	"ashby",
	"remotive",
	"arbeitnow",
	"themuse",
	"adzuna",
	"jsearch",
]);
export type JobSourceId = z.infer<typeof JobSourceIdSchema>;

export const PublicJobSourceIdSchema = z.enum(["remotive", "arbeitnow", "themuse"]);
export type PublicJobSourceId = z.infer<typeof PublicJobSourceIdSchema>;

export const VALID_ADZUNA_COUNTRY_CODES = [
	"us",
	"gb",
	"ca",
	"au",
	"de",
	"fr",
	"nl",
	"in",
	"br",
	"at",
	"be",
	"ch",
	"es",
	"it",
	"mx",
	"nz",
	"pl",
	"sg",
	"za",
] as const;
export type AdzunaCountryCode = (typeof VALID_ADZUNA_COUNTRY_CODES)[number];
export const VALID_ADZUNA_COUNTRY_CODE_SET: ReadonlySet<string> = new Set(
	VALID_ADZUNA_COUNTRY_CODES,
);

export const WATCHLIST_SLUG_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;

export function normalizeAdzunaCountryCode(country: string): AdzunaCountryCode | null {
	const normalized = country.trim().toLowerCase();
	return VALID_ADZUNA_COUNTRY_CODE_SET.has(normalized) ? (normalized as AdzunaCountryCode) : null;
}

export const WatchlistCompanySchema = z.object({
	id: z.string().min(1),
	platform: WatchlistPlatformSchema,
	slug: z
		.string()
		.trim()
		.min(1)
		.regex(
			WATCHLIST_SLUG_REGEX,
			"Board slug must start with a letter or number and contain only letters, numbers, hyphens, or underscores.",
		),
	label: z.string().trim().default(""),
	enabled: z.boolean().default(true),
});
export type WatchlistCompany = z.infer<typeof WatchlistCompanySchema>;

export const SavedSearchProfileSchema = z.object({
	id: z.string().min(1),
	name: z.string().trim().min(1),
	keywords: z.array(z.string().trim().min(1)).default([]),
	location: z.string().trim().default(""),
	remoteOnly: z.boolean().default(false),
	excludedTerms: z.array(z.string().trim().min(1)).default([]),
	minMatchScore: z.number().int().min(0).max(100).default(0),
});
export type SavedSearchProfile = z.infer<typeof SavedSearchProfileSchema>;

export const AggregatorApiKeysSchema = z.object({
	adzunaEnabled: z.boolean().default(false),
	adzunaAppId: z.string().default(""),
	adzunaAppKey: z.string().default(""),
	adzunaCountry: z
		.string()
		.trim()
		.toLowerCase()
		.refine((value) => VALID_ADZUNA_COUNTRY_CODE_SET.has(value), {
			message: "Unsupported Adzuna country code.",
		})
		.default("us"),
	jsearchEnabled: z.boolean().default(false),
	jsearchApiKey: z.string().default(""),
});
export type AggregatorApiKeys = z.infer<typeof AggregatorApiKeysSchema>;

export const DEFAULT_PUBLIC_JOB_SOURCES: PublicJobSourceId[] = ["remotive", "arbeitnow", "themuse"];

export const AggregatorConfigSchema = z.object({
	watchlist: z.array(WatchlistCompanySchema).default([]),
	savedSearches: z.array(SavedSearchProfileSchema).default([]),
	activeSearchId: z.string().nullable().default(null),
	dismissedJobKeys: z.array(z.string()).default([]),
	enabledPublicSources: z.array(PublicJobSourceIdSchema).default([...DEFAULT_PUBLIC_JOB_SOURCES]),
	apiKeys: AggregatorApiKeysSchema.default({
		adzunaEnabled: false,
		adzunaAppId: "",
		adzunaAppKey: "",
		adzunaCountry: "us",
		jsearchEnabled: false,
		jsearchApiKey: "",
	}),
	autoRefreshEnabled: z.boolean().default(false),
	autoRefreshHours: z.number().int().min(6).max(24).default(12),
});
export type AggregatorConfig = z.infer<typeof AggregatorConfigSchema>;

export const MAX_JOB_DESCRIPTION_LENGTH = 8_000;

export function isSafeHttpUrl(rawUrl: string): boolean {
	const trimmed = rawUrl.trim();
	if (!trimmed) return false;

	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

export const DiscoveredJobSchema = z.object({
	jobKey: z.string().min(1),
	source: JobSourceIdSchema,
	title: z.string().min(1),
	company: z.string().default(""),
	location: z.string().default(""),
	remote: z.boolean().default(false),
	url: z.string().url().refine(isSafeHttpUrl, "Job URL must be a valid http:// or https:// URL"),
	snippet: z.string().default(""),
	description: z.string().max(MAX_JOB_DESCRIPTION_LENGTH).optional(),
	postedAt: z.string().default(""),
	fetchedAt: z.string().default(""),
	matchScore: z.number().int().min(0).max(100).nullable().default(null),
	matchedKeywords: z.array(z.string()).default([]),
	missingKeywords: z.array(z.string()).default([]),
	atsPlatform: z.string().default("custom"),
});
export type DiscoveredJob = z.infer<typeof DiscoveredJobSchema>;

export const SourceFetchMetaSchema = z.object({
	lastFetchedAt: z.string().default(""),
	lastError: z.string().nullable().default(null),
	itemCount: z.number().int().nonnegative().default(0),
});
export type SourceFetchMeta = z.infer<typeof SourceFetchMetaSchema>;

export const AggregatorCacheSchema = z.object({
	jobs: z.array(DiscoveredJobSchema).default([]),
	sourceMeta: z.record(z.string(), SourceFetchMetaSchema).default({}),
	updatedAt: z.string().default(""),
	scoredResumeHash: z.string().nullable().default(null),
});
export type AggregatorCache = z.infer<typeof AggregatorCacheSchema>;

export const DEFAULT_AGGREGATOR_CONFIG: AggregatorConfig = AggregatorConfigSchema.parse({});
export const DEFAULT_AGGREGATOR_CACHE: AggregatorCache = AggregatorCacheSchema.parse({});
