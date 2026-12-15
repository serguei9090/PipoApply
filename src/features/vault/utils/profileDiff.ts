import type {
	CandidateProfile,
	EducationEntry,
	ExperienceEntry,
	PersonalInfo,
} from "../../../core/schema";

export type PersonalFieldKey = keyof PersonalInfo;

export interface ProfilePatch {
	personal?: Partial<PersonalInfo>;
	experience?: ExperienceEntry[];
	education?: EducationEntry[];
}

export interface PersonalFieldDiff {
	key: PersonalFieldKey;
	label: string;
	currentValue: string;
	incomingValue: string;
	kind: "added" | "changed";
}

export interface SectionDiffSummary {
	currentCount: number;
	incomingCount: number;
	currentPreview: string[];
	incomingPreview: string[];
	hasChanges: boolean;
}

export interface ProfileDiffResult {
	isPopulatedProfile: boolean;
	personalDiffs: PersonalFieldDiff[];
	experienceDiff: SectionDiffSummary;
	educationDiff: SectionDiffSummary;
	hasChanges: boolean;
}

export interface ProfileDiffSelection {
	personalKeys: PersonalFieldKey[];
	replaceExperience: boolean;
	replaceEducation: boolean;
}

const PERSONAL_FIELD_META: ReadonlyArray<{ key: PersonalFieldKey; label: string }> = [
	{ key: "fullName", label: "Full Name" },
	{ key: "firstName", label: "First Name" },
	{ key: "lastName", label: "Last Name" },
	{ key: "preferredName", label: "Preferred Name" },
	{ key: "email", label: "Email" },
	{ key: "phone", label: "Phone" },
	{ key: "location", label: "Location" },
	{ key: "city", label: "City" },
	{ key: "state", label: "State" },
	{ key: "country", label: "Country" },
	{ key: "postalCode", label: "Postal Code" },
	{ key: "linkedinUrl", label: "LinkedIn URL" },
	{ key: "githubUrl", label: "GitHub URL" },
	{ key: "portfolioUrl", label: "Portfolio URL" },
	{ key: "websiteUrl", label: "Website URL" },
];

export function hasPopulatedProfile(profile: CandidateProfile): boolean {
	if (profile.experience.length > 0 || profile.education.length > 0) {
		return true;
	}
	return PERSONAL_FIELD_META.some(({ key }) => {
		if (key === "country") return false;
		return profile.personal[key].trim().length > 0;
	});
}

function normalizeExperienceSignature(entries: ExperienceEntry[]): string {
	return entries
		.map((e) =>
			[
				e.company.trim().toLowerCase(),
				e.title.trim().toLowerCase(),
				e.startDate.trim().toLowerCase(),
				e.endDate.trim().toLowerCase(),
				e.location.trim().toLowerCase(),
			].join("|"),
		)
		.join("\n");
}

function normalizeEducationSignature(entries: EducationEntry[]): string {
	return entries
		.map((e) =>
			[
				e.school.trim().toLowerCase(),
				e.degree.trim().toLowerCase(),
				e.fieldOfStudy.trim().toLowerCase(),
				e.startDate.trim().toLowerCase(),
				e.endDate.trim().toLowerCase(),
			].join("|"),
		)
		.join("\n");
}

function formatExperiencePreview(entry: ExperienceEntry): string {
	const role = [entry.title.trim(), entry.company.trim()].filter(Boolean).join(" @ ");
	const dates = [entry.startDate.trim(), entry.endDate.trim()].filter(Boolean).join(" - ");
	return dates ? `${role} (${dates})` : role || "Untitled role";
}

function formatEducationPreview(entry: EducationEntry): string {
	const degree = [entry.degree.trim(), entry.fieldOfStudy.trim()].filter(Boolean).join(" in ");
	const school = entry.school.trim();
	if (degree && school) return `${degree} — ${school}`;
	return school || degree || "Untitled education";
}

export function computeProfileDiff(
	currentProfile: CandidateProfile,
	incomingPatch: ProfilePatch,
): ProfileDiffResult {
	const isPopulatedProfile = hasPopulatedProfile(currentProfile);
	const personalDiffs: PersonalFieldDiff[] = [];

	if (incomingPatch.personal) {
		for (const { key, label } of PERSONAL_FIELD_META) {
			const incomingRaw = incomingPatch.personal[key];
			const incomingValue = typeof incomingRaw === "string" ? incomingRaw.trim() : "";
			if (!incomingValue) continue;

			const currentValue = currentProfile.personal[key].trim();
			if (incomingValue !== currentValue) {
				personalDiffs.push({
					key,
					label,
					currentValue,
					incomingValue,
					kind: currentValue ? "changed" : "added",
				});
			}
		}
	}

	const incomingExperience = incomingPatch.experience ?? [];
	const experienceHasChanges =
		incomingExperience.length > 0 &&
		normalizeExperienceSignature(currentProfile.experience) !==
			normalizeExperienceSignature(incomingExperience);

	const experienceDiff: SectionDiffSummary = {
		currentCount: currentProfile.experience.length,
		incomingCount: incomingExperience.length,
		currentPreview: currentProfile.experience.slice(0, 3).map(formatExperiencePreview),
		incomingPreview: incomingExperience.slice(0, 3).map(formatExperiencePreview),
		hasChanges: experienceHasChanges,
	};

	const incomingEducation = incomingPatch.education ?? [];
	const educationHasChanges =
		incomingEducation.length > 0 &&
		normalizeEducationSignature(currentProfile.education) !==
			normalizeEducationSignature(incomingEducation);

	const educationDiff: SectionDiffSummary = {
		currentCount: currentProfile.education.length,
		incomingCount: incomingEducation.length,
		currentPreview: currentProfile.education.slice(0, 3).map(formatEducationPreview),
		incomingPreview: incomingEducation.slice(0, 3).map(formatEducationPreview),
		hasChanges: educationHasChanges,
	};

	return {
		isPopulatedProfile,
		personalDiffs,
		experienceDiff,
		educationDiff,
		hasChanges: personalDiffs.length > 0 || experienceDiff.hasChanges || educationDiff.hasChanges,
	};
}

export function applySelectedProfileDiff(
	currentProfile: CandidateProfile,
	incomingPatch: ProfilePatch,
	selection: ProfileDiffSelection,
): CandidateProfile {
	const nextPersonal: CandidateProfile["personal"] = { ...currentProfile.personal };

	if (incomingPatch.personal) {
		for (const key of selection.personalKeys) {
			const incomingRaw = incomingPatch.personal[key];
			const incomingValue = typeof incomingRaw === "string" ? incomingRaw.trim() : "";
			if (incomingValue) {
				nextPersonal[key] = incomingValue;
			}
		}
	}

	const nextExperience =
		selection.replaceExperience && incomingPatch.experience && incomingPatch.experience.length > 0
			? incomingPatch.experience
			: currentProfile.experience;

	const nextEducation =
		selection.replaceEducation && incomingPatch.education && incomingPatch.education.length > 0
			? incomingPatch.education
			: currentProfile.education;

	return {
		...currentProfile,
		personal: nextPersonal,
		experience: nextExperience,
		education: nextEducation,
	};
}
