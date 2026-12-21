import { normalizeLabel, readComboboxRenderedValues, readComboboxValue } from "./domDistiller";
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
const MAX_COMMIT_SETTLE_MS = 150;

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

function isOptionDisabled(opt: HTMLElement): boolean {
	if (opt.getAttribute("aria-disabled")?.toLowerCase() === "true") return true;
	if (opt.hasAttribute("disabled")) return true;
	if ((opt as unknown as { disabled?: boolean }).disabled === true) return true;
	if (
		opt.classList.contains("ant-select-item-option-disabled") ||
		opt.classList.contains("select__option--is-disabled")
	) {
		return true;
	}
	return false;
}

function isOptionSelected(opt: HTMLElement): boolean {
	if (opt.getAttribute("aria-selected")?.toLowerCase() === "true") return true;
	if (opt.getAttribute("aria-checked")?.toLowerCase() === "true") return true;
	if (opt.getAttribute("data-selected")?.toLowerCase() === "true") return true;
	if (
		opt.classList.contains("ant-select-item-option-selected") ||
		opt.classList.contains("select__option--is-selected")
	) {
		return true;
	}
	return false;
}

function collectOptionsFromElement(
	root: HTMLElement,
	seen: Set<HTMLElement>,
	out: HTMLElement[],
): void {
	if (root.matches(OPTION_SELECTOR) && !seen.has(root) && isElementVisible(root)) {
		seen.add(root);
		out.push(root);
	}
	for (const opt of Array.from(root.querySelectorAll<HTMLElement>(OPTION_SELECTOR))) {
		if (!seen.has(opt) && isElementVisible(opt)) {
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
		const opts = Array.from(container.querySelectorAll<HTMLElement>(OPTION_SELECTOR)).filter(
			(opt) => isElementVisible(opt),
		);
		if (opts.length > 0) return opts;
	}

	if (preExistingOptions) {
		return queryDeepSelectorAll<HTMLElement>(doc, OPTION_SELECTOR).filter(
			(opt) => isElementVisible(opt) && !preExistingOptions.has(opt),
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

function collectExpandedTargets(element: HTMLElement): HTMLElement[] {
	const targets: HTMLElement[] = [];
	const seen = new Set<HTMLElement>();
	const add = (node: Element | null | undefined) => {
		if (node && node.nodeType === 1 && !seen.has(node as HTMLElement)) {
			seen.add(node as HTMLElement);
			targets.push(node as HTMLElement);
		}
	};
	add(element);
	let current: Element | null = element.parentElement;
	let depth = 0;
	while (current && depth < 5) {
		if (current.hasAttribute("aria-expanded")) {
			add(current);
		}
		current = current.parentElement;
		depth += 1;
	}
	return targets;
}

function withInputMutationTracker(inputEl: HTMLInputElement | null, fn: () => void): boolean {
	if (!inputEl) {
		fn();
		return false;
	}
	let mutated = false;
	const beforeValue = inputEl.value;
	const beforeAttr = inputEl.getAttribute("value");
	const onEvent = () => {
		mutated = true;
	};
	inputEl.addEventListener("input", onEvent);
	inputEl.addEventListener("change", onEvent);

	const ownDesc = Object.getOwnPropertyDescriptor(inputEl, "value");
	const proto = Object.getPrototypeOf(inputEl);
	const protoDesc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : undefined;
	const baseDesc = ownDesc ?? protoDesc;
	let wrapped = false;

	if (baseDesc && baseDesc.configurable !== false && typeof baseDesc.set === "function") {
		try {
			Object.defineProperty(inputEl, "value", {
				configurable: true,
				enumerable: baseDesc.enumerable ?? true,
				get() {
					return baseDesc.get ? baseDesc.get.call(this) : beforeValue;
				},
				set(next: string) {
					mutated = true;
					baseDesc.set?.call(this, next);
				},
			});
			wrapped = true;
		} catch {
			wrapped = false;
		}
	}

	try {
		fn();
	} finally {
		if (wrapped) {
			if (ownDesc) {
				Object.defineProperty(inputEl, "value", ownDesc);
			} else {
				Reflect.deleteProperty(inputEl, "value");
			}
		}
		inputEl.removeEventListener("input", onEvent);
		inputEl.removeEventListener("change", onEvent);
	}

	if (inputEl.value !== beforeValue || inputEl.getAttribute("value") !== beforeAttr) {
		mutated = true;
	}
	return mutated;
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
	persistedValue: string;
	preClickChips: readonly string[];
	expandedClosed: boolean;
	inputMutatedDuringSelect: boolean;
	preClickInputValue: string | null;
}): boolean {
	const {
		element,
		inputEl,
		bestOpt,
		bestText,
		persistedValue,
		preClickChips,
		expandedClosed,
		inputMutatedDuringSelect,
		preClickInputValue,
	} = params;
	if (!persistedValue) return false;

	const normBest = normalizeLabel(bestText);
	const matchesBest = (value: string): boolean => {
		const normVal = normalizeLabel(value);
		return normVal === normBest || scoreOptionMatch(bestText, value) >= 0.6;
	};

	// 1. Rendered chip delta or updated single-value display
	const postClickChips = readComboboxRenderedValues(element);
	if (postClickChips.length > 0) {
		const preMatchCount = preClickChips.filter((chip) => matchesBest(chip)).length;
		const postMatchCount = postClickChips.filter((chip) => matchesBest(chip)).length;
		if (postMatchCount > preMatchCount) {
			return true;
		}
	}

	// 2. State-transition check: listbox closed/hidden, ancestor aria-expanded collapsed,
	// option selection attribute applied, or input value mutated/updated during selection.
	const listboxClosed = !bestOpt.isConnected || !isElementVisible(bestOpt);
	const optionSelected = isOptionSelected(bestOpt);
	const inputValueChanged =
		inputEl !== null &&
		preClickInputValue !== null &&
		normalizeLabel(inputEl.value) !== normalizeLabel(preClickInputValue);

	if (
		(listboxClosed ||
			expandedClosed ||
			optionSelected ||
			inputMutatedDuringSelect ||
			inputValueChanged) &&
		matchesBest(persistedValue)
	) {
		return true;
	}

	// 3. Non-input comboboxes (e.g. button[aria-haspopup="listbox"]) do not echo typed queries
	if (!inputEl) {
		return matchesBest(persistedValue);
	}

	return false;
}

interface CommitSettlementResult {
	committed: boolean;
	persistedValue: string;
	inputMutatedDuringSelect: boolean;
}

function waitForCommitSettlement(params: {
	element: HTMLElement;
	inputEl: HTMLInputElement | null;
	bestOpt: HTMLElement;
	bestText: string;
	preClickChips: readonly string[];
	hasExpandedClosed: () => boolean;
	inputMutatedDuringSelect: boolean;
	preClickInputValue: string | null;
	timeoutMs: number;
	signal?: AbortSignal;
}): Promise<CommitSettlementResult> {
	const {
		element,
		inputEl,
		bestOpt,
		bestText,
		preClickChips,
		hasExpandedClosed,
		preClickInputValue,
		timeoutMs,
		signal,
	} = params;
	let inputMutated = params.inputMutatedDuringSelect;
	const beforeAttr = inputEl ? inputEl.getAttribute("value") : null;

	const evaluate = (): CommitSettlementResult => {
		if (inputEl && inputEl.getAttribute("value") !== beforeAttr) {
			inputMutated = true;
		}
		const persistedValue = readComboboxValue(element);
		const committed = isSelectionCommitted({
			element,
			inputEl,
			bestOpt,
			bestText,
			persistedValue,
			preClickChips,
			expandedClosed: hasExpandedClosed(),
			inputMutatedDuringSelect: inputMutated,
			preClickInputValue,
		});
		return {
			committed,
			persistedValue,
			inputMutatedDuringSelect: inputMutated,
		};
	};

	if (signal?.aborted) {
		return Promise.resolve({
			committed: false,
			persistedValue: "",
			inputMutatedDuringSelect: inputMutated,
		});
	}

	const immediate = evaluate();
	if (immediate.committed) {
		return Promise.resolve(immediate);
	}

	const settleMs = Math.max(0, Math.min(timeoutMs, MAX_COMMIT_SETTLE_MS));
	const win = getWindow(element);
	const ObserverCtor = win.MutationObserver ?? MutationObserver;
	const doc = element.ownerDocument;

	return new Promise<CommitSettlementResult>((resolve) => {
		if (signal?.aborted) {
			resolve({
				committed: false,
				persistedValue: "",
				inputMutatedDuringSelect: inputMutated,
			});
			return;
		}

		let settled = false;
		let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
		let rafId: number | null = null;

		let wrappedValueProp = false;
		let ownValueDesc: PropertyDescriptor | undefined;

		const finish = (result: CommitSettlementResult) => {
			if (settled) return;
			settled = true;
			observer.disconnect();
			clearTimeout(timer);
			if (fallbackTimer !== null) {
				clearTimeout(fallbackTimer);
				fallbackTimer = null;
			}
			if (rafId !== null && typeof win.cancelAnimationFrame === "function") {
				win.cancelAnimationFrame(rafId);
				rafId = null;
			}
			if (inputEl) {
				if (wrappedValueProp) {
					if (ownValueDesc) {
						Object.defineProperty(inputEl, "value", ownValueDesc);
					} else {
						Reflect.deleteProperty(inputEl, "value");
					}
					wrappedValueProp = false;
				}
				inputEl.removeEventListener("input", onInputEvent);
				inputEl.removeEventListener("change", onInputEvent);
			}
			signal?.removeEventListener("abort", onAbort);
			resolve(result);
		};

		const check = () => {
			if (settled) return;
			const result = evaluate();
			if (result.committed) {
				finish(result);
			}
		};

		const onAbort = () =>
			finish({
				committed: false,
				persistedValue: "",
				inputMutatedDuringSelect: inputMutated,
			});
		signal?.addEventListener("abort", onAbort, { once: true });

		const onInputEvent = () => {
			inputMutated = true;
			check();
		};
		if (inputEl) {
			inputEl.addEventListener("input", onInputEvent);
			inputEl.addEventListener("change", onInputEvent);

			ownValueDesc = Object.getOwnPropertyDescriptor(inputEl, "value");
			const proto = Object.getPrototypeOf(inputEl);
			const protoDesc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : undefined;
			const baseDesc = ownValueDesc ?? protoDesc;
			const beforeValue = inputEl.value;
			if (baseDesc && baseDesc.configurable !== false && typeof baseDesc.set === "function") {
				try {
					Object.defineProperty(inputEl, "value", {
						configurable: true,
						enumerable: baseDesc.enumerable ?? true,
						get() {
							return baseDesc.get ? baseDesc.get.call(this) : beforeValue;
						},
						set(next: string) {
							inputMutated = true;
							baseDesc.set?.call(this, next);
							check();
						},
					});
					wrappedValueProp = true;
				} catch {
					wrappedValueProp = false;
				}
			}
		}

		const observer = new ObserverCtor(() => {
			check();
		});
		const observeRoot = doc.body ?? doc.documentElement;
		if (observeRoot) {
			observer.observe(observeRoot, {
				childList: true,
				subtree: true,
				attributes: true,
				characterData: true,
			});
		}
		const rootNode = typeof element.getRootNode === "function" ? element.getRootNode() : null;
		if (rootNode && rootNode.nodeType === 11 && "host" in rootNode) {
			observer.observe(rootNode, {
				childList: true,
				subtree: true,
				attributes: true,
				characterData: true,
			});
		}

		queueMicrotask(() => {
			check();
		});

		if (typeof win.requestAnimationFrame === "function") {
			rafId = win.requestAnimationFrame(() => {
				rafId = null;
				check();
			});
		} else {
			fallbackTimer = setTimeout(
				() => {
					fallbackTimer = null;
					check();
				},
				Math.min(16, settleMs),
			);
		}

		const timer = setTimeout(() => {
			finish(evaluate());
		}, settleMs);
	});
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
		queryDeepSelectorAll<HTMLElement>(element.ownerDocument, OPTION_SELECTOR).filter((opt) =>
			isElementVisible(opt),
		),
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

	// 4. Filter out hidden or disabled options before fuzzy-matching
	const eligibleOptions = optionEls.filter(
		(opt) => isElementVisible(opt) && !isOptionDisabled(opt),
	);
	if (eligibleOptions.length === 0) {
		cleanupFailedCombobox();
		return { status: "needs_manual", matchedText: null, confidence: 0 };
	}

	let bestOpt: HTMLElement | null = null;
	let bestText = "";
	let bestScore = 0;

	for (const opt of eligibleOptions) {
		const text = opt.textContent?.trim() ?? "";
		const score = scoreOptionMatch(targetValue, text);
		if (score > bestScore) {
			bestScore = score;
			bestOpt = opt;
			bestText = text;
		}
	}

	if (!bestOpt || bestScore < minConfidence) {
		const firstOpt = eligibleOptions[0];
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
	const preClickChips = readComboboxRenderedValues(element);
	const preClickInputValue = inputEl ? inputEl.value : null;
	const expandedTargetsBefore = collectExpandedTargets(element).filter(
		(target) => target.getAttribute("aria-expanded") === "true",
	);
	const hasExpandedClosed = () =>
		expandedTargetsBefore.some(
			(target) =>
				target.getAttribute("aria-expanded") === "false" || !target.hasAttribute("aria-expanded"),
		);

	let inputMutatedDuringSelect = withInputMutationTracker(inputEl, () => {
		bestOpt.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
		bestOpt.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, cancelable: true }));
		bestOpt.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
	});

	const clickSettlement = await waitForCommitSettlement({
		element,
		inputEl,
		bestOpt,
		bestText,
		preClickChips,
		hasExpandedClosed,
		inputMutatedDuringSelect,
		preClickInputValue,
		timeoutMs,
		signal,
	});
	if (signal?.aborted) {
		cleanupFailedCombobox();
		return { status: "cancelled", matchedText: null, confidence: 0 };
	}
	inputMutatedDuringSelect = clickSettlement.inputMutatedDuringSelect;
	let persistedValue = clickSettlement.persistedValue;
	let committed = clickSettlement.committed;

	if (!committed) {
		const enterTarget = inputEl ?? element;
		const enterMutated = withInputMutationTracker(inputEl, () => {
			enterTarget.dispatchEvent(
				new win.KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }),
			);
		});
		inputMutatedDuringSelect = inputMutatedDuringSelect || enterMutated;
		const enterSettlement = await waitForCommitSettlement({
			element,
			inputEl,
			bestOpt,
			bestText,
			preClickChips,
			hasExpandedClosed,
			inputMutatedDuringSelect,
			preClickInputValue,
			timeoutMs,
			signal,
		});
		if (signal?.aborted) {
			cleanupFailedCombobox();
			return { status: "cancelled", matchedText: null, confidence: 0 };
		}
		inputMutatedDuringSelect = enterSettlement.inputMutatedDuringSelect;
		persistedValue = enterSettlement.persistedValue;
		committed = enterSettlement.committed;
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
			persistedValue,
			preClickChips,
			expandedClosed: hasExpandedClosed(),
			inputMutatedDuringSelect,
			preClickInputValue,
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
