import { BookOpen, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import { Button, Card, Input, Select, Toast, type ToastVariant } from "../../../components/ui";
import { normalizeLabel, tokenize } from "../../../core/engine";
import type { DictionaryEntry, DictionaryFieldType, DictionaryStore } from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { getFieldKindLabel } from "../../../core/ui";
import { DictionaryRow } from "./DictionaryRow";

export interface DictionaryViewProps {
	dictionary: DictionaryStore;
	onDictionaryChange: (next: DictionaryStore) => void;
}

const FIELD_TYPE_OPTIONS: Array<{ value: DictionaryFieldType; label: string }> = (
	["text", "select", "combobox", "radio", "checkbox", "number", "date", "textarea"] as const
).map((value) => ({
	value,
	label: getFieldKindLabel(value),
}));

export function DictionaryView({ dictionary, onDictionaryChange }: DictionaryViewProps) {
	const [query, setQuery] = useState("");
	const [newLabel, setNewLabel] = useState("");
	const [newAnswer, setNewAnswer] = useState("");
	const [newType, setNewType] = useState<DictionaryFieldType>("text");
	const [pendingDelete, setPendingDelete] = useState<DictionaryEntry | null>(null);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return dictionary.entries;
		return dictionary.entries.filter(
			(e) =>
				e.normalizedLabel.toLowerCase().includes(q) ||
				e.answerValue.toLowerCase().includes(q) ||
				e.keywords.some((k) => k.toLowerCase().includes(q)),
		);
	}, [dictionary.entries, query]);

	const persist = async (
		entries: DictionaryEntry[],
		message: string,
		variant: ToastVariant = "success",
	) => {
		const next: DictionaryStore = { ...dictionary, entries };
		await localStore.setDictionary(next);
		onDictionaryChange(next);
		setToast({ message, variant });
	};

	const handleAdd = async () => {
		const cleanLabel = normalizeLabel(newLabel);
		const cleanAnswer = newAnswer.trim();
		if (!cleanLabel || !cleanAnswer) return;

		const keywords = tokenize(cleanLabel);
		const now = new Date().toISOString();
		const existingIndex = dictionary.entries.findIndex(
			(e) => normalizeLabel(e.normalizedLabel) === cleanLabel && e.fieldType === newType,
		);

		if (existingIndex >= 0) {
			const existing = dictionary.entries[existingIndex];
			if (!existing) return;
			const updatedEntry: DictionaryEntry = {
				...existing,
				normalizedLabel: cleanLabel,
				answerValue: cleanAnswer,
				keywords:
					keywords.length > 0
						? Array.from(new Set([...existing.keywords, ...keywords]))
						: existing.keywords,
				updatedAt: now,
			};
			const next = dictionary.entries.map((e, i) => (i === existingIndex ? updatedEntry : e));
			await persist(next, "Updated existing dictionary entry.");
			setNewLabel("");
			setNewAnswer("");
			return;
		}

		const entry: DictionaryEntry = {
			id: `dict-${Date.now()}`,
			normalizedLabel: cleanLabel,
			keywords,
			answerValue: cleanAnswer,
			fieldType: newType,
			createdAt: now,
			usageCount: 0,
		};

		await persist([entry, ...dictionary.entries], "Added dictionary entry.");
		setNewLabel("");
		setNewAnswer("");
	};

	const handleUpdate = async (updated: DictionaryEntry): Promise<boolean> => {
		const targetLabel = normalizeLabel(updated.normalizedLabel);
		const hasDuplicate = dictionary.entries.some(
			(e) =>
				e.id !== updated.id &&
				normalizeLabel(e.normalizedLabel) === targetLabel &&
				e.fieldType === updated.fieldType,
		);
		if (hasDuplicate) {
			setToast({
				message: `An entry for "${targetLabel}" (${getFieldKindLabel(updated.fieldType)}) already exists.`,
				variant: "warning",
			});
			return false;
		}

		const next = dictionary.entries.map((e) => (e.id === updated.id ? updated : e));
		await persist(next, "Updated dictionary entry.");
		return true;
	};

	const handleConfirmDelete = async () => {
		if (!pendingDelete) return;
		const next = dictionary.entries.filter((e) => e.id !== pendingDelete.id);
		await persist(next, "Deleted dictionary entry.");
		setPendingDelete(null);
	};

	return (
		<div className="space-y-5">
			<PageHeader
				title="Q&A Dictionary"
				subtitle="Saved answers automatically matched to recurring application questions."
			/>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<Card header={<h2 className="text-sm font-semibold text-ink">Add Saved Answer</h2>}>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
					<div className="sm:col-span-5">
						<Input
							label="Question"
							value={newLabel}
							onChange={(e) => setNewLabel(e.target.value)}
							placeholder="how did you hear about us"
						/>
					</div>
					<div className="sm:col-span-4">
						<Input
							label="Answer"
							value={newAnswer}
							onChange={(e) => setNewAnswer(e.target.value)}
							placeholder="LinkedIn"
						/>
					</div>
					<div className="sm:col-span-2">
						<Select
							label="Type"
							value={newType}
							options={FIELD_TYPE_OPTIONS}
							onChange={(e) => setNewType(e.target.value as DictionaryFieldType)}
						/>
					</div>
					<div className="sm:col-span-1">
						<Button
							variant="primary"
							size="md"
							fullWidth
							aria-label="Add dictionary entry"
							onClick={handleAdd}
							disabled={!normalizeLabel(newLabel) || !newAnswer.trim()}
						>
							<Plus className="h-4 w-4" />
						</Button>
					</div>
				</div>
			</Card>

			<Input
				aria-label="Search saved questions or answers"
				placeholder="Search saved questions or answers..."
				value={query}
				onChange={(e) => setQuery(e.target.value)}
			/>

			{filtered.length === 0 ? (
				<EmptyState
					icon={<BookOpen className="h-5 w-5" />}
					title={dictionary.entries.length === 0 ? "No saved answers yet" : "No matches found"}
					description="Use the form above or click '+ Save' next to any filled field on a job portal."
				/>
			) : (
				<div className="space-y-2">
					{filtered.map((entry) => (
						<DictionaryRow
							key={entry.id}
							entry={entry}
							onSave={handleUpdate}
							onDelete={setPendingDelete}
						/>
					))}
				</div>
			)}

			<ConfirmDialog
				open={pendingDelete !== null}
				title="Delete Dictionary Entry"
				message={`Delete saved answer for "${pendingDelete?.normalizedLabel ?? ""}"?`}
				confirmLabel="Delete"
				onConfirm={handleConfirmDelete}
				onCancel={() => setPendingDelete(null)}
			/>
		</div>
	);
}
