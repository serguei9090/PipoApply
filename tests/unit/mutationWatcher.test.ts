import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	collectOpenShadowRoots,
	queryDeepSelectorAll,
	querySelectorAllInRoots,
} from "../../src/core/engine/domUtils";
import {
	type StepChangeEvent,
	computeFormStepSignature,
	createMutationWatcher,
} from "../../src/core/engine/mutationWatcher";

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildLargeDomWithShadows(elementCount: number, shadowCount: number) {
	const win = new Window({
		url: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Engineer/apply",
	});
	const doc = win.document as unknown as Document;

	const container = doc.createElement("div");
	container.id = "app-root";
	for (let i = 0; i < elementCount; i += 1) {
		const row = doc.createElement("div");
		row.className = "row";
		container.appendChild(row);
	}

	const shadows: ShadowRoot[] = [];
	for (let i = 0; i < shadowCount; i += 1) {
		const host = doc.createElement("div");
		host.id = `shadow-host-${i}`;
		const shadow = host.attachShadow({ mode: "open" });
		const input = doc.createElement("input");
		input.id = `shadow-input-${i}`;
		input.setAttribute("type", "text");
		shadow.appendChild(input);
		container.appendChild(host);
		shadows.push(shadow);
	}

	const target = doc.createElement("div");
	target.id = "mut-target";
	target.textContent = "initial";
	container.appendChild(target);
	doc.body.appendChild(container);

	return { win, doc, container, target, shadows };
}

function instrumentShadowRootReads(win: Window): {
	getCount: () => number;
	reset: () => void;
	restore: () => void;
} {
	const proto = win.Element.prototype as unknown as Record<string, unknown>;
	const originalDesc = Object.getOwnPropertyDescriptor(proto, "shadowRoot");
	let count = 0;

	if (originalDesc?.get) {
		const origGet = originalDesc.get;
		Object.defineProperty(proto, "shadowRoot", {
			configurable: true,
			enumerable: originalDesc.enumerable,
			get() {
				count += 1;
				return origGet.call(this);
			},
		});
	}

	return {
		getCount: () => count,
		reset: () => {
			count = 0;
		},
		restore: () => {
			if (originalDesc) {
				Object.defineProperty(proto, "shadowRoot", originalDesc);
			}
		},
	};
}

