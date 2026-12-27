export interface PauseableTimerOptions {
	durationMs: number;
	onTimeout: () => void;
}

export interface PauseableTimer {
	start: () => void;
	pause: (reason?: string) => void;
	resume: (reason?: string) => void;
	cancel: () => void;
}

export function createPauseableTimer(options: PauseableTimerOptions): PauseableTimer {
	const initialDurationMs =
		Number.isFinite(options.durationMs) && options.durationMs > 0 ? options.durationMs : 0;

	let remainingMs = initialDurationMs;
	let timerId: number | null = null;
	let startedAt: number | null = null;
	let started = false;
	let completed = false;
	let cancelled = false;
	const pauseReasons = new Set<string>();

	const schedule = (): void => {
		if (completed || cancelled || !started || pauseReasons.size > 0 || timerId !== null) {
			return;
		}
		if (remainingMs <= 0) {
			completed = true;
			options.onTimeout();
			return;
		}
		startedAt = Date.now();
		timerId = window.setTimeout(() => {
			timerId = null;
			startedAt = null;
			remainingMs = 0;
			completed = true;
			options.onTimeout();
		}, remainingMs);
	};

	return {
		start() {
			if (completed || cancelled || initialDurationMs <= 0) {
				return;
			}
			started = true;
			schedule();
		},
		pause(reason = "default") {
			if (completed || cancelled) {
				return;
			}
			pauseReasons.add(reason);
			if (timerId !== null) {
				window.clearTimeout(timerId);
				timerId = null;
				if (startedAt !== null) {
					const elapsed = Math.max(0, Date.now() - startedAt);
					remainingMs = Math.max(0, remainingMs - elapsed);
					startedAt = null;
				}
			}
		},
		resume(reason = "default") {
			if (completed || cancelled) {
				return;
			}
			pauseReasons.delete(reason);
			if (started && pauseReasons.size === 0) {
				schedule();
			}
		},
		cancel() {
			cancelled = true;
			if (timerId !== null) {
				window.clearTimeout(timerId);
				timerId = null;
			}
			startedAt = null;
			pauseReasons.clear();
		},
	};
}
