import { normalizeLabel, readComboboxValue } from "./domDistiller";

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

function getWindow(el: Element): Window & typeof globalThis {
	return (el.ownerDocument?.defaultView ?? globalThis) as unknown as Window & typeof globalThis;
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

function scoreOptionMatch(target: string, candidate: string): number {
	const normTarget = normalizeLabel(target);
	const normCand = normalizeLabel(candidate);
	if (!normTarget || !normCand) return 0;
	if (normTarget === normCand) return 1.0;
	if (normCand.startsWith(normTarget) || normTarget.startsWith(normCand)) return 0.9;
	if (normCand.includes(normTarget) || normTarget.includes(normCand)) return 0.8;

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

function queryComboboxOptions(el: HTMLElement): HTMLElement[] {
	const doc = el.ownerDocument;
	const controlsId = el.getAttribute("aria-controls") ?? el.getAttribute("aria-owns");
	if (controlsId) {
		const listbox = doc.getElementById(controlsId);
		if (listbox) {
			const opts = Array.from(
				listbox.querySelectorAll<HTMLElement>('[role="option"], .select__option'),
			);
			if (opts.length > 0) return opts;
		}
	}

	const container = el.closest(".select__container, .select-shell, .select, [class*='select']");
	if (container) {
		const opts = Array.from(
			container.querySelectorAll<HTMLElement>('[role="option"], .select__option'),
		);
		if (opts.length > 0) return opts;
	}

	return Array.from(doc.querySelectorAll<HTMLElement>('[role="option"], .select__option'));
}

function waitForOptions(
	el: HTMLElement,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<HTMLElement[]> {
	const immediate = queryComboboxOptions(el);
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
			const opts = queryComboboxOptions(el);
			if (opts.length > 0) {
				finish(opts);
			}
		});

		observer.observe(doc.body ?? doc.documentElement, {
			childList: true,
			subtree: true,
			attributes: true,
		});

		const timer = setTimeout(() => {
			finish(queryComboboxOptions(el));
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

	// 1. Open/activate the combobox without stealing OS window focus
	const control = element.closest<HTMLElement>(".select__control") ?? element;
	control.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
	control.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, cancelable: true }));
	control.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
	element.dispatchEvent(new win.Event("focus", { bubbles: false }));

	// 2. Type query if it's an input element
	const inputEl =
		element.tagName.toLowerCase() === "input"
			? (element as HTMLInputElement)
			: element.querySelector<HTMLInputElement>("input");

	if (inputEl) {
		setInputValueSilently(inputEl, targetValue);
	}

	// 3. Wait for [role="option"] / .select__option via MutationObserver
	const optionEls = await waitForOptions(element, timeoutMs, signal);

	if (signal?.aborted) {
		return { status: "cancelled", matchedText: null, confidence: 0 };
	}

	if (optionEls.length === 0) {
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
		if (preferFirstMatch && optionEls[0]) {
			bestOpt = optionEls[0];
			bestText = bestOpt.textContent?.trim() ?? targetValue;
			bestScore = Math.max(bestScore, minConfidence);
		} else {
			return {
				status: "needs_manual",
				matchedText: bestText || null,
				confidence: Number(bestScore.toFixed(3)),
			};
		}
	}

	// 5. Select the matched option and verify readback before dispatching Enter fallback
	bestOpt.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
	bestOpt.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, cancelable: true }));
	bestOpt.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));

	let persistedValue = readComboboxValue(element);
	if (!persistedValue) {
		const enterTarget = inputEl ?? element;
		enterTarget.dispatchEvent(
			new win.KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }),
		);
		persistedValue = readComboboxValue(element);
	}

	if (inputEl) {
		inputEl.dispatchEvent(new win.Event("change", { bubbles: true }));
		inputEl.dispatchEvent(new win.Event("blur", { bubbles: false }));
		persistedValue = readComboboxValue(element);
	}

	if (!persistedValue) {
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
