import { describe, expect, test } from "bun:test";
import { Window as HappyWindow } from "happy-dom";
import { buildUniqueSelector } from "../../src/core/engine/domDistiller";
import {
	MAX_SHADOW_DOM_DEPTH,
	SHADOW_SELECTOR_DELIMITER,
	type SelectorUniquenessIndex,
	YESNO_GROUP_SELECTOR,
	buildDeepSelector,
	closestAcrossShadows,
	collectAncestorShadowRoots,
	collectOpenShadowRoots,
	createDeepDomScanContext,
	createElementVisibilityCache,
	escapeCssAttrValue,
	escapeCssIdent,
	findElementByIdInRoot,
	findLabelForInRoot,
	getWindow,
	isElementVisible,
	observeShadowRoot,
	observeShadowRoots,
	queryDeepSelector,
	queryDeepSelectorAll,
	queryNamedRadios,
	setCheckboxValue,
	setNativeValue,
} from "../../src/core/engine/domUtils";
import { setNativeValue as humanFillerSetNativeValue } from "../../src/core/engine/humanFiller";
import { setNativeValue as engineIndexSetNativeValue } from "../../src/core/engine/index";

function createDoc(html: string): { window: HappyWindow; document: Document } {
	const win = new HappyWindow({ url: "https://jobs.example.com/apply" });
	win.document.write(html);
	win.document.close();
	return { window: win, document: win.document as unknown as Document };
}

describe("domUtils.getWindow", () => {
	test("returns defaultView when given a Document node", () => {
		const { window, document } = createDoc("<html><body><div id='a'></div></body></html>");
		expect(getWindow(document)).toBe(window as unknown as Window & typeof globalThis);
	});

	test("returns ownerDocument.defaultView when given an Element node", () => {
		const { window, document } = createDoc("<html><body><input id='email' /></body></html>");
		const el = document.getElementById("email") as Element;
		expect(getWindow(el)).toBe(window as unknown as Window & typeof globalThis);
	});

	test("falls back to globalThis when neither defaultView nor ownerDocument.defaultView exists", () => {
		const orphanDocument = { defaultView: null, ownerDocument: null } as unknown as Node;
		expect(getWindow(orphanDocument)).toBe(globalThis as unknown as Window & typeof globalThis);

		const orphanElement = {
			ownerDocument: { defaultView: null },
		} as unknown as Node;
		expect(getWindow(orphanElement)).toBe(globalThis as unknown as Window & typeof globalThis);
	});
});

describe("domUtils.isElementVisible", () => {
	test("returns true for a normal visible element with default options", () => {
		const { document } = createDoc("<html><body><div><input id='target' /></div></body></html>");
		const el = document.getElementById("target") as Element;
		expect(isElementVisible(el)).toBe(true);
	});

	test("honors checkSelf for hidden, aria-hidden, display:none, and visibility:hidden", () => {
		const { document } = createDoc(`
			<html><body>
				<input id="a" hidden />
				<input id="b" aria-hidden="true" />
				<input id="c" style="display: none" />
				<input id="d" style="visibility: hidden" />
			</body></html>
		`);

		for (const id of ["a", "b", "c", "d"]) {
			const el = document.getElementById(id) as Element;
			expect(isElementVisible(el)).toBe(false);
			expect(isElementVisible(el, { checkSelf: false })).toBe(true);
		}
	});

	test("honors checkAncestors for hidden, aria-hidden, display:none, and visibility:hidden ancestors", () => {
		const { document } = createDoc(`
			<html><body>
				<div hidden><input id="a" /></div>
				<div aria-hidden="true"><input id="b" /></div>
				<div style="display: none"><input id="c" /></div>
				<div style="visibility: hidden"><input id="d" /></div>
			</body></html>
		`);

		for (const id of ["a", "b", "c", "d"]) {
			const el = document.getElementById(id) as Element;
			expect(isElementVisible(el)).toBe(false);
			expect(isElementVisible(el, { checkAncestors: false })).toBe(true);
		}
	});

	test("honors checkAriaHidden on both self and ancestors", () => {
		const { document } = createDoc(`
			<html><body>
				<input id="self-aria" aria-hidden="true" />
				<div aria-hidden="true"><input id="ancestor-aria" /></div>
			</body></html>
		`);

		const selfAria = document.getElementById("self-aria") as Element;
		const ancestorAria = document.getElementById("ancestor-aria") as Element;

		expect(isElementVisible(selfAria)).toBe(false);
		expect(isElementVisible(selfAria, { checkAriaHidden: false })).toBe(true);

		expect(isElementVisible(ancestorAria)).toBe(false);
		expect(isElementVisible(ancestorAria, { checkAriaHidden: false })).toBe(true);
	});

	test("honors checkAncestorVisibility without disabling self visibility:hidden check", () => {
		const { document } = createDoc(`
			<html><body>
				<input id="self-vis" style="visibility: hidden" />
				<div style="visibility: hidden"><input id="ancestor-vis" /></div>
			</body></html>
		`);

		const selfVis = document.getElementById("self-vis") as Element;
		const ancestorVis = document.getElementById("ancestor-vis") as Element;

		// Self visibility: hidden still fails even when checkAncestorVisibility is false
		expect(isElementVisible(selfVis, { checkAncestorVisibility: false })).toBe(false);
		// Ancestor visibility: hidden is allowed when checkAncestorVisibility is false
		expect(isElementVisible(ancestorVis)).toBe(false);
		expect(isElementVisible(ancestorVis, { checkAncestorVisibility: false })).toBe(true);
	});

	test("honors checkDisabledFieldset on self and ancestors", () => {
		const { document } = createDoc(`
			<html><body>
				<fieldset id="fs-disabled" disabled><input id="in-disabled-fs" /></fieldset>
				<fieldset id="fs-enabled"><input id="in-enabled-fs" /></fieldset>
			</body></html>
		`);

		const disabledFieldset = document.getElementById("fs-disabled") as Element;
		const inDisabledFieldset = document.getElementById("in-disabled-fs") as Element;
		const inEnabledFieldset = document.getElementById("in-enabled-fs") as Element;

		expect(isElementVisible(disabledFieldset)).toBe(true);
		expect(isElementVisible(disabledFieldset, { checkDisabledFieldset: true })).toBe(false);

		expect(isElementVisible(inDisabledFieldset)).toBe(true);
		expect(isElementVisible(inDisabledFieldset, { checkDisabledFieldset: true })).toBe(false);
		expect(
			isElementVisible(inDisabledFieldset, {
				checkDisabledFieldset: true,
				checkAncestors: false,
			}),
		).toBe(true);

		expect(isElementVisible(inEnabledFieldset, { checkDisabledFieldset: true })).toBe(true);
	});

	test("supports mutationWatcher file-input option combination", () => {
		const { document } = createDoc(`
			<html><body>
				<div aria-hidden="true" style="visibility: hidden">
					<input id="file-ok" type="file" hidden style="display: none" />
				</div>
				<div hidden>
					<input id="file-hidden-step" type="file" />
				</div>
				<div style="display: none">
					<input id="file-none-step" type="file" />
				</div>
			</body></html>
		`);

		const fileOptions = {
			checkSelf: false,
			checkAriaHidden: false,
			checkAncestorVisibility: false,
		};

		expect(isElementVisible(document.getElementById("file-ok") as Element, fileOptions)).toBe(true);
		expect(
			isElementVisible(document.getElementById("file-hidden-step") as Element, fileOptions),
		).toBe(false);
		expect(
			isElementVisible(document.getElementById("file-none-step") as Element, fileOptions),
		).toBe(false);
	});
});

