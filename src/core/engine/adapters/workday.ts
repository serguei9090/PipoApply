import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import { extractJobDescriptionBySelectors } from "./jdExtractor";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const WORKDAY_JD_SELECTORS = [
	'[data-automation-id="jobPostingDescription"]',
	'[data-automation-id="job-posting-details"]',
	'[data-automation-id="jobDescription"]',
] as const;

const WORKDAY_AUTOMATION_MAP: Record<string, CanonicalFieldKey> = {
	// Legal name
	legalnamesection_firstname: "firstName",
	firstname: "firstName",
	legalnamesection_lastname: "lastName",
	lastname: "lastName",
	fullname: "fullName",

	// Contact
	email: "email",
	emailaddress: "email",
	"phone-number": "phone",
	phonenumber: "phone",
	phone_number: "phone",
	phone: "phone",
	countryphonecode: "phoneCountryCode",
	phonecountrycode: "phoneCountryCode",
	phone_country_code: "phoneCountryCode",
	"phone-country-code": "phoneCountryCode",
	pronouns: "pronouns",
	preferredpronouns: "pronouns",

	// Address & location
	addresssection_addressline1: "streetAddress",
	addressline1: "streetAddress",
	streetaddress: "streetAddress",
	street: "streetAddress",
	addresssection_city: "city",
	city: "city",
	addresssection_countryregion: "state",
	countryregion: "state",
	addresssection_postalcode: "postalCode",
	postalcode: "postalCode",
	addresssection_country: "country",
	countrydropdown: "country",
	country: "country",
	location: "location",

	// Links
	linkedinquestion: "linkedinUrl",
	linkedin: "linkedinUrl",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	githuburl: "githubUrl",
	portfolio: "portfolioUrl",
	portfoliourl: "portfolioUrl",
	website: "websiteUrl",
	personalwebsite: "websiteUrl",
	socialnetworkaccount: "linkedinUrl",

	// Resume
	resumesection: "resumeFile",
	"file-upload-input-ref": "resumeFile",
	resumeupload: "resumeFile",
	resume: "resumeFile",

	// Work experience repeater fields
	jobtitle: "currentTitle",
	title: "currentTitle",
	companyname: "currentCompany",
	company: "currentCompany",

	// Education repeater fields
	school: "school",
	schoolname: "school",
	degree: "degree",
	fieldofstudy: "fieldOfStudy",

	// Work authorization & logistics
	workauthorization: "authorizedInUS",
	authorizedtowork: "authorizedInUS",
	sponsorship: "requiresSponsorship",
	visasponsorship: "requiresSponsorship",
	visastatus: "visaStatus",
	willingtorelocate: "willingToRelocate",
	relocation: "willingToRelocate",
	remotepreference: "remotePreference",
	availablestartdate: "noticePeriod",
	noticeperiod: "noticePeriod",
	salaryexpectation: "salaryExpectation",
	desiredsalary: "salaryExpectation",

	// EEO / Voluntary self-identification
	gender: "gender",
	genderdropdown: "gender",
	hispanicorlatino: "hispanicLatino",
	hispaniclatino: "hispanicLatino",
	ethnicitydropdown: "raceEthnicity",
	raceethnicity: "raceEthnicity",
	veteranstatus: "veteranStatus",
	disabilitystatus: "disabilityStatus",
	selfidentifieddisabilitydata: "disabilityStatus",
	sexualorientation: "sexualOrientation",
};

const WORKDAY_DOM_SELECTOR = [
	'[data-automation-id="workdayApplication"]',
	'[data-automation-id="applyFlowPage"]',
	'[data-automation-id="jobPostingHeader"]',
	'[data-automation-id="progressBar"]',
	'[data-automation-id^="legalNameSection"]',
	'[data-automation-id^="addressSection"]',
	'[data-automation-id="resumeSection"]',
	'[data-automation-id="workExperienceSection"]',
	'[data-automation-id="educationSection"]',
].join(", ");

const WORKDAY_REPEATER_PREFIX =
	/^(?:workexperience|education|language|certification|website|socialnetwork)-\d+--/i;

const WORKDAY_PROFILE_REPEATER_INDEX = /^(?:input-\d+-)?(?:workexperience|education)-(\d+)--/i;

export function resolveWorkdayRepeaterIndex(raw: string): number | null {
	const match = raw.trim().match(WORKDAY_PROFILE_REPEATER_INDEX);
	if (!match?.[1]) return null;
	const parsed = Number.parseInt(match[1], 10);
	if (!Number.isFinite(parsed) || parsed < 1) return null;
	return parsed - 1;
}

function normalizeAutomationToken(raw: string): string {
	return raw
		.trim()
		.replace(/^input-\d+-/i, "")
		.replace(WORKDAY_REPEATER_PREFIX, "")
		.toLowerCase();
}

