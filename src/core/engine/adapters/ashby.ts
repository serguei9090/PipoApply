import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import { extractJobDescriptionBySelectors } from "./jdExtractor";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const ASHBY_JD_SELECTORS = [
	'[class*="ashby-job-posting-brief-description"]',
	'[data-testid="job-description"]',
	'[class*="job-posting-description"]',
	".ashby-job-posting-left-pane",
	'[class*="ashby-job-posting"]',
] as const;

const ASHBY_SYSTEM_MAP: Record<string, CanonicalFieldKey> = {
	_systemfield_name: "fullName",
	_systemfield_email: "email",
	_systemfield_phone: "phone",
	_systemfield_resume: "resumeFile",
	_systemfield_location: "location",
	_systemfield_linkedin: "linkedinUrl",
	_systemfield_github: "githubUrl",
	_systemfield_website: "websiteUrl",
};

function parseAshbyUrl(url: string): { company: string; jobId: string } {
	try {
		const parsed = new URL(url);
		// https://jobs.ashbyhq.com/<company>/<uuid>/application
		const segments = parsed.pathname.split("/").filter(Boolean);
		const company = segments[0] ?? "";
		const jobId = segments[1] && segments[1] !== "application" ? segments[1] : "";
		return { company, jobId };
	} catch {
		return { company: "", jobId: "" };
	}
}

export const ashbyAdapter: AtsAdapter = {
	platform: "ashby",

	matches(url: string, doc: Document): boolean {
		if (/ashbyhq\.com/i.test(url)) return true;
		return Boolean(
			doc.querySelector(
				'[class*="ashby-application-form"], [id^="_systemfield_"], meta[content*="Ashby"]',
			),
		);
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const { company: urlCompany, jobId } = parseAshbyUrl(url);

		const role =
			doc.querySelector("h1.ashby-job-posting-heading, h1")?.textContent?.trim() || fallback.role;
		const company = urlCompany || fallback.company;

		const jobDescription =
			extractJobDescriptionBySelectors(doc, ASHBY_JD_SELECTORS, { minLength: 30 }) ||
			fallback.jobDescription;

		return {
			company,
			role,
			jobKey: jobId ? `ashby:${jobId}` : "",
			jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		const byId = ASHBY_SYSTEM_MAP[field.id.toLowerCase()];
		if (byId) return byId;

		const byName = ASHBY_SYSTEM_MAP[field.name.toLowerCase()];
		if (byName) return byName;

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},
};
