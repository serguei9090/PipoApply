import { FORM_CONTROL_SELECTOR } from "./domDistiller";
import {
	MAX_SHADOW_DOM_DEPTH,
	collectOpenShadowRoots,
	findElementByIdInRoot,
	getOpenShadowRoot,
	getTreeRoot,
	getWindow,
	isElementVisible,
	querySelectorAllInRoots,
} from "./domUtils";

export interface StepChangeEvent {
	previousSignature: string;
	currentSignature: string;
	stepHeader: string;
	fieldCount: number;
}

export interface MutationWatcherOptions {
	isPaused?: () => boolean;
}

export interface MutationWatcherHandle {
	disconnect: () => void;
	getSignature: () => string;
	flushPending: () => void;
}

export interface StepSnapshot {
	signature: string;
	stepHeader: string;
	fieldCount: number;
}

const STEP_HEADER_SELECTORS = [
	'[data-automation-id="progressBarActiveStep"]',
	'[data-automation-id="headerTitle"]',
	'[aria-current="step"]',
	'[data-automation-id="applyFlowPage"] h2',
	'[data-automation-id="applyFlowPage"] h1',
	"h2",
	"h1",
];

function isVisibleControl(el: Element): boolean {
	if (el.hasAttribute("disabled")) return false;
	const isFile = el.tagName.toLowerCase() === "input" && el.getAttribute("type") === "file";
	if (isFile) {
		// File inputs may be visually hidden themselves, but not if an ancestor step container is hidden
		return isElementVisible(el, {
			checkSelf: false,
			checkAriaHidden: false,
			checkAncestorVisibility: false,
		});
	}
	return isElementVisible(el);
}

function extractStepHeader(roots: readonly ParentNode[]): string {
	for (const selector of STEP_HEADER_SELECTORS) {
		const matches = querySelectorAllInRoots(roots, selector);
		for (const el of matches) {
			if (!isElementVisible(el)) continue;
			const text = el.textContent?.trim();
			if (text) return text;
		}
	}
	return "";
}

function extractControlLabelText(el: Element): string {
	const normalizeTokenText = (raw: string): string =>
		raw.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 64);

	const labelledBy = el.getAttribute("aria-labelledby")?.trim();
	if (labelledBy && el.ownerDocument) {
		const parts = labelledBy
			.split(/\s+/)
			.map((refId) => findElementByIdInRoot(el, refId, el.ownerDocument)?.textContent?.trim() ?? "")
			.filter(Boolean);
		const joined = normalizeTokenText(parts.join(" "));
		if (joined) return joined;
	}

	const wrappingLabel = el.closest("label");
	if (wrappingLabel) {
		const text = normalizeTokenText(wrappingLabel.textContent ?? "");
		if (text) return text;
	}

	const prevSibling = el.previousElementSibling;
	if (
		prevSibling &&
		prevSibling.tagName.toLowerCase() === "label" &&
		!prevSibling.getAttribute("for") &&
		!prevSibling.querySelector(FORM_CONTROL_SELECTOR)
	) {
		const text = normalizeTokenText(prevSibling.textContent ?? "");
		if (text) return text;
	}

	const parent = el.parentElement;
	if (parent) {
		const parentLabel = parent.querySelector("label");
		if (
			parentLabel &&
			!parentLabel.getAttribute("for") &&
			!parentLabel.querySelector(FORM_CONTROL_SELECTOR) &&
			parent.querySelectorAll(FORM_CONTROL_SELECTOR).length === 1
		) {
			const text = normalizeTokenText(parentLabel.textContent ?? "");
			if (text) return text;
		}
	}

	return "";
}

function getControlDomIndex(
	el: Element,
	containerControlsCache: WeakMap<ParentNode, Element[]>,
): number {
	const container: ParentNode | null = el.closest("form") ?? getTreeRoot(el);
	if (!container || typeof container.querySelectorAll !== "function") {
		return -1;
	}
	let controls = containerControlsCache.get(container);
	if (!controls) {
		controls = Array.from(container.querySelectorAll(FORM_CONTROL_SELECTOR));
		containerControlsCache.set(container, controls);
	}
	return controls.indexOf(el);
}

