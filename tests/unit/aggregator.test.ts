import { describe, expect, test } from "bun:test";
import {
	AggregatorConfigSchema,
	DEFAULT_AGGREGATOR_CACHE,
	DEFAULT_AGGREGATOR_CONFIG,
} from "../../src/core/schema";
import { createLocalStore, exportBackupPayload } from "../../src/core/storage";
import {
	fetchAshbyBoard,
	fetchGreenhouseBoard,
	fetchLeverBoard,
	fetchRemotiveJobs,
} from "../../src/features/aggregator/utils/boardFetchers";
import {
	PAID_API_COOLDOWN_MS,
	ZERO_KEY_CACHE_TTL_MS,
	filterDiscoveredJobs,
	matchesCountryFilter,
	mergeAndPruneJobs,
	runAggregatorRefresh,
	shouldFetchSource,
} from "../../src/features/aggregator/utils/jobPipeline";

function mockJsonResponse(payload: unknown): Response {
	return new Response(JSON.stringify(payload), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

describe("Phase 4 Job Aggregator — fetchers, pipeline, and backup hygiene", () => {
	test("fetches and normalizes Greenhouse, Lever, Ashby, and Remotive job boards", async () => {
		const ghJobs = await fetchGreenhouseBoard("acme", "Acme Corp", async () =>
			mockJsonResponse({
				jobs: [
					{
						title: "Senior Data Analyst",
						absolute_url: "https://boards.greenhouse.io/acme/jobs/101",
						location: { name: "Remote - US" },
						content: "<p>SQL, Python, dbt, and Looker required.</p>",
						updated_at: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);
		expect(ghJobs).toHaveLength(1);
		expect(ghJobs[0]?.atsPlatform).toBe("greenhouse");
		expect(ghJobs[0]?.remote).toBe(true);
		expect(ghJobs[0]?.description).toContain("SQL, Python, dbt");

		const leverJobs = await fetchLeverBoard("beta", "Beta Inc", async () =>
			mockJsonResponse([
				{
					text: "Analytics Engineer",
					hostedUrl: "https://jobs.lever.co/beta/202",
					categories: { location: "Boston, MA" },
					workplaceType: "onsite",
					descriptionPlain: "Snowflake and dbt modeling.",
					createdAt: Date.UTC(2026, 11, 17),
				},
			]),
		);
		expect(leverJobs).toHaveLength(1);
		expect(leverJobs[0]?.atsPlatform).toBe("lever");
		expect(leverJobs[0]?.remote).toBe(false);

		const ashbyJobs = await fetchAshbyBoard("gamma", "Gamma AI", async () =>
			mockJsonResponse({
				jobs: [
					{
						title: "Staff ML Engineer",
						jobUrl: "https://jobs.ashbyhq.com/gamma/303",
						location: "San Francisco",
						isRemote: true,
						descriptionPlain: "PyTorch and distributed training.",
						publishedAt: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);
		expect(ashbyJobs).toHaveLength(1);
		expect(ashbyJobs[0]?.atsPlatform).toBe("ashby");
		expect(ashbyJobs[0]?.remote).toBe(true);

		const remotiveJobs = await fetchRemotiveJobs("data", async () =>
			mockJsonResponse({
				jobs: [
					{
						title: "Remote BI Developer",
						company_name: "Delta",
						candidate_required_location: "USA Only",
						url: "https://remotive.com/remote-jobs/data/404",
						description: "<div>Power BI and SQL</div>",
						publication_date: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);
		expect(remotiveJobs).toHaveLength(1);
		expect(remotiveJobs[0]?.remote).toBe(true);
	});

	test("enforces 6h zero-key TTL (force-bypassable) and strict 12h paid cooldown", () => {
		const now = Date.UTC(2026, 11, 17, 12, 0, 0);
		const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000).toISOString();
		const sevenHoursAgo = new Date(now - ZERO_KEY_CACHE_TTL_MS - 60_000).toISOString();
		const thirteenHoursAgo = new Date(now - PAID_API_COOLDOWN_MS - 60_000).toISOString();

		expect(
			shouldFetchSource(
				{ lastFetchedAt: twoHoursAgo, lastError: null, itemCount: 5 },
				now,
				false,
				false,
			),
		).toBe(false);
		expect(
			shouldFetchSource(
				{ lastFetchedAt: twoHoursAgo, lastError: null, itemCount: 5 },
				now,
				false,
				true,
			),
		).toBe(true);
		expect(
			shouldFetchSource(
				{ lastFetchedAt: sevenHoursAgo, lastError: null, itemCount: 5 },
				now,
				false,
				false,
			),
		).toBe(true);

		// Paid APIs ignore force=true during 12h cooldown
		expect(
			shouldFetchSource(
				{ lastFetchedAt: sevenHoursAgo, lastError: null, itemCount: 5 },
				now,
				true,
				true,
			),
		).toBe(false);
		expect(
			shouldFetchSource(
				{ lastFetchedAt: thirteenHoursAgo, lastError: null, itemCount: 5 },
				now,
				true,
				false,
			),
		).toBe(true);
	});

	test("runAggregatorRefresh scores jobs against active resume, deduplicates, and filters by SavedSearchProfile", async () => {
		const now = Date.UTC(2026, 11, 17, 12, 0, 0);
		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			watchlist: [
				{ id: "gh-acme", platform: "greenhouse", slug: "acme", label: "Acme", enabled: true },
			],
			enabledPublicSources: [],
			savedSearches: [
				{
					id: "s1",
					name: "Data Analyst Remote",
					keywords: ["sql", "python"],
					location: "",
					remoteOnly: true,
					excludedTerms: ["intern"],
					minMatchScore: 0,
				},
			],
			activeSearchId: "s1",
		});

		const res = await runAggregatorRefresh({
			config,
			cache: DEFAULT_AGGREGATOR_CACHE,
			resumeText: "Senior Data Analyst with 6 years of SQL, Python, dbt, and Snowflake experience.",
			nowMs: now,
			fetchFn: async () =>
				mockJsonResponse({
					jobs: [
						{
							title: "Senior Data Analyst",
							absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
							location: { name: "Remote" },
							content: "Looking for SQL, Python, dbt, and Snowflake.",
							updated_at: "2026-12-17T00:00:00Z",
						},
						{
							title: "Data Analyst Intern",
							absolute_url: "https://boards.greenhouse.io/acme/jobs/2",
							location: { name: "Remote" },
							content: "SQL and Python internship.",
							updated_at: "2026-12-17T00:00:00Z",
						},
					],
				}),
		});

		expect(res.fetchedSources).toBe(1);
		expect(res.cache.jobs).toHaveLength(2);
		expect(res.cache.jobs[0]?.matchScore).toBeGreaterThan(0);

		const filtered = filterDiscoveredJobs(res.cache.jobs, config.savedSearches[0] ?? null);
		expect(filtered).toHaveLength(1);
		expect(filtered[0]?.title).toBe("Senior Data Analyst");

		const pruned = mergeAndPruneJobs(res.cache.jobs, [], [filtered[0]?.jobKey ?? ""], now);
		expect(pruned).toHaveLength(1);
	});

	test("matchesCountryFilter matches United States aliases, US state codes, and Worldwide", () => {
		expect(matchesCountryFilter("Boston, MA", "United States")).toBe(true);
		expect(matchesCountryFilter("Remote - US", "United States")).toBe(true);
		expect(matchesCountryFilter("USA Only", "United States")).toBe(true);
		expect(matchesCountryFilter("Berlin, Germany", "United States")).toBe(false);
		expect(matchesCountryFilter("London, UK", "United Kingdom")).toBe(true);
		expect(matchesCountryFilter("Berlin, Germany", "Germany")).toBe(true);
	});

	test("exportBackupPayload includes aggregatorConfig with Adzuna/JSearch keys stripped and excludes aggregatorCache", async () => {
		const mem = new Map<string, unknown>();
		const store = createLocalStore({
			get: async (keys) => {
				const list = Array.isArray(keys) ? keys : [keys];
				const out: Record<string, unknown> = {};
				for (const k of list) out[k] = mem.get(k);
				return out;
			},
			set: async (items) => {
				for (const [k, v] of Object.entries(items)) mem.set(k, v);
			},
			remove: async (keys) => {
				const list = Array.isArray(keys) ? keys : [keys];
				for (const k of list) mem.delete(k);
			},
			clear: async () => {
				mem.clear();
			},
		});

		await store.setAggregatorConfig({
			...DEFAULT_AGGREGATOR_CONFIG,
			watchlist: [{ id: "1", platform: "lever", slug: "linear", label: "Linear", enabled: true }],
			apiKeys: {
				adzunaEnabled: true,
				adzunaAppId: "secret-app-id",
				adzunaAppKey: "secret-app-key",
				adzunaCountry: "us",
				jsearchEnabled: true,
				jsearchApiKey: "secret-rapidapi-key",
			},
		});

		const backup = await exportBackupPayload(store);
		expect(backup.aggregatorConfig?.watchlist).toHaveLength(1);
		expect(backup.aggregatorConfig?.apiKeys.adzunaAppId).toBe("");
		expect(backup.aggregatorConfig?.apiKeys.adzunaAppKey).toBe("");
		expect(backup.aggregatorConfig?.apiKeys.jsearchApiKey).toBe("");
		expect("aggregatorCache" in backup).toBe(false);
	});
});
