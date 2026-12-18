import type { HTMLAttributes } from "react";

export type ProgressBarVariant = "primary" | "success" | "warning" | "danger";
export type ProgressBarSize = "sm" | "md";

export interface ProgressBarProps extends Omit<HTMLAttributes<HTMLDivElement>, "role"> {
	value: number;
	min?: number;
	max?: number;
	label: string;
	variant?: ProgressBarVariant;
	size?: ProgressBarSize;
}

const VARIANT_CLASSES: Record<ProgressBarVariant, string> = {
	primary: "bg-brand",
	success: "bg-[var(--color-success)]",
	warning: "bg-[var(--color-warning)]",
	danger: "bg-[var(--color-danger)]",
};

const SIZE_CLASSES: Record<ProgressBarSize, string> = {
	sm: "h-1.5",
	md: "h-2",
};

export function ProgressBar({
	value,
	min = 0,
	max = 100,
	label,
	variant = "primary",
	size = "md",
	className = "",
	...props
}: ProgressBarProps) {
	const safeMin = Number.isFinite(min) ? min : 0;
	const safeMax = Number.isFinite(max) && max > safeMin ? max : safeMin + 100;
	const clampedValue = Math.min(
		safeMax,
		Math.max(safeMin, Number.isFinite(value) ? value : safeMin),
	);
	const percent = Math.round(((clampedValue - safeMin) / (safeMax - safeMin)) * 100);

	return (
		/* biome-ignore lint/a11y/useFocusableInteractive: progressbar is a read-only status indicator */
		<div
			role="progressbar"
			aria-label={label}
			aria-valuemin={safeMin}
			aria-valuemax={safeMax}
			aria-valuenow={clampedValue}
			className={`${SIZE_CLASSES[size]} w-full overflow-hidden rounded-[var(--radius-full)] bg-subtle ${className}`}
			{...props}
		>
			<div
				className={`h-full transition-all duration-300 ${VARIANT_CLASSES[variant]}`}
				style={{ width: `${percent}%` }}
			/>
		</div>
	);
}
