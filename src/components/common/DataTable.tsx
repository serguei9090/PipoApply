import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { type ReactNode, memo, useMemo, useState } from "react";

export interface DataTableColumn<T> {
	key: string;
	header: string;
	headerVisuallyHidden?: boolean;
	sortable?: boolean;
	sortValue?: (row: T) => string | number;
	render: (row: T) => ReactNode;
	className?: string;
}

export interface DataTableProps<T> {
	rows: T[];
	columns: DataTableColumn<T>[];
	getRowKey: (row: T) => string;
	empty?: ReactNode;
	defaultSortKey?: string;
	defaultSortDir?: "asc" | "desc";
	selectedRowKey?: string | null;
}

function DataTableInner<T>({
	rows,
	columns,
	getRowKey,
	empty,
	defaultSortKey,
	defaultSortDir = "desc",
	selectedRowKey,
}: DataTableProps<T>) {
	const [sortKey, setSortKey] = useState<string | null>(defaultSortKey ?? null);
	const [sortDir, setSortDir] = useState<"asc" | "desc">(defaultSortDir);

	const activeSortValue = sortKey ? columns.find((c) => c.key === sortKey)?.sortValue : undefined;

	const sortedRows = useMemo(() => {
		if (!activeSortValue) return rows;
		return [...rows].sort((a, b) => {
			const av = activeSortValue(a);
			const bv = activeSortValue(b);
			const cmp =
				typeof av === "number" && typeof bv === "number"
					? av - bv
					: String(av).localeCompare(String(bv));
			return sortDir === "asc" ? cmp : -cmp;
		});
	}, [rows, activeSortValue, sortDir]);

	const handleSort = (key: string) => {
		if (sortKey === key) {
			setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
		} else {
			setSortKey(key);
			setSortDir("asc");
		}
	};

	if (rows.length === 0 && empty) {
		return <>{empty}</>;
	}

	return (
		<div className="overflow-x-auto rounded-[var(--radius-lg)] border border-border bg-surface shadow-[var(--shadow-sm)]">
			<table className="w-full border-collapse text-left text-sm">
				<thead>
					<tr className="border-b border-border bg-subtle/60 text-xs font-medium text-ink-secondary">
						{columns.map((col) => {
							const isSortable = Boolean(col.sortable && col.sortValue);
							const ariaSort = isSortable
								? sortKey === col.key
									? sortDir === "asc"
										? "ascending"
										: "descending"
									: "none"
								: undefined;
							return (
								<th
									key={col.key}
									scope="col"
									aria-sort={ariaSort}
									className={`px-3 py-2.5 whitespace-nowrap ${col.className ?? ""}`}
								>
									{isSortable ? (
										<button
											type="button"
											onClick={() => handleSort(col.key)}
											className={`group -mx-1 -my-1 inline-flex min-h-6 min-w-6 items-center justify-center gap-1 rounded px-1 py-1 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${
												sortKey === col.key
													? "text-brand font-semibold"
													: "hover:text-ink focus-visible:text-ink"
											}`}
										>
											<span className={col.headerVisuallyHidden ? "sr-only" : undefined}>
												{col.header}
											</span>
											{sortKey === col.key ? (
												sortDir === "asc" ? (
													<ArrowUp className="h-3 w-3 shrink-0 text-brand" aria-hidden="true" />
												) : (
													<ArrowDown className="h-3 w-3 shrink-0 text-brand" aria-hidden="true" />
												)
											) : (
												<ArrowUpDown
													className="h-3 w-3 shrink-0 text-ink-muted transition-colors group-hover:text-ink group-focus-visible:text-ink"
													aria-hidden="true"
												/>
											)}
										</button>
									) : col.headerVisuallyHidden ? (
										<span className="sr-only">{col.header}</span>
									) : (
										col.header
									)}
								</th>
							);
						})}
					</tr>
				</thead>
				<tbody className="divide-y divide-border">
					{sortedRows.map((row) => {
						const rowKey = getRowKey(row);
						const isSelected = selectedRowKey != null && selectedRowKey === rowKey;
						return (
							<tr
								key={rowKey}
								aria-current={isSelected ? "true" : undefined}
								className={`transition-colors ${
									isSelected
										? "border-l-2 border-l-brand bg-brand-soft/45 hover:bg-brand-soft/60"
										: "border-l-2 border-l-transparent hover:bg-subtle/40"
								}`}
							>
								{columns.map((col, colIndex) => (
									<td key={col.key} className={`px-3 py-2.5 align-middle ${col.className ?? ""}`}>
										{isSelected && colIndex === 0 ? (
											<span className="sr-only">Selected</span>
										) : null}
										{col.render(row)}
									</td>
								))}
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

export const DataTable = memo(DataTableInner) as typeof DataTableInner;
