import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import {
	createSessionAnswerTracker,
	distillDom,
	fillForm,
	isAutoSaveEligibleField,
	isSubmitButtonElement,
	mentionsCompany,
} from "../../src/core/engine";
import {
	PipoMessageSchema,
	type SaveDictionaryBatchMessage,
	type UndoDictionaryBatchMessage,
} from "../../src/core/messaging/protocol";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	type DictionaryEntry,
	ExtensionSettingsSchema,
	SCHEMA_VERSION,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DictionaryRow } from "../../src/features/dictionary/components/DictionaryRow";
import { SettingsView } from "../../src/features/settings/components/SettingsView";

function setupDomGlobals(url = "https://boards.greenhouse.io/acmecorp/jobs/4829102"): {
	win: Window;
	doc: Document;
	cleanup: () => void;
} {
	const win = new Window({ url });
	const prev = {
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLButtonElement: globalThis.HTMLButtonElement,
		Element: globalThis.Element,
		Node: globalThis.Node,
		Event: globalThis.Event,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
	};

	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: win,
		document: win.document,
		navigator: win.navigator,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		HTMLTextAreaElement: win.HTMLTextAreaElement,
		HTMLSelectElement: win.HTMLSelectElement,
		HTMLButtonElement: win.HTMLButtonElement,
		Element: win.Element,
		Node: win.Node,
		Event: win.Event,
		CSSStyleSheet: win.CSSStyleSheet,
		matchMedia: () => ({
			matches: false,
			media: "",
			addEventListener: () => {},
			removeEventListener: () => {},
		}),
	});

	return {
		win,
		doc: win.document as unknown as Document,
		cleanup: () => {
			Object.assign(globalThis, prev);
		},
	};
}

function createMemoryChromeStorage() {
	const data: Record<string, unknown> = {};
	let setCallCount = 0;

	const area = {
		get: async (keys?: string | string[] | Record<string, unknown> | null) => {
			if (keys === null || keys === undefined) return { ...data };
			if (typeof keys === "string") {
				return keys in data ? { [keys]: data[keys] } : {};
			}
			if (Array.isArray(keys)) {
				const out: Record<string, unknown> = {};
				for (const k of keys) {
					if (k in data) out[k] = data[k];
				}
				return out;
			}
			const out: Record<string, unknown> = {};
			for (const [k, def] of Object.entries(keys)) {
				out[k] = k in data ? data[k] : def;
			}
			return out;
		},
		set: async (items: Record<string, unknown>) => {
			setCallCount += 1;
			Object.assign(data, items);
		},
		remove: async (keys: string | string[]) => {
			const list = Array.isArray(keys) ? keys : [keys];
			for (const k of list) delete data[k];
		},
		clear: async () => {
			for (const k of Object.keys(data)) delete data[k];
		},
	};

	return {
		area,
		data,
		getSetCallCount: () => setCallCount,
		resetSetCallCount: () => {
			setCallCount = 0;
		},
	};
}

let activeCleanup: (() => void) | null = null;

afterEach(() => {
	activeCleanup?.();
	activeCleanup = null;
});

