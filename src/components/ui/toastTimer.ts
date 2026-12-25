export interface PauseableTimerOptions {
	durationMs: number;
	onTimeout: () => void;
	now?: () => number;
	setTimeoutFn?: (callback: () => void, delayMs: number) => number;
	clearTimeoutFn?: (id: number) => void;
}

export interface PauseableTimer {
	start: () => void;
	pause: (reason?: string) => void;
	resume: (reason?: string) => void;
	cancel: () => void;
	getRemainingMs: () => number;
	isPaused: () => boolean;
	isRunning: () => boolean;
}

export function createPauseableTimer(options: PauseableTimerOptions): PauseableTimer {
	const initialDurationMs =
		Number.isFinite(options.durationMs) && options.durationMs > 0 ? options.durationMs : 0;
	const getNow = options.now ?? (() => Date.now());
	const scheduleTimeout =
		options.setTimeoutFn ??
		((callback: () => void, delayMs: number) => window.setTimeout(callback, delayMs));
	const clearScheduledTimeout = options.clearTimeoutFn ?? ((id: number) => window.clearTimeout(id));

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
		startedAt = getNow();
		timerId = scheduleTimeout(() => {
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
				clearScheduledTimeout(timerId);
				timerId = null;
				if (startedAt !== null) {
					const elapsed = Math.max(0, getNow() - startedAt);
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
				clearScheduledTimeout(timerId);
				timerId = null;
			}
			startedAt = null;
			pauseReasons.clear();
		},
		getRemainingMs() {
			if (completed || cancelled) {
				return 0;
			}
			if (timerId !== null && startedAt !== null) {
				return Math.max(0, remainingMs - Math.max(0, getNow() - startedAt));
			}
			return remainingMs;
		},
		isPaused() {
			return pauseReasons.size > 0;
		},
		isRunning() {
			return timerId !== null;
		},
	};
}
