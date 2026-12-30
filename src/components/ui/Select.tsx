import { type SelectHTMLAttributes, useId } from "react";

export interface SelectOption {
	value: string;
	label: string;
	disabled?: boolean;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
	label?: string;
	hint?: string;
	error?: string;
	options?: SelectOption[];
}

export function Select({
	label,
	hint,
	error,
	options,
	id,
	className = "",
	children,
	"aria-describedby": ariaDescribedBy,
	...props
}: SelectProps) {
	const autoId = useId();
	const selectId = id ?? autoId;
	const errorId = `${selectId}-error`;
	const hintId = `${selectId}-hint`;
	const describedBy =
		[ariaDescribedBy, error ? errorId : hint ? hintId : undefined].filter(Boolean).join(" ") ||
		undefined;

	return (
		<div className="flex flex-col gap-1">
			{label ? (
				<label htmlFor={selectId} className="text-xs font-medium text-ink-secondary">
					{label}
				</label>
			) : null}
			<select
				id={selectId}
				aria-invalid={error ? true : undefined}
				aria-describedby={describedBy}
				className={`min-h-9 py-1.5 w-full rounded-[var(--radius-md)] border bg-surface px-2.5 text-sm text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)] disabled:bg-subtle disabled:opacity-60 ${
					error ? "border-[var(--color-danger)]" : "border-border-strong hover:border-ink-muted"
				} ${className}`}
				{...props}
			>
				{options
					? options.map((opt) => (
							<option key={opt.value} value={opt.value} disabled={opt.disabled}>
								{opt.label}
							</option>
						))
					: children}
			</select>
			{error ? (
				<p id={errorId} role="alert" className="text-xs text-[var(--color-danger)]">
					{error}
				</p>
			) : hint ? (
				<p id={hintId} className="text-xs text-ink-muted">
					{hint}
				</p>
			) : null}
		</div>
	);
}
