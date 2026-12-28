import { describe, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import * as jdScorer from "../../src/core/engine/jdScorer";
import {
	AggregatorCacheSchema,
	AggregatorConfigSchema,
	CandidateProfileSchema,
	DEFAULT_AGGREGATOR_CACHE,
	DEFAULT_AGGREGATOR_CONFIG,
	DiscoveredJobSchema,
	MAX_JOB_DESCRIPTION_LENGTH,
	QueueStateSchema,
	SCHEMA_VERSION,
	VALID_ADZUNA_COUNTRY_CODES,
	WatchlistCompanySchema,
} from "../../src/core/schema";
import {
	STORAGE_KEYS,
	createLocalStore,
	createMemoryStorageBackend,
	exportBackupPayload,
	localStore,
	parseBackupJson,
} from "../../src/core/storage";
import { handleAggregatorRescore } from "../../src/entrypoints/background";
import { JobDiscoveryView } from "../../src/features/aggregator/components/JobDiscoveryView";
import { JobInspectorPane } from "../../src/features/aggregator/components/JobInspectorPane";
import {
	fetchAdzunaJobs,
	fetchArbeitnowJobs,
	fetchAshbyBoard,
	fetchGreenhouseBoard,
	fetchJSearchJobs,
	fetchLeverBoard,
	fetchRemotiveJobs,
	fetchTheMuseJobs,
} from "../../src/features/aggregator/utils/boardFetchers";
import {
	PAID_API_COOLDOWN_MS,
	ZERO_KEY_CACHE_TTL_MS,
	buildDiscoveredJobIndex,
	computeResumeVariantHash,
	filterDiscoveredJobs,
	filterIndexedDiscoveredJobs,
	getAvailableSourceOptions,
	matchesCountryFilter,
	mergeAndPruneJobs,
	rescoreCachedJobs,
	runAggregatorRefresh,
	sanitizeJobDescription,
	shouldFetchSource,
	toDiscoveredJob,
} from "../../src/features/aggregator/utils/jobPipeline";
import * as historyDedup from "../../src/features/history/utils/historyDedup";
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

	test("public board fetchers classify canonical ATS edge cases consistently", async () => {
		const remotiveJobs = await fetchRemotiveJobs("engineer", async () =>
			mockJsonResponse({
				jobs: [
					{
						title: "Workday Site Role",
						company_name: "Acme",
						candidate_required_location: "Remote",
						url: "https://acme.wd1.myworkdaysite.com/recruiting/acme/External/job/123",
						description: "TypeScript",
						publication_date: "2026-12-17T00:00:00Z",
					},
					{
						title: "Custom Domain Greenhouse Role",
						company_name: "Acme",
						candidate_required_location: "Remote",
						url: "https://careers.acme.com/openings?gh_jid=998877",
						description: "TypeScript",
						publication_date: "2026-12-17T00:00:00Z",
					},
					{
						title: "Non-ATS Rippling App Link",
						company_name: "Rippling",
						candidate_required_location: "Remote",
						url: "https://app.rippling.com/jobs/123",
						description: "TypeScript",
						publication_date: "2026-12-17T00:00:00Z",
					},
					{
						title: "Spoofed Greenhouse Domain",
						company_name: "Spoof",
						candidate_required_location: "Remote",
						url: "https://evilgreenhouse.io/jobs/456",
						description: "TypeScript",
						publication_date: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);
		expect(remotiveJobs.map((j) => j.atsPlatform)).toEqual([
			"workday",
			"greenhouse",
			"custom",
			"custom",
		]);

		const arbeitnowJobs = await fetchArbeitnowJobs(async () =>
			mockJsonResponse({
				data: [
					{
						title: "Workday Site Engineer",
						company_name: "Acme",
						location: "Remote",
						remote: true,
						url: "https://acme.wd5.myworkdaysite.com/recruiting/acme/External/details/Role_JR-42",
						description: "Go and Kubernetes",
						created_at: 1734393600,
					},
					{
						title: "Non-ATS Rippling Role",
						company_name: "Rippling",
						location: "Remote",
						remote: true,
						url: "https://app.rippling.com/careers/role",
						description: "TypeScript",
						created_at: 1734393600,
					},
				],
			}),
		);
		expect(arbeitnowJobs.map((j) => j.atsPlatform)).toEqual(["workday", "custom"]);

		const museJobs = await fetchTheMuseJobs(async () =>
			mockJsonResponse({
				results: [
					{
						name: "Custom Greenhouse Role",
						company: { name: "Acme" },
						locations: [{ name: "Remote" }],
						refs: { landing_page: "https://careers.acme.com/jobs?gh_jid=123456" },
						contents: "<p>React</p>",
						publication_date: "2026-12-17T00:00:00Z",
					},
					{
						name: "Spoofed Greenhouse Role",
						company: { name: "Spoof" },
						locations: [{ name: "Remote" }],
						refs: { landing_page: "https://evilgreenhouse.io/openings/789" },
						contents: "<p>React</p>",
						publication_date: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);
		expect(museJobs.map((j) => j.atsPlatform)).toEqual(["greenhouse", "custom"]);

		const adzunaJobs = await fetchAdzunaJobs(
			{ appId: "id", appKey: "key", query: "engineer" },
			async () =>
				mockJsonResponse({
					results: [
						{
							title: "Workday Role",
							company: { display_name: "Acme" },
							location: { display_name: "Remote" },
							redirect_url: "https://acme.wd1.myworkdaysite.com/recruiting/acme/Careers/job/99",
							description: "Python",
							created: "2026-12-17T00:00:00Z",
						},
						{
							title: "Spoofed Role",
							company: { display_name: "Spoof" },
							location: { display_name: "Remote" },
							redirect_url: "https://evilgreenhouse.io/jobs/99",
							description: "Python",
							created: "2026-12-17T00:00:00Z",
						},
					],
				}),
		);
		expect(adzunaJobs.map((j) => j.atsPlatform)).toEqual(["workday", "custom"]);

		const jsearchJobs = await fetchJSearchJobs(
			{ apiKey: "key", query: "engineer", remoteOnly: true },
			async () =>
				mockJsonResponse({
					data: [
						{
							job_title: "Custom Greenhouse Role",
							employer_name: "Acme",
							job_is_remote: true,
							job_apply_link: "https://careers.acme.com/roles?gh_jid=555123",
							job_description: "TypeScript",
							job_posted_at_datetime_utc: "2026-12-17T00:00:00Z",
						},
						{
							job_title: "Rippling App Role",
							employer_name: "Rippling",
							job_is_remote: true,
							job_apply_link: "https://app.rippling.com/careers/555",
							job_description: "TypeScript",
							job_posted_at_datetime_utc: "2026-12-17T00:00:00Z",
						},
					],
				}),
		);
		expect(jsearchJobs.map((j) => j.atsPlatform)).toEqual(["greenhouse", "custom"]);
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

	test("buildDiscoveredJobIndex and filterIndexedDiscoveredJobs preserve exact parity, perform zero normalizeCanonicalUrl calls per filter pass, and stay well under 5ms at 500 jobs", () => {
		const longDescription =
			"Build local-first TypeScript, React, SQL, and Python workflows for distributed teams. ".repeat(
				90,
			);
		const jobs = Array.from({ length: 500 }, (_, i) =>
			DiscoveredJobSchema.parse({
				jobKey: `job-${i}`,
				title: i % 10 === 0 ? `Staff Data Intern ${i}` : `Senior Software Engineer ${i}`,
				company: `Company ${i % 20}`,
				location: i % 3 === 0 ? "Remote - US" : i % 3 === 1 ? "London, UK" : "Berlin, Germany",
				remote: i % 2 === 0,
				url: `https://boards.greenhouse.io/company${i % 20}/jobs/${10000 + i}?utm_source=feed&gh_src=abc&team=eng`,
				source:
					i % 4 === 0 ? "greenhouse" : i % 4 === 1 ? "lever" : i % 4 === 2 ? "ashby" : "remotive",
				atsPlatform:
					i % 4 === 0 ? "greenhouse" : i % 4 === 1 ? "lever" : i % 4 === 2 ? "ashby" : "custom",
				snippet: longDescription.slice(0, 280),
				description: longDescription,
				matchScore: 40 + (i % 60),
				matchedKeywords: ["typescript", "react"],
				missingKeywords: ["rust"],
			}),
		);

		const appliedUrls = new Set([
			normalizeCanonicalUrl(jobs[0]?.url ?? ""),
			normalizeCanonicalUrl(jobs[1]?.url ?? ""),
		]);
		const dismissedJobKeys = new Set(["job-2", "job-3"]);
		const profile = {
			id: "p1",
			name: "Remote TS",
			keywords: ["typescript"],
			location: "United States",
			remoteOnly: true,
			excludedTerms: ["intern"],
			minMatchScore: 60,
		};

		const normalizeSpy = spyOn(historyDedup, "normalizeCanonicalUrl");
		try {
			const index = buildDiscoveredJobIndex(jobs);
			expect(normalizeSpy).toHaveBeenCalledTimes(jobs.length);
			expect(index.canonicalUrlByJobKey.size).toBe(jobs.length);

			normalizeSpy.mockClear();

			// Indexed filtering with hideApplied=true and full profile performs 0 URL parses
			const indexedFiltered = filterIndexedDiscoveredJobs(index, profile, {
				searchText: "Company 4",
				countryFilter: "United States",
				sourceFilter: "greenhouse",
				remoteOnly: true,
				minScore: 65,
				hideApplied: true,
				appliedUrls,
				dismissedJobKeys,
				showHidden: false,
			});
			expect(normalizeSpy).toHaveBeenCalledTimes(0);

			// Exact parity with filterDiscoveredJobs
			const directFiltered = filterDiscoveredJobs(jobs, profile, {
				searchText: "Company 4",
				countryFilter: "United States",
				sourceFilter: "greenhouse",
				remoteOnly: true,
				minScore: 65,
				hideApplied: true,
				appliedUrls,
				dismissedJobKeys,
				showHidden: false,
			});
			expect(indexedFiltered.map((j) => j.jobKey)).toEqual(directFiltered.map((j) => j.jobKey));

			// Direct filterDiscoveredJobs skips normalizeCanonicalUrl when hideApplied is false
			normalizeSpy.mockClear();
			const directNoHide = filterDiscoveredJobs(jobs, null, {
				searchText: "software",
				hideApplied: false,
				appliedUrls,
			});
			expect(normalizeSpy).toHaveBeenCalledTimes(0);
			const indexedNoHide = filterIndexedDiscoveredJobs(index, null, {
				searchText: "software",
				hideApplied: false,
				appliedUrls,
			});
			expect(indexedNoHide.map((j) => j.jobKey)).toEqual(directNoHide.map((j) => j.jobKey));

			// Latency budget check at 500 jobs: filter + visible page URL map lookups stay well below 5ms
			normalizeSpy.mockClear();
			const iterations = 10;
			const start = performance.now();
			for (let i = 0; i < iterations; i += 1) {
				const matches = filterIndexedDiscoveredJobs(index, null, {
					searchText: "typescript",
					hideApplied: true,
					appliedUrls,
				});
				for (const job of matches.slice(0, 40)) {
					const canonical = index.canonicalUrlByJobKey.get(job.jobKey) ?? "";
					appliedUrls.has(canonical);
				}
			}
			const avgMs = (performance.now() - start) / iterations;
			expect(normalizeSpy).toHaveBeenCalledTimes(0);
			expect(avgMs).toBeLessThan(5);
		} finally {
			normalizeSpy.mockRestore();
		}
	});
});

async function flushAsync(turns = 4): Promise<void> {
	for (let i = 0; i < turns; i += 1) {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
}

function createChromeTestHarness() {
	const storageData = new Map<string, unknown>();
	const alarmsMap = new Map<string, chrome.alarms.Alarm>();
	const onInstalledListeners: Array<(details: chrome.runtime.InstalledDetails) => void> = [];
	const onStartupListeners: Array<() => void> = [];
	const onStorageChangedListeners = new Set<
		(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
	>();
	const onAlarmListeners: Array<(alarm: chrome.alarms.Alarm) => void> = [];

	const createCalls: Array<{ name: string; alarmInfo: chrome.alarms.AlarmCreateInfo }> = [];
	const clearCalls: string[] = [];

	const chromeMock = {
		runtime: {
			onInstalled: {
				addListener: (fn: (details: chrome.runtime.InstalledDetails) => void) => {
					onInstalledListeners.push(fn);
				},
			},
			onStartup: {
				addListener: (fn: () => void) => {
					onStartupListeners.push(fn);
				},
			},
			onConnect: { addListener: () => {} },
			onMessage: { addListener: () => {} },
			getURL: (path: string) => `chrome-extension://test/${path}`,
		},
		sidePanel: {
			setPanelBehavior: async () => {},
		},
		permissions: {
			onAdded: { addListener: () => {} },
			onRemoved: { addListener: () => {} },
			getAll: async () => ({ origins: [], permissions: [] }),
		},
		scripting: {
			getRegisteredContentScripts: async () => [],
			registerContentScripts: async () => {},
			unregisterContentScripts: async () => {},
		},
		tabs: {
			onUpdated: { addListener: () => {} },
			onRemoved: { addListener: () => {} },
			query: async () => [],
		},
		commands: {
			onCommand: { addListener: () => {} },
		},
		storage: {
			local: {
				get: async (keys?: string | string[] | Record<string, unknown> | null) => {
					if (typeof keys === "string") {
						return { [keys]: storageData.get(keys) };
					}
					if (Array.isArray(keys)) {
						const out: Record<string, unknown> = {};
						for (const key of keys) out[key] = storageData.get(key);
						return out;
					}
					return Object.fromEntries(storageData.entries());
				},
				set: async (items: Record<string, unknown>) => {
					for (const [k, v] of Object.entries(items)) {
						storageData.set(k, v);
					}
				},
				remove: async (keys: string | string[]) => {
					const list = Array.isArray(keys) ? keys : [keys];
					for (const k of list) storageData.delete(k);
				},
				clear: async () => {
					storageData.clear();
				},
			},
			session: {
				get: async () => ({}),
				set: async () => {},
				remove: async () => {},
			},
			onChanged: {
				addListener: (
					fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
				) => {
					onStorageChangedListeners.add(fn);
				},
				removeListener: (
					fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
				) => {
					onStorageChangedListeners.delete(fn);
				},
			},
		},
		alarms: {
			get: async (name: string) => alarmsMap.get(name),
			create: async (name: string, alarmInfo: chrome.alarms.AlarmCreateInfo) => {
				createCalls.push({ name, alarmInfo });
				alarmsMap.set(name, {
					name,
					scheduledTime: Date.now() + (alarmInfo.periodInMinutes ?? 0) * 60_000,
					periodInMinutes: alarmInfo.periodInMinutes,
					persistAcrossSessions: true,
				});
			},
			clear: async (name: string) => {
				clearCalls.push(name);
				return alarmsMap.delete(name);
			},
			onAlarm: {
				addListener: (fn: (alarm: chrome.alarms.Alarm) => void) => {
					onAlarmListeners.push(fn);
				},
			},
		},
	};

	return {
		chromeMock,
		storageData,
		alarmsMap,
		createCalls,
		clearCalls,
		onInstalledListeners,
		onStartupListeners,
		onStorageChangedListeners,
		onAlarmListeners,
		emitStorageChanged(changes: Record<string, chrome.storage.StorageChange>, areaName = "local") {
			for (const listener of onStorageChangedListeners) {
				listener(changes, areaName);
			}
		},
	};
}

describe("Aggregator refresh alarm synchronization and JobDiscoveryView live updates", () => {
	test("syncAggregatorAlarm creates, preserves matching schedule, updates changed period, clears when disabled, and guards missing chrome.alarms", async () => {
		const originalChrome = globalThis.chrome;
		const harness = createChromeTestHarness();
		Object.assign(globalThis, { chrome: harness.chromeMock });

		try {
			const { AGGREGATOR_REFRESH_ALARM_NAME, syncAggregatorAlarm } = await import(
				"../../src/entrypoints/background"
			);

			// Enabled with no existing alarm -> creates alarm
			await localStore.setAggregatorConfig({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: true,
				autoRefreshHours: 12,
			});
			await syncAggregatorAlarm();
			expect(harness.createCalls).toHaveLength(1);
			expect(harness.createCalls[0]).toEqual({
				name: AGGREGATOR_REFRESH_ALARM_NAME,
				alarmInfo: { periodInMinutes: 720 },
			});

			// Unrelated config edit with same period -> preserves existing alarm without calling create again
			await localStore.setAggregatorConfig({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: true,
				autoRefreshHours: 12,
				dismissedJobKeys: ["https://example.com/job/1"],
			});
			await syncAggregatorAlarm();
			expect(harness.createCalls).toHaveLength(1);

			// Changed period -> recreates alarm with new period
			await localStore.setAggregatorConfig({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: true,
				autoRefreshHours: 24,
			});
			await syncAggregatorAlarm();
			expect(harness.createCalls).toHaveLength(2);
			expect(harness.createCalls[1]).toEqual({
				name: AGGREGATOR_REFRESH_ALARM_NAME,
				alarmInfo: { periodInMinutes: 1440 },
			});

			// Disabled -> clears alarm
			await localStore.setAggregatorConfig({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: false,
				autoRefreshHours: 24,
			});
			await syncAggregatorAlarm();
			expect(harness.clearCalls).toEqual([AGGREGATOR_REFRESH_ALARM_NAME]);
			expect(harness.alarmsMap.has(AGGREGATOR_REFRESH_ALARM_NAME)).toBe(false);

			// Missing chrome.alarms -> safely no-ops
			Object.assign(globalThis, {
				chrome: { ...harness.chromeMock, alarms: undefined },
			});
			await expect(syncAggregatorAlarm()).resolves.toBeUndefined();
		} finally {
			Object.assign(globalThis, { chrome: originalChrome });
		}
	});

	test("onInstalled, onStartup, storage.onChanged, and alarms.onAlarm synchronize the refresh alarm and guard disabled alarm firings", async () => {
		const originalChrome = globalThis.chrome;
		const harness = createChromeTestHarness();
		Object.assign(globalThis, { chrome: harness.chromeMock });

		try {
			const bg = (await import(
				`../../src/entrypoints/background?aggregator-alarm-lifecycle=${Date.now()}`
			)) as typeof import("../../src/entrypoints/background");
			const alarmName = bg.AGGREGATOR_REFRESH_ALARM_NAME;

			expect(harness.onInstalledListeners.length).toBeGreaterThan(0);
			expect(harness.onStartupListeners.length).toBeGreaterThan(0);
			expect(harness.onStorageChangedListeners.size).toBeGreaterThan(0);
			expect(harness.onAlarmListeners.length).toBeGreaterThan(0);

			// onInstalled creates alarm when autoRefreshEnabled is true
			await localStore.setAggregatorConfig({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: true,
				autoRefreshHours: 12,
			});
			for (const fn of harness.onInstalledListeners) {
				fn({ reason: "install" });
			}
			await flushAsync();
			expect(harness.alarmsMap.get(alarmName)?.periodInMinutes).toBe(720);
			expect(harness.createCalls).toHaveLength(1);

			// onStartup restores alarm if missing
			harness.alarmsMap.clear();
			for (const fn of harness.onStartupListeners) {
				fn();
			}
			await flushAsync();
			expect(harness.alarmsMap.get(alarmName)?.periodInMinutes).toBe(720);
			expect(harness.createCalls).toHaveLength(2);

			// storage.onChanged for local aggregatorConfig clears alarm when disabled
			const disabledConfig = AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: false,
				autoRefreshHours: 12,
			});
			await localStore.setAggregatorConfig(disabledConfig);
			harness.emitStorageChanged(
				{ [STORAGE_KEYS.aggregatorConfig]: { newValue: disabledConfig } },
				"local",
			);
			await flushAsync();
			expect(harness.alarmsMap.has(alarmName)).toBe(false);
			expect(harness.clearCalls).toContain(alarmName);

			// Non-local area and unrelated keys are ignored
			const enabledConfig = AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: true,
				autoRefreshHours: 12,
			});
			await localStore.setAggregatorConfig(enabledConfig);
			harness.emitStorageChanged(
				{ [STORAGE_KEYS.aggregatorConfig]: { newValue: enabledConfig } },
				"sync",
			);
			harness.emitStorageChanged({ [STORAGE_KEYS.history]: { newValue: {} } }, "local");
			await flushAsync();
			expect(harness.alarmsMap.has(alarmName)).toBe(false);

			// Local aggregatorConfig change creates alarm
			harness.emitStorageChanged(
				{ [STORAGE_KEYS.aggregatorConfig]: { newValue: enabledConfig } },
				"local",
			);
			await flushAsync();
			expect(harness.alarmsMap.get(alarmName)?.periodInMinutes).toBe(720);

			// Queued alarm firing after autoRefreshEnabled became false skips background fetch and clears alarm
			await localStore.setAggregatorConfig(disabledConfig);
			const setCacheSpy = spyOn(localStore, "setAggregatorCache");
			try {
				for (const fn of harness.onAlarmListeners) {
					fn({ name: alarmName, scheduledTime: Date.now(), persistAcrossSessions: true });
				}
				await flushAsync();
				expect(setCacheSpy).not.toHaveBeenCalled();
				expect(harness.alarmsMap.has(alarmName)).toBe(false);
			} finally {
				setCacheSpy.mockRestore();
			}
		} finally {
			Object.assign(globalThis, { chrome: originalChrome });
		}
	});

	test("JobDiscoveryView reflects background aggregatorCache and aggregatorConfig updates live and removes listener on unmount", async () => {
		const originalChrome = globalThis.chrome;
		const originalGlobals = {
			window: globalThis.window,
			document: globalThis.document,
			navigator: globalThis.navigator,
			HTMLElement: globalThis.HTMLElement,
			HTMLInputElement: globalThis.HTMLInputElement,
			HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
			HTMLSelectElement: globalThis.HTMLSelectElement,
			HTMLDialogElement: globalThis.HTMLDialogElement,
			Node: globalThis.Node,
			Event: globalThis.Event,
			MouseEvent: globalThis.MouseEvent,
			KeyboardEvent: globalThis.KeyboardEvent,
			MutationObserver: globalThis.MutationObserver,
			CSSStyleSheet: globalThis.CSSStyleSheet,
			CSS: globalThis.CSS,
			matchMedia: globalThis.matchMedia,
			IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
		};

		const harness = createChromeTestHarness();
		const happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			chrome: harness.chromeMock,
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			MouseEvent: happyWindow.MouseEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MutationObserver: happyWindow.MutationObserver,
			CSSStyleSheet: happyWindow.CSSStyleSheet,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			matchMedia: () => ({
				matches: false,
				media: "",
				addEventListener: () => {},
				removeEventListener: () => {},
			}),
			IS_REACT_ACT_ENVIRONMENT: true,
		});

		const container = document.createElement("div");
		document.body.appendChild(container);
		let root: Root | null = null;

		try {
			const { createRoot } = await import("react-dom/client");
			await localStore.setAggregatorConfig({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: false,
			});
			await localStore.setAggregatorCache(DEFAULT_AGGREGATOR_CACHE);

			root = createRoot(container);
			await act(async () => {
				root?.render(createElement(JobDiscoveryView));
			});
			await act(async () => {
				await flushAsync();
			});

			expect(harness.onStorageChangedListeners.size).toBe(1);
			expect(container.textContent).not.toContain("Staff Platform Engineer");

			// Non-local storage event is ignored
			const ignoredCache = AggregatorCacheSchema.parse({
				...DEFAULT_AGGREGATOR_CACHE,
				jobs: [
					DiscoveredJobSchema.parse({
						jobKey: "https://boards.greenhouse.io/ignored/jobs/1",
						title: "Ignored Sync Job",
						company: "Ignored Corp",
						location: "Remote",
						remote: true,
						url: "https://boards.greenhouse.io/ignored/jobs/1",
						source: "greenhouse",
						atsPlatform: "greenhouse",
						snippet: "Should not appear.",
						matchScore: 90,
						matchedKeywords: ["typescript"],
					}),
				],
			});
			await act(async () => {
				harness.emitStorageChanged(
					{ [STORAGE_KEYS.aggregatorCache]: { newValue: ignoredCache } },
					"sync",
				);
				await flushAsync();
			});
			expect(container.textContent).not.toContain("Ignored Sync Job");

			// Local aggregatorCache update appears live in the open view
			const updatedCache = AggregatorCacheSchema.parse({
				...DEFAULT_AGGREGATOR_CACHE,
				updatedAt: "2026-12-19T10:00:00Z",
				jobs: [
					DiscoveredJobSchema.parse({
						jobKey: "https://boards.greenhouse.io/orbit/jobs/42",
						title: "Staff Platform Engineer",
						company: "Orbit Labs",
						location: "Remote - US",
						remote: true,
						url: "https://boards.greenhouse.io/orbit/jobs/42",
						source: "greenhouse",
						atsPlatform: "greenhouse",
						snippet: "TypeScript, distributed systems, and reliability.",
						matchScore: 88,
						matchedKeywords: ["typescript"],
					}),
				],
			});
			await act(async () => {
				harness.emitStorageChanged(
					{ [STORAGE_KEYS.aggregatorCache]: { newValue: updatedCache } },
					"local",
				);
				await flushAsync();
			});
			expect(container.textContent).toContain("Staff Platform Engineer");
			expect(container.textContent).toContain("Orbit Labs");

			// Open Sources panel and verify local aggregatorConfig updates reflect live on the auto-refresh switch
			const sourcesBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
				btn.textContent?.includes("Sources"),
			);
			expect(sourcesBtn).toBeDefined();
			await act(async () => {
				sourcesBtn?.click();
				await flushAsync();
			});
			const switchEl = container.querySelector('[role="switch"]');
			expect(switchEl?.getAttribute("aria-checked")).toBe("false");

			const updatedConfig = AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				autoRefreshEnabled: true,
			});
			await act(async () => {
				harness.emitStorageChanged(
					{ [STORAGE_KEYS.aggregatorConfig]: { newValue: updatedConfig } },
					"local",
				);
				await flushAsync();
			});
			expect(switchEl?.getAttribute("aria-checked")).toBe("true");

			// Unmount removes listener
			await act(async () => {
				root?.unmount();
			});
			root = null;
			expect(harness.onStorageChangedListeners.size).toBe(0);
		} finally {
			if (root) {
				await act(async () => {
					root?.unmount();
				});
			}
			container.remove();
			happyWindow.close();
			Object.assign(globalThis, originalGlobals, { chrome: originalChrome });
		}
	});
});

describe("Watchlist slug and Adzuna country allowlist validation", () => {
	const invalidPathValues = [
		".",
		"..",
		"../jobs",
		"foo/bar",
		"foo\\bar",
		"foo.bar",
		"-acme",
		"_acme",
	];

	test("WatchlistCompanySchema and AggregatorConfigSchema reject dot segments and slash-bearing values while allowing valid inputs", () => {
		for (const badSlug of invalidPathValues) {
			const companyRes = WatchlistCompanySchema.safeParse({
				id: "gh-1",
				platform: "greenhouse",
				slug: badSlug,
				label: "Test",
				enabled: true,
			});
			expect(companyRes.success).toBe(false);

			const configRes = AggregatorConfigSchema.safeParse({
				watchlist: [
					{ id: "gh-1", platform: "greenhouse", slug: badSlug, label: "Test", enabled: true },
				],
			});
			expect(configRes.success).toBe(false);
		}

		// Oversized slug (> 120 chars) is rejected
		expect(
			WatchlistCompanySchema.safeParse({
				id: "gh-long",
				platform: "greenhouse",
				slug: "a".repeat(121),
				label: "Long",
				enabled: true,
			}).success,
		).toBe(false);

		// Valid alphanumeric, hyphenated, and underscored slugs pass
		for (const goodSlug of ["stripe", "acme-corp", "my_company_123", "A", "  linear  "]) {
			const parsed = WatchlistCompanySchema.safeParse({
				id: "gh-ok",
				platform: "greenhouse",
				slug: goodSlug,
				label: "Valid",
				enabled: true,
			});
			expect(parsed.success).toBe(true);
		}

		// Invalid Adzuna country codes are rejected
		for (const badCountry of [".", "..", "us/..", "us\\..", "zz", ""]) {
			const configRes = AggregatorConfigSchema.safeParse({
				apiKeys: { adzunaCountry: badCountry },
			});
			expect(configRes.success).toBe(false);
		}

		// All 19 supported Adzuna country codes pass, including uppercase/whitespace normalization
		for (const code of VALID_ADZUNA_COUNTRY_CODES) {
			const parsed = AggregatorConfigSchema.safeParse({
				apiKeys: { adzunaCountry: ` ${code.toUpperCase()} ` },
			});
			expect(parsed.success).toBe(true);
			if (parsed.success) {
				expect(parsed.data.apiKeys.adzunaCountry).toBe(code);
			}
		}
	});

	test("parseBackupJson rejects backups containing invalid watchlist slugs or Adzuna country codes", () => {
		const baseBackup = {
			schemaVersion: SCHEMA_VERSION,
			exportedAt: "2026-12-27T00:00:00Z",
			profile: {},
			dictionary: {},
			history: {},
			settings: {},
		};

		for (const badSlug of [".", "..", "acme/jobs"]) {
			const res = parseBackupJson(
				JSON.stringify({
					...baseBackup,
					aggregatorConfig: {
						watchlist: [
							{ id: "gh-1", platform: "greenhouse", slug: badSlug, label: "Bad", enabled: true },
						],
					},
				}),
			);
			expect(res.ok).toBe(false);
		}

		const badCountryRes = parseBackupJson(
			JSON.stringify({
				...baseBackup,
				aggregatorConfig: {
					apiKeys: { adzunaCountry: ".." },
				},
			}),
		);
		expect(badCountryRes.ok).toBe(false);

		const validRes = parseBackupJson(
			JSON.stringify({
				...baseBackup,
				aggregatorConfig: {
					watchlist: [
						{
							id: "gh-1",
							platform: "greenhouse",
							slug: "acme-corp_1",
							label: "Acme",
							enabled: true,
						},
					],
					apiKeys: { adzunaCountry: "GB" },
				},
			}),
		);
		expect(validRes.ok).toBe(true);
		if (validRes.ok) {
			expect(validRes.data.aggregatorConfig?.apiKeys.adzunaCountry).toBe("gb");
		}
	});

	test("board fetchers reject dot segments and slash-bearing parameters before calling fetchFn", async () => {
		let fetchCalls = 0;
		const mockFetch = async () => {
			fetchCalls += 1;
			return mockJsonResponse({});
		};

		for (const badSlug of invalidPathValues) {
			await expect(fetchGreenhouseBoard(badSlug, "Test", mockFetch)).rejects.toThrow(
				/Invalid Greenhouse board slug/,
			);
			await expect(fetchLeverBoard(badSlug, "Test", mockFetch)).rejects.toThrow(
				/Invalid Lever board slug/,
			);
			await expect(fetchAshbyBoard(badSlug, "Test", mockFetch)).rejects.toThrow(
				/Invalid Ashby board slug/,
			);
		}

		for (const badCountry of [".", "..", "us/..", "zz", ""]) {
			await expect(
				fetchAdzunaJobs(
					{
						appId: "inert-id",
						appKey: "inert-key",
						country: badCountry,
						query: "engineer",
					},
					mockFetch,
				),
			).rejects.toThrow(/Invalid Adzuna country code/);
		}

		expect(fetchCalls).toBe(0);

		// Valid uppercase country code is normalized and accepted
		let requestedUrl = "";
		await fetchAdzunaJobs(
			{
				appId: "inert-id",
				appKey: "inert-key",
				country: " GB ",
				query: "engineer",
			},
			async (url) => {
				requestedUrl = String(url);
				return mockJsonResponse({ results: [] });
			},
		);
		expect(requestedUrl).toContain("https://api.adzuna.com/v1/api/jobs/gb/search/1?");
	});

	test("JobDiscoveryView rejects invalid watchlist slugs in the UI without saving", async () => {
		const originalGlobals = {
			window: globalThis.window,
			document: globalThis.document,
			navigator: globalThis.navigator,
			HTMLElement: globalThis.HTMLElement,
			HTMLInputElement: globalThis.HTMLInputElement,
			HTMLSelectElement: globalThis.HTMLSelectElement,
			Node: globalThis.Node,
			Event: globalThis.Event,
			CustomEvent: globalThis.CustomEvent,
			MouseEvent: globalThis.MouseEvent,
			KeyboardEvent: globalThis.KeyboardEvent,
			MutationObserver: globalThis.MutationObserver,
			IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
		};
		const originalChrome = (globalThis as { chrome?: unknown }).chrome;
		const happyWindow = new Window({ url: "http://localhost/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			CustomEvent: happyWindow.CustomEvent,
			MouseEvent: happyWindow.MouseEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MutationObserver: happyWindow.MutationObserver,
			IS_REACT_ACT_ENVIRONMENT: true,
			chrome: {
				runtime: { sendMessage: async () => ({ ok: true }) },
				storage: {
					onChanged: {
						addListener: () => {},
						removeListener: () => {},
					},
				},
			},
		});

		const { createRoot } = await import("react-dom/client");
		const container = document.createElement("div");
		document.body.appendChild(container);
		let root: Root | null = null;

		const savedConfigs: Array<ReturnType<typeof AggregatorConfigSchema.parse>> = [];
		const originalGetConfig = localStore.getAggregatorConfig;
		const originalSetConfig = localStore.setAggregatorConfig;
		const originalGetCache = localStore.getAggregatorCache;
		const originalGetHistory = localStore.getHistory;
		const originalGetQueue = localStore.getQueueState;
		const originalGetProfile = localStore.getProfile;

		try {
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			localStore.setAggregatorConfig = async (next) => {
				savedConfigs.push(structuredClone(next));
			};
			localStore.getAggregatorCache = async () => structuredClone(DEFAULT_AGGREGATOR_CACHE);
			localStore.getHistory = async () => ({ schemaVersion: SCHEMA_VERSION, entries: [] });
			localStore.getQueueState = async () => QueueStateSchema.parse({});
			localStore.getProfile = async () => CandidateProfileSchema.parse({});

			const flushAsync = async () => {
				for (let i = 0; i < 6; i += 1) {
					await new Promise((resolve) => setTimeout(resolve, 0));
				}
			};

			root = createRoot(container);
			await act(async () => {
				root?.render(createElement(JobDiscoveryView));
				await flushAsync();
			});

			const sourcesBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
				btn.textContent?.includes("Sources"),
			);
			expect(sourcesBtn).toBeDefined();
			await act(async () => {
				sourcesBtn?.click();
				await flushAsync();
			});

			const slugInput = container.querySelector<HTMLInputElement>(
				'input[placeholder="e.g. stripe, linear"]',
			);
			const addBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
				btn.textContent?.includes("Add Company"),
			);
			expect(slugInput).not.toBeNull();
			expect(addBtn).toBeDefined();

			const nativeSetter = Object.getOwnPropertyDescriptor(
				happyWindow.HTMLInputElement.prototype,
				"value",
			)?.set;
			await act(async () => {
				if (slugInput && nativeSetter) {
					nativeSetter.call(slugInput, "..");
					slugInput.dispatchEvent(new Event("input", { bubbles: true }));
				}
				await flushAsync();
			});

			await act(async () => {
				addBtn?.click();
				await flushAsync();
			});

			expect(savedConfigs).toHaveLength(0);
			const alertEl = container.querySelector('[role="alert"]');
			expect(alertEl?.textContent).toContain("Board slug must start with a letter or number");
			expect(slugInput?.getAttribute("aria-invalid")).toBe("true");
		} finally {
			localStore.getAggregatorConfig = originalGetConfig;
			localStore.setAggregatorConfig = originalSetConfig;
			localStore.getAggregatorCache = originalGetCache;
			localStore.getHistory = originalGetHistory;
			localStore.getQueueState = originalGetQueue;
			localStore.getProfile = originalGetProfile;
			if (root) {
				await act(async () => {
					root?.unmount();
				});
			}
			container.remove();
			happyWindow.close();
			Object.assign(globalThis, originalGlobals, { chrome: originalChrome });
		}
	});
});

