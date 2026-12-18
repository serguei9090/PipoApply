import { normalizeLabel, readComboboxValue } from "./domDistiller";
import {
	findElementByIdInRoot,
	getWindow,
	isElementVisible,
	queryDeepSelectorAll,
} from "./domUtils";

export interface ComboboxFillOptions {
	timeoutMs?: number;
	minConfidence?: number;
	preferFirstMatch?: boolean;
	signal?: AbortSignal;
}

export interface ComboboxFillResult {
	status: "filled" | "needs_manual" | "cancelled";
	matchedText: string | null;
	confidence: number;
}

const US_STATE_NAMES: Record<string, string> = {
	al: "alabama",
	ak: "alaska",
	az: "arizona",
	ar: "arkansas",
	ca: "california",
	co: "colorado",
	ct: "connecticut",
	de: "delaware",
	fl: "florida",
	ga: "georgia",
	hi: "hawaii",
	id: "idaho",
	il: "illinois",
	in: "indiana",
	ia: "iowa",
	ks: "kansas",
	ky: "kentucky",
	la: "louisiana",
	me: "maine",
	md: "maryland",
	ma: "massachusetts",
	mi: "michigan",
	mn: "minnesota",
	ms: "mississippi",
	mo: "missouri",
	mt: "montana",
	ne: "nebraska",
	nv: "nevada",
	nh: "new hampshire",
	nj: "new jersey",
	nm: "new mexico",
	ny: "new york",
	nc: "north carolina",
	nd: "north dakota",
	oh: "ohio",
	ok: "oklahoma",
	or: "oregon",
	pa: "pennsylvania",
	ri: "rhode island",
	sc: "south carolina",
	sd: "south dakota",
	tn: "tennessee",
	tx: "texas",
	ut: "utah",
	vt: "vermont",
	va: "virginia",
	wa: "washington",
	wv: "west virginia",
	wi: "wisconsin",
	wy: "wyoming",
	dc: "district of columbia",
	us: "united states",
	usa: "united states",
	uk: "united kingdom",
};

function expandLocationTokens(norm: string): Set<string> {
	const tokens = new Set(norm.split(/\s+/).filter(Boolean));
	for (const token of Array.from(tokens)) {
		const expanded = US_STATE_NAMES[token];
		if (expanded) {
			for (const part of expanded.split(" ")) {
				tokens.add(part);
			}
		}
	}
	return tokens;
}

const OPTION_SELECTOR = '[role="option"], .select__option, .ant-select-item-option';

export function startsWithWholeWord(text: string, prefix: string): boolean {
	return text.length > 0 && prefix.length > 0 && (text === prefix || text.startsWith(`${prefix} `));
}

export function containsWholeWord(text: string, phrase: string): boolean {
	return text.length > 0 && phrase.length > 0 && ` ${text} `.includes(` ${phrase} `);
}

export function matchesWholeWord(a: string, b: string): boolean {
	return containsWholeWord(a, b) || containsWholeWord(b, a);
}

function scoreOptionMatch(target: string, candidate: string): number {
	const normTarget = normalizeLabel(target);
	const normCand = normalizeLabel(candidate);
	if (!normTarget || !normCand) return 0;
	if (normTarget === normCand) return 1.0;
	if (startsWithWholeWord(normCand, normTarget) || startsWithWholeWord(normTarget, normCand)) {
		return 0.9;
	}
	if (containsWholeWord(normCand, normTarget) || containsWholeWord(normTarget, normCand)) {
		return 0.8;
	}

	const targetTokens = expandLocationTokens(normTarget);
	const candTokens = expandLocationTokens(normCand);
	let overlap = 0;
	for (const t of targetTokens) {
		if (candTokens.has(t)) overlap += 1;
	}
	if (overlap === 0) return 0;
	// If all target tokens (or expanded state tokens) appear inside a longer location string
	// like "miami florida united states", boost confidence cleanly.
	const targetCoverage = overlap / targetTokens.size;
	const union = new Set([...targetTokens, ...candTokens]).size;
	return Math.max(overlap / union, targetCoverage * 0.85);
}

function collectOptionsFromElement(
	root: HTMLElement,
	seen: Set<HTMLElement>,
	out: HTMLElement[],
): void {
	if (root.matches(OPTION_SELECTOR) && !seen.has(root)) {
		seen.add(root);
		out.push(root);
	}
	for (const opt of Array.from(root.querySelectorAll<HTMLElement>(OPTION_SELECTOR))) {
		if (!seen.has(opt)) {
			seen.add(opt);
			out.push(opt);
		}
	}
}

