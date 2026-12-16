import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const WORKABLE_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	firstname: "firstName",
	first_name: "firstName",
	lastname: "lastName",
	last_name: "lastName",
	preferred_name: "preferredName",
	email: "email",
	phone: "phone",
	address: "location",
	location: "location",
	city: "city",
	state: "state",
	country: "country",
	postal_code: "postalCode",
	linkedin: "linkedinUrl",
	linkedin_url: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	website: "websiteUrl",
	company: "currentCompany",
	title: "currentTitle",
	school: "school",
	degree: "degree",
	field_of_study: "fieldOfStudy",
	resume: "resumeFile",
	gender: "gender",
	ethnicity: "raceEthnicity",
	veteran: "veteranStatus",
	disability: "disabilityStatus",
};

const WORKABLE_DOM_SELECTOR = [
	'[data-ui="application-form"]',
	'[data-ui="job-title"]',
	'[data-ui="overview-company"]',
	'form[action*="workable.com"]',
].join(", ");

function formatOrgName(slug: string): string {
	return slug
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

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
			(companySlug ? formatOrgName(companySlug) : "") ||
			fallback.company;

		const effectiveSlug =
			companySlug.toLowerCase() ||
			company
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-|-$/g, "");

		return {
			company,
			role,
			jobKey: jobId ? `workable:${effectiveSlug ? `${effectiveSlug}/` : ""}${jobId}` : "",
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		if (field.kind === "file") {
			return resolveGenericCanonicalKey(field);
		}

		for (const candidate of [field.name, field.id]) {
			if (!candidate) continue;
			const cleaned = candidate.trim().toLowerCase();
			const direct = WORKABLE_FIELD_MAP[cleaned];
			if (direct) return direct;
		}

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},
};
