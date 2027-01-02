import type { AtsPlatform, DetectedField } from "../../schema";
import type { DeepDomScanContext } from "../domUtils";

export type CanonicalFieldKey =
	| "firstName"
	| "lastName"
	| "preferredName"
	| "fullName"
	| "email"
	| "phone"
	| "phoneCountryCode"
	| "pronouns"
	| "streetAddress"
	| "location"
	| "city"
	| "state"
	| "country"
	| "postalCode"
	| "linkedinUrl"
	| "githubUrl"
	| "portfolioUrl"
	| "websiteUrl"
	| "authorizedInUS"
	| "authorizedWithoutSponsorship"
	| "requiresSponsorship"
	| "visaStatus"
	| "willingToRelocate"
	| "remotePreference"
	| "noticePeriod"
	| "salaryExpectation"
	| "referralSource"
	| "underNonCompete"
	| "previouslyEmployed"
	| "referredBy"
	| "currentCompany"
	| "currentTitle"
	| "experienceLocation"
	| "experienceStartDate"
	| "experienceEndDate"
	| "experienceCurrent"
	| "experienceDescription"
	| "profileSummary"
	| "school"
	| "degree"
	| "fieldOfStudy"
	| "educationStartDate"
	| "educationEndDate"
	| "gpa"
	| "skills"
	| "gender"
	| "hispanicLatino"
	| "raceEthnicity"
	| "veteranStatus"
	| "disabilityStatus"
	| "sexualOrientation"
	| "resumeFile";

export type DateSegment = "month" | "day" | "year";

export const MAX_JOB_DESCRIPTION_CHARS = 8_000;

export interface PageMetadata {
	company: string;
	role: string;
	jobKey: string;
	jobDescription: string;
}

export type FieldIdentity = Pick<
	DetectedField,
	"name" | "id" | "label" | "normalizedLabel" | "ariaLabel" | "placeholder" | "kind"
> &
	Partial<Pick<DetectedField, "automationId" | "isOpenEnded" | "accept" | "fileCategory">>;

export interface CanonicalFieldContract {
	readonly allowedKinds: ReadonlyArray<FieldIdentity["kind"]>;
	readonly allowOpenEnded: boolean;
	readonly rejectNonApplicantModifier: boolean;
}

export const OPEN_ENDED_ELIGIBLE_FIELD_KINDS: ReadonlySet<FieldIdentity["kind"]> =
	/* @__PURE__ */ new Set<FieldIdentity["kind"]>(["textarea", "text"]);

const TEXT_ONLY_KINDS: ReadonlyArray<FieldIdentity["kind"]> = ["text"];
const EMAIL_KINDS: ReadonlyArray<FieldIdentity["kind"]> = ["email", "text"];
const PHONE_KINDS: ReadonlyArray<FieldIdentity["kind"]> = ["tel", "text", "number"];
const URL_KINDS: ReadonlyArray<FieldIdentity["kind"]> = ["url", "text"];
const BOOLEAN_CHOICE_KINDS: ReadonlyArray<FieldIdentity["kind"]> = [
	"select",
	"combobox",
	"radio",
	"checkbox",
];
const SELECTABLE_TEXT_KINDS: ReadonlyArray<FieldIdentity["kind"]> = ["text", "select", "combobox"];
const DATE_FIELD_KINDS: ReadonlyArray<FieldIdentity["kind"]> = [
	"date",
	"text",
	"number",
	"select",
	"combobox",
];
const NUMERIC_TEXT_KINDS: ReadonlyArray<FieldIdentity["kind"]> = ["text", "number"];
const SALARY_FIELD_KINDS: ReadonlyArray<FieldIdentity["kind"]> = [
	"text",
	"number",
	"select",
	"combobox",
];
const FLEXIBLE_CHOICE_KINDS: ReadonlyArray<FieldIdentity["kind"]> = [
	"text",
	"select",
	"combobox",
	"radio",
];
const DEMOGRAPHIC_TEXT_OR_CHOICE_KINDS: ReadonlyArray<FieldIdentity["kind"]> = [
	"select",
	"combobox",
	"radio",
	"checkbox",
	"text",
];

function contract(
	allowedKinds: ReadonlyArray<FieldIdentity["kind"]>,
	options?: { allowOpenEnded?: boolean; rejectNonApplicantModifier?: boolean },
): CanonicalFieldContract {
	return {
		allowedKinds,
		allowOpenEnded: options?.allowOpenEnded ?? false,
		rejectNonApplicantModifier: options?.rejectNonApplicantModifier ?? true,
	};
}

