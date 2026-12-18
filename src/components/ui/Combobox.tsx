import { ChevronDown, Search } from "lucide-react";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { ChipRemoveButton } from "./ChipRemoveButton";

export interface ComboboxOption {
	value: string;
	label: string;
	keywords?: readonly string[];
}

export interface ComboboxProps {
	value: string;
	onChange: (value: string) => void;
	options: readonly ComboboxOption[];
	label?: string;
	ariaLabel?: string;
	placeholder?: string;
	searchPlaceholder?: string;
	searchLabel?: string;
	emptyMessage?: string;
	clearable?: boolean;
	clearLabel?: string;
	leadingIcon?: ReactNode;
	filterOption?: (option: ComboboxOption, query: string) => boolean;
	className?: string;
	id?: string;
}

function defaultFilterOption(option: ComboboxOption, query: string): boolean {
	if (option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query)) {
		return true;
	}
	return option.keywords?.some((kw) => kw.toLowerCase().includes(query)) ?? false;
}

export function Combobox({
	value,
	onChange,
	options,
	label,
	ariaLabel,
	placeholder = "Select...",
	searchPlaceholder = "Search...",
	searchLabel,
	emptyMessage = "No matching options",
	clearable = true,
	clearLabel = "Clear selection",
	leadingIcon,
	filterOption = defaultFilterOption,
	className = "",
	id,
}: ComboboxProps) {
	const autoId = useId();
	const baseId = id ?? autoId;
	const triggerId = `${baseId}-trigger`;
	const labelId = `${baseId}-label`;
	const valueId = `${baseId}-value`;
	const searchInputId = `${baseId}-search`;
	const listboxId = `${baseId}-listbox`;

	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(-1);

	const containerRef = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const optionRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
	const wasOpenRef = useRef(false);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return options;
		return options.filter((opt) => filterOption(opt, q));
	}, [options, query, filterOption]);

	const closeAndRestoreFocus = useCallback(() => {
		setOpen(false);
		setQuery("");
		triggerRef.current?.focus();
	}, []);

	const handleSelect = useCallback(
		(nextValue: string) => {
			onChange(nextValue);
			setOpen(false);
			setQuery("");
			triggerRef.current?.focus();
		},
		[onChange],
	);

	const handleClear = useCallback(() => {
		onChange("");
		setQuery("");
		setOpen(false);
		triggerRef.current?.focus();
	}, [onChange]);

	useEffect(() => {
		if (open && !wasOpenRef.current) {
			const selectedIdx = options.findIndex((opt) => opt.value === value);
			setActiveIndex(selectedIdx >= 0 ? selectedIdx : options.length > 0 ? 0 : -1);
			inputRef.current?.focus();
		}
		wasOpenRef.current = open;
	}, [open, options, value]);

	const handleQueryChange = (nextQuery: string) => {
		setQuery(nextQuery);
		const trimmed = nextQuery.trim().toLowerCase();
		const nextFiltered = trimmed ? options.filter((opt) => filterOption(opt, trimmed)) : options;
		setActiveIndex(nextFiltered.length > 0 ? 0 : -1);
	};

	useEffect(() => {
		if (!open || activeIndex < 0) return;
		const activeEl = optionRefs.current.get(activeIndex);
		if (activeEl && typeof activeEl.scrollIntoView === "function") {
			activeEl.scrollIntoView({ block: "nearest" });
		}
	}, [activeIndex, open]);

	useEffect(() => {
		if (!open) return;
		const handleOutside = (e: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
				setOpen(false);
				setQuery("");
			}
		};
		const handleDocumentKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				closeAndRestoreFocus();
			}
		};
		document.addEventListener("mousedown", handleOutside);
		document.addEventListener("keydown", handleDocumentKey);
		return () => {
			document.removeEventListener("mousedown", handleOutside);
			document.removeEventListener("keydown", handleDocumentKey);
		};
	}, [open, closeAndRestoreFocus]);

	const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			closeAndRestoreFocus();
			return;
		}
		if (filtered.length === 0) return;

		if (e.key === "ArrowDown") {
			e.preventDefault();
			setActiveIndex((prev) => (prev < 0 ? 0 : Math.min(prev + 1, filtered.length - 1)));
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			setActiveIndex((prev) => (prev <= 0 ? 0 : prev - 1));
		} else if (e.key === "Home") {
			e.preventDefault();
			setActiveIndex(0);
		} else if (e.key === "End") {
			e.preventDefault();
			setActiveIndex(filtered.length - 1);
		} else if (e.key === "Enter") {
			e.preventDefault();
			const activeOpt = activeIndex >= 0 ? filtered[activeIndex] : undefined;
			if (activeOpt) {
				handleSelect(activeOpt.value);
			}
		}
	};

	const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
		if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
			e.preventDefault();
			setOpen(true);
		}
	};

	const selectedLabel = options.find((opt) => opt.value === value)?.label ?? (value || placeholder);
	const activeOptionId =
		open && activeIndex >= 0 && activeIndex < filtered.length
			? `${baseId}-option-${activeIndex}`
			: undefined;
	const resolvedSearchLabel = searchLabel ?? (label ? `Search ${label}` : searchPlaceholder);

	return (
		<div ref={containerRef} className={`relative ${className}`}>
			{label ? (
				<label
					id={labelId}
					htmlFor={triggerId}
					className="mb-1 block text-xs font-medium text-ink-secondary"
				>
					{label}
				</label>
			) : null}
			<div className="flex w-full min-w-[165px] items-center rounded-[var(--radius-md)] border border-border bg-surface text-xs text-ink hover:border-brand/60">
				<button
					ref={triggerRef}
					id={triggerId}
					type="button"
					aria-haspopup="listbox"
					aria-expanded={open}
					aria-controls={listboxId}
					aria-labelledby={label ? `${labelId} ${valueId}` : undefined}
					aria-label={label ? undefined : (ariaLabel ?? placeholder)}
					onClick={() => setOpen((prev) => !prev)}
					onKeyDown={handleTriggerKeyDown}
					className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-[var(--radius-md)] px-2.5 py-1.5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
				>
					<span className="flex items-center gap-1.5 truncate">
						{leadingIcon ? (
							<span aria-hidden="true" className="inline-flex shrink-0 items-center">
								{leadingIcon}
							</span>
						) : null}
						<span id={valueId} className={value ? "text-ink" : "text-ink-secondary"}>
							{selectedLabel}
						</span>
					</span>
					<ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
				</button>
				{clearable && value ? (
					<ChipRemoveButton aria-label={clearLabel} onClick={handleClear} className="mr-1" />
				) : null}
			</div>

			{open ? (
				<div className="absolute left-0 z-40 mt-1 w-64 rounded-[var(--radius-md)] border border-border bg-surface p-1.5 shadow-lg">
					<div className="relative mb-1.5">
						<label htmlFor={searchInputId} className="sr-only">
							{resolvedSearchLabel}
						</label>
						<Search
							className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-ink-muted"
							aria-hidden="true"
						/>
						<input
							ref={inputRef}
							id={searchInputId}
							type="text"
							role="combobox"
							aria-autocomplete="list"
							aria-expanded={open}
							aria-controls={listboxId}
							aria-activedescendant={activeOptionId}
							value={query}
							onChange={(e) => handleQueryChange(e.target.value)}
							onKeyDown={handleInputKeyDown}
							placeholder={searchPlaceholder}
							className="w-full rounded-[var(--radius-sm)] border border-border bg-canvas py-1.5 pl-7 pr-2 text-xs text-ink focus:border-brand focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)]"
						/>
					</div>
					<div
						id={listboxId}
						// biome-ignore lint/a11y/useSemanticElements: WAI-ARIA 1.2 combobox popup requires role="listbox"
						role="listbox"
						tabIndex={-1}
						aria-labelledby={label ? labelId : undefined}
						aria-label={label ? undefined : (ariaLabel ?? "Options")}
						className="max-h-56 overflow-y-auto space-y-0.5"
					>
						{filtered.map((opt, index) => {
							const isSelected = opt.value === value;
							const isActive = index === activeIndex;
							return (
								<button
									key={opt.value || "__empty__"}
									ref={(el) => {
										if (el) {
											optionRefs.current.set(index, el);
										} else {
											optionRefs.current.delete(index);
										}
									}}
									id={`${baseId}-option-${index}`}
									type="button"
									// biome-ignore lint/a11y/useSemanticElements: WAI-ARIA 1.2 combobox options require role="option"
									role="option"
									tabIndex={-1}
									aria-selected={isSelected}
									onMouseEnter={() => setActiveIndex(index)}
									onClick={() => handleSelect(opt.value)}
									className={`flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs cursor-pointer ${
										isSelected
											? isActive
												? "bg-brand/20 font-semibold text-brand"
												: "bg-brand/15 font-semibold text-brand"
											: isActive
												? "bg-subtle text-ink"
												: "text-ink hover:bg-subtle"
									}`}
								>
									<span>{opt.label}</span>
								</button>
							);
						})}
					</div>
					{filtered.length === 0 ? (
						// biome-ignore lint/a11y/useSemanticElements: explicit role="status" live region for empty combobox matches
						<p role="status" aria-live="polite" className="px-2 py-2 text-xs text-ink-muted">
							{emptyMessage}
						</p>
					) : null}
				</div>
			) : null}
		</div>
	);
}
