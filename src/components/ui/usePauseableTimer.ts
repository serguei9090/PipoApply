import { useCallback, useEffect, useRef } from "react";
import { type PauseableTimer, createPauseableTimer } from "./toastTimer";

export interface UsePauseableTimerOptions {
	durationMs: number;
	enabled: boolean;
	onTimeout: () => void;
	resetKey?: unknown;
}

export interface UsePauseableTimerControls {
	pause: (reason?: string) => void;
	resume: (reason?: string) => void;
	cancel: () => void;
}

export function usePauseableTimer({
	durationMs,
	enabled,
	onTimeout,
	resetKey,
}: UsePauseableTimerOptions): UsePauseableTimerControls {
	const onTimeoutRef = useRef(onTimeout);
	onTimeoutRef.current = onTimeout;

	const timerRef = useRef<PauseableTimer | null>(null);
	const activePauseReasonsRef = useRef<Set<string>>(new Set());

	const pause = useCallback((reason = "default") => {
		activePauseReasonsRef.current.add(reason);
		timerRef.current?.pause(reason);
	}, []);

	const resume = useCallback((reason = "default") => {
		activePauseReasonsRef.current.delete(reason);
		timerRef.current?.resume(reason);
	}, []);

	const cancel = useCallback(() => {
		timerRef.current?.cancel();
		timerRef.current = null;
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: resetKey intentionally restarts the countdown when notification identity changes
	useEffect(() => {
		if (!enabled || durationMs <= 0) {
			timerRef.current?.cancel();
			timerRef.current = null;
			return;
		}

		const timer = createPauseableTimer({
			durationMs,
			onTimeout: () => {
				onTimeoutRef.current();
			},
		});
		timerRef.current = timer;

		for (const reason of activePauseReasonsRef.current) {
			timer.pause(reason);
		}

		const hasDocument = typeof document !== "undefined";
		if (hasDocument && document.visibilityState === "hidden") {
			timer.pause("visibility");
		}

		const handleVisibilityChange = () => {
			if (document.visibilityState === "hidden") {
				timer.pause("visibility");
			} else {
				timer.resume("visibility");
			}
		};

		if (hasDocument) {
			document.addEventListener("visibilitychange", handleVisibilityChange);
		}

		timer.start();

		return () => {
			if (hasDocument) {
				document.removeEventListener("visibilitychange", handleVisibilityChange);
			}
			timer.cancel();
			if (timerRef.current === timer) {
				timerRef.current = null;
			}
		};
	}, [enabled, durationMs, resetKey]);

	return { pause, resume, cancel };
}