describe("Job Discovery HTTP(S) URL validation", () => {
	const UNSAFE_URLS = [
		"data:text/plain,pipoapply-inert-url-marker",
		"file:///etc/passwd",
		"chrome-extension://abcdefghijklmnop/dashboard.html",
		"blob:https://example.com/550e8400-e29b-41d4-a716-446655440000",
		"javascript:alert(1)",
		"custom-scheme://inert-marker/job",
	] as const;

	test("DiscoveredJobSchema accepts http(s) URLs and rejects non-HTTP(S) schemes", () => {
		const baseJob = {
			jobKey: "test-job",
			source: "greenhouse" as const,
			title: "Software Engineer",
			company: "Acme",
			location: "Remote",
			remote: true,
		};

		expect(
			DiscoveredJobSchema.safeParse({
				...baseJob,
				url: "https://boards.greenhouse.io/acme/jobs/1",
			}).success,
		).toBe(true);
		expect(
			DiscoveredJobSchema.safeParse({
				...baseJob,
				url: "http://careers.acme.test/jobs/2",
			}).success,
		).toBe(true);

		for (const unsafeUrl of UNSAFE_URLS) {
			const parsed = DiscoveredJobSchema.safeParse({
				...baseJob,
				url: unsafeUrl,
			});
			expect(parsed.success).toBe(false);
		}
	});

	test("all eight board fetchers drop non-HTTP(S) URLs while keeping valid HTTP(S) jobs", async () => {
		const ghJobs = await fetchGreenhouseBoard("acme", "Acme", async () =>
			mockJsonResponse({
				jobs: [
					{ title: "Valid GH", absolute_url: "https://boards.greenhouse.io/acme/jobs/1" },
					{ title: "Unsafe Data", absolute_url: UNSAFE_URLS[0] },
					{ title: "Unsafe Custom", absolute_url: UNSAFE_URLS[5] },
				],
			}),
		);
		expect(ghJobs.map((j) => j.title)).toEqual(["Valid GH"]);

		const leverJobs = await fetchLeverBoard("acme", "Acme", async () =>
			mockJsonResponse([
				{ text: "Valid Lever", hostedUrl: "https://jobs.lever.co/acme/1" },
				{
					text: "Fallback Lever",
					hostedUrl: UNSAFE_URLS[0],
					applyUrl: "https://jobs.lever.co/acme/2",
				},
				{ text: "Unsafe Lever", hostedUrl: UNSAFE_URLS[1], applyUrl: UNSAFE_URLS[2] },
			]),
		);
		expect(leverJobs.map((j) => j.url)).toEqual([
			"https://jobs.lever.co/acme/1",
			"https://jobs.lever.co/acme/2",
		]);

		const ashbyJobs = await fetchAshbyBoard("acme", "Acme", async () =>
			mockJsonResponse({
				jobs: [
					{ title: "Valid Ashby", jobUrl: "https://jobs.ashbyhq.com/acme/1" },
					{ title: "Unsafe Ashby", jobUrl: UNSAFE_URLS[3], applyUrl: UNSAFE_URLS[4] },
				],
			}),
		);
		expect(ashbyJobs.map((j) => j.title)).toEqual(["Valid Ashby"]);

		const remotiveJobs = await fetchRemotiveJobs("engineer", async () =>
			mockJsonResponse({
				jobs: [
					{ title: "Valid Remotive", url: "https://remotive.com/remote-jobs/1" },
					{ title: "Unsafe Remotive", url: UNSAFE_URLS[5] },
				],
			}),
		);
		expect(remotiveJobs.map((j) => j.title)).toEqual(["Valid Remotive"]);

		const arbeitnowJobs = await fetchArbeitnowJobs(async () =>
			mockJsonResponse({
				data: [
					{ title: "Valid Arbeitnow", url: "https://www.arbeitnow.com/jobs/1" },
					{ title: "Unsafe Arbeitnow", url: UNSAFE_URLS[1] },
				],
			}),
		);
		expect(arbeitnowJobs.map((j) => j.title)).toEqual(["Valid Arbeitnow"]);

		const museJobs = await fetchTheMuseJobs(async () =>
			mockJsonResponse({
				results: [
					{ name: "Valid Muse", refs: { landing_page: "https://www.themuse.com/jobs/1" } },
					{ name: "Unsafe Muse", refs: { landing_page: UNSAFE_URLS[2] } },
				],
			}),
		);
		expect(museJobs.map((j) => j.title)).toEqual(["Valid Muse"]);

		const adzunaJobs = await fetchAdzunaJobs(
			{ appId: "id", appKey: "key", query: "engineer" },
			async () =>
				mockJsonResponse({
					results: [
						{ title: "Valid Adzuna", redirect_url: "https://www.adzuna.com/land/ad/1" },
						{ title: "Unsafe Adzuna", redirect_url: UNSAFE_URLS[3] },
					],
				}),
		);
		expect(adzunaJobs.map((j) => j.title)).toEqual(["Valid Adzuna"]);

		const jsearchJobs = await fetchJSearchJobs({ apiKey: "key", query: "engineer" }, async () =>
			mockJsonResponse({
				data: [
					{ job_title: "Valid JSearch", job_apply_link: "http://careers.example.com/apply/1" },
					{ job_title: "Unsafe JSearch", job_apply_link: UNSAFE_URLS[4] },
				],
			}),
		);
		expect(jsearchJobs.map((j) => j.title)).toEqual(["Valid JSearch"]);
	});

	test("runAggregatorRefresh and mergeAndPruneJobs drop non-HTTP(S) URLs from feeds and stale cache", async () => {
		const config = AggregatorConfigSchema.parse({
			watchlist: [{ id: "w1", platform: "greenhouse", slug: "acme", label: "Acme", enabled: true }],
			enabledPublicSources: ["remotive"],
		});

		const staleUnsafeJob = {
			...DiscoveredJobSchema.parse({
				jobKey: "stale-unsafe",
				source: "greenhouse",
				title: "Stale Unsafe Role",
				company: "Legacy",
				url: "https://example.com/placeholder",
				fetchedAt: "2026-12-20T00:00:00.000Z",
			}),
			url: "custom-scheme://inert-marker/stale",
		};
		const validExistingJob = DiscoveredJobSchema.parse({
			jobKey: "existing-safe",
			source: "lever",
			title: "Existing Safe Role",
			company: "SafeCo",
			url: "https://jobs.lever.co/safeco/1",
			fetchedAt: "2026-12-20T00:00:00.000Z",
		});

		const merged = mergeAndPruneJobs(
			[staleUnsafeJob, validExistingJob],
			[
				{
					...validExistingJob,
					jobKey: "incoming-unsafe",
					title: "Incoming Unsafe Role",
					company: "EvilCo",
					url: "data:text/plain,pipoapply-inert-url-marker",
				},
			],
			[],
			Date.parse("2026-12-21T00:00:00.000Z"),
		);
		expect(merged.map((j) => j.jobKey)).toEqual(["existing-safe"]);

		const mockFetch = async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes("boards-api.greenhouse.io")) {
				return mockJsonResponse({
					jobs: [
						{
							title: "Safe Greenhouse Role",
							absolute_url: "https://boards.greenhouse.io/acme/jobs/42",
							location: { name: "Remote" },
							content: "<p>TypeScript</p>",
						},
						{
							title: "Unsafe Data Role",
							absolute_url: "data:text/plain,pipoapply-inert-url-marker",
							location: { name: "Remote" },
							content: "<p>TypeScript</p>",
						},
					],
				});
			}
			return mockJsonResponse({
				jobs: [
					{
						title: "Unsafe Custom Scheme Role",
						company_name: "CustomCo",
						url: "custom-scheme://inert-marker/job",
						description: "<p>TypeScript</p>",
					},
					{
						title: "Safe Remotive Role",
						company_name: "RemotiveCo",
						url: "https://remotive.com/remote-jobs/42",
						description: "<p>TypeScript</p>",
					},
				],
			});
		};

		const refreshResult = await runAggregatorRefresh({
			config,
			cache: {
				...DEFAULT_AGGREGATOR_CACHE,
				jobs: [staleUnsafeJob, validExistingJob],
			},
			force: true,
			nowMs: Date.parse("2026-12-21T00:00:00.000Z"),
			fetchFn: mockFetch,
		});

		const unsafeJobs = refreshResult.cache.jobs.filter(
			(j) => !j.url.startsWith("http://") && !j.url.startsWith("https://"),
		);
		expect(unsafeJobs).toHaveLength(0);
		expect(refreshResult.cache.jobs.map((j) => j.title).sort()).toEqual([
			"Existing Safe Role",
			"Safe Greenhouse Role",
			"Safe Remotive Role",
		]);
	});

	test("localStore salvages legacy aggregatorCache by dropping non-HTTP(S) jobs while preserving valid jobs", async () => {
		const backend = createMemoryStorageBackend({
			[STORAGE_KEYS.aggregatorCache]: {
				jobs: [
					{
						jobKey: "safe-job",
						source: "greenhouse",
						title: "Valid Cached Job",
						company: "Acme",
						url: "https://boards.greenhouse.io/acme/jobs/1",
					},
					{
						jobKey: "legacy-unsafe-job",
						source: "remotive",
						title: "Legacy Unsafe Job",
						company: "LegacyCo",
						url: "data:text/plain,pipoapply-inert-url-marker",
					},
				],
				sourceMeta: {
					"public:remotive": {
						lastFetchedAt: "2026-12-20T00:00:00.000Z",
						lastError: null,
						itemCount: 2,
					},
				},
				updatedAt: "2026-12-20T00:00:00.000Z",
				scoredResumeHash: "abc123",
			},
		});
		const store = createLocalStore(backend);

		const salvaged = await store.getAggregatorCache();
		expect(salvaged.jobs).toHaveLength(1);
		expect(salvaged.jobs[0]?.jobKey).toBe("safe-job");
		expect(salvaged.jobs[0]?.url).toBe("https://boards.greenhouse.io/acme/jobs/1");
		expect(salvaged.sourceMeta["public:remotive"]?.itemCount).toBe(2);
		expect(salvaged.updatedAt).toBe("2026-12-20T00:00:00.000Z");
		expect(salvaged.scoredResumeHash).toBe("abc123");
	});

	test("JobInspectorPane renders Open anchor for HTTP(S) URLs and omits it for non-HTTP(S) URLs", () => {
		const baseJob = DiscoveredJobSchema.parse({
			jobKey: "inspector-job",
			source: "greenhouse",
			title: "Security Engineer",
			company: "Acme",
			location: "Remote",
			remote: true,
			url: "https://boards.greenhouse.io/acme/jobs/999",
		});

		const safeHtml = renderToStaticMarkup(
			createElement(JobInspectorPane, {
				job: baseJob,
				isQueued: false,
				isApplied: false,
				isSaved: false,
				isDismissed: false,
				onSendToQueue: () => {},
				onSave: () => {},
				onDismiss: () => {},
				onRestore: () => {},
			}),
		);
		expect(safeHtml).toContain('href="https://boards.greenhouse.io/acme/jobs/999"');

		for (const unsafeUrl of UNSAFE_URLS) {
			const unsafeHtml = renderToStaticMarkup(
				createElement(JobInspectorPane, {
					job: { ...baseJob, url: unsafeUrl },
					isQueued: false,
					isApplied: false,
					isSaved: false,
					isDismissed: false,
					onSendToQueue: () => {},
					onSave: () => {},
					onDismiss: () => {},
					onRestore: () => {},
				}),
			);
			expect(unsafeHtml).not.toContain(`href="${unsafeUrl}"`);
			expect(unsafeHtml).not.toContain("<a ");
		}
	});
});
