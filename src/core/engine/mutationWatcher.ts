import { FORM_CONTROL_SELECTOR } from "./domDistiller";
import {
	collectOpenShadowRoots,
	getWindow,
	isElementVisible,
	queryDeepSelectorAll,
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

function extractStepHeader(root: ParentNode): string {
	for (const selector of STEP_HEADER_SELECTORS) {
		const matches = queryDeepSelectorAll(root, selector);
		for (const el of matches) {
			if (!isElementVisible(el)) continue;
			const text = el.textContent?.trim();
			if (text) return text;
		}
	}
	return "";
}

function getControlToken(el: Element): string {
	const automationId = el.getAttribute("data-automation-id")?.trim();
	if (automationId) return `aid:${automationId}`;
	const name = el.getAttribute("name")?.trim();
	if (name) return `name:${name}`;
	const id = el.getAttribute("id")?.trim();
	if (id) return `id:${id}`;
	const ariaLabel = el.getAttribute("aria-label")?.trim();
	if (ariaLabel) return `aria:${ariaLabel}`;
	const tag = el.tagName.toLowerCase();
	const type = el.getAttribute("type")?.toLowerCase() ?? "";
	return type ? `${tag}:${type}` : tag;
}

export function computeFormStepSignature(root: ParentNode): StepSnapshot {
	const stepHeader = extractStepHeader(root);
	const controls = queryDeepSelectorAll(root, FORM_CONTROL_SELECTOR).filter(isVisibleControl);
	const tokens = controls.map(getControlToken);
	const signature = `${stepHeader.toLowerCase()}|${tokens.join(",")}`;

	return {
		signature,
		stepHeader,
		fieldCount: controls.length,
	};
}

export function createMutationWatcher(
	root: Node,
	onStepChange: (event: StepChangeEvent) => void,
	debounceMs = 250,
	options?: MutationWatcherOptions,
): MutationWatcherHandle {
	const queryRoot = root as ParentNode;
	let lastSignature = computeFormStepSignature(queryRoot).signature;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let disconnected = false;
	let hasPendingEvaluation = false;

	const evaluate = () => {
		timer = null;
		if (disconnected) return;
		if (options?.isPaused?.()) {
			hasPendingEvaluation = true;
			return;
		}
		hasPendingEvaluation = false;

		const snapshot = computeFormStepSignature(queryRoot);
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

	const observedRoots = new Set<Node>();
	const observeOpenShadows = () => {
		for (const shadow of collectOpenShadowRoots(queryRoot)) {
			if (!observedRoots.has(shadow)) {
				observedRoots.add(shadow);
				try {
					observer.observe(shadow, observeOptions);
				} catch {
					// Ignore unobservable shadow roots
				}
			}
		}
	};

	const observer = new ObserverCtor(() => {
		observeOpenShadows();
		scheduleEvaluate();
	});

	observedRoots.add(root);
	observer.observe(root, observeOptions);
	observeOpenShadows();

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
			if (hasPendingEvaluation || computeFormStepSignature(queryRoot).signature !== lastSignature) {
				evaluate();
			}
		},
	};
}
