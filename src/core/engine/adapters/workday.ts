import { formatAtsJobKey, parseAtsUrl } from "../../ats";
import {
	type DeepDomScanContext,
	createDeepDomScanContext,
	getParentOrHost,
	querySelectorInRoots,
} from "../domUtils";
import {
	classifyFileField,
	formatTenantName,
	getDefaultCanonicalAliases,
	hasNonApplicantModifier,
	isReactSelectEligibleElement,
	matchesAtsPlatform,
	slugifyCompany,
	validateCanonicalKeyForField,
} from "./adapterUtils";
import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import { extractJobDescriptionBySelectors } from "./jdExtractor";
import type {
	AtsAdapter,
	CanonicalFieldKey,
	DateSegment,
	FieldIdentity,
	PageMetadata,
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
	preferredname: "preferredName",
	"preferredname--firstname": "preferredName",
	preferrednamesection_firstname: "preferredName",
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

	// Resume (resolveCanonicalKey checks isCoverLetterFileField before accepting resumeFile for file-upload-input-ref)
	resumesection: "resumeFile",
	"file-upload-input-ref": "resumeFile",
	resumeupload: "resumeFile",
	resume: "resumeFile",

	// Work experience repeater fields
	jobtitle: "currentTitle",
	title: "currentTitle",
	companyname: "currentCompany",
	company: "currentCompany",
	currentlyworkhere: "experienceCurrent",
	roledescription: "experienceDescription",
	jobdescription: "experienceDescription",
	workdescription: "experienceDescription",
	experiencelocation: "experienceLocation",
	rolelocation: "experienceLocation",

	// Education repeater fields
	school: "school",
	schoolname: "school",
	degree: "degree",
	fieldofstudy: "fieldOfStudy",
	firstyearattended: "educationStartDate",
	lastyearattended: "educationEndDate",
	gpa: "gpa",
	overallresult: "gpa",

	// Skills
	skills: "skills",
	skillsprompt: "skills",
	skillssection: "skills",
	addskills: "skills",

	// Application Step 1 & referral / previous worker
	source: "referralSource",
	candidateispreviousworker: "previouslyEmployed",
	previousworker: "previouslyEmployed",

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

const WORKDAY_PROFILE_REPEATER_INDEX =
	/^(?:input-\d+-)?(?:workexperience|education)-(\d+)(?:--|$)/i;

const WORKDAY_DATE_SEGMENT_RE = /datesection(month|day|year)-input$/i;
const WORKDAY_INLINE_DATE_SEGMENT_SUFFIX_RE = /-+datesection(?:month|day|year)-input$/i;

type WorkdayRepeaterSection = "workExperience" | "education";

function detectRepeaterSection(raw: string): WorkdayRepeaterSection | null {
	const trimmed = raw.trim();
	if (/^(?:input-\d+-)?workexperience-\d+(?:--|$)/i.test(trimmed)) {
		return "workExperience";
	}
	if (/^(?:input-\d+-)?education-\d+(?:--|$)/i.test(trimmed)) {
		return "education";
	}
	if (/^workexperiencesection$/i.test(trimmed)) {
		return "workExperience";
	}
	if (/^educationsection$/i.test(trimmed)) {
		return "education";
	}
	return null;
}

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
		.replace(WORKDAY_INLINE_DATE_SEGMENT_SUFFIX_RE, "")
		.replace(/^formfield-/i, "")
		.toLowerCase();
}

function resolveSectionScopedToken(
	token: string,
	section: WorkdayRepeaterSection,
): CanonicalFieldKey | null {
	if (section === "workExperience") {
		switch (token) {
			case "location":
				return "experienceLocation";
			case "startdate":
			case "from":
			case "fromdate":
				return "experienceStartDate";
			case "enddate":
			case "to":
			case "todate":
				return "experienceEndDate";
			case "currentlyworkhere":
			case "current":
				return "experienceCurrent";
			case "description":
			case "roledescription":
			case "summary":
				return "experienceDescription";
		}
	}

	if (section === "education") {
		switch (token) {
			case "startdate":
			case "from":
			case "fromdate":
			case "firstyearattended":
				return "educationStartDate";
			case "enddate":
			case "to":
			case "todate":
			case "lastyearattended":
			case "graduationdate":
				return "educationEndDate";
			case "gpa":
			case "overallresult":
				return "gpa";
		}
	}

	return null;
}

