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

	const MAX_IDLE_RECONCILE_CHECKS = 8;
	const reconcileBaseDelayMs = Math.max(debounceMs, 50);
	let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
	let idleReconcileCount = 0;

	const clearReconcileTimer = () => {
		if (reconcileTimer !== null) {
			clearTimeout(reconcileTimer);
			reconcileTimer = null;
		}
	};

	const observedRoots = new WeakSet<Node>();
	const watchedCustomElements = new Set<string>();

	const observeShadowRoot = (shadow: ShadowRoot): boolean => {
		if (observedRoots.has(shadow)) return false;
		observedRoots.add(shadow);
		try {
			observer.observe(shadow, observeOptions);
		} catch {
			// Ignore unobservable shadow roots
		}
		return true;
	};

	const observeShadowRoots = (shadows: readonly ShadowRoot[]): boolean => {
		let addedAny = false;
		for (const shadow of shadows) {
			if (observeShadowRoot(shadow)) {
				addedAny = true;
			}
		}
		return addedAny;
	};

	const watchCustomElementTag = (tagName: string) => {
		if (!tagName.includes("-")) return;
		const lowerTag = tagName.toLowerCase();
		if (watchedCustomElements.has(lowerTag)) return;
		const registry = ownerWindow.customElements;
		if (
			!registry ||
			typeof registry.get !== "function" ||
			typeof registry.whenDefined !== "function"
		) {
			return;
		}
		try {
			if (registry.get(lowerTag) !== undefined) return;
			watchedCustomElements.add(lowerTag);
			void registry.whenDefined(lowerTag).then(() => {
				if (disconnected) return;
				if (options?.isPaused?.()) {
					hasPendingEvaluation = true;
					return;
				}
				idleReconcileCount = 0;
				scheduleEvaluate();
			});
		} catch {
			// Ignore invalid custom element names or unsupported registries
		}
	};

	const scanUnupgradedCustomElements = (scope: ParentNode) => {
		const registry = ownerWindow.customElements;
		if (
			!registry ||
			typeof registry.get !== "function" ||
			typeof registry.whenDefined !== "function"
		) {
			return;
		}
		if ("nodeType" in scope && scope.nodeType === 1) {
			watchCustomElementTag((scope as Element).tagName);
		}
		if ("children" in scope && scope.children) {
			const stack: Element[] = [];
			for (let i = scope.children.length - 1; i >= 0; i -= 1) {
				const child = scope.children[i];
				if (child) stack.push(child);
			}
			while (stack.length > 0) {
				const el = stack.pop();
				if (!el) continue;
				watchCustomElementTag(el.tagName);
				for (let i = el.children.length - 1; i >= 0; i -= 1) {
					const child = el.children[i];
					if (child) stack.push(child);
				}
			}
		}
	};

	const observeAddedElement = (el: Element) => {
		watchCustomElementTag(el.tagName);
		const ownShadow = getOpenShadowRoot(el);
		if (ownShadow && !observedRoots.has(ownShadow)) {
			observeShadowRoot(ownShadow);
			observeShadowRoots(collectOpenShadowRoots(ownShadow, MAX_SHADOW_DOM_DEPTH - 1));
			scanUnupgradedCustomElements(ownShadow);
		}
		observeShadowRoots(collectOpenShadowRoots(el));
		scanUnupgradedCustomElements(el);
	};

	const scheduleReconcile = () => {
		if (disconnected || idleReconcileCount >= MAX_IDLE_RECONCILE_CHECKS) return;
		clearReconcileTimer();
		const delay = Math.min(1000, reconcileBaseDelayMs * 2 ** Math.min(idleReconcileCount, 3));
		reconcileTimer = setTimeout(() => {
			reconcileTimer = null;
			if (disconnected) return;
			if (options?.isPaused?.()) {
				hasPendingEvaluation = true;
				return;
			}
			const discovered = evaluate();
			if (discovered) {
				idleReconcileCount = 0;
			} else {
				idleReconcileCount += 1;
			}
			scheduleReconcile();
		}, delay);
	};

	const evaluate = (): boolean => {
		timer = null;
		if (disconnected) return false;
		if (options?.isPaused?.()) {
			hasPendingEvaluation = true;
			return false;
		}
		hasPendingEvaluation = false;

		const { snapshot, shadowRoots } = computeFormStepSnapshotWithShadows(queryRoot);
		const attachedNewShadow = observeShadowRoots(shadowRoots);
		let signatureChanged = false;
		if (snapshot.signature !== lastSignature) {
			signatureChanged = true;
			const previousSignature = lastSignature;
			lastSignature = snapshot.signature;
			onStepChange({
				previousSignature,
				currentSignature: snapshot.signature,
				stepHeader: snapshot.stepHeader,
				fieldCount: snapshot.fieldCount,
			});
		}
		return attachedNewShadow || signatureChanged;
	};

	const scheduleEvaluate = () => {
		if (disconnected) return;
		if (timer !== null) {
			clearTimeout(timer);
		}
		timer = setTimeout(() => {
			evaluate();
			idleReconcileCount = 0;
			scheduleReconcile();
		}, debounceMs);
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
		idleReconcileCount = 0;
		scheduleEvaluate();
	});

	observedRoots.add(root);
	observer.observe(root, observeOptions);
	observeShadowRoots(initial.shadowRoots);
	scanUnupgradedCustomElements(queryRoot);
	for (const shadow of initial.shadowRoots) {
		scanUnupgradedCustomElements(shadow);
	}
	scheduleReconcile();

	return {
		disconnect() {
			disconnected = true;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			clearReconcileTimer();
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
			idleReconcileCount = 0;
			scheduleReconcile();
		},
	};
}
