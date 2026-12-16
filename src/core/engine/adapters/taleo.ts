import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const TALEO_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	firstname: "firstName",
	first_name: "firstName",
	lastname: "lastName",
	last_name: "lastName",
	preferredname: "preferredName",
	emailaddress: "email",
	email: "email",
	homephone: "phone",
	mobilephone: "phone",
	workphone: "phone",
	primaryphone: "phone",
	phone: "phone",
	city: "city",
	state: "state",
	province: "state",
	zipcode: "postalCode",
	postalcode: "postalCode",
	zip: "postalCode",
	country: "country",
	address: "location",
	linkedin: "linkedinUrl",
	linkedinurl: "linkedinUrl",
	website: "websiteUrl",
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
	resume: "resumeFile",
	gender: "gender",
	ethnicity: "raceEthnicity",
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

function formatTenantName(tenant: string): string {
	return tenant
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function parseTaleoUrl(url: string): { tenant: string; jobId: string } {
	try {
		const parsed = new URL(url);
		const hostMatch = parsed.hostname.match(/^([^.]+)\.taleo\.net$/i);
		const tenant = hostMatch?.[1]?.toLowerCase() ?? "";

		// Patterns:
		// https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=24001234
		// https://acme.taleo.net/careersection/2/jobapply.ftl?requisition=24001234
		const jobId =
			parsed.searchParams.get("job") ??
			parsed.searchParams.get("requisition") ??
			parsed.searchParams.get("reqId") ??
			"";

		return { tenant, jobId };
	} catch {
		return { tenant: "", jobId: "" };
	}
}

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

export const taleoAdapter: AtsAdapter = {
	platform: "taleo",

	matches(url: string, doc: Document): boolean {
		if (/\.taleo\.net/i.test(url)) return true;
		return Boolean(doc.querySelector(TALEO_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const { tenant, jobId: urlJobId } = parseTaleoUrl(url);

		const domJobId =
			doc
				.querySelector(
					'[id*="reqContestNumberValue"], [id*="requisitionNumber"], .requisition-number',
				)
				?.textContent?.trim() ?? "";
		const jobId = urlJobId || domJobId;

		const role =
			doc
				.querySelector('[id*="reqTitleLinkAction"], .titlepage, h1.requisition-title, h1')
				?.textContent?.trim() || fallback.role;

		const company =
			doc.querySelector(".company-name, [id*='companyName']")?.textContent?.trim() ||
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
			jobKey: jobId ? `taleo:${effectiveTenant ? `${effectiveTenant}/` : ""}${jobId}` : "",
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		if (field.kind === "file") {
			return resolveGenericCanonicalKey(field);
		}

		for (const candidate of [field.name, field.id]) {
			if (!candidate) continue;
			const direct = TALEO_FIELD_MAP[candidate.trim().toLowerCase()];
			if (direct) return direct;

			const token = extractTaleoFieldToken(candidate);
			if (token && TALEO_FIELD_MAP[token]) {
				return TALEO_FIELD_MAP[token];
			}
		}

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},
};
