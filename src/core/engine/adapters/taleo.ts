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

const TALEO_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	preferredname: "preferredName",
	emailaddress: "email",
	homephone: "phone",
	mobilephone: "phone",
	workphone: "phone",
	primaryphone: "phone",
	province: "state",
	zipcode: "postalCode",
	postalcode: "postalCode",
	zip: "postalCode",
	address: "streetAddress",
	streetaddress: "streetAddress",
	linkedinurl: "linkedinUrl",
	currentemployer: "currentCompany",
	employer: "currentCompany",
	companyname: "currentCompany",
	currentjobtitle: "currentTitle",
	jobtitle: "currentTitle",
	institution: "school",
	school: "school",
	degree: "degree",
	studyprogram: "fieldOfStudy",
	program: "fieldOfStudy",
	major: "fieldOfStudy",
	race: "raceEthnicity",
	veteranstatus: "veteranStatus",
	disabilitystatus: "disabilityStatus",
};

const TALEO_DOM_SELECTOR = [
	"#requisitionDescriptionInterface",
	'form[id*="et-ef-content-ftf"]',
	'[id*="et-ef-content-ftf-gp"]',
	'form[action*="taleo.net"]',
	"#careerSection",
].join(", ");

function extractTaleoFieldToken(raw: string): string {
	const cleaned = raw.trim();
	if (!cleaned) return "";

	// Taleo IDs often look like:
	// "et-ef-content-ftf-gp-j_id_id16pc9-page_0-cpi-cfrmsub-frm-dv_cs_candidate_personal_info_FirstName"
	// or "Candidate.FirstName"
	const afterDot = cleaned.split(".").pop() ?? cleaned;
	const afterUnderscore = afterDot.split("_").pop() ?? afterDot;
	return afterUnderscore.toLowerCase();
}

function normalizeTaleoCandidates(raw: string): string[] {
	const direct = raw.trim().toLowerCase();
	const token = extractTaleoFieldToken(raw);
	return token && token !== direct ? [direct, token] : [direct];
}

export const taleoAdapter: AtsAdapter = {
	platform: "taleo",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(
			scanContext
				? querySelectorInRoots(scanContext.roots, TALEO_DOM_SELECTOR)
				: queryDeepSelector(doc, TALEO_DOM_SELECTOR),
		);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		const ctx = scanContext ?? createDeepDomScanContext(doc);
		const fallback = extractGenericMetadata(url, doc, ctx);
		const parsed = parseAtsUrl(url);
		const tenant = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";
		const urlJobId = parsed.atsPlatform === this.platform ? parsed.jobId : "";

		const domJobId =
			querySelectorInRoots(
				ctx.roots,
				'[id*="reqContestNumberValue"], [id*="requisitionNumber"], .requisition-number',
			)?.textContent?.trim() ?? "";
		const jobId = urlJobId || domJobId;

		const role =
			querySelectorInRoots(
				ctx.roots,
				'[id*="reqTitleLinkAction"], .titlepage, h1.requisition-title, h1',
			)?.textContent?.trim() || fallback.role;

		const company =
			querySelectorInRoots(ctx.roots, ".company-name, [id*='companyName']")?.textContent?.trim() ||
			(tenant ? formatTenantName(tenant) : "") ||
			fallback.company;

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("taleo", tenant || slugifyCompany(company), jobId),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, TALEO_FIELD_MAP, {
			normalizeCandidate: normalizeTaleoCandidates,
		});
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
