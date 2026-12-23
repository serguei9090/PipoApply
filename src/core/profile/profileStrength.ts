import type { CandidateProfile } from "../schema";
import { SUPPORTED_RESUME_FORMATS_TEXT } from "../ui";

export type ProfileStrengthSectionId =
	| "contact"
	| "resume"
	| "workAuthorization"
	| "experienceEducation"
	| "linksDefaults";

export type ProfileStrengthTargetSection = "onboarding" | "profile" | "vault";

export interface ProfileStrengthSection {
	id: ProfileStrengthSectionId;
	label: string;
	weight: number;
	applicable: boolean;
	complete: boolean;
	requiredForFill: boolean;
	missingItems: string[];
	targetSection: ProfileStrengthTargetSection;
	actionLabel: string;
}

export interface ProfileStrengthResult {
	score: number;
	completedCount: number;
	totalCount: number;
	canFillPage: boolean;
	missingCoreReasons: string[];
	sections: ProfileStrengthSection[];
}

const US_COUNTRY_NAMES = new Set(["us", "usa", "united states", "united states of america"]);

function hasText(value: string | undefined | null): boolean {
	return typeof value === "string" && value.trim().length > 0;
}

export function isUsCountry(country: string | null | undefined): boolean {
	if (!hasText(country)) return false;
	const normalized = (country as string)
		.trim()
		.toLowerCase()
		.replace(/\./g, "")
		.replace(/\s+/g, " ");
	return US_COUNTRY_NAMES.has(normalized);
}

export function isNonUsCountry(country: string | null | undefined): boolean {
	return hasText(country) && !isUsCountry(country);
}

export function calculateProfileStrength(profile: CandidateProfile): ProfileStrengthResult {
	const { personal, workAuthorization, applicationDefaults, experience, education, variants } =
		profile;

	const hasName =
		(hasText(personal.firstName) && hasText(personal.lastName)) || hasText(personal.fullName);
	const hasEmail = hasText(personal.email);
	const hasCountry = hasText(personal.country);

	const contactMissing: string[] = [];
	if (!hasName) contactMissing.push("Name");
	if (!hasEmail) contactMissing.push("Email");
	if (!hasCountry) contactMissing.push("Country");
	const contactComplete = contactMissing.length === 0;

	const workAuthRequired = !hasCountry || isUsCountry(personal.country);
	const hasExplicitUsWorkAuth =
		workAuthorization.authorizedInUS !== null || workAuthorization.requiresSponsorship !== null;
	const workAuthApplicable = !isNonUsCountry(personal.country) || hasExplicitUsWorkAuth;
	const workAuthMissing: string[] = [];
	if (workAuthApplicable) {
		if (workAuthorization.authorizedInUS === null) workAuthMissing.push("US work authorization");
		if (workAuthorization.requiresSponsorship === null) workAuthMissing.push("Visa sponsorship");
	}
	const workAuthComplete = workAuthApplicable && workAuthMissing.length === 0;

	const hasResume = variants.length > 0;
	const resumeMissing = hasResume ? [] : [`Upload a ${SUPPORTED_RESUME_FORMATS_TEXT} resume`];

	const hasExperienceOrEducation = experience.length > 0 || education.length > 0;
	const expEduMissing = hasExperienceOrEducation
		? []
		: ["Add at least one experience or education entry"];

	const hasLinksOrDefaults =
		hasText(personal.linkedinUrl) ||
		hasText(personal.githubUrl) ||
		hasText(personal.portfolioUrl) ||
		hasText(personal.websiteUrl) ||
		hasText(applicationDefaults.referralSource) ||
		hasText(workAuthorization.noticePeriod) ||
		hasText(applicationDefaults.salaryExpectation) ||
		hasText(workAuthorization.salaryExpectation);
	const linksDefaultsMissing = hasLinksOrDefaults
		? []
		: ["Add a profile link (LinkedIn/GitHub) or application defaults"];

	const defaultCoreTarget: ProfileStrengthTargetSection = profile.onboardingCompleted
		? "profile"
		: "onboarding";

	const sections: ProfileStrengthSection[] = [
		{
			id: "contact",
			label: "Contact Info",
			weight: workAuthApplicable ? 25 : 35,
			applicable: true,
			complete: contactComplete,
			requiredForFill: true,
			missingItems: contactMissing,
			targetSection: defaultCoreTarget,
			actionLabel: profile.onboardingCompleted ? "Edit Contact" : "Complete Setup",
		},
		{
			id: "workAuthorization",
			label: "Work Authorization",
			weight: workAuthApplicable ? 25 : 0,
			applicable: workAuthApplicable,
			complete: workAuthComplete,
			requiredForFill: workAuthRequired,
			missingItems: workAuthMissing,
			targetSection: defaultCoreTarget,
			actionLabel: profile.onboardingCompleted ? "Confirm Auth" : "Complete Setup",
		},
		{
			id: "resume",
			label: "Resume",
			weight: workAuthApplicable ? 20 : 25,
			applicable: true,
			complete: hasResume,
			requiredForFill: false,
			missingItems: resumeMissing,
			targetSection: "vault",
			actionLabel: "Upload Resume",
		},
		{
			id: "experienceEducation",
			label: "Experience & Education",
			weight: workAuthApplicable ? 15 : 20,
			applicable: true,
			complete: hasExperienceOrEducation,
			requiredForFill: false,
			missingItems: expEduMissing,
			targetSection: "profile",
			actionLabel: "Add History",
		},
		{
			id: "linksDefaults",
			label: "Links & Defaults",
			weight: workAuthApplicable ? 15 : 20,
			applicable: true,
			complete: hasLinksOrDefaults,
			requiredForFill: false,
			missingItems: linksDefaultsMissing,
			targetSection: "profile",
			actionLabel: "Add Links",
		},
	];

	const applicableSections = sections.filter((section) => section.applicable);
	const score = applicableSections.reduce(
		(sum, section) => sum + (section.complete ? section.weight : 0),
		0,
	);
	const completedCount = applicableSections.filter((section) => section.complete).length;

	const missingCoreReasons: string[] = [];
	if (!contactComplete) {
		missingCoreReasons.push(`Missing contact info: ${contactMissing.join(", ")}`);
	}
	if (workAuthRequired && !workAuthComplete) {
		missingCoreReasons.push(`Confirm work authorization: ${workAuthMissing.join(", ")}`);
	}

	return {
		score,
		completedCount,
		totalCount: applicableSections.length,
		canFillPage: contactComplete && (!workAuthRequired || workAuthComplete),
		missingCoreReasons,
		sections,
	};
}
