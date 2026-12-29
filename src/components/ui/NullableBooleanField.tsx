import { useId } from "react";

export interface NullableBooleanFieldProps {
	value: boolean | null;
	onChange: (next: boolean | null) => void;
	label: string;
	description?: string;
	required?: boolean;
	error?: string;
	disabled?: boolean;
	allowUnset?: boolean;
	id?: string;
}

export function NullableBooleanField({
	value,
	onChange,
	label,
	description,
	required = false,
	error,
	disabled = false,
	allowUnset = true,
	id,
}: NullableBooleanFieldProps) {
	const autoId = useId();
	const groupId = id ?? autoId;
	const descriptionId = `${groupId}-description`;
	const errorId = `${groupId}-error`;
	const describedBy =
		[description ? descriptionId : undefined, error ? errorId : undefined]
			.filter(Boolean)
			.join(" ") || undefined;

	const options: Array<{ key: string; label: string; optionValue: boolean | null }> = [
		...(allowUnset ? [{ key: "unset", label: "Not set", optionValue: null }] : []),
		{ key: "yes", label: "Yes", optionValue: true },
		{ key: "no", label: "No", optionValue: false },
	];

	return (
		<div
			className={`flex min-h-[48px] flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border px-3.5 py-2.5 transition-colors ${
				error
					? "border-[var(--color-danger-border)] bg-[var(--color-danger-soft)]/60"
					: value !== null
						? "border-brand/40 bg-brand-soft/30"
						: required
							? "border-[var(--color-warning-border)] bg-[var(--color-warning-soft)]/50"
							: "border-border bg-subtle/25"
			} ${disabled ? "opacity-60" : ""}`}
		>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-1.5 text-sm font-medium text-ink">
					<span>{label}</span>
					{required && value === null ? (
						<span
							className={`text-[11px] font-semibold ${
								error ? "text-[var(--color-danger)]" : "text-[var(--color-warning)]"
							}`}
						>
							Required
						</span>
					) : null}
				</div>
				{description ? (
					<p id={descriptionId} className="mt-0.5 text-xs text-ink-muted">
						{description}
					</p>
				) : null}
				{error ? (
					<p
						id={errorId}
						role="alert"
						className="mt-1 text-xs font-medium text-[var(--color-danger)]"
					>
						{error}
					</p>
				) : null}
			</div>

			<fieldset
				id={groupId}
				aria-describedby={describedBy}
				className="m-0 min-w-0 shrink-0 rounded-[var(--radius-md)] border border-border-strong bg-surface p-0.5"
			>
				<legend className="sr-only">{label}</legend>
				<div className="inline-flex items-center">
					{options.map((opt) => {
						const selected = value === opt.optionValue;
						return (
							<button
								key={opt.key}
								type="button"
								aria-pressed={selected}
								disabled={disabled}
								onClick={() => onChange(opt.optionValue)}
								className={`rounded-[calc(var(--radius-md)-2px)] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed ${
									selected
										? opt.optionValue === null
											? "bg-subtle text-ink"
											: "bg-brand text-[var(--color-primary-text)]"
										: "text-ink-secondary hover:bg-subtle hover:text-ink"
								}`}
							>
								{opt.label}
							</button>
						);
					})}
				</div>
			</fieldset>
		</div>
	);
}
