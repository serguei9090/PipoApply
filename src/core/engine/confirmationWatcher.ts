export interface ConfirmationSignal {
	confirmed: boolean;
	reason: "url" | "heading" | "body" | "none";
	matchedPattern: string | null;
}

export interface WatchForConfirmationOptions {
	debounceMs?: number;
	isPaused?: () => boolean;
}

export type ConfirmationWatcherCleanup = (() => void) & {
	flushPending: () => void;
};

const DEFAULT_DEBOUNCE_MS = 250;

const IGNORED_TEXT_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

const URL_CONFIRMATION_PATTERNS: readonly RegExp[] = [
	/\/confirmation\b/i,
	/\/thank[-_]?you\b/i,
	/\/thanks\b/i,
	/\/application[-_]?received\b/i,
	/\/applied\b/i,
	/[?&](submitted|confirmation)=true\b/i,
];

const TEXT_CONFIRMATION_PATTERNS: readonly RegExp[] = [
	/\bthank\s+you\s+for\s+applying\b/i,
	/\bthanks\s+for\s+applying\b/i,
	/\bapplication\s+(has\s+been\s+)?(received|submitted)\b/i,
	/\bwe\s+have\s+received\s+your\s+application\b/i,
	/\byour\s+application\s+was\s+submitted\b/i,
];

export function getVisibleText(root: Element | null): string {
	if (!root) return "";
	if (IGNORED_TEXT_TAGS.has(root.tagName.toUpperCase())) return "";

	const parts: string[] = [];
	const stack: Node[] = [];

	for (let child = root.lastChild; child !== null; child = child.previousSibling) {
		stack.push(child);
	}

	while (stack.length > 0) {
		const node = stack.pop();
		if (!node) continue;

		if (node.nodeType === 3 || node.nodeType === 4) {
			const value = node.nodeValue;
			if (value) {
				parts.push(value);
			}
		} else if (node.nodeType === 1) {
			const tag = (node as Element).tagName.toUpperCase();
			if (IGNORED_TEXT_TAGS.has(tag)) {
				continue;
			}
			for (let child = node.lastChild; child !== null; child = child.previousSibling) {
				stack.push(child);
			}
		}
	}

	return parts.join("").replace(/\s+/g, " ").trim();
}

function isVisibleEnabledInput(el: Element): boolean {
	if (el.hasAttribute("disabled") || (el as HTMLInputElement).disabled) {
		return false;
	}

	let current: Element | null = el;
	while (current) {
		if (
			current.hasAttribute("hidden") ||
			current.getAttribute("aria-hidden") === "true" ||
			(current as HTMLElement).style?.display === "none" ||
			(current as HTMLElement).style?.visibility === "hidden" ||
			(current.tagName.toUpperCase() === "FIELDSET" && current.hasAttribute("disabled"))
		) {
			return false;
		}
		current = current.parentElement;
	}

	return true;
}

function hasActiveForm(doc: Document): boolean {
	const inputs = doc.querySelectorAll('input[type="email"], input[type="file"]');
	for (const input of inputs) {
		if (isVisibleEnabledInput(input)) {
			return true;
		}
	}
	return false;
}

/**
 * High-precision passive detector for explicit application submission confirmations.
 */
export function detectConfirmation(url: string, doc: Document): ConfirmationSignal {
	// 1. Check explicit URL signals
	for (const pattern of URL_CONFIRMATION_PATTERNS) {
		if (pattern.test(url)) {
			return { confirmed: true, reason: "url", matchedPattern: pattern.source };
		}
	}

	// 2. Check prominent headings first (high precision)
	const headings = Array.from(doc.querySelectorAll("h1, h2, h3, [role='alert'], [role='status']"));
	for (const heading of headings) {
		const text = heading.textContent?.trim() ?? "";
		for (const pattern of TEXT_CONFIRMATION_PATTERNS) {
			if (pattern.test(text)) {
				return { confirmed: true, reason: "heading", matchedPattern: pattern.source };
			}
		}
	}

	// 3. Check body text only when no active application form with visible email/file inputs is present
	if (!hasActiveForm(doc)) {
		const bodyText = getVisibleText(doc.body);
		for (const pattern of TEXT_CONFIRMATION_PATTERNS) {
			if (pattern.test(bodyText)) {
				return { confirmed: true, reason: "body", matchedPattern: pattern.source };
			}
		}
	}

	return { confirmed: false, reason: "none", matchedPattern: null };
}

/**
 * Passively watches DOM mutations for a confirmation transition.
 * Returns a cleanup function (with a `flushPending` method) to disconnect the observer and clear timers.
 */
export function watchForConfirmation(
	doc: Document,
	getUrl: () => string,
	onConfirmed: (signal: ConfirmationSignal) => void,
	options?: WatchForConfirmationOptions,
): ConfirmationWatcherCleanup {
	const initial = detectConfirmation(getUrl(), doc);
	if (initial.confirmed) {
		onConfirmed(initial);
		const noop = () => {};
		return Object.assign(noop, { flushPending: noop });
	}

	const debounceMs = Math.max(0, options?.debounceMs ?? DEFAULT_DEBOUNCE_MS);
	const isPaused = options?.isPaused;
	const win = (doc.defaultView ?? globalThis) as unknown as Window & typeof globalThis;
	const ObserverCtor = win.MutationObserver ?? MutationObserver;

	let fired = false;
	let stopped = false;
	let pendingWhilePaused = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	const clearPendingTimer = () => {
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	};

	const evaluate = () => {
		timer = null;
		if (fired || stopped) return;
		if (isPaused?.()) {
			pendingWhilePaused = true;
			return;
		}
		pendingWhilePaused = false;
		const signal = detectConfirmation(getUrl(), doc);
		if (signal.confirmed) {
			fired = true;
			clearPendingTimer();
			observer.disconnect();
			onConfirmed(signal);
		}
	};

	const scheduleEvaluate = () => {
		if (fired || stopped) return;
		if (isPaused?.()) {
			pendingWhilePaused = true;
			clearPendingTimer();
			return;
		}
		clearPendingTimer();
		timer = setTimeout(evaluate, debounceMs);
	};

	const observer = new ObserverCtor(() => {
		scheduleEvaluate();
	});

	const target = doc.body ?? doc.documentElement;
	if (target) {
		observer.observe(target, {
			childList: true,
			subtree: true,
			characterData: true,
		});
	}

	const stop = () => {
		stopped = true;
		pendingWhilePaused = false;
		clearPendingTimer();
		observer.disconnect();
	};

	const flushPending = () => {
		if (fired || stopped || !pendingWhilePaused || isPaused?.()) return;
		pendingWhilePaused = false;
		scheduleEvaluate();
	};

	return Object.assign(stop, { flushPending });
}
