import { detectAtsPlatformFromUrl, parseAtsUrl } from "../../ats";
import { getDefaultCanonicalAliases, validateCanonicalKeyForField } from "./adapterUtils";
import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import { extractJobDescriptionBySelectors } from "./jdExtractor";
import type { AtsAdapter, CanonicalFieldKey, FieldIdentity, PageMetadata } from "./types";

const GREENHOUSE_JD_SELECTORS = [
	".job__description",
	".job-post-content",
	"#content .body",
	'[class*="job-description"]',
	"#content",
] as const;

const GREENHOUSE_ID_MAP: Record<string, CanonicalFieldKey> = {
	first_name: "firstName",
	last_name: "lastName",
	preferred_name: "preferredName",
	email: "email",
	phone: "phone",
	resume: "resumeFile",
	location: "location",
	job_application_location: "location",
	"candidate-location": "location",
	candidate_location: "location",
	job_application_gender: "gender",
	job_application_hispanic_ethnicity: "hispanicLatino",
	hispanic_ethnicity: "hispanicLatino",
	job_application_race: "raceEthnicity",
	job_application_veteran_status: "veteranStatus",
	job_application_disability_status: "disabilityStatus",
};

export const greenhouseAdapter: AtsAdapter = {
	platform: "greenhouse",

	matches(url: string, doc: Document): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(
			doc.querySelector(
				'#application_form, #grnhse_app, form[action*="greenhouse.io"], [data-source="greenhouse"]',
			),
		);
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const parsed = parseAtsUrl(url);
		const urlCompany = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";

		const role =
			doc.querySelector("h1.app-title, .job-post-header h1, h1")?.textContent?.trim() ||
			fallback.role;
		const companyText =
			doc
				.querySelector(".company-name, .job-post-header .company")
				?.textContent?.replace(/^at\s+/i, "")
				.trim() ||
			urlCompany ||
			fallback.company;

		const jobDescription =
			extractJobDescriptionBySelectors(doc, GREENHOUSE_JD_SELECTORS, { minLength: 30 }) ||
			fallback.jobDescription;

		return {
			company: companyText,
			role,
			jobKey: parsed.atsPlatform === this.platform ? parsed.jobKey : "",
			jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		const idKey = validateCanonicalKeyForField(
			GREENHOUSE_ID_MAP[field.id.toLowerCase()] ?? null,
			field,
		);
		if (idKey) return idKey;

		const nameClean = field.name
			.replace(/^job_application\[/, "")
			.replace(/\]$/, "")
			.toLowerCase();
		const nameKey = validateCanonicalKeyForField(GREENHOUSE_ID_MAP[nameClean] ?? null, field);
		if (nameKey) return nameKey;

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases: getDefaultCanonicalAliases,

	isReactSelect(el: Element): boolean {
		return Boolean(
			el.classList.contains("select__input") ||
				el.id.startsWith("react-select-") ||
				el.closest(".select__control, .select-shell"),
		);
	},
};
