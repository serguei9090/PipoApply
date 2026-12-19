import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import {
	type DeepDomScanContext,
	createDeepDomScanContext,
	queryDeepSelector,
	querySelectorInRoots,
} from "../domUtils";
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

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(
			scanContext
				? querySelectorInRoots(scanContext.roots, WORKABLE_DOM_SELECTOR)
				: queryDeepSelector(doc, WORKABLE_DOM_SELECTOR),
		);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		const ctx = scanContext ?? createDeepDomScanContext(doc);
		const fallback = extractGenericMetadata(url, doc, ctx);
		const parsed = parseAtsUrl(url);
		const companySlug = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";
		const jobId = parsed.atsPlatform === this.platform ? parsed.jobId : "";

		const role =
			querySelectorInRoots(ctx.roots, '[data-ui="job-title"], h1')?.textContent?.trim() ||
			fallback.role;

		const company =
			querySelectorInRoots(
				ctx.roots,
				'[data-ui="company-name"], [data-ui="overview-company"]',
			)?.textContent?.trim() ||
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
