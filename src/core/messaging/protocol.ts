import { z } from "zod";
import {
	AiProviderIdSchema,
	ApplicationStatusSchema,
	AtsPlatformSchema,
	AttentionReasonSchema,
	AutofillCategoriesSchema,
	DetectedFieldSchema,
	DictionaryEntrySchema,
	DictionaryFieldTypeSchema,
	FieldFillOutcomeSchema,
	FillSourceSchema,
	FrameScanSummarySchema,
	GateSeveritySchema,
} from "../schema";

export const ScanFrameMessageSchema = z.object({
	type: z.literal("SCAN_FRAME"),
	tabId: z.number().int().optional(),
	frameId: z.number().int().optional(),
});

const GateStatePayloadSchema = z.object({
	hasCaptcha: z.boolean(),
	hasLoginWall: z.boolean(),
	gateSeverity: GateSeveritySchema,
	gateReasons: z.array(z.string()),
});

export const ScanResultMessageSchema = z.object({
	type: z.literal("SCAN_RESULT"),
	tabId: z.number().int().optional(),
	summary: FrameScanSummarySchema,
	topFrameGate: GateStatePayloadSchema.optional(),
	editedFieldId: z.string().optional(),
	canUndo: z.boolean().optional(),
	undoableFieldCount: z.number().int().nonnegative().optional(),
});

export const FillFrameMessageSchema = z.object({
	type: z.literal("FILL_FRAME"),
	tabId: z.number().int().optional(),
	frameId: z.number().int().optional(),
	variantId: z.string().nullable().default(null),
	overwriteExisting: z.boolean().default(false),
	replaceDocuments: z.boolean().default(false),
	ignoreGate: z.boolean().optional(),
	enabledCategories: AutofillCategoriesSchema.partial().optional(),
});

export const FillProgressMessageSchema = z.object({
	type: z.literal("FILL_PROGRESS"),
	tabId: z.number().int().optional(),
	frameId: z.number().int().optional(),
	completed: z.number().int().nonnegative(),
	total: z.number().int().nonnegative(),
	currentLabel: z.string().default(""),
});

export const FillCompletionStatusSchema = z.enum([
	"complete",
	"partial",
	"blocked_captcha",
	"empty",
]);

export const TruncatedFieldSchema = z.object({
	fieldId: z.string(),
	label: z.string(),
	originalLength: z.number().int().positive(),
	maxLength: z.number().int().positive(),
});

export const FillCompleteMessageSchema = z.object({
	type: z.literal("FILL_COMPLETE"),
	tabId: z.number().int().optional(),
	fillRunId: z.string().optional(),
	frameId: z.number().int().default(0),
	filledCount: z.number().int().nonnegative(),
	totalCount: z.number().int().nonnegative(),
	missingFields: z.array(DetectedFieldSchema).default([]),
	outcomes: z.array(FieldFillOutcomeSchema).optional(),
	matchedDictionaryEntryIds: z.array(z.string()).optional(),
	summary: FrameScanSummarySchema.optional(),
	truncatedFields: z.array(TruncatedFieldSchema).optional(),
	completionStatus: FillCompletionStatusSchema.optional(),
	warnings: z.array(z.string()).optional(),
	cancelled: z.boolean().default(false),
	hasCaptcha: z.boolean().default(false),
	hasLoginWall: z.boolean().default(false),
	blockedByGate: z.boolean().default(false),
	gateOverridden: z.boolean().optional(),
	canUndo: z.boolean().optional(),
	undoableFieldCount: z.number().int().nonnegative().optional(),
	error: z.string().optional(),
});

export const CancelFillMessageSchema = z.object({
	type: z.literal("CANCEL_FILL"),
	tabId: z.number().int().optional(),
	frameId: z.number().int().optional(),
});

export const FocusFieldMessageSchema = z.object({
	type: z.literal("FOCUS_FIELD"),
	tabId: z.number().int().optional(),
	frameId: z.number().int().optional(),
	fieldId: z.string(),
	selector: z.string().optional(),
});

