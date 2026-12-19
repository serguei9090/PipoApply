import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useEffect } from "react";

export type ToastVariant = "info" | "success" | "warning" | "danger";

export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastProps {
	message: string;
	variant?: ToastVariant;
	onDismiss?: () => void;
	durationMs?: number;
	action?: ToastAction;
}

const VARIANT_STYLES: Record<ToastVariant, string> = {
	info: "bg-surface text-ink border-border-strong",
	success:
		"bg-[var(--color-success-soft)] text-[var(--color-success)] border-[var(--color-success-border)]",
	warning:
		"bg-[var(--color-warning-soft)] text-[var(--color-warning)] border-[var(--color-warning-border)]",
	danger:
		"bg-[var(--color-danger-soft)] text-[var(--color-danger)] border-[var(--color-danger-border)]",
};

export function Toast({ message, variant = "info", onDismiss, durationMs, action }: ToastProps) {
	const effectiveDurationMs = durationMs ?? (variant === "danger" ? 0 : 3500);

	useEffect(() => {
		if (!onDismiss || effectiveDurationMs <= 0) return;
		const timer = window.setTimeout(onDismiss, effectiveDurationMs);
		return () => window.clearTimeout(timer);
	}, [onDismiss, effectiveDurationMs]);

	const Icon = variant === "success" ? CircleCheck : variant === "info" ? Info : CircleAlert;

	return (
		<div
			role={variant === "danger" ? "alert" : "status"}
			aria-live={variant === "danger" ? "assertive" : "polite"}
			className={`flex items-start justify-between gap-2.5 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs font-medium shadow-[var(--shadow-md)] ${VARIANT_STYLES[variant]}`}
		>
			<div className="flex items-start gap-2.5 min-w-0 flex-1">
				<Icon className="mt-0.5 h-4 w-4 shrink-0" />
				<span className="min-w-0 flex-1 break-words leading-relaxed">{message}</span>
			</div>
			<div className="flex shrink-0 items-center gap-1.5">
				{action ? (
					<button
						type="button"
						onClick={action.onClick}
						className="inline-flex min-h-6 items-center justify-center rounded border border-current/25 px-2 py-0.5 text-xs font-semibold hover:bg-current/10 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						{action.label}
					</button>
				) : null}
				{onDismiss ? (
					<button
						type="button"
						onClick={onDismiss}
						aria-label="Dismiss notification"
						className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded p-1 hover:opacity-75 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						<X className="h-3.5 w-3.5" aria-hidden="true" />
					</button>
				) : null}
			</div>
		</div>
	);
}
