import { type InputHTMLAttributes, type Ref, useId } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
	ref?: Ref<HTMLInputElement>;
	label?: string;
	labelAccessory?: import("react").ReactNode;
	hint?: string;
	error?: string;
	monospace?: boolean;
}

export function Input({
	label,
	labelAccessory,
	hint,
	error,
	monospace = false,
	id,
	className = "",
	required,
	value,
	"aria-describedby": ariaDescribedBy,
	...props
}: InputProps) {
	const autoId = useId();
	const inputId = id ?? autoId;
	const errorId = `${inputId}-error`;
	const hintId = `${inputId}-hint`;
	const describedBy =
		[ariaDescribedBy, error ? errorId : hint ? hintId : undefined].filter(Boolean).join(" ") ||
		undefined;
	const showRequiredBadge = Boolean(
		required && typeof value === "string" && value.trim().length === 0,
	);

	return (
		<div className="flex flex-col gap-1">
			{label || labelAccessory ? (
				<div className="flex items-center justify-between gap-2">
					{label ? (
						<div className="flex items-center gap-1.5">
							<label htmlFor={inputId} className="text-xs font-medium text-ink-secondary">
								{label}
							</label>
							{showRequiredBadge ? (
								<span className="inline-flex items-center rounded-[var(--radius-full)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-2 py-0.5 text-[11px] font-semibold leading-none text-[var(--color-warning)]">
									Required
								</span>
							) : null}
						</div>
					) : (
						<span />
					)}
					{labelAccessory ? (
						<div className="shrink-0 text-xs text-ink-muted">{labelAccessory}</div>
					) : null}
				</div>
			) : null}
			<input
				id={inputId}
				required={required}
				value={value}
				aria-invalid={error ? true : undefined}
				aria-describedby={describedBy}
				className={`min-h-9 py-1.5 w-full rounded-[var(--radius-md)] border bg-surface px-3 text-sm text-ink placeholder:text-ink-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)] disabled:bg-subtle disabled:opacity-60 ${
					error ? "border-[var(--color-danger)]" : "border-border-strong hover:border-ink-muted"
				} ${monospace ? "font-mono text-xs" : "font-sans"} ${className}`}
				{...props}
			/>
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
