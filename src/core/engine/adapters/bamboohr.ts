import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const BAMBOOHR_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	firstname: "firstName",
	first_name: "firstName",
	lastname: "lastName",
	last_name: "lastName",
	preferredname: "preferredName",
	email: "email",
	phone: "phone",
	phonenumber: "phone",
	address: "location",
	streetaddress: "location",
	city: "city",
	state: "state",
	province: "state",
	zip: "postalCode",
	zipcode: "postalCode",
	postalcode: "postalCode",
	country: "country",
	linkedin: "linkedinUrl",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	website: "websiteUrl",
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
	resume: "resumeFile",
	gender: "gender",
	ethnicity: "raceEthnicity",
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

function formatTenantName(tenant: string): string {
	return tenant
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

export const bamboohrAdapter: AtsAdapter = {
	platform: "bamboohr",

	matches(url: string, doc: Document): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(doc.querySelector(BAMBOOHR_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const parsed = parseAtsUrl(url);
		const tenant = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";
		const jobId = parsed.atsPlatform === this.platform ? parsed.jobId : "";

		const role =
			doc
				.querySelector("h2.fab-Header__title, .BambooHR-ATS-JobTitle, h1, h2")
				?.textContent?.trim() || fallback.role;

		const company =
			doc
				.querySelector(".fab-Header__companyName, .BambooHR-ATS-CompanyName")
				?.textContent?.trim() ||
			(tenant ? formatTenantName(tenant) : "") ||
			fallback.company;

		const effectiveTenant =
			tenant ||
			company
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-|-$/g, "");

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("bamboohr", effectiveTenant, jobId),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		for (const candidate of [field.name, field.id]) {
			if (!candidate) continue;
			const cleaned = candidate
				.trim()
				.toLowerCase()
				.replace(/^bamboohr[_-]/, "");
			const direct = BAMBOOHR_FIELD_MAP[cleaned];
			if (direct) return direct;
		}

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},
};
