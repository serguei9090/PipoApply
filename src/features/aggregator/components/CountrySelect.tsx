import { ChevronDown, Globe, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export interface CountryOption {
	value: string;
	label: string;
	aliases?: readonly string[];
}

export const COUNTRY_OPTIONS: readonly CountryOption[] = [
	{ value: "", label: "Any Country" },
	{ value: "United States", label: "United States", aliases: ["USA", "US", "U.S."] },
	{ value: "Canada", label: "Canada", aliases: ["CA"] },
	{ value: "United Kingdom", label: "United Kingdom", aliases: ["UK", "Great Britain", "England"] },
	{ value: "Germany", label: "Germany", aliases: ["DE", "Deutschland"] },
	{ value: "France", label: "France", aliases: ["FR"] },
	{ value: "Netherlands", label: "Netherlands", aliases: ["NL", "Holland"] },
	{ value: "Ireland", label: "Ireland", aliases: ["IE"] },
	{ value: "Spain", label: "Spain", aliases: ["ES"] },
	{ value: "Italy", label: "Italy", aliases: ["IT"] },
	{ value: "Portugal", label: "Portugal", aliases: ["PT"] },
	{ value: "Switzerland", label: "Switzerland", aliases: ["CH"] },
	{ value: "Sweden", label: "Sweden", aliases: ["SE"] },
	{ value: "Norway", label: "Norway", aliases: ["NO"] },
	{ value: "Denmark", label: "Denmark", aliases: ["DK"] },
	{ value: "Finland", label: "Finland", aliases: ["FI"] },
	{ value: "Poland", label: "Poland", aliases: ["PL"] },
	{ value: "Austria", label: "Austria", aliases: ["AT"] },
	{ value: "Belgium", label: "Belgium", aliases: ["BE"] },
	{ value: "Czechia", label: "Czechia", aliases: ["Czech Republic", "CZ"] },
	{ value: "Romania", label: "Romania", aliases: ["RO"] },
	{ value: "Australia", label: "Australia", aliases: ["AU"] },
	{ value: "New Zealand", label: "New Zealand", aliases: ["NZ"] },
	{ value: "India", label: "India", aliases: ["IN"] },
	{ value: "Singapore", label: "Singapore", aliases: ["SG"] },
	{ value: "Japan", label: "Japan", aliases: ["JP"] },
	{ value: "South Korea", label: "South Korea", aliases: ["KR", "Korea"] },
	{ value: "Israel", label: "Israel", aliases: ["IL"] },
	{ value: "United Arab Emirates", label: "United Arab Emirates", aliases: ["UAE", "Dubai"] },
	{ value: "Brazil", label: "Brazil", aliases: ["BR"] },
	{ value: "Mexico", label: "Mexico", aliases: ["MX"] },
	{ value: "Argentina", label: "Argentina", aliases: ["AR"] },
	{ value: "Colombia", label: "Colombia", aliases: ["CO"] },
	{ value: "Chile", label: "Chile", aliases: ["CL"] },
	{ value: "South Africa", label: "South Africa", aliases: ["ZA"] },
	{ value: "Philippines", label: "Philippines", aliases: ["PH"] },
	{ value: "Europe", label: "Europe (EU / EMEA)", aliases: ["EU", "EMEA"] },
	{ value: "Worldwide", label: "Worldwide / Anywhere", aliases: ["Global", "Anywhere"] },
];

export interface CountrySelectProps {
	value: string;
	onChange: (value: string) => void;
	label?: string;
	placeholder?: string;
	className?: string;
}

export function CountrySelect({
	value,
	onChange,
	label,
	placeholder = "Any Country",
	className = "",
}: CountrySelectProps) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const containerRef = useRef<HTMLDivElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		if (!open) return;
		inputRef.current?.focus();
		const handleOutside = (e: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
				setOpen(false);
			}
		};
		const handleKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", handleOutside);
		document.addEventListener("keydown", handleKey);
		return () => {
			document.removeEventListener("mousedown", handleOutside);
			document.removeEventListener("keydown", handleKey);
		};
	}, [open]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return COUNTRY_OPTIONS;
		return COUNTRY_OPTIONS.filter((opt) => {
			if (opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q)) {
				return true;
			}
			return opt.aliases?.some((a) => a.toLowerCase().includes(q)) ?? false;
		});
	}, [query]);

	const selectedLabel =
		COUNTRY_OPTIONS.find((opt) => opt.value === value)?.label ?? (value || placeholder);

	return (
		<div ref={containerRef} className={`relative ${className}`}>
			{label ? (
				<span className="mb-1 block text-xs font-medium text-ink-secondary">{label}</span>
			) : null}
			<div className="flex w-full min-w-[165px] items-center rounded-[var(--radius-md)] border border-border bg-surface text-xs text-ink hover:border-brand/60">
				<button
					type="button"
					aria-expanded={open}
					aria-label={label ?? "Filter by country"}
					onClick={() => setOpen((prev) => !prev)}
					className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2.5 py-1.5 text-left cursor-pointer"
				>
					<span className="flex items-center gap-1.5 truncate">
						<Globe className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
						<span className={value ? "text-ink" : "text-ink-secondary"}>{selectedLabel}</span>
					</span>
					<ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
				</button>
				{value ? (
					<button
						type="button"
						aria-label="Clear country filter"
						onClick={() => {
							onChange("");
							setQuery("");
						}}
						className="mr-1 rounded p-0.5 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer"
					>
						<X className="h-3 w-3" />
					</button>
				) : null}
			</div>

			{open ? (
				<div className="absolute left-0 z-40 mt-1 w-64 rounded-[var(--radius-md)] border border-border bg-surface p-1.5 shadow-lg">
					<div className="relative mb-1.5">
						<Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-ink-muted" />
						<input
							ref={inputRef}
							type="text"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Search country (e.g. United States)..."
							className="w-full rounded-[var(--radius-sm)] border border-border bg-canvas py-1.5 pl-7 pr-2 text-xs text-ink focus:border-brand focus:outline-none"
						/>
					</div>
					<div className="max-h-56 overflow-y-auto space-y-0.5">
						{filtered.length === 0 ? (
							<p className="px-2 py-2 text-xs text-ink-muted">No matching countries</p>
						) : (
							filtered.map((opt) => {
								const isSelected = opt.value === value;
								return (
									<button
										key={opt.value || "any"}
										type="button"
										aria-pressed={isSelected}
										onClick={() => {
											onChange(opt.value);
											setOpen(false);
											setQuery("");
										}}
										className={`flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs cursor-pointer ${
											isSelected
												? "bg-brand/15 font-semibold text-brand"
												: "text-ink hover:bg-subtle"
										}`}
									>
										<span>{opt.label}</span>
									</button>
								);
							})
						)}
					</div>
				</div>
			) : null}
		</div>
	);
}
