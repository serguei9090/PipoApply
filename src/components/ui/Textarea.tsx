import { type TextareaHTMLAttributes, useId } from "react";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
	label?: string;
	hint?: string;
	error?: string;
	monospace?: boolean;
}

export function Textarea({
	label,
	hint,
	error,
	monospace = false,
	id,
	className = "",
	rows = 3,
	...props
}: TextareaProps) {
	const autoId = useId();
	const textareaId = id ?? autoId;
	const errorId = `${textareaId}-error`;

	return (
		<div className="flex flex-col gap-1">
			{label ? (
				<label htmlFor={textareaId} className="text-xs font-medium text-ink-secondary">
					{label}
				</label>
			) : null}
			<textarea
				id={textareaId}
				rows={rows}
				aria-invalid={error ? true : undefined}
				aria-describedby={error ? errorId : undefined}
				className={`w-full rounded-[var(--radius-md)] border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)] disabled:bg-subtle disabled:opacity-60 ${
					error ? "border-[var(--color-danger)]" : "border-border-strong hover:border-ink-muted"
				} ${monospace ? "font-mono text-xs" : "font-sans"} ${className}`}
				{...props}
			/>
			{error ? (
				<p id={errorId} role="alert" className="text-xs text-[var(--color-danger)]">
					{error}
				</p>
			) : hint ? (
				<p className="text-xs text-ink-muted">{hint}</p>
			) : null}
		</div>
	);
}
