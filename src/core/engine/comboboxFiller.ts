import { normalizeLabel, readComboboxRenderedValues, readComboboxValue } from "./domDistiller";
import {
	MAX_SHADOW_DOM_DEPTH,
	closestAcrossShadows,
	collectOpenShadowRoots,
	findElementByIdInRoot,
	getWindow,
	isElementVisible,
	queryDeepSelectorAll,
	querySelectorAllInRoots,
} from "./domUtils";
import {
	DEFAULT_OPTION_MATCH_THRESHOLD,
	containsWholeWord,
	hasLocationLocalityOverlap,
	hasNamedMonthOptionSet,
	hasTextPolarityConflict,
	matchesWholeWord,
	scoreOptionMatch,
	selectBestOptionMatch,
	startsWithWholeWord,
} from "./optionMatcher";

export { containsWholeWord, matchesWholeWord, startsWithWholeWord };

export interface ComboboxFillOptions {
	timeoutMs?: number;
	minConfidence?: number;
	preferFirstMatch?: boolean;
	isLocationContext?: boolean;
	isMonthContext?: boolean;
	signal?: AbortSignal;
}

export interface ComboboxFillResult {
	status: "filled" | "needs_manual" | "cancelled";
	matchedText: string | null;
	confidence: number;
}

const OPTION_SELECTOR = '[role="option"], .select__option, .ant-select-item-option';
const SEARCH_INPUT_SELECTOR =
	'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="image"])';
const MAX_COMMIT_SETTLE_MS = 150;
const COMBOBOX_OBSERVER_OPTIONS: MutationObserverInit = {
	childList: true,
	subtree: true,
	attributes: true,
	characterData: true,
};
const LOADING_OPTION_RE =
	/^(?:loading|searching|fetching|please\s+wait|type\s+to\s+search)(?:\s*(?:\.{1,3}|\u2026))?$/i;
const NO_RESULTS_OPTION_RE =
	/^no\s+(?:options|results|matches)(?:\s+found)?(?:\s*(?:\.{1,3}|\u2026))?$/i;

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

function observeComboboxNode(
	observer: MutationObserver,
	node: Node,
	observedRoots: WeakSet<Node>,
): void {
	if (observedRoots.has(node)) return;
	observedRoots.add(node);
	try {
		observer.observe(node, COMBOBOX_OBSERVER_OPTIONS);
	} catch {
		// Ignore unobservable roots
	}
}

