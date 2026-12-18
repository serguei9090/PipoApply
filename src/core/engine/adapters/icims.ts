import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const ICIMS_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	firstname: "firstName",
	first_name: "firstName",
	"personprofilefields.firstname": "firstName",
	lastname: "lastName",
	last_name: "lastName",
	"personprofilefields.lastname": "lastName",
	preferredname: "preferredName",
	"personprofilefields.preferredname": "preferredName",
	email: "email",
	emailaddress: "email",
	"personprofilefields.email": "email",
	phone: "phone",
	phonenumber: "phone",
	"personprofilefields.phones[0].number": "phone",
	city: "city",
	"personprofilefields.addresses[0].city": "city",
	state: "state",
	"personprofilefields.addresses[0].state": "state",
	zip: "postalCode",
	zipcode: "postalCode",
	postalcode: "postalCode",
	"personprofilefields.addresses[0].zip": "postalCode",
	country: "country",
	"personprofilefields.addresses[0].country": "country",
	linkedin: "linkedinUrl",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	website: "websiteUrl",
	resume: "resumeFile",
	resumeupload: "resumeFile",
	"personprofilefields.resume": "resumeFile",
	gender: "gender",
	race: "raceEthnicity",
	ethnicity: "raceEthnicity",
	veteran: "veteranStatus",
	disability: "disabilityStatus",
};

const ICIMS_DOM_SELECTOR = [
	"#icims_content_iframe",
	".iCIMS_MainWrapper",
	".iCIMS_JobsTable",
	'form[action*="icims.com"]',
	'[class*="iCIMS_InfoMsg"]',
].join(", ");

function formatTenantName(tenant: string): string {
	const cleaned = tenant.replace(/^(?:careers|jobs|apply|talent)[-_]?/i, "");
	const target = cleaned || tenant;
	return target
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function normalizeIcimsToken(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/^rcf\d+_/, "")
		.replace(/^icims_/, "");
}

export const icimsAdapter: AtsAdapter = {
	platform: "icims",

	matches(url: string, doc: Document): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(doc.querySelector(ICIMS_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const parsed = parseAtsUrl(url);
		const tenant = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";
		const jobId = parsed.atsPlatform === this.platform ? parsed.jobId : "";

		const role =
			doc.querySelector("h1.iCIMS_Header, .iCIMS_JobHeaderTag h1, h1")?.textContent?.trim() ||
			fallback.role;

		const company =
			doc.querySelector(".iCIMS_CompanyName, .iCIMS_Anchor_Company")?.textContent?.trim() ||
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
				formatAtsJobKey("icims", effectiveTenant, jobId),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		for (const candidate of [field.name, field.id]) {
			if (!candidate) continue;
			const token = normalizeIcimsToken(candidate);
			const direct = ICIMS_FIELD_MAP[token];
			if (direct) return direct;

			const tail = token.split(".").pop() ?? "";
			if (tail && ICIMS_FIELD_MAP[tail]) {
				return ICIMS_FIELD_MAP[tail];
			}
		}

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},
};
