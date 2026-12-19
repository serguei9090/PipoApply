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
	Partial<Pick<DetectedField, "automationId">>;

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
