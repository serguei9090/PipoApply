import { z } from "zod";
import { AtsPlatformSchema } from "./historySchema";
import { AutofillCategoryKeySchema } from "./settingsSchema";

export const FieldKindSchema = z.enum([
	"text",
	"email",
	"tel",
	"url",
	"number",
	"textarea",
	"select",
	"combobox",
	"radio",
	"checkbox",
	"file",
	"date",
]);

export const FillSourceSchema = z.enum(["none", "profile", "dictionary", "resume", "ai", "manual"]);

export const MatchTierSchema = z.enum(["exact", "alias", "keyword"]);

export const ReviewStatusSchema = z.enum(["none", "pending", "confirmed"]);

export const AttentionReasonSchema = z.enum([
	"uncertain",
	"truncated",
	"value_mismatch",
	"needs_manual",
]);

export const GateSeveritySchema = z.enum(["none", "advisory", "blocking"]);

export const FileCategorySchema = z.enum([
	"resume",
	"cover_letter",
	"non_document",
	"generic_document",
]);

export const FieldFillOutcomeSchema = z.object({
	fieldId: z.string(),
	selector: z.string().optional(),
	label: z.string(),
	status: z.enum(["filled", "skipped", "needs_manual", "unmatched"]),
	source: FillSourceSchema,
	valueApplied: z.string().optional(),
	matchTier: MatchTierSchema.nullable().optional(),
	matchConfidence: z.number().min(0).max(1).nullable().optional(),
	needsReview: z.boolean().optional(),
	dictionaryEntryId: z.string().optional(),
	truncated: z.boolean().optional(),
	originalLength: z.number().int().positive().optional(),
	maxLength: z.number().int().positive().optional(),
	attentionReason: AttentionReasonSchema.optional(),
	skippedCategory: AutofillCategoryKeySchema.optional(),
});

export const DetectedFieldSchema = z.object({
	fieldId: z.string(),
	frameId: z.number().int().default(0),
	name: z.string().default(""),
	id: z.string().default(""),
	automationId: z.string().default(""),
	label: z.string().default(""),
	normalizedLabel: z.string().default(""),
	placeholder: z.string().default(""),
	ariaLabel: z.string().default(""),
	accept: z.string().optional(),
	fileCategory: FileCategorySchema.optional(),
	kind: FieldKindSchema,
	required: z.boolean().default(false),
	maxLength: z.number().int().positive().nullable().default(null),
	options: z.array(z.string()).default([]),
	currentValue: z.string().default(""),
	selector: z.string().default(""),
	isEeo: z.boolean().default(false),
	isOpenEnded: z.boolean().default(false),
	filled: z.boolean().default(false),
	fillSource: FillSourceSchema.default("none"),
	matchConfidence: z.number().min(0).max(1).nullable().optional(),
	matchTier: MatchTierSchema.nullable().optional(),
	needsReview: z.boolean().optional(),
	reviewStatus: ReviewStatusSchema.optional(),
	needsManual: z.boolean().optional(),
	attentionReason: AttentionReasonSchema.optional(),
	skippedByCategory: z.boolean().optional(),
});

export const FrameScanSummarySchema = z.object({
	frameId: z.number().int().default(0),
	url: z.string(),
	atsPlatform: AtsPlatformSchema.default("custom"),
	company: z.string().default(""),
	role: z.string().default(""),
	jobKey: z.string().default(""),
	jobDescription: z.string().default(""),
	fieldCount: z.number().int().nonnegative().default(0),
	requiredCount: z.number().int().nonnegative().default(0),
	hasFileInput: z.boolean().default(false),
	hasDocumentFileInput: z.boolean().optional(),
	hasAttachmentChip: z.boolean().default(false),
	hasCaptcha: z.boolean().default(false),
	hasLoginWall: z.boolean().default(false),
	gateSeverity: GateSeveritySchema.default("none"),
	gateReasons: z.array(z.string()).default([]),
	fields: z.array(DetectedFieldSchema).default([]),
});

export type FieldKind = z.infer<typeof FieldKindSchema>;
export type FillSource = z.infer<typeof FillSourceSchema>;
export type MatchTier = z.infer<typeof MatchTierSchema>;
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;
export type AttentionReason = z.infer<typeof AttentionReasonSchema>;
export type GateSeverity = z.infer<typeof GateSeveritySchema>;
export type FileCategory = z.infer<typeof FileCategorySchema>;
export type DetectedField = z.infer<typeof DetectedFieldSchema>;
export type FrameScanSummary = z.infer<typeof FrameScanSummarySchema>;