describe("domUtils.setNativeValue", () => {
	test("re-exports the same function from humanFiller and engine index", () => {
		expect(humanFillerSetNativeValue).toBe(setNativeValue);
		expect(engineIndexSetNativeValue).toBe(setNativeValue);
	});

	test("sets value on input, textarea, and select and dispatches focus/input/change/blur without window.focus", () => {
		const { window, document } = createDoc(`
			<html><body>
				<input id="txt" type="text" value="" />
				<textarea id="area"></textarea>
				<select id="sel">
					<option value="a">A</option>
					<option value="b">B</option>
				</select>
			</body></html>
		`);

		let windowFocusCalls = 0;
		(window as unknown as { focus: () => void }).focus = () => {
			windowFocusCalls += 1;
		};

		const targets = [
			{ el: document.getElementById("txt") as HTMLInputElement, next: "Ada Lovelace" },
			{ el: document.getElementById("area") as HTMLTextAreaElement, next: "Hello world" },
			{ el: document.getElementById("sel") as HTMLSelectElement, next: "b" },
		];

		for (const { el, next } of targets) {
			const events: Array<{ type: string; bubbles: boolean }> = [];
			for (const type of ["focus", "input", "change", "blur"]) {
				el.addEventListener(type, (evt) => {
					events.push({ type: evt.type, bubbles: evt.bubbles });
				});
			}

			setNativeValue(el, next);

			expect(el.value).toBe(next);
			expect(events).toEqual([
				{ type: "focus", bubbles: false },
				{ type: "input", bubbles: true },
				{ type: "change", bubbles: true },
				{ type: "blur", bubbles: false },
			]);
		}

		expect(windowFocusCalls).toBe(0);
	});

	test("invalidates React _valueTracker before dispatch and emits composed focus, focusin, InputEvent, change, blur, focusout", () => {
		const { window, document } = createDoc(`
			<html><body>
				<input id="react-txt" type="text" value="Initial" />
			</body></html>
		`);
		const input = document.getElementById("react-txt") as HTMLInputElement;
		let trackedValue = "Initial";
		const trackerCalls: string[] = [];
		(
			input as unknown as {
				_valueTracker: { getValue: () => string; setValue: (v: string) => void };
			}
		)._valueTracker = {
			getValue: () => trackedValue,
			setValue: (v: string) => {
				trackerCalls.push(v);
				trackedValue = v;
			},
		};

		const events: Array<{
			type: string;
			bubbles: boolean;
			composed: boolean;
			isInputEvent: boolean;
			trackerDiffersAtInput: boolean;
		}> = [];
		for (const type of ["focus", "focusin", "input", "change", "blur", "focusout"]) {
			input.addEventListener(type, (evt) => {
				events.push({
					type: evt.type,
					bubbles: evt.bubbles,
					composed: evt.composed,
					isInputEvent: typeof window.InputEvent === "function" && evt instanceof window.InputEvent,
					trackerDiffersAtInput: trackedValue !== input.value,
				});
			});
		}

		setNativeValue(input, "Ada Lovelace");

		expect(input.value).toBe("Ada Lovelace");
		expect(trackerCalls).toEqual(["Initial"]);
		expect(events.map((e) => ({ type: e.type, bubbles: e.bubbles, composed: e.composed }))).toEqual(
			[
				{ type: "focus", bubbles: false, composed: true },
				{ type: "focusin", bubbles: true, composed: true },
				{ type: "input", bubbles: true, composed: true },
				{ type: "change", bubbles: true, composed: true },
				{ type: "blur", bubbles: false, composed: true },
				{ type: "focusout", bubbles: true, composed: true },
			],
		);
		const inputEvt = events.find((e) => e.type === "input");
		expect(inputEvt?.trackerDiffersAtInput).toBe(true);
		if (typeof window.InputEvent === "function") {
			expect(inputEvt?.isInputEvent).toBe(true);
		}
	});

	test("falls back to composed Event when InputEvent constructor is unavailable", () => {
		const { window, document } = createDoc(`
			<html><body>
				<input id="fallback-txt" type="text" value="" />
			</body></html>
		`);
		const input = document.getElementById("fallback-txt") as HTMLInputElement;
		const origInputEvent = (window as unknown as Record<string, unknown>).InputEvent;
		(window as unknown as Record<string, unknown>).InputEvent = undefined;

		let sawComposedInput = false;
		input.addEventListener("input", (evt) => {
			sawComposedInput = evt.bubbles && evt.composed;
		});

		try {
			setNativeValue(input, "Fallback Value");
		} finally {
			(window as unknown as Record<string, unknown>).InputEvent = origInputEvent;
		}

		expect(input.value).toBe("Fallback Value");
		expect(sawComposedInput).toBe(true);
	});
});

