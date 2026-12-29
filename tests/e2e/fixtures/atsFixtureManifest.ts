import type { AtsPlatform } from "../../../src/core/schema";

export type FixtureGateStatus = "ready" | "login_wall" | "captcha_blocked" | "blocked";

export interface FixtureProfileContext {
	firstName: string;
	lastName: string;
	preferredName: string;
	fullName: string;
	email: string;
	phone: string;
	phoneCountryCode: string;
	city: string;
	state: string;
	country: string;
	postalCode: string;
	location: string;
	linkedinUrl: string;
	githubUrl: string;
	websiteUrl: string;
	currentCompany: string;
	currentTitle: string;
	profileSummary: string;
	salaryExpectation: string;
	remotePreference: string;
	resumeFileName: string;
	coverLetterFileName: string;
	coverLetterText: string;
}

export type FixtureExpectedString = string | ((ctx: FixtureProfileContext) => string);

export type FixtureDomAssertion =
	| { kind: "value"; selector: string; expected: FixtureExpectedString }
	| { kind: "checked"; selector: string }
	| { kind: "unchecked"; selector: string }
	| { kind: "disabled"; selector: string }
	| { kind: "file"; selector: string; expectedFileName: FixtureExpectedString }
	| { kind: "fileEmpty"; selector: string }
	| { kind: "text"; selector: string; expected: FixtureExpectedString }
	| { kind: "count"; selector: string; expected: number }
	| { kind: "hidden"; selector: string }
	| { kind: "ariaPressed"; selector: string; expected: "true" | "false" };

export interface FixtureDetectedFieldAssertion {
	selector: string;
	kind?: string;
	labelContains?: readonly string[];
	required?: boolean;
}

export interface FixtureOutcomeAssertion {
	selector: string;
	status: string;
}

export interface FixtureEeoOverrides {
	raceEthnicity?: string;
	gender?: string;
	veteranStatus?: string;
	disabilityStatus?: string;
}

export interface AtsFixtureManifestEntry {
	suite: string;
	fileName: string;
	syntheticInlineRoute?: boolean;
	expectedPlatform: AtsPlatform;
	expectedGateStatus: FixtureGateStatus;
	wireComboboxes?: boolean;
	wireWorkdayButtonComboboxes?: boolean;
	eeoOverrides?: FixtureEeoOverrides;
	minFieldsDetected: number;
	minFilledCount: number;
	minFillRate: number;
	expectedMissingRequired: number;
	expectedMissingFileFields?: number;
	expectedMissingFieldSelectors?: readonly string[];
	expectedMetadata?: {
		company?: string;
		role?: string;
	};
	iframeSelector?: string;
	topFrameAssertions?: readonly FixtureDomAssertion[];
	expectedHasLoginWall?: boolean;
	expectedBlockedByGate?: boolean;
	preFillAssertions?: readonly FixtureDomAssertion[];
	assertions: readonly FixtureDomAssertion[];
	expectedDetectedFields?: readonly FixtureDetectedFieldAssertion[];
	excludedSelectors?: readonly string[];
	expectedOutcomeStatuses?: readonly FixtureOutcomeAssertion[];
	expectedCompletionStatus?: string;
	expectDropzoneEvents?: boolean;
	expectFrameworkSync?: boolean;
	expectShadowDomLifecycle?: boolean;
}

