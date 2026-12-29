import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { normalizeLabel, tokenize } from "../../src/core/engine";
import {
	type DictionaryEntry,
	type DictionaryStore,
	DictionaryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DictionaryRow } from "../../src/features/dictionary/components/DictionaryRow";
import { DictionaryView } from "../../src/features/dictionary/components/DictionaryView";
import {
	filterAndSortDictionaryEntries,
	formatDictionaryCountSummary,
	getDictionaryTypeCounts,
} from "../../src/features/dictionary/components/dictionaryQuery";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function setInputValue(
	input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
	value: string,
) {
	const proto =
		input instanceof HTMLSelectElement
			? HTMLSelectElement.prototype
			: input instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (setter) {
		setter.call(input, value);
	} else {
		input.value = value;
	}
	input.dispatchEvent(new window.Event("input", { bubbles: true }));
	input.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function findTextareaByLabel(container: HTMLElement, labelText: string): HTMLTextAreaElement {
	const labels = Array.from(container.querySelectorAll("label"));
	const label = labels.find((el) => el.textContent?.trim() === labelText);
	if (!label) {
		throw new Error(`Label "${labelText}" not found.`);
	}
	const forId = label.getAttribute("for");
	const textarea = forId
		? container.querySelector<HTMLTextAreaElement>(`#${CSS.escape(forId)}`)
		: label.parentElement?.querySelector<HTMLTextAreaElement>("textarea");
	if (!textarea) {
		throw new Error(`Textarea for label "${labelText}" not found.`);
	}
	return textarea;
}

function findInputByLabel(container: HTMLElement, labelText: string): HTMLInputElement {
	const labels = Array.from(container.querySelectorAll("label"));
	const label = labels.find((el) => el.textContent?.trim() === labelText);
	if (!label) {
		throw new Error(`Label "${labelText}" not found.`);
	}
	const forId = label.getAttribute("for");
	const input = forId
		? container.querySelector<HTMLInputElement>(`#${CSS.escape(forId)}`)
		: label.parentElement?.querySelector<HTMLInputElement>("input");
	if (!input) {
		throw new Error(`Input for label "${labelText}" not found.`);
	}
	return input;
}

function findSelectByLabel(container: HTMLElement, labelText: string): HTMLSelectElement {
	const labels = Array.from(container.querySelectorAll("label"));
	const label = labels.find((el) => el.textContent?.trim() === labelText);
	if (!label) {
		throw new Error(`Label "${labelText}" not found.`);
	}
	const forId = label.getAttribute("for");
	const select = forId
		? container.querySelector<HTMLSelectElement>(`#${CSS.escape(forId)}`)
		: label.parentElement?.querySelector<HTMLSelectElement>("select");
	if (!select) {
		throw new Error(`Select for label "${labelText}" not found.`);
	}
	return select;
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const buttons = Array.from(container.querySelectorAll("button"));
	const button = buttons.find((el) => el.textContent?.trim() === text);
	if (!button) {
		const available = buttons.map((b) => b.textContent?.trim()).join(", ");
		throw new Error(`Button "${text}" not found. Available: ${available}`);
	}
	return button;
}

function makeEntry(overrides: Partial<DictionaryEntry> = {}): DictionaryEntry {
	return {
		id: "dict-1",
		normalizedLabel: "how did you hear about us",
		keywords: ["how", "did", "hear", "about", "us"],
		answerValue: "LinkedIn",
		fieldType: "text",
		createdAt: "2026-12-01T00:00:00.000Z",
		usageCount: 2,
		...overrides,
	};
}

describe("DictionaryView and DictionaryRow normalization, deduplication, and sync", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		Event: globalThis.Event,
		KeyboardEvent: globalThis.KeyboardEvent,
		MouseEvent: globalThis.MouseEvent,
		CSS: globalThis.CSS,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalSetDictionary = localStore.setDictionary;

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			CSS: happyWindow.CSS,
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		container = document.createElement("div");
		document.body.appendChild(container);
		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;
		root = createRootFn(container);
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container.remove();
		localStore.setDictionary = originalSetDictionary;
		Object.assign(globalThis, originalGlobals);
		await happyWindow.close();
	});

	it("normalizes labels and computes tokenized keywords on add, and rejects punctuation-only labels", async () => {
		let persisted: DictionaryStore | null = null;
		localStore.setDictionary = async (next) => {
			persisted = next;
		};

		let latest: DictionaryStore = DictionaryStoreSchema.parse({ entries: [] });
		const renderView = async (store: DictionaryStore) => {
			await act(async () => {
				root?.render(
					<DictionaryView
						dictionary={store}
						onDictionaryChange={(next) => {
							latest = next;
						}}
					/>,
				);
			});
		};

		await renderView(latest);

		const questionInput = findInputByLabel(container, "Question");
		const answerInput = findInputByLabel(container, "Answer");
		const addButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Add dictionary entry"]',
		);
		expect(addButton).not.toBeNull();

		// Punctuation-only label normalizes to "" -> shows inline alert, keeps Add clickable, blocks submit, and focuses Question
		await act(async () => {
			setInputValue(questionInput, "***???");
			setInputValue(answerInput, "LinkedIn");
		});
		expect(addButton?.disabled).toBe(false);
		expect(questionInput.getAttribute("aria-invalid")).toBe("true");
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Question must include at least one letter or number.",
		);

		await act(async () => {
			addButton?.click();
		});
		await flushMicrotasks();
		expect(persisted).toBeNull();
		expect(document.activeElement).toBe(questionInput);

		// Valid label with punctuation and capitalization clears inline error
		await act(async () => {
			setInputValue(questionInput, "  How did you hear about us?*  ");
			setInputValue(answerInput, "  LinkedIn  ");
		});
		expect(questionInput.getAttribute("aria-invalid")).toBeNull();
		expect(container.querySelector('[role="alert"]')).toBeNull();
		expect(addButton?.disabled).toBe(false);

		await act(async () => {
			addButton?.click();
		});
		await flushMicrotasks();

		expect(persisted).not.toBeNull();
		expect(latest.entries).toHaveLength(1);
		const added = latest.entries[0];
		expect(added?.normalizedLabel).toBe("how did you hear about us");
		expect(added?.keywords).toEqual(tokenize("how did you hear about us"));
		expect(added?.answerValue).toBe("LinkedIn");
	});

	it("recomputes keywords when editing a label and removes stale keywords", async () => {
		const savedEntries: DictionaryEntry[] = [];
		const entry = makeEntry({
			normalizedLabel: "desired salary",
			keywords: ["desired", "salary", "compensation"],
			answerValue: "150000",
		});

		await act(async () => {
			root?.render(
				<DictionaryRow
					entry={entry}
					onSave={(updated) => {
						savedEntries.push(updated);
						return true;
					}}
					onDelete={() => {}}
				/>,
			);
		});

		await act(async () => {
			findButtonByText(container, "Edit").click();
		});

		const questionInput = findInputByLabel(container, "Question");
		const saveButton = findButtonByText(container, "Save");

		// Punctuation-only label shows inline alert, keeps Save clickable, blocks submit, and focuses Question
		await act(async () => {
			setInputValue(questionInput, "***");
		});
		expect(saveButton.disabled).toBe(false);
		expect(questionInput.getAttribute("aria-invalid")).toBe("true");
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Question must include at least one letter or number.",
		);

		await act(async () => {
			saveButton.click();
		});
		await flushMicrotasks();
		expect(savedEntries).toHaveLength(0);
		expect(document.activeElement).toBe(questionInput);

		// Change label to a different question clears inline error
		await act(async () => {
			setInputValue(questionInput, "Years of React Experience?*");
		});
		expect(questionInput.getAttribute("aria-invalid")).toBeNull();
		expect(container.querySelector('[role="alert"]')).toBeNull();
		expect(saveButton.disabled).toBe(false);

		await act(async () => {
			saveButton.click();
		});
		await flushMicrotasks();

		expect(savedEntries).toHaveLength(1);
		const updated = savedEntries[0];
		expect(updated?.normalizedLabel).toBe("years of react experience");
		expect(updated?.keywords).toEqual(tokenize("years of react experience"));
		expect(updated?.keywords).not.toContain("salary");
		expect(updated?.keywords).not.toContain("compensation");
	});

	it("preserves existing merged keywords on answer-only edits", async () => {
		const savedEntries: DictionaryEntry[] = [];
		const entry = makeEntry({
			normalizedLabel: "How did you hear about us?*",
			keywords: ["hear", "about", "source", "referral_channel"],
			answerValue: "LinkedIn",
		});

		await act(async () => {
			root?.render(
				<DictionaryRow
					entry={entry}
					onSave={(updated) => {
						savedEntries.push(updated);
						return true;
					}}
					onDelete={() => {}}
				/>,
			);
		});

		await act(async () => {
			findButtonByText(container, "Edit").click();
		});

		const answerInput = findInputByLabel(container, "Saved Answer");
		await act(async () => {
			setInputValue(answerInput, "Employee Referral");
		});

		await act(async () => {
			findButtonByText(container, "Save").click();
		});
		await flushMicrotasks();

		expect(savedEntries).toHaveLength(1);
		expect(savedEntries[0]?.normalizedLabel).toBe(normalizeLabel("How did you hear about us?*"));
		expect(savedEntries[0]?.answerValue).toBe("Employee Referral");
		expect(savedEntries[0]?.keywords).toEqual(["hear", "about", "source", "referral_channel"]);
	});

	it("warns before overwriting duplicate add (including legacy unnormalized labels), updates on explicit confirm, and allows different fieldType", async () => {
		const persistedCalls: DictionaryStore[] = [];
		localStore.setDictionary = async (next) => {
			persistedCalls.push(next);
		};

		let store = DictionaryStoreSchema.parse({
			entries: [
				makeEntry({
					id: "dict-legacy",
					normalizedLabel: "How did you hear about us?*",
					keywords: ["hear", "extra_kw"],
					answerValue: "Old Answer",
					fieldType: "text",
					usageCount: 5,
				}),
			],
		});

		const renderView = async () => {
			await act(async () => {
				root?.render(
					<DictionaryView
						dictionary={store}
						onDictionaryChange={(next) => {
							store = next;
						}}
					/>,
				);
			});
		};

		await renderView();

		const questionInput = findInputByLabel(container, "Question");
		const answerInput = findInputByLabel(container, "Answer");
		const addButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Add dictionary entry"]',
		);

		// Duplicate (same normalized label + same fieldType "text") -> shows inline warning with current answer and blocks silent overwrite
		await act(async () => {
			setInputValue(questionInput, "how did you hear about us");
			setInputValue(answerInput, "Referral");
		});
		const warningBanner = container.querySelector('[role="alert"]');
		expect(warningBanner).not.toBeNull();
		expect(warningBanner?.textContent).toContain("already exists");
		expect(warningBanner?.textContent).toContain("Old Answer");

		await act(async () => {
			addButton?.click();
		});
		await flushMicrotasks();

		// Silent overwrite is blocked
		expect(persistedCalls).toHaveLength(0);
		expect(store.entries[0]?.answerValue).toBe("Old Answer");

		// Explicit confirmation via "Replace existing" updates in place
		await act(async () => {
			findButtonByText(container, "Replace existing").click();
		});
		await flushMicrotasks();

		expect(persistedCalls).toHaveLength(1);
		expect(store.entries).toHaveLength(1);
		expect(store.entries[0]?.id).toBe("dict-legacy");
		expect(store.entries[0]?.normalizedLabel).toBe("how did you hear about us");
		expect(store.entries[0]?.answerValue).toBe("Referral");
		expect(store.entries[0]?.usageCount).toBe(5);
		expect(store.entries[0]?.keywords).toContain("extra_kw");
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Updated existing dictionary entry.",
		);

		// Re-render with updated store, then add same label with different fieldType ("select")
		await renderView();
		const typeSelect = findSelectByLabel(container, "Type");
		await act(async () => {
			setInputValue(questionInput, "how did you hear about us");
			setInputValue(answerInput, "Job Board");
			setInputValue(typeSelect, "select");
		});
		await act(async () => {
			addButton?.click();
		});
		await flushMicrotasks();

		expect(store.entries).toHaveLength(2);
		expect(store.entries[0]?.fieldType).toBe("select");
		expect(store.entries[1]?.fieldType).toBe("text");
	});

	it("rejects duplicate edit with a warning toast and keeps DictionaryRow in edit mode", async () => {
		const persistedCalls: DictionaryStore[] = [];
		localStore.setDictionary = async (next) => {
			persistedCalls.push(next);
		};

		let store = DictionaryStoreSchema.parse({
			entries: [
				makeEntry({
					id: "dict-1",
					normalizedLabel: "Desired Salary*",
					keywords: ["desired", "salary"],
					answerValue: "150000",
					fieldType: "text",
				}),
				makeEntry({
					id: "dict-2",
					normalizedLabel: "notice period",
					keywords: ["notice", "period"],
					answerValue: "2 weeks",
					fieldType: "text",
				}),
			],
		});

		await act(async () => {
			root?.render(
				<DictionaryView
					dictionary={store}
					onDictionaryChange={(next) => {
						store = next;
					}}
				/>,
			);
		});

		// Start editing dict-2 ("notice period")
		const editButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit notice period"]',
		);
		expect(editButton).not.toBeNull();
		await act(async () => {
			editButton?.click();
		});

		// Change label to conflict with dict-1 ("Desired Salary*")
		const editQuestionInputs = Array.from(container.querySelectorAll("label"))
			.filter((el) => el.textContent?.trim() === "Question")
			.map((el) => {
				const forId = el.getAttribute("for");
				return forId ? container.querySelector<HTMLInputElement>(`#${CSS.escape(forId)}`) : null;
			})
			.filter((el): el is HTMLInputElement => el !== null);
		// Second "Question" input is inside the editing DictionaryRow (first is the Add card)
		const rowQuestionInput = editQuestionInputs[1];
		expect(rowQuestionInput).toBeDefined();

		await act(async () => {
			if (rowQuestionInput) setInputValue(rowQuestionInput, "desired salary");
		});

		await act(async () => {
			findButtonByText(container, "Save").click();
		});
		await flushMicrotasks();

		// Save rejected: no persistence, warning toast + inline row alert shown, Question focused, row stays in edit mode
		expect(persistedCalls).toHaveLength(0);
		const toastEl = container.querySelector('[role="status"]');
		expect(toastEl).not.toBeNull();
		expect(toastEl?.className).toContain("var(--color-warning");
		expect(toastEl?.textContent).toContain("already exists");
		expect(rowQuestionInput?.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(rowQuestionInput ?? null);
		const inlineAlert = container.querySelector('[role="alert"]');
		expect(inlineAlert?.textContent).toContain(
			'An entry for "desired salary" (Short text) already exists.',
		);
		expect(findButtonByText(container, "Save")).toBeDefined();

		// Resolve conflict by changing to a unique label (clears inline error) and saving again
		await act(async () => {
			if (rowQuestionInput) setInputValue(rowQuestionInput, "availability date");
		});
		expect(rowQuestionInput?.getAttribute("aria-invalid")).toBeNull();
		expect(container.querySelector('[role="alert"]')).toBeNull();
		await act(async () => {
			findButtonByText(container, "Save").click();
		});
		await flushMicrotasks();

		expect(persistedCalls).toHaveLength(1);
		expect(store.entries.find((e) => e.id === "dict-2")?.normalizedLabel).toBe("availability date");
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Save",
			),
		).toBeUndefined();
	});

	it("syncs DictionaryRow inputs on external entry updates when not editing, and preserves user input while editing", async () => {
		const initial = makeEntry({
			normalizedLabel: "work authorization",
			answerValue: "Yes",
		});

		await act(async () => {
			root?.render(<DictionaryRow entry={initial} onSave={() => {}} onDelete={() => {}} />);
		});

		// Simulate external auto-save update while NOT editing
		const externalUpdate = makeEntry({
			normalizedLabel: "work authorization status",
			answerValue: "US Citizen",
		});
		await act(async () => {
			root?.render(<DictionaryRow entry={externalUpdate} onSave={() => {}} onDelete={() => {}} />);
		});

		// Click Edit -> inputs should immediately reflect the external update
		await act(async () => {
			findButtonByText(container, "Edit").click();
		});

		const questionInput = findInputByLabel(container, "Question");
		const answerInput = findInputByLabel(container, "Saved Answer");
		expect(questionInput.value).toBe("work authorization status");
		expect(answerInput.value).toBe("US Citizen");

		// User starts typing an edit
		await act(async () => {
			setInputValue(answerInput, "Permanent Resident");
		});
		expect(answerInput.value).toBe("Permanent Resident");

		// Another external update arrives while editing === true -> must NOT overwrite active draft
		const concurrentUpdate = makeEntry({
			normalizedLabel: "work authorization status",
			answerValue: "Overwritten By Storage",
		});
		await act(async () => {
			root?.render(
				<DictionaryRow entry={concurrentUpdate} onSave={() => {}} onDelete={() => {}} />,
			);
		});

		expect(findInputByLabel(container, "Saved Answer").value).toBe("Permanent Resident");
	});

	it("handles storage rejection during add, edit, and delete without unhandled rejections and preserves drafts", async () => {
		let shouldFail = true;
		localStore.setDictionary = async () => {
			if (shouldFail) {
				throw new Error("QuotaExceededError");
			}
		};

		let store = DictionaryStoreSchema.parse({
			entries: [
				makeEntry({
					id: "dict-1",
					normalizedLabel: "work authorization",
					answerValue: "Yes",
					usageCount: 4,
				}),
			],
		});

		await act(async () => {
			root?.render(
				<DictionaryView
					dictionary={store}
					onDictionaryChange={(next) => {
						store = next;
					}}
				/>,
			);
		});

		// 1. Add failure: shows error toast, preserves form inputs, re-enables Add button
		const questionInput = findInputByLabel(container, "Question");
		const answerInput = findInputByLabel(container, "Answer");
		const addButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Add dictionary entry"]',
		);

		await act(async () => {
			setInputValue(questionInput, "relocation willingness");
			setInputValue(answerInput, "Open to hybrid");
		});
		await act(async () => {
			addButton?.click();
		});
		await flushMicrotasks();

		expect(store.entries).toHaveLength(1);
		expect(questionInput.value).toBe("relocation willingness");
		expect(answerInput.value).toBe("Open to hybrid");
		expect(addButton?.disabled).toBe(false);
		const addErrorToast = container.querySelector('[role="alert"]');
		expect(addErrorToast?.textContent).toContain("Failed to save dictionary changes");
		expect(addErrorToast?.textContent).toContain("QuotaExceededError");

		// 2. Edit failure: keeps DictionaryRow in edit mode with user draft intact
		const editButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit work authorization"]',
		);
		await act(async () => {
			editButton?.click();
		});
		const rowAnswerInput = findInputByLabel(container, "Saved Answer");
		await act(async () => {
			setInputValue(rowAnswerInput, "Authorized without sponsorship");
		});
		await act(async () => {
			findButtonByText(container, "Save").click();
		});
		await flushMicrotasks();

		expect(store.entries[0]?.answerValue).toBe("Yes");
		expect(findInputByLabel(container, "Saved Answer").value).toBe(
			"Authorized without sponsorship",
		);
		expect(findButtonByText(container, "Save").disabled).toBe(false);

		// Cancel edit so we can test delete failure
		await act(async () => {
			findButtonByText(container, "Cancel").click();
		});

		// 3. Delete failure: keeps ConfirmDialog open so user can retry or cancel
		const deleteButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete work authorization"]',
		);
		await act(async () => {
			deleteButton?.click();
		});
		const dialogConfirmButtons = Array.from(container.querySelectorAll("dialog button")).filter(
			(b) => b.textContent?.trim() === "Delete",
		);
		const confirmDeleteBtn = dialogConfirmButtons[0] as HTMLButtonElement | undefined;
		expect(confirmDeleteBtn).toBeDefined();

		await act(async () => {
			confirmDeleteBtn?.click();
		});
		await flushMicrotasks();

		expect(store.entries).toHaveLength(1);
		expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(true);
		expect(confirmDeleteBtn?.disabled).toBe(false);

		// Retry delete after storage recovers
		shouldFail = false;
		await act(async () => {
			confirmDeleteBtn?.click();
		});
		await flushMicrotasks();

		expect(store.entries).toHaveLength(0);
	});

	it("guards against concurrent writes and disables mutating buttons while saving", async () => {
		let resolveSave: (() => void) | null = null;
		let callCount = 0;
		localStore.setDictionary = async () => {
			callCount += 1;
			await new Promise<void>((resolve) => {
				resolveSave = resolve;
			});
		};

		let store = DictionaryStoreSchema.parse({
			entries: [makeEntry({ id: "dict-1", normalizedLabel: "notice period", answerValue: "2w" })],
		});

		await act(async () => {
			root?.render(
				<DictionaryView
					dictionary={store}
					onDictionaryChange={(next) => {
						store = next;
					}}
				/>,
			);
		});

		const questionInput = findInputByLabel(container, "Question");
		const answerInput = findInputByLabel(container, "Answer");
		const addButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Add dictionary entry"]',
		);

		await act(async () => {
			setInputValue(questionInput, "start date");
			setInputValue(answerInput, "Immediately");
		});

		// Trigger first save without resolving
		await act(async () => {
			addButton?.click();
		});

		expect(callCount).toBe(1);
		expect(addButton?.disabled).toBe(true);
		expect(
			container.querySelector<HTMLButtonElement>('button[aria-label="Edit notice period"]')
				?.disabled,
		).toBe(true);
		expect(
			container.querySelector<HTMLButtonElement>('button[aria-label="Delete notice period"]')
				?.disabled,
		).toBe(true);

		// Attempt a second submit while in flight
		const form = container.querySelector("form");
		await act(async () => {
			form?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
		});
		expect(callCount).toBe(1);

		// Complete save
		await act(async () => {
			resolveSave?.();
		});
		await flushMicrotasks();

		expect(store.entries).toHaveLength(2);
		expect(
			container.querySelector<HTMLButtonElement>('button[aria-label="Edit notice period"]')
				?.disabled,
		).toBe(false);
	});

	it("renders Textarea in Add form when Type is textarea and supports form submission", async () => {
		const persistedCalls: DictionaryStore[] = [];
		localStore.setDictionary = async (next) => {
			persistedCalls.push(next);
		};

		let store = DictionaryStoreSchema.parse({ entries: [] });
		await act(async () => {
			root?.render(
				<DictionaryView
					dictionary={store}
					onDictionaryChange={(next) => {
						store = next;
					}}
				/>,
			);
		});

		const questionInput = findInputByLabel(container, "Question");
		const typeSelect = findSelectByLabel(container, "Type");

		await act(async () => {
			setInputValue(questionInput, "Why do you want to work here?");
			setInputValue(typeSelect, "textarea");
		});

		const answerTextarea = findTextareaByLabel(container, "Answer");
		await act(async () => {
			setInputValue(answerTextarea, "Line one.\nLine two.");
		});

		const form = container.querySelector("form");
		expect(form).not.toBeNull();
		await act(async () => {
			form?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
		});
		await flushMicrotasks();

		expect(persistedCalls).toHaveLength(1);
		expect(store.entries[0]?.fieldType).toBe("textarea");
		expect(store.entries[0]?.answerValue).toBe("Line one.\nLine two.");
	});

	it("edits fieldType and multi-line answers inline while preserving usageCount, id, and createdAt", async () => {
		const savedEntries: DictionaryEntry[] = [];
		const entry = makeEntry({
			id: "dict-cover",
			normalizedLabel: "cover note",
			answerValue: "Short intro",
			fieldType: "text",
			usageCount: 9,
			createdAt: "2026-10-01T00:00:00.000Z",
		});

		await act(async () => {
			root?.render(
				<DictionaryRow
					entry={entry}
					onSave={(updated) => {
						savedEntries.push(updated);
						return true;
					}}
					onDelete={() => {}}
				/>,
			);
		});

		await act(async () => {
			findButtonByText(container, "Edit").click();
		});

		const typeSelect = findSelectByLabel(container, "Type");
		expect(typeSelect.value).toBe("text");

		await act(async () => {
			setInputValue(typeSelect, "textarea");
		});

		const answerTextarea = findTextareaByLabel(container, "Saved Answer");
		await act(async () => {
			setInputValue(answerTextarea, "First paragraph.\nSecond paragraph.");
		});

		await act(async () => {
			findButtonByText(container, "Save").click();
		});
		await flushMicrotasks();

		expect(savedEntries).toHaveLength(1);
		expect(savedEntries[0]?.id).toBe("dict-cover");
		expect(savedEntries[0]?.usageCount).toBe(9);
		expect(savedEntries[0]?.createdAt).toBe("2026-10-01T00:00:00.000Z");
		expect(savedEntries[0]?.fieldType).toBe("textarea");
		expect(savedEntries[0]?.answerValue).toBe("First paragraph.\nSecond paragraph.");
	});

	it("supports Escape to cancel, Enter to save single-line inputs, and Cmd/Ctrl+Enter to save textareas", async () => {
		const savedEntries: DictionaryEntry[] = [];
		const singleLineEntry = makeEntry({
			id: "dict-single",
			normalizedLabel: "favorite language",
			answerValue: "TypeScript",
			fieldType: "text",
		});

		await act(async () => {
			root?.render(
				<DictionaryRow
					entry={singleLineEntry}
					onSave={(updated) => {
						savedEntries.push(updated);
						return true;
					}}
					onDelete={() => {}}
				/>,
			);
		});

		// Escape cancels edit and restores original value
		await act(async () => {
			findButtonByText(container, "Edit").click();
		});
		const answerInput = findInputByLabel(container, "Saved Answer");
		await act(async () => {
			setInputValue(answerInput, "Rust");
		});
		await act(async () => {
			answerInput.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(savedEntries).toHaveLength(0);
		expect(findButtonByText(container, "Edit")).toBeDefined();

		// Enter saves single-line input
		await act(async () => {
			findButtonByText(container, "Edit").click();
		});
		const answerInput2 = findInputByLabel(container, "Saved Answer");
		await act(async () => {
			setInputValue(answerInput2, "Rust");
		});
		await act(async () => {
			answerInput2.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
			);
		});
		await flushMicrotasks();
		expect(savedEntries).toHaveLength(1);
		expect(savedEntries[0]?.answerValue).toBe("Rust");

		// Multi-line textarea: plain Enter does NOT save, Ctrl+Enter saves
		const multiEntry = makeEntry({
			id: "dict-multi",
			normalizedLabel: "why this role",
			answerValue: "Line 1\nLine 2",
			fieldType: "textarea",
		});
		await act(async () => {
			root?.render(
				<DictionaryRow
					entry={multiEntry}
					onSave={(updated) => {
						savedEntries.push(updated);
						return true;
					}}
					onDelete={() => {}}
				/>,
			);
		});
		await act(async () => {
			findButtonByText(container, "Edit").click();
		});
		const textarea = findTextareaByLabel(container, "Saved Answer");
		await act(async () => {
			setInputValue(textarea, "Updated line 1\nUpdated line 2");
		});
		await act(async () => {
			textarea.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
			);
		});
		await flushMicrotasks();
		expect(savedEntries).toHaveLength(1);

		await act(async () => {
			textarea.dispatchEvent(
				new window.KeyboardEvent("keydown", {
					key: "Enter",
					ctrlKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		await flushMicrotasks();
		expect(savedEntries).toHaveLength(2);
		expect(savedEntries[1]?.answerValue).toBe("Updated line 1\nUpdated line 2");
	});

	it("expands and collapses long or multi-line answers in read-only rows with Show more / Show less", async () => {
		const longAnswer =
			"Led the migration of our core ingestion pipeline from a monolithic batch job to an event-driven architecture, reducing p99 latency by 64% while maintaining zero data loss during peak traffic.";
		const longEntry = makeEntry({
			id: "dict-long",
			normalizedLabel: "describe a challenging engineering project",
			answerValue: longAnswer,
			fieldType: "textarea",
		});

		await act(async () => {
			root?.render(<DictionaryRow entry={longEntry} onSave={() => true} onDelete={() => {}} />);
		});

		const showMoreBtn = findButtonByText(container, "Show more");
		expect(showMoreBtn.getAttribute("aria-expanded")).toBe("false");
		expect(container.querySelector("p")?.className).toContain("truncate");

		await act(async () => {
			showMoreBtn.click();
		});

		const showLessBtn = findButtonByText(container, "Show less");
		expect(showLessBtn.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelector("p")?.className).toContain("whitespace-pre-wrap");

		await act(async () => {
			showLessBtn.click();
		});
		expect(findButtonByText(container, "Show more").getAttribute("aria-expanded")).toBe("false");
	});

	it("renders filter-specific empty state with Clear filters button that restores the full list", async () => {
		const store = DictionaryStoreSchema.parse({
			entries: [
				makeEntry({ id: "dict-1", normalizedLabel: "work authorization", answerValue: "Yes" }),
				makeEntry({ id: "dict-2", normalizedLabel: "desired salary", answerValue: "150000" }),
			],
		});

		await act(async () => {
			root?.render(<DictionaryView dictionary={store} onDictionaryChange={() => {}} />);
		});

		const searchInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Search saved questions or answers"]',
		);
		expect(searchInput).not.toBeNull();

		await act(async () => {
			if (searchInput) setInputValue(searchInput, "nonexistent-keyword-xyz");
		});

		expect(container.textContent).toContain("No matches found");
		expect(container.textContent).toContain("Try a different keyword or clear your filters.");

		const clearButton = findButtonByText(container, "Clear filters");
		await act(async () => {
			clearButton.click();
		});

		expect(searchInput?.value).toBe("");
		expect(container.textContent).toContain("work authorization");
		expect(container.textContent).toContain("desired salary");
	});

	it("manages inline-edit keyboard focus on mount, edit start, cancel, save, and rejected save", async () => {
		let shouldAcceptSave = false;
		const entry = makeEntry({
			id: "dict-focus",
			normalizedLabel: "work authorization",
			answerValue: "Yes",
		});

		await act(async () => {
			root?.render(
				<DictionaryRow entry={entry} onSave={() => shouldAcceptSave} onDelete={() => {}} />,
			);
		});

		// 1. Initial mount must not steal focus to Edit button
		const editBtnInitial = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit work authorization"]',
		);
		expect(editBtnInitial).not.toBeNull();
		expect(document.activeElement).not.toBe(editBtnInitial);

		// 2. Clicking Edit focuses the Question input
		await act(async () => {
			editBtnInitial?.click();
		});
		const questionInput = findInputByLabel(container, "Question");
		expect(document.activeElement).toBe(questionInput);

		// 3. Clicking Cancel restores focus to the Edit button
		await act(async () => {
			findButtonByText(container, "Cancel").click();
		});
		const editBtnAfterCancel = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit work authorization"]',
		);
		expect(document.activeElement).toBe(editBtnAfterCancel);

		// 4. Pressing Escape also restores focus to the Edit button
		await act(async () => {
			editBtnAfterCancel?.click();
		});
		const questionInputAfterReopen = findInputByLabel(container, "Question");
		expect(document.activeElement).toBe(questionInputAfterReopen);
		await act(async () => {
			questionInputAfterReopen.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		const editBtnAfterEscape = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit work authorization"]',
		);
		expect(document.activeElement).toBe(editBtnAfterEscape);

		// 5. Rejected save (onSave returning false) keeps edit mode open and preserves focus inside edit form
		await act(async () => {
			editBtnAfterEscape?.click();
		});
		const questionInputForSave = findInputByLabel(container, "Question");
		expect(document.activeElement).toBe(questionInputForSave);
		await act(async () => {
			questionInputForSave.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
			);
		});
		await flushMicrotasks();
		expect(findInputByLabel(container, "Question")).toBe(questionInputForSave);
		expect(document.activeElement).toBe(questionInputForSave);

		// 6. Successful save (onSave returning true) exits edit mode and restores focus to Edit button
		shouldAcceptSave = true;
		await act(async () => {
			questionInputForSave.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
			);
		});
		await flushMicrotasks();
		const editBtnAfterSave = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit work authorization"]',
		);
		expect(editBtnAfterSave).not.toBeNull();
		expect(document.activeElement).toBe(editBtnAfterSave);
	});

	it("validates blank inputs in DictionaryView Add form, focuses first invalid field, and clears errors on edit or type change", async () => {
		let persisted = false;
		localStore.setDictionary = async () => {
			persisted = true;
		};

		const store = DictionaryStoreSchema.parse({ entries: [] });
		await act(async () => {
			root?.render(<DictionaryView dictionary={store} onDictionaryChange={() => {}} />);
		});

		const questionInput = findInputByLabel(container, "Question");
		const answerInput = findInputByLabel(container, "Answer");
		const typeSelect = findSelectByLabel(container, "Type");
		const addButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Add dictionary entry"]',
		);
		expect(addButton?.disabled).toBe(false);

		// Submit with both blank -> shows both errors and focuses Question
		await act(async () => {
			addButton?.click();
		});
		await flushMicrotasks();
		expect(persisted).toBe(false);
		expect(questionInput.getAttribute("aria-invalid")).toBe("true");
		expect(answerInput.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(questionInput);
		const alerts = Array.from(container.querySelectorAll('[role="alert"]')).map((el) =>
			el.textContent?.trim(),
		);
		expect(alerts).toContain("Question is required.");
		expect(alerts).toContain("Answer is required.");

		// Typing in Question clears Question error; submitting with blank Answer focuses Answer
		await act(async () => {
			setInputValue(questionInput, "preferred location");
		});
		expect(questionInput.getAttribute("aria-invalid")).toBeNull();
		expect(answerInput.getAttribute("aria-invalid")).toBe("true");

		await act(async () => {
			addButton?.click();
		});
		await flushMicrotasks();
		expect(persisted).toBe(false);
		expect(document.activeElement).toBe(answerInput);

		// Changing Type to textarea clears previous errors; submitting blank textarea focuses Textarea
		await act(async () => {
			setInputValue(typeSelect, "textarea");
		});
		expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);

		const answerTextarea = findTextareaByLabel(container, "Answer");
		await act(async () => {
			addButton?.click();
		});
		await flushMicrotasks();
		expect(persisted).toBe(false);
		expect(answerTextarea.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(answerTextarea);
		expect(container.querySelector('[role="alert"]')?.textContent).toContain("Answer is required.");

		// Typing in Textarea clears the error
		await act(async () => {
			setInputValue(answerTextarea, "Remote or San Francisco");
		});
		expect(answerTextarea.getAttribute("aria-invalid")).toBeNull();
		expect(container.querySelector('[role="alert"]')).toBeNull();
	});

	it("validates blank fields in DictionaryRow edit form, focuses first invalid field, and clears errors on edit, type change, or cancel", async () => {
		const savedEntries: DictionaryEntry[] = [];
		const entry = makeEntry({
			id: "dict-validate",
			normalizedLabel: "notice period",
			answerValue: "2 weeks",
			fieldType: "text",
		});

		await act(async () => {
			root?.render(
				<DictionaryRow
					entry={entry}
					onSave={(updated) => {
						savedEntries.push(updated);
						return true;
					}}
					onDelete={() => {}}
				/>,
			);
		});

		await act(async () => {
			findButtonByText(container, "Edit").click();
		});

		const questionInput = findInputByLabel(container, "Question");
		const answerInput = findInputByLabel(container, "Saved Answer");
		const typeSelect = findSelectByLabel(container, "Type");
		const saveButton = findButtonByText(container, "Save");

		// Clear both fields and submit -> shows inline errors and focuses Question
		await act(async () => {
			setInputValue(questionInput, "   ");
			setInputValue(answerInput, "   ");
		});
		await act(async () => {
			saveButton.click();
		});
		await flushMicrotasks();
		expect(savedEntries).toHaveLength(0);
		expect(questionInput.getAttribute("aria-invalid")).toBe("true");
		expect(answerInput.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(questionInput);

		// Restore Question, submit with blank Answer -> focuses Saved Answer input
		await act(async () => {
			setInputValue(questionInput, "notice period");
		});
		expect(questionInput.getAttribute("aria-invalid")).toBeNull();
		await act(async () => {
			saveButton.click();
		});
		await flushMicrotasks();
		expect(savedEntries).toHaveLength(0);
		expect(answerInput.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(answerInput);

		// Switch Type to textarea -> clears errors; submitting blank textarea focuses Textarea
		await act(async () => {
			setInputValue(typeSelect, "textarea");
		});
		expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);

		const answerTextarea = findTextareaByLabel(container, "Saved Answer");
		await act(async () => {
			saveButton.click();
		});
		await flushMicrotasks();
		expect(savedEntries).toHaveLength(0);
		expect(answerTextarea.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(answerTextarea);

		// Cancel clears errors and restores focus to Edit button; re-opening edit has no stale errors
		await act(async () => {
			findButtonByText(container, "Cancel").click();
		});
		const editBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit notice period"]',
		);
		expect(document.activeElement).toBe(editBtn);

		await act(async () => {
			editBtn?.click();
		});
		expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
	});

	it("shows inline search clear button when query is non-empty, clears query, and restores focus to search input", async () => {
		const store = DictionaryStoreSchema.parse({
			entries: [
				makeEntry({ id: "dict-1", normalizedLabel: "work authorization", answerValue: "Yes" }),
				makeEntry({ id: "dict-2", normalizedLabel: "desired salary", answerValue: "150000" }),
			],
		});

		await act(async () => {
			root?.render(<DictionaryView dictionary={store} onDictionaryChange={() => {}} />);
		});

		const searchInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Search saved questions or answers"]',
		);
		expect(searchInput).not.toBeNull();
		expect(container.querySelector('button[aria-label="Clear search"]')).toBeNull();

		await act(async () => {
			if (searchInput) setInputValue(searchInput, "work");
		});

		const clearSearchBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Clear search"]',
		);
		expect(clearSearchBtn).not.toBeNull();
		expect(container.textContent).toContain("Showing 1 of 2 saved answers");

		await act(async () => {
			clearSearchBtn?.click();
		});

		expect(searchInput?.value).toBe("");
		expect(document.activeElement).toBe(searchInput);
		expect(container.querySelector('button[aria-label="Clear search"]')).toBeNull();
		expect(container.textContent).toContain("2 saved answers");
	});

	it("filters by field-type ToggleChips with counts, hides zero-count types, sorts accurately with missing updatedAt, and resets combined filters", async () => {
		const store = DictionaryStoreSchema.parse({
			entries: [
				makeEntry({
					id: "dict-select-old",
					normalizedLabel: "work authorization",
					answerValue: "US Citizen",
					fieldType: "select",
					usageCount: 14,
					createdAt: "2026-01-01T00:00:00.000Z",
					// Legacy entry without updatedAt
				}),
				makeEntry({
					id: "dict-select-updated",
					normalizedLabel: "require sponsorship",
					answerValue: "No",
					fieldType: "select",
					usageCount: 4,
					createdAt: "2026-01-05T00:00:00.000Z",
					updatedAt: "2026-12-20T12:00:00.000Z",
				}),
				makeEntry({
					id: "dict-text-newest",
					normalizedLabel: "how did you hear about us",
					answerValue: "LinkedIn",
					fieldType: "text",
					usageCount: 2,
					createdAt: "2026-12-15T00:00:00.000Z",
				}),
				makeEntry({
					id: "dict-number",
					normalizedLabel: "desired salary",
					answerValue: "150000",
					fieldType: "number",
					usageCount: 9,
					createdAt: "2026-06-01T00:00:00.000Z",
					updatedAt: "2026-12-10T00:00:00.000Z",
				}),
			],
		});

		await act(async () => {
			root?.render(<DictionaryView dictionary={store} onDictionaryChange={() => {}} />);
		});

		const getRenderedRowLabels = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-label^="Edit "]')).map(
				(btn) => btn.getAttribute("aria-label")?.replace(/^Edit /, "") ?? "",
			);

		// Default sort is Recently updated: updatedAt ?? createdAt descending
		const sortSelect = findSelectByLabel(container, "Sort by");
		expect(sortSelect.value).toBe("recent");
		expect(getRenderedRowLabels()).toEqual([
			"require sponsorship",
			"how did you hear about us",
			"desired salary",
			"work authorization",
		]);

		// Field-type chips show All + non-zero types only
		const chipGroup = container.querySelector('fieldset[aria-label="Filter by field type"]');
		expect(chipGroup).not.toBeNull();
		const chipLabels = Array.from(chipGroup?.querySelectorAll("button") ?? []).map((b) =>
			b.textContent?.trim(),
		);
		expect(chipLabels).toEqual(["All (4)", "Short text (1)", "Dropdown (2)", "Number (1)"]);
		expect(chipLabels.some((label) => label?.startsWith("Checkbox"))).toBe(false);

		// LiveStatus announces unfiltered count
		const liveStatus = container.querySelector('[role="status"][aria-live="polite"]');
		expect(liveStatus?.textContent).toBe("4 saved answers");

		// Switch sort to Most used
		await act(async () => {
			setInputValue(sortSelect, "most_used");
		});
		expect(getRenderedRowLabels()).toEqual([
			"work authorization",
			"desired salary",
			"require sponsorship",
			"how did you hear about us",
		]);

		// Switch sort to Question A to Z
		await act(async () => {
			setInputValue(sortSelect, "alphabetical");
		});
		expect(getRenderedRowLabels()).toEqual([
			"desired salary",
			"how did you hear about us",
			"require sponsorship",
			"work authorization",
		]);

		// Switch sort to Newest added
		await act(async () => {
			setInputValue(sortSelect, "newest");
		});
		expect(getRenderedRowLabels()).toEqual([
			"how did you hear about us",
			"desired salary",
			"require sponsorship",
			"work authorization",
		]);

		// Click Dropdown chip -> filters to select entries and updates LiveStatus
		const dropdownChip = findButtonByText(container, "Dropdown (2)");
		await act(async () => {
			dropdownChip.click();
		});
		expect(dropdownChip.getAttribute("aria-pressed")).toBe("true");
		expect(findButtonByText(container, "All (4)").getAttribute("aria-pressed")).toBe("false");
		expect(getRenderedRowLabels()).toEqual(["require sponsorship", "work authorization"]);
		expect(liveStatus?.textContent).toBe("Showing 2 of 4 saved answers");

		// Combine with search query that yields zero matches -> EmptyState Clear filters resets both
		const searchInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Search saved questions or answers"]',
		);
		await act(async () => {
			if (searchInput) setInputValue(searchInput, "salary");
		});
		expect(container.textContent).toContain("No matches found");
		expect(container.textContent).toContain("Showing 0 of 4 saved answers");
		// Wait for debounced LiveStatus update (300ms)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 350));
		});
		expect(liveStatus?.textContent).toBe("Showing 0 of 4 saved answers. No matches found.");

		const clearButtons = Array.from(container.querySelectorAll("button")).filter(
			(b) => b.textContent?.trim() === "Clear filters",
		);
		// One in toolbar and one in EmptyState
		expect(clearButtons).toHaveLength(2);
		const emptyStateClearBtn = clearButtons[1];
		await act(async () => {
			emptyStateClearBtn?.click();
		});

		expect(searchInput?.value).toBe("");
		expect(findButtonByText(container, "All (4)").getAttribute("aria-pressed")).toBe("true");
		expect(liveStatus?.textContent).toBe("4 saved answers");
		expect(getRenderedRowLabels()).toHaveLength(4);
	});

	it("resets active type filter to All automatically when deleting the last entry of that type", async () => {
		localStore.setDictionary = async () => {};

		let store = DictionaryStoreSchema.parse({
			entries: [
				makeEntry({
					id: "dict-num",
					normalizedLabel: "desired salary",
					answerValue: "150000",
					fieldType: "number",
				}),
				makeEntry({
					id: "dict-txt",
					normalizedLabel: "work authorization",
					answerValue: "Yes",
					fieldType: "text",
				}),
			],
		});

		const renderView = async () => {
			await act(async () => {
				root?.render(
					<DictionaryView
						dictionary={store}
						onDictionaryChange={(next) => {
							store = next;
						}}
					/>,
				);
			});
		};

		await renderView();

		// Filter to Number (1)
		await act(async () => {
			findButtonByText(container, "Number (1)").click();
		});
		expect(container.textContent).toContain("Showing 1 of 2 saved answers");
		expect(container.textContent).toContain("desired salary");
		expect(container.textContent).not.toContain("work authorization");

		// Delete the only Number entry
		const deleteBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete desired salary"]',
		);
		await act(async () => {
			deleteBtn?.click();
		});
		const confirmDeleteBtn = Array.from(container.querySelectorAll("dialog button")).find(
			(b) => b.textContent?.trim() === "Delete",
		) as HTMLButtonElement | undefined;
		await act(async () => {
			confirmDeleteBtn?.click();
		});
		await flushMicrotasks();

		// Re-render with updated store (simulating parent state update)
		await renderView();

		// Number chip disappears, All (1) is pressed, and remaining Short text entry is visible
		expect(container.textContent).not.toContain("Number (");
		expect(findButtonByText(container, "All (1)").getAttribute("aria-pressed")).toBe("true");
		expect(container.textContent).toContain("1 saved answer");
		expect(container.textContent).toContain("work authorization");
		expect(container.textContent).not.toContain("No matches found");
	});
});

