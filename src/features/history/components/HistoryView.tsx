import {
	Check,
	ChevronDown,
	ChevronRight,
	Copy,
	ExternalLink,
	FileText,
	History,
	Plus,
	Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ConfirmDialog,
	DataTable,
	type DataTableColumn,
	EmptyState,
	PageHeader,
} from "../../../components/common";
import {
	Badge,
	Button,
	Input,
	Modal,
	Select,
	SideDrawer,
	Textarea,
	Toast,
	type ToastVariant,
} from "../../../components/ui";
import { getMatchScoreBand } from "../../../core/engine";
import {
	type ApplicationHistoryEntry,
	type ApplicationStatus,
	type AtsPlatform,
	AtsPlatformSchema,
	type HistoryStore,
	type ResumeVariant,
} from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { getAtsPlatformLabel } from "../../../core/ui";
import {
	buildRoleFingerprint,
	extractJobKey,
	isSafeHttpUrl,
	normalizeCanonicalUrl,
} from "../utils/historyDedup";

export interface HistoryViewProps {
	history: HistoryStore;
	variants?: ResumeVariant[];
	onHistoryChange: (next: HistoryStore) => void;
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

const ATS_PLATFORM_OPTIONS: Array<{ value: AtsPlatform; label: string }> =
	AtsPlatformSchema.options.map((platform) => ({
		value: platform,
		label: getAtsPlatformLabel(platform),
	}));

interface AddJobFormState {
	company: string;
	role: string;
	url: string;
	atsPlatform: AtsPlatform;
	status: ApplicationStatus;
	resumeVariantId: string;
	notes: string;
}

const INITIAL_ADD_JOB_FORM: AddJobFormState = {
	company: "",
	role: "",
	url: "",
	atsPlatform: "custom",
	status: "saved",
	resumeVariantId: "",
	notes: "",
};

function getMatchBadgeVariant(score: number): "success" | "warning" | "danger" {
	const band = getMatchScoreBand(score);
	if (band === "high") return "success";
	if (band === "medium") return "warning";
	return "danger";
}

type PendingNavigation =
	| { type: "select"; entryId: string; expandJd?: boolean }
	| { type: "close" };

export function HistoryView({ history, variants = [], onHistoryChange }: HistoryViewProps) {
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<string>("all");
	const [pendingDelete, setPendingDelete] = useState<ApplicationHistoryEntry | null>(null);
	const [pendingNavigation, setPendingNavigation] = useState<PendingNavigation | null>(null);
	const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
	const [draftNotes, setDraftNotes] = useState("");
	const [notesSavedInline, setNotesSavedInline] = useState(false);
	const [jdExpanded, setJdExpanded] = useState(true);
	const [jdCopied, setJdCopied] = useState(false);
	const [addModalOpen, setAddModalOpen] = useState(false);
	const [addForm, setAddForm] = useState<AddJobFormState>(INITIAL_ADD_JOB_FORM);
	const [addErrors, setAddErrors] = useState<{ company?: string; role?: string; url?: string }>({});
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const filterInputRef = useRef<HTMLInputElement>(null);
	const jdCopyTimerRef = useRef<number | null>(null);

	const clearJdCopyTimer = useCallback(() => {
		if (jdCopyTimerRef.current !== null) {
			window.clearTimeout(jdCopyTimerRef.current);
			jdCopyTimerRef.current = null;
		}
	}, []);

	useEffect(() => () => clearJdCopyTimer(), [clearJdCopyTimer]);

	const variantNameById = useMemo(
		() => new Map(variants.map((variant) => [variant.id, variant.name])),
		[variants],
	);

	const selectedEntry = useMemo(
		() => history.entries.find((entry) => entry.id === selectedEntryId) ?? null,
		[history.entries, selectedEntryId],
	);

	const hasUnsavedNotes = selectedEntry !== null && draftNotes !== selectedEntry.notes;
	const hasActiveFilters = query.trim().length > 0 || statusFilter !== "all";

	useEffect(() => {
		clearJdCopyTimer();
		if (!selectedEntry?.id) {
			setDraftNotes("");
			setNotesSavedInline(false);
			setJdCopied(false);
			return;
		}
		setDraftNotes(selectedEntry.notes);
		setNotesSavedInline(false);
		setJdCopied(false);
	}, [selectedEntry?.id, selectedEntry?.notes, clearJdCopyTimer]);

	const executeNavigation = (action: PendingNavigation) => {
		if (action.type === "close") {
			setSelectedEntryId(null);
			return;
		}
		setSelectedEntryId(action.entryId);
		if (action.expandJd) {
			setJdExpanded(true);
		}
	};

	const requestNavigation = (action: PendingNavigation) => {
		if (action.type === "select" && action.entryId === selectedEntryId) {
			if (action.expandJd) {
				setJdExpanded(true);
			}
			return;
		}
		if (hasUnsavedNotes) {
			setPendingNavigation(action);
			return;
		}
		executeNavigation(action);
	};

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

	const persistEntryUpdate = async (
		id: string,
		patch: Partial<ApplicationHistoryEntry>,
		toastMessage?: string,
	): Promise<boolean> => {
		const nextEntries = history.entries.map((entry) =>
			entry.id === id ? { ...entry, ...patch, updatedAt: new Date().toISOString() } : entry,
		);
		const nextStore: HistoryStore = { ...history, entries: nextEntries };
		try {
			await localStore.setHistory(nextStore);
			onHistoryChange(nextStore);
			if (toastMessage) {
				setToast({ message: toastMessage, variant: "success" });
			}
			return true;
		} catch {
			setToast({ message: "Could not save changes to Application History.", variant: "danger" });
			return false;
		}
	};

	const handleStatusChange = async (id: string, status: ApplicationStatus) => {
		await persistEntryUpdate(id, { status }, "Application status updated.");
	};

	const handleResumeVariantChange = async (id: string, resumeVariantId: string) => {
		await persistEntryUpdate(
			id,
			{ resumeVariantId: resumeVariantId || null },
			"Linked resume updated.",
		);
	};

	const handleSaveNotes = async () => {
		if (!selectedEntry) return;
		const saved = await persistEntryUpdate(selectedEntry.id, { notes: draftNotes }, "Notes saved.");
		if (saved) {
			setNotesSavedInline(true);
		}
	};

	const handleConfirmDelete = async () => {
		if (!pendingDelete) return;
		const deletedId = pendingDelete.id;
		const nextStore: HistoryStore = {
			...history,
			entries: history.entries.filter((e) => e.id !== deletedId),
		};
		try {
			await localStore.setHistory(nextStore);
			onHistoryChange(nextStore);
			if (selectedEntryId === deletedId) {
				setSelectedEntryId(null);
				setPendingNavigation(null);
			}
			setPendingDelete(null);
			setToast({ message: "Application entry deleted.", variant: "success" });
		} catch {
			setPendingDelete(null);
			setToast({ message: "Could not delete application entry.", variant: "danger" });
		}
	};

	const handleCopyJd = async () => {
		if (!selectedEntry?.jobDescription) return;
		try {
			await navigator.clipboard.writeText(selectedEntry.jobDescription);
			clearJdCopyTimer();
			setJdCopied(true);
			jdCopyTimerRef.current = window.setTimeout(() => {
				setJdCopied(false);
				jdCopyTimerRef.current = null;
			}, 2000);
			setToast({ message: "Job description copied to clipboard.", variant: "success" });
		} catch {
			clearJdCopyTimer();
			setJdCopied(false);
			setToast({ message: "Could not copy job description.", variant: "danger" });
		}
	};

	const handleOpenAddModal = () => {
		setAddForm(INITIAL_ADD_JOB_FORM);
		setAddErrors({});
		setAddModalOpen(true);
	};

	const handleCreateManualJob = async () => {
		const company = addForm.company.trim();
		const role = addForm.role.trim();
		const rawUrl = addForm.url.trim();
		const nextErrors: { company?: string; role?: string; url?: string } = {};
		if (!company) {
			nextErrors.company = "Company is required.";
		}
		if (!role) {
			nextErrors.role = "Role is required.";
		}
		if (rawUrl && !isSafeHttpUrl(rawUrl)) {
			nextErrors.url = "Enter a valid http:// or https:// URL.";
		}
		if (nextErrors.company || nextErrors.role || nextErrors.url) {
			setAddErrors(nextErrors);
			return;
		}

		const canonicalUrl = rawUrl ? normalizeCanonicalUrl(rawUrl) : "";
		const extracted = rawUrl
			? extractJobKey(rawUrl)
			: { atsPlatform: "custom" as const, jobKey: "" };
		const atsPlatform =
			addForm.atsPlatform !== "custom" ? addForm.atsPlatform : extracted.atsPlatform;
		const now = new Date().toISOString();

		const newEntry: ApplicationHistoryEntry = {
			id: crypto.randomUUID(),
			canonicalUrl,
			rawUrl,
			jobKey: extracted.jobKey,
			roleFingerprint: buildRoleFingerprint(company, role),
			company,
			role,
			atsPlatform,
			resumeVariantId: addForm.resumeVariantId || null,
			status: addForm.status,
			createdAt: now,
			updatedAt: now,
			notes: addForm.notes.trim(),
			jobDescription: "",
			matchScore: null,
		};

		const nextStore: HistoryStore = {
			...history,
			entries: [newEntry, ...history.entries],
		};
		try {
			await localStore.setHistory(nextStore);
			onHistoryChange(nextStore);
			setAddModalOpen(false);
			setAddForm(INITIAL_ADD_JOB_FORM);
			setAddErrors({});
			setToast({ message: "Job added to Application History.", variant: "success" });
		} catch {
			setToast({ message: "Could not add job to Application History.", variant: "danger" });
		}
	};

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

	const columns: DataTableColumn<ApplicationHistoryEntry>[] = [
		{
			key: "company",
			header: "Company & Role",
			sortable: true,
			sortValue: (row) => `${row.company} ${row.role}`,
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
			sortValue: (row) => row.matchScore ?? -1,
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
			sortValue: (row) => getAtsPlatformLabel(row.atsPlatform),
			render: (row) => <Badge variant="neutral">{getAtsPlatformLabel(row.atsPlatform)}</Badge>,
		},
		{
			key: "status",
			header: "Status",
			sortable: true,
			sortValue: (row) => row.status,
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
			sortValue: (row) => row.updatedAt,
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
							onClick={() => requestNavigation({ type: "select", entryId: row.id, expandJd: true })}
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
	];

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

			<div className="flex flex-col gap-4 lg:flex-row lg:items-start">
				<div className="min-w-0 flex-1">
					<DataTable
						rows={filtered}
						columns={columns}
						getRowKey={(row) => row.id}
						defaultSortKey="date"
						defaultSortDir="desc"
						selectedRowKey={selectedEntry?.id ?? null}
						empty={
							<EmptyState
								icon={<History className="h-5 w-5" />}
								title={
									history.entries.length === 0
										? "No applications logged yet"
										: "No matching applications"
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
						}
					/>
				</div>

				<SideDrawer
					open={selectedEntry !== null}
					title={selectedEntry?.role || "Untitled Role"}
					subtitle={selectedEntry?.company || "Unknown Company"}
					closeLabel="Close detail drawer"
					focusKey={selectedEntry?.id ?? null}
					fallbackFocusRef={filterInputRef}
					onClose={() => requestNavigation({ type: "close" })}
				>
					{selectedEntry ? (
						<div className="space-y-4">
							<div className="grid grid-cols-2 gap-3">
								<Select
									label="Status"
									aria-label="Detail status"
									value={selectedEntry.status}
									options={STATUS_OPTIONS}
									onChange={(e) =>
										void handleStatusChange(selectedEntry.id, e.target.value as ApplicationStatus)
									}
								/>
								<div className="flex flex-col gap-1">
									<span className="text-xs font-medium text-ink-secondary">Resume Match</span>
									<div className="flex h-9 items-center">
										{selectedEntry.matchScore !== null && selectedEntry.matchScore !== undefined ? (
											<Badge variant={getMatchBadgeVariant(selectedEntry.matchScore)}>
												{selectedEntry.matchScore}% Match
											</Badge>
										) : (
											<Badge variant="neutral">No score</Badge>
										)}
									</div>
								</div>
							</div>

							<Select
								label="Linked Resume"
								aria-label="Linked resume"
								value={selectedEntry.resumeVariantId ?? ""}
								options={drawerResumeOptions}
								onChange={(e) => void handleResumeVariantChange(selectedEntry.id, e.target.value)}
							/>

							{selectedEntry.canonicalUrl ? (
								<div className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-subtle/40 px-3 py-2 text-xs">
									<span className="truncate text-ink-secondary">{selectedEntry.canonicalUrl}</span>
									{isSafeHttpUrl(selectedEntry.canonicalUrl) ? (
										<a
											href={selectedEntry.canonicalUrl}
											target="_blank"
											rel="noreferrer"
											className="inline-flex shrink-0 items-center gap-1 font-medium text-brand hover:underline"
										>
											<span>Open</span>
											<ExternalLink className="h-3 w-3" />
										</a>
									) : null}
								</div>
							) : null}

							<div className="space-y-2">
								<Textarea
									label="Notes"
									rows={4}
									value={draftNotes}
									placeholder="Add recruiter notes, interview prep, or offer details..."
									onChange={(e) => {
										setDraftNotes(e.target.value);
										setNotesSavedInline(false);
									}}
								/>
								<div className="flex items-center justify-between">
									<span
										className={`text-xs ${
											hasUnsavedNotes
												? "font-medium text-[var(--color-warning)]"
												: "text-[var(--color-success)]"
										}`}
									>
										{hasUnsavedNotes ? "Unsaved changes" : notesSavedInline ? "Notes saved" : ""}
									</span>
									<Button variant="primary" size="sm" onClick={() => void handleSaveNotes()}>
										Save Notes
									</Button>
								</div>
							</div>

							<div className="overflow-hidden rounded-[var(--radius-md)] border border-border bg-subtle/30">
								<div className="flex items-center justify-between border-b border-border bg-subtle/60 px-3 py-2">
									<button
										type="button"
										aria-expanded={jdExpanded}
										onClick={() => setJdExpanded((prev) => !prev)}
										className="inline-flex items-center gap-1.5 text-xs font-medium text-ink hover:text-brand cursor-pointer"
									>
										{jdExpanded ? (
											<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
										) : (
											<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
										)}
										<span>Archived Job Description</span>
									</button>
									<Button
										variant="secondary"
										size="sm"
										disabled={!selectedEntry.jobDescription}
										leftIcon={
											jdCopied ? (
												<Check className="h-3 w-3 text-[var(--color-success)]" />
											) : (
												<Copy className="h-3 w-3" />
											)
										}
										onClick={() => void handleCopyJd()}
									>
										{jdCopied ? "Copied" : "Copy JD"}
									</Button>
								</div>
								{jdExpanded ? (
									<div
										// biome-ignore lint/a11y/noNoninteractiveTabindex: WCAG 2.2 SC 2.1.1 (G202) requires scrollable container to be keyboard-focusable
										tabIndex={0}
										// biome-ignore lint/a11y/useSemanticElements: explicit role="region" names the scrollable JD container consistently across assistive technologies
										role="region"
										aria-label="Archived job description"
										className="max-h-48 overflow-y-auto p-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-focus-ring)]"
									>
										{selectedEntry.jobDescription ? (
											<pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-ink-secondary">
												{selectedEntry.jobDescription}
											</pre>
										) : (
											<p className="text-xs text-ink-muted">
												No job description archived for this role.
											</p>
										)}
									</div>
								) : null}
							</div>
						</div>
					) : null}
				</SideDrawer>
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

			<Modal
				open={addModalOpen}
				title="Add Job"
				onClose={() => setAddModalOpen(false)}
				footer={
					<>
						<Button variant="secondary" size="sm" onClick={() => setAddModalOpen(false)}>
							Cancel
						</Button>
						<Button type="submit" form="add-job-form" variant="primary" size="sm">
							Save Job
						</Button>
					</>
				}
			>
				<form
					id="add-job-form"
					className="space-y-3"
					onSubmit={(e) => {
						e.preventDefault();
						void handleCreateManualJob();
					}}
				>
					<Input
						label="Company"
						placeholder="e.g. Stripe"
						value={addForm.company}
						error={addErrors.company}
						onChange={(e) => {
							setAddForm((prev) => ({ ...prev, company: e.target.value }));
							if (addErrors.company) {
								setAddErrors((prev) => ({ ...prev, company: undefined }));
							}
						}}
					/>
					<Input
						label="Role"
						placeholder="e.g. Senior Frontend Engineer"
						value={addForm.role}
						error={addErrors.role}
						onChange={(e) => {
							setAddForm((prev) => ({ ...prev, role: e.target.value }));
							if (addErrors.role) {
								setAddErrors((prev) => ({ ...prev, role: undefined }));
							}
						}}
					/>
					<Input
						label="Job URL"
						placeholder="https://boards.greenhouse.io/..."
						value={addForm.url}
						error={addErrors.url}
						onChange={(e) => {
							setAddForm((prev) => ({ ...prev, url: e.target.value }));
							if (addErrors.url) {
								setAddErrors((prev) => ({ ...prev, url: undefined }));
							}
						}}
					/>
					<div className="grid grid-cols-2 gap-3">
						<Select
							label="Platform"
							value={addForm.atsPlatform}
							options={ATS_PLATFORM_OPTIONS}
							onChange={(e) =>
								setAddForm((prev) => ({ ...prev, atsPlatform: e.target.value as AtsPlatform }))
							}
						/>
						<Select
							label="Status"
							value={addForm.status}
							options={STATUS_OPTIONS}
							onChange={(e) =>
								setAddForm((prev) => ({ ...prev, status: e.target.value as ApplicationStatus }))
							}
						/>
					</div>
					<Select
						label="Linked Resume"
						value={addForm.resumeVariantId}
						options={baseResumeOptions}
						onChange={(e) => setAddForm((prev) => ({ ...prev, resumeVariantId: e.target.value }))}
					/>
					<Textarea
						label="Notes"
						rows={3}
						placeholder="Referral contact, compensation band, or follow-up dates..."
						value={addForm.notes}
						onChange={(e) => setAddForm((prev) => ({ ...prev, notes: e.target.value }))}
					/>
				</form>
			</Modal>
		</div>
	);
}
