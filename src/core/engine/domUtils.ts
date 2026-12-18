export interface ElementVisibilityOptions {
	checkSelf?: boolean;
	checkAncestors?: boolean;
	checkAriaHidden?: boolean;
	checkAncestorVisibility?: boolean;
	checkDisabledFieldset?: boolean;
}

export const YESNO_GROUP_SELECTOR = '.ashby-application-form-input-yesno, [class*="yesno"]';

export function getWindow(node: Node): Window & typeof globalThis {
	return ((node as Document).defaultView ??
		node.ownerDocument?.defaultView ??
		globalThis) as unknown as Window & typeof globalThis;
}

export function escapeCssIdent(value: string): string {
	if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
		return CSS.escape(value);
	}
	return value.replace(/([^a-zA-Z0-9_-])/g, "\\$1");
}

export function queryNamedRadios(doc: Document, name: string): HTMLInputElement[] {
	if (!name) return [];
	try {
		return Array.from(
			doc.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${escapeCssIdent(name)}"]`),
		);
	} catch {
		return Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
			(radio) => radio.name === name,
		);
	}
}

/**
 * React/Vue/Angular-safe native value setter.
 * Non-focus-stealing: dispatches synthetic focus/input/change/blur without calling window.focus().
 */
export function setNativeValue(
	element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
	value: string,
): void {
	const win = getWindow(element);
	const tag = element.tagName.toLowerCase();

	let proto: object = win.HTMLInputElement.prototype;
	if (tag === "textarea") proto = win.HTMLTextAreaElement.prototype;
	else if (tag === "select") proto = win.HTMLSelectElement.prototype;

	element.dispatchEvent(new win.Event("focus", { bubbles: false }));

	const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
	if (descriptor?.set) {
		descriptor.set.call(element, value);
	} else {
		element.value = value;
	}

	element.dispatchEvent(new win.Event("input", { bubbles: true }));
	element.dispatchEvent(new win.Event("change", { bubbles: true }));
	element.dispatchEvent(new win.Event("blur", { bubbles: false }));
}

export function setCheckboxValue(input: HTMLInputElement, checked: boolean): void {
	const win = getWindow(input);
	input.dispatchEvent(new win.Event("focus", { bubbles: false }));
	const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "checked");
	if (descriptor?.set) {
		descriptor.set.call(input, checked);
	} else {
		input.checked = checked;
	}
	input.dispatchEvent(new win.Event("input", { bubbles: true }));
	input.dispatchEvent(new win.Event("change", { bubbles: true }));
	input.dispatchEvent(new win.Event("blur", { bubbles: false }));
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
