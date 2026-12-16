import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const BAMBOOHR_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	firstname: "firstName",
	first_name: "firstName",
	lastname: "lastName",
	last_name: "lastName",
	preferredname: "preferredName",
	email: "email",
	phone: "phone",
	phonenumber: "phone",
	address: "location",
	streetaddress: "location",
	city: "city",
	state: "state",
	province: "state",
	zip: "postalCode",
	zipcode: "postalCode",
	postalcode: "postalCode",
	country: "country",
	linkedin: "linkedinUrl",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	website: "websiteUrl",
	websiteurl: "websiteUrl",
	desiredpay: "salaryExpectation",
	desiredsalary: "salaryExpectation",
	dateavailable: "noticePeriod",
	availabledate: "noticePeriod",
	referredby: "referredBy",
	school: "school",
	college: "school",
	degree: "degree",
	highesteducation: "degree",
	resume: "resumeFile",
	gender: "gender",
	ethnicity: "raceEthnicity",
	veteran: "veteranStatus",
	disability: "disabilityStatus",
};

const BAMBOOHR_DOM_SELECTOR = [
	"#BambooHR-ATS",
	".BambooHR-ATS-board",
	".BambooHR-ATS-Jobs-List",
	'form[action*="bamboohr.com"]',
	'[data-bi-id^="bamboo"]',
].join(", ");

function formatTenantName(tenant: string): string {
	return tenant
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function parseBambooHrUrl(url: string): { tenant: string; jobId: string } {
	try {
		const parsed = new URL(url);
		const hostMatch = parsed.hostname.match(/^([^.]+)\.bamboohr\.com$/i);
		const tenant = hostMatch?.[1]?.toLowerCase() ?? "";

		// Patterns:
		// https://acme.bamboohr.com/careers/42
		// https://acme.bamboohr.com/careers/42/apply
		// https://acme.bamboohr.com/jobs/view.php?id=42
		const segments = parsed.pathname.split("/").filter(Boolean);
		const careersIdx = segments.findIndex((s) => s.toLowerCase() === "careers");
		const pathId = careersIdx >= 0 ? (segments[careersIdx + 1] ?? "") : "";
		const queryId = parsed.searchParams.get("id") ?? "";
		const jobId = /^\d+$/.test(pathId) ? pathId : queryId;

		return { tenant, jobId };
	} catch {
		return { tenant: "", jobId: "" };
	}
}

export const bamboohrAdapter: AtsAdapter = {
	platform: "bamboohr",

	matches(url: string, doc: Document): boolean {
		if (/\.bamboohr\.com/i.test(url)) return true;
		return Boolean(doc.querySelector(BAMBOOHR_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const { tenant, jobId } = parseBambooHrUrl(url);

		const role =
			doc
				.querySelector("h2.fab-Header__title, .BambooHR-ATS-JobTitle, h1, h2")
				?.textContent?.trim() || fallback.role;

		const company =
			doc
				.querySelector(".fab-Header__companyName, .BambooHR-ATS-CompanyName")
				?.textContent?.trim() ||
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
			jobKey: jobId ? `bamboohr:${effectiveTenant ? `${effectiveTenant}/` : ""}${jobId}` : "",
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		if (field.kind === "file") {
			return resolveGenericCanonicalKey(field);
		}

		for (const candidate of [field.name, field.id]) {
			if (!candidate) continue;
			const cleaned = candidate
				.trim()
				.toLowerCase()
				.replace(/^bamboohr[_-]/, "");
			const direct = BAMBOOHR_FIELD_MAP[cleaned];
			if (direct) return direct;
		}

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},
};
