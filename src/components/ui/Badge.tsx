import type { HTMLAttributes, ReactNode } from "react";

export type BadgeVariant = "neutral" | "primary" | "success" | "warning" | "danger" | "ai";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
	variant?: BadgeVariant;
	icon?: ReactNode;
}

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
	neutral: "bg-subtle text-ink-secondary border-border",
	primary: "bg-brand-soft text-brand border-brand/25",
	success:
		"bg-[var(--color-success-soft)] text-[var(--color-success)] border-[var(--color-success-border)]",
	warning:
		"bg-[var(--color-warning-soft)] text-[var(--color-warning)] border-[var(--color-warning-border)]",
	danger:
		"bg-[var(--color-danger-soft)] text-[var(--color-danger)] border-[var(--color-danger-border)]",
	ai: "bg-[var(--color-ai-soft)] text-[var(--color-ai)] border-[var(--color-ai-border)]",
};

export function Badge({
	variant = "neutral",
	icon,
	className = "",
	children,
	...props
}: BadgeProps) {
	if (!icon) {
		return (
			<span
				className={`inline-block max-w-full shrink-0 truncate align-middle rounded-[var(--radius-full)] border px-2 py-0.5 text-xs font-medium ${VARIANT_CLASSES[variant]} ${className}`}
				{...props}
			>
				{children}
			</span>
		);
	}

	return (
		<span
			className={`inline-flex max-w-full shrink-0 items-center gap-1 rounded-[var(--radius-full)] border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${VARIANT_CLASSES[variant]} ${className}`}
			{...props}
		>
			<span className="shrink-0">{icon}</span>
			<span className="min-w-0 truncate">{children}</span>
		</span>
	);
}
