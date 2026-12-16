export interface ElementVisibilityOptions {
	checkSelf?: boolean;
	checkAncestors?: boolean;
	checkAriaHidden?: boolean;
	checkAncestorVisibility?: boolean;
	checkDisabledFieldset?: boolean;
}

export function getWindow(node: Node): Window & typeof globalThis {
	return ((node as Document).defaultView ??
		node.ownerDocument?.defaultView ??
		globalThis) as unknown as Window & typeof globalThis;
}

function isHiddenNode(
	node: Element,
	checkAriaHidden: boolean,
	checkVisibility: boolean,
	checkDisabledFieldset: boolean,
): boolean {
	if (node.hasAttribute("hidden")) {
		return true;
	}
	if (checkAriaHidden && node.getAttribute("aria-hidden") === "true") {
		return true;
	}
	const style = (node as HTMLElement).style;
	if (style?.display === "none") {
		return true;
	}
	if (checkVisibility && style?.visibility === "hidden") {
		return true;
	}
	if (
		checkDisabledFieldset &&
		node.tagName.toUpperCase() === "FIELDSET" &&
		node.hasAttribute("disabled")
	) {
		return true;
	}
	return false;
}

export function isElementVisible(el: Element, options: ElementVisibilityOptions = {}): boolean {
	const {
		checkSelf = true,
		checkAncestors = true,
		checkAriaHidden = true,
		checkAncestorVisibility = true,
		checkDisabledFieldset = false,
	} = options;

	if (checkSelf && isHiddenNode(el, checkAriaHidden, true, checkDisabledFieldset)) {
		return false;
	}

	if (!checkAncestors) {
		return true;
	}

	let parent = el.parentElement;
	while (parent) {
		if (isHiddenNode(parent, checkAriaHidden, checkAncestorVisibility, checkDisabledFieldset)) {
			return false;
		}
		parent = parent.parentElement;
	}

	return true;
}