function observeComboboxDom(
	observer: MutationObserver,
	el: HTMLElement,
	observedRoots: WeakSet<Node> = new WeakSet<Node>(),
): void {
	const doc = el.ownerDocument;
	const observeRoot = doc.body ?? doc.documentElement;
	if (observeRoot) {
		observeComboboxNode(observer, observeRoot, observedRoots);
		for (const shadow of collectOpenShadowRoots(observeRoot, MAX_SHADOW_DOM_DEPTH)) {
			observeComboboxNode(observer, shadow, observedRoots);
		}
	}
	for (const ancestorShadow of collectAncestorShadowRootsForElement(el)) {
		observeComboboxNode(observer, ancestorShadow, observedRoots);
	}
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

function isLoadingOption(opt: HTMLElement): boolean {
	if (opt.getAttribute("aria-busy")?.toLowerCase() === "true") return true;
	if (opt.getAttribute("data-loading")?.toLowerCase() === "true") return true;
	const text = opt.textContent?.trim() ?? "";
	return LOADING_OPTION_RE.test(text);
}

function isPlaceholderOrLoadingOption(opt: HTMLElement): boolean {
	if (isOptionDisabled(opt)) return true;
	if (isLoadingOption(opt)) return true;
	const text = opt.textContent?.trim() ?? "";
	if (!text) {
		const dataVal = opt.getAttribute("data-value")?.trim() || opt.getAttribute("value")?.trim();
		return !dataVal;
	}
	return NO_RESULTS_OPTION_RE.test(text);
}

function isComboboxBusy(el: HTMLElement): boolean {
	if (el.getAttribute("aria-busy")?.toLowerCase() === "true") return true;
	const doc = el.ownerDocument;
	const controlledIds = [
		...(el.getAttribute("aria-controls")?.split(/\s+/) ?? []),
		...(el.getAttribute("aria-owns")?.split(/\s+/) ?? []),
	].filter(Boolean);
	for (const id of controlledIds) {
		const target = findElementByIdInRoot(el, id, doc);
		if (target?.getAttribute("aria-busy")?.toLowerCase() === "true") {
			return true;
		}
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
	for (const opt of queryDeepSelectorAll<HTMLElement>(root, OPTION_SELECTOR)) {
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
		const labelRoots: ParentNode[] = [...collectAncestorShadowRootsForElement(el), doc];
		const labels = querySelectorAllInRoots<HTMLLabelElement>(
			labelRoots,
			`label[for="${elId.replace(/"/g, '\\"')}"]`,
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

	const container = closestAcrossShadows<HTMLElement>(
		el,
		".select__container, .select-shell, .select, .ant-select, [class*='select']",
	);
	if (container) {
		const opts = queryDeepSelectorAll<HTMLElement>(container, OPTION_SELECTOR).filter((opt) =>
			isElementVisible(opt),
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

function querySelectableComboboxOptions(
	el: HTMLElement,
	preExistingOptions?: ReadonlySet<HTMLElement>,
): HTMLElement[] {
	return queryComboboxOptions(el, preExistingOptions).filter(
		(opt) => !isPlaceholderOrLoadingOption(opt),
	);
}

function sameOptionList(a: readonly HTMLElement[], b: ReadonlySet<HTMLElement>): boolean {
	if (a.length !== b.size) return false;
	for (const item of a) {
		if (!b.has(item)) return false;
	}
	return true;
}

interface WaitForOptionsConfig {
	preExistingOptions?: ReadonlySet<HTMLElement>;
	preQueryOptions?: ReadonlySet<HTMLElement>;
	waitForMutationSettle?: boolean;
	hasAcceptableMatch?: (options: HTMLElement[]) => boolean;
}

function waitForOptions(
	el: HTMLElement,
	timeoutMs: number,
	signal?: AbortSignal,
	config?: WaitForOptionsConfig,
): Promise<HTMLElement[]> {
	const preExistingOptions = config?.preExistingOptions;
	const preQueryOptions = config?.preQueryOptions;
	const waitForMutationSettle = config?.waitForMutationSettle ?? false;
	const hasAcceptableMatch = config?.hasAcceptableMatch;

	const hasLoadingState = (): boolean =>
		isComboboxBusy(el) ||
		queryComboboxOptions(el, preExistingOptions).some((opt) => isLoadingOption(opt));

	const immediate = querySelectableComboboxOptions(el, preExistingOptions);
	const unchangedFromPreQuery =
		waitForMutationSettle &&
		preQueryOptions !== undefined &&
		preQueryOptions.size > 0 &&
		sameOptionList(immediate, preQueryOptions);

	if (
		immediate.length > 0 &&
		!hasLoadingState() &&
		(!unchangedFromPreQuery || Boolean(hasAcceptableMatch?.(immediate)))
	) {
		return Promise.resolve(immediate);
	}

	if (timeoutMs <= 0 || signal?.aborted) {
		return Promise.resolve(hasLoadingState() ? [] : immediate);
	}

	const win = getWindow(el);
	const ObserverCtor = win.MutationObserver ?? MutationObserver;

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

		const observedRoots = new WeakSet<Node>();
		const observer = new ObserverCtor((mutations) => {
			for (const record of mutations) {
				if (record.type !== "childList") continue;
				for (let i = 0; i < record.addedNodes.length; i += 1) {
					const node = record.addedNodes[i];
					if (node && node.nodeType === 1) {
						for (const shadow of collectOpenShadowRoots(node as Element, MAX_SHADOW_DOM_DEPTH)) {
							observeComboboxNode(observer, shadow, observedRoots);
						}
					}
				}
			}
			if (hasLoadingState()) {
				return;
			}
			const opts = querySelectableComboboxOptions(el, preExistingOptions);
			if (opts.length === 0) {
				return;
			}
			const stillUnchangedFromPreQuery =
				unchangedFromPreQuery &&
				preQueryOptions !== undefined &&
				sameOptionList(opts, preQueryOptions);
			if (stillUnchangedFromPreQuery && !hasAcceptableMatch?.(opts)) {
				return;
			}
			finish(opts);
		});

		observeComboboxDom(observer, el, observedRoots);

		const timer = setTimeout(() => {
			finish(hasLoadingState() ? [] : querySelectableComboboxOptions(el, preExistingOptions));
		}, timeoutMs);
	});
}

function setInputValueSilently(input: HTMLInputElement, value: string): void {
	const win = getWindow(input);
	const previousValue = input.value;
	const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
	if (descriptor?.set) {
		descriptor.set.call(input, value);
	} else {
		input.value = value;
	}
	const tracker = (
		input as unknown as {
			_valueTracker?: { setValue?: (next: string) => void };
		}
	)._valueTracker;
	if (tracker && typeof tracker.setValue === "function") {
		tracker.setValue(previousValue !== value ? previousValue : value === "" ? "\u200B" : "");
	}
	const InputEventCtor = win.InputEvent;
	if (typeof InputEventCtor === "function") {
		try {
			input.dispatchEvent(
				new InputEventCtor("input", {
					bubbles: true,
					composed: true,
					data: value,
					inputType: value === "" ? "deleteContentBackward" : "insertText",
				}),
			);
			return;
		} catch {
			// Fall back to generic composed Event
		}
	}
	input.dispatchEvent(new win.Event("input", { bubbles: true, composed: true }));
}

function findPortalSearchInput(
	el: HTMLElement,
	preExistingInputs?: ReadonlySet<HTMLInputElement>,
): HTMLInputElement | null {
	if (el.tagName.toLowerCase() === "input") {
		return el as HTMLInputElement;
	}
	const inner = el.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR);
	if (inner && isElementVisible(inner)) {
		return inner;
	}

	const doc = el.ownerDocument;
	const controlledIds = [
		...(el.getAttribute("aria-controls")?.split(/\s+/) ?? []),
		...(el.getAttribute("aria-owns")?.split(/\s+/) ?? []),
	].filter(Boolean);
	for (const id of controlledIds) {
		const target = findElementByIdInRoot(el, id, doc);
		if (!target) continue;
		const inTarget = target.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR);
		if (inTarget && isElementVisible(inTarget)) {
			return inTarget;
		}
		const parent = target.parentElement;
		if (parent && parent !== doc.body && parent !== doc.documentElement) {
			const siblingInput = parent.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR);
			if (siblingInput && siblingInput !== el && isElementVisible(siblingInput)) {
				return siblingInput;
			}
		}
	}

	if (preExistingInputs) {
		const newlyVisible = queryDeepSelectorAll<HTMLInputElement>(doc, SEARCH_INPUT_SELECTOR).find(
			(inp) => isElementVisible(inp) && !preExistingInputs.has(inp),
		);
		if (newlyVisible) {
			return newlyVisible;
		}
	}

	return null;
}

function waitForPortalInputOrOptions(
	el: HTMLElement,
	timeoutMs: number,
	signal: AbortSignal | undefined,
	preExistingOptions: ReadonlySet<HTMLElement>,
	preExistingInputs: ReadonlySet<HTMLInputElement>,
): Promise<{ inputEl: HTMLInputElement | null; options: HTMLElement[] }> {
	const immediateInput = findPortalSearchInput(el, preExistingInputs);
	const immediateOptions = querySelectableComboboxOptions(el, preExistingOptions);
	if (immediateInput || immediateOptions.length > 0 || timeoutMs <= 0 || signal?.aborted) {
		return Promise.resolve({ inputEl: immediateInput, options: immediateOptions });
	}

	const win = getWindow(el);
	const ObserverCtor = win.MutationObserver ?? MutationObserver;

	return new Promise((resolve) => {
		let settled = false;
		const finish = (result: { inputEl: HTMLInputElement | null; options: HTMLElement[] }) => {
			if (settled) return;
			settled = true;
			observer.disconnect();
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(result);
		};

		const onAbort = () => finish({ inputEl: null, options: [] });
		signal?.addEventListener("abort", onAbort, { once: true });

		const check = () => {
			const inputEl = findPortalSearchInput(el, preExistingInputs);
			if (inputEl) {
				finish({ inputEl, options: querySelectableComboboxOptions(el, preExistingOptions) });
				return;
			}
			if (
				!isComboboxBusy(el) &&
				!queryComboboxOptions(el, preExistingOptions).some((opt) => isLoadingOption(opt))
			) {
				const opts = querySelectableComboboxOptions(el, preExistingOptions);
				if (opts.length > 0) {
					finish({ inputEl: null, options: opts });
				}
			}
		};

		const observer = new ObserverCtor(check);
		observeComboboxDom(observer, el);

		const timer = setTimeout(() => {
			finish({
				inputEl: findPortalSearchInput(el, preExistingInputs),
				options: querySelectableComboboxOptions(el, preExistingOptions),
			});
		}, timeoutMs);
	});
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

function observeInputValueMutations(
	inputEl: HTMLInputElement | null,
	onMutate: () => void,
): () => void {
	if (!inputEl) {
		return () => {};
	}

	const onEvent = () => {
		onMutate();
	};
	inputEl.addEventListener("input", onEvent);
	inputEl.addEventListener("change", onEvent);

	const ownDesc = Object.getOwnPropertyDescriptor(inputEl, "value");
	const proto = Object.getPrototypeOf(inputEl);
	const protoDesc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : undefined;
	const baseDesc = ownDesc ?? protoDesc;
	const beforeValue = inputEl.value;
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
					baseDesc.set?.call(this, next);
					onMutate();
				},
			});
			wrapped = true;
		} catch {
			wrapped = false;
		}
	}

	let cleanedUp = false;
	return () => {
		if (cleanedUp) return;
		cleanedUp = true;
		if (wrapped) {
			if (ownDesc) {
				Object.defineProperty(inputEl, "value", ownDesc);
			} else {
				Reflect.deleteProperty(inputEl, "value");
			}
			wrapped = false;
		}
		inputEl.removeEventListener("input", onEvent);
		inputEl.removeEventListener("change", onEvent);
	};
}

