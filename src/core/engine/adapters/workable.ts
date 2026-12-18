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

const WORKABLE_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	preferred_name: "preferredName",
	address: "location",
	location: "location",
	postal_code: "postalCode",
	linkedin_url: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	company: "currentCompany",
	title: "currentTitle",
	school: "school",
	degree: "degree",
	field_of_study: "fieldOfStudy",
	veteran: "veteranStatus",
	disability: "disabilityStatus",
};

const WORKABLE_DOM_SELECTOR = [
	'[data-ui="application-form"]',
	'[data-ui="job-title"]',
	'[data-ui="overview-company"]',
	'form[action*="workable.com"]',
].join(", ");

function parseWorkableUrl(url: string): { companySlug: string; jobId: string } {
	try {
		const parsed = new URL(url);
		const segments = parsed.pathname.split("/").filter(Boolean);

		// Pattern 1: https://apply.workable.com/<company>/j/<shortcode>/apply/
		const jIdx = segments.findIndex((s) => s.toLowerCase() === "j");
		if (jIdx > 0 && segments[jIdx + 1]) {
			return {
				companySlug: segments[jIdx - 1] ?? "",
				jobId: segments[jIdx + 1] ?? "",
			};
		}

		// Pattern 2: https://jobs.workable.com/view/<id>/<slug>
		const viewIdx = segments.findIndex((s) => s.toLowerCase() === "view");
		if (viewIdx >= 0 && segments[viewIdx + 1]) {
			return {
				companySlug: "",
				jobId: segments[viewIdx + 1] ?? "",
			};
		}

		return { companySlug: segments[0] ?? "", jobId: "" };
	} catch {
		return { companySlug: "", jobId: "" };
	}
}

export const workableAdapter: AtsAdapter = {
	platform: "workable",

	matches(url: string, doc: Document): boolean {
		if (/workable\.com/i.test(url)) return true;
		return Boolean(doc.querySelector(WORKABLE_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const { companySlug, jobId } = parseWorkableUrl(url);

		const role =
			doc.querySelector('[data-ui="job-title"], h1')?.textContent?.trim() || fallback.role;

		const company =
			doc
				.querySelector('[data-ui="company-name"], [data-ui="overview-company"]')
				?.textContent?.trim() ||
			(companySlug ? formatTenantName(companySlug) : "") ||
			fallback.company;

		return {
			company,
			role,
			jobKey: buildPlatformJobKey(
				"workable",
				companySlug.toLowerCase() || slugifyCompany(company),
				jobId,
			),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, WORKABLE_FIELD_MAP);
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
