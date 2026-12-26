import type { ComponentPropsWithRef, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "ai";
export type ButtonSize = "xs" | "sm" | "md";

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
	variant?: ButtonVariant;
	size?: ButtonSize;
	fullWidth?: boolean;
	leftIcon?: ReactNode;
	rightIcon?: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
	primary:
		"bg-brand text-[var(--color-primary-text)] hover:bg-brand-hover border border-transparent shadow-[var(--shadow-sm)]",
	secondary:
		"bg-surface text-ink border border-border-strong hover:bg-subtle shadow-[var(--shadow-sm)]",
	ghost:
		"bg-transparent text-ink-secondary hover:bg-subtle hover:text-ink border border-transparent",
	danger:
		"bg-[var(--color-danger)] text-[var(--color-danger-text)] hover:opacity-90 border border-transparent shadow-[var(--shadow-sm)]",
	ai: "bg-[var(--color-ai)] text-[var(--color-ai-text)] hover:bg-[var(--color-ai-hover)] border border-transparent shadow-[var(--shadow-sm)]",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
	xs: "min-h-6 min-w-6 px-2 py-0.5 text-[11px] gap-1 rounded-[var(--radius-sm)]",
	sm: "min-h-8 px-2.5 py-1.5 text-xs gap-1.5 rounded-[var(--radius-sm)]",
	md: "min-h-9 px-3.5 py-1.5 text-sm gap-2 rounded-[var(--radius-md)]",
};

export function Button({
	variant = "secondary",
	size = "md",
	fullWidth = false,
	leftIcon,
	rightIcon,
	className = "",
	type = "button",
	disabled,
	children,
	...props
}: ButtonProps) {
	return (
		<button
			type={type}
			disabled={disabled}
			className={`inline-flex items-center justify-center text-center font-medium transition-colors cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${fullWidth ? "w-full" : ""} ${className}`}
			{...props}
		>
			{leftIcon ? <span className="shrink-0">{leftIcon}</span> : null}
			{children}
			{rightIcon ? <span className="shrink-0">{rightIcon}</span> : null}
		</button>
	);
}
