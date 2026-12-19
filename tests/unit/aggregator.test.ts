import { describe, expect, spyOn, test } from "bun:test";
import * as jdScorer from "../../src/core/engine/jdScorer";
import {
	AggregatorCacheSchema,
	AggregatorConfigSchema,
	CandidateProfileSchema,
	DEFAULT_AGGREGATOR_CACHE,
	DEFAULT_AGGREGATOR_CONFIG,
	DiscoveredJobSchema,
	MAX_JOB_DESCRIPTION_LENGTH,
} from "../../src/core/schema";
import { createLocalStore, exportBackupPayload, localStore } from "../../src/core/storage";
import { handleAggregatorRescore } from "../../src/entrypoints/background";
import {
	fetchAshbyBoard,
	fetchGreenhouseBoard,
	fetchLeverBoard,
	fetchRemotiveJobs,
} from "../../src/features/aggregator/utils/boardFetchers";
import {
	PAID_API_COOLDOWN_MS,
	ZERO_KEY_CACHE_TTL_MS,
	computeResumeVariantHash,
	filterDiscoveredJobs,
	getAvailableSourceOptions,
	matchesCountryFilter,
	mergeAndPruneJobs,
	rescoreCachedJobs,
	runAggregatorRefresh,
	sanitizeJobDescription,
	shouldFetchSource,
	toDiscoveredJob,
} from "../../src/features/aggregator/utils/jobPipeline";
import { normalizeCanonicalUrl } from "../../src/features/history/utils/historyDedup";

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

	test("runAggregatorRefresh skips scoring dismissed and duplicate raw jobs while preserving raw itemCount and merge precedence", async () => {
		const now = Date.UTC(2026, 11, 17, 12, 0, 0);
		const dismissedUrl = "https://boards.greenhouse.io/acme/jobs/dismissed-1";
		const dupKeyUrl = "https://boards.greenhouse.io/acme/jobs/shared-key";

		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			watchlist: [
				{ id: "gh-acme", platform: "greenhouse", slug: "acme", label: "Acme", enabled: true },
				{ id: "gh-beta", platform: "greenhouse", slug: "beta", label: "Beta", enabled: true },
			],
			enabledPublicSources: [],
			dismissedJobKeys: [dismissedUrl],
		});

		const prepareSpy = spyOn(jdScorer, "prepareResumeIndex");
		const scorePreparedSpy = spyOn(jdScorer, "scorePreparedResumeAgainstJd");
		const scoreDirectSpy = spyOn(jdScorer, "scoreResumeAgainstJd");

		try {
			const res = await runAggregatorRefresh({
				config,
				cache: DEFAULT_AGGREGATOR_CACHE,
				resumeText: "Senior Engineer skilled in TypeScript, React, SQL, Python, and Docker.",
				nowMs: now,
				fetchFn: async (url) => {
					const target = String(url);
					if (target.includes("/acme/")) {
						return mockJsonResponse({
							jobs: [
								{
									title: "Dismissed Role",
									absolute_url: dismissedUrl,
									location: { name: "Remote" },
									content: "TypeScript and React.",
									updated_at: "2026-12-17T00:00:00Z",
								},
								{
									title: "Platform Engineer",
									absolute_url: dupKeyUrl,
									location: { name: "Remote" },
									content: "Original description with Swift only.",
									updated_at: "2026-12-17T00:00:00Z",
								},
								{
									title: "Platform Engineer",
									absolute_url: `${dupKeyUrl}?utm_source=linkedin`,
									location: { name: "Remote - US" },
									content: "Updated description requiring TypeScript, React, SQL, Python, Docker.",
									updated_at: "2026-12-17T01:00:00Z",
								},
								{
									title: "Duplicate Company Title Role",
									absolute_url: "https://boards.greenhouse.io/acme/jobs/ct-first",
									location: { name: "New York, NY" },
									content: "First entry with TypeScript and SQL.",
									updated_at: "2026-12-17T00:00:00Z",
								},
								{
									title: "Duplicate Company Title Role",
									absolute_url: "https://boards.greenhouse.io/acme/jobs/ct-second",
									location: { name: "Austin, TX" },
									content: "Second entry with distinct URL should be skipped.",
									updated_at: "2026-12-17T02:00:00Z",
								},
							],
						});
					}
					return mockJsonResponse({
						jobs: [
							{
								title: "Unique Beta Role",
								absolute_url: "https://boards.greenhouse.io/beta/jobs/1",
								location: { name: "Remote" },
								content: "Python and Docker role.",
								updated_at: "2026-12-17T00:00:00Z",
							},
						],
					});
				},
			});

			// Raw itemCount preserved per source (5 for acme, 1 for beta)
			expect(res.cache.sourceMeta["watchlist:greenhouse:acme"]?.itemCount).toBe(5);
			expect(res.cache.sourceMeta["watchlist:greenhouse:beta"]?.itemCount).toBe(1);

			// Only 3 surviving unique non-dismissed jobs scored; resume indexed once
			expect(prepareSpy).toHaveBeenCalledTimes(1);
			expect(scorePreparedSpy).toHaveBeenCalledTimes(3);
			expect(scoreDirectSpy).toHaveBeenCalledTimes(0);

			expect(res.cache.jobs).toHaveLength(3);

			// Later entry with same jobKey overwrote earlier entry
			const sharedJob = res.cache.jobs.find((j) => j.jobKey === dupKeyUrl);
			expect(sharedJob?.location).toBe("Remote - US");
			expect(sharedJob?.snippet).toContain("Updated description");

			// Duplicate company::title with distinct jobKey kept the first entry
			const ctJob = res.cache.jobs.find((j) => j.title === "Duplicate Company Title Role");
			expect(ctJob?.jobKey).toBe("https://boards.greenhouse.io/acme/jobs/ct-first");
			expect(ctJob?.location).toBe("New York, NY");
		} finally {
			prepareSpy.mockRestore();
			scorePreparedSpy.mockRestore();
			scoreDirectSpy.mockRestore();
		}
	});

	test("runAggregatorRefresh completes a 10-board 3,000-job batch well within latency budget", async () => {
		const now = Date.UTC(2026, 11, 17, 12, 0, 0);
		const resumeText =
			"Senior Full Stack & Data Engineer with TypeScript, React, Node.js, Python, SQL, PostgreSQL, AWS, Docker, Kubernetes, CI/CD, GraphQL, Redis, and real-time distributed systems.";
		const watchlist = Array.from({ length: 10 }, (_, b) => ({
			id: `gh-bench-${b}`,
			platform: "greenhouse" as const,
			slug: `benchco${b}`,
			label: `BenchCo ${b}`,
			enabled: true,
		}));
		const dismissedJobKeys = Array.from(
			{ length: 600 },
			(_, i) => `https://boards.greenhouse.io/benchco${i % 10}/jobs/${i}`,
		);
		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			watchlist,
			enabledPublicSources: [],
			dismissedJobKeys,
		});

		const boardPayloads = new Map<string, string>();
		for (let b = 0; b < 10; b += 1) {
			const jobs = Array.from({ length: 300 }, (_, j) => {
				const idx = b * 300 + j;
				const urlId = j < 60 ? j : idx;
				return {
					title: `Software Engineer ${j % 250}`,
					absolute_url: `https://boards.greenhouse.io/benchco${b}/jobs/${urlId}`,
					location: { name: "Remote - US" },
					content: `<p>Build scalable distributed systems using TypeScript, React, Node.js, Python, SQL, Postgres, K8s, Docker, AWS, CI/CD, Tailwind CSS, CSS, C++, .NET, and real-time telemetry. Ref token-${idx % 50}.</p>`,
					updated_at: "2026-12-17T00:00:00Z",
				};
			});
			boardPayloads.set(`benchco${b}`, JSON.stringify({ jobs }));
		}

		const start = performance.now();
		const res = await runAggregatorRefresh({
			config,
			cache: DEFAULT_AGGREGATOR_CACHE,
			resumeText,
			nowMs: now,
			fetchFn: async (url) => {
				const match = String(url).match(/boards\/([^/]+)\/jobs/);
				const slug = match?.[1] ?? "benchco0";
				return new Response(boardPayloads.get(slug) ?? '{"jobs":[]}', {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});
		const elapsedMs = performance.now() - start;

		expect(res.fetchedSources).toBe(10);
		expect(res.cache.jobs).toHaveLength(500);
		expect(res.cache.sourceMeta["watchlist:greenhouse:benchco0"]?.itemCount).toBe(300);
		expect(elapsedMs).toBeLessThan(1500);
	});

	test("getAvailableSourceOptions includes enabled public boards, configured paid APIs, active watchlist platforms, and cached job sources only", () => {
		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			enabledPublicSources: ["remotive"],
			watchlist: [
				{ id: "w1", platform: "greenhouse", slug: "stripe", label: "Stripe", enabled: true },
				{ id: "w2", platform: "ashby", slug: "hidden", label: "Hidden", enabled: false },
			],
			apiKeys: {
				adzunaEnabled: true,
				adzunaAppId: "id",
				adzunaAppKey: "key",
				adzunaCountry: "us",
				jsearchEnabled: true,
				jsearchApiKey: "", // enabled without key -> not configured
			},
		});

		const options = getAvailableSourceOptions(config, [
			{
				jobKey: "https://jobs.lever.co/linear/1",
				source: "lever",
				title: "Staff Data Analyst",
				company: "Linear",
				location: "Remote",
				remote: true,
				url: "https://jobs.lever.co/linear/1",
				snippet: "SQL",
				postedAt: "",
				fetchedAt: "",
				matchScore: 84,
				matchedKeywords: [],
				missingKeywords: [],
				atsPlatform: "lever",
			},
		]);

		expect(options).toEqual([
			{ value: "all", label: "All Sources" },
			{ value: "greenhouse", label: "Greenhouse" },
			{ value: "lever", label: "Lever" },
			{ value: "remotive", label: "Remotive" },
			{ value: "adzuna", label: "Adzuna" },
		]);
	});

	test("sanitizes and caps full descriptions at 8,000 chars while remaining backward-compatible with legacy cached jobs", () => {
		const rawHtml =
			"<script>alert('xss')</script><p>Build <strong>TypeScript</strong> and React apps.</p><p>Second paragraph with GraphQL.</p>";
		const sanitized = sanitizeJobDescription(rawHtml);
		expect(sanitized).not.toContain("<script>");
		expect(sanitized).not.toContain("alert");
		expect(sanitized).not.toContain("<strong>");
		expect(sanitized).toContain("Build TypeScript and React apps.");
		expect(sanitized).toContain("Second paragraph with GraphQL.");

		const oversized = "A".repeat(MAX_JOB_DESCRIPTION_LENGTH + 500);
		const capped = sanitizeJobDescription(oversized);
		expect(capped.length).toBeLessThanOrEqual(MAX_JOB_DESCRIPTION_LENGTH);
		expect(capped.endsWith("…")).toBe(true);

		const job = toDiscoveredJob(
			{
				source: "greenhouse",
				title: "Senior Frontend Engineer",
				company: "Linear",
				location: "Remote",
				remote: true,
				url: "https://boards.greenhouse.io/linear/jobs/1",
				description: oversized,
				postedAt: "2026-12-17T00:00:00Z",
				atsPlatform: "greenhouse",
			},
			null,
			"2026-12-17T00:00:00Z",
		);
		expect(job.snippet.length).toBeLessThanOrEqual(280);
		expect(job.description?.length).toBe(MAX_JOB_DESCRIPTION_LENGTH);

		// Legacy cached job lacking description and cache lacking scoredResumeHash parse cleanly
		const legacyCache = AggregatorCacheSchema.parse({
			jobs: [
				DiscoveredJobSchema.parse({
					jobKey: "legacy-1",
					source: "lever",
					title: "Legacy Role",
					url: "https://jobs.lever.co/acme/legacy-1",
					snippet: "Legacy snippet only",
				}),
			],
			sourceMeta: {},
			updatedAt: "2026-12-16T00:00:00Z",
		});
		expect(legacyCache.scoredResumeHash).toBeNull();
		expect(legacyCache.jobs[0]?.description).toBeUndefined();
	});

	test("scores with full ScoreableResumeVariant (skills + summary + rawText) and rescoreCachedJobs updates locally with zero network calls", async () => {
		const frontendVariant = {
			rawText: "Frontend engineer building web applications.",
			skills: ["TypeScript", "React", "GraphQL", "CSS"],
			summary: "Staff Frontend specialist in Next.js and design systems.",
		};
		const dataVariant = {
			rawText: "Data engineer building analytics pipelines.",
			skills: ["Python", "SQL", "Snowflake", "dbt"],
			summary: "Analytics engineering lead.",
		};

		const initialJob = toDiscoveredJob(
			{
				source: "greenhouse",
				title: "Senior Frontend Engineer",
				company: "Linear",
				location: "Remote (US)",
				remote: true,
				url: "https://boards.greenhouse.io/linear/jobs/42",
				description:
					"Seeking an engineer experienced in TypeScript, React, Next.js, GraphQL, CSS, Rust, and WebAssembly.",
				postedAt: "2026-12-17T00:00:00Z",
				atsPlatform: "greenhouse",
			},
			frontendVariant,
			"2026-12-17T00:00:00Z",
		);
		expect(initialJob.matchScore).toBeGreaterThan(50);
		expect(initialJob.matchedKeywords).toContain("TypeScript");
		expect(initialJob.matchedKeywords).toContain("Next.js");
		expect(initialJob.missingKeywords).toContain("Rust");

		const initialCache = AggregatorCacheSchema.parse({
			jobs: [initialJob],
			sourceMeta: {},
			updatedAt: "2026-12-17T00:00:00Z",
			scoredResumeHash: computeResumeVariantHash(frontendVariant),
		});

		// Same resume variant -> no-op
		const sameResult = rescoreCachedJobs(initialCache, frontendVariant);
		expect(sameResult.rescored).toBe(false);
		expect(sameResult.rescoredCount).toBe(0);

		// Switching resume variant -> locally rescored with lower match for frontend role
		const switchedResult = rescoreCachedJobs(initialCache, dataVariant);
		expect(switchedResult.rescored).toBe(true);
		expect(switchedResult.rescoredCount).toBe(1);
		expect(switchedResult.cache.scoredResumeHash).toBe(computeResumeVariantHash(dataVariant));
		expect(switchedResult.cache.jobs[0]?.matchScore ?? 100).toBeLessThan(
			initialJob.matchScore ?? 0,
		);

		// handleAggregatorRescore persists rescored cache via localStore without network calls
		try {
			await localStore.setAggregatorCache(initialCache);
			await localStore.setProfile(
				CandidateProfileSchema.parse({
					activeVariantId: "v-data",
					variants: [
						{
							id: "v-data",
							name: "Data Resume",
							rawText: dataVariant.rawText,
							skills: dataVariant.skills,
							summary: dataVariant.summary,
							createdAt: "2026-12-17T00:00:00Z",
							updatedAt: "2026-12-17T00:00:00Z",
						},
					],
				}),
			);

			const bgRes = await handleAggregatorRescore(false);
			expect(bgRes.ok).toBe(true);
			expect(bgRes.rescored).toBe(true);
			expect(bgRes.rescoredCount).toBe(1);

			const persisted = await localStore.getAggregatorCache();
			expect(persisted.scoredResumeHash).toBe(computeResumeVariantHash(dataVariant));
			expect(persisted.jobs[0]?.matchScore).toBe(switchedResult.cache.jobs[0]?.matchScore);
		} finally {
			await localStore.clear();
		}
	});

	test("filterDiscoveredJobs hides only appliedUrls when provided and falls back to historyUrls", () => {
		const savedJob = DiscoveredJobSchema.parse({
			jobKey: "saved-1",
			title: "Saved Engineer",
			company: "Acme",
			location: "Remote",
			remote: true,
			url: "https://boards.greenhouse.io/acme/jobs/101?utm_source=feed",
			source: "greenhouse",
			atsPlatform: "greenhouse",
		});
		const appliedJob = DiscoveredJobSchema.parse({
			jobKey: "applied-2",
			title: "Applied Engineer",
			company: "Beta",
			location: "Remote",
			remote: true,
			url: "https://boards.greenhouse.io/beta/jobs/202",
			source: "greenhouse",
			atsPlatform: "greenhouse",
		});
		const freshJob = DiscoveredJobSchema.parse({
			jobKey: "fresh-3",
			title: "Fresh Engineer",
			company: "Gamma",
			location: "Remote",
			remote: true,
			url: "https://boards.greenhouse.io/gamma/jobs/303",
			source: "greenhouse",
			atsPlatform: "greenhouse",
		});
		const jobs = [savedJob, appliedJob, freshJob];
		const savedCanonical = normalizeCanonicalUrl(savedJob.url);
		const appliedCanonical = normalizeCanonicalUrl(appliedJob.url);
		const allHistoryUrls = new Set([savedCanonical, appliedCanonical]);
		const appliedOnlyUrls = new Set([appliedCanonical]);

		// When appliedUrls is provided, saved bookmarks remain visible while applied jobs are hidden
		const withAppliedUrls = filterDiscoveredJobs(jobs, null, {
			hideApplied: true,
			appliedUrls: appliedOnlyUrls,
			historyUrls: allHistoryUrls,
		});
		expect(withAppliedUrls.map((j) => j.jobKey)).toEqual(["saved-1", "fresh-3"]);

		// When appliedUrls is omitted, hideApplied falls back to historyUrls for backward compatibility
		const withHistoryFallback = filterDiscoveredJobs(jobs, null, {
			hideApplied: true,
			historyUrls: allHistoryUrls,
		});
		expect(withHistoryFallback.map((j) => j.jobKey)).toEqual(["fresh-3"]);

		// When hideApplied is false, all jobs remain visible
		const withHideDisabled = filterDiscoveredJobs(jobs, null, {
			hideApplied: false,
			appliedUrls: appliedOnlyUrls,
		});
		expect(withHideDisabled.map((j) => j.jobKey)).toEqual(["saved-1", "applied-2", "fresh-3"]);
	});
});
