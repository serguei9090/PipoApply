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

const BAMBOOHR_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	preferredname: "preferredName",
	phonenumber: "phone",
	address: "streetAddress",
	streetaddress: "streetAddress",
	province: "state",
	zip: "postalCode",
	zipcode: "postalCode",
	postalcode: "postalCode",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	websiteurl: "websiteUrl",
	desiredpay: "salaryExpectation",
	desiredsalary: "salaryExpectation",
	dateavailable: "noticePeriod",
	availabledate: "noticePeriod",
	referredby: "referredBy",
	school: "school",
	college: "school",
	degree: "degree",
	highesteducation: "degree",
	veteran: "veteranStatus",
	disability: "disabilityStatus",
};

const BAMBOOHR_DOM_SELECTOR = [
	"#BambooHR-ATS",
	".BambooHR-ATS-board",
	".BambooHR-ATS-Jobs-List",
	'form[action*="bamboohr.com"]',
	'[data-bi-id^="bamboo"]',
].join(", ");

const BAMBOOHR_METADATA_OPTIONS: ExtractPlatformMetadataOptions = {
	roleSelector: "h2.fab-Header__title, .BambooHR-ATS-JobTitle, h1, h2",
	companySelector: ".fab-Header__companyName, .BambooHR-ATS-CompanyName",
};

export const bamboohrAdapter: AtsAdapter = {
	platform: "bamboohr",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		return matchesAtsPlatform(this.platform, BAMBOOHR_DOM_SELECTOR, url, doc, scanContext);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		return extractPlatformMetadata(this.platform, BAMBOOHR_METADATA_OPTIONS, url, doc, scanContext);
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, BAMBOOHR_FIELD_MAP, {
			normalizeCandidate: (candidate) =>
				candidate
					.trim()
					.toLowerCase()
					.replace(/^bamboohr[_-]/, ""),
		});
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
