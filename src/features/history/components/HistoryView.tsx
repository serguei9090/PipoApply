import { ExternalLink, FileText, History, Plus, Trash2 } from "lucide-react";
import {
	type Dispatch,
	type Ref,
	type SetStateAction,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	ConfirmDialog,
	DataTable,
	type DataTableColumn,
	EmptyState,
	PageHeader,
	getMatchBadgeVariant,
} from "../../../components/common";
import {
	Badge,
	Button,
	Input,
	LiveStatus,
	Select,
	Toast,
	type ToastVariant,
} from "../../../components/ui";
import type {
	ApplicationHistoryEntry,
	ApplicationStatus,
	HistoryStore,
	ResumeVariant,
} from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { getAtsPlatformLabel } from "../../../core/ui";
import {
	findDuplicateApplication,
	isSafeHttpUrl,
	mergeManualHistoryEntry,
} from "../utils/historyDedup";
import { AddJobModal } from "./AddJobModal";
import { HistoryDetailDrawer, type HistoryDetailDrawerHandle } from "./HistoryDetailDrawer";

export interface HistoryTriageState {
	query: string;
	statusFilter: string;
	selectedEntryId: string | null;
}

export interface HistoryTriageStore {
	state: HistoryTriageState;
	setState: Dispatch<SetStateAction<HistoryTriageState>>;
}

export function createDefaultHistoryTriageState(): HistoryTriageState {
	return {
		query: "",
		statusFilter: "all",
		selectedEntryId: null,
	};
}

export interface HistoryViewHandle {
	save: () => Promise<boolean>;
}

export interface HistoryViewProps {
	ref?: Ref<HistoryViewHandle>;
	history: HistoryStore;
	variants?: ResumeVariant[];
	onHistoryChange: (next: HistoryStore) => void;
	onDirtyChange?: (isDirty: boolean) => void;
	triageStore?: HistoryTriageStore;
}

const STATUS_OPTIONS: Array<{ value: ApplicationStatus; label: string }> = [
	{ value: "saved", label: "Saved" },
	{ value: "filled", label: "Filled" },
	{ value: "submitted", label: "Submitted" },
	{ value: "interview", label: "Interview" },
	{ value: "offer", label: "Offer" },
	{ value: "rejected", label: "Rejected" },
	{ value: "archived", label: "Archived" },
];

const FILTER_OPTIONS = [{ value: "all", label: "All Statuses" }, ...STATUS_OPTIONS];
const FILTER_ANNOUNCE_DEBOUNCE_MS = 300;

type PendingNavigation =
	| { type: "select"; entryId: string; expandJd?: boolean }
	| { type: "close" };

const getEntryRowKey = (row: ApplicationHistoryEntry) => row.id;
const sortByCompany = (row: ApplicationHistoryEntry) => `${row.company} ${row.role}`;
const sortByMatch = (row: ApplicationHistoryEntry) => row.matchScore ?? -1;
const sortByPlatform = (row: ApplicationHistoryEntry) => getAtsPlatformLabel(row.atsPlatform);
const sortByStatus = (row: ApplicationHistoryEntry) => row.status;
const sortByDate = (row: ApplicationHistoryEntry) => row.updatedAt;

