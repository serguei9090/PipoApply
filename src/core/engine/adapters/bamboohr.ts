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

const BAMBOOHR_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	preferredname: "preferredName",
	phonenumber: "phone",
	address: "location",
	streetaddress: "location",
	province: "state",
	zip: "postalCode",
	zipcode: "postalCode",
	postalcode: "postalCode",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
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

		return {
			company,
			role,
			jobKey: buildPlatformJobKey("bamboohr", tenant || slugifyCompany(company), jobId),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, BAMBOOHR_FIELD_MAP, {
			normalizeCandidate: (candidate) =>
				candidate
					.trim()
					.toLowerCase()
					.replace(/^bamboohr[_-]/, ""),
		});
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};
