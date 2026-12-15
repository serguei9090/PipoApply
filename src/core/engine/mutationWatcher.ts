export interface StepChangeEvent {
	previousSignature: string;
	currentSignature: string;
	stepHeader: string;
	fieldCount: number;
}

export interface MutationWatcherHandle {
	disconnect: () => void;
	getSignature: () => string;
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

const CONTROL_SELECTOR =
	'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea, select, [role="combobox"], button[aria-haspopup="listbox"]';

function isVisibleControl(el: Element): boolean {
	if (el.hasAttribute("disabled")) return false;
	const isFile = el.tagName.toLowerCase() === "input" && el.getAttribute("type") === "file";

	let current: Element | null = el;
	while (current) {
		if (
			!isFile &&
			(current.hasAttribute("hidden") ||
				current.getAttribute("aria-hidden") === "true" ||
				(current as HTMLElement).style?.display === "none" ||
				(current as HTMLElement).style?.visibility === "hidden")
		) {
			return false;
		}
		// File inputs may be visually hidden themselves, but not if an ancestor step container is hidden
		if (
			isFile &&
			current !== el &&
			(current.hasAttribute("hidden") || (current as HTMLElement).style?.display === "none")
		) {
			return false;
		}
		current = current.parentElement;
	}
	return true;
}

function extractStepHeader(root: ParentNode): string {
	for (const selector of STEP_HEADER_SELECTORS) {
		const el = root.querySelector(selector);
		const text = el?.textContent?.trim();
		if (text) return text;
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
	const controls = Array.from(root.querySelectorAll(CONTROL_SELECTOR)).filter(isVisibleControl);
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
): MutationWatcherHandle {
	const queryRoot = root as ParentNode;
	let lastSignature = computeFormStepSignature(queryRoot).signature;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let disconnected = false;

	const evaluate = () => {
		timer = null;
		if (disconnected) return;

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

	const ownerWindow =
		(root as Document).defaultView ??
		root.ownerDocument?.defaultView ??
		(typeof globalThis !== "undefined" ? globalThis : null);
	const ObserverCtor = ownerWindow?.MutationObserver ?? MutationObserver;

	const observer = new ObserverCtor(() => {
		scheduleEvaluate();
	});

	observer.observe(root, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["hidden", "style", "class", "aria-current", "data-automation-id", "disabled"],
	});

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
	};
}
