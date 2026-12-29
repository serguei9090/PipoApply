import { BookOpen, Plus, Search, TriangleAlert, X } from "lucide-react";
import {
	type FormEvent,
	type KeyboardEvent,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import {
	Button,
	Card,
	Input,
	LiveStatus,
	Select,
	Textarea,
	Toast,
	type ToastVariant,
	ToggleChip,
	getAdjacentIndexAfterRemoval,
} from "../../../components/ui";
import { normalizeLabel, upsertDictionaryEntry } from "../../../core/engine";
import type { DictionaryEntry, DictionaryFieldType, DictionaryStore } from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { getFieldKindLabel } from "../../../core/ui";
import { DICTIONARY_FIELD_TYPE_OPTIONS, DictionaryRow } from "./DictionaryRow";
import {
	DICTIONARY_SORT_OPTIONS,
	type DictionaryFieldTypeFilter,
	type DictionarySortOption,
	filterAndSortDictionaryEntries,
	formatDictionaryCountSummary,
	getDictionaryTypeCounts,
} from "./dictionaryQuery";

export interface DictionaryViewProps {
	dictionary: DictionaryStore;
	onDictionaryChange: (next: DictionaryStore) => void;
}

const DUPLICATE_PREVIEW_MAX_CHARS = 80;
const FILTER_ANNOUNCE_DEBOUNCE_MS = 300;

function formatAnswerPreview(value: string): string {
	const compact = value.replace(/\s+/g, " ").trim();
	if (compact.length <= DUPLICATE_PREVIEW_MAX_CHARS) return compact;
	return `${compact.slice(0, DUPLICATE_PREVIEW_MAX_CHARS - 1)}…`;
}

export function DictionaryView({ dictionary, onDictionaryChange }: DictionaryViewProps) {
	const [query, setQuery] = useState("");
	const [debouncedQuery, setDebouncedQuery] = useState("");
	const [selectedType, setSelectedType] = useState<DictionaryFieldTypeFilter>("all");
	const [sortBy, setSortBy] = useState<DictionarySortOption>("recent");
	const [newLabel, setNewLabel] = useState("");
	const [newAnswer, setNewAnswer] = useState("");
	const [newType, setNewType] = useState<DictionaryFieldType>("text");
	const [newLabelError, setNewLabelError] = useState<string | null>(null);
	const [newAnswerError, setNewAnswerError] = useState<string | null>(null);
	const [isSaving, setIsSaving] = useState(false);
	const [pendingDelete, setPendingDelete] = useState<DictionaryEntry | null>(null);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const sortSelectId = useId();
	const isSavingRef = useRef(false);
	const replaceButtonRef = useRef<HTMLButtonElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const newLabelInputRef = useRef<HTMLInputElement>(null);
	const newAnswerInputRef = useRef<HTMLInputElement>(null);
	const newAnswerTextareaRef = useRef<HTMLTextAreaElement>(null);
	const rowEditButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const deleteFallbackRef = useRef<HTMLElement | null>(null);

	const normalizedNewLabel = useMemo(() => normalizeLabel(newLabel), [newLabel]);
	const punctuationOnlyNewLabelError =
		newLabel.trim().length > 0 && !normalizedNewLabel
			? "Question must include at least one letter or number."
			: null;
	const effectiveNewLabelError = newLabelError ?? punctuationOnlyNewLabelError;

	const existingMatch = useMemo(() => {
		if (!normalizedNewLabel) return null;
		return (
			dictionary.entries.find(
				(e) => normalizeLabel(e.normalizedLabel) === normalizedNewLabel && e.fieldType === newType,
			) ?? null
		);
	}, [dictionary.entries, normalizedNewLabel, newType]);

	const typeCounts = useMemo(
		() => getDictionaryTypeCounts(dictionary.entries),
		[dictionary.entries],
	);

	const activeTypeFilter: DictionaryFieldTypeFilter = useMemo(() => {
		if (selectedType === "all") return "all";
		return typeCounts.some((item) => item.fieldType === selectedType) ? selectedType : "all";
	}, [selectedType, typeCounts]);

	useEffect(() => {
		if (selectedType !== "all" && activeTypeFilter === "all") {
			setSelectedType("all");
		}
	}, [selectedType, activeTypeFilter]);

	useEffect(() => {
		const timerId = window.setTimeout(() => {
			setDebouncedQuery(query);
		}, FILTER_ANNOUNCE_DEBOUNCE_MS);
		return () => {
			window.clearTimeout(timerId);
		};
	}, [query]);

	const filtered = useMemo(
		() =>
			filterAndSortDictionaryEntries(dictionary.entries, {
				query,
				fieldType: activeTypeFilter,
				sortBy,
			}),
		[dictionary.entries, query, activeTypeFilter, sortBy],
	);

	const debouncedFiltered = useMemo(
		() =>
			filterAndSortDictionaryEntries(dictionary.entries, {
				query: debouncedQuery,
				fieldType: activeTypeFilter,
				sortBy,
			}),
		[dictionary.entries, debouncedQuery, activeTypeFilter, sortBy],
	);

	const hasActiveFilters = query.trim().length > 0 || activeTypeFilter !== "all";
	const hasDebouncedActiveFilters = debouncedQuery.trim().length > 0 || activeTypeFilter !== "all";
	const countSummary = formatDictionaryCountSummary(
		filtered.length,
		dictionary.entries.length,
		hasActiveFilters,
	);
	const debouncedCountSummary = formatDictionaryCountSummary(
		debouncedFiltered.length,
		dictionary.entries.length,
		hasDebouncedActiveFilters,
	);
	const liveFilterStatus =
		dictionary.entries.length === 0
			? ""
			: debouncedFiltered.length === 0
				? `${debouncedCountSummary}. No matches found.`
				: debouncedCountSummary;

	const handleClearSearch = () => {
		setQuery("");
		setDebouncedQuery("");
		searchInputRef.current?.focus();
	};

	const handleClearFilters = () => {
		setQuery("");
		setDebouncedQuery("");
		setSelectedType("all");
	};

	const persist = async (
		entries: DictionaryEntry[],
		message: string,
		variant: ToastVariant = "success",
	): Promise<boolean> => {
		if (isSavingRef.current) return false;
		isSavingRef.current = true;
		setIsSaving(true);
		try {
			const next: DictionaryStore = { ...dictionary, entries };
			await localStore.setDictionary(next);
			onDictionaryChange(next);
			setToast({ message, variant });
			return true;
		} catch (err) {
			const reason = err instanceof Error && err.message ? ` (${err.message})` : "";
			setToast({
				message: `Failed to save dictionary changes${reason}. Please try again.`,
				variant: "danger",
			});
			return false;
		} finally {
			isSavingRef.current = false;
			setIsSaving(false);
		}
	};

	const handleAdd = async (options: { allowOverwrite?: boolean } = {}) => {
		if (isSavingRef.current) return;
		const trimmedLabel = newLabel.trim();
		const trimmedAnswer = newAnswer.trim();

		const nextLabelError = !trimmedLabel
			? "Question is required."
			: !normalizedNewLabel
				? "Question must include at least one letter or number."
				: null;
		const nextAnswerError = !trimmedAnswer ? "Answer is required." : null;

		if (nextLabelError || nextAnswerError) {
			setNewLabelError(nextLabelError);
			setNewAnswerError(nextAnswerError);
			if (nextLabelError) {
				newLabelInputRef.current?.focus();
			} else if (newType === "textarea") {
				newAnswerTextareaRef.current?.focus();
			} else {
				newAnswerInputRef.current?.focus();
			}
			return;
		}

		setNewLabelError(null);
		setNewAnswerError(null);

		if (existingMatch && !options.allowOverwrite) {
			replaceButtonRef.current?.focus();
			return;
		}

		const result = upsertDictionaryEntry(dictionary.entries, {
			label: newLabel,
			answerValue: newAnswer,
			fieldType: newType,
		});
		if (result.action === "skipped") return;

		const ok = await persist(
			result.entries,
			result.action === "updated"
				? "Updated existing dictionary entry."
				: "Added dictionary entry.",
		);
		if (ok) {
			setNewLabel("");
			setNewAnswer("");
			setNewLabelError(null);
			setNewAnswerError(null);
		}
	};

	const handleAddSubmit = (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		void handleAdd();
	};

	const handleAddTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			void handleAdd();
		}
	};

	const handleUpdate = async (updated: DictionaryEntry): Promise<boolean | string> => {
		if (isSavingRef.current) return false;
		const targetLabel = normalizeLabel(updated.normalizedLabel);
		const hasDuplicate = dictionary.entries.some(
			(e) =>
				e.id !== updated.id &&
				normalizeLabel(e.normalizedLabel) === targetLabel &&
				e.fieldType === updated.fieldType,
		);
		if (hasDuplicate) {
			const duplicateMessage = `An entry for "${targetLabel}" (${getFieldKindLabel(updated.fieldType)}) already exists.`;
			setToast({
				message: duplicateMessage,
				variant: "warning",
			});
			return duplicateMessage;
		}

		const next = dictionary.entries.map((e) => (e.id === updated.id ? updated : e));
		return persist(next, "Updated dictionary entry.");
	};

	const handleConfirmDelete = async () => {
		if (!pendingDelete || isSavingRef.current) return;
		const deletedIndex = filtered.findIndex((e) => e.id === pendingDelete.id);
		const remainingFiltered = filtered.filter((e) => e.id !== pendingDelete.id);
		const adjacentIndex = getAdjacentIndexAfterRemoval(deletedIndex, remainingFiltered.length);
		const adjacentEntry = adjacentIndex !== null ? remainingFiltered[adjacentIndex] : null;
		deleteFallbackRef.current =
			(adjacentEntry ? rowEditButtonRefs.current.get(adjacentEntry.id) : null) ??
			searchInputRef.current;

		const next = dictionary.entries.filter((e) => e.id !== pendingDelete.id);
		const ok = await persist(next, "Deleted dictionary entry.");
		if (ok) {
			setPendingDelete(null);
		}
	};

	const isTextareaAdd = newType === "textarea";
	const hasEntries = dictionary.entries.length > 0;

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
				<form onSubmit={handleAddSubmit} className="space-y-3">
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-start">
						<div className={isTextareaAdd ? "sm:col-span-8" : "sm:col-span-5"}>
							<Input
								ref={newLabelInputRef}
								label="Question"
								value={newLabel}
								onChange={(e) => {
									setNewLabel(e.target.value);
									if (newLabelError) setNewLabelError(null);
								}}
								placeholder="how did you hear about us"
								error={effectiveNewLabelError ?? undefined}
								disabled={isSaving}
							/>
						</div>
						{!isTextareaAdd ? (
							<div className="sm:col-span-4">
								<Input
									ref={newAnswerInputRef}
									label="Answer"
									value={newAnswer}
									onChange={(e) => {
										setNewAnswer(e.target.value);
										if (newAnswerError) setNewAnswerError(null);
									}}
									placeholder="LinkedIn"
									error={newAnswerError ?? undefined}
									disabled={isSaving}
								/>
							</div>
						) : null}
						<div className={isTextareaAdd ? "sm:col-span-4" : "sm:col-span-2"}>
							<Select
								label="Type"
								value={newType}
								options={DICTIONARY_FIELD_TYPE_OPTIONS}
								onChange={(e) => {
									setNewType(e.target.value as DictionaryFieldType);
									if (newLabelError) setNewLabelError(null);
									if (newAnswerError) setNewAnswerError(null);
								}}
								disabled={isSaving}
							/>
						</div>
						{isTextareaAdd ? (
							<div className="sm:col-span-11">
								<Textarea
									ref={newAnswerTextareaRef}
									label="Answer"
									rows={3}
									value={newAnswer}
									onChange={(e) => {
										setNewAnswer(e.target.value);
										if (newAnswerError) setNewAnswerError(null);
									}}
									onKeyDown={handleAddTextareaKeyDown}
									placeholder="Write a multi-line saved answer..."
									error={newAnswerError ?? undefined}
									disabled={isSaving}
								/>
							</div>
						) : null}
						<div className={isTextareaAdd ? "sm:col-span-1 sm:self-end" : "sm:col-span-1 sm:mt-5"}>
							<Button
								type="submit"
								variant="primary"
								size="md"
								fullWidth
								aria-label="Add dictionary entry"
								disabled={isSaving}
							>
								<Plus className="h-4 w-4" />
							</Button>
						</div>
					</div>

					{existingMatch ? (
						<div
							role="alert"
							className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-3 py-2 text-xs text-[var(--color-warning)]"
						>
							<div className="flex min-w-0 flex-1 items-start gap-2">
								<TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
								<span className="min-w-0 wrap-break-word leading-relaxed">
									An entry for &ldquo;{normalizedNewLabel}&rdquo; ({getFieldKindLabel(newType)})
									already exists. Current answer:{" "}
									<span className="font-medium">
										&ldquo;{formatAnswerPreview(existingMatch.answerValue)}&rdquo;
									</span>
								</span>
							</div>
							<Button
								ref={replaceButtonRef}
								type="button"
								variant="secondary"
								size="sm"
								disabled={isSaving || !newAnswer.trim()}
								onClick={() => void handleAdd({ allowOverwrite: true })}
							>
								Replace existing
							</Button>
						</div>
					) : null}
				</form>
			</Card>

			<section aria-label="Filter and sort saved answers" className="space-y-3">
				<div className="flex flex-col gap-3 sm:flex-row sm:items-center">
					<div className="relative flex-1">
						<Search
							className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
							aria-hidden="true"
						/>
						<Input
							ref={searchInputRef}
							aria-label="Search saved questions or answers"
							placeholder="Search saved questions or answers..."
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							className={query.length > 0 ? "pl-9 pr-9" : "pl-9"}
						/>
						{query.length > 0 ? (
							<button
								type="button"
								aria-label="Clear search"
								onClick={handleClearSearch}
								className="absolute right-1.5 top-1/2 inline-flex min-h-6 min-w-6 -translate-y-1/2 items-center justify-center rounded text-ink-muted transition-colors hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
							>
								<X className="h-3.5 w-3.5" aria-hidden="true" />
							</button>
						) : null}
					</div>
					<div className="flex items-center gap-2 shrink-0">
						<label
							htmlFor={sortSelectId}
							className="shrink-0 text-xs font-medium text-ink-secondary"
						>
							Sort by
						</label>
						<Select
							id={sortSelectId}
							value={sortBy}
							options={DICTIONARY_SORT_OPTIONS}
							onChange={(e) => setSortBy(e.target.value as DictionarySortOption)}
							className="w-full sm:w-44"
						/>
					</div>
				</div>

				{hasEntries ? (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<fieldset
							aria-label="Filter by field type"
							className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
						>
							<ToggleChip
								pressed={activeTypeFilter === "all"}
								onClick={() => setSelectedType("all")}
							>
								All ({dictionary.entries.length})
							</ToggleChip>
							{typeCounts.map((item) => (
								<ToggleChip
									key={item.fieldType}
									pressed={activeTypeFilter === item.fieldType}
									onClick={() =>
										setSelectedType((prev) => (prev === item.fieldType ? "all" : item.fieldType))
									}
								>
									{item.label} ({item.count})
								</ToggleChip>
							))}
						</fieldset>
						<div className="flex items-center gap-3">
							<span className="text-xs text-ink-muted">{countSummary}</span>
							{hasActiveFilters ? (
								<button
									type="button"
									onClick={handleClearFilters}
									className="rounded text-xs font-medium text-brand hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
								>
									Clear filters
								</button>
							) : null}
						</div>
					</div>
				) : null}
				<LiveStatus message={liveFilterStatus} politeness="polite" />
			</section>

			{filtered.length === 0 ? (
				<EmptyState
					icon={<BookOpen className="h-5 w-5" />}
					title={hasEntries ? "No matches found" : "No saved answers yet"}
					description={
						hasEntries
							? "Try a different keyword or clear your filters."
							: "Use the form above or click '+ Save' next to any filled field on a job portal."
					}
					action={
						hasEntries ? (
							<Button variant="secondary" size="sm" onClick={handleClearFilters}>
								Clear filters
							</Button>
						) : undefined
					}
				/>
			) : (
				<div className="space-y-2">
					{filtered.map((entry) => (
						<DictionaryRow
							key={entry.id}
							entry={entry}
							onSave={handleUpdate}
							onDelete={setPendingDelete}
							disabled={isSaving}
							editButtonRefCallback={(el) => {
								if (el) {
									rowEditButtonRefs.current.set(entry.id, el);
								} else {
									rowEditButtonRefs.current.delete(entry.id);
								}
							}}
						/>
					))}
				</div>
			)}

			<ConfirmDialog
				open={pendingDelete !== null}
				title="Delete Dictionary Entry"
				message={`Delete saved answer for "${pendingDelete?.normalizedLabel ?? ""}"?`}
				confirmLabel="Delete"
				confirmDisabled={isSaving}
				fallbackFocusRef={deleteFallbackRef}
				onConfirm={() => void handleConfirmDelete()}
				onCancel={() => setPendingDelete(null)}
			/>
		</div>
	);
}
