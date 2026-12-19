import { detectAtsPlatformFromUrl, parseAtsUrl } from "../../ats";
import { getDefaultCanonicalAliases, validateCanonicalKeyForField } from "./adapterUtils";
import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import { extractJobDescriptionBySelectors } from "./jdExtractor";
import type { AtsAdapter, CanonicalFieldKey, FieldIdentity, PageMetadata } from "./types";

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

export const ashbyAdapter: AtsAdapter = {
	platform: "ashby",

	matches(url: string, doc: Document): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(
			doc.querySelector(
				'[class*="ashby-application-form"], [id^="_systemfield_"], meta[content*="Ashby"]',
			),
		);
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const parsed = parseAtsUrl(url);
		const urlCompany = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";

		const role =
			doc.querySelector("h1.ashby-job-posting-heading, h1")?.textContent?.trim() || fallback.role;
		const company = urlCompany || fallback.company;

		const jobDescription =
			extractJobDescriptionBySelectors(doc, ASHBY_JD_SELECTORS, { minLength: 30 }) ||
			fallback.jobDescription;

		return {
			company,
			role,
			jobKey: parsed.atsPlatform === this.platform ? parsed.jobKey : "",
			jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		const byId = validateCanonicalKeyForField(
			ASHBY_SYSTEM_MAP[field.id.toLowerCase()] ?? null,
			field,
		);
		if (byId) return byId;

		const byName = validateCanonicalKeyForField(
			ASHBY_SYSTEM_MAP[field.name.toLowerCase()] ?? null,
			field,
		);
		if (byName) return byName;

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
