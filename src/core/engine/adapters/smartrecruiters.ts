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

const SMARTRECRUITERS_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	"first-name": "firstName",
	"last-name": "lastName",
	preferredname: "preferredName",
	confirmemail: "email",
	phonenumber: "phone",
	phone_number: "phone",
	"phone-number": "phone",
	location: "location",
	postalcode: "postalCode",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	web: "websiteUrl",
	company: "currentCompany",
	currentcompany: "currentCompany",
	title: "currentTitle",
	jobtitle: "currentTitle",
	school: "school",
	institution: "school",
	degree: "degree",
	major: "fieldOfStudy",
	fieldofstudy: "fieldOfStudy",
	"resume-upload": "resumeFile",
	veteran: "veteranStatus",
	disability: "disabilityStatus",
};

const SMARTRECRUITERS_DOM_SELECTOR = [
	"oc-application-form",
	"spl-input",
	'[data-test="application-form"]',
	'form[action*="smartrecruiters.com"]',
	".sr-application-form",
].join(", ");

const SMARTRECRUITERS_METADATA_OPTIONS: ExtractPlatformMetadataOptions = {
	roleSelector: 'h1.job-title, [data-test="job-title"], .job-ad-header h1, h1',
	companyAltSelector: '[data-test="company-name"], .header-logo img, .company-name',
	companySelector: '[data-test="company-name"], .company-name',
	useRawTenantFallback: true,
	slugifyJobKeyTenant: true,
};

export const smartrecruitersAdapter: AtsAdapter = {
	platform: "smartrecruiters",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		return matchesAtsPlatform(this.platform, SMARTRECRUITERS_DOM_SELECTOR, url, doc, scanContext);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		return extractPlatformMetadata(
			this.platform,
			SMARTRECRUITERS_METADATA_OPTIONS,
			url,
			doc,
			scanContext,
		);
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, SMARTRECRUITERS_FIELD_MAP, {
			normalizeCandidate: (candidate) =>
				candidate
					.trim()
					.toLowerCase()
					.replace(/^input-/, ""),
		});
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
