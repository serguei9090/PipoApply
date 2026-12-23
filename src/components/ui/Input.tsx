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

	return (
		<div className="flex flex-col gap-1">
			{label || labelAccessory ? (
				<div className="flex items-center justify-between gap-2">
					{label ? (
						<label htmlFor={inputId} className="text-xs font-medium text-ink-secondary">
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
			<input
				id={inputId}
				aria-invalid={error ? true : undefined}
				aria-describedby={describedBy}
				className={`h-9 w-full rounded-[var(--radius-md)] border bg-surface px-3 text-sm text-ink placeholder:text-ink-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)] disabled:bg-subtle disabled:opacity-60 ${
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
