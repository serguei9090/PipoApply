import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useEffect } from "react";

export type ToastVariant = "info" | "success" | "warning" | "danger";

export interface ToastProps {
	message: string;
	variant?: ToastVariant;
	onDismiss?: () => void;
	durationMs?: number;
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

export function Toast({ message, variant = "info", onDismiss, durationMs = 3500 }: ToastProps) {
	useEffect(() => {
		if (!onDismiss || durationMs <= 0) return;
		const timer = window.setTimeout(onDismiss, durationMs);
		return () => window.clearTimeout(timer);
	}, [onDismiss, durationMs]);

	const Icon = variant === "success" ? CheckCircle2 : variant === "info" ? Info : AlertCircle;

	return (
		<div
			role={variant === "danger" ? "alert" : "status"}
			aria-live={variant === "danger" ? "assertive" : "polite"}
			className={`flex items-center justify-between gap-2.5 rounded-[var(--radius-md)] border px-3 py-2 text-xs font-medium shadow-[var(--shadow-md)] ${VARIANT_STYLES[variant]}`}
		>
			<div className="flex items-center gap-2 min-w-0">
				<Icon className="h-4 w-4 shrink-0" />
				<span className="truncate">{message}</span>
			</div>
			{onDismiss ? (
				<button
					type="button"
					onClick={onDismiss}
					aria-label="Dismiss notification"
					className="rounded p-0.5 hover:opacity-75 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
				>
					<X className="h-3.5 w-3.5" />
				</button>
			) : null}
		</div>
	);
}
