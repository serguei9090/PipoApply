import {
	YESNO_GROUP_SELECTOR,
	closestAcrossShadows,
	collectOpenShadowRoots,
	queryDeepSelector,
	queryDeepSelectorAll,
	queryNamedRadiosForElement,
} from "./domUtils";

export const FIELD_HIGHLIGHT_STYLE_ID = "pipoapply-field-highlights";
export const FIELD_HIGHLIGHT_ATTR = "data-pipoapply-highlight";

export type FieldHighlightStatus = "filled" | "review" | "missing";

const HIGHLIGHT_CSS = `
[${FIELD_HIGHLIGHT_ATTR}="filled"] {
	outline: 2px solid #15803d !important;
	outline-offset: 2px !important;
	border-radius: 4px;
	transition: outline-color 140ms ease;
}
[${FIELD_HIGHLIGHT_ATTR}="review"] {
	outline: 2px solid #2563eb !important;
	outline-offset: 2px !important;
	border-radius: 4px;
	transition: outline-color 140ms ease;
}
[${FIELD_HIGHLIGHT_ATTR}="missing"] {
	outline: 2px solid #d97706 !important;
	outline-offset: 2px !important;
	border-radius: 4px;
	transition: outline-color 140ms ease;
}
`;

function ensureHighlightStyle(doc: Document): void {
	if (doc.getElementById(FIELD_HIGHLIGHT_STYLE_ID)) return;
	const style = doc.createElement("style");
	style.id = FIELD_HIGHLIGHT_STYLE_ID;
	style.textContent = HIGHLIGHT_CSS;
	(doc.head ?? doc.documentElement)?.appendChild(style);
}

function ensureHighlightStyleInShadowRoot(shadowRoot: ShadowRoot, doc: Document): void {
	try {
		if (shadowRoot.querySelector(`#${FIELD_HIGHLIGHT_STYLE_ID}`)) return;
		const style = doc.createElement("style");
		style.id = FIELD_HIGHLIGHT_STYLE_ID;
		style.textContent = HIGHLIGHT_CSS;
		shadowRoot.appendChild(style);
	} catch {
		// Ignore read-only or closed shadow roots
	}
}

function ensureHighlightStyleForTarget(target: Element, doc: Document): void {
	ensureHighlightStyle(doc);
	if (typeof target.getRootNode === "function") {
		const root = target.getRootNode();
		if (root && root.nodeType === 11 && "host" in root) {
			ensureHighlightStyleInShadowRoot(root as ShadowRoot, doc);
		}
	}
}

/**
 * Resolves the best visible element to outline for a given form control.
 * Hidden file inputs and ARIA comboboxes highlight their visible container wrapper.
 */
export function resolveHighlightTarget(el: Element): HTMLElement | null {
	if (!(el instanceof (el.ownerDocument?.defaultView?.HTMLElement ?? HTMLElement))) {
		return el as HTMLElement;
	}
	const htmlEl = el as HTMLElement;

	if (htmlEl.tagName.toLowerCase() === "input" && (htmlEl as HTMLInputElement).type === "file") {
		const isHidden =
			htmlEl.hidden ||
			htmlEl.style.display === "none" ||
			htmlEl.style.opacity === "0" ||
			htmlEl.className.includes("sr-only") ||
			htmlEl.className.includes("visually-hidden");
		if (isHidden) {
			const wrapper = closestAcrossShadows<HTMLElement>(
				htmlEl,
				'.field, [class*="file"], [class*="upload"], [class*="attachment"], label',
			);
			if (wrapper) return wrapper;
		}
	}

	if (htmlEl.getAttribute("role") === "combobox") {
		const wrapper = closestAcrossShadows<HTMLElement>(
			htmlEl,
			'.select__control, [class*="select__control"], .select-shell, .select__container, .ant-select-selector',
		);
		if (wrapper) return wrapper;
	}

	const yesnoGroup = closestAcrossShadows<HTMLElement>(htmlEl, YESNO_GROUP_SELECTOR);
	if (yesnoGroup) {
		return yesnoGroup;
	}

	return htmlEl;
}

