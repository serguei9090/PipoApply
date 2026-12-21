import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { type FocusEvent, useCallback, useEffect, useRef, useState } from "react";

export type ToastVariant = "info" | "success" | "warning" | "danger";

export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastProps {
	message: string;
	variant?: ToastVariant;
	action?: ToastAction;
	onDismiss?: () => void;
	durationMs?: number;
}

const VARIANT_STYLES: Record<ToastVariant, string> = {
	info: "bg-surface text-ink border-border-strong",
	success:
		"bg-surface bg-[linear-gradient(var(--color-success-soft),var(--color-success-soft))] text-[var(--color-success)] border-[var(--color-success-border)]",
	warning:
		"bg-surface bg-[linear-gradient(var(--color-warning-soft),var(--color-warning-soft))] text-[var(--color-warning)] border-[var(--color-warning-border)]",
	danger:
		"bg-surface bg-[linear-gradient(var(--color-danger-soft),var(--color-danger-soft))] text-[var(--color-danger)] border-[var(--color-danger-border)]",
};

export function Toast({ message, variant = "info", action, onDismiss, durationMs }: ToastProps) {
	const effectiveDurationMs = durationMs ?? (variant === "danger" ? 0 : 3500);
	const canAutoDismiss = Boolean(onDismiss) && effectiveDurationMs > 0;

	const [isPaused, setIsPaused] = useState(false);
	const isHoveredRef = useRef(false);
	const isFocusedRef = useRef(false);
	const remainingMsRef = useRef(effectiveDurationMs);
	const startedAtRef = useRef<number | null>(null);
	const timerRef = useRef<number | null>(null);
	const onDismissRef = useRef(onDismiss);
	onDismissRef.current = onDismiss;

	const clearTimer = useCallback(() => {
		if (timerRef.current !== null) {
			window.clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	const scheduleTimer = useCallback(
		(delayMs: number) => {
			clearTimer();
			if (!onDismissRef.current) return;
			if (delayMs <= 0) {
				startedAtRef.current = null;
				onDismissRef.current();
				return;
			}
			startedAtRef.current = Date.now();
			timerRef.current = window.setTimeout(() => {
				timerRef.current = null;
				startedAtRef.current = null;
				remainingMsRef.current = 0;
				onDismissRef.current?.();
			}, delayMs);
		},
		[clearTimer],
	);

	const pauseTimer = useCallback(() => {
		if (!canAutoDismiss) return;
		if (timerRef.current !== null) {
			clearTimer();
			if (startedAtRef.current !== null) {
				const elapsed = Date.now() - startedAtRef.current;
				remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed);
				startedAtRef.current = null;
			}
		}
		setIsPaused(true);
	}, [canAutoDismiss, clearTimer]);

	const resumeTimerIfIdle = useCallback(() => {
		if (isHoveredRef.current || isFocusedRef.current) return;
		setIsPaused(false);
		if (!canAutoDismiss) return;
		scheduleTimer(remainingMsRef.current);
	}, [canAutoDismiss, scheduleTimer]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset auto-dismiss timer when message or action changes
	useEffect(() => {
		clearTimer();
		startedAtRef.current = null;
		remainingMsRef.current = effectiveDurationMs;

		if (!onDismiss || effectiveDurationMs <= 0) {
			setIsPaused(false);
			return;
		}

		if (isHoveredRef.current || isFocusedRef.current) {
			setIsPaused(true);
			return;
		}

		setIsPaused(false);
		scheduleTimer(effectiveDurationMs);
		return () => {
			clearTimer();
			startedAtRef.current = null;
		};
	}, [onDismiss, effectiveDurationMs, message, action, clearTimer, scheduleTimer]);

	const handleMouseEnter = () => {
		isHoveredRef.current = true;
		pauseTimer();
	};

	const handleMouseLeave = () => {
		isHoveredRef.current = false;
		resumeTimerIfIdle();
	};

	const handleFocusCapture = () => {
		isFocusedRef.current = true;
		pauseTimer();
	};

	const handleBlurCapture = (event: FocusEvent<HTMLDivElement>) => {
		const nextTarget = event.relatedTarget as Node | null;
		if (nextTarget && event.currentTarget.contains(nextTarget)) {
			return;
		}
		isFocusedRef.current = false;
		resumeTimerIfIdle();
	};

	const Icon = variant === "success" ? CircleCheck : variant === "info" ? Info : CircleAlert;

	return (
		<div
			role={variant === "danger" ? "alert" : "status"}
			aria-live={variant === "danger" ? "assertive" : "polite"}
			data-paused={isPaused ? "true" : undefined}
			onMouseEnter={handleMouseEnter}
			onMouseLeave={handleMouseLeave}
			onFocusCapture={handleFocusCapture}
			onBlurCapture={handleBlurCapture}
			className={`pipo-toast-enter flex items-start justify-between gap-2.5 rounded-[var(--radius-lg)] border px-3.5 py-2.5 text-xs font-medium shadow-[var(--shadow-overlay)] ${VARIANT_STYLES[variant]}`}
		>
			<div className="flex items-start gap-2.5 min-w-0 flex-1">
				<Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
				<span className="min-w-0 flex-1 break-words leading-relaxed">{message}</span>
				{isPaused ? (
					<span className="mt-0.5 shrink-0 rounded bg-subtle px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
						Paused
					</span>
				) : null}
			</div>
			{action || onDismiss ? (
				<div className="flex shrink-0 items-center gap-1.5">
					{action ? (
						<button
							type="button"
							onClick={action.onClick}
							className="inline-flex min-h-6 shrink-0 items-center justify-center rounded border border-current/25 px-2 py-0.5 text-xs font-semibold hover:bg-current/10 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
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
			) : null}
		</div>
	);
}
