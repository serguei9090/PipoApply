import { FORM_CONTROL_SELECTOR } from "./domDistiller";
import {
	MAX_SHADOW_DOM_DEPTH,
	collectOpenShadowRoots,
	createDeepDomScanContext,
	getOpenShadowRoot,
	getWindow,
	isElementVisible,
	querySelectorAllInRoots,
} from "./domUtils";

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

export function getVisibleText(root: Element | null, maxDepth = MAX_SHADOW_DOM_DEPTH): string {
	if (!root) return "";
	if (IGNORED_TEXT_TAGS.has(root.tagName.toUpperCase())) return "";
	if (!isElementVisible(root)) return "";

	const parts: string[] = [];
	const stack: Array<{ node: Node; depth: number }> = [];
	const visitedShadows = new Set<ShadowRoot>();

	const pushChildren = (parent: ParentNode, depth: number) => {
		for (let child = parent.lastChild; child !== null; child = child.previousSibling) {
			stack.push({ node: child, depth });
		}
	};

	pushChildren(root, 0);
	if (maxDepth > 0) {
		const rootShadow = getOpenShadowRoot(root);
		if (rootShadow && !visitedShadows.has(rootShadow)) {
			visitedShadows.add(rootShadow);
			pushChildren(rootShadow, 1);
		}
	}

	while (stack.length > 0) {
		const entry = stack.pop();
		if (!entry) continue;
		const { node, depth } = entry;

		if (node.nodeType === 3 || node.nodeType === 4) {
			const value = node.nodeValue;
			if (value) {
				parts.push(value);
			}
		} else if (node.nodeType === 1) {
			const el = node as Element;
			const tag = el.tagName.toUpperCase();
			if (IGNORED_TEXT_TAGS.has(tag)) {
				continue;
			}
			if (!isElementVisible(el, { checkAncestors: false })) {
				continue;
			}
			pushChildren(el, depth);
			if (depth < maxDepth) {
				const shadow = getOpenShadowRoot(el);
				if (shadow && !visitedShadows.has(shadow)) {
					visitedShadows.add(shadow);
					pushChildren(shadow, depth + 1);
				}
			}
		}
	}

	return parts.join("").replace(/\s+/g, " ").trim();
}

function isVisibleEnabledControl(el: Element): boolean {
	if (
		el.hasAttribute("disabled") ||
		(el as HTMLInputElement).disabled ||
		el.getAttribute("aria-disabled") === "true"
	) {
		return false;
	}

	return isElementVisible(el, { checkDisabledFieldset: true });
}

function hasActiveForm(roots: readonly ParentNode[]): boolean {
	const controls = querySelectorAllInRoots(roots, FORM_CONTROL_SELECTOR);
	for (const control of controls) {
		if (isVisibleEnabledControl(control)) {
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

	const { roots } = createDeepDomScanContext(doc, MAX_SHADOW_DOM_DEPTH);

	// 2. Check prominent visible headings first (high precision)
	const headings = querySelectorAllInRoots(roots, "h1, h2, h3, [role='alert'], [role='status']");
	for (const heading of headings) {
		if (!isElementVisible(heading)) continue;
		const text = getVisibleText(heading);
		if (!text) continue;
		for (const pattern of TEXT_CONFIRMATION_PATTERNS) {
			if (pattern.test(text)) {
				return { confirmed: true, reason: "heading", matchedPattern: pattern.source };
			}
		}
	}

	// 3. Check body text only when no active application form with visible enabled controls is present
	if (!hasActiveForm(roots)) {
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
	const win = getWindow(doc);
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

	const observeOptions: MutationObserverInit = {
		childList: true,
		subtree: true,
		characterData: true,
	};
	const observedRoots = new WeakSet<Node>();

	const observeShadowRoot = (shadow: ShadowRoot) => {
		if (observedRoots.has(shadow)) return;
		observedRoots.add(shadow);
		try {
			observer.observe(shadow, observeOptions);
		} catch {
			// Ignore unobservable shadow roots
		}
	};

	const observeShadowRoots = (shadows: readonly ShadowRoot[]) => {
		for (const shadow of shadows) {
			observeShadowRoot(shadow);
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
		const observeTarget = doc.body ?? doc.documentElement;
		if (observeTarget) {
			observeShadowRoots(collectOpenShadowRoots(observeTarget, MAX_SHADOW_DOM_DEPTH));
		}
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

	const observer = new ObserverCtor((mutations) => {
		if (fired || stopped) return;
		if (isPaused?.()) {
			pendingWhilePaused = true;
			clearPendingTimer();
			return;
		}
		for (const record of mutations ?? []) {
			if (record.type !== "childList") continue;
			for (let i = 0; i < record.addedNodes.length; i += 1) {
				const node = record.addedNodes[i];
				if (node && node.nodeType === 1) {
					observeShadowRoots(collectOpenShadowRoots(node as Element, MAX_SHADOW_DOM_DEPTH));
				}
			}
		}
		scheduleEvaluate();
	});

	const target = doc.body ?? doc.documentElement;
	if (target) {
		observedRoots.add(target);
		observer.observe(target, observeOptions);
		observeShadowRoots(collectOpenShadowRoots(target, MAX_SHADOW_DOM_DEPTH));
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