function getComboboxLabelIds(el: HTMLElement, doc: Document): Set<string> {
	const ids = new Set<string>();
	const elId = el.getAttribute("id")?.trim();
	if (elId) {
		ids.add(elId);
		const labels = Array.from(
			doc.querySelectorAll<HTMLLabelElement>(`label[for="${elId.replace(/"/g, '\\"')}"]`),
		);
		for (const label of labels) {
			const labelId = label.getAttribute("id")?.trim();
			if (labelId) ids.add(labelId);
		}
	}
	const labelledBy = el.getAttribute("aria-labelledby");
	if (labelledBy) {
		for (const id of labelledBy.split(/\s+/)) {
			if (id) ids.add(id);
		}
	}
	return ids;
}

function queryComboboxOptions(
	el: HTMLElement,
	preExistingOptions?: ReadonlySet<HTMLElement>,
): HTMLElement[] {
	const doc = el.ownerDocument;
	const controlledIds = [
		...(el.getAttribute("aria-controls")?.split(/\s+/) ?? []),
		...(el.getAttribute("aria-owns")?.split(/\s+/) ?? []),
	].filter(Boolean);

	if (controlledIds.length > 0) {
		const controlledOpts: HTMLElement[] = [];
		const seen = new Set<HTMLElement>();
		for (const id of controlledIds) {
			const target = findElementByIdInRoot(el, id, doc);
			if (target) {
				collectOptionsFromElement(target as HTMLElement, seen, controlledOpts);
			}
		}
		if (controlledOpts.length > 0) return controlledOpts;
	}

	const labelIds = getComboboxLabelIds(el, doc);
	if (labelIds.size > 0) {
		const labelledOpts: HTMLElement[] = [];
		const seen = new Set<HTMLElement>();
		const listboxes = queryDeepSelectorAll<HTMLElement>(doc, '[role="listbox"][aria-labelledby]');
		for (const listbox of listboxes) {
			const lbIds = listbox.getAttribute("aria-labelledby")?.split(/\s+/).filter(Boolean) ?? [];
			if (lbIds.some((id) => labelIds.has(id))) {
				collectOptionsFromElement(listbox, seen, labelledOpts);
			}
		}
		if (labelledOpts.length > 0) return labelledOpts;
	}

	const container = el.closest(
		".select__container, .select-shell, .select, .ant-select, [class*='select']",
	);
	if (container) {
		const opts = Array.from(container.querySelectorAll<HTMLElement>(OPTION_SELECTOR));
		if (opts.length > 0) return opts;
	}

	if (preExistingOptions) {
		return queryDeepSelectorAll<HTMLElement>(doc, OPTION_SELECTOR).filter(
			(opt) => !preExistingOptions.has(opt),
		);
	}

	return [];
}

function waitForOptions(
	el: HTMLElement,
	timeoutMs: number,
	signal?: AbortSignal,
	preExistingOptions?: ReadonlySet<HTMLElement>,
): Promise<HTMLElement[]> {
	const immediate = queryComboboxOptions(el, preExistingOptions);
	if (immediate.length > 0) {
		return Promise.resolve(immediate);
	}

	const win = getWindow(el);
	const ObserverCtor = win.MutationObserver ?? MutationObserver;
	const doc = el.ownerDocument;

	return new Promise<HTMLElement[]>((resolve) => {
		if (signal?.aborted) {
			resolve([]);
			return;
		}

		let settled = false;
		const finish = (opts: HTMLElement[]) => {
			if (settled) return;
			settled = true;
			observer.disconnect();
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(opts);
		};

		const onAbort = () => finish([]);
		signal?.addEventListener("abort", onAbort, { once: true });

		const observer = new ObserverCtor(() => {
			const opts = queryComboboxOptions(el, preExistingOptions);
			if (opts.length > 0) {
				finish(opts);
			}
		});

		observer.observe(doc.body ?? doc.documentElement, {
			childList: true,
			subtree: true,
			attributes: true,
		});
		const rootNode = typeof el.getRootNode === "function" ? el.getRootNode() : null;
		if (rootNode && rootNode.nodeType === 11 && "host" in rootNode) {
			observer.observe(rootNode, {
				childList: true,
				subtree: true,
				attributes: true,
			});
		}

		const timer = setTimeout(() => {
			finish(queryComboboxOptions(el, preExistingOptions));
		}, timeoutMs);
	});
}