function getControlToken(
	el: Element,
	containerControlsCache: WeakMap<ParentNode, Element[]>,
): string {
	const automationId = el.getAttribute("data-automation-id")?.trim();
	if (automationId) return `aid:${automationId}`;
	const name = el.getAttribute("name")?.trim();
	if (name) return `name:${name}`;
	const id = el.getAttribute("id")?.trim();
	if (id) return `id:${id}`;
	const ariaLabel = el.getAttribute("aria-label")?.trim();
	if (ariaLabel) return `aria:${ariaLabel}`;

	const labelText = extractControlLabelText(el);
	if (labelText) return `label:${labelText}`;

	const placeholder = el.getAttribute("placeholder")?.replace(/\s+/g, " ").trim().toLowerCase();
	if (placeholder) return `ph:${placeholder.slice(0, 64)}`;

	const tag = el.tagName.toLowerCase();
	const type = el.getAttribute("type")?.toLowerCase() ?? "";
	const base = type ? `${tag}:${type}` : tag;
	const domIndex = getControlDomIndex(el, containerControlsCache);
	return domIndex >= 0 ? `${base}@${domIndex}` : base;
}

function computeFormStepSnapshotWithShadows(root: ParentNode): {
	snapshot: StepSnapshot;
	shadowRoots: ShadowRoot[];
} {
	const shadowRoots = collectOpenShadowRoots(root);
	const roots: ParentNode[] = [root, ...shadowRoots];
	const stepHeader = extractStepHeader(roots);
	const controls = querySelectorAllInRoots(roots, FORM_CONTROL_SELECTOR).filter(isVisibleControl);
	const containerControlsCache = new WeakMap<ParentNode, Element[]>();
	const tokens = controls.map((el) => getControlToken(el, containerControlsCache));
	const signature = `${stepHeader.toLowerCase()}|${tokens.join(",")}`;

	return {
		snapshot: {
			signature,
			stepHeader,
			fieldCount: controls.length,
		},
		shadowRoots,
	};
}

export function computeFormStepSignature(root: ParentNode): StepSnapshot {
	return computeFormStepSnapshotWithShadows(root).snapshot;
}

export function createMutationWatcher(
	root: Node,
	onStepChange: (event: StepChangeEvent) => void,
	debounceMs = 250,
	options?: MutationWatcherOptions,
): MutationWatcherHandle {
	const queryRoot = root as ParentNode;
	const initial = computeFormStepSnapshotWithShadows(queryRoot);
	let lastSignature = initial.snapshot.signature;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let disconnected = false;
	let hasPendingEvaluation = false;

	const ownerWindow = getWindow(root);
	const ObserverCtor = ownerWindow.MutationObserver ?? MutationObserver;

	const observeOptions: MutationObserverInit = {
		childList: true,
		subtree: true,
		characterData: true,
		attributes: true,
		attributeFilter: [
			"hidden",
			"aria-hidden",
			"style",
			"class",
			"aria-current",
			"data-automation-id",
			"disabled",
		],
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

	const observeAddedElement = (el: Element) => {
		const ownShadow = getOpenShadowRoot(el);
		if (ownShadow && !observedRoots.has(ownShadow)) {
			observeShadowRoot(ownShadow);
			observeShadowRoots(collectOpenShadowRoots(ownShadow, MAX_SHADOW_DOM_DEPTH - 1));
		}
		observeShadowRoots(collectOpenShadowRoots(el));
	};

	const evaluate = () => {
		timer = null;
		if (disconnected) return;
		if (options?.isPaused?.()) {
			hasPendingEvaluation = true;
			return;
		}
		hasPendingEvaluation = false;

		const { snapshot, shadowRoots } = computeFormStepSnapshotWithShadows(queryRoot);
		observeShadowRoots(shadowRoots);
		if (snapshot.signature !== lastSignature) {
			const previousSignature = lastSignature;
			lastSignature = snapshot.signature;
			onStepChange({
				previousSignature,
				currentSignature: snapshot.signature,
				stepHeader: snapshot.stepHeader,
				fieldCount: snapshot.fieldCount,
			});
		}
	};

	const scheduleEvaluate = () => {
		if (disconnected) return;
		if (timer !== null) {
			clearTimeout(timer);
		}
		timer = setTimeout(evaluate, debounceMs);
	};

	const observer = new ObserverCtor((mutations) => {
		if (disconnected) return;
		if (options?.isPaused?.()) {
			hasPendingEvaluation = true;
			return;
		}

		for (const record of mutations) {
			if (record.type !== "childList") continue;
			for (let i = 0; i < record.addedNodes.length; i += 1) {
				const node = record.addedNodes[i];
				if (node && node.nodeType === 1) {
					observeAddedElement(node as Element);
				}
			}
		}
		scheduleEvaluate();
	});

	observedRoots.add(root);
	observer.observe(root, observeOptions);
	observeShadowRoots(initial.shadowRoots);

	return {
		disconnect() {
			disconnected = true;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			observer.disconnect();
		},
		getSignature() {
			return lastSignature;
		},
		flushPending() {
			if (disconnected || options?.isPaused?.()) return;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			// Evaluate once (also attaches any deferred or late-attached shadow roots)
			if (hasPendingEvaluation || timer === null) {
				evaluate();
			}
		},
	};
}
