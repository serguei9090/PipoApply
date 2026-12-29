import { FORM_CONTROL_SELECTOR } from "./domDistiller";
import {
	type ElementVisibilityCache,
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
const MAX_CONFIRMATION_SCAN_ELEMENTS = 120;

const IGNORED_TEXT_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

const TARGETED_CONFIRMATION_CONTAINERS_SELECTOR =
	'[role="banner"], [aria-live], h4, h5, h6, [class*="confirm" i], [class*="thank" i], [class*="success" i], [class*="banner" i], [id*="confirm" i], [id*="thank" i], [id*="success" i], [data-testid*="confirm" i], [data-testid*="thank" i], [data-testid*="success" i], [data-automation-id*="confirm" i], [data-automation-id*="thank" i]';

const MAIN_CONFIRMATION_CONTAINERS_SELECTOR = 'main, [role="main"]';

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

interface VisibleTextWalkOptions {
	visibilityCache?: ElementVisibilityCache;
	budget?: { remaining: number };
	walkedRoots?: Set<Element>;
}

function getVisibleTextInternal(
	root: Element | null,
	maxDepth: number,
	options?: VisibleTextWalkOptions,
): string {
	if (!root) return "";
	if (IGNORED_TEXT_TAGS.has(root.tagName.toUpperCase())) return "";
	const visibilityCache = options?.visibilityCache;
	const budget = options?.budget;
	const walkedRoots = options?.walkedRoots;

	if (walkedRoots?.has(root)) return "";
	if (budget) {
		if (budget.remaining <= 0) return "";
		budget.remaining -= 1;
	}
	if (!isElementVisible(root, visibilityCache ? { visibilityCache } : undefined)) return "";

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
			if (walkedRoots?.has(el)) {
				continue;
			}
			if (budget) {
				if (budget.remaining <= 0) {
					break;
				}
				budget.remaining -= 1;
			}
			if (!isElementVisible(el, { checkAncestors: false, visibilityCache })) {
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

	walkedRoots?.add(root);
	return parts.join("").replace(/\s+/g, " ").trim();
}

export function getVisibleText(root: Element | null, maxDepth = MAX_SHADOW_DOM_DEPTH): string {
	return getVisibleTextInternal(root, maxDepth);
}

function matchConfirmationText(text: string): string | null {
	if (!text) return null;
	for (const pattern of TEXT_CONFIRMATION_PATTERNS) {
		if (pattern.test(text)) {
			return pattern.source;
		}
	}
	return null;
}

function isVisibleEnabledControl(el: Element, visibilityCache?: ElementVisibilityCache): boolean {
	if (
		el.hasAttribute("disabled") ||
		(el as HTMLInputElement).disabled ||
		el.getAttribute("aria-disabled") === "true"
	) {
		return false;
	}

	return isElementVisible(el, { checkDisabledFieldset: true, visibilityCache });
}

function hasActiveForm(
	roots: readonly ParentNode[],
	visibilityCache?: ElementVisibilityCache,
): boolean {
	const controls = querySelectorAllInRoots(roots, FORM_CONTROL_SELECTOR);
	for (const control of controls) {
		if (isVisibleEnabledControl(control, visibilityCache)) {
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

	const { roots, visibilityCache } = createDeepDomScanContext(doc, MAX_SHADOW_DOM_DEPTH);

	// 2. Check prominent visible headings first (high precision)
	const headings = querySelectorAllInRoots(roots, "h1, h2, h3, [role='alert'], [role='status']");
	const walkedRoots = new Set<Element>();
	for (const heading of headings) {
		if (!isElementVisible(heading, { visibilityCache })) continue;
		const text = getVisibleTextInternal(heading, MAX_SHADOW_DOM_DEPTH, {
			visibilityCache,
			walkedRoots,
		});
		const matchedPattern = matchConfirmationText(text);
		if (matchedPattern) {
			return { confirmed: true, reason: "heading", matchedPattern };
		}
	}

	// 3. Check targeted confirmation containers, then a bounded body fallback when no active form is present
	if (!hasActiveForm(roots, visibilityCache)) {
		const budget = { remaining: MAX_CONFIRMATION_SCAN_ELEMENTS };
		const walkOptions: VisibleTextWalkOptions = {
			visibilityCache,
			budget,
			walkedRoots,
		};

		const targetedContainers = querySelectorAllInRoots(
			roots,
			TARGETED_CONFIRMATION_CONTAINERS_SELECTOR,
		);
		for (const container of targetedContainers) {
			if (budget.remaining <= 0) break;
			const text = getVisibleTextInternal(container, MAX_SHADOW_DOM_DEPTH, walkOptions);
			const matchedPattern = matchConfirmationText(text);
			if (matchedPattern) {
				return { confirmed: true, reason: "body", matchedPattern };
			}
		}

		if (budget.remaining > 0) {
			const mainContainers = querySelectorAllInRoots(roots, MAIN_CONFIRMATION_CONTAINERS_SELECTOR);
			for (const container of mainContainers) {
				if (budget.remaining <= 0) break;
				const text = getVisibleTextInternal(container, MAX_SHADOW_DOM_DEPTH, walkOptions);
				const matchedPattern = matchConfirmationText(text);
				if (matchedPattern) {
					return { confirmed: true, reason: "body", matchedPattern };
				}
			}
		}

		if (budget.remaining > 0 && doc.body) {
			const bodyText = getVisibleTextInternal(doc.body, MAX_SHADOW_DOM_DEPTH, walkOptions);
			const matchedPattern = matchConfirmationText(bodyText);
			if (matchedPattern) {
				return { confirmed: true, reason: "body", matchedPattern };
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
