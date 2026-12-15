import { ExternalLink, History, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import {
	ConfirmDialog,
	DataTable,
	type DataTableColumn,
	EmptyState,
	PageHeader,
} from "../../../components/common";
import { Badge, Button, Input, Select, Toast } from "../../../components/ui";
import type {
	ApplicationHistoryEntry,
	ApplicationStatus,
	HistoryStore,
} from "../../../core/schema";
import { localStore } from "../../../core/storage";

export interface HistoryViewProps {
	history: HistoryStore;
	onHistoryChange: (next: HistoryStore) => void;
}

const STATUS_OPTIONS: Array<{ value: ApplicationStatus; label: string }> = [
	{ value: "filled", label: "Filled" },
	{ value: "submitted", label: "Submitted" },
	{ value: "interview", label: "Interview" },
	{ value: "rejected", label: "Rejected" },
	{ value: "archived", label: "Archived" },
];

const FILTER_OPTIONS = [{ value: "all", label: "All Statuses" }, ...STATUS_OPTIONS];

export function HistoryView({ history, onHistoryChange }: HistoryViewProps) {
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<string>("all");
	const [pendingDelete, setPendingDelete] = useState<ApplicationHistoryEntry | null>(null);
	const [toast, setToast] = useState<string | null>(null);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return history.entries.filter((entry) => {
			if (statusFilter !== "all" && entry.status !== statusFilter) return false;
			if (!q) return true;
			return (
				entry.company.toLowerCase().includes(q) ||
				entry.role.toLowerCase().includes(q) ||
				entry.canonicalUrl.toLowerCase().includes(q) ||
				entry.atsPlatform.toLowerCase().includes(q)
			);
		});
	}, [history.entries, query, statusFilter]);

	const handleStatusChange = async (id: string, status: ApplicationStatus) => {
		const nextEntries = history.entries.map((entry) =>
			entry.id === id ? { ...entry, status, updatedAt: new Date().toISOString() } : entry,
		);
		const nextStore: HistoryStore = { ...history, entries: nextEntries };
		await localStore.setHistory(nextStore);
		onHistoryChange(nextStore);
		setToast("Application status updated.");
	};

	const handleConfirmDelete = async () => {
		if (!pendingDelete) return;
		const nextStore: HistoryStore = {
			...history,
			entries: history.entries.filter((e) => e.id !== pendingDelete.id),
		};
		await localStore.setHistory(nextStore);
		onHistoryChange(nextStore);
		setPendingDelete(null);
		setToast("Application entry deleted.");
	};

	const columns: DataTableColumn<ApplicationHistoryEntry>[] = [
		{
			key: "company",
			header: "Company & Role",
			sortable: true,
			sortValue: (row) => `${row.company} ${row.role}`,
			render: (row) => (
				<div className="min-w-0">
					<p className="font-medium text-ink truncate">{row.company || "Unknown Company"}</p>
					<p className="text-xs text-ink-secondary truncate">{row.role || row.canonicalUrl}</p>
				</div>
			),
		},
		{
			key: "ats",
			header: "ATS",
			sortable: true,
			sortValue: (row) => row.atsPlatform,
			render: (row) => <Badge variant="neutral">{row.atsPlatform}</Badge>,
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
					onChange={(e) => handleStatusChange(row.id, e.target.value as ApplicationStatus)}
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
				<span className="font-mono text-xs text-ink-muted">{row.updatedAt.slice(0, 10)}</span>
			),
		},
		{
			key: "actions",
			header: "",
			className: "text-right",
			render: (row) => (
				<div className="inline-flex items-center gap-1">
					{row.canonicalUrl ? (
						<a
							href={row.canonicalUrl}
							target="_blank"
							rel="noreferrer"
							aria-label={`Open ${row.company || "job"} link`}
							className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-ink-secondary hover:bg-subtle hover:text-ink"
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
			/>

			{toast ? <Toast message={toast} variant="success" onDismiss={() => setToast(null)} /> : null}

			<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
				<div className="sm:col-span-2">
					<Input
						placeholder="Filter by company, role, URL, or ATS..."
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

			<DataTable
				rows={filtered}
				columns={columns}
				getRowKey={(row) => row.id}
				defaultSortKey="date"
				defaultSortDir="desc"
				empty={
					<EmptyState
						icon={<History className="h-5 w-5" />}
						title={
							history.entries.length === 0
								? "No applications logged yet"
								: "No matching applications"
						}
						description="Applications are logged automatically when you fill a form with PipoApply."
					/>
				}
			/>

			<ConfirmDialog
				open={pendingDelete !== null}
				title="Delete Application History Entry"
				message={`Remove "${pendingDelete?.company || pendingDelete?.canonicalUrl || ""}" from your history?`}
				confirmLabel="Delete"
				onConfirm={handleConfirmDelete}
				onCancel={() => setPendingDelete(null)}
			/>
		</div>
	);
}
