import {
	BASE_ATS_FIELD_MAP,
	buildPlatformJobKey,
	formatTenantName,
	getDefaultCanonicalAliases,
	resolveMappedCanonicalKey,
	slugifyCompany,
} from "./adapterUtils";
import { extractGenericMetadata } from "./generic";
import type { AtsAdapter, CanonicalFieldKey, FieldIdentity, PageMetadata } from "./types";

const ICIMS_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	"personprofilefields.firstname": "firstName",
	"personprofilefields.lastname": "lastName",
	preferredname: "preferredName",
	"personprofilefields.preferredname": "preferredName",
	emailaddress: "email",
	"personprofilefields.email": "email",
	phonenumber: "phone",
	"personprofilefields.phones[0].number": "phone",
	"personprofilefields.addresses[0].city": "city",
	"personprofilefields.addresses[0].state": "state",
	zip: "postalCode",
	zipcode: "postalCode",
	postalcode: "postalCode",
	"personprofilefields.addresses[0].zip": "postalCode",
	"personprofilefields.addresses[0].country": "country",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	resumeupload: "resumeFile",
	"personprofilefields.resume": "resumeFile",
	race: "raceEthnicity",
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

const ICIMS_TENANT_PREFIX = /^(?:careers|jobs|apply|talent)[-_]?/i;

function parseIcimsUrl(url: string): { tenant: string; jobId: string } {
	try {
		const parsed = new URL(url);
		const hostMatch = parsed.hostname.match(/^([^.]+)\.icims\.com$/i);
		const tenant = hostMatch?.[1]?.toLowerCase() ?? "";

		// Patterns:
		// https://careers-acme.icims.com/jobs/12345/senior-engineer/job
		// https://careers-acme.icims.com/jobs/12345/candidate
		const segments = parsed.pathname.split("/").filter(Boolean);
		const jobsIdx = segments.findIndex((seg) => seg.toLowerCase() === "jobs");
		const jobId =
			(jobsIdx >= 0 && segments[jobsIdx + 1] ? segments[jobsIdx + 1] : "") ||
			parsed.searchParams.get("jobId") ||
			parsed.searchParams.get("reqId") ||
			"";

		return { tenant, jobId };
	} catch {
		return { tenant: "", jobId: "" };
	}
}

function normalizeIcimsCandidates(raw: string): string[] {
	const token = raw
		.trim()
		.toLowerCase()
		.replace(/^rcf\d+_/, "")
		.replace(/^icims_/, "");
	const tail = token.split(".").pop() ?? "";
	return tail && tail !== token ? [token, tail] : [token];
}

export const icimsAdapter: AtsAdapter = {
	platform: "icims",

	matches(url: string, doc: Document): boolean {
		if (/\.icims\.com/i.test(url)) return true;
		return Boolean(doc.querySelector(ICIMS_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const { tenant, jobId } = parseIcimsUrl(url);

		const role =
			doc.querySelector("h1.iCIMS_Header, .iCIMS_JobHeaderTag h1, h1")?.textContent?.trim() ||
			fallback.role;

		const company =
			doc.querySelector(".iCIMS_CompanyName, .iCIMS_Anchor_Company")?.textContent?.trim() ||
			(tenant ? formatTenantName(tenant, { stripPrefix: ICIMS_TENANT_PREFIX }) : "") ||
			fallback.company;

		return {
			company,
			role,
			jobKey: buildPlatformJobKey("icims", tenant || slugifyCompany(company), jobId),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, ICIMS_FIELD_MAP, {
			normalizeCandidate: normalizeIcimsCandidates,
		});
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