export const GetResumeFileMessageSchema = z.object({
	type: z.literal("GET_RESUME_FILE"),
	variantId: z.string().nullable().default(null),
	kind: z.enum(["resume", "cover_letter"]).default("resume"),
});

export const ResumeFileResponseSchema = z.object({
	type: z.literal("RESUME_FILE_RESPONSE"),
	found: z.boolean(),
	fileName: z.string().default(""),
	mimeType: z.string().default("application/pdf"),
	base64Chunks: z.array(z.string()).default([]),
	error: z.string().optional(),
});

export const SaveDictionaryEntryMessageSchema = z.object({
	type: z.literal("SAVE_DICTIONARY_ENTRY"),
	label: z.string(),
	answerValue: z.string(),
	fieldType: DictionaryFieldTypeSchema.default("text"),
	keywords: z.array(z.string()).default([]),
});

export const DictionaryBatchItemSchema = z.object({
	label: z.string(),
	answerValue: z.string(),
	fieldType: DictionaryFieldTypeSchema.default("text"),
	keywords: z.array(z.string()).default([]),
});

export const SaveDictionaryBatchMessageSchema = z.object({
	type: z.literal("SAVE_DICTIONARY_BATCH"),
	items: z.array(DictionaryBatchItemSchema),
	overwriteExisting: z.boolean().optional(),
});

export const DictionaryBatchUndoItemSchema = z.object({
	entryId: z.string(),
	action: z.enum(["created", "updated"]),
	previousEntry: DictionaryEntrySchema.optional(),
});

export const UndoDictionaryBatchMessageSchema = z.object({
	type: z.literal("UNDO_DICTIONARY_BATCH"),
	undoItems: z.array(DictionaryBatchUndoItemSchema),
});

export const LogApplicationMessageSchema = z.object({
	type: z.literal("LOG_APPLICATION"),
	tabId: z.number().int().optional(),
	url: z.string(),
	company: z.string().default(""),
	role: z.string().default(""),
	atsPlatform: AtsPlatformSchema.default("custom"),
	jobKey: z.string().default(""),
	resumeVariantId: z.string().nullable().default(null),
	status: ApplicationStatusSchema.default("filled"),
	jobDescription: z.string().optional(),
	matchScore: z.number().min(0).max(100).nullable().optional(),
});

export const UpdateApplicationStatusMessageSchema = z.object({
	type: z.literal("UPDATE_APPLICATION_STATUS"),
	tabId: z.number().int().optional(),
	entryId: z.string().optional(),
	url: z.string().optional(),
	status: ApplicationStatusSchema,
	notes: z.string().optional(),
});

export const AskAiDraftMessageSchema = z.object({
	type: z.literal("ASK_AI_DRAFT"),
	fieldId: z.string(),
	label: z.string(),
	maxLength: z.number().int().positive().nullable().default(null),
	jobTitle: z.string().default(""),
	company: z.string().default(""),
	jobDescriptionSnippet: z.string().default(""),
});

export const CoverLetterToneSchema = z.enum(["balanced", "concise"]);

export const AskAiCoverLetterMessageSchema = z.object({
	type: z.literal("ASK_AI_COVER_LETTER"),
	company: z.string().default(""),
	role: z.string().default(""),
	jobDescription: z.string().default(""),
	tone: CoverLetterToneSchema.default("balanced"),
	variantId: z.string().nullable().optional(),
});

export const AttachGeneratedFileMessageSchema = z.object({
	type: z.literal("ATTACH_GENERATED_FILE"),
	tabId: z.number().int().nonnegative().optional(),
	frameId: z.number().int().nonnegative().optional(),
	fieldId: z.string().optional(),
	selector: z.string().min(1).optional(),
	targetKind: z.enum(["cover_letter", "resume"]).default("cover_letter"),
	fileName: z.string().min(1),
	mimeType: z.string().default("application/pdf"),
	base64Chunks: z.array(z.string()).min(1),
});

