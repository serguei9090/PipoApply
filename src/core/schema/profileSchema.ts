import { z } from "zod";

export const SCHEMA_VERSION = 2 as const;

export const PersonalInfoSchema = z.object({
	firstName: z.string().default(""),
	lastName: z.string().default(""),
	preferredName: z.string().default(""),
	fullName: z.string().default(""),
	email: z.string().default(""),
	phone: z.string().default(""),
	phoneCountryCode: z.string().default(""),
	pronouns: z.string().default(""),
	streetAddress: z.string().default(""),
	location: z.string().default(""),
	city: z.string().default(""),
	state: z.string().default(""),
	country: z.string().default(""),
	postalCode: z.string().default(""),
	linkedinUrl: z.string().default(""),
	githubUrl: z.string().default(""),
	portfolioUrl: z.string().default(""),
	websiteUrl: z.string().default(""),
});

export const WorkAuthorizationSchema = z.object({
	authorizedInUS: z.boolean().nullable().default(null),
	authorizedCountries: z.array(z.string()).default([]),
	requiresSponsorship: z.boolean().nullable().default(null),
	visaStatus: z.string().default(""),
	willingToRelocate: z.boolean().nullable().default(null),
	remotePreference: z.enum(["remote", "hybrid", "onsite", "any"]).default("remote"),
	noticePeriod: z.string().default(""),
	salaryExpectation: z.string().default(""),
});

export const ExperienceEntrySchema = z.object({
	id: z.string(),
	company: z.string(),
	title: z.string(),
	location: z.string().default(""),
	startDate: z.string().default(""),
	endDate: z.string().default(""),
	current: z.boolean().default(false),
	summary: z.string().default(""),
	bullets: z.array(z.string()).default([]),
});

export const EducationEntrySchema = z.object({
	id: z.string(),
	school: z.string(),
	degree: z.string().default(""),
	fieldOfStudy: z.string().default(""),
	startDate: z.string().default(""),
	endDate: z.string().default(""),
	gpa: z.string().default(""),
});

export const EeoInfoSchema = z.object({
	gender: z.string().default(""),
	hispanicLatino: z.string().default(""),
	raceEthnicity: z.string().default(""),
	veteranStatus: z.string().default(""),
	disabilityStatus: z.string().default(""),
	sexualOrientation: z.string().default(""),
});

export const ApplicationDefaultsSchema = z.object({
	referralSource: z.string().default(""),
	salaryExpectation: z.string().default(""),
	underNonCompete: z.boolean().nullable().default(null),
	previouslyEmployed: z.boolean().nullable().default(null),
	referredBy: z.string().default(""),
});

export const ResumeVariantSchema = z.object({
	id: z.string(),
	name: z.string(),
	blobKey: z.string().nullable().default(null),
	fileName: z.string().default(""),
	mimeType: z.string().default("application/pdf"),
	fileSizeBytes: z.number().int().nonnegative().default(0),
	coverLetterBlobKey: z.string().nullable().optional(),
	coverLetterFileName: z.string().optional(),
	coverLetterMimeType: z.string().optional(),
	coverLetterSizeBytes: z.number().int().nonnegative().optional(),
	summary: z.string().default(""),
	skills: z.array(z.string()).default([]),
	rawText: z.string().default(""),
	createdAt: z.string(),
	updatedAt: z.string(),
});

export const CandidateProfileSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
	onboardingCompleted: z.boolean().default(false),
	personal: PersonalInfoSchema.default({}),
	workAuthorization: WorkAuthorizationSchema.default({}),
	experience: z.array(ExperienceEntrySchema).default([]),
	education: z.array(EducationEntrySchema).default([]),
	eeo: EeoInfoSchema.default({}),
	applicationDefaults: ApplicationDefaultsSchema.default({}),
	skills: z.array(z.string()).default([]),
	variants: z.array(ResumeVariantSchema).default([]),
	activeVariantId: z.string().nullable().default(null),
});

export type PersonalInfo = z.infer<typeof PersonalInfoSchema>;
export type WorkAuthorization = z.infer<typeof WorkAuthorizationSchema>;
export type ExperienceEntry = z.infer<typeof ExperienceEntrySchema>;
export type EducationEntry = z.infer<typeof EducationEntrySchema>;
export type EeoInfo = z.infer<typeof EeoInfoSchema>;
export type ApplicationDefaults = z.infer<typeof ApplicationDefaultsSchema>;
export type ResumeVariant = z.infer<typeof ResumeVariantSchema>;
export type CandidateProfile = z.infer<typeof CandidateProfileSchema>;