describe("dictionaryQuery pure helpers", () => {
	it("computes non-zero type counts in canonical order with plain-language labels", () => {
		const entries = [
			makeEntry({ id: "1", fieldType: "textarea" }),
			makeEntry({ id: "2", fieldType: "select" }),
			makeEntry({ id: "3", fieldType: "select" }),
			makeEntry({ id: "4", fieldType: "text" }),
		];

		expect(getDictionaryTypeCounts(entries)).toEqual([
			{ fieldType: "text", label: "Short text", count: 1 },
			{ fieldType: "select", label: "Dropdown", count: 2 },
			{ fieldType: "textarea", label: "Long text", count: 1 },
		]);
		expect(getDictionaryTypeCounts([])).toEqual([]);
	});

	it("sorts deterministically by normalizedLabel and id on ties and handles missing or invalid updatedAt", () => {
		const entries = [
			makeEntry({
				id: "b-id",
				normalizedLabel: "same label",
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: undefined,
				usageCount: 5,
			}),
			makeEntry({
				id: "a-id",
				normalizedLabel: "same label",
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "not-a-date",
				usageCount: 5,
			}),
			makeEntry({
				id: "c-id",
				normalizedLabel: "alpha label",
				createdAt: "2026-05-01T00:00:00.000Z",
				usageCount: 5,
			}),
		];

		const byRecent = filterAndSortDictionaryEntries(entries, {
			query: "",
			fieldType: "all",
			sortBy: "recent",
		});
		expect(byRecent.map((e) => e.id)).toEqual(["c-id", "a-id", "b-id"]);

		const byUsage = filterAndSortDictionaryEntries(entries, {
			query: "",
			fieldType: "all",
			sortBy: "most_used",
		});
		expect(byUsage.map((e) => e.id)).toEqual(["c-id", "a-id", "b-id"]);
	});

	it("formats count summaries for filtered, unfiltered, singular, and plural totals", () => {
		expect(formatDictionaryCountSummary(1, 1, false)).toBe("1 saved answer");
		expect(formatDictionaryCountSummary(18, 18, false)).toBe("18 saved answers");
		expect(formatDictionaryCountSummary(0, 1, true)).toBe("Showing 0 of 1 saved answer");
		expect(formatDictionaryCountSummary(5, 18, true)).toBe("Showing 5 of 18 saved answers");
	});
});