export interface ApplyFieldHighlightsOptions {
	filledSelectors: readonly string[];
	missingSelectors: readonly string[];
	reviewSelectors?: readonly string[];
}

/**
 * Applies a highlight outline to a single field without clearing existing page highlights.
 */
export function setFieldHighlight(
	doc: Document,
	selector: string,
	status: FieldHighlightStatus,
): boolean {
	if (!selector) return false;
	try {
		const el = queryDeepSelector(doc, selector);
		if (!el) return false;
		const target = resolveHighlightTarget(el);
		if (!target) return false;
		target.setAttribute(FIELD_HIGHLIGHT_ATTR, status);
		ensureHighlightStyleForTarget(target, doc);
		return true;
	} catch {
		return false;
	}
}

/**
 * Applies distinct non-intrusive outlines to auto-filled (green), review-needed (blue),
 * and missing required (amber) fields. Clears any previous highlights first.
 */
export function applyFieldHighlights(doc: Document, options: ApplyFieldHighlightsOptions): void {
	clearFieldHighlights(doc);

	let appliedCount = 0;
	const touchedShadowRoots = new Set<ShadowRoot>();
	const mark = (selector: string, status: FieldHighlightStatus) => {
		if (!selector) return;
		try {
			const el = queryDeepSelector(doc, selector);
			if (!el) return;
			const target = resolveHighlightTarget(el);
			if (!target) return;
			target.setAttribute(FIELD_HIGHLIGHT_ATTR, status);
			if (typeof target.getRootNode === "function") {
				const root = target.getRootNode();
				if (root && root.nodeType === 11 && "host" in root) {
					touchedShadowRoots.add(root as ShadowRoot);
				}
			}
			appliedCount += 1;
		} catch {
			// Ignore invalid selectors
		}
	};

	for (const selector of options.filledSelectors) {
		mark(selector, "filled");
	}
	for (const selector of options.reviewSelectors ?? []) {
		mark(selector, "review");
	}
	for (const selector of options.missingSelectors) {
		mark(selector, "missing");
	}

	if (appliedCount > 0) {
		ensureHighlightStyle(doc);
		for (const shadowRoot of touchedShadowRoots) {
			ensureHighlightStyleInShadowRoot(shadowRoot, doc);
		}
	}
}

/**
 * Clears the highlight outline for a single edited element (and its radio group if applicable).
 */
export function clearFieldHighlightForElement(el: EventTarget | null): void {
	if (!el || typeof el !== "object" || !("nodeType" in el)) return;
	const node = el as Element;
	if (node.nodeType !== 1) return;

	const highlighted = closestAcrossShadows(node, `[${FIELD_HIGHLIGHT_ATTR}]`);
	if (highlighted) {
		highlighted.removeAttribute(FIELD_HIGHLIGHT_ATTR);
	}

	// Also clear sibling radio buttons in the same named group
	if (
		node.tagName?.toLowerCase() === "input" &&
		(node as HTMLInputElement).type === "radio" &&
		(node as HTMLInputElement).name &&
		node.ownerDocument
	) {
		for (const radio of queryNamedRadiosForElement(
			node,
			(node as HTMLInputElement).name,
			node.ownerDocument,
		)) {
			radio.removeAttribute(FIELD_HIGHLIGHT_ATTR);
		}
	}
}

/**
 * Removes all PipoApply field highlight attributes and the injected stylesheet from the document.
 */
export function clearFieldHighlights(doc: Document): void {
	const highlighted = queryDeepSelectorAll(doc, `[${FIELD_HIGHLIGHT_ATTR}]`);
	for (const el of highlighted) {
		el.removeAttribute(FIELD_HIGHLIGHT_ATTR);
	}
	const style = doc.getElementById(FIELD_HIGHLIGHT_STYLE_ID);
	if (style) {
		style.remove();
	}
	for (const shadowRoot of collectOpenShadowRoots(doc)) {
		const shadowStyle = shadowRoot.querySelector(`#${FIELD_HIGHLIGHT_STYLE_ID}`);
		if (shadowStyle) {
			shadowStyle.remove();
		}
	}
}
