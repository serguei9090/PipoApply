import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { ConfirmDialog } from "../../src/components/common/ConfirmDialog";
import { DataTable, type DataTableColumn } from "../../src/components/common/DataTable";
import { Input } from "../../src/components/ui/Input";
import { Modal } from "../../src/components/ui/Modal";
import { Select } from "../../src/components/ui/Select";
import { Switch } from "../../src/components/ui/Switch";
import { Textarea } from "../../src/components/ui/Textarea";
import { Toast } from "../../src/components/ui/Toast";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import { FieldAssistantCard } from "../../src/entrypoints/sidepanel/FieldAssistantCard";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { AiProvidersView } from "../../src/features/ai/components/AiProvidersView";
import { DictionaryView } from "../../src/features/dictionary/components/DictionaryView";
import { HistoryView } from "../../src/features/history/components/HistoryView";
import { AllowedSitesView } from "../../src/features/permissions/components/AllowedSitesView";
import { EducationList } from "../../src/features/profile/components/EducationList";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("WCAG 2.2 accessibility primitives and view semantics", () => {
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
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
		MutationObserver: globalThis.MutationObserver,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		CSS: globalThis.CSS,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			MouseEvent: happyWindow.MouseEvent,
			MutationObserver: happyWindow.MutationObserver,
			CSSStyleSheet: happyWindow.CSSStyleSheet,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			matchMedia: () => ({
				matches: false,
				media: "",
				addEventListener: () => {},
				removeEventListener: () => {},
			}),
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		container = document.createElement("div");
		document.body.appendChild(container);
		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container.remove();
		await localStore.clear();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("Modal uses native showModal/close, handles cancel and backdrop clicks, removes outline-none, and restores focus", async () => {
		let showModalCalls = 0;
		let closeCalls = 0;
		const origShowModal = happyWindow.HTMLDialogElement.prototype.showModal;
		const origClose = happyWindow.HTMLDialogElement.prototype.close;

		happyWindow.HTMLDialogElement.prototype.showModal = function () {
			showModalCalls += 1;
			return origShowModal.call(this);
		};
		happyWindow.HTMLDialogElement.prototype.close = function () {
			closeCalls += 1;
			return origClose.call(this);
		};

		function Harness() {
			const [open, setOpen] = useState(false);
			return (
				<div>
					<button type="button" id="opener" onClick={() => setOpen(true)}>
						Open Confirm
					</button>
					<ConfirmDialog
						open={open}
						title="Delete entry"
						message="Are you sure?"
						onConfirm={() => setOpen(false)}
						onCancel={() => setOpen(false)}
					/>
				</div>
			);
		}

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<Harness />);
			});

			const opener = container.querySelector<HTMLButtonElement>("#opener");
			expect(opener).not.toBeNull();
			opener?.focus();
			expect(document.activeElement).toBe(opener);

			await act(async () => {
				opener?.click();
			});

			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog).not.toBeNull();
			expect(showModalCalls).toBe(1);
			expect(dialog?.open).toBe(true);
			expect(dialog?.className).not.toContain("outline-none");
			expect(dialog?.className).toContain("focus-visible:outline-2");
			expect(dialog?.contains(document.activeElement)).toBe(true);

			// Clicking inside dialog content must NOT dismiss
			const messageEl = dialog?.querySelector("p");
			await act(async () => {
				messageEl?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			});
			expect(container.querySelector("dialog")).not.toBeNull();

			// Native cancel event (Escape) dismisses and restores focus to opener
			await act(async () => {
				const cancelEvent = new Event("cancel", { cancelable: true });
				dialog?.dispatchEvent(cancelEvent);
				expect(cancelEvent.defaultPrevented).toBe(true);
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(closeCalls).toBe(1);
			expect(document.activeElement).toBe(opener);

			// Reopen and dismiss via backdrop mousedown directly on <dialog>
			await act(async () => {
				opener?.click();
			});
			const reopened = container.querySelector<HTMLDialogElement>("dialog");
			expect(reopened).not.toBeNull();
			await act(async () => {
				reopened?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(closeCalls).toBe(2);
			expect(document.activeElement).toBe(opener);
		} finally {
			happyWindow.HTMLDialogElement.prototype.showModal = origShowModal;
			happyWindow.HTMLDialogElement.prototype.close = origClose;
		}
	});

	it("Modal calls close() and restores focus on unmount while open", async () => {
		let closeCalls = 0;
		const origClose = happyWindow.HTMLDialogElement.prototype.close;
		happyWindow.HTMLDialogElement.prototype.close = function () {
			closeCalls += 1;
			return origClose.call(this);
		};

		const externalButton = document.createElement("button");
		document.body.appendChild(externalButton);
		externalButton.focus();

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<Modal open title="Standalone" onClose={() => {}}>
						<p>Body</p>
					</Modal>,
				);
			});
			expect(container.querySelector("dialog")?.open).toBe(true);

			await act(async () => {
				root?.unmount();
			});
			root = null;
			expect(closeCalls).toBe(1);
			expect(document.activeElement).toBe(externalButton);
		} finally {
			externalButton.remove();
			happyWindow.HTMLDialogElement.prototype.close = origClose;
		}
	});

	it("Input, Select, Textarea, and Switch link hint/description IDs and merge caller aria-describedby", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<Input
						id="email"
						label="Email"
						hint="We never share your email."
						aria-describedby="ext-email"
					/>
					<Input
						id="email-err"
						label="Email Error"
						hint="Ignored when error active"
						error="Required field"
						aria-describedby="ext-err"
					/>
					<Select
						id="country"
						label="Country"
						hint="Select your country"
						aria-describedby="ext-country"
						options={[{ value: "us", label: "US" }]}
					/>
					<Textarea id="bio" label="Bio" hint="Keep it concise" aria-describedby="ext-bio" />
					<Switch
						id="sw-inline"
						checked={false}
						onChange={() => {}}
						label="Inline toggle"
						description="Inline description text"
						aria-describedby="ext-sw-inline"
					/>
					<Switch
						id="sw-card"
						variant="card"
						checked
						onChange={() => {}}
						label="Card toggle"
						description="Card description text"
					/>
				</div>,
			);
		});

		const emailInput = container.querySelector("#email");
		expect(emailInput?.getAttribute("aria-describedby")).toBe("ext-email email-hint");
		expect(container.querySelector("#email-hint")?.textContent).toBe("We never share your email.");

		const emailErrInput = container.querySelector("#email-err");
		expect(emailErrInput?.getAttribute("aria-describedby")).toBe("ext-err email-err-error");
		expect(container.querySelector("#email-err-error")?.textContent).toBe("Required field");
		expect(container.querySelector("#email-err-hint")).toBeNull();

		const selectEl = container.querySelector("#country");
		expect(selectEl?.getAttribute("aria-describedby")).toBe("ext-country country-hint");
		expect(container.querySelector("#country-hint")?.textContent).toBe("Select your country");

		const textareaEl = container.querySelector("#bio");
		expect(textareaEl?.getAttribute("aria-describedby")).toBe("ext-bio bio-hint");
		expect(container.querySelector("#bio-hint")?.textContent).toBe("Keep it concise");

		const swInline = container.querySelector("#sw-inline");
		expect(swInline?.getAttribute("aria-describedby")).toBe("ext-sw-inline sw-inline-description");
		expect(container.querySelector("#sw-inline-description")?.textContent).toBe(
			"Inline description text",
		);

		const swCard = container.querySelector("#sw-card");
		expect(swCard?.getAttribute("aria-describedby")).toBe("sw-card-description");
		expect(container.querySelector("#sw-card-description")?.textContent).toBe(
			"Card description text",
		);
	});

	it("DataTable sets scope='col' on all headers and manages aria-sort on sortable columns", async () => {
		interface Row {
			id: string;
			company: string;
			date: number;
		}
		const columns: DataTableColumn<Row>[] = [
			{
				key: "company",
				header: "Company",
				sortable: true,
				sortValue: (r) => r.company,
				render: (r) => r.company,
			},
			{
				key: "date",
				header: "Date",
				sortable: true,
				sortValue: (r) => r.date,
				render: (r) => String(r.date),
			},
			{
				key: "actions",
				header: "Actions",
				render: () => "Edit",
			},
		];

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<DataTable
					rows={[
						{ id: "1", company: "Beta", date: 10 },
						{ id: "2", company: "Alpha", date: 20 },
					]}
					columns={columns}
					getRowKey={(r) => r.id}
					defaultSortKey="date"
					defaultSortDir="desc"
				/>,
			);
		});

		const headers = Array.from(container.querySelectorAll("th"));
		expect(headers.length).toBe(3);
		for (const th of headers) {
			expect(th.getAttribute("scope")).toBe("col");
		}
		expect(headers[0]?.getAttribute("aria-sort")).toBe("none");
		expect(headers[1]?.getAttribute("aria-sort")).toBe("descending");
		expect(headers[2]?.getAttribute("aria-sort")).toBeNull();

		const companySortBtn = headers[0]?.querySelector("button");
		await act(async () => {
			companySortBtn?.click();
		});
		expect(headers[0]?.getAttribute("aria-sort")).toBe("ascending");
		expect(headers[1]?.getAttribute("aria-sort")).toBe("none");

		await act(async () => {
			companySortBtn?.click();
		});
		expect(headers[0]?.getAttribute("aria-sort")).toBe("descending");
	});

	it("Toast and FieldAssistantCard enforce 24x24px dismiss targets, focus-visible rings, and aria-expanded", async () => {
		const primaryField = DetectedFieldSchema.parse({
			fieldId: "f-primary",
			label: "Why do you want to join?",
			kind: "textarea",
			required: true,
			filled: true,
			selector: "#why",
			currentValue: "Great mission",
			wasFilledBySession: true,
		});
		const secondaryField = DetectedFieldSchema.parse({
			fieldId: "f-secondary",
			label: "Pronouns",
			kind: "text",
			required: false,
			filled: true,
			selector: "#pronouns",
			currentValue: "they/them",
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<Toast message="Saved" variant="success" onDismiss={() => {}} />
					<FieldAssistantCard
						fields={[primaryField, secondaryField]}
						dictionaryEntries={[]}
						lastEditedFieldId={primaryField.fieldId}
						lastEditedTick={1}
						onFocusField={() => {}}
						onSaveField={async () => ({ ok: true })}
						onAskPipo={async () => ({ ok: true })}
						onOpenAiSettings={() => {}}
					/>
				</div>,
			);
		});

		const toastDismiss = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss notification"]',
		);
		expect(toastDismiss?.className).toContain("min-h-6");
		expect(toastDismiss?.className).toContain("min-w-6");
		expect(toastDismiss?.className).toContain("focus-visible:outline-2");

		const fieldDismiss = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss field prompt"]',
		);
		expect(fieldDismiss?.className).toContain("min-h-6");
		expect(fieldDismiss?.className).toContain("min-w-6");
		expect(fieldDismiss?.className).toContain("focus-visible:outline-2");

		const disclosureBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Show filled & optional EEO"),
		);
		expect(disclosureBtn).toBeDefined();
		expect(disclosureBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(disclosureBtn?.className).toContain("focus-visible:outline-2");

		await act(async () => {
			disclosureBtn?.click();
		});
		expect(disclosureBtn?.getAttribute("aria-expanded")).toBe("true");
	});

	it("AiProvidersView separates provider selection buttons from external key links with zero nesting", async () => {
		const settings = ExtensionSettingsSchema.parse({ aiProvider: "none" });
		let latestProvider = settings.aiProvider;

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<AiProvidersView
					settings={settings}
					onSettingsChange={(next) => {
						latestProvider = next.aiProvider;
					}}
				/>,
			);
		});

		// Must have zero nested interactive links inside buttons
		expect(container.querySelectorAll("button a").length).toBe(0);
		expect(container.querySelectorAll("a button").length).toBe(0);

		const providerButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		);
		expect(providerButtons.length).toBe(5);

		const keyLinks = Array.from(
			container.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'),
		);
		expect(keyLinks.length).toBeGreaterThanOrEqual(5);

		await act(async () => {
			providerButtons[0]?.click();
		});
		await flushMicrotasks();
		expect(latestProvider).toBe("gemini");
	});

	it("DictionaryView, HistoryView, EducationList, AllowedSitesView, DashboardApp, SidePanelApp, and ContentOverlay expose required names, landmarks, and live regions", async () => {
		const dictionary = DictionaryStoreSchema.parse({});
		const history = HistoryStoreSchema.parse({});
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "555-0100",
				city: "London",
				state: "LN",
				country: "UK",
				postalCode: "SW1A",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		const settings = ExtensionSettingsSchema.parse({});

		(globalThis as Record<string, unknown>).chrome = {
			permissions: {
				getAll: async () => ({
					origins: ["https://careers.acme.com/*", "https://jobs.globex.io/*"],
				}),
				remove: async () => true,
			},
			storage: {
				onChanged: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
			runtime: {
				onMessage: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
			tabs: {
				query: async () => [{ id: 1, url: "https://boards.greenhouse.io/acme/jobs/1" }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
		};

		root = createRootFn(container);

		// DictionaryView + HistoryView + EducationList + AllowedSitesView
		await act(async () => {
			root?.render(
				<div>
					<DictionaryView dictionary={dictionary} onDictionaryChange={() => {}} />
					<HistoryView history={history} onHistoryChange={() => {}} />
					<EducationList
						items={[
							{
								id: "e1",
								school: "MIT",
								degree: "BS",
								fieldOfStudy: "CS",
								startDate: "2018",
								endDate: "2022",
								gpa: "4.0",
							},
							{
								id: "e2",
								school: "",
								degree: "MS",
								fieldOfStudy: "AI",
								startDate: "2022",
								endDate: "2024",
								gpa: "3.9",
							},
						]}
						onChange={() => {}}
					/>
					<AllowedSitesView />
				</div>,
			);
		});
		await flushMicrotasks();

		const dictSearch = container.querySelector<HTMLInputElement>(
			'input[placeholder="Search saved questions or answers..."]',
		);
		expect(dictSearch?.getAttribute("aria-label")).toBe("Search saved questions or answers");

		const historyFilter = container.querySelector<HTMLInputElement>(
			'input[placeholder="Filter by company, role, URL, ATS, or notes..."]',
		);
		expect(historyFilter?.getAttribute("aria-label")).toBe("Filter application history");

		expect(container.querySelector('button[aria-label="Remove education 1: MIT"]')).not.toBeNull();
		expect(container.querySelector('button[aria-label="Remove education 2"]')).not.toBeNull();
		expect(
			container.querySelector('button[aria-label="Revoke access for https://careers.acme.com/*"]'),
		).not.toBeNull();
		expect(
			container.querySelector('button[aria-label="Revoke access for https://jobs.globex.io/*"]'),
		).not.toBeNull();

		// DashboardApp aria-current="page"
		await localStore.setProfile(profile);
		await localStore.setDictionary(dictionary);
		await localStore.setHistory(history);
		await localStore.setSettings(settings);

		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const activeNavButtons = container.querySelectorAll('nav button[aria-current="page"]');
		expect(activeNavButtons.length).toBe(1);
		expect(activeNavButtons[0]?.textContent).toContain("Profile");

		const settingsNavBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("nav button"),
		).find((b) => b.textContent?.includes("Settings"));
		await act(async () => {
			settingsNavBtn?.click();
		});
		const nextActiveNavButtons = container.querySelectorAll('nav button[aria-current="page"]');
		expect(nextActiveNavButtons.length).toBe(1);
		expect(nextActiveNavButtons[0]?.textContent).toContain("Settings");

		// SidePanelApp h1 + role="progressbar"
		const runtimeListeners: Array<
			(
				msg: unknown,
				sender: chrome.runtime.MessageSender,
				sendResponse: (res?: unknown) => void,
			) => void
		> = [];
		((globalThis as Record<string, unknown>).chrome as Record<string, unknown>).runtime = {
			onMessage: {
				addListener: (fn: (typeof runtimeListeners)[number]) => runtimeListeners.push(fn),
				removeListener: () => {},
			},
			sendMessage: async () => ({ ok: true }),
		};

		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const h1 = container.querySelector("header h1");
		expect(h1?.textContent).toBe("PipoApply");

		// Click Fill Page (keeping sendMessage pending) then dispatch FILL_PROGRESS
		((globalThis as Record<string, unknown>).chrome as Record<string, unknown>).runtime = {
			...(((globalThis as Record<string, unknown>).chrome as Record<string, unknown>)
				.runtime as Record<string, unknown>),
			sendMessage: () => new Promise(() => {}),
		};
		const fillPageBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Fill Page"),
		);
		expect(fillPageBtn).toBeDefined();
		await act(async () => {
			fillPageBtn?.click();
		});

		await act(async () => {
			for (const listener of runtimeListeners) {
				listener(
					{ type: "FILL_PROGRESS", tabId: 1, completed: 3, total: 6, currentLabel: "Email" },
					{} as chrome.runtime.MessageSender,
					() => {},
				);
			}
		});

		const progressBar = container.querySelector('[role="progressbar"]');
		expect(progressBar).not.toBeNull();
		expect(progressBar?.getAttribute("aria-label")).toBe("Autofill progress");
		expect(progressBar?.getAttribute("aria-valuemin")).toBe("0");
		expect(progressBar?.getAttribute("aria-valuemax")).toBe("100");
		expect(progressBar?.getAttribute("aria-valuenow")).toBe("50");

		// ContentOverlayController dedicated role="status" live region separate from interactive buttons
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);
		const captured: { shadow: ShadowRoot | null } = { shadow: null };
		const origAttachShadow = happyWindow.HTMLElement.prototype.attachShadow;
		happyWindow.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const result = origAttachShadow.call(this, init);
			captured.shadow = result as unknown as ShadowRoot;
			return result;
		};
		const overlay = new ContentOverlayController({ onJumpToField: () => {} });
		await act(async () => {
			overlay.updateFillStatus(2, 5, []);
		});
		const host = document.getElementById(OVERLAY_HOST_ID);
		expect(host?.shadowRoot).toBeNull();
		const shadow = captured.shadow;
		const statusRegion = shadow?.querySelector('[role="status"][aria-live="polite"]');
		expect(statusRegion).not.toBeNull();
		expect(statusRegion?.textContent).toContain("PipoApply: 2/5 filled");
		expect(statusRegion?.querySelector("button")).toBeNull();

		const pill = shadow?.querySelector(".pipo-pill");
		expect(pill?.tagName.toLowerCase()).toBe("div");
		expect(pill?.getAttribute("aria-live")).toBeNull();
		for (const btn of Array.from(shadow?.querySelectorAll("button") ?? [])) {
			expect(btn.getAttribute("aria-live")).toBeNull();
		}

		await act(async () => {
			overlay.unmount();
		});
	});
});
