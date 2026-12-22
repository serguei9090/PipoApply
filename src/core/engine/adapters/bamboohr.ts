import { formatAtsJobKey, parseAtsUrl } from "../../ats";
import {
	type DeepDomScanContext,
	createDeepDomScanContext,
	querySelectorInRoots,
} from "../domUtils";
import {
	BASE_ATS_FIELD_MAP,
	formatTenantName,
	getDefaultCanonicalAliases,
	matchesAtsPlatform,
	resolveMappedCanonicalKey,
	slugifyCompany,
} from "./adapterUtils";
import { extractGenericMetadata } from "./generic";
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

export const bamboohrAdapter: AtsAdapter = {
	platform: "bamboohr",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		return matchesAtsPlatform(this.platform, BAMBOOHR_DOM_SELECTOR, url, doc, scanContext);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		const ctx = scanContext ?? createDeepDomScanContext(doc);
		const fallback = extractGenericMetadata(url, doc, ctx);
		const parsed = parseAtsUrl(url);
		const tenant = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";
		const jobId = parsed.atsPlatform === this.platform ? parsed.jobId : "";

		const role =
			querySelectorInRoots(
				ctx.roots,
				"h2.fab-Header__title, .BambooHR-ATS-JobTitle, h1, h2",
			)?.textContent?.trim() || fallback.role;

		const company =
			querySelectorInRoots(
				ctx.roots,
				".fab-Header__companyName, .BambooHR-ATS-CompanyName",
			)?.textContent?.trim() ||
			(tenant ? formatTenantName(tenant) : "") ||
			fallback.company;

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("bamboohr", tenant || slugifyCompany(company), jobId),
			jobDescription: fallback.jobDescription,
		};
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