describe("auto-save guardrails and session tracking", () => {
	test("tracks three rapid custom field edits and drains all three eligible answers", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<form id="app-form">
				<label for="q1">Years of TypeScript experience</label>
				<input id="q1" type="text" value="6" />
				<label for="q2">Desired annual salary</label>
				<input id="q2" type="text" value="$180,000" />
				<label for="q3">How did you hear about us?</label>
				<select id="q3">
					<option value="">Select...</option>
					<option value="LinkedIn" selected>LinkedIn</option>
				</select>
			</form>
		`;

		const summary = distillDom(env.doc, "https://boards.greenhouse.io/acmecorp/jobs/1");
		const tracker = createSessionAnswerTracker();

		for (const field of summary.fields) {
			tracker.recordEdit(field, field.currentValue, { company: "Acme Corp" });
		}
		expect(tracker.getTrackedCount()).toBe(3);

		// Simulate user refining q1 before submit without another recordEdit call
		(env.doc.getElementById("q1") as HTMLInputElement).value = "7";

		const drained = tracker.drainEligibleItems(env.doc, "Acme Corp");
		expect(drained).toHaveLength(3);
		expect(drained.map((i) => [i.label, i.answerValue, i.fieldType])).toEqual([
			["Years of TypeScript experience", "7", "text"],
			["Desired annual salary", "$180,000", "text"],
			["How did you hear about us?", "LinkedIn", "select"],
		]);

		// Second drain (e.g. duplicate submit/confirmation trigger) is a no-op
		expect(tracker.drainEligibleItems(env.doc, "Acme Corp")).toHaveLength(0);
	});

	test("retains edited answers from unmounted multi-step SPA steps until final submit", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<form id="step-1">
				<label for="s1">Earliest start date</label>
				<input id="s1" type="text" value="2 weeks notice" />
			</form>
		`;
		const step1Summary = distillDom(env.doc, "https://acme.wd5.myworkdayjobs.com/apply");
		const tracker = createSessionAnswerTracker();
		const s1Field = step1Summary.fields[0];
		expect(s1Field).toBeDefined();
		if (s1Field) {
			tracker.recordEdit(s1Field, "2 weeks notice", { company: "Acme" });
		}

		// Transition to Step 2: Step 1 DOM unmounts
		env.doc.body.innerHTML = `
			<form id="step-2">
				<label for="s2">Are you willing to relocate?</label>
				<input id="s2" type="text" value="Yes" />
			</form>
		`;
		const step2Summary = distillDom(env.doc, "https://acme.wd5.myworkdayjobs.com/apply");
		const s2Field = step2Summary.fields[0];
		expect(s2Field).toBeDefined();
		if (s2Field) {
			tracker.recordEdit(s2Field, "Yes", { company: "Acme" });
		}

		const drained = tracker.drainEligibleItems(env.doc, "Acme");
		expect(drained).toHaveLength(2);
		expect(drained.map((i) => i.answerValue)).toEqual(["2 weeks notice", "Yes"]);
	});

	test("filters out standard profile fields, file inputs, password inputs, empty values, and company-specific answers", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		const pwInput = env.doc.createElement("input");
		pwInput.type = "password";

		const firstName = DetectedFieldSchema.parse({
			fieldId: "f1",
			label: "First Name *",
			kind: "text",
		});
		const fileField = DetectedFieldSchema.parse({
			fieldId: "f2",
			label: "Portfolio PDF",
			kind: "file",
		});
		const pwField = DetectedFieldSchema.parse({
			fieldId: "f3",
			label: "Account Secret",
			kind: "text",
		});
		const companyLabelField = DetectedFieldSchema.parse({
			fieldId: "f4",
			label: "Why do you want to join Acme Corp?",
			kind: "textarea",
		});
		const companyAnswerField = DetectedFieldSchema.parse({
			fieldId: "f5",
			label: "Why are you excited about this role?",
			kind: "textarea",
		});
		const genericCustomField = DetectedFieldSchema.parse({
			fieldId: "f6",
			label: "Notice period",
			kind: "text",
		});

		expect(isAutoSaveEligibleField(firstName, "Alex", { company: "Acme Corp" })).toBe(false);
		expect(isAutoSaveEligibleField(fileField, "resume.pdf", { company: "Acme Corp" })).toBe(false);
		expect(
			isAutoSaveEligibleField(pwField, "super-secret", {
				company: "Acme Corp",
				element: pwInput,
			}),
		).toBe(false);
		expect(isAutoSaveEligibleField(genericCustomField, "   ", { company: "Acme Corp" })).toBe(
			false,
		);
		expect(
			isAutoSaveEligibleField(companyLabelField, "Great engineering culture", {
				company: "Acme Corp",
			}),
		).toBe(false);
		expect(
			isAutoSaveEligibleField(companyAnswerField, "I love Acme Corp products!", {
				company: "Acme Corp",
			}),
		).toBe(false);
		expect(isAutoSaveEligibleField(genericCustomField, "2 weeks", { company: "Acme Corp" })).toBe(
			true,
		);
		expect(mentionsCompany("I admire acme corp", "Acme Corp")).toBe(true);
		expect(mentionsCompany("Short", "AI")).toBe(false);
	});

	test("detects submit buttons while ignoring multi-step navigation buttons", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<button id="b-submit" type="submit">Submit Application</button>
			<input id="i-submit" type="submit" value="Apply Now" />
			<button id="b-spa" type="button">Complete Application</button>
			<button id="b-next" type="submit">Save and Continue</button>
			<button id="b-back" type="button">Back</button>
		`;

		expect(isSubmitButtonElement(env.doc.getElementById("b-submit"))).toBe(true);
		expect(isSubmitButtonElement(env.doc.getElementById("i-submit"))).toBe(true);
		expect(isSubmitButtonElement(env.doc.getElementById("b-spa"))).toBe(true);
		expect(isSubmitButtonElement(env.doc.getElementById("b-next"))).toBe(false);
		expect(isSubmitButtonElement(env.doc.getElementById("b-back"))).toBe(false);
	});
});

describe("background batch save, undo, and usageCount increment", () => {
	test("batch saves new & updated answers in a single storage write, preserves usageCount, and reverts on Undo", async () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;
		const mem = createMemoryChromeStorage();

		Object.assign(globalThis, {
			chrome: {
				storage: { local: mem.area, session: mem.area },
				runtime: { onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} } },
				tabs: { onUpdated: { addListener: () => {} }, onRemoved: { addListener: () => {} } },
				alarms: { onAlarm: { addListener: () => {} } },
				commands: { onCommand: { addListener: () => {} } },
				sidePanel: { setPanelBehavior: async () => {} },
				action: {
					setBadgeText: async () => {},
					setBadgeBackgroundColor: async () => {},
				},
			},
		});

		const {
			handleBackgroundMessage,
			handleIncrementDictionaryUsage,
			handleSaveDictionaryBatch,
			handleUndoDictionaryBatch,
		} = await import("../../src/entrypoints/background");

		// Pre-seed an existing entry with usageCount: 4
		const existingEntry: DictionaryEntry = {
			id: "existing-1",
			normalizedLabel: "notice period",
			keywords: ["notice", "period"],
			answerValue: "2 weeks",
			fieldType: "text",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			usageCount: 4,
		};
		await localStore.setDictionary({ schemaVersion: SCHEMA_VERSION, entries: [existingEntry] });

		let setDictCalls = 0;
		const origSetDict = localStore.setDictionary;
		localStore.setDictionary = async (val) => {
			setDictCalls += 1;
			return origSetDict(val);
		};

		try {
			const batchMsg: SaveDictionaryBatchMessage = {
				type: "SAVE_DICTIONARY_BATCH",
				items: [
					{ label: "Notice Period *", answerValue: "3 weeks", fieldType: "text", keywords: [] },
					{ label: "Desired Salary", answerValue: "$185,000", fieldType: "text", keywords: [] },
					{ label: "Willing to relocate?", answerValue: "Yes", fieldType: "select", keywords: [] },
				],
			};
			expect(PipoMessageSchema.safeParse(batchMsg).success).toBe(true);

			const res = await handleSaveDictionaryBatch(batchMsg);
			expect(res.ok).toBe(true);
			expect(res.createdCount).toBe(2);
			expect(res.updatedCount).toBe(1);
			expect(res.savedCount).toBe(3);
			expect(setDictCalls).toBe(1);

			const afterSave = await localStore.getDictionary();
			expect(afterSave.entries).toHaveLength(3);
			const updated = afterSave.entries.find((e) => e.id === "existing-1");
			expect(updated?.answerValue).toBe("3 weeks");
			expect(updated?.usageCount).toBe(4);

			// Undo reverts created entries and restores updated entry's previous value in 1 write
			setDictCalls = 0;
			const undoMsg: UndoDictionaryBatchMessage = {
				type: "UNDO_DICTIONARY_BATCH",
				undoItems: res.undoItems,
			};
			expect(PipoMessageSchema.safeParse(undoMsg).success).toBe(true);

			const undoRes = await handleUndoDictionaryBatch(undoMsg);
			expect(undoRes.ok).toBe(true);
			expect(undoRes.revertedCount).toBe(3);
			expect(setDictCalls).toBe(1);

			const afterUndo = await localStore.getDictionary();
			expect(afterUndo.entries).toHaveLength(1);
			expect(afterUndo.entries[0]?.id).toBe("existing-1");
			expect(afterUndo.entries[0]?.answerValue).toBe("2 weeks");
			expect(afterUndo.entries[0]?.usageCount).toBe(4);

			// Direct usage count increment
			const incRes = await handleIncrementDictionaryUsage(["existing-1", "existing-1"]);
			expect(incRes.ok).toBe(true);
			expect(incRes.incrementedCount).toBe(1);
			const afterInc = await localStore.getDictionary();
			expect(afterInc.entries[0]?.usageCount).toBe(5);

			// FILL_COMPLETE message via handleBackgroundMessage increments usageCount
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "FILL_COMPLETE",
						tabId: 1,
						frameId: 0,
						filledCount: 1,
						totalCount: 1,
						missingFields: [],
						matchedDictionaryEntryIds: ["existing-1"],
						cancelled: false,
						hasCaptcha: false,
					},
					{ tab: { id: 1 } } as chrome.runtime.MessageSender,
					() => resolve(),
				);
			});
			const afterFillComplete = await localStore.getDictionary();
			expect(afterFillComplete.entries[0]?.usageCount).toBe(6);
		} finally {
			localStore.setDictionary = origSetDict;
			await localStore.setDictionary({ schemaVersion: SCHEMA_VERSION, entries: [] });
		}
	});
});

describe("fillForm dictionary usage tracking and DictionaryRow display", () => {
	test("records matchedDictionaryEntryIds on fillForm and displays incremented Used N× in DictionaryRow", async () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<form>
				<label for="custom_q">What is your notice period?</label>
				<input id="custom_q" name="notice_period" type="text" />
			</form>
		`;

		const dictEntry: DictionaryEntry = {
			id: "dict-notice-1",
			normalizedLabel: "what is your notice period",
			keywords: ["notice", "period"],
			answerValue: "2 weeks",
			fieldType: "text",
			createdAt: "2026-01-01T00:00:00.000Z",
			usageCount: 0,
		};

		const result = await fillForm(env.doc, "https://boards.greenhouse.io/acmecorp/jobs/1", {
			profile: CandidateProfileSchema.parse({}),
			dictionary: [dictEntry],
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		expect(result.filledCount).toBe(1);
		expect(result.matchedDictionaryEntryIds).toEqual(["dict-notice-1"]);

		// Render DictionaryRow with incremented usageCount
		const { createRoot } = await import("react-dom/client");
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container);
		const updatedEntry: DictionaryEntry = { ...dictEntry, usageCount: dictEntry.usageCount + 1 };

		await act(async () => {
			root.render(<DictionaryRow entry={updatedEntry} onSave={() => {}} onDelete={() => {}} />);
		});

		expect(container.textContent).toContain("Used 1×");

		await act(async () => {
			root.unmount();
		});
	});
});

