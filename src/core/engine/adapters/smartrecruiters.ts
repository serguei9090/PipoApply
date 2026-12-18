import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const SMARTRECRUITERS_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	firstname: "firstName",
	first_name: "firstName",
	"first-name": "firstName",
	lastname: "lastName",
	last_name: "lastName",
	"last-name": "lastName",
	preferredname: "preferredName",
	email: "email",
	confirmemail: "email",
	phonenumber: "phone",
	phone_number: "phone",
	"phone-number": "phone",
	phone: "phone",
	location: "location",
	city: "city",
	state: "state",
	country: "country",
	postalcode: "postalCode",
	linkedin: "linkedinUrl",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	website: "websiteUrl",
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
	resume: "resumeFile",
	"resume-upload": "resumeFile",
	gender: "gender",
	ethnicity: "raceEthnicity",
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

		const orgSlug = (urlCompany || company)
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "");

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("smartrecruiters", orgSlug, jobId),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		for (const candidate of [field.name, field.id]) {
			if (!candidate) continue;
			const cleaned = candidate
				.trim()
				.toLowerCase()
				.replace(/^input-/, "");
			const direct = SMARTRECRUITERS_FIELD_MAP[cleaned];
			if (direct) return direct;
		}

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},
};
