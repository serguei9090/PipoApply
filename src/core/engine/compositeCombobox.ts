import {
	type ElementVisibilityCache,
	MAX_SHADOW_DOM_DEPTH,
	escapeCssAttrValue,
	findElementByIdInRoot,
	isElementVisible,
	querySelectorAllInRoots,
} from "./domUtils";

export const COMPOSITE_COMBOBOX_INPUT_SELECTOR =
	'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="image"])';

export interface CompositeComboboxRequiredOptions {
	label?: string;
	hasRequiredLabel?: (el: Element) => boolean;
}

export interface CompositeComboboxDescriptor {
	readonly container: Element;
	readonly innerInput: HTMLInputElement | null;
	readonly isComposite: boolean;
	getElements(): readonly Element[];
	getId(): string;
	getName(): string;
	getAutomationId(): string;
	getAriaLabel(): string;
	getPlaceholder(): string;
	isDisabled(): boolean;
	isRequired(options?: CompositeComboboxRequiredOptions): boolean;
	getControlledIds(): string[];
	getControlledElements(doc?: Document | null): Element[];
	getElementIds(): string[];
	getLabelledByIds(): string[];
	getLabelIds(doc?: Document | null): Set<string>;
	isBusy(doc?: Document | null): boolean;
}

function findCompositeInnerInput(
	el: Element,
	visibilityCache?: ElementVisibilityCache,
): HTMLInputElement | null {
	if (
		el.tagName.toLowerCase() === "input" ||
		el.getAttribute("role")?.toLowerCase() !== "combobox"
	) {
		return null;
	}
	const candidates = Array.from(
		el.querySelectorAll<HTMLInputElement>(COMPOSITE_COMBOBOX_INPUT_SELECTOR),
	);
	if (candidates.length === 0) {
		return null;
	}
	return (
		candidates.find((candidate) =>
			isElementVisible(candidate, visibilityCache ? { visibilityCache } : undefined),
		) ??
		candidates[0] ??
		null
	);
}

function readPreferredAttribute(
	container: Element,
	innerInput: HTMLInputElement | null,
	attr: string,
): string {
	const outerValue = container.getAttribute(attr);
	if (outerValue !== null && outerValue.trim().length > 0) {
		return outerValue;
	}
	const innerValue = innerInput?.getAttribute(attr);
	if (innerValue !== null && innerValue !== undefined && innerValue.trim().length > 0) {
		return innerValue;
	}
	return outerValue ?? innerValue ?? "";
}

function isElementDisabled(el: Element): boolean {
	return (
		Boolean((el as HTMLInputElement).disabled) ||
		el.hasAttribute("disabled") ||
		el.getAttribute("aria-disabled")?.toLowerCase() === "true"
	);
}

function isElementRequiredAttr(el: Element): boolean {
	return (
		Boolean((el as HTMLInputElement).required) ||
		el.hasAttribute("required") ||
		el.getAttribute("aria-required")?.toLowerCase() === "true"
	);
}

function splitIdTokens(raw: string | null | undefined): string[] {
	if (!raw) return [];
	return raw.split(/\s+/).filter(Boolean);
}

function collectDedupedAttributeTokens(
	elements: readonly Element[],
	attrs: readonly string[],
): string[] {
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const el of elements) {
		for (const attr of attrs) {
			for (const token of splitIdTokens(el.getAttribute(attr))) {
				if (!seen.has(token)) {
					seen.add(token);
					ids.push(token);
				}
			}
		}
	}
	return ids;
}

function collectAncestorShadowRootsForElement(el: Element): ShadowRoot[] {
	const roots: ShadowRoot[] = [];
	const visited = new Set<ShadowRoot>();
	let current: Node | null = el;
	let depth = 0;

	while (current && depth < MAX_SHADOW_DOM_DEPTH) {
		const rootNode: Node | null =
			typeof current.getRootNode === "function" ? current.getRootNode() : null;
		if (!rootNode || rootNode.nodeType !== 11 || !("host" in rootNode)) {
			break;
		}
		const shadow = rootNode as ShadowRoot;
		if (visited.has(shadow)) break;
		visited.add(shadow);
		roots.push(shadow);
		depth += 1;
		current = shadow.host ?? null;
	}

	return roots;
}

