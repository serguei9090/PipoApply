import { AlertCircle, BookmarkPlus, Check, Sparkles } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card } from "../../components/ui";
import type { DetectedField } from "../../core/schema";

const STANDARD_PROFILE_LABEL_RE =
	/^(first\s*name|last\s*name|full\s*name|legal\s*name|email|e-mail|phone|mobile|telephone|country\s*code|location|city|address|resume|cv|cover\s*letter|linkedin|github|portfolio|website)\b/i;

const TEXT_INPUT_KINDS = new Set<DetectedField["kind"]>(["text", "textarea", "number"]);

export function isCustomAssistantField(field: DetectedField): boolean {
	if (field.kind === "file") return false;
	const label = (field.label || field.name || "").replace(/\*/g, "").trim();
	if (!label) return field.required && !field.filled;
	if (field.required && !field.filled) return true;
	return !STANDARD_PROFILE_LABEL_RE.test(label);
}

interface FieldAssistantCardProps {
	fields: DetectedField[];
	onFocusField: (field: DetectedField) => void;
	onAskPipo: (field: DetectedField) => Promise<{ ok: boolean; error?: string }>;
	onSaveField: (field: DetectedField) => Promise<{ ok: boolean; error?: string }>;
	onOpenAiSettings: () => void;
}

export function FieldAssistantCard({
	fields,
	onFocusField,
	onAskPipo,
	onSaveField,
	onOpenAiSettings,
}: FieldAssistantCardProps) {
	const [draftingId, setDraftingId] = useState<string | null>(null);
	const [savingId, setSavingId] = useState<string | null>(null);
	const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
	const [aiConfigErrorId, setAiConfigErrorId] = useState<string | null>(null);

	const assistantFields = fields.filter(isCustomAssistantField).sort((a, b) => {
		const aMissingReq = a.required && !a.filled ? 0 : 1;
		const bMissingReq = b.required && !b.filled ? 0 : 1;
		if (aMissingReq !== bMissingReq) return aMissingReq - bMissingReq;
		const aEmpty = !a.filled ? 0 : 1;
		const bEmpty = !b.filled ? 0 : 1;
		return aEmpty - bEmpty;
	});

	if (assistantFields.length === 0) {
		return null;
	}

	const missingRequiredCount = assistantFields.filter((f) => f.required && !f.filled).length;

	const handleAskClick = async (field: DetectedField) => {
		setDraftingId(field.fieldId);
		setAiConfigErrorId(null);
		try {
			const res = await onAskPipo(field);
			if (!res.ok) {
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

	const handleSaveClick = async (field: DetectedField) => {
		setSavingId(field.fieldId);
		try {
			const res = await onSaveField(field);
			if (res.ok) {
				setSavedIds((prev) => new Set(prev).add(field.fieldId));
				window.setTimeout(() => {
					setSavedIds((prev) => {
						const next = new Set(prev);
						next.delete(field.fieldId);
						return next;
					});
				}, 2000);
			}
		} finally {
			setSavingId(null);
		}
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
								? `Form Fields (${missingRequiredCount} required missing)`
								: `Custom Form Fields (${assistantFields.length})`}
						</span>
					</div>
				</div>
			}
		>
			<ul className="space-y-2">
				{assistantFields.map((field) => {
					const isTextLike = TEXT_INPUT_KINDS.has(field.kind);
					const showAskPipo = isTextLike && !field.filled;
					const isDrafting = draftingId === field.fieldId;
					const isSaving = savingId === field.fieldId;
					const isSaved = savedIds.has(field.fieldId);
					const needsAiConfig = aiConfigErrorId === field.fieldId;

					return (
						<li
							key={field.fieldId}
							className="rounded-[var(--radius-sm)] border border-border bg-subtle/40 p-2 space-y-1.5"
						>
							<button
								type="button"
								onClick={() => onFocusField(field)}
								className="flex w-full items-start justify-between gap-2 text-left text-xs text-ink hover:text-brand cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
							>
								<span className="line-clamp-2 font-medium leading-snug">
									{field.label || field.name || field.fieldId}
								</span>
								<Badge variant={field.filled ? "success" : field.required ? "warning" : "neutral"}>
									{field.filled ? "filled" : field.kind}
								</Badge>
							</button>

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
											leftIcon={<Sparkles className="h-3 w-3 text-[var(--color-ai)]" />}
											onClick={() => void handleAskClick(field)}
											className="!px-2 !py-1 !text-[11px]"
										>
											{isDrafting ? "Drafting..." : "Ask Pipo"}
										</Button>
									)
								) : null}

								<Button
									variant="secondary"
									size="sm"
									disabled={isSaving || isSaved}
									leftIcon={
										isSaved ? (
											<Check className="h-3 w-3 text-[var(--color-success)]" />
										) : (
											<BookmarkPlus className="h-3 w-3 text-brand" />
										)
									}
									onClick={() => void handleSaveClick(field)}
									className="!px-2 !py-1 !text-[11px]"
								>
									{isSaved ? "Saved" : isSaving ? "Saving..." : "+ Save"}
								</Button>
							</div>
						</li>
					);
				})}
			</ul>
		</Card>
	);
}