export function resolveWorkdayAutomationId(
	automationId: string,
	parentContext?: string,
): CanonicalFieldKey | null {
	const raw = automationId.trim();
	if (!raw) return null;

	// Guard against non-applicant prefixes (reference, emergency, referrer) and salutation prefixes (personalInfo--title)
	if (hasNonApplicantModifier(raw) || (parentContext && hasNonApplicantModifier(parentContext))) {
		return null;
	}

	const rawSection =
		detectRepeaterSection(raw) ?? (parentContext ? detectRepeaterSection(parentContext) : null);

	// Bare Workday date sub-input (e.g. dateSectionMonth-input): delegate to parentContext if available
	if (/^datesection(month|day|year)-input$/i.test(raw)) {
		if (parentContext) {
			return resolveWorkdayAutomationId(parentContext);
		}
		return null;
	}

	const cleaned = normalizeAutomationToken(raw);
	if (!cleaned) return null;

	if (rawSection) {
		const scoped = resolveSectionScopedToken(cleaned, rawSection);
		if (scoped) return scoped;
	}

	const direct = WORKDAY_AUTOMATION_MAP[cleaned];
	if (direct) return direct;

	// Handle section-prefixed tokens like "addressSection_city", "address--countryRegion",
	// "source--source", "name--preferredName", or "education_school"
	const afterDoubleDash = cleaned.includes("--") ? (cleaned.split("--").pop() ?? "") : "";
	const afterUnderscore = cleaned.includes("_") ? (cleaned.split("_").pop() ?? "") : "";
	const tailTokens = [afterDoubleDash, afterUnderscore].filter(
		(token, idx, arr) => token.length > 0 && token !== cleaned && arr.indexOf(token) === idx,
	);
	for (const tail of tailTokens) {
		if (rawSection) {
			const scopedTail = resolveSectionScopedToken(tail, rawSection);
			if (scopedTail) return scopedTail;
		}
		const mapped = WORKDAY_AUTOMATION_MAP[tail];
		if (mapped) return mapped;
	}

	return null;
}

export function resolveWorkdayDateSegment(
	field: FieldIdentity,
	element?: Element | null,
): DateSegment | null {
	const candidates = [
		field.automationId,
		field.id,
		field.name,
		element?.getAttribute("data-automation-id") ?? "",
	];

	for (const candidate of candidates) {
		if (!candidate) continue;
		const match = candidate.trim().match(WORKDAY_DATE_SEGMENT_RE);
		if (match?.[1]) {
			return match[1].toLowerCase() as DateSegment;
		}
	}

	// Year-only education attendance fields (e.g. firstYearAttended / lastYearAttended)
	for (const candidate of candidates) {
		if (!candidate) continue;
		if (/(?:first|last)yearattended/i.test(candidate)) {
			return "year";
		}
	}

	// Fallback to aria-label / placeholder on date inputs or spinbuttons
	const isDateControl =
		field.kind === "date" ||
		element?.getAttribute("role")?.toLowerCase() === "spinbutton" ||
		candidates.some((c) => Boolean(c && /datesection/i.test(c)));
	if (isDateControl) {
		const detected = new Set<DateSegment>();
		for (const hint of [field.ariaLabel, field.placeholder]) {
			const trimmed = hint.trim().toLowerCase();
			if (!trimmed) continue;
			if (/^(?:month|mm)$/.test(trimmed)) {
				detected.add("month");
			} else if (/^(?:day|dd)$/.test(trimmed)) {
				detected.add("day");
			} else if (/^(?:year|yyyy)$/.test(trimmed)) {
				detected.add("year");
			}
		}
		if (detected.size === 1) {
			const [only] = detected;
			return only ?? null;
		}
	}

	return null;
}

