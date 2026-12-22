import { useId } from "react";

export interface SwitchProps {
	checked: boolean;
	onChange: (checked: boolean) => void;
	label?: string;
	description?: string;
	variant?: "inline" | "card";
	onLabel?: string;
	offLabel?: string;
	disabled?: boolean;
	id?: string;
	"aria-describedby"?: string;
}

export function Switch({
	checked,
	onChange,
	label,
	description,
	variant = "inline",
	onLabel = "On",
	offLabel = "Off",
	disabled = false,
	id,
	"aria-describedby": ariaDescribedBy,
}: SwitchProps) {
	const autoId = useId();
	const switchId = id ?? autoId;
	const descriptionId = `${switchId}-description`;
	const describedBy =
		[ariaDescribedBy, description ? descriptionId : undefined].filter(Boolean).join(" ") ||
		undefined;

	const track = (
		<button
			id={switchId}
			type="button"
			role="switch"
			aria-checked={checked}
			aria-describedby={describedBy}
			disabled={disabled}
			onClick={() => onChange(!checked)}
			className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-[var(--radius-full)] border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed ${
				checked ? "bg-brand border-brand" : "bg-subtle border-border-strong"
			}`}
		>
			<span
				className={`inline-block h-4 w-4 transform rounded-[var(--radius-full)] shadow-[var(--shadow-sm)] transition-transform ${
					checked ? "translate-x-5 bg-surface" : "translate-x-1 bg-ink-muted"
				}`}
			/>
		</button>
	);

	if (variant === "card") {
		return (
			<div
				className={`flex min-h-[44px] items-center justify-between gap-4 rounded-[var(--radius-md)] border px-3.5 py-2.5 transition-colors ${
					checked
						? "border-brand/40 bg-brand-soft/40"
						: "border-border bg-subtle/25 hover:bg-subtle/50"
				} ${disabled ? "opacity-60" : ""}`}
			>
				{label || description ? (
					<div className="min-w-0 flex flex-col">
						{label ? (
							<label
								htmlFor={switchId}
								className="text-sm font-medium text-ink cursor-pointer select-none"
							>
								{label}
							</label>
						) : null}
						{description ? (
							<span id={descriptionId} className="mt-0.5 text-xs text-ink-muted">
								{description}
							</span>
						) : null}
					</div>
				) : null}
				<div className="flex shrink-0 items-center gap-2">
					<span
						aria-hidden="true"
						className={`text-xs font-medium ${checked ? "text-brand" : "text-ink-muted"}`}
					>
						{checked ? onLabel : offLabel}
					</span>
					{track}
				</div>
			</div>
		);
	}

	return (
		<div className="flex min-h-[32px] items-center gap-3">
			{track}
			{label || description ? (
				<div className="flex flex-col">
					{label ? (
						<label
							htmlFor={switchId}
							className="text-sm font-medium text-ink cursor-pointer select-none"
						>
							{label}
						</label>
					) : null}
					{description ? (
						<span id={descriptionId} className="text-xs text-ink-muted">
							{description}
						</span>
					) : null}
				</div>
			) : null}
		</div>
	);
}
