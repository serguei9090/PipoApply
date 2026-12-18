import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import {
	BASE_ATS_FIELD_MAP,
	formatTenantName,
	getDefaultCanonicalAliases,
	resolveMappedCanonicalKey,
	slugifyCompany,
} from "./adapterUtils";
import { extractGenericMetadata } from "./generic";
import type { AtsAdapter, CanonicalFieldKey, FieldIdentity, PageMetadata } from "./types";

const WORKABLE_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	preferred_name: "preferredName",
	address: "streetAddress",
	streetaddress: "streetAddress",
	location: "location",
	postal_code: "postalCode",
	linkedin_url: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	company: "currentCompany",
	title: "currentTitle",
	school: "school",
	degree: "degree",
	field_of_study: "fieldOfStudy",
	veteran: "veteranStatus",
	disability: "disabilityStatus",
};

const WORKABLE_DOM_SELECTOR = [
	'[data-ui="application-form"]',
	'[data-ui="job-title"]',
	'[data-ui="overview-company"]',
	'form[action*="workable.com"]',
].join(", ");

export const workableAdapter: AtsAdapter = {
	platform: "workable",

	matches(url: string, doc: Document): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(doc.querySelector(WORKABLE_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const parsed = parseAtsUrl(url);
		const companySlug = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";
		const jobId = parsed.atsPlatform === this.platform ? parsed.jobId : "";

		const role =
			doc.querySelector('[data-ui="job-title"], h1')?.textContent?.trim() || fallback.role;

		const company =
			doc
				.querySelector('[data-ui="company-name"], [data-ui="overview-company"]')
				?.textContent?.trim() ||
			(companySlug ? formatTenantName(companySlug) : "") ||
			fallback.company;

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("workable", companySlug || slugifyCompany(company), jobId),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, WORKABLE_FIELD_MAP);
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
