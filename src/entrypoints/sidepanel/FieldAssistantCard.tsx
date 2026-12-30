import {
	BookmarkPlus,
	Check,
	ChevronDown,
	ChevronRight,
	CircleAlert,
	CircleCheck,
	Info,
	LoaderCircle,
	RefreshCw,
	RotateCcw,
	Sparkles,
	X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, ExpandableText } from "../../components/ui";
import { isActionableAiError } from "../../core/ai";
import {
	STANDARD_PROFILE_LABEL_RE,
	formatAttentionReason,
	formatManualGuidance,
	formatReviewValuePreview,
	getAttentionSummary,
	isFieldNeedingReview,
	isMissingRequiredField,
	mentionsCompany,
} from "../../core/engine";
import { normalizeLabel } from "../../core/engine/normalizeLabel";
import type { DetectedField, DictionaryEntry } from "../../core/schema";
import { getFieldKindLabel } from "../../core/ui";

const OPTIONAL_EEO_LABEL_RE =
	/\b(gender|hispanic|latino|race|ethnicity|veteran|disability|self[- ]?identification|pronouns?|sexual\s*orientation)\b/i;

const COVER_LETTER_LABEL_RE = /\bcover\s*letter\b/i;

const TEXT_INPUT_KINDS = new Set<DetectedField["kind"]>(["text", "textarea", "number"]);

export function isCustomAssistantField(field: DetectedField): boolean {
	if (isFieldNeedingReview(field)) return true;
	if (isMissingRequiredField(field)) return true;
	if (field.needsManual) return true;
	if (field.kind === "file") return false;
	const label = (field.label || field.name || "").replace(/\*/g, "").trim();
	if (!label) return false;
	if ((field.kind === "textarea" || field.kind === "text") && COVER_LETTER_LABEL_RE.test(label)) {
		return true;
	}
	return !STANDARD_PROFILE_LABEL_RE.test(label);
}

function isOptionalEeoField(field: DetectedField): boolean {
	if (field.required) return false;
	const label = (field.label || field.name || "").trim();
	return OPTIONAL_EEO_LABEL_RE.test(label);
}

interface FieldAssistantCardProps {
	fields: DetectedField[];
	company?: string;
	dictionaryEntries?: DictionaryEntry[];
	aiConfigured?: boolean;
	isAutoFilling?: boolean;
	lastEditedFieldId?: string | null;
	lastEditedTick?: number;
	onFocusField: (field: DetectedField) => void;
	onConfirmField?: (field: DetectedField) => void;
	onAskPipo: (
		field: DetectedField,
	) => Promise<{ ok: boolean; text?: string; error?: string; code?: string }>;
	onSaveField: (field: DetectedField) => Promise<{ ok: boolean; error?: string }>;
	onOpenAiSettings: () => void;
}

