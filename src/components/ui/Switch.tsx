import { useId } from "react";

export interface SwitchProps {
	checked: boolean;
	onChange: (checked: boolean) => void;
	label?: string;
	description?: string;
	disabled?: boolean;
	id?: string;
}

export function Switch({
	checked,
	onChange,
	label,
	description,
	disabled = false,
	id,
}: SwitchProps) {
	const autoId = useId();
	const switchId = id ?? autoId;

	return (
		<div className="flex items-start justify-between gap-3">
			{label || description ? (
				<div className="flex flex-col">
					{label ? (
						<label htmlFor={switchId} className="text-sm font-medium text-ink cursor-pointer">
							{label}
						</label>
					) : null}
					{description ? <span className="text-xs text-ink-muted">{description}</span> : null}
				</div>
			) : null}
			<button
				id={switchId}
				type="button"
				role="switch"
				aria-checked={checked}
				disabled={disabled}
				onClick={() => onChange(!checked)}
				className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-[var(--radius-full)] border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed ${
					checked ? "bg-brand border-brand" : "bg-subtle border-border-strong"
				}`}
			>
				<span
					className={`inline-block h-3.5 w-3.5 transform rounded-[var(--radius-full)] bg-surface shadow-[var(--shadow-sm)] transition-transform ${
						checked ? "translate-x-4" : "translate-x-0.5"
					}`}
				/>
			</button>
		</div>
	);
}