function collectAncestorContext(element: Element | null | undefined): {
	tokens: string[];
	section: WorkdayRepeaterSection | null;
	repeaterIndex: number | null;
} {
	const tokens: string[] = [];
	let section: WorkdayRepeaterSection | null = null;
	let repeaterIndex: number | null = null;

	if (!element) {
		return { tokens, section, repeaterIndex };
	}

	let current: Element | null = getParentOrHost(element);
	for (let depth = 0; depth < 8 && current; depth += 1) {
		const aid = current.getAttribute("data-automation-id")?.trim() ?? "";
		const id = current.getAttribute("id")?.trim() ?? "";
		const ariaLabel = current.getAttribute("aria-label")?.trim() ?? "";

		for (const attr of [aid, id]) {
			if (!attr) continue;
			tokens.push(attr);
			if (repeaterIndex === null) {
				const idx = resolveWorkdayRepeaterIndex(attr);
				if (idx !== null) repeaterIndex = idx;
			}
			if (section === null) {
				const sec = detectRepeaterSection(attr);
				if (sec) section = sec;
			}
		}
		if (ariaLabel) {
			tokens.push(ariaLabel);
		}

		if (aid === "workExperienceSection" || aid === "educationSection" || aid === "addressSection") {
			break;
		}
		current = getParentOrHost(current);
	}

	return { tokens, section, repeaterIndex };
}