function setInputValueSilently(input: HTMLInputElement, value: string): void {
	const win = getWindow(input);
	const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
	if (descriptor?.set) {
		descriptor.set.call(input, value);
	} else {
		input.value = value;
	}
	input.dispatchEvent(new win.Event("input", { bubbles: true }));
}

const SINGLE_VALUE_SELECTOR =
	'.select__single-value, [class*="single-value"], [class*="singleValue"], [class*="multi-value__label"], .ant-select-selection-item, [data-automation-id="selectedItem"], [data-automation-id="promptOption"]';
const COMBOBOX_CONTAINER_SELECTOR =
	'[data-automation-id="multiselectInputContainer"], .select__control, [class*="select__control"], [class*="select-control"], [class*="Control"], .select-shell, .select__container, [class*="select-container"], [class*="value-container"], .ant-select-selector, .ant-select';
const PLACEHOLDER_SINGLE_VALUE_RE =
	/^(?:select(?:\s+one)?\.{0,3}|choose\.{0,3}|search(?:\s+for\s+\w+)?|--)$/i;

function readRenderedSingleValue(element: HTMLElement): string {
	const combobox =
		element.getAttribute("role")?.toLowerCase() === "combobox" ||
		element.getAttribute("aria-haspopup")?.toLowerCase() === "listbox"
			? element
			: (element.closest('[role="combobox"], button[aria-haspopup="listbox"]') ?? element);
	const container =
		combobox.closest(COMBOBOX_CONTAINER_SELECTOR) ??
		combobox.parentElement?.parentElement ??
		combobox.parentElement;
	if (!container) return "";
	const singleValueEls = Array.from(container.querySelectorAll(SINGLE_VALUE_SELECTOR));
	const texts = singleValueEls
		.map((node) => node.textContent?.trim() ?? "")
		.filter((text) => text.length > 0 && !PLACEHOLDER_SINGLE_VALUE_RE.test(text));
	return texts.join(", ");
}

function dispatchFocusOut(target: HTMLElement, win: Window & typeof globalThis): void {
	const FocusEventCtor = win.FocusEvent ?? FocusEvent;
	if (typeof FocusEventCtor === "function") {
		target.dispatchEvent(new FocusEventCtor("focusout", { bubbles: true }));
	} else {
		target.dispatchEvent(new win.Event("focusout", { bubbles: true }));
	}
}

function isSelectionCommitted(params: {
	element: HTMLElement;
	inputEl: HTMLInputElement | null;
	bestOpt: HTMLElement;
	bestText: string;
	targetValue: string;
	wasExpanded: boolean;
	persistedValue: string;
}): boolean {
	const { element, inputEl, bestOpt, bestText, targetValue, wasExpanded, persistedValue } = params;
	if (!persistedValue) return false;

	const normBest = normalizeLabel(bestText);
	const normTarget = normalizeLabel(targetValue);
	const normPersisted = normalizeLabel(persistedValue);

	// 1. Rendered single-value node matching bestText
	const singleValueText = readRenderedSingleValue(element);
	if (
		singleValueText &&
		(normalizeLabel(singleValueText) === normBest ||
			scoreOptionMatch(bestText, singleValueText) >= 0.6)
	) {
		return true;
	}

	// 2. Closed listbox state (option detached/hidden, aria-expanded transitioned to false, or aria-selected)
	const listboxClosed =
		!bestOpt.isConnected ||
		!isElementVisible(bestOpt) ||
		(wasExpanded && element.getAttribute("aria-expanded") === "false") ||
		bestOpt.getAttribute("aria-selected") === "true";
	if (
		listboxClosed &&
		(normPersisted === normBest || scoreOptionMatch(bestText, persistedValue) >= 0.6)
	) {
		return true;
	}

	// 3. Readback matching bestText without relying on raw typed query text in inputEl.value
	if (!inputEl) {
		return normPersisted === normBest || scoreOptionMatch(bestText, persistedValue) >= 0.6;
	}
	if (normBest !== normTarget && normPersisted === normBest) {
		return true;
	}

	return false;
}

