import { ArrowDown, ArrowUp } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

export interface DataTableColumn<T> {
	key: string;
	header: string;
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
	onRowClick?: (row: T) => void;
	selectedRowKey?: string | null;
}

export function DataTable<T>({
	rows,
	columns,
	getRowKey,
	empty,
	defaultSortKey,
	defaultSortDir = "desc",
	onRowClick,
	selectedRowKey,
}: DataTableProps<T>) {
	const [sortKey, setSortKey] = useState<string | null>(defaultSortKey ?? null);
	const [sortDir, setSortDir] = useState<"asc" | "desc">(defaultSortDir);

	const sortedRows = useMemo(() => {
		if (!sortKey) return rows;
		const col = columns.find((c) => c.key === sortKey);
		if (!col?.sortValue) return rows;
		const getVal = col.sortValue;
		return [...rows].sort((a, b) => {
			const av = getVal(a);
			const bv = getVal(b);
			const cmp =
				typeof av === "number" && typeof bv === "number"
					? av - bv
					: String(av).localeCompare(String(bv));
			return sortDir === "asc" ? cmp : -cmp;
		});
	}, [rows, columns, sortKey, sortDir]);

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
											className="inline-flex items-center gap-1 hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)] rounded"
										>
											<span>{col.header}</span>
											{sortKey === col.key ? (
												sortDir === "asc" ? (
													<ArrowUp className="h-3 w-3" aria-hidden="true" />
												) : (
													<ArrowDown className="h-3 w-3" aria-hidden="true" />
												)
											) : null}
										</button>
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
						const isSelected = selectedRowKey !== null && selectedRowKey === rowKey;
						return (
							<tr
								key={rowKey}
								tabIndex={onRowClick ? 0 : undefined}
								aria-selected={onRowClick ? isSelected : undefined}
								onClick={onRowClick ? () => onRowClick(row) : undefined}
								onKeyDown={
									onRowClick
										? (event) => {
												if (
													event.target === event.currentTarget &&
													(event.key === "Enter" || event.key === " ")
												) {
													event.preventDefault();
													onRowClick(row);
												}
											}
										: undefined
								}
								className={`transition-colors ${onRowClick ? "cursor-pointer focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[var(--color-focus-ring)]" : ""} ${
									isSelected ? "bg-brand-soft/45 hover:bg-brand-soft/60" : "hover:bg-subtle/40"
								}`}
							>
								{columns.map((col) => (
									<td key={col.key} className={`px-3 py-2.5 align-middle ${col.className ?? ""}`}>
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
