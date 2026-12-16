import { describe, expect, test } from "bun:test";
import { Window as HappyWindow } from "happy-dom";
import { getWindow, isElementVisible } from "../../src/core/engine/domUtils";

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
