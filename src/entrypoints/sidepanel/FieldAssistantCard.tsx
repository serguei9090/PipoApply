import {
	AlertCircle,
	BookmarkPlus,
	Check,
	ChevronDown,
	ChevronRight,
	Loader2,
	RefreshCw,
	RotateCcw,
	Sparkles,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card } from "../../components/ui";
import type { DetectedField, DictionaryEntry } from "../../core/schema";

const STANDARD_PROFILE_LABEL_RE =
	/^(first\s*name|last\s*name|full\s*name|legal\s*name|email|e-mail|phone|mobile|telephone|country\s*code|location|city|address|resume|cv|cover\s*letter|linkedin|github|portfolio|website)\b/i;

const OPTIONAL_EEO_LABEL_RE =
	/\b(gender|hispanic|latino|race|ethnicity|veteran|disability|self[- ]?identification|pronouns?|sexual\s*orientation)\b/i;

const TEXT_INPUT_KINDS = new Set<DetectedField["kind"]>(["text", "textarea", "number"]);

function normalizeQuestionLabel(label: string): string {
	return label
		.toLowerCase()
		.replace(/\*/g, "")
		.replace(/[^a-z0-9\s]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function isCustomAssistantField(field: DetectedField): boolean {
	if (field.kind === "file") return false;
	const label = (field.label || field.name || "").replace(/\*/g, "").trim();
	if (!label) return field.required && !field.filled;
	if (field.required && !field.filled) return true;
	return !STANDARD_PROFILE_LABEL_RE.test(label);
}

function isOptionalEeoField(field: DetectedField): boolean {
	if (field.required) return false;
	const label = (field.label || field.name || "").trim();
	return OPTIONAL_EEO_LABEL_RE.test(label);
}

function mentionsCompany(text: string, company?: string): boolean {
	const cleanCompany = (company ?? "").trim();
	if (cleanCompany.length < 3) return false;
	return text.toLowerCase().includes(cleanCompany.toLowerCase());
}

interface FieldAssistantCardProps {
	fields: DetectedField[];
	company?: string;
	dictionaryEntries?: DictionaryEntry[];
	isAutoFilling?: boolean;
	fillGeneration?: number;
	lastEditedFieldId?: string | null;
	lastEditedTick?: number;
	onFocusField: (field: DetectedField) => void;
	onAskPipo: (field: DetectedField) => Promise<{ ok: boolean; text?: string; error?: string }>;
	onSaveField: (field: DetectedField) => Promise<{ ok: boolean; error?: string }>;
	onOpenAiSettings: () => void;
}

export function FieldAssistantCard({
	fields,
	company,
	dictionaryEntries = [],
	isAutoFilling = false,
	fillGeneration = 0,
	lastEditedFieldId = null,
	lastEditedTick = 0,
	onFocusField,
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
	const [aiConfigErrorId, setAiConfigErrorId] = useState<string | null>(null);
	const [showSecondary, setShowSecondary] = useState(false);

	const prevFilledRef = useRef<Map<string, boolean>>(new Map());
	const lastFillGenRef = useRef<number>(fillGeneration);
	const ignoreTransitionsUntilRef = useRef<number>(0);

	const savedLabelSet = useMemo(() => {
		const set = new Set<string>();
		for (const entry of dictionaryEntries) {
			if (entry.normalizedLabel) set.add(entry.normalizedLabel);
		}
		return set;
	}, [dictionaryEntries]);

	// Track ONLY manual user edits (unfilled -> filled). Ignore transitions during Fill Page and its 1.5s trailing scan window.
	useEffect(() => {
		const now = Date.now();
		if (isAutoFilling) {
			ignoreTransitionsUntilRef.current = now + 1500;
		} else if (lastFillGenRef.current !== fillGeneration) {
			lastFillGenRef.current = fillGeneration;
			ignoreTransitionsUntilRef.current = now + 1500;
		}

		if (isAutoFilling || now < ignoreTransitionsUntilRef.current) {
			for (const field of fields) {
				prevFilledRef.current.set(field.fieldId, field.filled);
			}
			return;
		}

		const newlyFilled: string[] = [];
		for (const field of fields) {
			const prev = prevFilledRef.current.get(field.fieldId);
			if (prev === false && field.filled) {
				newlyFilled.push(field.fieldId);
			}
			prevFilledRef.current.set(field.fieldId, field.filled);
		}
		if (newlyFilled.length > 0) {
			setSessionTouchedIds((prev) => {
				const next = new Set(prev);
				for (const id of newlyFilled) next.add(id);
				return next;
			});
		}
	}, [fields, isAutoFilling, fillGeneration]);

	// Surface manually edited already-filled custom fields in the Side Panel for Update / + Save.
	useEffect(() => {
		if (!lastEditedFieldId || lastEditedTick === 0) return;
		if (isAutoFilling || Date.now() < ignoreTransitionsUntilRef.current) return;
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
		const isSessionActive =
			sessionTouchedIds.has(field.fieldId) && !dismissedIds.has(field.fieldId);

		if ((!field.filled && !isEeo) || isSessionActive) {
			primaryFields.push(field);
		} else {
			secondaryFields.push(field);
		}
	}

	// Sort order: 1) Empty required fields FIRST, 2) Newly manually-filled fields, 3) Optional empty fields.
	primaryFields.sort((a, b) => {
		const aMissingReq = a.required && !a.filled ? 0 : 1;
		const bMissingReq = b.required && !b.filled ? 0 : 1;
		if (aMissingReq !== bMissingReq) return aMissingReq - bMissingReq;

		const aNew = sessionTouchedIds.has(a.fieldId) && a.filled ? 0 : 1;
		const bNew = sessionTouchedIds.has(b.fieldId) && b.filled ? 0 : 1;
		if (aNew !== bNew) return aNew - bNew;

		const aEmpty = !a.filled ? 0 : 1;
		const bEmpty = !b.filled ? 0 : 1;
		return aEmpty - bEmpty;
	});

	const missingRequiredCount = primaryFields.filter((f) => f.required && !f.filled).length;

	const handleAskClick = async (field: DetectedField) => {
		setDraftingId(field.fieldId);
		setAiConfigErrorId(null);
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
				const err = res.error ?? "";
				if (
					/api[\s_-]?key|not configured|configure|provider|unauthorized|401|missing key/i.test(err)
				) {
					setAiConfigErrorId(field.fieldId);
				}
			}
		} finally {
			setDraftingId(null);
		}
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
		const draftedText = draftedTextById[field.fieldId];
		const wasDrafted = typeof draftedText === "string";
		const showAskPipo = isTextLike && !field.filled && !wasDrafted;
		const showRedraft = isTextLike && wasDrafted;
		const isDrafting = draftingId === field.fieldId;
		const isSaving = savingId === field.fieldId;
		const savedState = savedStateById[field.fieldId];
		const needsAiConfig = aiConfigErrorId === field.fieldId;
		const isSessionFilled = isPrimary && field.filled && sessionTouchedIds.has(field.fieldId);

		const normLabel = normalizeQuestionLabel(field.label || field.name || "");
		const existsInDictionary = Boolean(normLabel && savedLabelSet.has(normLabel));
		const isNewUnstored = isSessionFilled && !existsInDictionary && !savedState;

		const isCompanySpecific =
			mentionsCompany(field.label || "", company) || mentionsCompany(draftedText ?? "", company);

		return (
			<li
				key={field.fieldId}
				className={`rounded-[var(--radius-sm)] border p-2 space-y-1.5 transition-colors ${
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
							{isNewUnstored ? <Badge variant="primary">New</Badge> : null}
							{savedState === "saved" ? <Badge variant="success">Saved</Badge> : null}
							{savedState === "updated" ? <Badge variant="success">Updated</Badge> : null}
							{!isNewUnstored && !savedState ? (
								<Badge variant={field.filled ? "success" : field.required ? "warning" : "neutral"}>
									{field.filled ? "filled" : field.kind}
								</Badge>
							) : null}
						</div>
					</button>
					{isSessionFilled ? (
						<button
							type="button"
							aria-label="Dismiss field prompt"
							onClick={() => handleDismiss(field.fieldId)}
							className="rounded p-0.5 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer"
						>
							<X className="h-3 w-3" />
						</button>
					) : null}
				</div>

				{isCompanySpecific && (field.filled || wasDrafted) ? (
					<p className="text-[11px] text-[var(--color-warning)]">
						Company-specific ({company}) — avoid saving if not reusable.
					</p>
				) : null}

				<div className="flex flex-wrap items-center gap-1.5">
					{showAskPipo ? (
						needsAiConfig ? (
							<Button
								variant="secondary"
								size="sm"
								onClick={onOpenAiSettings}
								className="!px-2 !py-1 !text-[11px] !text-[var(--color-danger)] !border-[var(--color-danger-border)]"
							>
								Configure AI
							</Button>
						) : (
							<Button
								variant="secondary"
								size="sm"
								disabled={isDrafting}
								leftIcon={
									isDrafting ? (
										<Loader2 className="h-3 w-3 animate-spin text-[var(--color-ai)]" />
									) : (
										<Sparkles className="h-3 w-3 text-[var(--color-ai)]" />
									)
								}
								onClick={() => void handleAskClick(field)}
								className="!px-2 !py-1 !text-[11px]"
							>
								{isDrafting ? "Thinking..." : "Ask Pipo"}
							</Button>
						)
					) : null}

					{showRedraft ? (
						<Button
							variant="secondary"
							size="sm"
							disabled={isDrafting}
							leftIcon={
								isDrafting ? (
									<Loader2 className="h-3 w-3 animate-spin text-[var(--color-ai)]" />
								) : (
									<RotateCcw className="h-3 w-3 text-[var(--color-ai)]" />
								)
							}
							onClick={() => void handleAskClick(field)}
							className="!px-2 !py-1 !text-[11px]"
						>
							{isDrafting ? "Thinking..." : "Redraft"}
						</Button>
					) : null}

					<Button
						variant={isSessionFilled && !savedState ? "primary" : "secondary"}
						size="sm"
						disabled={isSaving}
						leftIcon={
							isSaving ? (
								<Loader2 className="h-3 w-3 animate-spin" />
							) : savedState ? (
								<Check className="h-3 w-3 text-[var(--color-success)]" />
							) : existsInDictionary ? (
								<RefreshCw className="h-3 w-3" />
							) : (
								<BookmarkPlus className="h-3 w-3" />
							)
						}
						onClick={() => void handleSaveClick(field, existsInDictionary)}
						className="!px-2 !py-1 !text-[11px]"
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
				</div>
			</li>
		);
	};

	return (
		<Card
			padding="sm"
			header={
				<div className="flex items-center justify-between gap-2 text-xs font-semibold">
					<div className="flex items-center gap-1.5 text-[var(--color-warning)]">
						<AlertCircle className="h-3.5 w-3.5 shrink-0" />
						<span>
							{missingRequiredCount > 0
								? `Needs Attention (${missingRequiredCount} required)`
								: primaryFields.length > 0
									? `Unmatched Fields (${primaryFields.length})`
									: "All Required Fields Filled"}
						</span>
					</div>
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
						onClick={() => setShowSecondary((prev) => !prev)}
						className="flex w-full items-center justify-between text-xs font-medium text-ink-secondary hover:text-ink cursor-pointer"
					>
						<span>Show filled &amp; optional EEO ({secondaryFields.length})</span>
						{showSecondary ? (
							<ChevronDown className="h-3.5 w-3.5" />
						) : (
							<ChevronRight className="h-3.5 w-3.5" />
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