export const AttachVaultResumeMessageSchema = z.object({
	type: z.literal("ATTACH_VAULT_RESUME"),
	tabId: z.number().int().nonnegative().optional(),
	frameId: z.number().int().nonnegative().optional(),
	variantId: z.string().nullable().default(null),
	kind: z.enum(["resume", "cover_letter"]).default("resume"),
	fieldId: z.string().optional(),
	selector: z.string().min(1).optional(),
	fileName: z.string().min(1).optional(),
});

export const TestAiConnectionMessageSchema = z.object({
	type: z.literal("TEST_AI_CONNECTION"),
	provider: AiProviderIdSchema.optional(),
	apiKey: z.string().optional(),
	endpoint: z.string().optional(),
	model: z.string().optional(),
});

export const ParseResumeAiMessageSchema = z.object({
	type: z.literal("PARSE_RESUME_AI"),
	rawText: z.string().min(1),
});

export const QueueUrlInputSchema = z.union([
	z.string(),
	z.object({
		url: z.string(),
		company: z.string().optional(),
		role: z.string().optional(),
		atsPlatform: AtsPlatformSchema.optional(),
	}),
]);

export const QueueAddUrlsMessageSchema = z.object({
	type: z.literal("QUEUE_ADD_URLS"),
	urls: z.array(QueueUrlInputSchema),
});

export const QueueStartMessageSchema = z.object({
	type: z.literal("QUEUE_START"),
});

export const QueuePauseMessageSchema = z.object({
	type: z.literal("QUEUE_PAUSE"),
});

export const QueueResumeMessageSchema = z.object({
	type: z.literal("QUEUE_RESUME"),
});

export const QueueClearMessageSchema = z.object({
	type: z.literal("QUEUE_CLEAR"),
});

export const QueueRemoveItemMessageSchema = z.object({
	type: z.literal("QUEUE_REMOVE_ITEM"),
	itemId: z.string().min(1),
});

export const QueueRetryItemMessageSchema = z.object({
	type: z.literal("QUEUE_RETRY_ITEM"),
	itemId: z.string().min(1),
});

export const QueueSkipItemMessageSchema = z.object({
	type: z.literal("QUEUE_SKIP_ITEM"),
	itemId: z.string().min(1),
});

export const QueueMarkSubmittedMessageSchema = z.object({
	type: z.literal("QUEUE_MARK_SUBMITTED"),
	itemId: z.string().min(1),
});

export const QueueOpenItemTabMessageSchema = z.object({
	type: z.literal("QUEUE_OPEN_ITEM_TAB"),
	itemId: z.string().min(1),
});

export const QueueGetStateMessageSchema = z.object({
	type: z.literal("QUEUE_GET_STATE"),
});

export const FillSingleFieldMessageSchema = z.object({
	type: z.literal("FILL_SINGLE_FIELD"),
	tabId: z.number().int().nonnegative().optional(),
	frameId: z.number().int().nonnegative().optional(),
	fieldId: z.string().optional(),
	selector: z.string().min(1),
	value: z.string(),
	fillSource: FillSourceSchema.optional(),
	needsReview: z.boolean().optional(),
	truncated: z.boolean().optional(),
	attentionReason: AttentionReasonSchema.optional(),
});

export const ReadFieldValueMessageSchema = z.object({
	type: z.literal("READ_FIELD_VALUE"),
	tabId: z.number().int().nonnegative().optional(),
	frameId: z.number().int().nonnegative().optional(),
	selector: z.string().min(1),
});

export const ConfirmFieldReviewMessageSchema = z.object({
	type: z.literal("CONFIRM_FIELD_REVIEW"),
	tabId: z.number().int().nonnegative().optional(),
	frameId: z.number().int().nonnegative().optional(),
	fieldId: z.string().min(1),
	selector: z.string().optional(),
});

export const UndoLastFillMessageSchema = z.object({
	type: z.literal("UNDO_LAST_FILL"),
	tabId: z.number().int().nonnegative().optional(),
	frameId: z.number().int().nonnegative().optional(),
});

export const ProfileStrengthSectionIdSchema = z.enum([
	"contact",
	"resume",
	"workAuthorization",
	"experienceEducation",
	"linksDefaults",
]);

