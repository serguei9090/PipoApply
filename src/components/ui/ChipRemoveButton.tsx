import { X } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ChipRemoveButtonTone = "neutral" | "danger";

export interface ChipRemoveButtonProps
	extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "aria-label" | "children"> {
	"aria-label": string;
	icon?: ReactNode;
	tone?: ChipRemoveButtonTone;
}

const TONE_CLASSES: Record<ChipRemoveButtonTone, string> = {
	neutral: "text-ink-muted hover:bg-border-strong/50 hover:text-ink",
	danger: "text-ink-muted hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]",
};

export function ChipRemoveButton({
	"aria-label": ariaLabel,
	icon,
	tone = "neutral",
	className = "",
	...props
}: ChipRemoveButtonProps) {
	return (
		<button
			type="button"
			aria-label={ariaLabel}
			className={`inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded p-1 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed ${TONE_CLASSES[tone]} ${className}`}
			{...props}
		>
			{icon ? (
				<span aria-hidden="true" className="inline-flex items-center justify-center">
					{icon}
				</span>
			) : (
				<X className="h-3.5 w-3.5" aria-hidden="true" />
			)}
		</button>
	);
}
