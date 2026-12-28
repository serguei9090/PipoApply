import { ChevronDown, Plus, Search } from "lucide-react";
import {
	type FocusEvent as ReactFocusEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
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
	labelAccessory?: ReactNode;
	ariaLabel?: string;
	placeholder?: string;
	searchPlaceholder?: string;
	searchLabel?: string;
	emptyMessage?: string;
	footerHint?: string;
	clearable?: boolean;
	clearLabel?: string;
	leadingIcon?: ReactNode;
	filterOption?: (option: ComboboxOption, query: string) => boolean;
	allowCustomValue?: boolean;
	customValueLabel?: (query: string) => string;
	monospace?: boolean;
	fullWidthPopover?: boolean;
	matchCountLabel?: (matched: number, total: number) => string;
	className?: string;
	id?: string;
}

function defaultFilterOption(option: ComboboxOption, query: string): boolean {
	if (option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query)) {
		return true;
	}
	return option.keywords?.some((kw) => kw.toLowerCase().includes(query)) ?? false;
}

function defaultCustomValueLabel(query: string): string {
	return `Use "${query}"`;
}

export function Combobox({
	value,
	onChange,
	options,
	label,
	labelAccessory,
	ariaLabel,
	placeholder = "Select...",
	searchPlaceholder = "Search...",
	searchLabel,
	emptyMessage = "No matching options",
	footerHint,
	clearable = true,
	clearLabel = "Clear selection",
	leadingIcon,
	filterOption = defaultFilterOption,
	allowCustomValue = false,
	customValueLabel = defaultCustomValueLabel,
	monospace = false,
	fullWidthPopover = false,
	matchCountLabel,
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
	const shouldSelectQueryOnOpenRef = useRef(false);

	const trimmedQuery = query.trim();

	const filtered = useMemo(() => {
		const q = trimmedQuery.toLowerCase();
		if (!q) return options;
		return options.filter((opt) => filterOption(opt, q));
	}, [options, trimmedQuery, filterOption]);

	const hasExactOptionMatch = useMemo(
		() => trimmedQuery.length > 0 && options.some((opt) => opt.value === trimmedQuery),
		[options, trimmedQuery],
	);

	const showCustomOption = Boolean(
		allowCustomValue && trimmedQuery.length > 0 && !hasExactOptionMatch,
	);
	const customOptionIndex = filtered.length;
	const totalSelectable = filtered.length + (showCustomOption ? 1 : 0);

	const closePopover = useCallback(() => {
		setOpen(false);
		setQuery("");
		shouldSelectQueryOnOpenRef.current = false;
	}, []);

	const closeAndRestoreFocus = useCallback(() => {
		closePopover();
		triggerRef.current?.focus();
	}, [closePopover]);

	const openPopover = useCallback(() => {
		const trimmedValue = value.trim();
		const isUnlistedCustom =
			allowCustomValue &&
			trimmedValue.length > 0 &&
			!options.some((opt) => opt.value === trimmedValue);

		if (isUnlistedCustom) {
			const lower = trimmedValue.toLowerCase();
			const nextFiltered = options.filter((opt) => filterOption(opt, lower));
			const nextTotal = nextFiltered.length + 1;
			setQuery(trimmedValue);
			shouldSelectQueryOnOpenRef.current = true;
			setActiveIndex(nextTotal > 0 ? 0 : -1);
		} else {
			const selectedIdx = options.findIndex((opt) => opt.value === value);
			setQuery("");
			shouldSelectQueryOnOpenRef.current = false;
			setActiveIndex(selectedIdx >= 0 ? selectedIdx : options.length > 0 ? 0 : -1);
		}
		setOpen(true);
	}, [allowCustomValue, filterOption, options, value]);

	const handleSelect = useCallback(
		(nextValue: string) => {
			onChange(nextValue);
			closePopover();
			triggerRef.current?.focus();
		},
		[closePopover, onChange],
	);

	const handleClear = useCallback(() => {
		onChange("");
		closePopover();
		triggerRef.current?.focus();
	}, [closePopover, onChange]);

	useEffect(() => {
		if (open && !wasOpenRef.current) {
			const inputEl = inputRef.current;
			inputEl?.focus();
			if (shouldSelectQueryOnOpenRef.current) {
				shouldSelectQueryOnOpenRef.current = false;
				inputEl?.select();
			}
		}
		wasOpenRef.current = open;
	}, [open]);

	const handleQueryChange = (nextQuery: string) => {
		setQuery(nextQuery);
		const nextTrimmed = nextQuery.trim();
		const lower = nextTrimmed.toLowerCase();
		const nextFiltered = lower ? options.filter((opt) => filterOption(opt, lower)) : options;
		const nextHasExact = nextTrimmed.length > 0 && options.some((opt) => opt.value === nextTrimmed);
		const nextShowCustom = Boolean(allowCustomValue && nextTrimmed.length > 0 && !nextHasExact);
		const nextTotal = nextFiltered.length + (nextShowCustom ? 1 : 0);
		setActiveIndex(nextTotal > 0 ? 0 : -1);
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
				closePopover();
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
	}, [open, closeAndRestoreFocus, closePopover]);

	const handleContainerBlur = (e: ReactFocusEvent<HTMLDivElement>) => {
		if (!open) return;
		const nextFocused = e.relatedTarget as Node | null;
		if (nextFocused && containerRef.current?.contains(nextFocused)) {
			return;
		}
		closePopover();
	};

	const handlePopoverMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
		if (e.target !== inputRef.current) {
			e.preventDefault();
		}
	};

	const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			closeAndRestoreFocus();
			return;
		}
		if (e.key === "Tab") {
			// Do not call preventDefault() so native browser focus order stays intact.
			closePopover();
			return;
		}
		if (totalSelectable === 0) return;

		if (e.key === "ArrowDown") {
			e.preventDefault();
			setActiveIndex((prev) => (prev < 0 ? 0 : Math.min(prev + 1, totalSelectable - 1)));
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			setActiveIndex((prev) => (prev <= 0 ? 0 : prev - 1));
		} else if (e.key === "Home") {
			e.preventDefault();
			setActiveIndex(0);
		} else if (e.key === "End") {
			e.preventDefault();
			setActiveIndex(totalSelectable - 1);
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (showCustomOption && activeIndex === customOptionIndex) {
				handleSelect(trimmedQuery);
				return;
			}
			const activeOpt = activeIndex >= 0 ? filtered[activeIndex] : undefined;
			if (activeOpt) {
				handleSelect(activeOpt.value);
			} else if (showCustomOption) {
				handleSelect(trimmedQuery);
			}
		}
	};

	const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
		if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
			e.preventDefault();
			openPopover();
			return;
		}
		if (open && e.key === "Tab" && e.shiftKey) {
			closePopover();
		}
	};

	const hasAccessibleLabel = Boolean(label || ariaLabel);
	const selectedLabel = options.find((opt) => opt.value === value)?.label ?? (value || placeholder);
	const activeOptionId =
		open && activeIndex >= 0 && activeIndex < totalSelectable
			? `${baseId}-option-${activeIndex}`
			: undefined;
	const resolvedSearchLabel = searchLabel ?? (label ? `Search ${label}` : searchPlaceholder);
	const resolvedMatchCount = matchCountLabel
		? matchCountLabel(filtered.length, options.length)
		: null;

	return (
		<div ref={containerRef} onBlur={handleContainerBlur} className={`relative ${className}`}>
			{label || labelAccessory ? (
				<div className="mb-1 flex items-center justify-between gap-2">
					{label ? (
						<label
							id={labelId}
							htmlFor={triggerId}
							className="block text-xs font-medium text-ink-secondary"
						>
							{label}
						</label>
					) : (
						<span />
					)}
					{labelAccessory ? (
						<div className="shrink-0 text-xs text-ink-muted">{labelAccessory}</div>
					) : null}
				</div>
			) : null}
			{!label && ariaLabel ? (
				<span id={labelId} className="sr-only">
					{ariaLabel}
				</span>
			) : null}
			<div className="flex w-full min-w-[165px] items-center rounded-[var(--radius-md)] border border-border-strong bg-surface text-xs text-ink hover:border-brand/60">
				<button
					ref={triggerRef}
					id={triggerId}
					type="button"
					aria-haspopup="listbox"
					aria-expanded={open}
					aria-controls={open ? listboxId : undefined}
					aria-labelledby={hasAccessibleLabel ? `${labelId} ${valueId}` : undefined}
					onClick={() => (open ? closePopover() : openPopover())}
					onKeyDown={handleTriggerKeyDown}
					className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-[var(--radius-md)] px-2.5 py-1.5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
				>
					<span className="flex items-center gap-1.5 truncate">
						{leadingIcon ? (
							<span aria-hidden="true" className="inline-flex shrink-0 items-center">
								{leadingIcon}
							</span>
						) : null}
						<span
							id={valueId}
							className={`truncate ${value ? "text-ink" : "text-ink-secondary"} ${monospace ? "font-mono" : ""}`}
						>
							{selectedLabel}
						</span>
					</span>
					<ChevronDown
						className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform ${open ? "rotate-180" : ""}`}
						aria-hidden="true"
					/>
				</button>
				{clearable && value ? (
					<ChipRemoveButton aria-label={clearLabel} onClick={handleClear} className="mr-1" />
				) : null}
			</div>

			{open ? (
				<div
					onMouseDown={handlePopoverMouseDown}
					className={`absolute left-0 z-40 mt-1 rounded-[var(--radius-md)] border border-border bg-surface p-1.5 shadow-lg ${fullWidthPopover ? "w-full" : "w-64"}`}
				>
					<div className="mb-1.5 flex items-center gap-2">
						<div className="relative flex-1 min-w-0">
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
								className={`w-full rounded-[var(--radius-sm)] border border-border-strong bg-canvas py-1.5 pl-7 pr-2 text-xs text-ink focus:border-brand focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)] ${monospace ? "font-mono" : ""}`}
							/>
						</div>
						{resolvedMatchCount ? (
							// biome-ignore lint/a11y/useSemanticElements: explicit role="status" live region for combobox match counts
							<span
								role="status"
								aria-live="polite"
								aria-atomic="true"
								className="shrink-0 pr-1 text-[11px] font-medium text-ink-muted"
							>
								{resolvedMatchCount}
							</span>
						) : null}
					</div>
					<div
						id={listboxId}
						// biome-ignore lint/a11y/useSemanticElements: WAI-ARIA 1.2 combobox popup requires role="listbox"
						role="listbox"
						tabIndex={-1}
						aria-labelledby={hasAccessibleLabel ? labelId : undefined}
						aria-label={hasAccessibleLabel ? undefined : "Options"}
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
										monospace ? "font-mono" : ""
									} ${
										isSelected
											? isActive
												? "bg-brand/20 font-semibold text-brand-hover"
												: "bg-brand-soft font-semibold text-brand"
											: isActive
												? "bg-subtle text-ink"
												: "text-ink hover:bg-subtle"
									}`}
								>
									<span className="truncate">{opt.label}</span>
								</button>
							);
						})}
						{showCustomOption ? (
							<>
								{filtered.length > 0 ? (
									// biome-ignore lint/a11y/useValidAriaRole: WAI-ARIA 1.2 role="none" decorative divider inside role="listbox"
									<div role="none" aria-hidden="true" className="my-1 border-t border-border" />
								) : null}
								<button
									ref={(el) => {
										if (el) {
											optionRefs.current.set(customOptionIndex, el);
										} else {
											optionRefs.current.delete(customOptionIndex);
										}
									}}
									id={`${baseId}-option-${customOptionIndex}`}
									type="button"
									// biome-ignore lint/a11y/useSemanticElements: WAI-ARIA 1.2 combobox options require role="option"
									role="option"
									tabIndex={-1}
									aria-selected={value === trimmedQuery}
									onMouseEnter={() => setActiveIndex(customOptionIndex)}
									onClick={() => handleSelect(trimmedQuery)}
									className={`flex w-full items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs font-medium cursor-pointer ${
										activeIndex === customOptionIndex
											? "bg-[var(--color-ai-soft)] text-[var(--color-ai)]"
											: "text-[var(--color-ai)] hover:bg-[var(--color-ai-soft)]"
									}`}
								>
									<Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									<span className="truncate">{customValueLabel(trimmedQuery)}</span>
								</button>
							</>
						) : null}
					</div>
					{filtered.length === 0 && !showCustomOption ? (
						// biome-ignore lint/a11y/useSemanticElements: explicit role="status" live region for empty combobox matches
						<p role="status" aria-live="polite" className="px-2 py-2 text-xs text-ink-muted">
							{emptyMessage}
						</p>
					) : null}
					{footerHint ? (
						<div className="-mx-1.5 -mb-1.5 mt-1.5 rounded-b-[var(--radius-md)] border-t border-border bg-subtle/60 px-2.5 py-1.5 text-[11px] text-ink-muted">
							{footerHint}
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}