export function HistoryView({
	ref,
	history,
	variants = [],
	onHistoryChange,
	onDirtyChange,
	triageStore,
}: HistoryViewProps) {
	const [localTriage, setLocalTriage] = useState<HistoryTriageState>(
		createDefaultHistoryTriageState,
	);
	const [pendingDelete, setPendingDelete] = useState<ApplicationHistoryEntry | null>(null);
	const [pendingNavigation, setPendingNavigation] = useState<PendingNavigation | null>(null);
	const [addModalOpen, setAddModalOpen] = useState(false);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const [filterStatusMessage, setFilterStatusMessage] = useState("");
	const filterInputRef = useRef<HTMLInputElement>(null);
	const drawerHandleRef = useRef<HistoryDetailDrawerHandle>(null);
	const prevFilterRef = useRef<{ query: string; statusFilter: string } | null>(null);

	useImperativeHandle(
		ref,
		() => ({
			save: async () => (await drawerHandleRef.current?.saveNotes()) ?? false,
		}),
		[],
	);

	useEffect(() => {
		return () => {
			onDirtyChange?.(false);
		};
	}, [onDirtyChange]);

	const triage = triageStore ? triageStore.state : localTriage;
	const setTriage = triageStore ? triageStore.setState : setLocalTriage;
	const { query, statusFilter, selectedEntryId } = triage;

	const setQuery = useCallback(
		(value: string) => {
			setTriage((prev) => (prev.query === value ? prev : { ...prev, query: value }));
		},
		[setTriage],
	);
	const setStatusFilter = useCallback(
		(value: string) => {
			setTriage((prev) => (prev.statusFilter === value ? prev : { ...prev, statusFilter: value }));
		},
		[setTriage],
	);
	const setSelectedEntryId = useCallback(
		(value: string | null) => {
			setTriage((prev) =>
				prev.selectedEntryId === value ? prev : { ...prev, selectedEntryId: value },
			);
		},
		[setTriage],
	);

	const historyRef = useRef(history);
	const lastHistoryPropRef = useRef(history);
	const pendingWriteCountRef = useRef(0);
	const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
	if (history !== lastHistoryPropRef.current) {
		lastHistoryPropRef.current = history;
		if (pendingWriteCountRef.current === 0) {
			historyRef.current = history;
		}
	}
	const onHistoryChangeRef = useRef(onHistoryChange);
	onHistoryChangeRef.current = onHistoryChange;
	const selectedEntryIdRef = useRef(selectedEntryId);
	selectedEntryIdRef.current = selectedEntryId;

	const variantNameById = useMemo(
		() => new Map(variants.map((variant) => [variant.id, variant.name])),
		[variants],
	);

	const selectedEntry = useMemo(
		() => history.entries.find((entry) => entry.id === selectedEntryId) ?? null,
		[history.entries, selectedEntryId],
	);

	useEffect(() => {
		if (selectedEntryId !== null && selectedEntry === null) {
			setSelectedEntryId(null);
		}
	}, [selectedEntryId, selectedEntry, setSelectedEntryId]);

	const hasActiveFilters = query.trim().length > 0 || statusFilter !== "all";

	const executeNavigation = useCallback(
		(action: PendingNavigation) => {
			if (action.type === "close") {
				setSelectedEntryId(null);
				return;
			}
			setSelectedEntryId(action.entryId);
			if (action.expandJd) {
				drawerHandleRef.current?.expandJd();
			}
		},
		[setSelectedEntryId],
	);

	const requestNavigation = useCallback(
		(action: PendingNavigation) => {
			if (action.type === "select" && action.entryId === selectedEntryIdRef.current) {
				if (action.expandJd) {
					drawerHandleRef.current?.expandJd();
				}
				return;
			}
			if (drawerHandleRef.current?.hasUnsavedNotes()) {
				setPendingNavigation(action);
				return;
			}
			executeNavigation(action);
		},
		[executeNavigation],
	);

	const handleCloseDrawer = useCallback(() => {
		requestNavigation({ type: "close" });
	}, [requestNavigation]);

	const handleConfirmDiscardNotes = () => {
		if (!pendingNavigation) return;
		const action = pendingNavigation;
		setPendingNavigation(null);
		executeNavigation(action);
	};

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return history.entries.filter((entry) => {
			if (statusFilter !== "all" && entry.status !== statusFilter) return false;
			if (!q) return true;
			const variantName = entry.resumeVariantId
				? (variantNameById.get(entry.resumeVariantId) ?? "")
				: "";
			return (
				entry.company.toLowerCase().includes(q) ||
				entry.role.toLowerCase().includes(q) ||
				entry.canonicalUrl.toLowerCase().includes(q) ||
				entry.atsPlatform.toLowerCase().includes(q) ||
				getAtsPlatformLabel(entry.atsPlatform).toLowerCase().includes(q) ||
				entry.notes.toLowerCase().includes(q) ||
				variantName.toLowerCase().includes(q)
			);
		});
	}, [history.entries, query, statusFilter, variantNameById]);

	const enqueueHistoryWrite = useCallback(
		(
			buildNext: (current: HistoryStore) => HistoryStore | null,
			options: {
				onSuccess?: (nextStore: HistoryStore) => void;
				errorMessage: string;
			},
		): Promise<boolean> => {
			pendingWriteCountRef.current += 1;
			const runWrite = async (): Promise<boolean> => {
				try {
					const nextStore = buildNext(historyRef.current);
					if (!nextStore) {
						return false;
					}
					await localStore.setHistory(nextStore);
					historyRef.current = nextStore;
					onHistoryChangeRef.current(nextStore);
					options.onSuccess?.(nextStore);
					return true;
				} catch {
					setToast({ message: options.errorMessage, variant: "danger" });
					return false;
				} finally {
					pendingWriteCountRef.current = Math.max(0, pendingWriteCountRef.current - 1);
				}
			};

			const resultPromise = writeQueueRef.current.then(runWrite, runWrite);
			writeQueueRef.current = resultPromise.then(
				() => undefined,
				() => undefined,
			);
			return resultPromise;
		},
		[],
	);

	const persistEntryUpdate = useCallback(
		(
			id: string,
			patch: Partial<ApplicationHistoryEntry>,
			toastMessage?: string,
		): Promise<boolean> =>
			enqueueHistoryWrite(
				(currentHistory) => ({
					...currentHistory,
					entries: currentHistory.entries.map((entry) =>
						entry.id === id ? { ...entry, ...patch, updatedAt: new Date().toISOString() } : entry,
					),
				}),
				{
					onSuccess: () => {
						if (toastMessage) {
							setToast({ message: toastMessage, variant: "success" });
						}
					},
					errorMessage: "Could not save changes to Application History.",
				},
			),
		[enqueueHistoryWrite],
	);

	const handleStatusChange = useCallback(
		async (id: string, status: ApplicationStatus) => {
			await persistEntryUpdate(id, { status }, "Application status updated.");
		},
		[persistEntryUpdate],
	);

	const handleResumeVariantChange = useCallback(
		async (id: string, resumeVariantId: string) => {
			await persistEntryUpdate(
				id,
				{ resumeVariantId: resumeVariantId || null },
				"Linked resume updated.",
			);
		},
		[persistEntryUpdate],
	);

	const handleSaveNotes = useCallback(
		(id: string, notes: string): Promise<boolean> =>
			enqueueHistoryWrite(
				(currentHistory) => {
					const target = currentHistory.entries.find((entry) => entry.id === id);
					if (!target || target.notes === notes) {
						return null;
					}
					return {
						...currentHistory,
						entries: currentHistory.entries.map((entry) =>
							entry.id === id ? { ...entry, notes, updatedAt: new Date().toISOString() } : entry,
						),
					};
				},
				{
					onSuccess: () => {
						setToast({ message: "Notes saved.", variant: "success" });
					},
					errorMessage: "Could not save changes to Application History.",
				},
			),
		[enqueueHistoryWrite],
	);

	const handleConfirmDelete = async () => {
		if (!pendingDelete) return;
		const deletedId = pendingDelete.id;
		await enqueueHistoryWrite(
			(currentHistory) => ({
				...currentHistory,
				entries: currentHistory.entries.filter((e) => e.id !== deletedId),
			}),
			{
				onSuccess: () => {
					if (selectedEntryIdRef.current === deletedId) {
						setSelectedEntryId(null);
						setPendingNavigation(null);
					}
					setToast({ message: "Application entry deleted.", variant: "success" });
				},
				errorMessage: "Could not delete application entry.",
			},
		);
		setPendingDelete(null);
	};

	const handleOpenAddModal = useCallback(() => {
		setAddModalOpen(true);
	}, []);

	const handleCloseAddModal = useCallback(() => {
		setAddModalOpen(false);
	}, []);

	const handleCreateManualJob = useCallback(
		(newEntry: ApplicationHistoryEntry): Promise<boolean> => {
			let mergedExisting = false;
			return enqueueHistoryWrite(
				(currentHistory) => {
					const dup = findDuplicateApplication(
						{
							url: newEntry.rawUrl || newEntry.canonicalUrl,
							company: newEntry.company,
							role: newEntry.role,
						},
						currentHistory.entries,
					);
					if (dup.matchType === "exact" && dup.matchedEntry) {
						mergedExisting = true;
						const matchedId = dup.matchedEntry.id;
						return {
							...currentHistory,
							entries: currentHistory.entries.map((entry) =>
								entry.id === matchedId ? mergeManualHistoryEntry(entry, newEntry) : entry,
							),
						};
					}
					mergedExisting = false;
					return {
						...currentHistory,
						entries: [newEntry, ...currentHistory.entries],
					};
				},
				{
					onSuccess: () => {
						setToast({
							message: mergedExisting
								? "Existing application updated in Application History."
								: "Job added to Application History.",
							variant: "success",
						});
					},
					errorMessage: "Could not add job to Application History.",
				},
			);
		},
		[enqueueHistoryWrite],
	);

	const handleMergeManualJob = useCallback(
		(existingId: string, incoming: ApplicationHistoryEntry): Promise<boolean> => {
			let mergedExisting = false;
			return enqueueHistoryWrite(
				(currentHistory) => {
					const target = currentHistory.entries.find((entry) => entry.id === existingId);
					if (target) {
						mergedExisting = true;
						return {
							...currentHistory,
							entries: currentHistory.entries.map((entry) =>
								entry.id === existingId ? mergeManualHistoryEntry(entry, incoming) : entry,
							),
						};
					}
					const dup = findDuplicateApplication(
						{
							url: incoming.rawUrl || incoming.canonicalUrl,
							company: incoming.company,
							role: incoming.role,
						},
						currentHistory.entries,
					);
					if (dup.matchType === "exact" && dup.matchedEntry) {
						mergedExisting = true;
						const matchedId = dup.matchedEntry.id;
						return {
							...currentHistory,
							entries: currentHistory.entries.map((entry) =>
								entry.id === matchedId ? mergeManualHistoryEntry(entry, incoming) : entry,
							),
						};
					}
					mergedExisting = false;
					return {
						...currentHistory,
						entries: [incoming, ...currentHistory.entries],
					};
				},
				{
					onSuccess: () => {
						setToast({
							message: mergedExisting
								? "Existing application updated in Application History."
								: "Job added to Application History.",
							variant: "success",
						});
					},
					errorMessage: "Could not update application in Application History.",
				},
			);
		},
		[enqueueHistoryWrite],
	);

	const handleOpenExistingFromModal = useCallback(
		(entryId: string) => {
			setAddModalOpen(false);
			requestNavigation({ type: "select", entryId });
		},
		[requestNavigation],
	);

	const baseResumeOptions = useMemo(
		() => [
			{ value: "", label: "No linked resume" },
			...variants.map((variant) => ({ value: variant.id, label: variant.name })),
		],
		[variants],
	);

	const drawerResumeOptions = useMemo(() => {
		if (selectedEntry?.resumeVariantId && !variantNameById.has(selectedEntry.resumeVariantId)) {
			return [
				...baseResumeOptions,
				{ value: selectedEntry.resumeVariantId, label: "Saved resume (removed)" },
			];
		}
		return baseResumeOptions;
	}, [baseResumeOptions, selectedEntry?.resumeVariantId, variantNameById]);

	const columns = useMemo<DataTableColumn<ApplicationHistoryEntry>[]>(
		() => [
			{
				key: "company",
				header: "Company & Role",
				sortable: true,
				sortValue: sortByCompany,
				render: (row) => {
					const linkedVariantName = row.resumeVariantId
						? variantNameById.get(row.resumeVariantId)
						: undefined;
					const isSelected = selectedEntryId === row.id;
					return (
						<button
							type="button"
							aria-expanded={isSelected}
							onClick={() => requestNavigation({ type: "select", entryId: row.id, expandJd: true })}
							className="group block w-full min-w-0 rounded-[var(--radius-sm)] text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<span className="block font-medium text-ink truncate group-hover:text-brand transition-colors">
								{row.company || "Unknown Company"}
							</span>
							<span className="mt-0.5 flex flex-wrap items-center gap-1.5">
								<span className="text-xs text-ink-secondary truncate">
									{row.role || row.canonicalUrl}
								</span>
								{linkedVariantName ? (
									<Badge variant="neutral" className="text-[11px] py-0">
										{linkedVariantName}
									</Badge>
								) : null}
							</span>
						</button>
					);
				},
			},
			{
				key: "match",
				header: "Match",
				sortable: true,
				sortValue: sortByMatch,
				render: (row) =>
					row.matchScore !== null && row.matchScore !== undefined ? (
						<Badge variant={getMatchBadgeVariant(row.matchScore)}>{row.matchScore}%</Badge>
					) : (
						<span className="text-xs text-ink-muted">—</span>
					),
			},
			{
				key: "ats",
				header: "Platform",
				sortable: true,
				sortValue: sortByPlatform,
				render: (row) => <Badge variant="neutral">{getAtsPlatformLabel(row.atsPlatform)}</Badge>,
			},
			{
				key: "status",
				header: "Status",
				sortable: true,
				sortValue: sortByStatus,
				render: (row) => (
					<Select
						aria-label={`Status for ${row.company || row.canonicalUrl}`}
						value={row.status}
						options={STATUS_OPTIONS}
						onChange={(e) => void handleStatusChange(row.id, e.target.value as ApplicationStatus)}
						className="h-8 text-xs min-w-[115px]"
					/>
				),
			},
			{
				key: "date",
				header: "Updated",
				sortable: true,
				sortValue: sortByDate,
				render: (row) => (
					<span className="font-mono text-xs text-ink-muted whitespace-nowrap">
						{row.updatedAt.slice(0, 10)}
					</span>
				),
			},
			{
				key: "actions",
				header: "Actions",
				headerVisuallyHidden: true,
				className: "text-right",
				render: (row) => (
					<div className="inline-flex items-center gap-1">
						{row.jobDescription ? (
							<Button
								variant="ghost"
								size="sm"
								aria-label={`View archived JD for ${row.company || "entry"}`}
								title="View archived job description"
								onClick={() =>
									requestNavigation({ type: "select", entryId: row.id, expandJd: true })
								}
							>
								<FileText className="h-3.5 w-3.5 text-brand" />
							</Button>
						) : null}
						{isSafeHttpUrl(row.canonicalUrl) ? (
							<a
								href={row.canonicalUrl}
								target="_blank"
								rel="noreferrer"
								aria-label={`Open ${row.company || "job"} link`}
								className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-ink-secondary hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
							>
								<ExternalLink className="h-3.5 w-3.5" />
							</a>
						) : null}
						<Button
							variant="ghost"
							size="sm"
							aria-label={`Delete ${row.company || "entry"}`}
							onClick={() => setPendingDelete(row)}
						>
							<Trash2 className="h-3.5 w-3.5" />
						</Button>
					</div>
				),
			},
		],
		[variantNameById, selectedEntryId, requestNavigation, handleStatusChange],
	);

	const emptyState = useMemo(
		() => (
			<EmptyState
				icon={<History className="h-5 w-5" />}
				title={
					history.entries.length === 0 ? "No applications logged yet" : "No matching applications"
				}
				description={
					history.entries.length === 0
						? "Applications are logged when you save a job, fill a form, or add an entry manually."
						: "Try adjusting your search query or status filter."
				}
				action={
					history.entries.length > 0 && hasActiveFilters ? (
						<Button
							variant="secondary"
							size="sm"
							onClick={() => {
								setQuery("");
								setStatusFilter("all");
							}}
						>
							Clear filters
						</Button>
					) : undefined
				}
			/>
		),
		[history.entries.length, hasActiveFilters, setQuery, setStatusFilter],
	);

	useEffect(() => {
		const prev = prevFilterRef.current;
		if (!prev) {
			prevFilterRef.current = { query, statusFilter };
			return;
		}
		const queryChanged = prev.query !== query;
		const statusChanged = prev.statusFilter !== statusFilter;
		prevFilterRef.current = { query, statusFilter };

		if (!queryChanged && !statusChanged && !hasActiveFilters) {
			return;
		}

		const total = history.entries.length;
		const matched = filtered.length;
		const nextMessage =
			matched === 0
				? total === 0
					? "No applications logged yet."
					: `No matching applications. Showing 0 of ${total} application${total === 1 ? "" : "s"}.`
				: hasActiveFilters
					? `Showing ${matched} of ${total} application${total === 1 ? "" : "s"}.`
					: `Showing all ${total} application${total === 1 ? "" : "s"}.`;

		if (!queryChanged) {
			setFilterStatusMessage(nextMessage);
			return;
		}

		const timerId = window.setTimeout(() => {
			setFilterStatusMessage(nextMessage);
		}, FILTER_ANNOUNCE_DEBOUNCE_MS);
		return () => {
			window.clearTimeout(timerId);
		};
	}, [query, statusFilter, filtered.length, history.entries.length, hasActiveFilters]);

	return (
		<div className="space-y-5">
			<PageHeader
				title="Application History"
				subtitle={`${history.entries.length} tracked application${history.entries.length === 1 ? "" : "s"} with automatic URL & role deduplication.`}
				actions={
					<Button
						variant="primary"
						size="sm"
						leftIcon={<Plus className="h-3.5 w-3.5" />}
						onClick={handleOpenAddModal}
					>
						Add Job
					</Button>
				}
			/>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
				<div className="sm:col-span-2">
					<Input
						ref={filterInputRef}
						aria-label="Filter application history"
						placeholder="Filter by company, role, URL, or platform..."
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
				</div>
				<Select
					aria-label="Filter by status"
					value={statusFilter}
					options={FILTER_OPTIONS}
					onChange={(e) => setStatusFilter(e.target.value)}
				/>
			</div>

			<LiveStatus message={filterStatusMessage} politeness="polite" />

			<div className="flex flex-col gap-4 lg:flex-row lg:items-start">
				<div className="min-w-0 flex-1">
					<DataTable
						rows={filtered}
						columns={columns}
						getRowKey={getEntryRowKey}
						defaultSortKey="date"
						defaultSortDir="desc"
						selectedRowKey={selectedEntry?.id ?? null}
						empty={emptyState}
					/>
				</div>

				<HistoryDetailDrawer
					ref={drawerHandleRef}
					selectedEntry={selectedEntry}
					statusOptions={STATUS_OPTIONS}
					resumeOptions={drawerResumeOptions}
					fallbackFocusRef={filterInputRef}
					onClose={handleCloseDrawer}
					onStatusChange={handleStatusChange}
					onResumeVariantChange={handleResumeVariantChange}
					onSaveNotes={handleSaveNotes}
					onDirtyChange={onDirtyChange}
					onToast={setToast}
				/>
			</div>

			<ConfirmDialog
				open={pendingDelete !== null}
				title="Delete Application History Entry"
				message={`Remove "${pendingDelete?.company || pendingDelete?.canonicalUrl || ""}" from your history?`}
				confirmLabel="Delete"
				onConfirm={handleConfirmDelete}
				onCancel={() => setPendingDelete(null)}
			/>

			<ConfirmDialog
				open={pendingNavigation !== null}
				title="Discard Unsaved Notes?"
				message="You have unsaved note changes for this application. Discard them and continue?"
				confirmLabel="Discard"
				cancelLabel="Keep Editing"
				danger
				onConfirm={handleConfirmDiscardNotes}
				onCancel={() => setPendingNavigation(null)}
			/>

			<AddJobModal
				open={addModalOpen}
				statusOptions={STATUS_OPTIONS}
				resumeOptions={baseResumeOptions}
				existingEntries={history.entries}
				onClose={handleCloseAddModal}
				onCreateJob={handleCreateManualJob}
				onOpenExisting={handleOpenExistingFromModal}
				onMergeExisting={handleMergeManualJob}
			/>
		</div>
	);
}