export const workdayAdapter: AtsAdapter = {
	platform: "workday",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		return matchesAtsPlatform(this.platform, WORKDAY_DOM_SELECTOR, url, doc, scanContext);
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
				'[data-automation-id="requisitionId"], [data-automation-id="jobRequisitionId"]',
			)?.textContent?.trim() ?? "";
		const jobId = urlJobId || domJobId;

		const role =
			querySelectorInRoots(
				ctx.roots,
				'[data-automation-id="jobPostingHeader"], [data-automation-id="jobTitle"], h1',
			)?.textContent?.trim() || fallback.role;

		const company =
			querySelectorInRoots(
				ctx.roots,
				'[data-automation-id="companyName"], [data-automation-id="organizationName"]',
			)?.textContent?.trim() ||
			formatTenantName(tenant) ||
			fallback.company;

		const jobDescription =
			extractJobDescriptionBySelectors(doc, WORKDAY_JD_SELECTORS, {
				minLength: 30,
				scanContext: ctx,
			}) || fallback.jobDescription;

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("workday", tenant || slugifyCompany(company), jobId),
			jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity, element?: Element | null): CanonicalFieldKey | null {
		const ancestor = collectAncestorContext(element);
		if (field.kind === "file") {
			const accept = (field.accept ?? element?.getAttribute("accept") ?? "").trim();
			const fileField: FieldIdentity = accept ? { ...field, accept } : field;
			const category =
				field.fileCategory ?? classifyFileField(fileField, { ancestorTokens: ancestor.tokens });
			if (category === "cover_letter" || category === "non_document") {
				return null;
			}
		}
		const directCandidates = [field.automationId, field.id, field.name].filter(
			(candidate): candidate is string => Boolean(candidate && candidate.trim().length > 0),
		);
		const rawIdentifiers = `${field.automationId ?? ""} ${field.id} ${field.name}`;
		const isSplitDateSection = /datesection/i.test(rawIdentifiers);
		const isNumericSplitDateSubInput =
			isSplitDateSection && (field.kind === "text" || field.kind === "number");
		const isEducationRepeater =
			ancestor.section === "education" ||
			/(?:^|\s)(?:input-\d+-)?education-\d+--/i.test(rawIdentifiers);

		// 1. Prioritize repeater-prefixed candidates (e.g. workExperience-1--location, workExperience-1--startDate)
		// so they are never shadowed by bare tokens like automationId="location" or "dateSectionMonth-input".
		for (const candidate of directCandidates) {
			if (detectRepeaterSection(candidate)) {
				const resolved = resolveWorkdayAutomationId(candidate);
				if (resolved) {
					if (resolved === "noticePeriod" && isNumericSplitDateSubInput) continue;
					if (resolved === "location" && isEducationRepeater) {
						return null;
					}
					const validated = validateCanonicalKeyForField(resolved, field);
					if (validated) return validated;
				}
			}
		}

		// 2. Check all direct candidates with ancestor section context (e.g. automationId="location" inside workExperience-1)
		const sectionHint = ancestor.section
			? ancestor.section === "workExperience"
				? "workExperienceSection"
				: "educationSection"
			: undefined;
		for (const candidate of directCandidates) {
			const resolved = resolveWorkdayAutomationId(candidate, sectionHint);
			if (resolved) {
				if (resolved === "noticePeriod" && isNumericSplitDateSubInput) continue;
				if (resolved === "location" && isEducationRepeater) {
					return null;
				}
				const validated = validateCanonicalKeyForField(resolved, field);
				if (validated) return validated;
			}
		}

		// 2b. Check ancestor tokens for skills inside Workday multiselectInputContainer controls
		if (
			element &&
			(element.getAttribute("data-automation-id")?.toLowerCase() === "multiselectinputcontainer" ||
				Boolean(element.closest('[data-automation-id="multiselectInputContainer"]')))
		) {
			for (const ancestorToken of ancestor.tokens) {
				if (resolveWorkdayAutomationId(ancestorToken, sectionHint) === "skills") {
					const validated = validateCanonicalKeyForField("skills", field);
					if (validated) return validated;
				}
			}
		}

		// 3. Workday date sub-inputs (dateSectionMonth/Day/Year-input) and date controls:
		// resolve via ancestor date wrapper tokens or explicit noticePeriod / repeater labels.
		const isDateSectionControl = field.kind === "date" || isSplitDateSection;
		if (isDateSectionControl) {
			for (const ancestorToken of ancestor.tokens) {
				const rawResolved = resolveWorkdayAutomationId(ancestorToken, sectionHint);
				if (rawResolved === "noticePeriod" && isNumericSplitDateSubInput) {
					return null;
				}
				const resolved = validateCanonicalKeyForField(rawResolved, field);
				if (resolved) return resolved;
			}

			const labelText = field.normalizedLabel || field.label;
			const hasExplicitAvailableStartIdentity =
				/\bavailable\s*start\s*date\b|availablestartdate/i.test(rawIdentifiers) ||
				/\b((?:earliest|available)\s+start\s+date|availab|notice)\b/i.test(labelText);
			if (hasExplicitAvailableStartIdentity) {
				// Never write free-text values (such as noticePeriod) into Workday split numeric date sub-inputs,
				// and never fall through to workExperience/education start date patterns.
				if (isNumericSplitDateSubInput) {
					return null;
				}
				return validateCanonicalKeyForField("noticePeriod", field);
			}

			if (ancestor.section === "workExperience") {
				if (/\b(start\s*date|from)\b/i.test(labelText)) {
					return validateCanonicalKeyForField("experienceStartDate", field);
				}
				if (/\b(end\s*date|to)\b/i.test(labelText)) {
					return validateCanonicalKeyForField("experienceEndDate", field);
				}
			} else if (ancestor.section === "education") {
				if (/\b(start\s*date|from|first\s*year)\b/i.test(labelText)) {
					return validateCanonicalKeyForField("educationStartDate", field);
				}
				if (/\b(end\s*date|to|graduation|last\s*year)\b/i.test(labelText)) {
					return validateCanonicalKeyForField("educationEndDate", field);
				}
			}

			if (isSplitDateSection) {
				return null;
			}
		}

		return resolveGenericCanonicalKey(field);
	},

	resolveRepeaterIndex(field: FieldIdentity, element?: Element | null): number | null {
		for (const candidate of [field.automationId, field.id, field.name]) {
			if (!candidate) continue;
			const idx = resolveWorkdayRepeaterIndex(candidate);
			if (idx !== null) return idx;
		}
		if (element) {
			return collectAncestorContext(element).repeaterIndex;
		}
		return null;
	},

	resolveDateSegment(field: FieldIdentity, element?: Element | null): DateSegment | null {
		return resolveWorkdayDateSegment(field, element);
	},

	getCanonicalAliases: getDefaultCanonicalAliases,

	isReactSelect(el: Element): boolean {
		if (!isReactSelectEligibleElement(el)) {
			return false;
		}
		const automationId = el.getAttribute("data-automation-id") ?? "";
		if (
			/dropdown|selectwidget|multiselectinputcontainer/i.test(automationId) ||
			el.getAttribute("aria-haspopup")?.toLowerCase() === "listbox"
		) {
			return true;
		}
		return Boolean(el.closest('[data-automation-id="multiselectInputContainer"]'));
	},
};