function withInputMutationTracker(inputEl: HTMLInputElement | null, fn: () => void): boolean {
	if (!inputEl) {
		fn();
		return false;
	}
	let mutated = false;
	const beforeValue = inputEl.value;
	const beforeAttr = inputEl.getAttribute("value");
	const stopObservingInput = observeInputValueMutations(inputEl, () => {
		mutated = true;
	});

	try {
		fn();
	} finally {
		stopObservingInput();
	}

	if (inputEl.value !== beforeValue || inputEl.getAttribute("value") !== beforeAttr) {
		mutated = true;
	}
	return mutated;
}

function dispatchFocusOut(target: HTMLElement, win: Window & typeof globalThis): void {
	const FocusEventCtor = win.FocusEvent ?? FocusEvent;
	if (typeof FocusEventCtor === "function") {
		target.dispatchEvent(new FocusEventCtor("focusout", { bubbles: true, composed: true }));
	} else {
		target.dispatchEvent(new win.Event("focusout", { bubbles: true, composed: true }));
	}
}

function isSelectionCommitted(params: {
	element: HTMLElement;
	inputEl: HTMLInputElement | null;
	bestOpt: HTMLElement;
	bestText: string;
	targetValue: string;
	persistedValue: string;
	preClickChips: readonly string[];
	expandedClosed: boolean;
	inputMutatedDuringSelect: boolean;
	preClickInputValue: string | null;
	isLocationContext?: boolean;
	isMonthContext?: boolean;
}): boolean {
	const {
		element,
		inputEl,
		bestOpt,
		bestText,
		targetValue,
		persistedValue,
		preClickChips,
		expandedClosed,
		inputMutatedDuringSelect,
		preClickInputValue,
		isLocationContext = false,
		isMonthContext = false,
	} = params;
	if (!persistedValue) return false;

	const normBest = normalizeLabel(bestText);
	const bestDataValue =
		bestOpt.getAttribute("data-value")?.trim() || bestOpt.getAttribute("value")?.trim() || "";
	const normBestDataValue = bestDataValue ? normalizeLabel(bestDataValue) : "";
	const matchesBest = (value: string): boolean => {
		if (hasTextPolarityConflict(targetValue, value)) return false;
		if (hasTextPolarityConflict(bestText, value)) return false;
		const normVal = normalizeLabel(value);
		return (
			normVal === normBest ||
			(normBestDataValue.length > 0 && normVal === normBestDataValue) ||
			scoreOptionMatch(bestText, value, { isLocationContext, isMonthContext }) >=
				DEFAULT_OPTION_MATCH_THRESHOLD
		);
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
	targetValue: string;
	preClickChips: readonly string[];
	hasExpandedClosed: () => boolean;
	inputMutatedDuringSelect: boolean;
	preClickInputValue: string | null;
	timeoutMs: number;
	isLocationContext?: boolean;
	isMonthContext?: boolean;
	signal?: AbortSignal;
}): Promise<CommitSettlementResult> {
	const {
		element,
		inputEl,
		bestOpt,
		bestText,
		targetValue,
		preClickChips,
		hasExpandedClosed,
		preClickInputValue,
		timeoutMs,
		isLocationContext = false,
		isMonthContext = false,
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
			targetValue,
			persistedValue,
			preClickChips,
			expandedClosed: hasExpandedClosed(),
			inputMutatedDuringSelect: inputMutated,
			preClickInputValue,
			isLocationContext,
			isMonthContext,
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

		let stopObservingInput = () => {};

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
			stopObservingInput();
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

		stopObservingInput = observeInputValueMutations(inputEl, () => {
			inputMutated = true;
			check();
		});

		const observer = new ObserverCtor(() => {
			check();
		});
		observeComboboxDom(observer, element);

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
	const {
		timeoutMs = 1500,
		minConfidence = 0.6,
		preferFirstMatch = false,
		isLocationContext = false,
		isMonthContext,
		signal,
	} = options;

	if (signal?.aborted) {
		return { status: "cancelled", matchedText: null, confidence: 0 };
	}

	const win = getWindow(element);
	const deadline = Date.now() + timeoutMs;
	const remainingBudget = (): number => Math.max(0, deadline - Date.now());

	const preExistingOptions = new Set(
		queryDeepSelectorAll<HTMLElement>(element.ownerDocument, OPTION_SELECTOR).filter((opt) =>
			isElementVisible(opt),
		),
	);
	const preExistingInputs = new Set(
		queryDeepSelectorAll<HTMLInputElement>(element.ownerDocument, SEARCH_INPUT_SELECTOR).filter(
			(inp) => isElementVisible(inp),
		),
	);
	const preOpenInputEl = findPortalSearchInput(element);
	const preOpenInputValue = preOpenInputEl ? preOpenInputEl.value : null;

	const isMenuOpen = (): boolean =>
		element.getAttribute("aria-expanded")?.toLowerCase() === "true" ||
		queryComboboxOptions(element, preExistingOptions).length > 0 ||
		findPortalSearchInput(element, preExistingInputs) !== preOpenInputEl;

	// 1. Open/activate the combobox without stealing OS window focus
	const control = element.closest<HTMLElement>(".select__control, .ant-select-selector") ?? element;
	control.dispatchEvent(
		new win.MouseEvent("mousedown", { bubbles: true, cancelable: true, composed: true }),
	);
	control.dispatchEvent(
		new win.MouseEvent("mouseup", { bubbles: true, cancelable: true, composed: true }),
	);
	control.dispatchEvent(
		new win.MouseEvent("click", { bubbles: true, cancelable: true, composed: true }),
	);
	element.dispatchEvent(new win.Event("focus", { bubbles: false, composed: true }));

	// Support keyboard triggers for button[role="combobox"] / button[aria-haspopup="listbox"] controls
	// when mouse click did not open the menu.
	if (element.tagName.toLowerCase() === "button" && !isMenuOpen()) {
		const openTriggers: ReadonlyArray<{ key: string; code: string }> = [
			{ key: "ArrowDown", code: "ArrowDown" },
			{ key: "Enter", code: "Enter" },
			{ key: " ", code: "Space" },
		];
		for (const trigger of openTriggers) {
			element.dispatchEvent(
				new win.KeyboardEvent("keydown", {
					key: trigger.key,
					code: trigger.code,
					bubbles: true,
					cancelable: true,
					composed: true,
				}),
			);
			element.dispatchEvent(
				new win.KeyboardEvent("keyup", {
					key: trigger.key,
					code: trigger.code,
					bubbles: true,
					cancelable: true,
					composed: true,
				}),
			);
			if (isMenuOpen()) {
				break;
			}
		}
	}

	// 2. Locate inline or portal-mounted search input after opening
	let inputEl = findPortalSearchInput(element, preExistingInputs);
	let prefetchedOptions: HTMLElement[] | null = null;
	if (!inputEl && element.tagName.toLowerCase() !== "input") {
		const immediateOpts = querySelectableComboboxOptions(element, preExistingOptions);
		if (immediateOpts.length === 0) {
			const portalResult = await waitForPortalInputOrOptions(
				element,
				remainingBudget(),
				signal,
				preExistingOptions,
				preExistingInputs,
			);
			if (signal?.aborted) {
				element.dispatchEvent(
					new win.KeyboardEvent("keydown", {
						key: "Escape",
						code: "Escape",
						bubbles: true,
						composed: true,
					}),
				);
				element.dispatchEvent(new win.Event("blur", { bubbles: false, composed: true }));
				dispatchFocusOut(element, win);
				return { status: "cancelled", matchedText: null, confidence: 0 };
			}
			inputEl = portalResult.inputEl;
			if (!inputEl) {
				prefetchedOptions = portalResult.options;
			}
		}
	}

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
			new win.KeyboardEvent("keydown", {
				key: "Escape",
				code: "Escape",
				bubbles: true,
				composed: true,
			}),
		);
		closeTarget.dispatchEvent(new win.Event("blur", { bubbles: false, composed: true }));
		dispatchFocusOut(closeTarget, win);
	};

	const canRetryUnfiltered = inputEl !== null && targetValue.trim().length > 0;
	let preQueryOptions: ReadonlySet<HTMLElement> | undefined;
	if (inputEl) {
		preQueryOptions = new Set(querySelectableComboboxOptions(element, preExistingOptions));
		const maxLenAttr = inputEl.getAttribute("maxlength");
		const parsedMaxLen = maxLenAttr ? Number.parseInt(maxLenAttr, 10) : Number.NaN;
		const typedQuery =
			Number.isFinite(parsedMaxLen) && parsedMaxLen > 0 && targetValue.length > parsedMaxLen
				? targetValue.slice(0, parsedMaxLen)
				: targetValue;
		setInputValueSilently(inputEl, typedQuery);
	}

	const evaluateOptions = (rawOptions: HTMLElement[]) => {
		const eligible = rawOptions.filter(
			(opt) => isElementVisible(opt) && !isPlaceholderOrLoadingOption(opt),
		);
		const candidates = eligible.map((opt) => ({
			item: opt,
			label: opt.textContent?.trim() ?? "",
			value:
				opt.getAttribute("data-value")?.trim() || opt.getAttribute("value")?.trim() || undefined,
		}));
		const effectiveMonthContext =
			isMonthContext !== undefined ? isMonthContext : hasNamedMonthOptionSet(candidates);
		const match = selectBestOptionMatch(targetValue, candidates, {
			minConfidence,
			preferFirstMatch,
			isLocationContext,
			isMonthContext: effectiveMonthContext,
		});
		return { eligible, candidates, match, effectiveMonthContext };
	};

	const hasAcceptableMatch = (rawOptions: HTMLElement[]): boolean => {
		const { match } = evaluateOptions(rawOptions);
		return match !== null && match.score >= minConfidence;
	};

	// 3. Wait for [role="option"] / .select__option via MutationObserver
	const firstPassBudget = canRetryUnfiltered
		? Math.min(remainingBudget(), Math.max(1, Math.floor(timeoutMs * 0.6)))
		: remainingBudget();
	let optionEls =
		prefetchedOptions ??
		(await waitForOptions(element, firstPassBudget, signal, {
			preExistingOptions,
			preQueryOptions,
			waitForMutationSettle: inputEl !== null,
			hasAcceptableMatch,
		}));

	if (signal?.aborted) {
		cleanupFailedCombobox();
		return { status: "cancelled", matchedText: null, confidence: 0 };
	}

	// 4. Filter out hidden, disabled, or placeholder/loading options and fuzzy-match
	let evaluated = evaluateOptions(optionEls);

	const optionsUnchangedFromPreQuery =
		preQueryOptions !== undefined &&
		preQueryOptions.size > 0 &&
		sameOptionList(optionEls, preQueryOptions);

	// If typed filtering yielded no confident match, clear the query and retry against unfiltered options
	// within the remaining timeoutMs and AbortSignal budget.
	if (
		canRetryUnfiltered &&
		inputEl &&
		!optionsUnchangedFromPreQuery &&
		(!evaluated.match || evaluated.match.score < minConfidence) &&
		!signal?.aborted &&
		remainingBudget() > 0
	) {
		const preClearOptions = new Set(querySelectableComboboxOptions(element, preExistingOptions));
		setInputValueSilently(inputEl, "");
		optionEls = await waitForOptions(element, remainingBudget(), signal, {
			preExistingOptions,
			preQueryOptions: preClearOptions,
			waitForMutationSettle: true,
			hasAcceptableMatch,
		});
		if (signal?.aborted) {
			cleanupFailedCombobox();
			return { status: "cancelled", matchedText: null, confidence: 0 };
		}
		evaluated = evaluateOptions(optionEls);
	}

	const eligibleOptions = evaluated.eligible;
	if (eligibleOptions.length === 0) {
		cleanupFailedCombobox();
		return { status: "needs_manual", matchedText: null, confidence: 0 };
	}

	const optionCandidates = evaluated.candidates;
	const effectiveMonthContext = evaluated.effectiveMonthContext;
	const selectedMatch = evaluated.match;

	let bestOpt: HTMLElement | null = selectedMatch?.item ?? null;
	let bestText = selectedMatch?.matchedText ?? "";
	let bestScore = selectedMatch?.score ?? 0;

	if (!bestOpt || bestScore < minConfidence) {
		let highestAvailableScore = 0;
		for (const candidate of optionCandidates) {
			const score = scoreOptionMatch(targetValue, candidate.label, {
				isLocationContext,
				isMonthContext: effectiveMonthContext,
			});
			if (score > highestAvailableScore) {
				highestAvailableScore = score;
			}
		}
		const firstOpt = eligibleOptions[0];
		const firstText = firstOpt?.textContent?.trim() ?? "";
		const firstScore = firstOpt
			? scoreOptionMatch(targetValue, firstText, {
					isLocationContext,
					isMonthContext: effectiveMonthContext,
				})
			: 0;
		if (
			preferFirstMatch &&
			firstOpt &&
			!hasTextPolarityConflict(targetValue, firstText) &&
			highestAvailableScore > 0 &&
			firstScore > 0 &&
			(!isLocationContext || hasLocationLocalityOverlap(targetValue, firstText))
		) {
			bestOpt = firstOpt;
			bestText = firstText || targetValue;
			bestScore = Math.max(firstScore, minConfidence);
		} else {
			cleanupFailedCombobox();
			return {
				status: "needs_manual",
				matchedText: null,
				confidence: Number(highestAvailableScore.toFixed(3)),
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
		bestOpt.dispatchEvent(
			new win.MouseEvent("mousedown", { bubbles: true, cancelable: true, composed: true }),
		);
		bestOpt.dispatchEvent(
			new win.MouseEvent("mouseup", { bubbles: true, cancelable: true, composed: true }),
		);
		bestOpt.dispatchEvent(
			new win.MouseEvent("click", { bubbles: true, cancelable: true, composed: true }),
		);
	});

	const settleSelection = async (): Promise<CommitSettlementResult | null> => {
		const settlement = await waitForCommitSettlement({
			element,
			inputEl,
			bestOpt,
			bestText,
			targetValue,
			preClickChips,
			hasExpandedClosed,
			inputMutatedDuringSelect,
			preClickInputValue,
			timeoutMs,
			isLocationContext,
			isMonthContext: effectiveMonthContext,
			signal,
		});
		if (signal?.aborted) {
			cleanupFailedCombobox();
			return null;
		}
		return settlement;
	};

	const clickSettlement = await settleSelection();
	if (!clickSettlement) {
		return { status: "cancelled", matchedText: null, confidence: 0 };
	}
	inputMutatedDuringSelect = clickSettlement.inputMutatedDuringSelect;
	let persistedValue = clickSettlement.persistedValue;
	let committed = clickSettlement.committed;

	if (!committed) {
		const enterTarget = inputEl ?? element;
		const enterMutated = withInputMutationTracker(inputEl, () => {
			enterTarget.dispatchEvent(
				new win.KeyboardEvent("keydown", {
					key: "Enter",
					code: "Enter",
					bubbles: true,
					composed: true,
				}),
			);
		});
		inputMutatedDuringSelect = inputMutatedDuringSelect || enterMutated;
		const enterSettlement = await settleSelection();
		if (!enterSettlement) {
			return { status: "cancelled", matchedText: null, confidence: 0 };
		}
		inputMutatedDuringSelect = enterSettlement.inputMutatedDuringSelect;
		persistedValue = enterSettlement.persistedValue;
		committed = enterSettlement.committed;
	}

	if (inputEl) {
		inputEl.dispatchEvent(new win.Event("change", { bubbles: true, composed: true }));
		inputEl.dispatchEvent(new win.Event("blur", { bubbles: false, composed: true }));
		dispatchFocusOut(inputEl, win);
		persistedValue = readComboboxValue(element);
		committed = isSelectionCommitted({
			element,
			inputEl,
			bestOpt,
			bestText,
			targetValue,
			persistedValue,
			preClickChips,
			expandedClosed: hasExpandedClosed(),
			inputMutatedDuringSelect,
			preClickInputValue,
			isLocationContext,
			isMonthContext: effectiveMonthContext,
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