describe("autoSaveAnswers setting and ContentOverlayController save toast", () => {
	test("autoSaveAnswers defaults to true, toggles in SettingsView, and overlay save toast triggers Undo", async () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;
		const mem = createMemoryChromeStorage();

		Object.assign(globalThis, {
			chrome: {
				storage: {
					local: mem.area,
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			},
		});

		const defaults = ExtensionSettingsSchema.parse({});
		expect(defaults.autoSaveAnswers).toBe(true);

		const { createRoot } = await import("react-dom/client");
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container);
		let latestSettings = defaults;

		await act(async () => {
			root.render(
				<SettingsView
					settings={latestSettings}
					onSettingsChange={(next) => {
						latestSettings = next;
					}}
					onDataReloaded={async () => {}}
					quarantines={[]}
				/>,
			);
		});

		expect(container.textContent).toContain("Auto-save custom answers on submit");

		// Find the auto-save switch (3rd switch in Appearance & Behavior)
		const switches = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
		);
		const autoSaveSwitch = switches[2];
		expect(autoSaveSwitch).toBeDefined();
		expect(autoSaveSwitch?.getAttribute("aria-checked")).toBe("true");

		await act(async () => {
			autoSaveSwitch?.click();
		});

		expect(latestSettings.autoSaveAnswers).toBe(false);

		await act(async () => {
			root.unmount();
		});

		// Verify ContentOverlayController.showSaveToast works even when pill is hidden
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);
		const captured: { shadow: ShadowRoot | null } = { shadow: null };
		const origAttachShadow = env.win.HTMLElement.prototype.attachShadow;
		env.win.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const result = origAttachShadow.call(this, init);
			captured.shadow = result as unknown as ShadowRoot;
			return result;
		};
		const controller = new ContentOverlayController({
			onJumpToField: () => {},
		});
		let undoCalled = false;

		await act(async () => {
			controller.showSaveToast("Saved 2 custom answers to Dictionary", {
				durationMs: 0,
				onUndo: () => {
					undoCalled = true;
				},
			});
		});

		const host = env.doc.getElementById(OVERLAY_HOST_ID);
		expect(host).not.toBeNull();
		expect(host?.shadowRoot).toBeNull();
		const toast = captured.shadow?.querySelector('[data-testid="pipo-save-toast"]');
		expect(toast).not.toBeNull();
		expect(toast?.textContent).toContain("Saved 2 custom answers to Dictionary");

		const undoBtn = Array.from(toast?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Undo",
		);
		expect(undoBtn).toBeDefined();

		await act(async () => {
			const clickEvent = new env.win.MouseEvent("click", { bubbles: true, cancelable: true });
			Object.defineProperty(clickEvent, "isTrusted", { value: true });
			undoBtn?.dispatchEvent(clickEvent as unknown as Event);
		});
		expect(undoCalled).toBe(true);

		await act(async () => {
			controller.unmount();
		});
	});
});