describe("domUtils.setCheckboxValue", () => {
	test("toggles checkbox checked state and dispatches focus/input/change/blur in order", () => {
		const { document } = createDoc(`
			<html><body>
				<input id="agree" type="checkbox" />
			</body></html>
		`);
		const cb = document.getElementById("agree") as HTMLInputElement;
		const events: Array<{ type: string; bubbles: boolean; checkedDuringEvent: boolean }> = [];
		for (const type of ["focus", "input", "change", "blur"]) {
			cb.addEventListener(type, (evt) => {
				events.push({ type: evt.type, bubbles: evt.bubbles, checkedDuringEvent: cb.checked });
			});
		}

		setCheckboxValue(cb, true);
		expect(cb.checked).toBe(true);
		expect(events).toEqual([
			{ type: "focus", bubbles: false, checkedDuringEvent: false },
			{ type: "input", bubbles: true, checkedDuringEvent: true },
			{ type: "change", bubbles: true, checkedDuringEvent: true },
			{ type: "blur", bubbles: false, checkedDuringEvent: true },
		]);

		events.length = 0;
		setCheckboxValue(cb, false);
		expect(cb.checked).toBe(false);
		expect(events).toEqual([
			{ type: "focus", bubbles: false, checkedDuringEvent: true },
			{ type: "input", bubbles: true, checkedDuringEvent: false },
			{ type: "change", bubbles: true, checkedDuringEvent: false },
			{ type: "blur", bubbles: false, checkedDuringEvent: false },
		]);
	});

	test("invalidates React _valueTracker and dispatches composed click alongside focusin, input, change, and focusout", () => {
		const { document } = createDoc(`
			<html><body>
				<input id="react-cb" type="checkbox" />
				<input id="react-radio" type="radio" name="auth" value="yes" />
			</body></html>
		`);
		const cb = document.getElementById("react-cb") as HTMLInputElement;
		let tracked = "false";
		const trackerCalls: string[] = [];
		(
			cb as unknown as {
				_valueTracker: { getValue: () => string; setValue: (v: string) => void };
			}
		)._valueTracker = {
			getValue: () => tracked,
			setValue: (v: string) => {
				trackerCalls.push(v);
				tracked = v;
			},
		};

		const events: Array<{
			type: string;
			bubbles: boolean;
			composed: boolean;
			checkedDuringEvent: boolean;
			trackerDiffers: boolean;
		}> = [];
		for (const type of ["focus", "focusin", "click", "input", "change", "blur", "focusout"]) {
			cb.addEventListener(type, (evt) => {
				events.push({
					type: evt.type,
					bubbles: evt.bubbles,
					composed: evt.composed,
					checkedDuringEvent: cb.checked,
					trackerDiffers: tracked !== String(cb.checked),
				});
			});
		}

		setCheckboxValue(cb, true);

		expect(cb.checked).toBe(true);
		expect(trackerCalls).toEqual(["false"]);
		expect(events).toEqual([
			{
				type: "focus",
				bubbles: false,
				composed: true,
				checkedDuringEvent: false,
				trackerDiffers: false,
			},
			{
				type: "focusin",
				bubbles: true,
				composed: true,
				checkedDuringEvent: false,
				trackerDiffers: false,
			},
			{
				type: "click",
				bubbles: true,
				composed: true,
				checkedDuringEvent: true,
				trackerDiffers: true,
			},
			{
				type: "input",
				bubbles: true,
				composed: true,
				checkedDuringEvent: true,
				trackerDiffers: true,
			},
			{
				type: "change",
				bubbles: true,
				composed: true,
				checkedDuringEvent: true,
				trackerDiffers: true,
			},
			{
				type: "blur",
				bubbles: false,
				composed: true,
				checkedDuringEvent: true,
				trackerDiffers: true,
			},
			{
				type: "focusout",
				bubbles: true,
				composed: true,
				checkedDuringEvent: true,
				trackerDiffers: true,
			},
		]);

		// Also verify radio fallback emits composed click and invalidates _valueTracker
		const radio = document.getElementById("react-radio") as HTMLInputElement;
		let radioTracked = "false";
		let radioClickReceived = false;
		(
			radio as unknown as {
				_valueTracker: { getValue: () => string; setValue: (v: string) => void };
			}
		)._valueTracker = {
			getValue: () => radioTracked,
			setValue: (v: string) => {
				radioTracked = v;
			},
		};
		radio.addEventListener("click", (evt) => {
			radioClickReceived = evt.composed && radio.checked && radioTracked === "false";
		});

		setCheckboxValue(radio, true);
		expect(radio.checked).toBe(true);
		expect(radioClickReceived).toBe(true);
	});
});

describe("domUtils.escapeCssIdent", () => {
	test("escapes special CSS characters using fallback when CSS.escape is unavailable", () => {
		const originalCss = globalThis.CSS;
		try {
			Object.defineProperty(globalThis, "CSS", {
				value: undefined,
				configurable: true,
				writable: true,
			});
			expect(escapeCssIdent('q[0]"a\\b"')).toBe('q\\[0\\]\\"a\\\\b\\"');
			expect(escapeCssIdent("plain_id-1")).toBe("plain_id-1");
		} finally {
			Object.defineProperty(globalThis, "CSS", {
				value: originalCss,
				configurable: true,
				writable: true,
			});
		}
	});

	test("delegates to CSS.escape when available", () => {
		const originalCss = globalThis.CSS;
		try {
			Object.defineProperty(globalThis, "CSS", {
				value: { escape: (v: string) => `escaped:${v}` },
				configurable: true,
				writable: true,
			});
			expect(escapeCssIdent("foo[0]")).toBe("escaped:foo[0]");
		} finally {
			Object.defineProperty(globalThis, "CSS", {
				value: originalCss,
				configurable: true,
				writable: true,
			});
		}
	});
});

describe("domUtils.queryNamedRadios", () => {
	test("returns empty array for empty radio name", () => {
		const { document } = createDoc(`
			<html><body>
				<input type="radio" name="" value="a" />
				<input type="radio" value="b" />
			</body></html>
		`);
		expect(queryNamedRadios(document, "")).toEqual([]);
	});

	test("finds named radios including names with brackets, backslashes, and quotes", () => {
		const specialNames = ["answers[0]\\work_auth", 'answers[0]"work\\auth"', "o'reilly:group.1"];

		for (const specialName of specialNames) {
			const { document } = createDoc(`
				<html><body>
					<input id="r1" type="radio" value="yes" />
					<input id="r2" type="radio" value="no" />
					<input id="other" type="radio" name="other_group" value="maybe" />
					<input id="cb" type="checkbox" value="yes" />
				</body></html>
			`);

			const r1 = document.getElementById("r1") as HTMLInputElement;
			const r2 = document.getElementById("r2") as HTMLInputElement;
			const cb = document.getElementById("cb") as HTMLInputElement;
			r1.setAttribute("name", specialName);
			r2.setAttribute("name", specialName);
			cb.setAttribute("name", specialName);

			const matched = queryNamedRadios(document, specialName);
			expect(matched.map((r) => r.id)).toEqual(["r1", "r2"]);
		}
	});
});

describe("domUtils.YESNO_GROUP_SELECTOR", () => {
	test("matches Ashby yesno containers and generic yesno class containers", () => {
		const { document } = createDoc(`
			<html><body>
				<div id="ashby" class="ashby-application-form-input-yesno"><input id="a1" type="checkbox" /></div>
				<div id="custom" class="custom-yesno-wrapper"><input id="a2" type="checkbox" /></div>
				<div id="plain" class="regular-field"><input id="a3" type="checkbox" /></div>
			</body></html>
		`);

		expect(document.getElementById("a1")?.closest(YESNO_GROUP_SELECTOR)?.id).toBe("ashby");
		expect(document.getElementById("a2")?.closest(YESNO_GROUP_SELECTOR)?.id).toBe("custom");
		expect(document.getElementById("a3")?.closest(YESNO_GROUP_SELECTOR)).toBeNull();
	});
});

