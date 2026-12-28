import { detectAtsPlatformFromUrl } from "../../../core/ats";
import {
	type JobSourceId,
	WATCHLIST_SLUG_REGEX,
	type WatchlistPlatform,
	isSafeHttpUrl,
	normalizeAdzunaCountryCode,
} from "../../../core/schema";

export interface RawDiscoveredJob {
	source: JobSourceId;
	title: string;
	company: string;
	location: string;
	remote: boolean;
	url: string;
	description: string;
	postedAt: string;
	atsPlatform: string;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 12_000;

export function stripHtmlToText(html: string): string {
	return html
		.replace(/<style[\s\S]*?<\/style>/gi, " ")
		.replace(/<script[\s\S]*?<\/script>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'")
		.replace(/\s+/g, " ")
		.trim();
}

function isRemoteText(text: string): boolean {
	return /\b(remote|work from home|wfh|anywhere|distributed)\b/i.test(text);
}

async function fetchJsonWithTimeout<T>(
	url: string,
	fetchFn: FetchLike = fetch,
	init?: RequestInit,
): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
	try {
		const res = await fetchFn(url, {
			...init,
			signal: init?.signal ?? controller.signal,
		});
		if (!res.ok) {
			throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
		}
		return (await res.json()) as T;
	} finally {
		clearTimeout(timer);
	}
}

function assertValidWatchlistSlug(slug: string, platformLabel: string): string {
	const trimmed = slug.trim();
	if (!WATCHLIST_SLUG_REGEX.test(trimmed)) {
		throw new Error(
			`Invalid ${platformLabel} board slug "${trimmed}": must start with a letter or number and contain only letters, numbers, hyphens, or underscores.`,
		);
	}
	return trimmed;
}

export async function fetchGreenhouseBoard(
	slug: string,
	companyLabel?: string,
	fetchFn: FetchLike = fetch,
): Promise<RawDiscoveredJob[]> {
	const validSlug = assertValidWatchlistSlug(slug, "Greenhouse");
	const cleanSlug = encodeURIComponent(validSlug);
	const data = await fetchJsonWithTimeout<{
		jobs?: Array<{
			title?: string;
			absolute_url?: string;
			location?: { name?: string };
			content?: string;
			updated_at?: string;
		}>;
	}>(`https://boards-api.greenhouse.io/v1/boards/${cleanSlug}/jobs?content=true`, fetchFn);

	const company = companyLabel?.trim() || validSlug;
	const jobs: RawDiscoveredJob[] = [];
	for (const item of data.jobs ?? []) {
		const url = item.absolute_url?.trim();
		if (!item.title || !url || !isSafeHttpUrl(url)) continue;
		const location = item.location?.name?.trim() ?? "";
		jobs.push({
			source: "greenhouse",
			title: item.title.trim(),
			company,
			location,
			remote: isRemoteText(`${location} ${item.title}`),
			url,
			description: stripHtmlToText(item.content ?? ""),
			postedAt: item.updated_at ?? "",
			atsPlatform: "greenhouse",
		});
	}
	return jobs;
}

export async function fetchLeverBoard(
	slug: string,
	companyLabel?: string,
	fetchFn: FetchLike = fetch,
): Promise<RawDiscoveredJob[]> {
	const validSlug = assertValidWatchlistSlug(slug, "Lever");
	const cleanSlug = encodeURIComponent(validSlug);
	const data = await fetchJsonWithTimeout<
		Array<{
			text?: string;
			hostedUrl?: string;
			applyUrl?: string;
			categories?: { location?: string; commitment?: string };
			workplaceType?: string;
			descriptionPlain?: string;
			description?: string;
			createdAt?: number;
		}>
	>(`https://api.lever.co/v0/postings/${cleanSlug}?mode=json`, fetchFn);

	const company = companyLabel?.trim() || validSlug;
	const jobs: RawDiscoveredJob[] = [];
	for (const item of Array.isArray(data) ? data : []) {
		const url = [item.hostedUrl, item.applyUrl]
			.map((candidate) => candidate?.trim() ?? "")
			.find(isSafeHttpUrl);
		if (!item.text || !url) continue;
		const location = item.categories?.location?.trim() ?? "";
		const remote =
			item.workplaceType?.toLowerCase() === "remote" || isRemoteText(`${location} ${item.text}`);
		jobs.push({
			source: "lever",
			title: item.text.trim(),
			company,
			location,
			remote,
			url,
			description: item.descriptionPlain?.trim() || stripHtmlToText(item.description ?? ""),
			postedAt: item.createdAt ? new Date(item.createdAt).toISOString() : "",
			atsPlatform: "lever",
		});
	}
	return jobs;
}

export async function fetchAshbyBoard(
	slug: string,
	companyLabel?: string,
	fetchFn: FetchLike = fetch,
): Promise<RawDiscoveredJob[]> {
	const validSlug = assertValidWatchlistSlug(slug, "Ashby");
	const cleanSlug = encodeURIComponent(validSlug);
	const data = await fetchJsonWithTimeout<{
		jobs?: Array<{
			title?: string;
			jobUrl?: string;
			applyUrl?: string;
			location?: string;
			isRemote?: boolean;
			descriptionPlain?: string;
			descriptionHtml?: string;
			publishedAt?: string;
		}>;
	}>(`https://api.ashbyhq.com/posting-api/job-board/${cleanSlug}`, fetchFn);

	const company = companyLabel?.trim() || validSlug;
	const jobs: RawDiscoveredJob[] = [];
	for (const item of data.jobs ?? []) {
		const url = [item.jobUrl, item.applyUrl]
			.map((candidate) => candidate?.trim() ?? "")
			.find(isSafeHttpUrl);
		if (!item.title || !url) continue;
		const location = item.location?.trim() ?? "";
		jobs.push({
			source: "ashby",
			title: item.title.trim(),
			company,
			location,
			remote: Boolean(item.isRemote) || isRemoteText(`${location} ${item.title}`),
			url,
			description: item.descriptionPlain?.trim() || stripHtmlToText(item.descriptionHtml ?? ""),
			postedAt: item.publishedAt ?? "",
			atsPlatform: "ashby",
		});
	}
	return jobs;
}

export async function fetchWatchlistBoard(
	platform: WatchlistPlatform,
	slug: string,
	companyLabel?: string,
	fetchFn: FetchLike = fetch,
): Promise<RawDiscoveredJob[]> {
	switch (platform) {
		case "greenhouse":
			return fetchGreenhouseBoard(slug, companyLabel, fetchFn);
		case "lever":
			return fetchLeverBoard(slug, companyLabel, fetchFn);
		case "ashby":
			return fetchAshbyBoard(slug, companyLabel, fetchFn);
	}
}

export async function fetchRemotiveJobs(
	query = "",
	fetchFn: FetchLike = fetch,
): Promise<RawDiscoveredJob[]> {
	const search = query.trim()
		? `?search=${encodeURIComponent(query.trim())}&limit=50`
		: "?limit=50";
	const data = await fetchJsonWithTimeout<{
		jobs?: Array<{
			title?: string;
			company_name?: string;
			candidate_required_location?: string;
			url?: string;
			description?: string;
			publication_date?: string;
		}>;
	}>(`https://remotive.com/api/remote-jobs${search}`, fetchFn);

	const jobs: RawDiscoveredJob[] = [];
	for (const item of data.jobs ?? []) {
		const url = item.url?.trim();
		if (!item.title || !url || !isSafeHttpUrl(url)) continue;
		jobs.push({
			source: "remotive",
			title: item.title.trim(),
			company: item.company_name?.trim() ?? "",
			location: item.candidate_required_location?.trim() || "Remote",
			remote: true,
			url,
			description: stripHtmlToText(item.description ?? ""),
			postedAt: item.publication_date ?? "",
			atsPlatform: detectAtsPlatformFromUrl(url),
		});
	}
	return jobs;
}

export async function fetchArbeitnowJobs(fetchFn: FetchLike = fetch): Promise<RawDiscoveredJob[]> {
	const data = await fetchJsonWithTimeout<{
		data?: Array<{
			title?: string;
			company_name?: string;
			location?: string;
			remote?: boolean;
			url?: string;
			description?: string;
			created_at?: number;
		}>;
	}>("https://www.arbeitnow.com/api/job-board-api", fetchFn);

	const jobs: RawDiscoveredJob[] = [];
	for (const item of (data.data ?? []).slice(0, 60)) {
		const url = item.url?.trim();
		if (!item.title || !url || !isSafeHttpUrl(url)) continue;
		const location = item.location?.trim() ?? "";
		jobs.push({
			source: "arbeitnow",
			title: item.title.trim(),
			company: item.company_name?.trim() ?? "",
			location,
			remote: Boolean(item.remote) || isRemoteText(location),
			url,
			description: stripHtmlToText(item.description ?? ""),
			postedAt: item.created_at ? new Date(item.created_at * 1000).toISOString() : "",
			atsPlatform: detectAtsPlatformFromUrl(url),
		});
	}
	return jobs;
}

export async function fetchTheMuseJobs(fetchFn: FetchLike = fetch): Promise<RawDiscoveredJob[]> {
	const data = await fetchJsonWithTimeout<{
		results?: Array<{
			name?: string;
			company?: { name?: string };
			locations?: Array<{ name?: string }>;
			refs?: { landing_page?: string };
			contents?: string;
			publication_date?: string;
		}>;
	}>("https://www.themuse.com/api/public/jobs?page=1", fetchFn);

	const jobs: RawDiscoveredJob[] = [];
	for (const item of data.results ?? []) {
		const url = item.refs?.landing_page?.trim();
		if (!item.name || !url || !isSafeHttpUrl(url)) continue;
		const location = (item.locations ?? [])
			.map((l) => l.name?.trim() ?? "")
			.filter(Boolean)
			.join(", ");
		jobs.push({
			source: "themuse",
			title: item.name.trim(),
			company: item.company?.name?.trim() ?? "",
			location,
			remote: isRemoteText(location),
			url,
			description: stripHtmlToText(item.contents ?? ""),
			postedAt: item.publication_date ?? "",
			atsPlatform: detectAtsPlatformFromUrl(url),
		});
	}
	return jobs;
}

export async function fetchAdzunaJobs(
	params: {
		appId: string;
		appKey: string;
		country?: string;
		query: string;
		location?: string;
	},
	fetchFn: FetchLike = fetch,
): Promise<RawDiscoveredJob[]> {
	const rawCountry = params.country === undefined ? "us" : params.country;
	const validCountry = normalizeAdzunaCountryCode(rawCountry);
	if (!validCountry) {
		throw new Error(`Invalid Adzuna country code "${rawCountry.trim()}".`);
	}
	const country = encodeURIComponent(validCountry);
	const qs = new URLSearchParams({
		app_id: params.appId.trim(),
		app_key: params.appKey.trim(),
		results_per_page: "25",
		what: params.query.trim() || "software engineer",
	});
	if (params.location?.trim()) {
		qs.set("where", params.location.trim());
	}
	const data = await fetchJsonWithTimeout<{
		results?: Array<{
			title?: string;
			company?: { display_name?: string };
			location?: { display_name?: string };
			redirect_url?: string;
			description?: string;
			created?: string;
		}>;
	}>(`https://api.adzuna.com/v1/api/jobs/${country}/search/1?${qs.toString()}`, fetchFn);

	const jobs: RawDiscoveredJob[] = [];
	for (const item of data.results ?? []) {
		const url = item.redirect_url?.trim();
		if (!item.title || !url || !isSafeHttpUrl(url)) continue;
		const location = item.location?.display_name?.trim() ?? "";
		jobs.push({
			source: "adzuna",
			title: item.title.trim(),
			company: item.company?.display_name?.trim() ?? "",
			location,
			remote: isRemoteText(`${location} ${item.title}`),
			url,
			description: stripHtmlToText(item.description ?? ""),
			postedAt: item.created ?? "",
			atsPlatform: detectAtsPlatformFromUrl(url),
		});
	}
	return jobs;
}

export async function fetchJSearchJobs(
	params: {
		apiKey: string;
		query: string;
		remoteOnly?: boolean;
	},
	fetchFn: FetchLike = fetch,
): Promise<RawDiscoveredJob[]> {
	const qs = new URLSearchParams({
		query: params.query.trim() || "software engineer",
		page: "1",
		num_pages: "1",
	});
	if (params.remoteOnly) {
		qs.set("remote_jobs_only", "true");
	}
	const data = await fetchJsonWithTimeout<{
		data?: Array<{
			job_title?: string;
			employer_name?: string;
			job_city?: string;
			job_state?: string;
			job_country?: string;
			job_is_remote?: boolean;
			job_apply_link?: string;
			job_description?: string;
			job_posted_at_datetime_utc?: string;
		}>;
	}>(`https://jsearch.p.rapidapi.com/search?${qs.toString()}`, fetchFn, {
		headers: {
			"X-RapidAPI-Key": params.apiKey.trim(),
			"X-RapidAPI-Host": "jsearch.p.rapidapi.com",
		},
	});

	const jobs: RawDiscoveredJob[] = [];
	for (const item of data.data ?? []) {
		const url = item.job_apply_link?.trim();
		if (!item.job_title || !url || !isSafeHttpUrl(url)) continue;
		const location = [item.job_city, item.job_state, item.job_country].filter(Boolean).join(", ");
		jobs.push({
			source: "jsearch",
			title: item.job_title.trim(),
			company: item.employer_name?.trim() ?? "",
			location,
			remote: Boolean(item.job_is_remote) || isRemoteText(location),
			url,
			description: stripHtmlToText(item.job_description ?? ""),
			postedAt: item.job_posted_at_datetime_utc ?? "",
			atsPlatform: detectAtsPlatformFromUrl(url),
		});
	}
	return jobs;
}
