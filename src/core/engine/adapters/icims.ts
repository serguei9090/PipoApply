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

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(
			scanContext
				? querySelectorInRoots(scanContext.roots, ICIMS_DOM_SELECTOR)
				: queryDeepSelector(doc, ICIMS_DOM_SELECTOR),
		);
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
				"h1.iCIMS_Header, .iCIMS_JobHeaderTag h1, h1",
			)?.textContent?.trim() || fallback.role;

		const company =
			querySelectorInRoots(
				ctx.roots,
				".iCIMS_CompanyName, .iCIMS_Anchor_Company",
			)?.textContent?.trim() ||
			(tenant ? formatTenantName(tenant, { stripPrefix: ICIMS_TENANT_PREFIX }) : "") ||
			fallback.company;

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("icims", tenant || slugifyCompany(company), jobId),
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
