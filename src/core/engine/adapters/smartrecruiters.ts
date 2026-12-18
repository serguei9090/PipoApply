import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import {
	BASE_ATS_FIELD_MAP,
	getDefaultCanonicalAliases,
	resolveMappedCanonicalKey,
	slugifyCompany,
} from "./adapterUtils";
import { extractGenericMetadata } from "./generic";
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

export const smartrecruitersAdapter: AtsAdapter = {
	platform: "smartrecruiters",

	matches(url: string, doc: Document): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(doc.querySelector(SMARTRECRUITERS_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const parsed = parseAtsUrl(url);
		const urlCompany = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";
		const jobId = parsed.atsPlatform === this.platform ? parsed.jobId : "";

		const role =
			doc
				.querySelector('h1.job-title, [data-test="job-title"], .job-ad-header h1, h1')
				?.textContent?.trim() || fallback.role;

		const company =
			doc
				.querySelector('[data-test="company-name"], .header-logo img, .company-name')
				?.getAttribute("alt")
				?.trim() ||
			doc.querySelector('[data-test="company-name"], .company-name')?.textContent?.trim() ||
			urlCompany ||
			fallback.company;

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("smartrecruiters", slugifyCompany(urlCompany || company), jobId),
			jobDescription: fallback.jobDescription,
		};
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
