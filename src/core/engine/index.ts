export {
	LAST_AUTO_SAVE_UNDO_KEY,
	STANDARD_PROFILE_LABEL_RE,
	type SessionAnswerTracker,
	type TrackedSessionAnswer,
	createSessionAnswerTracker,
	deriveFallbackCompanyName,
	isAutoSaveEligibleField,
	isPasswordField,
	isStandardProfileField,
	isSubmitButtonElement,
	mapFieldKindToDictionaryFieldType,
	mentionsCompany,
} from "./autoSaveAnswers";
export {
	type AttentionSummary,
	type FieldMetadataIdentity,
	type FieldReviewMetadata,
	REVIEW_CONFIDENCE_THRESHOLD,
	applyFieldMetadata,
	formatAttentionReason,
	formatManualGuidance,
	formatReviewValuePreview,
	getAttentionSummary,
	getFieldMetadataKey,
	isFieldMetadataIdentityMatch,
	isFieldNeedingReview,
	isManualFailureField,
	isMissingRequiredField,
	isUncertainMatch,
} from "./attention";
export { ashbyAdapter } from "./adapters/ashby";
export { bamboohrAdapter } from "./adapters/bamboohr";
export {
	extractGenericMetadata,
	genericAdapter,
	resolveGenericCanonicalKey,
} from "./adapters/generic";
export { greenhouseAdapter } from "./adapters/greenhouse";
export { icimsAdapter } from "./adapters/icims";
export { leverAdapter } from "./adapters/lever";
export { ripplingAdapter } from "./adapters/rippling";
export { smartrecruitersAdapter } from "./adapters/smartrecruiters";
export { taleoAdapter } from "./adapters/taleo";
export { workableAdapter } from "./adapters/workable";
export {
	resolveWorkdayAutomationId,
	resolveWorkdayDateSegment,
	resolveWorkdayRepeaterIndex,
	workdayAdapter,
} from "./adapters/workday";
export {
	type ClassifyFileFieldOptions,
	type FileFieldCategory,
	type FilePayloadDescriptor,
	PDF_DOCUMENT_PROBE,
	classifyFileField,
	collectFileAncestorTokens,
	hasNonApplicantModifier,
	isCoverLetterFileField,
	isCoverLetterTextField,
	isFileAcceptCompatible,
	resolveGenericDateSegment,
	selectFileUploadTargetField,
	validateCanonicalKeyForField,
} from "./adapters/adapterUtils";
export {
	type AtsAdapter,
	CANONICAL_ALIASES,
	CANONICAL_FIELD_CONTRACTS,
	type CanonicalFieldContract,
	type CanonicalFieldKey,
	type DateSegment,
	type FieldIdentity,
	MAX_JOB_DESCRIPTION_CHARS,
	type PageMetadata,
} from "./adapters/types";
export {
	extractCleanElementText,
	extractJobDescriptionBySelectors,
	normalizeJobDescriptionText,
} from "./adapters/jdExtractor";
export {
	type MatchScoreBand,
	type PreparedResumeIndex,
	type ResumeMatchResult,
	type ScoreableResumeVariant,
	extractJobKeywords,
	getMatchScoreBand,
	prepareResumeIndex,
	scorePreparedResumeAgainstJd,
	scoreResumeAgainstJd,
} from "./jdScorer";
export {
	type ComboboxFillOptions,
	type ComboboxFillResult,
	fillCombobox,
} from "./comboboxFiller";
export {
	COMPOSITE_COMBOBOX_INPUT_SELECTOR,
	type CompositeComboboxDescriptor,
	type CompositeComboboxRequiredOptions,
	createCompositeComboboxDescriptor,
} from "./compositeCombobox";
export {
	type ConfirmationSignal,
	type ConfirmationWatcherCleanup,
	detectConfirmation,
	getVisibleText,
	type WatchForConfirmationOptions,
	watchForConfirmation,
} from "./confirmationWatcher";
export {
	type DictionaryIndex,
	type DictionaryMatchResult,
	createDictionaryIndex,
	type MatchTier,
	matchDictionaryEntry,
	matchDictionaryEntryWithIndex,
	tokenize,
} from "./dictionaryMatcher";
export {
	type DictionaryUpsertAction,
	type DictionaryUpsertInput,
	type UpsertDictionaryBatchResult,
	type UpsertDictionaryEntryOptions,
	type UpsertDictionaryEntryResult,
	upsertDictionaryBatch,
	upsertDictionaryEntry,
} from "./dictionaryUpsert";
export {
	FORM_CONTROL_SELECTOR,
	REGISTERED_ATS_PLATFORMS,
	buildUniqueSelector,
	detectAdapter,
	detectCaptchaOrLoginWall,
	distillDom,
	type GateDetectionResult,
	isComboboxElement,
	type ReadComboboxValueOptions,
	type ReadFieldValueOptions,
	readComboboxValue,
	readFieldValue,
	readRadioGroupValue,
} from "./domDistiller";
export {
	type ClearScopedAttachmentChipOptions,
	type DeepDomScanContext,
	type HasScopedAttachmentChipOptions,
	MAX_SHADOW_DOM_DEPTH,
	SHADOW_SELECTOR_DELIMITER,
	buildDeepSelector,
	clearScopedAttachmentChip,
	createDeepDomScanContext,
	findElementByIdInRoot,
	hasDocumentAttachmentChip,
	hasScopedAttachmentChip,
	queryDeepSelector,
	queryDeepSelectorAll,
	querySelectorInRoots,
} from "./domUtils";
export {
	type ApplyFieldHighlightsOptions,
	FIELD_HIGHLIGHT_ATTR,
	FIELD_HIGHLIGHT_STYLE_ID,
	type FieldHighlightStatus,
	applyFieldHighlights,
	clearFieldHighlightForElement,
	clearFieldHighlights,
	resolveHighlightTarget,
	setFieldHighlight,
} from "./fieldHighlights";
export {
	type FieldUndoSnapshot,
	type UndoFillResult,
	captureFieldSnapshot,
	undoFillRun,
} from "./fillUndo";
export {
	type CoverLetterPdfEncodeReport,
	type CoverLetterPdfOptions,
	type CoverLetterPdfPayloadReport,
	buildCoverLetterFileName,
	buildCoverLetterPdfPayload,
	buildCoverLetterPdfPayloadWithReport,
	encodeCoverLetterPdfBytes,
	encodeCoverLetterPdfWithReport,
	findUnsupportedPdfCharacters,
	measureHelveticaTextWidthPt,
} from "./coverLetterPdf";
export {
	type CheckboxFillResult,
	attachPdfFromBase64,
	computeCompletionStatus,
	type FieldFillOutcome,
	type FillCompletionStatus,
	type FillFormOptions,
	type FillFormResult,
	type FillProgressEvent,
	fillCheckboxControl,
	fillForm,
	formatDateForField,
	getCanonicalFieldCategory,
	type ParsedProfileDate,
	parseExplicitBoolean,
	parseProfileDate,
	type ResumeFilePayload,
	replaceOrAttachFile,
	resolveProfileValue,
	sanitizeNumericValue,
	selectBestOption,
	selectRadioOption,
	setNativeValue,
	shouldAutoLogApplication,
	type TruncatedFieldInfo,
	type ValueMatchOptions,
	valuesMatchAfterFill,
} from "./humanFiller";
export {
	computeFormStepSignature,
	createMutationWatcher,
	type MutationWatcherHandle,
} from "./mutationWatcher";
export { normalizeLabel } from "./normalizeLabel";
export {
	DEFAULT_OPTION_MATCH_THRESHOLD,
	type OptionCandidate,
	type OptionMatchResult,
	type OptionMatchScore,
	type OptionPolarity,
	type ScoreOptionMatchOptions,
	type SelectBestOptionMatchOptions,
	classifyOptionPolarity,
	containsWholeWord,
	getMonthAliases,
	hasNamedMonthOptionSet,
	hasPolarityConflict,
	hasTextPolarityConflict,
	matchesWholeWord,
	resolveMonthNumber,
	scoreOptionMatch,
	scoreOptionMatchDetailed,
	selectBestOptionMatch,
	startsWithWholeWord,
} from "./optionMatcher";
export {
	DEFAULT_STEP_CONTINUATION_IDLE_TTL_MS,
	createStepContinuationController,
	type StepContinuationCheckInput,
	type StepContinuationController,
	type StepContinuationControllerOptions,
	type StepContinuationFillCompleteInput,
} from "./stepContinuation";