export const OpenDashboardMessageSchema = z.object({
	type: z.literal("OPEN_DASHBOARD"),
	section: z.string().optional(),
	sectionId: ProfileStrengthSectionIdSchema.optional(),
});

export const RegisterCustomOriginScriptMessageSchema = z.object({
	type: z.literal("REGISTER_CUSTOM_ORIGIN_SCRIPT"),
	origin: z.string().min(1),
});

export const UnregisterCustomOriginScriptMessageSchema = z.object({
	type: z.literal("UNREGISTER_CUSTOM_ORIGIN_SCRIPT"),
	origin: z.string().min(1),
});

export const AggregatorRefreshMessageSchema = z.object({
	type: z.literal("AGGREGATOR_REFRESH"),
	force: z.boolean().default(false),
});

export const AggregatorRescoreMessageSchema = z.object({
	type: z.literal("AGGREGATOR_RESCORE"),
	force: z.boolean().default(false),
});

export const ShowStatusNoticeMessageSchema = z.object({
	type: z.literal("SHOW_STATUS_NOTICE"),
	message: z.string().min(1),
	durationMs: z.number().int().positive().optional(),
});

export const SyncTabGateStateMessageSchema = z.object({
	type: z.literal("SYNC_TAB_GATE_STATE"),
	tabId: z.number().int().optional(),
	frameId: z.number().int().optional(),
	hasCaptcha: z.boolean().default(false),
	hasLoginWall: z.boolean().default(false),
	gateSeverity: GateSeveritySchema.default("none"),
	gateReasons: z.array(z.string()).default([]),
	topFrameGate: GateStatePayloadSchema.optional(),
});

export const SyncElectedFrameMessageSchema = ScanResultMessageSchema.extend({
	type: z.literal("SYNC_ELECTED_FRAME"),
	tabId: z.number().int(),
});

export const GetTabCategoryOverridesMessageSchema = z.object({
	type: z.literal("GET_TAB_CATEGORY_OVERRIDES"),
	tabId: z.number().int(),
	url: z.string().optional(),
});

export const SetTabCategoryOverridesMessageSchema = z.object({
	type: z.literal("SET_TAB_CATEGORY_OVERRIDES"),
	tabId: z.number().int(),
	url: z.string().optional(),
	overrides: AutofillCategoriesSchema.partial().nullable(),
});

export const SyncTabCategoryOverridesMessageSchema = z.object({
	type: z.literal("SYNC_TAB_CATEGORY_OVERRIDES"),
	tabId: z.number().int().optional(),
	overrides: AutofillCategoriesSchema.partial().nullable(),
});

export const RouteChangedMessageSchema = z.object({
	type: z.literal("ROUTE_CHANGED"),
	tabId: z.number().int().optional(),
	url: z.string(),
	isSameApplication: z.boolean().optional(),
});

export const PipoMessageSchema = z.discriminatedUnion("type", [
	ScanFrameMessageSchema,
	ScanResultMessageSchema,
	FillFrameMessageSchema,
	FillProgressMessageSchema,
	FillCompleteMessageSchema,
	CancelFillMessageSchema,
	FocusFieldMessageSchema,
	GetResumeFileMessageSchema,
	ResumeFileResponseSchema,
	SaveDictionaryEntryMessageSchema,
	SaveDictionaryBatchMessageSchema,
	UndoDictionaryBatchMessageSchema,
	LogApplicationMessageSchema,
	UpdateApplicationStatusMessageSchema,
	AskAiDraftMessageSchema,
	AskAiCoverLetterMessageSchema,
	AttachGeneratedFileMessageSchema,
	AttachVaultResumeMessageSchema,
	TestAiConnectionMessageSchema,
	ParseResumeAiMessageSchema,
	QueueAddUrlsMessageSchema,
	QueueStartMessageSchema,
	QueuePauseMessageSchema,
	QueueResumeMessageSchema,
	QueueClearMessageSchema,
	QueueRemoveItemMessageSchema,
	QueueRetryItemMessageSchema,
	QueueSkipItemMessageSchema,
	QueueMarkSubmittedMessageSchema,
	QueueOpenItemTabMessageSchema,
	QueueGetStateMessageSchema,
	FillSingleFieldMessageSchema,
	ReadFieldValueMessageSchema,
	ConfirmFieldReviewMessageSchema,
	UndoLastFillMessageSchema,
	OpenDashboardMessageSchema,
	RegisterCustomOriginScriptMessageSchema,
	UnregisterCustomOriginScriptMessageSchema,
	AggregatorRefreshMessageSchema,
	AggregatorRescoreMessageSchema,
	ShowStatusNoticeMessageSchema,
	SyncTabGateStateMessageSchema,
	SyncElectedFrameMessageSchema,
	GetTabCategoryOverridesMessageSchema,
	SetTabCategoryOverridesMessageSchema,
	SyncTabCategoryOverridesMessageSchema,
	RouteChangedMessageSchema,
]);

