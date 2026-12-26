import type { DeepDomScanContext } from "../domUtils";
import {
	BASE_ATS_FIELD_MAP,
	type ExtractPlatformMetadataOptions,
	extractPlatformMetadata,
	getDefaultCanonicalAliases,
	matchesAtsPlatform,
	resolveMappedCanonicalKey,
} from "./adapterUtils";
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
	headline: "currentTitle",
	summary: "profileSummary",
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

const WORKABLE_METADATA_OPTIONS: ExtractPlatformMetadataOptions = {
	roleSelector: '[data-ui="job-title"], h1',
	companySelector: '[data-ui="company-name"], [data-ui="overview-company"]',
};

export const workableAdapter: AtsAdapter = {
	platform: "workable",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		return matchesAtsPlatform(this.platform, WORKABLE_DOM_SELECTOR, url, doc, scanContext);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		return extractPlatformMetadata(this.platform, WORKABLE_METADATA_OPTIONS, url, doc, scanContext);
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, WORKABLE_FIELD_MAP);
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
