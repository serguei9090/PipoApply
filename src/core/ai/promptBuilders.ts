import {
	type CandidateProfile,
	EducationEntrySchema,
	ExperienceEntrySchema,
	PersonalInfoSchema,
	type ResumeVariant,
} from "@/core/schema";
import { z } from "zod";
import type { ChatMessage } from "./providerFactory";

const MAX_RESUME_CHARS = 40_000;
const MAX_JOB_DESC_CHARS = 8_000;

export const ParsedResumeOutputSchema = z.object({
	personal: PersonalInfoSchema.partial().default({}),
	experience: z
		.array(
			ExperienceEntrySchema.omit({ id: true }).extend({
				id: z.string().optional(),
			}),
		)
		.default([]),
	education: z
		.array(
			EducationEntrySchema.omit({ id: true }).extend({
				id: z.string().optional(),
			}),
		)
		.default([]),
	summary: z.string().default(""),
	skills: z.array(z.string()).default([]),
});

export type ParsedResumeOutput = z.infer<typeof ParsedResumeOutputSchema>;

export interface FieldDraftParams {
	fieldLabel: string;
	maxLength?: number;
	jobDescription?: string;
	variant?: Pick<ResumeVariant, "name" | "summary" | "skills" | "rawText"> | null;
	profile: CandidateProfile;
}

/**
 * Builds strict JSON-extraction messages that map raw resume text to
 * CandidateProfile + ResumeVariant fields without ever fabricating EEO data.
 */
export function buildResumeParseMessages(rawText: string): ChatMessage[] {
	const truncated = rawText.slice(0, MAX_RESUME_CHARS);

	return [
		{
			role: "system",
			content: [
				"You are a precise resume parser. Extract structured data from the provided resume text and return ONLY a valid JSON object with no markdown fences or commentary.",
				"Required top-level JSON shape:",
				'{"personal":{"firstName":"","lastName":"","fullName":"","email":"","phone":"","location":"","city":"","state":"","country":"","postalCode":"","linkedinUrl":"","githubUrl":"","portfolioUrl":"","websiteUrl":""},"experience":[{"company":"","title":"","location":"","startDate":"","endDate":"","current":false,"summary":"","bullets":[]}],"education":[{"school":"","degree":"","fieldOfStudy":"","startDate":"","endDate":"","gpa":""}],"summary":"","skills":[]}',
				"Rules:",
				"- Never fabricate facts, metrics, dates, or contact info not present in the resume.",
				"- NEVER infer or include EEO / demographic fields (gender, race, ethnicity, veteran status, disability status, sexual orientation).",
				'- Use empty strings "" or empty arrays [] for missing fields.',
			].join("\n"),
		},
		{
			role: "user",
			content: `Parse the following resume text into the required JSON schema:\n\n${truncated}`,
		},
	];
}

/**
 * Builds messages to draft a concise, tailored answer for an open-ended
 * application screening question. Strictly excludes `profile.eeo`.
 */
export function buildFieldDraftMessages(params: FieldDraftParams): ChatMessage[] {
	const { fieldLabel, maxLength, jobDescription, variant, profile } = params;

	// Explicitly construct a sanitized snapshot that NEVER includes profile.eeo
	const sanitizedProfile = {
		personal: {
			fullName: profile.personal.fullName,
			location: profile.personal.location,
			linkedinUrl: profile.personal.linkedinUrl,
			githubUrl: profile.personal.githubUrl,
			portfolioUrl: profile.personal.portfolioUrl,
		},
		workAuthorization: profile.workAuthorization,
		experience: profile.experience.slice(0, 6).map((exp) => ({
			company: exp.company,
			title: exp.title,
			startDate: exp.startDate,
			endDate: exp.current ? "Present" : exp.endDate,
			summary: exp.summary,
			bullets: exp.bullets.slice(0, 4),
		})),
		education: profile.education.slice(0, 3).map((edu) => ({
			school: edu.school,
			degree: edu.degree,
			fieldOfStudy: edu.fieldOfStudy,
			endDate: edu.endDate,
		})),
	};

	const sanitizedVariant = variant
		? {
				name: variant.name,
				summary: variant.summary,
				skills: variant.skills.slice(0, 30),
				resumeExcerpt: variant.rawText ? variant.rawText.slice(0, 6000) : "",
			}
		: null;

	const lengthConstraint =
		maxLength && maxLength > 0
			? `Keep the response strictly under ${maxLength} characters.`
			: "Keep the response concise (2-4 sentences).";

	const userSections = [
		`Application Question / Field Label: ${fieldLabel}`,
		lengthConstraint,
		`Candidate Profile (JSON): ${JSON.stringify(sanitizedProfile)}`,
	];

	if (sanitizedVariant) {
		userSections.push(`Active Resume Variant (JSON): ${JSON.stringify(sanitizedVariant)}`);
	}
	if (jobDescription?.trim()) {
		userSections.push(`Job Description:\n${jobDescription.trim().slice(0, MAX_JOB_DESC_CHARS)}`);
	}

	return [
		{
			role: "system",
			content: [
				"You help a job candidate draft concise, authentic, first-person answers for job application form fields.",
				"Rules:",
				"- Use only facts present in the provided candidate profile and resume variant.",
				"- Do not invent employers, metrics, or credentials.",
				"- Do not include placeholders like [Company Name] or markdown formatting.",
				"- Return only the final answer text ready to paste into the form field.",
			].join("\n"),
		},
		{
			role: "user",
			content: userSections.join("\n\n"),
		},
	];
}
