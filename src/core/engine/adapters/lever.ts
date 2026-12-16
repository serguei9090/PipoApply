import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import { extractJobDescriptionBySelectors } from "./jdExtractor";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const LEVER_JD_MULTI_SELECTORS = [
	'.section[data-qa="job-description"], .section[data-qa="closing-description"], .posting-requirements',
	".section-wrapper .section",
] as const;

const LEVER_JD_SINGLE_SELECTORS = [
	".posting-description",
	'[data-qa="job-description"]',
	".posting-page .content",
] as const;

const LEVER_NAME_MAP: Record<string, CanonicalFieldKey> = {
	name: "fullName",
	email: "email",
	phone: "phone",
	org: "currentCompany",
	location: "location",
	resume: "resumeFile",
	"urls[linkedin]": "linkedinUrl",
	"urls[github]": "githubUrl",
	"urls[portfolio]": "portfolioUrl",
	"urls[other]": "websiteUrl",
	"eeo[gender]": "gender",
	"eeo[race]": "raceEthnicity",
	"eeo[veteran]": "veteranStatus",
};

function parseLeverUrl(url: string): { company: string; jobId: string } {
	try {
		const parsed = new URL(url);
		// https://jobs.lever.co/<company>/<uuid>/apply
		const segments = parsed.pathname.split("/").filter(Boolean);
		const company = segments[0] ?? "";
		const jobId = segments[1] && segments[1] !== "apply" ? segments[1] : "";
		return { company, jobId };
	} catch {
		return { company: "", jobId: "" };
	}
}

export const leverAdapter: AtsAdapter = {
	platform: "lever",

	matches(url: string, doc: Document): boolean {
		if (/lever\.co/i.test(url)) return true;
		return Boolean(
			doc.querySelector(
				'form.application-form[action*="lever"], .posting-headline, [data-qa="application-form"]',
			),
		);
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const { company: urlCompany, jobId } = parseLeverUrl(url);

		const role =
			doc.querySelector(".posting-headline h2, h1")?.textContent?.trim() || fallback.role;
		const company =
			doc.querySelector(".main-header-logo img")?.getAttribute("alt")?.trim() ||
			urlCompany ||
			fallback.company;

		const jobDescription =
			extractJobDescriptionBySelectors(doc, LEVER_JD_MULTI_SELECTORS, {
				minLength: 30,
				combineMultiple: true,
			}) ||
			extractJobDescriptionBySelectors(doc, LEVER_JD_SINGLE_SELECTORS, { minLength: 30 }) ||
			fallback.jobDescription;

		return {
			company,
			role,
			jobKey: jobId ? `lever:${jobId}` : "",
			jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		const mapped = LEVER_NAME_MAP[field.name.toLowerCase()];
		if (mapped) return mapped;

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},
};