export function resolveWorkdayAutomationId(automationId: string): CanonicalFieldKey | null {
	const cleaned = normalizeAutomationToken(automationId);
	if (!cleaned) return null;

	const direct = WORKDAY_AUTOMATION_MAP[cleaned];
	if (direct) return direct;

	// Handle section-prefixed tokens like "addressSection_city" or "education_school"
	const afterUnderscore = cleaned.split("_").pop() ?? "";
	if (afterUnderscore && WORKDAY_AUTOMATION_MAP[afterUnderscore]) {
		return WORKDAY_AUTOMATION_MAP[afterUnderscore];
	}

	// Handle Workday date sub-inputs (e.g. dateSectionMonth-input, dateSectionYear-input)
	if (/^datesection(month|day|year)-input$/i.test(cleaned)) {
		return null;
	}

	return null;
}

function formatTenantName(tenant: string): string {
	if (!tenant) return "";
	return tenant
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function parseWorkdayUrl(url: string): { tenant: string; jobId: string } {
	try {
		const parsed = new URL(url);
		const hostMatch = parsed.hostname.match(/^([^.]+)\.(?:wd\d+\.)?myworkday(?:jobs|site)\.com$/i);
		const tenant = hostMatch?.[1]?.toLowerCase() ?? "";

		const segments = parsed.pathname.split("/").filter(Boolean);
		const jobIdx = segments.findIndex(
			(seg) => seg.toLowerCase() === "job" || seg.toLowerCase() === "details",
		);

		let jobId = "";
		if (jobIdx !== -1) {
			const tail = segments.slice(jobIdx + 1).filter((seg) => !/^apply(manually)?$/i.test(seg));
			const slug = tail[tail.length - 1] ?? "";
			if (slug.includes("_")) {
				jobId = slug.split("_").pop() ?? "";
			} else {
				jobId = slug;
			}
		}

		if (!jobId) {
			jobId = parsed.searchParams.get("jobId") ?? parsed.searchParams.get("reqId") ?? "";
		}

		return { tenant, jobId };
	} catch {
		return { tenant: "", jobId: "" };
	}
}

export const workdayAdapter: AtsAdapter = {
	platform: "workday",

	matches(url: string, doc: Document): boolean {
		if (/\.myworkday(?:jobs|site)\.com/i.test(url)) return true;
		return Boolean(doc.querySelector(WORKDAY_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const { tenant, jobId: urlJobId } = parseWorkdayUrl(url);

		const domJobId =
			doc
				.querySelector(
					'[data-automation-id="requisitionId"], [data-automation-id="jobRequisitionId"]',
				)
				?.textContent?.trim() ?? "";
		const jobId = urlJobId || domJobId;

		const role =
			doc
				.querySelector(
					'[data-automation-id="jobPostingHeader"], [data-automation-id="jobTitle"], h1',
				)
				?.textContent?.trim() || fallback.role;

		const company =
			doc
				.querySelector(
					'[data-automation-id="companyName"], [data-automation-id="organizationName"]',
				)
				?.textContent?.trim() ||
			formatTenantName(tenant) ||
			fallback.company;

		const effectiveTenant =
			tenant ||
			company
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-|-$/g, "");

		const jobDescription =
			extractJobDescriptionBySelectors(doc, WORKDAY_JD_SELECTORS, { minLength: 30 }) ||
			fallback.jobDescription;

		return {
			company,
			role,
			jobKey: jobId && effectiveTenant ? `workday:${effectiveTenant}/${jobId}` : "",
			jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		const rawIdentifiers = `${field.automationId ?? ""} ${field.id} ${field.name}`;

		// Never write free-text values (such as noticePeriod) into Workday split date sub-inputs.
		if (/datesection/i.test(rawIdentifiers)) {
			return null;
		}

		for (const candidate of [field.automationId, field.id, field.name]) {
			if (!candidate) continue;
			const resolved = resolveWorkdayAutomationId(candidate);
			if (resolved) {
				if (
					resolved === "location" &&
					/(?:^|\s)(?:input-\d+-)?education-\d+--/i.test(rawIdentifiers)
				) {
					return null;
				}
				return resolved;
			}
		}

		return resolveGenericCanonicalKey(field);
	},

	resolveRepeaterIndex(field: FieldIdentity): number | null {
		for (const candidate of [field.automationId, field.id, field.name]) {
			if (!candidate) continue;
			const idx = resolveWorkdayRepeaterIndex(candidate);
			if (idx !== null) return idx;
		}
		return null;
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},

	isReactSelect(el: Element): boolean {
		const automationId = el.getAttribute("data-automation-id") ?? "";
		if (
			/dropdown|selectwidget|multiselectinputcontainer/i.test(automationId) ||
			el.getAttribute("aria-haspopup") === "listbox"
		) {
			return true;
		}
		return Boolean(el.closest('[data-automation-id="multiselectInputContainer"]'));
	},
};
