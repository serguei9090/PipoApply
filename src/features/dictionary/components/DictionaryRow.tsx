import { Check, Pencil, Trash2, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Badge, Button, Input, Select, Textarea } from "../../../components/ui";
import { normalizeLabel, tokenize } from "../../../core/engine";
import type { DictionaryEntry, DictionaryFieldType } from "../../../core/schema";
import { getFieldKindLabel } from "../../../core/ui";

export const DICTIONARY_FIELD_TYPE_OPTIONS: Array<{ value: DictionaryFieldType; label: string }> = (
	["text", "select", "combobox", "radio", "checkbox", "number", "date", "textarea"] as const
).map((value) => ({
	value,
	label: getFieldKindLabel(value),
}));

const LONG_ANSWER_CHAR_THRESHOLD = 100;

export interface DictionaryRowProps {
	entry: DictionaryEntry;
	onSave: (
		updated: DictionaryEntry,
	) => boolean | string | void | Promise<boolean | string> | Promise<void>;
	onDelete: (entry: DictionaryEntry) => void;
	disabled?: boolean;
	editButtonRefCallback?: (el: HTMLButtonElement | null) => void;
}

export function DictionaryRow({
	entry,
	onSave,
	onDelete,
	disabled = false,
	editButtonRefCallback,
}: DictionaryRowProps) {
	const [editing, setEditing] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [isOverflowing, setIsOverflowing] = useState(false);
	const [label, setLabel] = useState(entry.normalizedLabel);
	const [answerValue, setAnswerValue] = useState(entry.answerValue);
	const [fieldType, setFieldType] = useState<DictionaryFieldType>(entry.fieldType);
	const [labelError, setLabelError] = useState<string | null>(null);
	const [answerError, setAnswerError] = useState<string | null>(null);
	const answerRef = useRef<HTMLParagraphElement | null>(null);
	const questionInputRef = useRef<HTMLInputElement>(null);
	const answerInputRef = useRef<HTMLInputElement>(null);
	const answerTextareaRef = useRef<HTMLTextAreaElement>(null);
	const editButtonRef = useRef<HTMLButtonElement>(null);
	const wasEditingRef = useRef(false);

	useEffect(() => {
		if (editing) {
			wasEditingRef.current = true;
			questionInputRef.current?.focus();
			questionInputRef.current?.select();
		} else if (wasEditingRef.current) {
			wasEditingRef.current = false;
			editButtonRef.current?.focus();
		}
	}, [editing]);

	useEffect(() => {
		if (!editing) {
			setLabel(entry.normalizedLabel);
			setAnswerValue(entry.answerValue);
			setFieldType(entry.fieldType);
		}
	}, [editing, entry.normalizedLabel, entry.answerValue, entry.fieldType]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: re-measure overflow when answer text changes
	useEffect(() => {
		if (editing || expanded) return;
		const el = answerRef.current;
		if (!el) return;

		const measure = () => {
			setIsOverflowing(el.scrollWidth > el.clientWidth);
		};
		measure();

		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [editing, expanded, entry.answerValue]);

	const isBusy = disabled || submitting;
	const isMultiline = fieldType === "textarea" || answerValue.includes("\n");
	const punctuationOnlyLabelError =
		label.trim().length > 0 && !normalizeLabel(label)
			? "Question must include at least one letter or number."
			: null;
	const effectiveLabelError = labelError ?? punctuationOnlyLabelError;
	const canExpand =
		entry.answerValue.includes("\n") ||
		entry.answerValue.length > LONG_ANSWER_CHAR_THRESHOLD ||
		isOverflowing;

	const handleStartEdit = () => {
		if (isBusy) return;
		setLabel(entry.normalizedLabel);
		setAnswerValue(entry.answerValue);
		setFieldType(entry.fieldType);
		setLabelError(null);
		setAnswerError(null);
		setEditing(true);
	};

	const handleSave = async () => {
		if (isBusy) return;
		const trimmedLabel = label.trim();
		const cleanLabel = normalizeLabel(label);
		const trimmedAnswer = answerValue.trim();

		const nextLabelError = !trimmedLabel
			? "Question is required."
			: !cleanLabel
				? "Question must include at least one letter or number."
				: null;
		const nextAnswerError = !trimmedAnswer ? "Saved answer is required." : null;

		if (nextLabelError || nextAnswerError) {
			setLabelError(nextLabelError);
			setAnswerError(nextAnswerError);
			if (nextLabelError) {
				questionInputRef.current?.focus();
			} else if (isMultiline) {
				answerTextareaRef.current?.focus();
			} else {
				answerInputRef.current?.focus();
			}
			return;
		}

		setLabelError(null);
		setAnswerError(null);
		const labelChanged = cleanLabel !== normalizeLabel(entry.normalizedLabel);
		setSubmitting(true);
		try {
			const result = await onSave({
				...entry,
				normalizedLabel: cleanLabel,
				keywords: labelChanged ? tokenize(cleanLabel) : entry.keywords,
				answerValue: trimmedAnswer,
				fieldType,
				updatedAt: new Date().toISOString(),
			});
			if (typeof result === "string" && result.trim().length > 0) {
				setLabelError(result);
				questionInputRef.current?.focus();
				return;
			}
			if (result !== false) {
				setEditing(false);
			}
		} finally {
			setSubmitting(false);
		}
	};

	const handleCancel = () => {
		if (isBusy) return;
		setLabel(entry.normalizedLabel);
		setAnswerValue(entry.answerValue);
		setFieldType(entry.fieldType);
		setLabelError(null);
		setAnswerError(null);
		setEditing(false);
	};

	const handleSingleLineKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Escape") {
			e.preventDefault();
			handleCancel();
		} else if (e.key === "Enter") {
			e.preventDefault();
			void handleSave();
		}
	};

	const handleSelectKeyDown = (e: KeyboardEvent<HTMLSelectElement>) => {
		if (e.key === "Escape") {
			e.preventDefault();
			handleCancel();
		}
	};

	const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Escape") {
			e.preventDefault();
			handleCancel();
		} else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			void handleSave();
		}
	};

	if (editing) {
		return (
			<div className="space-y-3 rounded-[var(--radius-md)] border-2 border-brand bg-surface p-3.5">
				<div className="flex flex-col gap-3 sm:flex-row">
					<div className="min-w-0 flex-1">
						<Input
							ref={questionInputRef}
							label="Question"
							value={label}
							onChange={(e) => {
								setLabel(e.target.value);
								if (labelError) setLabelError(null);
							}}
							onKeyDown={handleSingleLineKeyDown}
							error={effectiveLabelError ?? undefined}
							disabled={isBusy}
						/>
					</div>
					<div className="w-full shrink-0 sm:w-44">
						<Select
							label="Type"
							value={fieldType}
							options={DICTIONARY_FIELD_TYPE_OPTIONS}
							onChange={(e) => {
								setFieldType(e.target.value as DictionaryFieldType);
								if (labelError) setLabelError(null);
								if (answerError) setAnswerError(null);
							}}
							onKeyDown={handleSelectKeyDown}
							disabled={isBusy}
						/>
					</div>
				</div>
				<div>
					{isMultiline ? (
						<Textarea
							ref={answerTextareaRef}
							label="Saved Answer"
							rows={3}
							value={answerValue}
							onChange={(e) => {
								setAnswerValue(e.target.value);
								if (answerError) setAnswerError(null);
							}}
							onKeyDown={handleTextareaKeyDown}
							error={answerError ?? undefined}
							disabled={isBusy}
						/>
					) : (
						<Input
							ref={answerInputRef}
							label="Saved Answer"
							value={answerValue}
							onChange={(e) => {
								setAnswerValue(e.target.value);
								if (answerError) setAnswerError(null);
							}}
							onKeyDown={handleSingleLineKeyDown}
							error={answerError ?? undefined}
							disabled={isBusy}
						/>
					)}
				</div>
				<div className="flex flex-wrap items-center justify-end gap-2">
					<span className="mr-auto text-xs text-ink-muted">
						{isMultiline
							? "Cmd/Ctrl+Enter to save · Esc to cancel"
							: "Enter to save · Esc to cancel"}
					</span>
					<Button
						variant="ghost"
						size="sm"
						leftIcon={<X className="h-3.5 w-3.5" />}
						onClick={handleCancel}
						disabled={isBusy}
					>
						Cancel
					</Button>
					<Button
						variant="primary"
						size="sm"
						leftIcon={<Check className="h-3.5 w-3.5" />}
						onClick={() => void handleSave()}
						disabled={isBusy}
					>
						Save
					</Button>
				</div>
			</div>
		);
	}

	return (
		<div className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-surface px-3.5 py-2.5">
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-sm font-medium text-ink truncate">{entry.normalizedLabel}</span>
					<Badge variant="neutral">{getFieldKindLabel(entry.fieldType)}</Badge>
					<span className="text-xs text-ink-muted">Used {entry.usageCount}×</span>
				</div>
				<div className="mt-1">
					<p
						ref={answerRef}
						className={`text-xs text-ink-secondary ${
							expanded ? "whitespace-pre-wrap wrap-break-word leading-relaxed" : "truncate"
						}`}
					>
						{entry.answerValue}
					</p>
					{canExpand ? (
						<button
							type="button"
							aria-expanded={expanded}
							onClick={() => setExpanded((prev) => !prev)}
							className="mt-1 rounded text-xs font-medium text-brand hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							{expanded ? "Show less" : "Show more"}
						</button>
					) : null}
				</div>
			</div>
			<div className="flex items-center gap-1 shrink-0">
				<Button
					ref={(el) => {
						editButtonRef.current = el;
						editButtonRefCallback?.(el);
					}}
					variant="ghost"
					size="sm"
					aria-label={`Edit ${entry.normalizedLabel}`}
					leftIcon={<Pencil className="h-3.5 w-3.5" />}
					onClick={handleStartEdit}
					disabled={isBusy}
				>
					Edit
				</Button>
				<Button
					variant="ghost"
					size="sm"
					aria-label={`Delete ${entry.normalizedLabel}`}
					leftIcon={<Trash2 className="h-3.5 w-3.5" />}
					onClick={() => onDelete(entry)}
					disabled={isBusy}
				>
					Delete
				</Button>
			</div>
		</div>
	);
}