export async function fillCombobox(
	element: HTMLElement,
	targetValue: string,
	options: ComboboxFillOptions = {},
): Promise<ComboboxFillResult> {
	const { timeoutMs = 1500, minConfidence = 0.6, preferFirstMatch = false, signal } = options;

	if (signal?.aborted) {
		return { status: "cancelled", matchedText: null, confidence: 0 };
	}

	const win = getWindow(element);
	const preExistingOptions = new Set(
		queryDeepSelectorAll<HTMLElement>(element.ownerDocument, OPTION_SELECTOR),
	);
	const findInputEl = (): HTMLInputElement | null =>
		element.tagName.toLowerCase() === "input"
			? (element as HTMLInputElement)
			: element.querySelector<HTMLInputElement>("input");
	const preOpenInputEl = findInputEl();
	const preOpenInputValue = preOpenInputEl ? preOpenInputEl.value : null;

	// 1. Open/activate the combobox without stealing OS window focus
	const control = element.closest<HTMLElement>(".select__control, .ant-select-selector") ?? element;
	control.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
	control.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, cancelable: true }));
	control.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
	element.dispatchEvent(new win.Event("focus", { bubbles: false }));

	// 2. Type query if it's an input element
	const inputEl = findInputEl();
	const previousInputValue = inputEl
		? preOpenInputEl === inputEl && preOpenInputValue !== null
			? preOpenInputValue
			: inputEl.value
		: null;

	const cleanupFailedCombobox = (): void => {
		if (inputEl && previousInputValue !== null) {
			setInputValueSilently(inputEl, previousInputValue);
		}
		const closeTarget = inputEl ?? element;
		closeTarget.dispatchEvent(
			new win.KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
		);
		closeTarget.dispatchEvent(new win.Event("blur", { bubbles: false }));
		dispatchFocusOut(closeTarget, win);
	};

	if (inputEl) {
		setInputValueSilently(inputEl, targetValue);
	}

	// 3. Wait for [role="option"] / .select__option via MutationObserver
	const optionEls = await waitForOptions(element, timeoutMs, signal, preExistingOptions);

	if (signal?.aborted) {
		cleanupFailedCombobox();
		return { status: "cancelled", matchedText: null, confidence: 0 };
	}

	if (optionEls.length === 0) {
		cleanupFailedCombobox();
		return { status: "needs_manual", matchedText: null, confidence: 0 };
	}

	// 4. Fuzzy-match options
	let bestOpt: HTMLElement | null = null;
	let bestText = "";
	let bestScore = 0;

	for (const opt of optionEls) {
		const text = opt.textContent?.trim() ?? "";
		const score = scoreOptionMatch(targetValue, text);
		if (score > bestScore) {
			bestScore = score;
			bestOpt = opt;
			bestText = text;
		}
	}

	if (!bestOpt || bestScore < minConfidence) {
		const firstOpt = optionEls[0];
		const firstText = firstOpt?.textContent?.trim() ?? "";
		const firstScore = firstOpt ? scoreOptionMatch(targetValue, firstText) : 0;
		if (preferFirstMatch && firstOpt && bestScore > 0 && firstScore > 0) {
			bestOpt = firstOpt;
			bestText = firstText || targetValue;
			bestScore = Math.max(firstScore, minConfidence);
		} else {
			cleanupFailedCombobox();
			return {
				status: "needs_manual",
				matchedText: bestText || null,
				confidence: Number(bestScore.toFixed(3)),
			};
		}
	}

	// 5. Select the matched option and verify committed widget state before dispatching Enter fallback
	const wasExpanded = element.getAttribute("aria-expanded") === "true";
	bestOpt.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
	bestOpt.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, cancelable: true }));
	bestOpt.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));

	let persistedValue = readComboboxValue(element);
	let committed = isSelectionCommitted({
		element,
		inputEl,
		bestOpt,
		bestText,
		targetValue,
		wasExpanded,
		persistedValue,
	});
	if (!committed) {
		const enterTarget = inputEl ?? element;
		enterTarget.dispatchEvent(
			new win.KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }),
		);
		persistedValue = readComboboxValue(element);
		committed = isSelectionCommitted({
			element,
			inputEl,
			bestOpt,
			bestText,
			targetValue,
			wasExpanded,
			persistedValue,
		});
	}

	if (inputEl) {
		inputEl.dispatchEvent(new win.Event("change", { bubbles: true }));
		inputEl.dispatchEvent(new win.Event("blur", { bubbles: false }));
		dispatchFocusOut(inputEl, win);
		persistedValue = readComboboxValue(element);
		committed = isSelectionCommitted({
			element,
			inputEl,
			bestOpt,
			bestText,
			targetValue,
			wasExpanded,
			persistedValue,
		});
	} else if (!committed) {
		dispatchFocusOut(element, win);
	}

	if (!committed || !persistedValue) {
		cleanupFailedCombobox();
		return {
			status: "needs_manual",
			matchedText: null,
			confidence: Number(bestScore.toFixed(3)),
		};
	}

	return {
		status: "filled",
		matchedText: bestText,
		confidence: Number(bestScore.toFixed(3)),
	};
}