export function createCompositeComboboxDescriptor(
	el: Element,
	visibilityCache?: ElementVisibilityCache,
): CompositeComboboxDescriptor {
	const innerInput = findCompositeInnerInput(el, visibilityCache);
	const elements: readonly Element[] = innerInput ? [el, innerInput] : [el];

	const getControlledIds = (): string[] =>
		collectDedupedAttributeTokens(elements, ["aria-controls", "aria-owns"]);

	const getControlledElements = (doc?: Document | null): Element[] => {
		const effectiveDoc = doc ?? el.ownerDocument;
		if (!effectiveDoc) return [];
		const controlled: Element[] = [];
		const seen = new Set<Element>();
		for (const id of getControlledIds()) {
			const target =
				findElementByIdInRoot(el, id, effectiveDoc) ??
				(innerInput ? findElementByIdInRoot(innerInput, id, effectiveDoc) : null);
			if (target && !seen.has(target)) {
				seen.add(target);
				controlled.push(target);
			}
		}
		return controlled;
	};

	const getElementIds = (): string[] => {
		const ids: string[] = [];
		const seen = new Set<string>();
		for (const node of elements) {
			const id = node.getAttribute("id")?.trim();
			if (id && !seen.has(id)) {
				seen.add(id);
				ids.push(id);
			}
		}
		return ids;
	};

	const getLabelledByIds = (): string[] =>
		collectDedupedAttributeTokens(elements, ["aria-labelledby"]);

	const getLabelIds = (doc?: Document | null): Set<string> => {
		const effectiveDoc = doc ?? el.ownerDocument;
		const ids = new Set<string>();

		for (const node of elements) {
			const nodeId = node.getAttribute("id")?.trim();
			if (nodeId) {
				ids.add(nodeId);
				if (effectiveDoc) {
					const escaped = escapeCssAttrValue(nodeId);
					const selector = `label[for="${escaped}"]`;
					const roots: ParentNode[] = [...collectAncestorShadowRootsForElement(node), effectiveDoc];
					const labels = querySelectorAllInRoots<HTMLLabelElement>(roots, selector);
					for (const label of labels) {
						const labelId = label.getAttribute("id")?.trim();
						if (labelId) {
							ids.add(labelId);
						}
					}
				}
			}
		}

		for (const id of getLabelledByIds()) {
			ids.add(id);
		}

		return ids;
	};

	const isBusy = (doc?: Document | null): boolean => {
		for (const node of elements) {
			if (node.getAttribute("aria-busy")?.toLowerCase() === "true") {
				return true;
			}
		}
		for (const target of getControlledElements(doc)) {
			if (target.getAttribute("aria-busy")?.toLowerCase() === "true") {
				return true;
			}
		}
		return false;
	};

	return {
		container: el,
		innerInput,
		isComposite: innerInput !== null,
		getElements: () => elements,
		getId: () => readPreferredAttribute(el, innerInput, "id"),
		getName: () => readPreferredAttribute(el, innerInput, "name"),
		getAutomationId: () => readPreferredAttribute(el, innerInput, "data-automation-id"),
		getAriaLabel: () => readPreferredAttribute(el, innerInput, "aria-label"),
		getPlaceholder: () => readPreferredAttribute(el, innerInput, "placeholder"),
		isDisabled: () => elements.some((node) => isElementDisabled(node)),
		isRequired: (options?: CompositeComboboxRequiredOptions): boolean => {
			if (elements.some((node) => isElementRequiredAttr(node))) {
				return true;
			}
			if (options?.label?.includes("*")) {
				return true;
			}
			if (options?.hasRequiredLabel) {
				for (const node of elements) {
					if (options.hasRequiredLabel(node)) {
						return true;
					}
				}
			}
			return false;
		},
		getControlledIds,
		getControlledElements,
		getElementIds,
		getLabelledByIds,
		getLabelIds,
		isBusy,
	};
}