export const ATS_FIXTURE_MANIFEST: readonly AtsFixtureManifestEntry[] = [
	{
		suite: "tier1-greenhouse-fixture",
		fileName: "greenhouse.html",
		expectedPlatform: "greenhouse",
		expectedGateStatus: "ready",
		wireComboboxes: true,
		minFieldsDetected: 10,
		minFilledCount: 9,
		minFillRate: 90,
		expectedMissingRequired: 0,
		expectedMetadata: {
			role: "Senior Data Analyst",
			company: "Acme Games",
		},
		assertions: [
			{ kind: "value", selector: "#first_name", expected: (c) => c.firstName },
			{ kind: "value", selector: "#last_name", expected: (c) => c.lastName },
			{ kind: "value", selector: "#email", expected: (c) => c.email },
			{ kind: "value", selector: "#phone", expected: (c) => c.phone },
			{ kind: "value", selector: "#linkedin_url", expected: (c) => c.linkedinUrl },
			{ kind: "value", selector: "#work_auth", expected: "1" },
			{ kind: "value", selector: "#why_acme", expected: "" },
			{ kind: "value", selector: "#job_application_gender", expected: "decline" },
			{ kind: "value", selector: "#react-select-country-input", expected: (c) => c.country },
			{ kind: "file", selector: "#resume", expectedFileName: (c) => c.resumeFileName },
		],
	},
	{
		suite: "tier1-greenhouse-iframe-fixture",
		fileName: "greenhouse-iframe.html",
		iframeSelector: "#grnhse_iframe",
		expectedPlatform: "greenhouse",
		expectedGateStatus: "ready",
		wireComboboxes: true,
		minFieldsDetected: 10,
		minFilledCount: 9,
		minFillRate: 90,
		expectedMissingRequired: 0,
		expectedMetadata: {
			role: "Senior Data Analyst",
			company: "Acme Games",
		},
		topFrameAssertions: [{ kind: "value", selector: "#career-search", expected: "" }],
		assertions: [
			{ kind: "value", selector: "#first_name", expected: (c) => c.firstName },
			{ kind: "value", selector: "#last_name", expected: (c) => c.lastName },
			{ kind: "value", selector: "#email", expected: (c) => c.email },
			{ kind: "value", selector: "#phone", expected: (c) => c.phone },
			{ kind: "value", selector: "#linkedin_url", expected: (c) => c.linkedinUrl },
			{ kind: "value", selector: "#work_auth", expected: "1" },
			{ kind: "value", selector: "#why_acme", expected: "" },
			{ kind: "value", selector: "#job_application_gender", expected: "decline" },
			{ kind: "value", selector: "#react-select-country-input", expected: (c) => c.country },
			{ kind: "file", selector: "#resume", expectedFileName: (c) => c.resumeFileName },
		],
	},
	{
		suite: "tier1-lever-fixture",
		fileName: "lever.html",
		expectedPlatform: "lever",
		expectedGateStatus: "ready",
		minFieldsDetected: 8,
		minFilledCount: 8,
		minFillRate: 100,
		expectedMissingRequired: 0,
		expectedMetadata: {
			role: "Product Data Analyst",
			company: "Nimbus Tech",
		},
		assertions: [
			{ kind: "value", selector: "#lever-name", expected: (c) => c.fullName },
			{ kind: "value", selector: "#lever-email", expected: (c) => c.email },
			{ kind: "value", selector: "#lever-phone", expected: (c) => c.phone },
			{ kind: "value", selector: "#lever-org", expected: (c) => c.currentCompany },
			{ kind: "value", selector: "#lever-linkedin", expected: (c) => c.linkedinUrl },
			{ kind: "value", selector: "#lever-github", expected: (c) => c.githubUrl },
			{ kind: "value", selector: "#lever-salary", expected: (c) => c.salaryExpectation },
			{ kind: "file", selector: "#resume-upload", expectedFileName: (c) => c.resumeFileName },
		],
	},
	{
		suite: "tier1-ashby-fixture",
		fileName: "ashby.html",
		expectedPlatform: "ashby",
		expectedGateStatus: "ready",
		wireComboboxes: true,
		minFieldsDetected: 7,
		minFilledCount: 7,
		minFillRate: 100,
		expectedMissingRequired: 0,
		assertions: [
			{ kind: "value", selector: "#_systemfield_name", expected: (c) => c.fullName },
			{ kind: "value", selector: "#_systemfield_email", expected: (c) => c.email },
			{ kind: "value", selector: "#_systemfield_phone", expected: (c) => c.phone },
			{
				kind: "value",
				selector: "#_systemfield_location",
				expected: (c) => `${c.city}, ${c.state}, ${c.country}`,
			},
			{
				kind: "ariaPressed",
				selector: '#sponsorship_yesno button[data-option="no"]',
				expected: "true",
			},
			{
				kind: "ariaPressed",
				selector: '#sponsorship_yesno button[data-option="yes"]',
				expected: "false",
			},
			{ kind: "value", selector: "#ashby-remote-combo", expected: (c) => c.remotePreference },
			{
				kind: "text",
				selector: '#ashby-remote-listbox [role="option"][aria-selected="true"]',
				expected: (c) => c.remotePreference,
			},
			{
				kind: "file",
				selector: "#_systemfield_resume",
				expectedFileName: (c) => c.resumeFileName,
			},
		],
	},
	{
		suite: "tier1-workday-fixture",
		fileName: "workday.html",
		expectedPlatform: "workday",
		expectedGateStatus: "ready",
		wireWorkdayButtonComboboxes: true,
		minFieldsDetected: 8,
		minFilledCount: 8,
		minFillRate: 100,
		expectedMissingRequired: 0,
		assertions: [
			{ kind: "value", selector: "#legalNameSection_firstName", expected: (c) => c.firstName },
			{ kind: "value", selector: "#legalNameSection_lastName", expected: (c) => c.lastName },
			{ kind: "value", selector: "#email", expected: (c) => c.email },
			{ kind: "value", selector: "#phone-number", expected: (c) => c.phone },
			{ kind: "value", selector: "#addressSection_city", expected: (c) => c.city },
			{ kind: "text", selector: "#addressSection_countryRegion", expected: "Massachusetts" },
			{ kind: "value", selector: "#addressSection_postalCode", expected: (c) => c.postalCode },
			{ kind: "text", selector: "#countryDropdown", expected: "United States of America" },
		],
	},
	{
		suite: "tier1-mygreenhouse-fixture",
		fileName: "mygreenhouse.html",
		expectedPlatform: "greenhouse",
		expectedGateStatus: "ready",
		wireComboboxes: true,
		minFieldsDetected: 23,
		minFilledCount: 15,
		minFillRate: 65,
		expectedMissingRequired: 2,
		expectedMissingFileFields: 0,
		expectedMissingFieldSelectors: ["#react-select-location-input", "#consent_required"],
		expectedMetadata: {
			role: "Data and Analytics Analyst",
			company: "Example Analytics Corp",
		},
		assertions: [
			{ kind: "value", selector: "#first_name", expected: (c) => c.firstName },
			{ kind: "value", selector: "#last_name", expected: (c) => c.lastName },
			{ kind: "value", selector: "#preferred_first_name", expected: (c) => c.preferredName },
			{ kind: "disabled", selector: "#email" },
			{ kind: "value", selector: "#email", expected: "candidate@example.com" },
			{ kind: "value", selector: "#react-select-phone-country-input", expected: (c) => c.country },
			{ kind: "value", selector: "#phone", expected: (c) => c.phone },
			// Boston, MA profile must not silently select Miami/Austin/New York
			{ kind: "value", selector: "#react-select-location-input", expected: "" },
			{ kind: "file", selector: "#resume", expectedFileName: (c) => c.resumeFileName },
			{
				kind: "file",
				selector: "#cover_letter",
				expectedFileName: (c) => c.coverLetterFileName,
			},
			{ kind: "value", selector: "#linkedin_url", expected: (c) => c.linkedinUrl },
			{ kind: "value", selector: "#website_url", expected: (c) => c.websiteUrl },
			{ kind: "value", selector: "#salary_expectation", expected: (c) => c.salaryExpectation },
			{
				kind: "value",
				selector: "#current_location_text",
				expected: (c) => `${c.city}, ${c.state}, ${c.country}`,
			},
			{ kind: "value", selector: "#react-select-auth-input", expected: "Yes" },
			{ kind: "value", selector: "#react-select-sponsorship-input", expected: "No" },
			{ kind: "value", selector: "#react-select-accommodation-input", expected: "" },
			{ kind: "value", selector: "#accommodation_details", expected: "" },
			{ kind: "unchecked", selector: "#lang_spanish" },
			{ kind: "unchecked", selector: "#lang_mandarin" },
			{ kind: "unchecked", selector: "#lang_french" },
			{ kind: "unchecked", selector: "#lang_other" },
			{ kind: "unchecked", selector: "#consent_required" },
			{ kind: "disabled", selector: "#consent_future" },
			{ kind: "unchecked", selector: "#consent_future" },
			{
				kind: "value",
				selector: "#react-select-gender-input",
				expected: "Decline To Self Identify",
			},
			{
				kind: "value",
				selector: "#react-select-veteran-input",
				expected: "I am not a protected veteran",
			},
		],
		expectedDetectedFields: [
			{
				selector: "#lang_spanish",
				kind: "checkbox",
				labelContains: ["Languages spoken", "Spanish"],
				required: false,
			},
			{
				selector: "#lang_mandarin",
				kind: "checkbox",
				labelContains: ["Languages spoken", "Mandarin"],
				required: false,
			},
			{
				selector: "#lang_french",
				kind: "checkbox",
				labelContains: ["Languages spoken", "French"],
				required: false,
			},
			{
				selector: "#lang_other",
				kind: "checkbox",
				labelContains: ["Languages spoken", "Other"],
				required: false,
			},
			{
				selector: "#consent_required",
				kind: "checkbox",
				required: true,
			},
		],
		excludedSelectors: ["#consent_future"],
		expectedOutcomeStatuses: [{ selector: "#react-select-location-input", status: "needs_manual" }],
	},
	{
		suite: "tier1-workable-fixture",
		fileName: "workable.html",
		expectedPlatform: "workable",
		expectedGateStatus: "ready",
		minFieldsDetected: 13,
		minFilledCount: 10,
		minFillRate: 76,
		expectedMissingRequired: 2,
		expectedMissingFileFields: 0,
		expectedMissingFieldSelectors: [
			"#custom_certifications",
			"body > main > form > section:nth-of-type(3) > fieldset:nth-of-type(2) > label:nth-of-type(1) > input",
		],
		expectedMetadata: {
			role: "Data Analyst",
			company: "Example Org",
		},
		assertions: [
			{ kind: "value", selector: "#firstname", expected: (c) => c.firstName },
			{ kind: "value", selector: "#lastname", expected: (c) => c.lastName },
			{ kind: "value", selector: "#email", expected: (c) => c.email },
			{ kind: "value", selector: "#headline", expected: (c) => c.currentTitle },
			{ kind: "value", selector: "#phone_country_code", expected: (c) => c.phoneCountryCode },
			{ kind: "value", selector: "#phone", expected: (c) => c.phone },
			{
				kind: "value",
				selector: "#address",
				expected: (c) => `${c.city}, ${c.state}, ${c.country}`,
			},
			{ kind: "value", selector: "#summary", expected: (c) => c.profileSummary },
			{ kind: "file", selector: "#resume", expectedFileName: (c) => c.resumeFileName },
			{ kind: "value", selector: "#cover_letter", expected: (c) => c.coverLetterText },
			{ kind: "checked", selector: 'input[name="work_authorized"][value="YES"]' },
			{ kind: "unchecked", selector: 'input[name="acknowledge_statements"][value="YES"]' },
		],
	},
	{
		suite: "tier1-bamboohr-fixture",
		fileName: "bamboohr.html",
		expectedPlatform: "bamboohr",
		expectedGateStatus: "ready",
		minFieldsDetected: 8,
		minFilledCount: 8,
		minFillRate: 80,
		expectedMissingRequired: 0,
		expectedMetadata: {
			role: "Analytics Engineer",
			company: "Cedar Grove Labs",
		},
		assertions: [
			{ kind: "value", selector: "#bamboohr_firstName", expected: (c) => c.firstName },
			{ kind: "value", selector: "#bamboohr_lastName", expected: (c) => c.lastName },
			{ kind: "value", selector: "#bamboohr_email", expected: (c) => c.email },
			{ kind: "value", selector: "#bamboohr_phoneNumber", expected: (c) => c.phone },
			{ kind: "value", selector: "#bamboohr_city", expected: (c) => c.city },
			{ kind: "value", selector: "#bamboohr_province", expected: (c) => c.state },
			{ kind: "value", selector: "#bamboohr_zipCode", expected: (c) => c.postalCode },
			{ kind: "value", selector: "#bamboohr_linkedinUrl", expected: (c) => c.linkedinUrl },
			{ kind: "value", selector: "#bamboohr_desiredPay", expected: (c) => c.salaryExpectation },
			{ kind: "file", selector: "#bamboohr_resume", expectedFileName: (c) => c.resumeFileName },
		],
	},
	{
		suite: "tier1-icims-fixture",
		fileName: "icims.html",
		iframeSelector: "#icims_content_iframe",
		expectedPlatform: "icims",
		expectedGateStatus: "ready",
		minFieldsDetected: 8,
		minFilledCount: 8,
		minFillRate: 80,
		expectedMissingRequired: 0,
		expectedMetadata: {
			role: "Business Intelligence Analyst",
			company: "Northstar Logistics",
		},
		assertions: [
			{ kind: "value", selector: "#rcf100_firstName", expected: (c) => c.firstName },
			{ kind: "value", selector: "#rcf101_lastName", expected: (c) => c.lastName },
			{ kind: "value", selector: "#icims_emailAddress", expected: (c) => c.email },
			{ kind: "value", selector: "#icims_phoneNumber", expected: (c) => c.phone },
			{ kind: "value", selector: "#icims_city", expected: (c) => c.city },
			{ kind: "value", selector: "#icims_state", expected: (c) => c.state },
			{ kind: "value", selector: "#icims_zip", expected: (c) => c.postalCode },
			{ kind: "value", selector: "#icims_linkedinUrl", expected: (c) => c.linkedinUrl },
			{
				kind: "file",
				selector: "#icims_resumeUpload",
				expectedFileName: (c) => c.resumeFileName,
			},
		],
	},
	{
		suite: "tier1-rippling-fixture",
		fileName: "rippling.html",
		expectedPlatform: "rippling",
		expectedGateStatus: "ready",
		wireComboboxes: true,
		minFieldsDetected: 8,
		minFilledCount: 8,
		minFillRate: 80,
		expectedMissingRequired: 0,
		expectedMetadata: {
			role: "Data Platform Analyst",
			company: "Harborview Systems",
		},
		assertions: [
			{ kind: "value", selector: "#first_name", expected: (c) => c.firstName },
			{ kind: "value", selector: "#last_name", expected: (c) => c.lastName },
			{ kind: "value", selector: "#email", expected: (c) => c.email },
			{ kind: "value", selector: "#phone_number", expected: (c) => c.phone },
			{ kind: "value", selector: "#linkedin_url", expected: (c) => c.linkedinUrl },
			{ kind: "value", selector: "#work_authorization", expected: "yes" },
			{ kind: "value", selector: "#react-select-country-input", expected: (c) => c.country },
			{ kind: "file", selector: "#resume", expectedFileName: (c) => c.resumeFileName },
		],
	},
	{
		suite: "tier1-smartrecruiters-fixture",
		fileName: "smartrecruiters.html",
		expectedPlatform: "smartrecruiters",
		expectedGateStatus: "ready",
		minFieldsDetected: 8,
		minFilledCount: 8,
		minFillRate: 80,
		expectedMissingRequired: 0,
		expectedMetadata: {
			role: "Senior BI Developer",
			company: "Summit Retail Group",
		},
		expectedDetectedFields: [
			{
				selector: "#sr-application-form >>> #spl-first-name >>> #input-first-name",
				kind: "text",
				labelContains: ["First Name"],
				required: true,
			},
			{
				selector: "#sr-application-form >>> #spl-email >>> #input-email",
				kind: "email",
				labelContains: ["Email"],
				required: true,
			},
		],
		assertions: [
			{
				kind: "value",
				selector: "oc-application-form >> #spl-first-name >> #input-first-name",
				expected: (c) => c.firstName,
			},
			{
				kind: "value",
				selector: "oc-application-form >> #spl-last-name >> #input-last-name",
				expected: (c) => c.lastName,
			},
			{
				kind: "value",
				selector: "oc-application-form >> #spl-email >> #input-email",
				expected: (c) => c.email,
			},
			{
				kind: "value",
				selector: "oc-application-form >> #spl-phone-number >> #input-phone-number",
				expected: (c) => c.phone,
			},
			{
				kind: "value",
				selector: "oc-application-form >> #spl-location >> #input-location",
				expected: (c) => `${c.city}, ${c.state}, ${c.country}`,
			},
			{
				kind: "value",
				selector: "oc-application-form >> #spl-linkedinUrl >> #input-linkedinUrl",
				expected: (c) => c.linkedinUrl,
			},
			{
				kind: "value",
				selector: "oc-application-form >> #spl-company >> #input-company",
				expected: (c) => c.currentCompany,
			},
			{
				kind: "value",
				selector: "oc-application-form >> #spl-title >> #input-title",
				expected: (c) => c.currentTitle,
			},
			{
				kind: "file",
				selector: "oc-application-form >> #resume-upload",
				expectedFileName: (c) => c.resumeFileName,
			},
		],
	},
	{
		suite: "tier1-taleo-fixture",
		fileName: "taleo.html",
		expectedPlatform: "taleo",
		expectedGateStatus: "ready",
		minFieldsDetected: 8,
		minFilledCount: 8,
		minFillRate: 80,
		expectedMissingRequired: 0,
		expectedMetadata: {
			role: "Operations Data Analyst",
			company: "Meridian Health Systems",
		},
		assertions: [
			{
				kind: "value",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_FirstName",
				expected: (c) => c.firstName,
			},
			{
				kind: "value",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_LastName",
				expected: (c) => c.lastName,
			},
			{
				kind: "value",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_EmailAddress",
				expected: (c) => c.email,
			},
			{
				kind: "value",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_MobilePhone",
				expected: (c) => c.phone,
			},
			{
				kind: "value",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_City",
				expected: (c) => c.city,
			},
			{
				kind: "value",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_ZipCode",
				expected: (c) => c.postalCode,
			},
			{
				kind: "value",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_CurrentEmployer",
				expected: (c) => c.currentCompany,
			},
			{
				kind: "value",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_CurrentJobTitle",
				expected: (c) => c.currentTitle,
			},
			{
				kind: "file",
				selector: "#et-ef-content-ftf-gp-j_id1-candidate_Resume",
				expectedFileName: (c) => c.resumeFileName,
			},
		],
	},
	{
		suite: "tier1-workday-login-wall",
		fileName: "workday-login.html",
		syntheticInlineRoute: true,
		expectedPlatform: "workday",
		expectedGateStatus: "login_wall",
		minFieldsDetected: 3,
		minFilledCount: 0,
		minFillRate: 0,
		expectedMissingRequired: 3,
		expectedHasLoginWall: true,
		expectedBlockedByGate: true,
		preFillAssertions: [{ kind: "count", selector: 'input[type="password"]', expected: 2 }],
		assertions: [],
	},
	{
		suite: "tier1-eeo-workauth",
		fileName: "eeo-workauth.html",
		syntheticInlineRoute: true,
		expectedPlatform: "custom",
		expectedGateStatus: "ready",
		eeoOverrides: {
			raceEthnicity: "White",
			gender: "Male",
			veteranStatus: "No",
			disabilityStatus: "Decline to self-identify",
		},
		minFieldsDetected: 5,
		minFilledCount: 5,
		minFillRate: 100,
		expectedMissingRequired: 0,
		assertions: [
			{ kind: "value", selector: "#combined_work_auth", expected: "yes" },
			{ kind: "value", selector: "#race_ethnicity", expected: "white" },
			{ kind: "value", selector: "#gender_select", expected: "man" },
			{ kind: "value", selector: "#veteran_select", expected: "no" },
			{ kind: "value", selector: "#disability_select", expected: "decline" },
		],
	},
	{
		suite: "tier1-dropzone-uploads",
		fileName: "dropzone-uploads.html",
		expectedPlatform: "workday",
		expectedGateStatus: "ready",
		minFieldsDetected: 5,
		minFilledCount: 5,
		minFillRate: 100,
		expectedMissingRequired: 0,
		expectDropzoneEvents: true,
		assertions: [
			{ kind: "value", selector: "#first_name", expected: (c) => c.firstName },
			{
				kind: "file",
				selector: "#applicant_resume_upload",
				expectedFileName: (c) => c.resumeFileName,
			},
			{
				kind: "file",
				selector: "#applicant_cover_letter_file",
				expectedFileName: (c) => c.coverLetterFileName,
			},
			{
				kind: "file",
				selector: "#wd_cover_letter",
				expectedFileName: (c) => c.coverLetterFileName,
			},
			{
				kind: "file",
				selector: '#remount_resume_input[data-remounted="true"]',
				expectedFileName: (c) => c.resumeFileName,
			},
			{ kind: "fileEmpty", selector: "#disabled_fieldset_resume" },
			{ kind: "fileEmpty", selector: "#inactive_step_resume" },
		],
	},
	{
		suite: "tier1-framework-sync-fixture",
		fileName: "framework-sync.html",
		expectedPlatform: "custom",
		expectedGateStatus: "ready",
		minFieldsDetected: 12,
		minFilledCount: 12,
		minFillRate: 100,
		expectedMissingRequired: 0,
		expectFrameworkSync: true,
		assertions: [
			{ kind: "value", selector: "#react-first-name", expected: (c) => c.firstName },
			{ kind: "value", selector: "#react-last-name", expected: (c) => c.lastName },
			{ kind: "value", selector: "#react-work-auth", expected: "Yes" },
			{ kind: "checked", selector: "#react-authorized-cb" },
			{ kind: "checked", selector: 'input[name="react_sponsorship"][value="No"]' },
			{ kind: "hidden", selector: "#react-first-name-err" },
			{ kind: "hidden", selector: "#react-last-name-err" },
			{ kind: "hidden", selector: "#react-work-auth-err" },
			{ kind: "value", selector: "#vue-email", expected: (c) => c.email },
			{ kind: "value", selector: "#vue-linkedin", expected: (c) => c.linkedinUrl },
			{ kind: "hidden", selector: "#vue-email-err" },
			{
				kind: "value",
				selector: "#shadow-contact-host >> #shadow-phone",
				expected: (c) => c.phone,
			},
			{
				kind: "value",
				selector: "#shadow-contact-host >> #shadow-city",
				expected: (c) => c.city,
			},
			{
				kind: "value",
				selector: "#composite-country-input",
				expected: "United States of America",
			},
			{
				kind: "value",
				selector: "#strict-composite-location-input",
				expected: "Boston, MA",
			},
			{ kind: "text", selector: "#portal-state-btn", expected: "Massachusetts" },
		],
	},
	{
		suite: "tier1-shadow-dom-fixture",
		fileName: "shadow-dom.html",
		expectedPlatform: "custom",
		expectedGateStatus: "ready",
		minFieldsDetected: 5,
		minFilledCount: 5,
		minFillRate: 80,
		expectedMissingRequired: 0,
		expectShadowDomLifecycle: true,
		expectedDetectedFields: [
			{
				selector: "#shadow-app >>> #first-name-host >>> #shadow-first-name",
				kind: "text",
				required: true,
			},
			{
				selector: "#shadow-app >>> #email-host >>> #shadow-email",
				kind: "email",
				required: true,
			},
			{
				selector: "#shadow-auth-host >>> #shadow-auth-cb",
				kind: "checkbox",
				labelContains: ["Work Authorization"],
			},
			{
				selector: "#shadow-app >>> #shadow-work-mode",
				kind: "radio",
				required: true,
			},
		],
		assertions: [
			{
				kind: "value",
				selector: "#shadow-app >> #first-name-host >> #shadow-first-name",
				expected: (c) => c.firstName,
			},
			{
				kind: "value",
				selector: "#shadow-app >> #email-host >> #shadow-email",
				expected: (c) => c.email,
			},
			{
				kind: "checked",
				selector: "#shadow-auth-host >> #shadow-auth-cb",
			},
			{
				kind: "text",
				selector: "#shadow-country-host >> #country-inner-host >> #shadow-country-btn",
				expected: "United States",
			},
			{
				kind: "value",
				selector: "#shadow-state-host >> #shadow-state-input",
				expected: "Massachusetts",
			},
		],
	},
	{
		suite: "tier1-multi-checkbox-fixture",
		fileName: "multi-checkbox.html",
		expectedPlatform: "custom",
		expectedGateStatus: "ready",
		eeoOverrides: {
			gender: "Male",
			raceEthnicity: "Black",
		},
		minFieldsDetected: 16,
		minFilledCount: 9,
		minFillRate: 55,
		expectedMissingRequired: 0,
		expectedCompletionStatus: "complete",
		assertions: [
			{ kind: "value", selector: "#first_name", expected: (c) => c.firstName },
			{ kind: "value", selector: "#last_name", expected: (c) => c.lastName },
			{ kind: "value", selector: "#email", expected: (c) => c.email },
			{ kind: "checked", selector: "#skill_sql" },
			{ kind: "checked", selector: "#skill_python" },
			{ kind: "checked", selector: "#skill_dbt" },
			{ kind: "unchecked", selector: "#skill_java" },
			{ kind: "unchecked", selector: "#skill_rust" },
			{ kind: "checked", selector: "#aria_skill_snowflake" },
			{ kind: "unchecked", selector: "#aria_skill_go" },
			{ kind: "checked", selector: "#gender_man" },
			{ kind: "unchecked", selector: "#gender_woman" },
			{ kind: "unchecked", selector: "#gender_decline" },
			{ kind: "checked", selector: "#race_african_american" },
			{ kind: "unchecked", selector: "#race_white" },
			{ kind: "unchecked", selector: "#race_decline" },
		],
		expectedOutcomeStatuses: [
			{ selector: "#skill_sql", status: "filled" },
			{ selector: "#skill_python", status: "filled" },
			{ selector: "#skill_dbt", status: "filled" },
			{ selector: "#skill_java", status: "skipped" },
			{ selector: "#skill_rust", status: "skipped" },
			{ selector: "#aria_skill_snowflake", status: "filled" },
			{ selector: "#aria_skill_go", status: "skipped" },
			{ selector: "#gender_man", status: "filled" },
			{ selector: "#gender_woman", status: "skipped" },
			{ selector: "#gender_decline", status: "skipped" },
			{ selector: "#race_african_american", status: "filled" },
			{ selector: "#race_white", status: "skipped" },
			{ selector: "#race_decline", status: "skipped" },
		],
	},
];