export type ScanFrameMessage = z.infer<typeof ScanFrameMessageSchema>;
export type ScanResultMessage = z.infer<typeof ScanResultMessageSchema>;
export type FillFrameMessage = z.infer<typeof FillFrameMessageSchema>;
export type FillProgressMessage = z.infer<typeof FillProgressMessageSchema>;
export type FillCompletionStatus = z.infer<typeof FillCompletionStatusSchema>;
export type FillCompleteMessage = z.infer<typeof FillCompleteMessageSchema>;
export type CancelFillMessage = z.infer<typeof CancelFillMessageSchema>;
export type FocusFieldMessage = z.infer<typeof FocusFieldMessageSchema>;
export type GetResumeFileMessage = z.infer<typeof GetResumeFileMessageSchema>;
export type ResumeFileResponse = z.infer<typeof ResumeFileResponseSchema>;
export type SaveDictionaryEntryMessage = z.infer<typeof SaveDictionaryEntryMessageSchema>;
export type DictionaryBatchItem = z.infer<typeof DictionaryBatchItemSchema>;
export type SaveDictionaryBatchMessage = z.infer<typeof SaveDictionaryBatchMessageSchema>;
export type DictionaryBatchUndoItem = z.infer<typeof DictionaryBatchUndoItemSchema>;
export type UndoDictionaryBatchMessage = z.infer<typeof UndoDictionaryBatchMessageSchema>;
export type LogApplicationMessage = z.infer<typeof LogApplicationMessageSchema>;
export type UpdateApplicationStatusMessage = z.infer<typeof UpdateApplicationStatusMessageSchema>;
export type AskAiDraftMessage = z.infer<typeof AskAiDraftMessageSchema>;
export type AskAiCoverLetterMessage = z.infer<typeof AskAiCoverLetterMessageSchema>;
export type AttachGeneratedFileMessage = z.infer<typeof AttachGeneratedFileMessageSchema>;
export type AttachVaultResumeMessage = z.infer<typeof AttachVaultResumeMessageSchema>;
export type TestAiConnectionMessage = z.infer<typeof TestAiConnectionMessageSchema>;
export type ParseResumeAiMessage = z.infer<typeof ParseResumeAiMessageSchema>;
export type FillSingleFieldMessage = z.infer<typeof FillSingleFieldMessageSchema>;
export type ReadFieldValueMessage = z.infer<typeof ReadFieldValueMessageSchema>;
export type ConfirmFieldReviewMessage = z.infer<typeof ConfirmFieldReviewMessageSchema>;
export type UndoLastFillMessage = z.infer<typeof UndoLastFillMessageSchema>;
export type OpenDashboardMessage = z.infer<typeof OpenDashboardMessageSchema>;
export type SyncTabGateStateMessage = z.infer<typeof SyncTabGateStateMessageSchema>;
export type SyncElectedFrameMessage = z.infer<typeof SyncElectedFrameMessageSchema>;
export type SyncTabCategoryOverridesMessage = z.infer<typeof SyncTabCategoryOverridesMessageSchema>;
export type RouteChangedMessage = z.infer<typeof RouteChangedMessageSchema>;
export type PipoMessage = z.infer<typeof PipoMessageSchema>;