export function FieldAssistantCard({
	fields,
	company,
	dictionaryEntries = [],
	aiConfigured = false,
	isAutoFilling = false,
	lastEditedFieldId = null,
	lastEditedTick = 0,
	onFocusField,
	onConfirmField,
	onAskPipo,
	onSaveField,
	onOpenAiSettings,
}: FieldAssistantCardProps) {
	const [draftingId, setDraftingId] = useState<string | null>(null);
	const [savingId, setSavingId] = useState<string | null>(null);
	const [savedStateById, setSavedStateById] = useState<Record<string, "saved" | "updated">>({});
	const [draftedTextById, setDraftedTextById] = useState<Record<string, string>>({});
	const [sessionTouchedIds, setSessionTouchedIds] = useState<Set<string>>(new Set());
	const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
	const [fieldErrorById, setFieldErrorById] = useState<
		Record<string, { message: string; actionable: boolean }>
	>({});
	const [showSecondary, setShowSecondary] = useState(false);

	const savedLabelSet = useMemo(() => {
		const set = new Set<string>();
		for (const entry of dictionaryEntries) {
			if (entry.normalizedLabel) set.add(entry.normalizedLabel);
		}
		return set;
	}, [dictionaryEntries]);

	useEffect(() => {
		if (!aiConfigured) return;
		setFieldErrorById((prev) => {
			const entries = Object.entries(prev).filter(([, err]) => !err.actionable);
			if (entries.length === Object.keys(prev).length) return prev;
			return Object.fromEntries(entries);
		});
	}, [aiConfigured]);

	// Surface ONLY real human edits (event.isTrusted === true) in the Side Panel for Update / + Save.
	useEffect(() => {
		if (!lastEditedFieldId || lastEditedTick === 0 || isAutoFilling) return;
		setSessionTouchedIds((prev) => new Set(prev).add(lastEditedFieldId));
		setDismissedIds((prev) => {
			const next = new Set(prev);
			next.delete(lastEditedFieldId);
			return next;
		});
		setSavedStateById((prev) => {
			if (!prev[lastEditedFieldId]) return prev;
			const next = { ...prev };
			delete next[lastEditedFieldId];
			return next;
		});
	}, [lastEditedFieldId, lastEditedTick, isAutoFilling]);

	const customFields = fields.filter(isCustomAssistantField);
	if (customFields.length === 0) {
		return null;
	}

	const primaryFields: DetectedField[] = [];
	const secondaryFields: DetectedField[] = [];

	for (const field of customFields) {
		const isEeo = isOptionalEeoField(field);
		const needsReview = isFieldNeedingReview(field);
		const missingRequired = isMissingRequiredField(field);
		const needsManual = Boolean(field.needsManual);
		const isSessionActive =
			sessionTouchedIds.has(field.fieldId) && !dismissedIds.has(field.fieldId);

		if (
			needsReview ||
			missingRequired ||
			needsManual ||
			(!field.filled && !isEeo) ||
			isSessionActive
		) {
			primaryFields.push(field);
		} else {
			secondaryFields.push(field);
		}
	}

	// Sort order: 1) Uncertain fills needing review FIRST, 2) Missing required fields (incl. files), 3) Optional manual-entry fields, 4) Newly manually-filled fields, 5) Optional empty fields.
	primaryFields.sort((a, b) => {
		const aReview = isFieldNeedingReview(a) ? 0 : 1;
		const bReview = isFieldNeedingReview(b) ? 0 : 1;
		if (aReview !== bReview) return aReview - bReview;

		const aMissingReq = isMissingRequiredField(a) ? 0 : 1;
		const bMissingReq = isMissingRequiredField(b) ? 0 : 1;
		if (aMissingReq !== bMissingReq) return aMissingReq - bMissingReq;

		const aManual = a.needsManual ? 0 : 1;
		const bManual = b.needsManual ? 0 : 1;
		if (aManual !== bManual) return aManual - bManual;

		const aNew = sessionTouchedIds.has(a.fieldId) && a.filled ? 0 : 1;
		const bNew = sessionTouchedIds.has(b.fieldId) && b.filled ? 0 : 1;
		if (aNew !== bNew) return aNew - bNew;

		const aEmpty = !a.filled ? 0 : 1;
		const bEmpty = !b.filled ? 0 : 1;
		return aEmpty - bEmpty;
	});

	const attention = getAttentionSummary(fields);
	const attentionCount = attention.attentionCount;

	const handleAskClick = async (field: DetectedField) => {
		setDraftingId(field.fieldId);
		setFieldErrorById((prev) => {
			if (!prev[field.fieldId]) return prev;
			const next = { ...prev };
			delete next[field.fieldId];
			return next;
		});
		try {
			const res = await onAskPipo(field);
			if (res.ok) {
				setSessionTouchedIds((prev) => new Set(prev).add(field.fieldId));
				setDismissedIds((prev) => {
					const next = new Set(prev);
					next.delete(field.fieldId);
					return next;
				});
				if (res.text) {
					setDraftedTextById((prev) => ({ ...prev, [field.fieldId]: res.text as string }));
				}
			} else {
				const message = res.error ?? "AI drafting failed.";
				const actionable = isActionableAiError(message, res.code);
				setFieldErrorById((prev) => ({
					...prev,
					[field.fieldId]: { message, actionable },
				}));
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : "AI drafting failed.";
			const actionable = isActionableAiError(message);
			setFieldErrorById((prev) => ({
				...prev,
				[field.fieldId]: { message, actionable },
			}));
		} finally {
			setDraftingId(null);
		}
	};

	const handleDismissFieldError = (fieldId: string) => {
		setFieldErrorById((prev) => {
			if (!prev[fieldId]) return prev;
			const next = { ...prev };
			delete next[fieldId];
			return next;
		});
	};

	const handleSaveClick = async (field: DetectedField, existsInDictionary: boolean) => {
		setSavingId(field.fieldId);
		try {
			const res = await onSaveField(field);
			if (res.ok) {
				setSavedStateById((prev) => ({
					...prev,
					[field.fieldId]: existsInDictionary ? "updated" : "saved",
				}));
			}
		} finally {
			setSavingId(null);
		}
	};

	const handleDismiss = (fieldId: string) => {
		setDismissedIds((prev) => new Set(prev).add(fieldId));
	};

	const renderFieldRow = (field: DetectedField, isPrimary: boolean) => {
		const isTextLike = TEXT_INPUT_KINDS.has(field.kind);
		const needsReview = isFieldNeedingReview(field);
		const missingRequired = isMissingRequiredField(field);
		const needsManual = Boolean(field.needsManual);
		const isMissingFile = missingRequired && field.kind === "file";
		const draftedText = draftedTextById[field.fieldId];
		const wasDrafted = typeof draftedText === "string" || field.fillSource === "ai";
		const showAskPipo = aiConfigured && isTextLike && !field.filled && !wasDrafted;
		const showRedraft = aiConfigured && isTextLike && wasDrafted;
		const isDrafting = draftingId === field.fieldId;
		const isSaving = savingId === field.fieldId;
		const savedState = savedStateById[field.fieldId];
		const fieldError = fieldErrorById[field.fieldId];
		const isSessionFilled =
			isPrimary &&
			field.filled &&
			!needsReview &&
			!needsManual &&
			sessionTouchedIds.has(field.fieldId);

		const normLabel = normalizeLabel(field.label || field.name || "");
		const existsInDictionary = Boolean(normLabel && savedLabelSet.has(normLabel));
		const isNewUnstored = isSessionFilled && !existsInDictionary && !savedState;

		const isCoverLetterTextField = COVER_LETTER_LABEL_RE.test(field.label || field.name || "");
		const isCompanySpecific =
			!isCoverLetterTextField &&
			(mentionsCompany(field.label || "", company) || mentionsCompany(draftedText ?? "", company));

		const redraftButton = showRedraft ? (
			<Button
				variant="ai"
				size="sm"
				disabled={isDrafting}
				leftIcon={
					isDrafting ? (
						<LoaderCircle className="h-3 w-3 animate-spin" />
					) : (
						<RotateCcw className="h-3 w-3" />
					)
				}
				onClick={() => void handleAskClick(field)}
				className="h-7! px-2.5! text-[11px]!"
			>
				{isDrafting ? "Thinking..." : "Redraft"}
			</Button>
		) : null;

		return (
			<li
				key={field.fieldId}
				className={`rounded-[var(--radius-sm)] border p-2.5 space-y-2 transition-colors ${
					isSessionFilled
						? "border-brand/40 bg-[var(--color-primary-soft)]"
						: "border-border bg-subtle/40"
				}`}
			>
				<div className="flex items-start justify-between gap-1.5">
					<button
						type="button"
						onClick={() => onFocusField(field)}
						className="flex flex-1 items-start justify-between gap-2 text-left text-xs text-ink hover:text-brand cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						<span className="line-clamp-2 font-medium leading-snug">
							{field.label || field.name || field.fieldId}
						</span>
						<div className="flex shrink-0 items-center gap-1">
							{needsReview ? (
								<Badge variant="warning">
									{field.attentionReason === "truncated" ? "Truncated" : "Needs review"}
								</Badge>
							) : needsManual ? (
								<Badge variant="warning">
									{field.attentionReason === "value_mismatch" ? "Check value" : "Manual entry"}
								</Badge>
							) : isMissingFile ? (
								<Badge variant="warning">Required file</Badge>
							) : missingRequired ? (
								<Badge variant="warning">Required</Badge>
							) : isNewUnstored ? (
								<Badge variant="primary">New</Badge>
							) : savedState === "saved" ? (
								<Badge variant="success">Saved</Badge>
							) : savedState === "updated" ? (
								<Badge variant="success">Updated</Badge>
							) : (
								<Badge variant={field.filled ? "success" : "neutral"}>
									{field.filled ? "Filled" : getFieldKindLabel(field.kind)}
								</Badge>
							)}
						</div>
					</button>
					{isSessionFilled ? (
						<button
							type="button"
							aria-label="Dismiss field prompt"
							onClick={() => handleDismiss(field.fieldId)}
							className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<X className="h-3 w-3" aria-hidden="true" />
						</button>
					) : null}
				</div>

				{needsReview ? (
					<ExpandableText
						text={`${formatReviewValuePreview(field)} (${formatAttentionReason(field)})`}
						textClassName="text-[11px] text-ink-secondary"
					/>
				) : needsManual ? (
					<p className="text-[11px] text-[var(--color-warning)] [overflow-wrap:anywhere]">
						{formatManualGuidance(field)}
					</p>
				) : null}

				{isCompanySpecific && (field.filled || wasDrafted) && !needsReview && !needsManual ? (
					<p className="text-[11px] text-[var(--color-warning)]">
						Company-specific ({company}) — avoid saving if not reusable.
					</p>
				) : null}

				{fieldError ? (
					<div
						role="alert"
						className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-2.5 py-2 text-[11px] text-[var(--color-danger)]"
					>
						<div className="min-w-0 flex-1 space-y-1.5">
							<p className="leading-relaxed">{fieldError.message}</p>
							{fieldError.actionable ? (
								<div>
									<Button
										variant="secondary"
										size="xs"
										onClick={onOpenAiSettings}
										className="h-6! px-2! text-[11px]!"
									>
										Configure AI
									</Button>
								</div>
							) : null}
						</div>
						<button
							type="button"
							aria-label="Dismiss error"
							onClick={() => handleDismissFieldError(field.fieldId)}
							className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded p-1 text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<X className="h-3.5 w-3.5" aria-hidden="true" />
						</button>
					</div>
				) : null}

				<div className="flex flex-wrap items-center gap-1.5">
					{needsReview ? (
						<>
							{onConfirmField ? (
								<Button
									variant="primary"
									size="sm"
									onClick={() => onConfirmField(field)}
									className="h-7! px-2.5! text-[11px]!"
								>
									Confirm
								</Button>
							) : null}
							{redraftButton}
							<Button
								variant="secondary"
								size="sm"
								onClick={() => onFocusField(field)}
								className="h-7! px-2.5! text-[11px]!"
							>
								Edit
							</Button>
						</>
					) : (
						<>
							{showAskPipo ? (
								<Button
									variant="ai"
									size="sm"
									disabled={isDrafting}
									leftIcon={
										isDrafting ? (
											<LoaderCircle className="h-3 w-3 animate-spin" />
										) : (
											<Sparkles className="h-3 w-3" />
										)
									}
									onClick={() => void handleAskClick(field)}
									className="h-7! px-2.5! text-[11px]!"
								>
									{isDrafting ? "Thinking..." : "Ask Pipo"}
								</Button>
							) : null}

							{redraftButton}

							{missingRequired || needsManual ? (
								<Button
									variant="secondary"
									size="sm"
									onClick={() => onFocusField(field)}
									className="h-7! px-2.5! text-[11px]!"
								>
									Jump to field
								</Button>
							) : null}

							{field.filled && field.kind !== "file" && !needsManual && !isCoverLetterTextField ? (
								<Button
									variant={isSessionFilled && !savedState ? "primary" : "secondary"}
									size="sm"
									disabled={isSaving}
									leftIcon={
										isSaving ? (
											<LoaderCircle className="h-3 w-3 animate-spin" />
										) : savedState ? (
											<Check className="h-3 w-3 text-[var(--color-success)]" />
										) : existsInDictionary ? (
											<RefreshCw className="h-3 w-3" />
										) : (
											<BookmarkPlus className="h-3 w-3" />
										)
									}
									onClick={() => void handleSaveClick(field, existsInDictionary)}
									className="h-7! px-2.5! text-[11px]!"
								>
									{isSaving
										? existsInDictionary
											? "Updating..."
											: "Saving..."
										: savedState === "updated"
											? "Updated"
											: savedState === "saved"
												? "Saved"
												: existsInDictionary
													? "Update"
													: "+ Save"}
								</Button>
							) : null}
						</>
					)}
				</div>
			</li>
		);
	};

	const unfilledPrimaryCount = primaryFields.filter((f) => !f.filled).length;

	return (
		<Card
			padding="sm"
			header={
				<div className="flex items-center justify-between gap-2 text-xs font-semibold">
					{attentionCount > 0 ? (
						<div
							className="flex items-center gap-1.5 text-[var(--color-warning)]"
							data-testid="field-assistant-header"
							data-state="attention"
						>
							<CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							<span>Needs Attention ({attentionCount})</span>
						</div>
					) : unfilledPrimaryCount > 0 ? (
						<div
							className="flex items-center gap-1.5 text-ink-secondary"
							data-testid="field-assistant-header"
							data-state="unmatched"
						>
							<Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							<span>Unmatched Fields ({unfilledPrimaryCount})</span>
						</div>
					) : primaryFields.length > 0 ? (
						<div
							className="flex items-center gap-1.5 text-brand"
							data-testid="field-assistant-header"
							data-state="saveable"
						>
							<BookmarkPlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							<span>Ready to Save ({primaryFields.length})</span>
						</div>
					) : (
						<div
							className="flex items-center gap-1.5 text-[var(--color-success)]"
							data-testid="field-assistant-header"
							data-state="complete"
						>
							<CircleCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							<span>All Required Fields Filled</span>
						</div>
					)}
				</div>
			}
		>
			{primaryFields.length > 0 ? (
				<ul className="space-y-2">{primaryFields.map((f) => renderFieldRow(f, true))}</ul>
			) : (
				<p className="text-xs text-ink-muted">No unfilled custom fields remaining on this page.</p>
			)}

			{secondaryFields.length > 0 ? (
				<div className="mt-2.5 border-t border-border pt-2">
					<button
						type="button"
						aria-expanded={showSecondary}
						onClick={() => setShowSecondary((prev) => !prev)}
						className="flex w-full items-center justify-between rounded text-xs font-medium text-ink-secondary hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						<span>Show filled &amp; optional EEO ({secondaryFields.length})</span>
						{showSecondary ? (
							<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
						) : (
							<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
						)}
					</button>
					{showSecondary ? (
						<ul className="mt-2 space-y-2">
							{secondaryFields.map((f) => renderFieldRow(f, false))}
						</ul>
					) : null}
				</div>
			) : null}
		</Card>
	);
}
