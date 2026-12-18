import { z } from "zod";
import { SCHEMA_VERSION } from "./profileSchema";

export const AtsPlatformSchema = z.enum([
	"greenhouse",
	"lever",
	"ashby",
	"workday",
	"icims",
	"smartrecruiters",
	"bamboohr",
	"taleo",
	"rippling",
	"workable",
	"custom",
]);

export const ApplicationStatusSchema = z.enum([
	"saved",
	"filled",
	"submitted",
	"interview",
	"offer",
	"rejected",
	"archived",
]);

export const ApplicationHistoryEntrySchema = z.object({
	id: z.string(),
	canonicalUrl: z.string(),
	rawUrl: z.string().default(""),
	jobKey: z.string().default(""),
	roleFingerprint: z.string().default(""),
	company: z.string().default(""),
	role: z.string().default(""),
	atsPlatform: AtsPlatformSchema.default("custom"),
	resumeVariantId: z.string().nullable().default(null),
	status: ApplicationStatusSchema.default("filled"),
	createdAt: z.string(),
	updatedAt: z.string(),
	notes: z.string().default(""),
	jobDescription: z.string().default(""),
	matchScore: z.number().min(0).max(100).nullable().default(null),
});

export const HistoryStoreSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
	entries: z.array(ApplicationHistoryEntrySchema).default([]),
});

export type AtsPlatform = z.infer<typeof AtsPlatformSchema>;
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;
export type ApplicationHistoryEntry = z.infer<typeof ApplicationHistoryEntrySchema>;
export type HistoryStore = z.infer<typeof HistoryStoreSchema>;