export const CANONICAL_FIELD_CONTRACTS: Readonly<
	Record<CanonicalFieldKey, CanonicalFieldContract>
> = /* @__PURE__ */ (() => ({
	firstName: contract(TEXT_ONLY_KINDS),
	lastName: contract(TEXT_ONLY_KINDS),
	preferredName: contract(TEXT_ONLY_KINDS),
	fullName: contract(TEXT_ONLY_KINDS),
	email: contract(EMAIL_KINDS),
	phone: contract(PHONE_KINDS),
	phoneCountryCode: contract(["text", "tel", "select", "combobox"]),
	pronouns: contract(FLEXIBLE_CHOICE_KINDS),
	streetAddress: contract(TEXT_ONLY_KINDS),
	location: contract(SELECTABLE_TEXT_KINDS),
	city: contract(SELECTABLE_TEXT_KINDS),
	state: contract(SELECTABLE_TEXT_KINDS),
	country: contract(SELECTABLE_TEXT_KINDS),
	postalCode: contract(NUMERIC_TEXT_KINDS),
	linkedinUrl: contract(URL_KINDS),
	githubUrl: contract(URL_KINDS),
	portfolioUrl: contract(URL_KINDS),
	websiteUrl: contract(URL_KINDS),
	authorizedInUS: contract(BOOLEAN_CHOICE_KINDS),
	authorizedWithoutSponsorship: contract(BOOLEAN_CHOICE_KINDS),
	requiresSponsorship: contract(BOOLEAN_CHOICE_KINDS),
	visaStatus: contract(FLEXIBLE_CHOICE_KINDS),
	willingToRelocate: contract(BOOLEAN_CHOICE_KINDS),
	remotePreference: contract(FLEXIBLE_CHOICE_KINDS),
	noticePeriod: contract(DATE_FIELD_KINDS),
	salaryExpectation: contract(SALARY_FIELD_KINDS),
	referralSource: contract(FLEXIBLE_CHOICE_KINDS),
	underNonCompete: contract(BOOLEAN_CHOICE_KINDS),
	previouslyEmployed: contract(BOOLEAN_CHOICE_KINDS),
	referredBy: contract(TEXT_ONLY_KINDS, { rejectNonApplicantModifier: false }),
	currentCompany: contract(["text", "combobox"]),
	currentTitle: contract(["text", "combobox"]),
	experienceLocation: contract(SELECTABLE_TEXT_KINDS),
	experienceStartDate: contract(DATE_FIELD_KINDS),
	experienceEndDate: contract(DATE_FIELD_KINDS),
	experienceCurrent: contract(BOOLEAN_CHOICE_KINDS),
	experienceDescription: contract(["textarea", "text"], { allowOpenEnded: true }),
	profileSummary: contract(["textarea", "text"], { allowOpenEnded: true }),
	school: contract(SELECTABLE_TEXT_KINDS),
	degree: contract(SELECTABLE_TEXT_KINDS),
	fieldOfStudy: contract(SELECTABLE_TEXT_KINDS),
	educationStartDate: contract(DATE_FIELD_KINDS),
	educationEndDate: contract(DATE_FIELD_KINDS),
	gpa: contract(NUMERIC_TEXT_KINDS),
	skills: contract(["text", "textarea", "combobox", "checkbox"], { allowOpenEnded: true }),
	gender: contract(DEMOGRAPHIC_TEXT_OR_CHOICE_KINDS),
	hispanicLatino: contract(BOOLEAN_CHOICE_KINDS),
	raceEthnicity: contract(BOOLEAN_CHOICE_KINDS),
	veteranStatus: contract(BOOLEAN_CHOICE_KINDS),
	disabilityStatus: contract(BOOLEAN_CHOICE_KINDS),
	sexualOrientation: contract(DEMOGRAPHIC_TEXT_OR_CHOICE_KINDS),
	resumeFile: contract(["file"]),
}))();

export interface AtsAdapter {
	readonly platform: AtsPlatform;
	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean;
	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata;
	resolveCanonicalKey(field: FieldIdentity, element?: Element | null): CanonicalFieldKey | null;
	resolveRepeaterIndex?(field: FieldIdentity, element?: Element | null): number | null;
	resolveDateSegment?(field: FieldIdentity, element?: Element | null): DateSegment | null;
	getCanonicalAliases?(key: CanonicalFieldKey): string[];
	isReactSelect?(el: Element): boolean;
}

