import {
	type CandidateProfile,
	type EducationEntry,
	type ExperienceEntry,
	type PersonalInfo,
	PersonalInfoSchema,
	type ResumeVariant,
} from "../../../core/schema";

export interface ResumeFileMeta {
	id?: string;
	name?: string;
	fileName?: string;
	mimeType?: string;
	fileSizeBytes?: number;
	blobKey?: string | null;
}

export interface ParsedResumeResult {
	profilePatch: Partial<CandidateProfile>;
	variant: ResumeVariant;
}

export interface ExtractContactOptions {
	fullName?: string;
	extraUrls?: string[];
}

export interface ResumeFormatDefaults {
	defaultFileName: string;
	fallbackName: string;
	defaultMimeType: string;
}

export interface BuildParsedResumeInput {
	rawText: string;
	fileMeta?: ResumeFileMeta;
	defaults: ResumeFormatDefaults;
	personal: PersonalInfo;
	experience: ExperienceEntry[];
	education: EducationEntry[];
	summary: string;
	skills: string[];
}

export const DATE_RANGE_REGEX =
	/((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\d{4})\s*(?:-|–|—|to)\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\d{4}|Present|Current)/i;

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const PHONE_REGEX = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/;
const LINKEDIN_URL_REGEX = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[^\s|)\],]+/i;
const GITHUB_URL_REGEX = /(?:https?:\/\/)?(?:www\.)?github\.com\/[^\s|)\],]+/i;
const HTTP_URL_REGEX = /https?:\/\/[^\s|)\],]+/gi;

function ensureHttps(url: string): string {
	return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

export function splitFullName(
	fullName: string,
): Pick<PersonalInfo, "fullName" | "firstName" | "lastName"> {
	const cleanName = fullName.trim();
	if (!cleanName) {
		return { fullName: "", firstName: "", lastName: "" };
	}
	const parts = cleanName.split(/\s+/);
	if (parts.length >= 2) {
		return {
			fullName: cleanName,
			firstName: parts[0] ?? "",
			lastName: parts.slice(1).join(" "),
		};
	}
	return { fullName: cleanName, firstName: "", lastName: "" };
}

export function extractContactDetails(
	headerText: string,
	options: ExtractContactOptions = {},
): PersonalInfo {
	const personal: Partial<PersonalInfo> = {};

	if (options.fullName?.trim()) {
		Object.assign(personal, splitFullName(options.fullName));
	}

	const emailMatch = headerText.match(EMAIL_REGEX);
	if (emailMatch) {
		personal.email = emailMatch[0];
	}

	const phoneMatch = headerText.match(PHONE_REGEX);
	if (phoneMatch) {
		personal.phone = phoneMatch[0].trim();
	}

	const candidateUrls: string[] = [];
	for (const url of options.extraUrls ?? []) {
		const trimmed = url.trim();
		if (trimmed && !candidateUrls.includes(trimmed)) {
			candidateUrls.push(trimmed);
		}
	}
	for (const match of headerText.matchAll(HTTP_URL_REGEX)) {
		if (match[0] && !candidateUrls.includes(match[0])) {
			candidateUrls.push(match[0]);
		}
	}

	for (const rawUrl of candidateUrls) {
		const url = ensureHttps(rawUrl);
		const lower = url.toLowerCase();
		if (lower.includes("linkedin.com")) {
			personal.linkedinUrl = personal.linkedinUrl || url;
		} else if (lower.includes("github.com")) {
			personal.githubUrl = personal.githubUrl || url;
		} else if (!personal.portfolioUrl) {
			personal.portfolioUrl = url;
		}
	}

	if (!personal.linkedinUrl) {
		const linkedinMatch = headerText.match(LINKEDIN_URL_REGEX);
		if (linkedinMatch) {
			personal.linkedinUrl = ensureHttps(linkedinMatch[0]);
		}
	}

	if (!personal.githubUrl) {
		const githubMatch = headerText.match(GITHUB_URL_REGEX);
		if (githubMatch) {
			personal.githubUrl = ensureHttps(githubMatch[0]);
		}
	}

	return PersonalInfoSchema.parse(personal);
}

export function parseSkillsList(
	lines: string[],
	normalizeLine?: (line: string) => string,
): string[] {
	const skills = new Set<string>();
	for (const rawLine of lines) {
		const strippedBullet = rawLine.replace(/^[-*+•▪◦]\s+/, "").trim();
		if (!strippedBullet) continue;
		const normalized = normalizeLine
			? normalizeLine(strippedBullet)
			: strippedBullet.replace(/\*\*/g, "");
		const withoutCategory = normalized.replace(/^[^:]{1,35}:\s*/, "").trim();
		if (!withoutCategory) continue;
		for (const token of withoutCategory.split(/[,|•;/]+/)) {
			const clean = token.trim();
			if (clean.length > 0 && clean.length <= 50) {
				skills.add(clean);
			}
		}
	}
	return Array.from(skills);
}

export function buildParsedResumeResult({
	rawText,
	fileMeta = {},
	defaults,
	personal,
	experience,
	education,
	summary,
	skills,
}: BuildParsedResumeInput): ParsedResumeResult {
	const now = new Date().toISOString();
	const fileName = fileMeta.fileName ?? defaults.defaultFileName;
	const defaultName = fileName.replace(/\.[^.]+$/, "") || defaults.fallbackName;

	const variant: ResumeVariant = {
		id: fileMeta.id ?? `var-${Date.now()}`,
		name: fileMeta.name ?? defaultName,
		blobKey: fileMeta.blobKey ?? null,
		fileName,
		mimeType: fileMeta.mimeType ?? defaults.defaultMimeType,
		fileSizeBytes: fileMeta.fileSizeBytes ?? new TextEncoder().encode(rawText).byteLength,
		summary,
		skills,
		rawText,
		createdAt: now,
		updatedAt: now,
	};

	const profilePatch: Partial<CandidateProfile> = {
		personal,
		experience,
		education,
	};

	return { profilePatch, variant };
}
