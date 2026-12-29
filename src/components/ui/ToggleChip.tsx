import type { ButtonHTMLAttributes } from "react";

export type ToggleChipVariant = "outline" | "solid";

export interface ToggleChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
	pressed: boolean;
	variant?: ToggleChipVariant;
}

const VARIANT_CLASSES: Record<ToggleChipVariant, { pressed: string; unpressed: string }> = {
	outline: {
		pressed: "border border-brand bg-brand-soft text-brand",
		unpressed: "border border-border-strong bg-subtle text-ink-muted hover:text-ink",
	},
	solid: {
		pressed: "border border-transparent bg-brand text-[var(--color-primary-text)]",
		unpressed: "border border-transparent bg-subtle text-ink-secondary hover:text-ink",
	},
};

export function ToggleChip({
	pressed,
	variant = "outline",
	className = "",
	children,
	...props
}: ToggleChipProps) {
	const stateClasses = pressed
		? VARIANT_CLASSES[variant].pressed
		: VARIANT_CLASSES[variant].unpressed;

	return (
		<button
			type="button"
			aria-pressed={pressed}
			className={`inline-flex min-h-6 items-center justify-center rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed ${stateClasses} ${className}`}
			{...props}
		>
			{children}
		</button>
	);
}