export const CANONICAL_ALIASES: Record<CanonicalFieldKey, string[]> = {
	firstName: ["first name", "given name", "fname"],
	lastName: ["last name", "family name", "surname", "lname"],
	preferredName: ["preferred name", "preferred first name", "nickname"],
	fullName: ["full name", "your name", "name", "legal name"],
	email: ["email", "email address", "e-mail"],
	phone: ["phone", "phone number", "mobile", "telephone", "cell"],
	phoneCountryCode: ["phone country code", "country code", "dial code", "phone code"],
	pronouns: ["pronouns", "preferred pronouns", "personal pronouns"],
	streetAddress: ["street address", "address line 1", "street", "mailing address"],
	location: ["location", "current location", "city state", "address"],
	city: ["city", "town"],
	state: ["state", "province", "region"],
	country: ["country", "country of residence"],
	postalCode: ["postal code", "zip", "zip code"],
	linkedinUrl: ["linkedin", "linkedin profile", "linkedin url"],
	githubUrl: ["github", "github profile", "github url"],
	portfolioUrl: ["portfolio", "portfolio url", "personal portfolio"],
	websiteUrl: ["website", "personal website", "other website", "homepage"],
	authorizedInUS: [
		"authorized to work in the us",
		"work authorization",
		"legally authorized to work",
	],
	authorizedWithoutSponsorship: [
		"authorized to work without sponsorship",
		"legally authorized to work without sponsorship",
		"work without sponsorship",
		"authorized to work in the us without sponsorship",
	],
	requiresSponsorship: [
		"require sponsorship",
		"visa sponsorship",
		"will you now or in the future require sponsorship",
	],
	visaStatus: ["visa status", "immigration status"],
	willingToRelocate: ["willing to relocate", "open to relocation"],
	remotePreference: ["remote preference", "work preference", "work arrangement"],
	noticePeriod: ["notice period", "when can you start", "earliest start date", "availability"],
	salaryExpectation: [
		"salary expectation",
		"desired salary",
		"expected salary",
		"compensation expectations",
	],
	referralSource: [
		"how did you hear about",
		"how did you hear about us",
		"where did you hear about",
		"referral source",
	],
	underNonCompete: ["non-compete", "non compete", "noncompete", "non-compete agreement"],
	previouslyEmployed: [
		"previously been employed by",
		"previously employed",
		"former employee",
		"worked for us before",
	],
	referredBy: ["referred by", "who referred you", "employee referral", "referrer name"],
	currentCompany: ["current company", "current employer", "company", "organization"],
	currentTitle: ["current title", "current role", "job title"],
	experienceLocation: ["role location", "work location", "job location", "company location"],
	experienceStartDate: ["experience start date", "employment start date", "from date", "from"],
	experienceEndDate: ["experience end date", "employment end date", "to date", "to"],
	experienceCurrent: [
		"i currently work here",
		"currently work here",
		"current role",
		"currently employed here",
	],
	experienceDescription: [
		"role description",
		"job description",
		"responsibilities",
		"work description",
	],
	profileSummary: ["summary", "professional summary", "profile summary", "bio", "about you"],
	school: ["school", "university", "college", "institution"],
	degree: ["degree", "highest degree", "education level"],
	fieldOfStudy: ["discipline", "major", "field of study"],
	educationStartDate: [
		"education start date",
		"from year",
		"start year",
		"first year attended",
		"attendance start date",
	],
	educationEndDate: [
		"education end date",
		"graduation date",
		"graduation year",
		"expected graduation",
		"last year attended",
		"to year",
		"end year",
	],
	gpa: ["gpa", "grade point average", "overall result", "cumulative gpa"],
	skills: ["skills", "technical skills", "key skills", "core skills", "type to add skills"],
	gender: ["gender", "gender identity"],
	hispanicLatino: [
		"hispanic or latino",
		"hispanic latino",
		"are you hispanic or latino",
		"hispanic ethnicity",
	],
	raceEthnicity: ["race", "ethnicity", "race ethnicity"],
	veteranStatus: ["veteran status", "protected veteran"],
	disabilityStatus: ["disability status", "voluntary self identification of disability"],
	sexualOrientation: ["sexual orientation"],
	resumeFile: ["resume", "resume cv", "curriculum vitae", "attach resume"],
};
