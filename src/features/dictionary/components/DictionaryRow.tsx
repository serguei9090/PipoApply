import { Check, Pencil, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge, Button, Input } from "../../../components/ui";
import { normalizeLabel, tokenize } from "../../../core/engine";
import type { DictionaryEntry } from "../../../core/schema";
import { getFieldKindLabel } from "../../../core/ui";

export interface DictionaryRowProps {
	entry: DictionaryEntry;
	onSave: (updated: DictionaryEntry) => boolean | void | Promise<boolean> | Promise<void>;
	onDelete: (entry: DictionaryEntry) => void;
}

export function DictionaryRow({ entry, onSave, onDelete }: DictionaryRowProps) {
	const [editing, setEditing] = useState(false);
	const [label, setLabel] = useState(entry.normalizedLabel);
	const [answerValue, setAnswerValue] = useState(entry.answerValue);

	useEffect(() => {
		if (!editing) {
			setLabel(entry.normalizedLabel);
			setAnswerValue(entry.answerValue);
		}
	}, [editing, entry.normalizedLabel, entry.answerValue]);

	const handleStartEdit = () => {
		setLabel(entry.normalizedLabel);
		setAnswerValue(entry.answerValue);
		setEditing(true);
	};

	const handleSave = async () => {
		const cleanLabel = normalizeLabel(label);
		const trimmedAnswer = answerValue.trim();
		if (!cleanLabel || !trimmedAnswer) return;
		const labelChanged = cleanLabel !== normalizeLabel(entry.normalizedLabel);
		const result = await onSave({
			...entry,
			normalizedLabel: cleanLabel,
			keywords: labelChanged ? tokenize(cleanLabel) : entry.keywords,
			answerValue: trimmedAnswer,
			updatedAt: new Date().toISOString(),
		});
		if (result !== false) {
			setEditing(false);
		}
	};

	const handleCancel = () => {
		setLabel(entry.normalizedLabel);
		setAnswerValue(entry.answerValue);
		setEditing(false);
	};

	if (editing) {
		return (
			<div className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-brand/40 bg-surface p-3 sm:flex-row sm:items-end">
				<div className="flex-1">
					<Input label="Question" value={label} onChange={(e) => setLabel(e.target.value)} />
				</div>
				<div className="flex-1">
					<Input
						label="Saved Answer"
						value={answerValue}
						onChange={(e) => setAnswerValue(e.target.value)}
					/>
				</div>
				<div className="flex items-center gap-1.5">
					<Button
						variant="primary"
						size="sm"
						leftIcon={<Check className="h-3.5 w-3.5" />}
						onClick={handleSave}
						disabled={!normalizeLabel(label) || !answerValue.trim()}
					>
						Save
					</Button>
					<Button
						variant="ghost"
						size="sm"
						leftIcon={<X className="h-3.5 w-3.5" />}
						onClick={handleCancel}
					>
						Cancel
					</Button>
				</div>
			</div>
		);
	}

	return (
		<div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-surface px-3.5 py-2.5">
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="text-sm font-medium text-ink truncate">{entry.normalizedLabel}</span>
					<Badge variant="neutral">{getFieldKindLabel(entry.fieldType)}</Badge>
					<span className="text-xs text-ink-muted">Used {entry.usageCount}×</span>
				</div>
				<p className="mt-0.5 text-xs text-ink-secondary truncate">{entry.answerValue}</p>
			</div>
			<div className="flex items-center gap-1 shrink-0">
				<Button
					variant="ghost"
					size="sm"
					aria-label={`Edit ${entry.normalizedLabel}`}
					leftIcon={<Pencil className="h-3.5 w-3.5" />}
					onClick={handleStartEdit}
				>
					Edit
				</Button>
				<Button
					variant="ghost"
					size="sm"
					aria-label={`Delete ${entry.normalizedLabel}`}
					leftIcon={<Trash2 className="h-3.5 w-3.5" />}
					onClick={() => onDelete(entry)}
				>
					Delete
				</Button>
			</div>
		</div>
	);
}
