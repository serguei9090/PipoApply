import {
	type DeepDomScanContext,
	MAX_SHADOW_DOM_DEPTH,
	createDeepDomScanContext,
	getOpenShadowRoot,
	querySelectorAllInRoots,
	querySelectorInRoots,
} from "../domUtils";
import { MAX_JOB_DESCRIPTION_CHARS } from "./types";

const IGNORED_JD_TAGS = new Set([
	"SCRIPT",
	"STYLE",
	"NOSCRIPT",
	"TEMPLATE",
	"FORM",
	"NAV",
	"HEADER",
	"FOOTER",
	"BUTTON",
	"INPUT",
	"SELECT",
	"TEXTAREA",
	"SVG",
	"IFRAME",
]);

const BLOCK_TAGS = new Set([
	"ADDRESS",
	"ARTICLE",
	"ASIDE",
	"BLOCKQUOTE",
	"BR",
	"DD",
	"DIV",
	"DL",
	"DT",
	"H1",
	"H2",
	"H3",
	"H4",
	"H5",
	"H6",
	"HR",
	"LI",
	"MAIN",
	"OL",
	"P",
	"PRE",
	"SECTION",
	"TABLE",
	"TR",
	"UL",
]);

const IGNORED_CLASS_OR_ID_PATTERN =
	/\b(application[-_]?form|apply[-_]?form|cookie|banner|consent)\b/i;

function shouldSkipElement(el: Element, isRoot: boolean): boolean {
	const tag = el.tagName.toUpperCase();
	if (IGNORED_JD_TAGS.has(tag)) return true;
	if (!isRoot) {
		if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") {
			return true;
		}
		const idAndClass = `${el.id ?? ""} ${typeof el.className === "string" ? el.className : ""}`;
		if (IGNORED_CLASS_OR_ID_PATTERN.test(idAndClass)) {
			return true;
		}
		if (el.getAttribute("data-qa") === "application-form") {
			return true;
		}
	}
	return false;
}

export function normalizeJobDescriptionText(
	raw: string,
	maxChars = MAX_JOB_DESCRIPTION_CHARS,
): string {
	const cleaned = raw
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t\f\v\u00a0]+/g, " ")
		.replace(/ *\n */g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	if (cleaned.length <= maxChars) return cleaned;
	return cleaned.slice(0, maxChars).trimEnd();
}

/**
 * Extracts readable, form-free job description text from a DOM element without
 * using cloneNode, skipping scripts, styles, forms, navigation, and hidden nodes.
 */
export function extractCleanElementText(
	root: Element | null,
	maxChars = MAX_JOB_DESCRIPTION_CHARS,
): string {
	if (!root || shouldSkipElement(root, true)) return "";

	const parts: string[] = [];
	const stack: Array<{ node: Node; isClose?: boolean; shadowDepth: number }> = [];

	for (let child = root.lastChild; child !== null; child = child.previousSibling) {
		stack.push({ node: child, shadowDepth: 0 });
	}
	const rootShadow = getOpenShadowRoot(root);
	if (rootShadow && MAX_SHADOW_DOM_DEPTH > 0) {
		for (let child = rootShadow.lastChild; child !== null; child = child.previousSibling) {
			stack.push({ node: child, shadowDepth: 1 });
		}
	}

	while (stack.length > 0) {
		const item = stack.pop();
		if (!item) continue;

		if (item.isClose) {
			parts.push("\n");
			continue;
		}

		const { node, shadowDepth } = item;
		if (node.nodeType === 3 || node.nodeType === 4) {
			const val = node.nodeValue;
			if (val) {
				parts.push(val);
			}
		} else if (node.nodeType === 1) {
			const el = node as Element;
			if (shouldSkipElement(el, false)) {
				continue;
			}
			const tag = el.tagName.toUpperCase();
			if (tag === "BR") {
				parts.push("\n");
				continue;
			}
			const isBlock = BLOCK_TAGS.has(tag);
			if (isBlock) {
				parts.push("\n");
				stack.push({ node, isClose: true, shadowDepth });
			}
			for (let child = el.lastChild; child !== null; child = child.previousSibling) {
				stack.push({ node: child, shadowDepth });
			}
			if (shadowDepth < MAX_SHADOW_DOM_DEPTH) {
				const shadow = getOpenShadowRoot(el);
				if (shadow) {
					for (let child = shadow.lastChild; child !== null; child = child.previousSibling) {
						stack.push({ node: child, shadowDepth: shadowDepth + 1 });
					}
				}
			}
		}
	}

	return normalizeJobDescriptionText(parts.join(""), maxChars);
}

export interface SelectorExtractionOptions {
	minLength?: number;
	combineMultiple?: boolean;
	maxChars?: number;
	scanContext?: DeepDomScanContext;
}

/**
 * Tries candidate selectors in priority order and returns the first clean,
 * non-empty job description text meeting `minLength`.
 */
export function extractJobDescriptionBySelectors(
	doc: Document,
	selectors: readonly string[],
	options: SelectorExtractionOptions = {},
): string {
	const minLength = options.minLength ?? 40;
	const maxChars = options.maxChars ?? MAX_JOB_DESCRIPTION_CHARS;
	const combineMultiple = options.combineMultiple ?? false;
	const roots = (options.scanContext ?? createDeepDomScanContext(doc)).roots;

	for (const selector of selectors) {
		try {
			if (combineMultiple) {
				const matches = querySelectorAllInRoots(roots, selector);
				if (matches.length === 0) continue;
				const chunks: string[] = [];
				for (const el of matches) {
					const text = extractCleanElementText(el, maxChars);
					if (text) chunks.push(text);
				}
				const combined = normalizeJobDescriptionText(chunks.join("\n\n"), maxChars);
				if (combined.length >= minLength) {
					return combined;
				}
			} else {
				const el = querySelectorInRoots(roots, selector);
				if (!el) continue;
				const text = extractCleanElementText(el, maxChars);
				if (text.length >= minLength) {
					return text;
				}
			}
		} catch {
			// Ignore unsupported selectors in non-standard DOMs
		}
	}

	return "";
}
