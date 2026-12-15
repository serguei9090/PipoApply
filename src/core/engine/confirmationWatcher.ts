export interface ConfirmationSignal {
	confirmed: boolean;
	reason: "url" | "heading" | "body" | "none";
	matchedPattern: string | null;
}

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

function getVisibleText(root: Element | null): string {
	if (!root) return "";
	const clone = root.cloneNode(true) as Element;
	for (const noise of clone.querySelectorAll("script, style, noscript, template")) {
		noise.remove();
	}
	return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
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

	// 3. Check body text only when no active application form with empty required fields is present
	const hasActiveForm = Boolean(
		doc.querySelector('form input[type="email"], form input[type="file"]'),
	);
	if (!hasActiveForm) {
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
 * Returns a cleanup function to disconnect the observer.
 */
export function watchForConfirmation(
	doc: Document,
	getUrl: () => string,
	onConfirmed: (signal: ConfirmationSignal) => void,
): () => void {
	const initial = detectConfirmation(getUrl(), doc);
	if (initial.confirmed) {
		onConfirmed(initial);
		return () => {};
	}

	const win = (doc.defaultView ?? globalThis) as unknown as Window & typeof globalThis;
	const ObserverCtor = win.MutationObserver ?? MutationObserver;
	let fired = false;

	const observer = new ObserverCtor(() => {
		if (fired) return;
		const signal = detectConfirmation(getUrl(), doc);
		if (signal.confirmed) {
			fired = true;
			observer.disconnect();
			onConfirmed(signal);
		}
	});

	observer.observe(doc.body ?? doc.documentElement, {
		childList: true,
		subtree: true,
		characterData: true,
	});

	return () => {
		observer.disconnect();
	};
}
