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

const TALEO_METADATA_OPTIONS: ExtractPlatformMetadataOptions = {
	roleSelector: '[id*="reqTitleLinkAction"], .titlepage, h1.requisition-title, h1',
	companySelector: ".company-name, [id*='companyName']",
	jobIdSelector: '[id*="reqContestNumberValue"], [id*="requisitionNumber"], .requisition-number',
};

export const taleoAdapter: AtsAdapter = {
	platform: "taleo",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		return matchesAtsPlatform(this.platform, TALEO_DOM_SELECTOR, url, doc, scanContext);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		return extractPlatformMetadata(this.platform, TALEO_METADATA_OPTIONS, url, doc, scanContext);
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, TALEO_FIELD_MAP, {
			normalizeCandidate: normalizeTaleoCandidates,
		});
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