describe("mutationWatcher shadowRoot performance & incremental observation", () => {
	test("performs zero shadowRoot reads during 100 attribute and characterData mutations on a 5,000-element DOM", async () => {
		const { win, doc, target } = buildLargeDomWithShadows(4990, 3);
		const counter = instrumentShadowRootReads(win);

		try {
			const watcher = createMutationWatcher(doc.body, () => {}, 250);
			counter.reset();

			for (let i = 0; i < 50; i += 1) {
				target.setAttribute("class", `hover-${i}`);
				await Promise.resolve();
			}
			const textNode = target.firstChild;
			for (let i = 0; i < 50; i += 1) {
				if (textNode) {
					textNode.nodeValue = `typed-${i}`;
				}
				await Promise.resolve();
			}

			expect(counter.getCount()).toBe(0);
			watcher.disconnect();
		} finally {
			counter.restore();
		}
	});

	test("computeFormStepSignature performs at most 1 full-DOM shadowRoot walk even with no visible step header", () => {
		const { win, doc } = buildLargeDomWithShadows(500, 3);
		const counter = instrumentShadowRootReads(win);

		try {
			counter.reset();
			const snapshot = computeFormStepSignature(doc.body);

			expect(snapshot.stepHeader).toBe("");
			expect(snapshot.fieldCount).toBe(3);
			// Single full-DOM walk: ~508 elements (500 rows + container + 3 hosts + 3 shadow inputs + target).
			// Unoptimized code runs 8 walks (~4,064 reads).
			expect(counter.getCount()).toBeGreaterThan(500);
			expect(counter.getCount()).toBeLessThan(600);
		} finally {
			counter.restore();
		}
	});

	test("performs zero DOM walks while isPaused() is true and attaches deferred shadow roots on flushPending()", async () => {
		const { win, doc, container } = buildLargeDomWithShadows(300, 1);
		const counter = instrumentShadowRootReads(win);
		let isPaused = true;
		const events: StepChangeEvent[] = [];

		try {
			const watcher = createMutationWatcher(doc.body, (ev) => events.push(ev), 20, {
				isPaused: () => isPaused,
			});
			counter.reset();

			// Fire both attribute and childList (with open shadow root) mutations while paused
			container.setAttribute("class", "filling");
			const deferredHost = doc.createElement("div");
			deferredHost.id = "deferred-host";
			const deferredShadow = deferredHost.attachShadow({ mode: "open" });
			const deferredInput = doc.createElement("input");
			deferredInput.id = "deferred-input";
			deferredInput.setAttribute("type", "text");
			deferredShadow.appendChild(deferredInput);
			container.appendChild(deferredHost);

			await wait(50);
			expect(counter.getCount()).toBe(0);
			expect(events).toHaveLength(0);

			// Unpause and flush: should run exactly 1 signature walk and attach deferredShadow
			isPaused = false;
			watcher.flushPending();
			expect(events).toHaveLength(1);
			expect(events[0]?.currentSignature).toContain("id:deferred-input");
			// Single full-DOM walk (~307 elements), not 2x or 8x
			expect(counter.getCount()).toBeLessThan(400);

			// Subsequent mutation inside the deferred shadow root is now observed
			const nextInput = doc.createElement("input");
			nextInput.id = "deferred-next";
			nextInput.setAttribute("type", "email");
			deferredShadow.appendChild(nextInput);

			await wait(50);
			expect(events).toHaveLength(2);
			expect(events[1]?.currentSignature).toContain("id:deferred-next");

			watcher.disconnect();
		} finally {
			counter.restore();
		}
	});

	test("incrementally attaches observer to newly appended shadow host without scanning unrelated DOM", async () => {
		const { win, doc, container } = buildLargeDomWithShadows(500, 1);
		const counter = instrumentShadowRootReads(win);
		const events: StepChangeEvent[] = [];

		try {
			const watcher = createMutationWatcher(doc.body, (ev) => events.push(ev), 40);
			counter.reset();

			// Append a new host with an open shadow root (and nested open shadow root)
			const newHost = doc.createElement("div");
			newHost.id = "dynamic-host";
			const outerShadow = newHost.attachShadow({ mode: "open" });
			const innerHost = doc.createElement("div");
			innerHost.id = "nested-host";
			const innerShadow = innerHost.attachShadow({ mode: "open" });
			const initialInput = doc.createElement("input");
			initialInput.id = "nested-input-1";
			initialInput.setAttribute("type", "text");
			innerShadow.appendChild(initialInput);
			outerShadow.appendChild(innerHost);

			container.appendChild(newHost);
			await Promise.resolve();

			// Observer callback should only inspect the added subtree, not the 500 unrelated elements
			expect(counter.getCount()).toBeLessThan(20);

			await wait(70);
			expect(events).toHaveLength(1);
			expect(events[0]?.currentSignature).toContain("id:nested-input-1");

			// Mutate inside the newly attached nested shadow root
			const extraInput = doc.createElement("input");
			extraInput.id = "nested-input-2";
			extraInput.setAttribute("type", "text");
			innerShadow.appendChild(extraInput);

			await wait(70);
			expect(events).toHaveLength(2);
			expect(events[1]?.currentSignature).toContain("id:nested-input-2");

			watcher.disconnect();
		} finally {
			counter.restore();
		}
	});

	test("syncs late attachShadow calls on already-mounted hosts during debounced evaluate()", async () => {
		const { doc, container } = buildLargeDomWithShadows(20, 0);
		const events: StepChangeEvent[] = [];

		const lateHost = doc.createElement("div");
		lateHost.id = "late-host";
		container.appendChild(lateHost);

		const watcher = createMutationWatcher(doc.body, (ev) => events.push(ev), 20);

		// Attach shadow root after watcher initialization and trigger a debounced evaluate
		const lateShadow = lateHost.attachShadow({ mode: "open" });
		const firstInput = doc.createElement("input");
		firstInput.id = "late-input-1";
		firstInput.setAttribute("type", "text");
		lateShadow.appendChild(firstInput);
		container.setAttribute("class", "step-updated");

		await wait(50);
		expect(events).toHaveLength(1);
		expect(events[0]?.currentSignature).toContain("id:late-input-1");

		// Subsequent mutation inside lateShadow should now be observed automatically
		const secondInput = doc.createElement("input");
		secondInput.id = "late-input-2";
		secondInput.setAttribute("type", "text");
		lateShadow.appendChild(secondInput);

		await wait(50);
		expect(events).toHaveLength(2);
		expect(events[1]?.currentSignature).toContain("id:late-input-2");

		watcher.disconnect();
	});

	test("querySelectorAllInRoots matches queryDeepSelectorAll without additional shadowRoot reads", () => {
		const { win, doc } = buildLargeDomWithShadows(100, 3);
		const counter = instrumentShadowRootReads(win);

		try {
			const roots: ParentNode[] = [doc.body, ...collectOpenShadowRoots(doc.body)];
			counter.reset();

			const fromPreCollected = querySelectorAllInRoots<HTMLInputElement>(roots, "input");
			expect(counter.getCount()).toBe(0);

			const fromDeep = queryDeepSelectorAll<HTMLInputElement>(doc.body, "input");
			expect(fromPreCollected.map((el) => el.id)).toEqual(fromDeep.map((el) => el.id));
			expect(fromPreCollected).toHaveLength(3);
		} finally {
			counter.restore();
		}
	});

	test("produces distinct signatures for two unlabeled wizard steps with identical input counts", () => {
		// 1. Disambiguation via associated label text and placeholder
		const win1 = new Window({ url: "https://example.com/apply" });
		const doc1 = win1.document as unknown as Document;
		doc1.body.innerHTML = `
			<div id="wizard">
				<section id="step-1">
					<label>First Name <input type="text" /></label>
					<input type="text" placeholder="Email Address" />
				</section>
				<section id="step-2" hidden>
					<label>Company Name <input type="text" /></label>
					<input type="text" placeholder="Job Title" />
				</section>
			</div>
		`;
		const wizard1 = doc1.getElementById("wizard") as Element;
		const sig1 = computeFormStepSignature(wizard1);
		expect(sig1.fieldCount).toBe(2);
		expect(sig1.signature).toContain("label:first name");
		expect(sig1.signature).toContain("ph:email address");

		(doc1.getElementById("step-1") as HTMLElement).setAttribute("hidden", "");
		(doc1.getElementById("step-2") as HTMLElement).removeAttribute("hidden");
		const sig2 = computeFormStepSignature(wizard1);
		expect(sig2.fieldCount).toBe(2);
		expect(sig2.signature).toContain("label:company name");
		expect(sig2.signature).toContain("ph:job title");
		expect(sig2.signature).not.toBe(sig1.signature);

		// 2. Disambiguation via DOM index within parent form when completely unlabeled with no placeholder
		const win2 = new Window({ url: "https://example.com/apply" });
		const doc2 = win2.document as unknown as Document;
		doc2.body.innerHTML = `
			<form id="wizard-form">
				<section id="bare-step-1">
					<input type="text" />
					<input type="text" />
				</section>
				<section id="bare-step-2" hidden>
					<input type="text" />
					<input type="text" />
				</section>
			</form>
		`;
		const form2 = doc2.getElementById("wizard-form") as Element;
		const bareSig1 = computeFormStepSignature(form2);
		expect(bareSig1.fieldCount).toBe(2);
		expect(bareSig1.signature).toContain("input:text@0");
		expect(bareSig1.signature).toContain("input:text@1");

		(doc2.getElementById("bare-step-1") as HTMLElement).setAttribute("hidden", "");
		(doc2.getElementById("bare-step-2") as HTMLElement).removeAttribute("hidden");
		const bareSig2 = computeFormStepSignature(form2);
		expect(bareSig2.fieldCount).toBe(2);
		expect(bareSig2.signature).toContain("input:text@2");
		expect(bareSig2.signature).toContain("input:text@3");
		expect(bareSig2.signature).not.toBe(bareSig1.signature);
	});

	test("detects step changes when an already-mounted host calls attachShadow later without light-DOM mutations", async () => {
		const { win, doc, container } = buildLargeDomWithShadows(10, 0);
		const origAttachShadow = win.Element.prototype.attachShadow;
		const events: StepChangeEvent[] = [];

		const lazyHost = doc.createElement("div");
		lazyHost.id = "lazy-step-host";
		container.appendChild(lazyHost);

		const watcher = createMutationWatcher(doc.body, (ev) => events.push(ev), 20);

		// Verify Element.prototype.attachShadow was not monkey-patched
		expect(win.Element.prototype.attachShadow).toBe(origAttachShadow);

		// Call attachShadow after insertion with NO light-DOM mutation
		const lateShadow = lazyHost.attachShadow({ mode: "open" });
		lateShadow.innerHTML = `
			<h2>Step 2: Experience</h2>
			<input id="lazy-company" name="company" type="text" />
		`;

		await wait(140);
		expect(events.length).toBeGreaterThanOrEqual(1);
		expect(events[0]?.currentSignature).toContain("name:company");
		expect(events[0]?.currentSignature.startsWith("step 2: experience|")).toBe(true);

		// Subsequent mutation inside the late-attached shadow root is now observed directly
		const extra = doc.createElement("input");
		extra.id = "lazy-title";
		extra.name = "title";
		lateShadow.appendChild(extra);

		await wait(80);
		expect(events.length).toBeGreaterThanOrEqual(2);
		expect(events[events.length - 1]?.currentSignature).toContain("name:title");

		watcher.disconnect();
	});

	test("detects step changes when an unupgraded custom element upgrades and calls attachShadow", async () => {
		const { win, doc, container } = buildLargeDomWithShadows(5, 0);
		const events: StepChangeEvent[] = [];

		const customHost = doc.createElement("pipo-lazy-wizard-step");
		container.appendChild(customHost);

		const watcher = createMutationWatcher(doc.body, (ev) => events.push(ev), 20);

		class PipoLazyWizardStep extends win.HTMLElement {
			connectedCallback() {
				if (!this.shadowRoot) {
					const shadow = this.attachShadow({ mode: "open" });
					shadow.innerHTML = `
						<h2>Upgraded Step</h2>
						<input id="upgraded-field" name="upgradedField" type="text" />
					`;
				}
			}
		}

		win.customElements.define("pipo-lazy-wizard-step", PipoLazyWizardStep);

		await wait(140);
		expect(events.length).toBeGreaterThanOrEqual(1);
		expect(events[0]?.currentSignature).toContain("name:upgradedField");
		expect(events[0]?.currentSignature.startsWith("upgraded step|")).toBe(true);

		watcher.disconnect();
	});

	test("does not schedule idle reconcile timers after non-structural class, style, or characterData mutations", async () => {
		const { doc, target } = buildLargeDomWithShadows(30, 0);
		const origSetTimeout = globalThis.setTimeout;
		const origClearTimeout = globalThis.clearTimeout;
		const timers: Array<{ id: number; fn: () => void; delay: number; cancelled: boolean }> = [];
		let nextId = 1;

		globalThis.setTimeout = ((fn: () => void, delay = 0) => {
			const entry = { id: nextId++, fn, delay, cancelled: false };
			timers.push(entry);
			return entry.id as unknown as ReturnType<typeof setTimeout>;
		}) as typeof setTimeout;
		globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
			const found = timers.find((t) => t.id === (id as unknown as number));
			if (found) found.cancelled = true;
		}) as typeof clearTimeout;

		const drainTimers = () => {
			const executedDelays: number[] = [];
			while (executedDelays.length < 20) {
				const next = timers.find((t) => !t.cancelled);
				if (!next) break;
				next.cancelled = true;
				executedDelays.push(next.delay);
				next.fn();
			}
			return executedDelays;
		};

		try {
			const watcher = createMutationWatcher(doc.body, () => {}, 250);
			const mountDelays = drainTimers();
			expect(mountDelays).toEqual([250, 500]);

			// 1. class attribute mutation -> 1 debounced evaluate, 0 idle reconcile timers
			timers.length = 0;
			target.setAttribute("class", "hover-state");
			await Promise.resolve();
			expect(drainTimers()).toEqual([250]);

			// 2. style attribute mutation -> 1 debounced evaluate, 0 idle reconcile timers
			timers.length = 0;
			target.setAttribute("style", "opacity: 0.9");
			await Promise.resolve();
			expect(drainTimers()).toEqual([250]);

			// 3. characterData mutation -> 1 debounced evaluate, 0 idle reconcile timers
			timers.length = 0;
			if (target.firstChild) {
				target.firstChild.nodeValue = "updated text";
			}
			await Promise.resolve();
			expect(drainTimers()).toEqual([250]);

			watcher.disconnect();
		} finally {
			globalThis.setTimeout = origSetTimeout;
			globalThis.clearTimeout = origClearTimeout;
		}
	});

	test("mount idle reconcile probes execute zero getComputedStyle calls when no new shadow root appears", () => {
		const { doc, container } = buildLargeDomWithShadows(40, 0);
		const style = doc.createElement("style");
		style.textContent = ".hidden { display: none; }";
		doc.head.appendChild(style);
		const input = doc.createElement("input");
		input.id = "styled-field";
		input.setAttribute("type", "text");
		container.appendChild(input);

		const view = doc.defaultView;
		if (!view) throw new Error("Expected doc.defaultView");
		const origGetComputedStyle = view.getComputedStyle.bind(view);
		let styleCalls = 0;
		view.getComputedStyle = ((el: Element, pseudo?: string | null) => {
			styleCalls += 1;
			return origGetComputedStyle(el as never, pseudo as never);
		}) as typeof view.getComputedStyle;

		const origSetTimeout = globalThis.setTimeout;
		const origClearTimeout = globalThis.clearTimeout;
		const timers: Array<{ id: number; fn: () => void; delay: number; cancelled: boolean }> = [];
		let nextId = 1;
		globalThis.setTimeout = ((fn: () => void, delay = 0) => {
			const entry = { id: nextId++, fn, delay, cancelled: false };
			timers.push(entry);
			return entry.id as unknown as ReturnType<typeof setTimeout>;
		}) as typeof setTimeout;
		globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
			const found = timers.find((t) => t.id === (id as unknown as number));
			if (found) found.cancelled = true;
		}) as typeof clearTimeout;

		try {
			const watcher = createMutationWatcher(doc.body, () => {}, 250);
			// Reset after initial mount snapshot
			styleCalls = 0;

			let executed = 0;
			while (executed < 20) {
				const next = timers.find((t) => !t.cancelled);
				if (!next) break;
				next.cancelled = true;
				executed += 1;
				next.fn();
			}

			expect(executed).toBe(2);
			expect(styleCalls).toBe(0);
			watcher.disconnect();
		} finally {
			view.getComputedStyle = origGetComputedStyle;
			globalThis.setTimeout = origSetTimeout;
			globalThis.clearTimeout = origClearTimeout;
		}
	});

	test("observeAddedElement visits an appended shadow host with 100 shadow nodes and 100 light nodes at most once", async () => {
		const { win, doc, container } = buildLargeDomWithShadows(20, 0);
		const counter = instrumentShadowRootReads(win);

		try {
			const watcher = createMutationWatcher(doc.body, () => {}, 250);
			const host = doc.createElement("div");
			host.id = "bulk-shadow-host";
			const shadow = host.attachShadow({ mode: "open" });
			for (let i = 0; i < 100; i += 1) {
				shadow.appendChild(doc.createElement("span"));
				host.appendChild(doc.createElement("span"));
			}

			counter.reset();
			container.appendChild(host);
			await Promise.resolve();

			// 1 host + 100 shadow descendants + 100 light descendants = 201 reads (down from 302)
			expect(counter.getCount()).toBeLessThanOrEqual(201);

			watcher.disconnect();
		} finally {
			counter.restore();
		}
	});

	test("flushPending evaluates synchronously without scheduling follow-up idle reconcile timers", () => {
		const { doc } = buildLargeDomWithShadows(20, 0);
		const origSetTimeout = globalThis.setTimeout;
		const origClearTimeout = globalThis.clearTimeout;
		const timers: Array<{ id: number; fn: () => void; delay: number; cancelled: boolean }> = [];
		let nextId = 1;

		globalThis.setTimeout = ((fn: () => void, delay = 0) => {
			const entry = { id: nextId++, fn, delay, cancelled: false };
			timers.push(entry);
			return entry.id as unknown as ReturnType<typeof setTimeout>;
		}) as typeof setTimeout;
		globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
			const found = timers.find((t) => t.id === (id as unknown as number));
			if (found) found.cancelled = true;
		}) as typeof clearTimeout;

		try {
			const watcher = createMutationWatcher(doc.body, () => {}, 250);
			// Drain initial mount bootstrap timers
			while (true) {
				const next = timers.find((t) => !t.cancelled);
				if (!next) break;
				next.cancelled = true;
				next.fn();
			}

			timers.length = 0;
			watcher.flushPending();

			const pendingAfterFlush = timers.filter((t) => !t.cancelled);
			expect(pendingAfterFlush).toHaveLength(0);

			watcher.disconnect();
		} finally {
			globalThis.setTimeout = origSetTimeout;
			globalThis.clearTimeout = origClearTimeout;
		}
	});

	test("post-mount childList adding a hyphenated custom element re-arms bounded shadow-only probes", async () => {
		const { doc, container } = buildLargeDomWithShadows(10, 0);
		const events: StepChangeEvent[] = [];
		const origSetTimeout = globalThis.setTimeout;
		const origClearTimeout = globalThis.clearTimeout;
		const timers: Array<{ id: number; fn: () => void; delay: number; cancelled: boolean }> = [];
		let nextId = 1;

		globalThis.setTimeout = ((fn: () => void, delay = 0) => {
			const entry = { id: nextId++, fn, delay, cancelled: false };
			timers.push(entry);
			return entry.id as unknown as ReturnType<typeof setTimeout>;
		}) as typeof setTimeout;
		globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
			const found = timers.find((t) => t.id === (id as unknown as number));
			if (found) found.cancelled = true;
		}) as typeof clearTimeout;

		const runNextTimer = (): number | null => {
			const next = timers.find((t) => !t.cancelled);
			if (!next) return null;
			next.cancelled = true;
			next.fn();
			return next.delay;
		};

		try {
			const watcher = createMutationWatcher(doc.body, (ev) => events.push(ev), 250);
			// Exhaust initial mount probes
			while (runNextTimer() !== null) {}

			// Append a hyphenated custom element after mount
			timers.length = 0;
			const customEl = doc.createElement("pipo-dynamic-step");
			container.appendChild(customEl);
			await Promise.resolve();

			// Run debounced evaluate(); this should re-arm a bounded shadow-only probe
			expect(runNextTimer()).toBe(250);
			expect(timers.filter((t) => !t.cancelled)).toHaveLength(1);

			// Attach shadow root right before the re-armed probe executes
			const shadow = customEl.attachShadow({ mode: "open" });
			shadow.innerHTML = `
				<h2>Dynamic Shadow Step</h2>
				<input id="dyn-field" name="dynField" type="text" />
			`;

			expect(runNextTimer()).toBe(250);
			expect(events).toHaveLength(1);
			expect(events[0]?.currentSignature).toContain("name:dynField");
			expect(events[0]?.currentSignature.startsWith("dynamic shadow step|")).toBe(true);

			watcher.disconnect();
		} finally {
			globalThis.setTimeout = origSetTimeout;
			globalThis.clearTimeout = origClearTimeout;
		}
	});
});