describe("domUtils deep-DOM shadow helpers", () => {
	test("builds >>>-delimited selectors and resolves nested open Shadow DOM elements while skipping closed roots", () => {
		const { document } = createDoc(`
			<html><body>
				<div id="outer-host"></div>
				<div id="closed-host"></div>
			</body></html>
		`);

		const outerHost = document.getElementById("outer-host") as HTMLElement;
		const outerShadow = outerHost.attachShadow({ mode: "open" });
		outerShadow.innerHTML = `<section><x-field id="inner-host"></x-field></section>`;

		const innerHost = outerShadow.querySelector("#inner-host") as HTMLElement;
		const innerShadow = innerHost.attachShadow({ mode: "open" });
		innerShadow.innerHTML = `<input id="deep-input" name="deepField" type="text" />`;
		const deepInput = innerShadow.querySelector("#deep-input") as HTMLInputElement;

		const closedHost = document.getElementById("closed-host") as HTMLElement;
		const closedShadow = closedHost.attachShadow({ mode: "closed" });
		closedShadow.innerHTML = `<input id="secret-input" type="text" />`;

		const selector = buildDeepSelector(deepInput, document);
		expect(selector).toContain(SHADOW_SELECTOR_DELIMITER);
		expect(queryDeepSelector(document, selector)).toBe(deepInput);
		expect(queryDeepSelector(document, "#deep-input")).toBe(deepInput);
		expect(queryDeepSelector(document, "#secret-input")).toBeNull();

		const allInputs = queryDeepSelectorAll<HTMLInputElement>(document, "input");
		expect(allInputs).toEqual([deepInput]);
		expect(collectOpenShadowRoots(document)).toHaveLength(2);
	});

	test("enforces maxDepth cap on deeply nested open Shadow DOM trees", () => {
		const { document } = createDoc(`<html><body><div id="lvl-0"></div></body></html>`);
		let host = document.getElementById("lvl-0") as HTMLElement;
		for (let i = 1; i <= MAX_SHADOW_DOM_DEPTH + 2; i += 1) {
			const shadow = host.attachShadow({ mode: "open" });
			const next = document.createElement("div");
			next.id = `lvl-${i}`;
			shadow.appendChild(next);
			host = next;
		}
		const leafInput = document.createElement("input");
		leafInput.id = "beyond-cap";
		host.appendChild(leafInput);

		expect(collectOpenShadowRoots(document, 2)).toHaveLength(2);
		expect(queryDeepSelector(document, "#beyond-cap", 2)).toBeNull();
	});

	test("isElementVisible respects CSS-class computed display:none/visibility:hidden and walks across ShadowRoot.host", () => {
		const { window, document } = createDoc(`
			<html>
				<head>
					<style>
						.d-none { display: none; }
						.v-hidden { visibility: hidden; }
					</style>
				</head>
				<body>
					<div class="d-none"><input id="css-hidden" /></div>
					<div class="v-hidden"><input id="css-vis-hidden" /></div>
					<div class="d-none"><div id="hidden-shadow-host"></div></div>
					<div id="visible-shadow-host"></div>
				</body>
			</html>
		`);

		expect(isElementVisible(document.getElementById("css-hidden") as Element)).toBe(false);
		expect(isElementVisible(document.getElementById("css-vis-hidden") as Element)).toBe(false);

		const hiddenHost = document.getElementById("hidden-shadow-host") as HTMLElement;
		const hiddenShadow = hiddenHost.attachShadow({ mode: "open" });
		hiddenShadow.innerHTML = `<input id="inside-hidden-host" />`;
		expect(isElementVisible(hiddenShadow.querySelector("#inside-hidden-host") as Element)).toBe(
			false,
		);

		const visibleHost = document.getElementById("visible-shadow-host") as HTMLElement;
		const visibleShadow = visibleHost.attachShadow({ mode: "open" });
		visibleShadow.innerHTML = `<input id="inside-visible-host" />`;
		expect(isElementVisible(visibleShadow.querySelector("#inside-visible-host") as Element)).toBe(
			true,
		);

		// Falls back safely when getComputedStyle throws
		const origGetComputedStyle = window.getComputedStyle;
		try {
			(window as unknown as { getComputedStyle: () => never }).getComputedStyle = () => {
				throw new Error("unsupported");
			};
			expect(isElementVisible(visibleShadow.querySelector("#inside-visible-host") as Element)).toBe(
				true,
			);
		} finally {
			window.getComputedStyle = origGetComputedStyle;
		}
	});

	test("buildUniqueSelector catches malformed attribute selector errors and falls back to nth-of-type", () => {
		const { document } = createDoc(`
			<html><body>
				<form>
					<input type="text" />
					<input type="text" />
				</form>
			</body></html>
		`);

		const inputs = document.querySelectorAll("input");
		const target = inputs[1] as HTMLInputElement;
		// Malformed attribute values (e.g. unescaped newline/backslash) must not throw
		target.setAttribute("name", "bad\\\nvalue");
		target.setAttribute("data-testid", "broken\\\nvalue");

		const selectorFromMalformedAttrs = buildUniqueSelector(target, document);
		expect(selectorFromMalformedAttrs.length).toBeGreaterThan(0);
		expect(document.querySelector(selectorFromMalformedAttrs)).toBe(target);

		// Also verify explicit SyntaxError from doc.querySelectorAll on id/name/data-testid/data-qa falls through safely
		target.setAttribute("id", "throws-id");
		const origQsa = document.querySelectorAll.bind(document);
		(document as unknown as { querySelectorAll: (s: string) => never }).querySelectorAll = () => {
			throw new SyntaxError("invalid selector");
		};
		try {
			const fallbackWithTestId = buildUniqueSelector(target, document);
			expect(fallbackWithTestId).toBe("body > form > input:nth-of-type(2)");
			expect(origQsa(fallbackWithTestId)[0]).toBe(target);

			target.removeAttribute("data-testid");
			target.setAttribute("data-qa", "throws-qa");
			const fallbackWithQa = buildUniqueSelector(target, document);
			expect(fallbackWithQa).toBe("body > form > input:nth-of-type(2)");
			expect(origQsa(fallbackWithQa)[0]).toBe(target);
		} finally {
			document.querySelectorAll = origQsa;
		}
	});

	test("buildUniqueSelector disambiguates top-level sibling elements under document and shadow roots", () => {
		const { document } = createDoc(`<html><body><div id="host"></div></body></html>`);

		// ShadowRoot top-level siblings (parentElement === null, parentNode === shadowRoot)
		const host = document.getElementById("host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `<input type="text" /><input type="text" />`;
		const shadowInputs = shadow.querySelectorAll("input");
		const firstShadowInput = shadowInputs[0] as HTMLInputElement;
		const secondShadowInput = shadowInputs[1] as HTMLInputElement;

		expect(buildUniqueSelector(firstShadowInput, document)).toBe("#host >>> input:nth-of-type(1)");
		expect(buildUniqueSelector(secondShadowInput, document)).toBe("#host >>> input:nth-of-type(2)");
		expect(queryDeepSelector(document, buildUniqueSelector(secondShadowInput, document))).toBe(
			secondShadowInput,
		);

		// Document-root top-level siblings (parentElement === null, parentNode === mockDoc)
		const firstTop = document.createElement("input");
		const secondTop = document.createElement("input");
		const mockDoc = {
			nodeType: 9,
			documentElement: null,
			children: [firstTop, secondTop],
			querySelectorAll: () => [],
		} as unknown as Document;
		Object.defineProperty(firstTop, "parentNode", { value: mockDoc, configurable: true });
		Object.defineProperty(secondTop, "parentNode", { value: mockDoc, configurable: true });
		Object.defineProperty(firstTop, "getRootNode", { value: () => mockDoc, configurable: true });
		Object.defineProperty(secondTop, "getRootNode", { value: () => mockDoc, configurable: true });

		expect(buildUniqueSelector(firstTop, mockDoc)).toBe("input:nth-of-type(1)");
		expect(buildUniqueSelector(secondTop, mockDoc)).toBe("input:nth-of-type(2)");
	});

	test("buildDeepSelector uses SelectorUniquenessIndex for O(1) light-DOM and shadow host lookups without querying document", () => {
		const { document } = createDoc(`
			<html><body>
				<input id="unique-id" />
				<input name="unique-name" />
				<input data-testid="unique-tid" />
				<input data-qa="unique-qa" />
				<div id="shadow-host"></div>
			</body></html>
		`);

		const host = document.getElementById("shadow-host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `<input id="shadow-inner" />`;
		const shadowInput = shadow.querySelector("#shadow-inner") as HTMLInputElement;

		const docIndex: SelectorUniquenessIndex = {
			idCounts: new Map([
				["unique-id", 1],
				["shadow-host", 1],
			]),
			tagNameCounts: new Map([["input\0unique-name", 1]]),
			testIdCounts: new Map([["unique-tid", 1]]),
			qaCounts: new Map([["unique-qa", 1]]),
		};

		const idInput = document.getElementById("unique-id") as HTMLInputElement;
		const nameInput = document.querySelector('input[name="unique-name"]') as HTMLInputElement;
		const tidInput = document.querySelector('[data-testid="unique-tid"]') as HTMLInputElement;
		const qaInput = document.querySelector('[data-qa="unique-qa"]') as HTMLInputElement;

		const expectedId = buildUniqueSelector(idInput, document);
		const expectedName = buildUniqueSelector(nameInput, document);
		const expectedTid = buildUniqueSelector(tidInput, document);
		const expectedQa = buildUniqueSelector(qaInput, document);
		const expectedShadow = buildUniqueSelector(shadowInput, document);

		let docQueryCount = 0;
		const origDocQsa = document.querySelectorAll.bind(document);
		(
			document as unknown as { querySelectorAll: typeof document.querySelectorAll }
		).querySelectorAll = ((selector: string) => {
			docQueryCount += 1;
			return origDocQsa(selector);
		}) as typeof document.querySelectorAll;

		try {
			expect(buildDeepSelector(idInput, document, MAX_SHADOW_DOM_DEPTH, docIndex)).toBe(expectedId);
			expect(buildDeepSelector(nameInput, document, MAX_SHADOW_DOM_DEPTH, docIndex)).toBe(
				expectedName,
			);
			expect(buildDeepSelector(tidInput, document, MAX_SHADOW_DOM_DEPTH, docIndex)).toBe(
				expectedTid,
			);
			expect(buildDeepSelector(qaInput, document, MAX_SHADOW_DOM_DEPTH, docIndex)).toBe(expectedQa);
			expect(buildDeepSelector(shadowInput, document, MAX_SHADOW_DOM_DEPTH, docIndex)).toBe(
				expectedShadow,
			);
			expect(docQueryCount).toBe(0);
		} finally {
			document.querySelectorAll = origDocQsa;
		}
	});

	test("closestAcrossShadows walks across single-level and nested ShadowRoots and enforces maxDepth", () => {
		const { document } = createDoc(`
			<html><body>
				<fieldset id="outer-fs" class="light-wrapper">
					<div id="host-1"></div>
				</fieldset>
			</body></html>
		`);

		const host1 = document.getElementById("host-1") as HTMLElement;
		const shadow1 = host1.attachShadow({ mode: "open" });
		shadow1.innerHTML = `<div class="shadow1-wrapper"><div id="host-2"></div></div>`;

		const host2 = shadow1.querySelector("#host-2") as HTMLElement;
		const shadow2 = host2.attachShadow({ mode: "open" });
		shadow2.innerHTML = `<div class="shadow2-inner"><input id="leaf-input" type="text" /></div>`;

		const leafInput = shadow2.querySelector("#leaf-input") as HTMLInputElement;
		expect(closestAcrossShadows(leafInput, ".shadow2-inner")).toBe(
			shadow2.querySelector(".shadow2-inner"),
		);
		expect(closestAcrossShadows(leafInput, ".shadow1-wrapper")).toBe(
			shadow1.querySelector(".shadow1-wrapper"),
		);
		expect(closestAcrossShadows(leafInput, "fieldset#outer-fs")).toBe(
			document.getElementById("outer-fs"),
		);

		// Enforces maxDepth cap
		expect(closestAcrossShadows(leafInput, "fieldset#outer-fs", 1)).toBeNull();
		expect(closestAcrossShadows(leafInput, ".shadow1-wrapper", 1)).toBe(
			shadow1.querySelector(".shadow1-wrapper"),
		);
		expect(closestAcrossShadows(leafInput, ".shadow1-wrapper", 0)).toBeNull();

		// Handles null / invalid selectors safely
		expect(closestAcrossShadows(null, "fieldset")).toBeNull();
		expect(closestAcrossShadows(leafInput, "   ")).toBeNull();
		expect(closestAcrossShadows(leafInput, "[[invalid")).toBeNull();
	});

	test("findElementByIdInRoot and findLabelForInRoot walk intermediate ancestor ShadowRoots at depth >= 2", () => {
		const { document } = createDoc(`
			<html><body>
				<span id="light-ref">Light Ref</span>
				<label for="deep-control-light">Light Label</label>
				<div id="level-1-host"></div>
			</body></html>
		`);

		const host1 = document.getElementById("level-1-host") as HTMLElement;
		const shadow1 = host1.attachShadow({ mode: "open" });
		shadow1.innerHTML = `
			<span id="mid-ref">Level 1 Ref</span>
			<label for="deep-control-mid">Level 1 Label</label>
			<div id="level-2-host"></div>
		`;

		const host2 = shadow1.querySelector("#level-2-host") as HTMLElement;
		const shadow2 = host2.attachShadow({ mode: "open" });
		shadow2.innerHTML = `<div id="level-3-host"></div>`;

		const host3 = shadow2.querySelector("#level-3-host") as HTMLElement;
		const shadow3 = host3.attachShadow({ mode: "open" });
		shadow3.innerHTML = `
			<span id="local-ref">Level 3 Ref</span>
			<input id="deep-control-mid" type="text" />
			<input id="deep-control-light" type="text" />
		`;

		const deepInput = shadow3.querySelector("#deep-control-mid") as HTMLInputElement;
		expect(findElementByIdInRoot(deepInput, "local-ref", document)?.textContent).toBe(
			"Level 3 Ref",
		);
		expect(findElementByIdInRoot(deepInput, "mid-ref", document)?.textContent).toBe("Level 1 Ref");
		expect(findElementByIdInRoot(deepInput, "light-ref", document)?.textContent).toBe("Light Ref");

		expect(findLabelForInRoot(deepInput, "deep-control-mid", document)?.textContent).toBe(
			"Level 1 Label",
		);
		expect(findLabelForInRoot(deepInput, "deep-control-light", document)?.textContent).toBe(
			"Light Label",
		);
	});

	test("buildDeepSelector and queryDeepSelector anchor structural shadow paths without matching sibling branches", () => {
		const { document } = createDoc(`<html><body><div id="outer-host"></div></body></html>`);
		const outerHost = document.getElementById("outer-host") as HTMLElement;
		const outerShadow = outerHost.attachShadow({ mode: "open" });
		outerShadow.innerHTML = `
			<section>
				<span></span>
				<div><input type="text" /></div>
			</section>
			<div><input type="text" /></div>
			<article>
				<div class="branch-host"></div>
			</article>
			<div class="branch-host"></div>
		`;

		const siblingNestedInput = outerShadow.querySelector(
			"section > div > input",
		) as HTMLInputElement;
		const topLevelBranchInput = outerShadow.children[1]?.querySelector("input") as HTMLInputElement;

		const topLevelSelector = buildDeepSelector(topLevelBranchInput, document);
		expect(topLevelSelector).toContain(":host > ");
		expect(queryDeepSelector(document, topLevelSelector)).toBe(topLevelBranchInput);
		expect(queryDeepSelector(document, topLevelSelector)).not.toBe(siblingNestedInput);

		// Multi-level nested ShadowRoots with identical unlabelled branch structures
		const nestedHostA = outerShadow.querySelector("article > .branch-host") as HTMLElement;
		const nestedShadowA = nestedHostA.attachShadow({ mode: "open" });
		nestedShadowA.innerHTML = `<section><input type="text" /></section><input type="text" />`;

		const nestedHostB = outerShadow.children[3] as HTMLElement;
		const nestedShadowB = nestedHostB.attachShadow({ mode: "open" });
		nestedShadowB.innerHTML = `<section><input type="text" /></section><input type="text" />`;

		const deepTargetB = nestedShadowB.children[1] as HTMLInputElement;
		const deepSelectorB = buildDeepSelector(deepTargetB, document);
		expect(queryDeepSelector(document, deepSelectorB)).toBe(deepTargetB);
		expect(queryDeepSelector(document, deepSelectorB)).not.toBe(nestedShadowA.children[1]);
	});
});

describe("domUtils.escapeCssAttrValue", () => {
	test("escapes backslashes, double quotes, null bytes, and CSS newlines while preserving normal characters", () => {
		expect(escapeCssAttrValue("simple-name_1:foo.bar[0]")).toBe("simple-name_1:foo.bar[0]");
		expect(escapeCssAttrValue('a\\b"c')).toBe('a\\\\b\\"c');
		expect(escapeCssAttrValue('x\\"], label[data-inert=yes] /*')).toBe(
			'x\\\\\\"], label[data-inert=yes] /*',
		);
		expect(escapeCssAttrValue("trailing\\")).toBe("trailing\\\\");
		expect(escapeCssAttrValue("line1\nline2\rline3\fline4")).toBe(
			"line1\\a line2\\d line3\\c line4",
		);
		expect(escapeCssAttrValue("null\0byte")).toBe("null\ufffdbyte");
	});
});

describe("domUtils CSS attribute selector injection regression tests", () => {
	test("findLabelForInRoot does not break out of attribute literal on crafted ids and matches legitimate special-char ids", () => {
		const { document } = createDoc(`
			<html><body>
				<label data-inert="yes">Inert Label</label>
				<input id="probe" type="text" />
				<label id="trailing-label">Trailing Backslash Label</label>
				<input id="trailing-probe" type="text" />
				<label id="newline-label">Newline Label</label>
				<input id="newline-probe" type="text" />
				<label id="normal-label" for="form:user.name[0]">Normal Special Label</label>
				<input id="form:user.name[0]" type="text" />
			</body></html>
		`);

		const craftedId = 'x\\"], label[data-inert=yes] /*';
		const probe = document.getElementById("probe") as HTMLInputElement;
		probe.setAttribute("id", craftedId);
		expect(findLabelForInRoot(probe, craftedId, document)).toBeNull();

		const trailingId = "field\\";
		const trailingLabel = document.getElementById("trailing-label") as HTMLLabelElement;
		const trailingProbe = document.getElementById("trailing-probe") as HTMLInputElement;
		trailingLabel.setAttribute("for", trailingId);
		trailingProbe.setAttribute("id", trailingId);
		expect(findLabelForInRoot(trailingProbe, trailingId, document)).toBe(trailingLabel);

		const newlineId = "field\nline2";
		const newlineLabel = document.getElementById("newline-label") as HTMLLabelElement;
		const newlineProbe = document.getElementById("newline-probe") as HTMLInputElement;
		newlineLabel.setAttribute("for", newlineId);
		newlineProbe.setAttribute("id", newlineId);
		expect(findLabelForInRoot(newlineProbe, newlineId, document)).toBe(newlineLabel);

		const normalInput = document.getElementById("form:user.name[0]") as HTMLInputElement;
		expect(findLabelForInRoot(normalInput, "form:user.name[0]", document)).toBe(
			document.getElementById("normal-label"),
		);
	});

	test("buildDeepSelector + queryDeepSelector safely round-trip crafted name, data-testid, data-qa, trailing backslash, newlines, and >>>", () => {
		const { document } = createDoc(`
			<html><body>
				<form>
					<input data-inert="target" type="text" />
					<input type="text" />
					<input type="text" />
					<input type="text" />
					<input type="text" />
					<input type="text" />
					<input type="text" />
					<input type="text" />
				</form>
			</body></html>
		`);

		const inputs = Array.from(document.querySelectorAll("input"));
		const inertTarget = inputs[0] as HTMLInputElement;
		const nameProbe = inputs[1] as HTMLInputElement;
		const testIdProbe = inputs[2] as HTMLInputElement;
		const qaProbe = inputs[3] as HTMLInputElement;
		const trailingProbe = inputs[4] as HTMLInputElement;
		const newlineProbe = inputs[5] as HTMLInputElement;
		const shadowDelimNameProbe = inputs[6] as HTMLInputElement;
		const shadowDelimTestIdProbe = inputs[7] as HTMLInputElement;

		const craftedName = 'x\\"], input[data-inert=target] /*';
		const craftedTestId = 'y\\"], input[data-inert=target] /*';
		const craftedQa = 'z\\"], input[data-inert=target] /*';
		const trailingName = "trailing\\";
		const newlineName = "line1\nline2\rline3\f";
		const delimName = "step1 >>> step2";
		const delimTestId = "a>>>b";

		nameProbe.setAttribute("name", craftedName);
		testIdProbe.setAttribute("data-testid", craftedTestId);
		qaProbe.setAttribute("data-qa", craftedQa);
		trailingProbe.setAttribute("name", trailingName);
		newlineProbe.setAttribute("name", newlineName);
		shadowDelimNameProbe.setAttribute("name", delimName);
		shadowDelimTestIdProbe.setAttribute("data-testid", delimTestId);

		const docIndex: SelectorUniquenessIndex = {
			idCounts: new Map(),
			tagNameCounts: new Map([
				[`input\0${craftedName}`, 1],
				[`input\0${trailingName}`, 1],
				[`input\0${newlineName}`, 1],
				[`input\0${delimName}`, 1],
			]),
			testIdCounts: new Map([
				[craftedTestId, 1],
				[delimTestId, 1],
			]),
			qaCounts: new Map([[craftedQa, 1]]),
		};

		for (const indexArg of [undefined, docIndex]) {
			const nameSelector = buildDeepSelector(nameProbe, document, MAX_SHADOW_DOM_DEPTH, indexArg);
			const resolvedName = queryDeepSelector(document, nameSelector);
			expect(resolvedName).not.toBe(inertTarget);
			if (indexArg) {
				expect(nameSelector).toBe(`input[name="${escapeCssAttrValue(craftedName)}"]`);
			} else {
				expect(resolvedName).toBe(nameProbe);
			}

			const testIdSelector = buildDeepSelector(
				testIdProbe,
				document,
				MAX_SHADOW_DOM_DEPTH,
				indexArg,
			);
			const resolvedTestId = queryDeepSelector(document, testIdSelector);
			expect(resolvedTestId).not.toBe(inertTarget);
			if (indexArg) {
				expect(testIdSelector).toBe(`[data-testid="${escapeCssAttrValue(craftedTestId)}"]`);
			} else {
				expect(resolvedTestId).toBe(testIdProbe);
			}

			const qaSelector = buildDeepSelector(qaProbe, document, MAX_SHADOW_DOM_DEPTH, indexArg);
			const resolvedQa = queryDeepSelector(document, qaSelector);
			expect(resolvedQa).not.toBe(inertTarget);
			if (indexArg) {
				expect(qaSelector).toBe(`[data-qa="${escapeCssAttrValue(craftedQa)}"]`);
			} else {
				expect(resolvedQa).toBe(qaProbe);
			}

			const trailingSelector = buildDeepSelector(
				trailingProbe,
				document,
				MAX_SHADOW_DOM_DEPTH,
				indexArg,
			);
			expect(queryDeepSelector(document, trailingSelector)).toBe(trailingProbe);

			const newlineSelector = buildDeepSelector(
				newlineProbe,
				document,
				MAX_SHADOW_DOM_DEPTH,
				indexArg,
			);
			expect(queryDeepSelector(document, newlineSelector)).toBe(newlineProbe);

			const delimNameSelector = buildDeepSelector(
				shadowDelimNameProbe,
				document,
				MAX_SHADOW_DOM_DEPTH,
				indexArg,
			);
			expect(delimNameSelector).not.toContain(">>>");
			expect(delimNameSelector).toContain(":nth-of-type(");
			expect(queryDeepSelector(document, delimNameSelector)).toBe(shadowDelimNameProbe);

			const delimTestIdSelector = buildDeepSelector(
				shadowDelimTestIdProbe,
				document,
				MAX_SHADOW_DOM_DEPTH,
				indexArg,
			);
			expect(delimTestIdSelector).not.toContain(">>>");
			expect(delimTestIdSelector).toContain(":nth-of-type(");
			expect(queryDeepSelector(document, delimTestIdSelector)).toBe(shadowDelimTestIdProbe);
		}
	});
});

describe("domUtils.collectAncestorShadowRoots", () => {
	test("returns an empty array for light-DOM elements", () => {
		const { document } = createDoc("<html><body><input id='light' /></body></html>");
		const input = document.getElementById("light") as Element;
		expect(collectAncestorShadowRoots(input)).toEqual([]);
	});

	test("collects nested ancestor shadow roots from innermost to outermost and honors maxDepth", () => {
		const { document } = createDoc("<html><body><div id='host-0'></div></body></html>");
		let currentHost = document.getElementById("host-0") as HTMLElement;
		const shadows: ShadowRoot[] = [];

		for (let i = 0; i < MAX_SHADOW_DOM_DEPTH + 2; i += 1) {
			const shadow = currentHost.attachShadow({ mode: "open" });
			shadows.push(shadow);
			const next = document.createElement("div");
			next.id = `host-${i + 1}`;
			shadow.appendChild(next);
			currentHost = next;
		}

		// Default maxDepth caps at MAX_SHADOW_DOM_DEPTH, starting from innermost shadow
		const defaultCollected = collectAncestorShadowRoots(currentHost);
		expect(defaultCollected).toHaveLength(MAX_SHADOW_DOM_DEPTH);
		expect(defaultCollected).toEqual(shadows.slice(-MAX_SHADOW_DOM_DEPTH).reverse());

		// Explicit maxDepth caps traversal earlier
		const limited = collectAncestorShadowRoots(currentHost, 2);
		expect(limited).toHaveLength(2);
		expect(limited).toEqual(shadows.slice(-2).reverse());

		// maxDepth = 0 collects nothing
		expect(collectAncestorShadowRoots(currentHost, 0)).toEqual([]);
	});

	test("terminates cleanly when a cyclic shadow root chain is encountered", () => {
		const hostA = { getRootNode: () => shadowB } as unknown as Element;
		const hostB = { getRootNode: () => shadowA } as unknown as Element;
		const shadowA = { nodeType: 11, host: hostA } as unknown as ShadowRoot;
		const shadowB = { nodeType: 11, host: hostB } as unknown as ShadowRoot;
		const target = { getRootNode: () => shadowA } as unknown as Element;

		const roots = collectAncestorShadowRoots(target, 10);
		expect(roots).toEqual([shadowA, shadowB]);
	});
});

describe("domUtils.observeShadowRoot & observeShadowRoots", () => {
	test("registers new shadow roots once, forwards options, and deduplicates subsequent calls", () => {
		const { document } = createDoc(
			"<html><body><div id='h1'></div><div id='h2'></div></body></html>",
		);
		const s1 = (document.getElementById("h1") as HTMLElement).attachShadow({ mode: "open" });
		const s2 = (document.getElementById("h2") as HTMLElement).attachShadow({ mode: "open" });

		const calls: Array<{ target: Node; options?: MutationObserverInit }> = [];
		const observer = {
			observe(target: Node, options?: MutationObserverInit) {
				calls.push({ target, options });
			},
		} as unknown as MutationObserver;
		const observedRoots = new WeakSet<Node>();
		const options: MutationObserverInit = { childList: true, subtree: true };

		expect(observeShadowRoot(observer, s1, observedRoots, options)).toBe(true);
		expect(observedRoots.has(s1)).toBe(true);
		expect(calls).toEqual([{ target: s1, options }]);

		// Duplicate registration is a no-op returning false
		expect(observeShadowRoot(observer, s1, observedRoots, options)).toBe(false);
		expect(calls).toHaveLength(1);

		// Batch registration skips already-tracked s1 and registers s2
		expect(observeShadowRoots(observer, [s1, s2], observedRoots, options)).toBe(true);
		expect(observedRoots.has(s2)).toBe(true);
		expect(calls).toEqual([
			{ target: s1, options },
			{ target: s2, options },
		]);

		// Batch with only already-tracked roots or empty list returns false
		expect(observeShadowRoots(observer, [s1, s2], observedRoots, options)).toBe(false);
		expect(observeShadowRoots(observer, [], observedRoots, options)).toBe(false);
		expect(calls).toHaveLength(2);
	});

	test("suppresses observer.observe errors, records root before observing, and still returns true", () => {
		const { document } = createDoc(
			"<html><body><div id='h1'></div><div id='h2'></div></body></html>",
		);
		const failingShadow = (document.getElementById("h1") as HTMLElement).attachShadow({
			mode: "open",
		});
		const healthyShadow = (document.getElementById("h2") as HTMLElement).attachShadow({
			mode: "open",
		});

		const observedRoots = new WeakSet<Node>();
		const attempted: Node[] = [];
		let trackedBeforeObserve = false;

		const observer = {
			observe(target: Node) {
				attempted.push(target);
				if (target === failingShadow) {
					trackedBeforeObserve = observedRoots.has(failingShadow);
					throw new Error("Unobservable shadow root");
				}
			},
		} as unknown as MutationObserver;
		const options: MutationObserverInit = { childList: true, subtree: true };

		expect(observeShadowRoot(observer, failingShadow, observedRoots, options)).toBe(true);
		expect(trackedBeforeObserve).toBe(true);
		expect(observedRoots.has(failingShadow)).toBe(true);

		// Calling again does not retry the failed root and returns false
		expect(observeShadowRoot(observer, failingShadow, observedRoots, options)).toBe(false);
		expect(attempted).toEqual([failingShadow]);

		// Batch continues observing subsequent roots even if an earlier one throws
		const freshRoots = new WeakSet<Node>();
		const batchAttempted: Node[] = [];
		const batchObserver = {
			observe(target: Node) {
				batchAttempted.push(target);
				if (target === failingShadow) {
					throw new Error("Unobservable shadow root");
				}
			},
		} as unknown as MutationObserver;

		expect(
			observeShadowRoots(batchObserver, [failingShadow, healthyShadow], freshRoots, options),
		).toBe(true);
		expect(batchAttempted).toEqual([failingShadow, healthyShadow]);
		expect(freshRoots.has(failingShadow)).toBe(true);
		expect(freshRoots.has(healthyShadow)).toBe(true);
	});
});

describe("domUtils per-scan ElementVisibilityCache", () => {
	test("returns identical results to uncached isElementVisible across CSS display/visibility, aria-hidden, disabled fieldset, hidden file wrappers, and open Shadow DOM hosts", () => {
		const { document } = createDoc(`
			<html>
				<head>
					<style>
						.css-none { display: none; }
						.css-hidden { visibility: hidden; }
					</style>
				</head>
				<body>
					<form id="app-form">
						<input id="visible-input" type="text" />
						<div class="css-none"><input id="display-none-child" type="text" /></div>
						<div class="css-hidden"><input id="vis-hidden-child" type="text" /></div>
						<div aria-hidden="true"><input id="aria-hidden-child" type="text" /></div>
						<fieldset disabled><input id="disabled-fs-child" type="text" /></fieldset>
						<div class="upload-dropzone">
							<button type="button">Upload Resume</button>
							<div class="css-none">
								<input id="wrapped-file" type="file" />
							</div>
						</div>
						<div id="shadow-visible-host"></div>
						<div id="shadow-hidden-host" class="css-none"></div>
					</form>
				</body>
			</html>
		`);

		const visibleHost = document.getElementById("shadow-visible-host") as HTMLElement;
		const visibleShadow = visibleHost.attachShadow({ mode: "open" });
		visibleShadow.innerHTML = `<input id="shadow-visible-input" type="text" />`;
		const shadowVisibleInput = visibleShadow.querySelector("#shadow-visible-input") as Element;

		const hiddenHost = document.getElementById("shadow-hidden-host") as HTMLElement;
		const hiddenShadow = hiddenHost.attachShadow({ mode: "open" });
		hiddenShadow.innerHTML = `<input id="shadow-hidden-input" type="text" />`;
		const shadowHiddenInput = hiddenShadow.querySelector("#shadow-hidden-input") as Element;

		const targets: Element[] = [
			document.getElementById("visible-input") as Element,
			document.getElementById("display-none-child") as Element,
			document.getElementById("vis-hidden-child") as Element,
			document.getElementById("aria-hidden-child") as Element,
			document.getElementById("disabled-fs-child") as Element,
			document.getElementById("wrapped-file") as Element,
			shadowVisibleInput,
			shadowHiddenInput,
		];

		const optionVariants = [
			{},
			{ checkAriaHidden: false },
			{ checkAncestorVisibility: false },
			{ checkDisabledFieldset: true },
			{ checkAncestors: false },
			{
				checkSelf: false,
				checkAncestorVisibility: false,
				checkDisabledFieldset: true,
				allowHiddenFileWrapper: true,
			},
		];

		const scanContext = createDeepDomScanContext(document);
		expect(scanContext.visibilityCache).toBeDefined();
		const cache = scanContext.visibilityCache;

		for (const target of targets) {
			for (const opts of optionVariants) {
				const uncached = isElementVisible(target, opts);
				const cachedFirst = isElementVisible(target, { ...opts, visibilityCache: cache });
				const cachedSecond = isElementVisible(target, { ...opts, visibilityCache: cache });
				expect(cachedFirst).toBe(uncached);
				expect(cachedSecond).toBe(uncached);
			}
		}
	});

	test("memoizes ancestor style walks to O(F + D) while uncached calls still read live DOM mutations", () => {
		const { window, document } = createDoc(`
			<html>
				<head><style>body { color: black; }</style></head>
				<body>
					<div id="d1"><div id="d2"><div id="d3"><div id="d4"><div id="d5">
						<form id="deep-form">
							${Array.from({ length: 20 }, (_, i) => `<input id="f-${i}" type="text" />`).join("")}
						</form>
					</div></div></div></div></div>
				</body>
			</html>
		`);

		const inputs = Array.from(document.querySelectorAll("#deep-form input"));
		let styleCalls = 0;
		const origGetComputedStyle = window.getComputedStyle.bind(window);
		window.getComputedStyle = ((el: Element) => {
			styleCalls += 1;
			return origGetComputedStyle(el as unknown as Parameters<typeof origGetComputedStyle>[0]);
		}) as unknown as typeof window.getComputedStyle;

		// With per-scan cache: 20 inputs + 8 shared ancestors (form, d5..d1, body, html) = 28 calls (O(F + D))
		// Without caching: 20 * 9 = 180 calls (O(F * D))
		const cache = createElementVisibilityCache();
		for (const input of inputs) {
			expect(isElementVisible(input, { visibilityCache: cache })).toBe(true);
		}
		expect(styleCalls).toBe(28);

		// Calling again with the same cache performs zero additional getComputedStyle calls
		for (const input of inputs) {
			expect(isElementVisible(input, { visibilityCache: cache })).toBe(true);
		}
		expect(styleCalls).toBe(28);

		// Mutating DOM after the scan is immediately observed by uncached calls (live DOM)
		const d3 = document.getElementById("d3") as HTMLElement;
		d3.style.display = "none";
		expect(isElementVisible(inputs[0] as Element)).toBe(false);
		// A fresh scan cache also observes the mutation
		expect(
			isElementVisible(inputs[0] as Element, { visibilityCache: createElementVisibilityCache() }),
		).toBe(false);
	});
});
