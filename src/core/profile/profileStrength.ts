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

function hasText(value: string | undefined | null): boolean {
	return typeof value === "string" && value.trim().length > 0;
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

	const workAuthMissing: string[] = [];
	if (workAuthorization.authorizedInUS === null) workAuthMissing.push("US work authorization");
	if (workAuthorization.requiresSponsorship === null) workAuthMissing.push("Visa sponsorship");
	const workAuthComplete = workAuthMissing.length === 0;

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
			weight: 25,
			complete: contactComplete,
			requiredForFill: true,
			missingItems: contactMissing,
			targetSection: defaultCoreTarget,
			actionLabel: profile.onboardingCompleted ? "Edit Contact" : "Complete Setup",
		},
		{
			id: "workAuthorization",
			label: "Work Authorization",
			weight: 25,
			complete: workAuthComplete,
			requiredForFill: true,
			missingItems: workAuthMissing,
			targetSection: defaultCoreTarget,
			actionLabel: profile.onboardingCompleted ? "Confirm Auth" : "Complete Setup",
		},
		{
			id: "resume",
			label: "Resume PDF",
			weight: 20,
			complete: hasResume,
			requiredForFill: false,
			missingItems: resumeMissing,
			targetSection: "vault",
			actionLabel: "Upload Resume",
		},
		{
			id: "experienceEducation",
			label: "Experience & Education",
			weight: 15,
			complete: hasExperienceOrEducation,
			requiredForFill: false,
			missingItems: expEduMissing,
			targetSection: "profile",
			actionLabel: "Add History",
		},
		{
			id: "linksDefaults",
			label: "Links & Defaults",
			weight: 15,
			complete: hasLinksOrDefaults,
			requiredForFill: false,
			missingItems: linksDefaultsMissing,
			targetSection: "profile",
			actionLabel: "Add Links",
		},
	];

	const score = sections.reduce((sum, section) => sum + (section.complete ? section.weight : 0), 0);
	const completedCount = sections.filter((section) => section.complete).length;

	const missingCoreReasons: string[] = [];
	if (!contactComplete) {
		missingCoreReasons.push(`Missing contact info: ${contactMissing.join(", ")}`);
	}
	if (!workAuthComplete) {
		missingCoreReasons.push(`Confirm work authorization: ${workAuthMissing.join(", ")}`);
	}

	return {
		score,
		completedCount,
		totalCount: sections.length,
		canFillPage: contactComplete && workAuthComplete,
		missingCoreReasons,
		sections,
	};
}
