import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { act, useRef, useState } from "react";
import type { Root } from "react-dom/client";
import { ConfirmDialog } from "../../src/components/common/ConfirmDialog";
import { DataTable, type DataTableColumn } from "../../src/components/common/DataTable";
import { Button } from "../../src/components/ui/Button";
import { Checkbox } from "../../src/components/ui/Checkbox";
import { Input } from "../../src/components/ui/Input";
import { LiveStatus } from "../../src/components/ui/LiveStatus";
import { Modal, getFocusableElements, trapFocusOnTab } from "../../src/components/ui/Modal";
import { NullableBooleanField } from "../../src/components/ui/NullableBooleanField";
import { Popover } from "../../src/components/ui/Popover";
import { ProgressBar } from "../../src/components/ui/ProgressBar";
import { Select } from "../../src/components/ui/Select";
import { SideDrawer } from "../../src/components/ui/SideDrawer";
import { Switch } from "../../src/components/ui/Switch";
import { Tab, TabList, TabPanel, Tabs } from "../../src/components/ui/Tabs";
import { Textarea } from "../../src/components/ui/Textarea";
import { Toast } from "../../src/components/ui/Toast";
import { useNativeDialog } from "../../src/components/ui/useNativeDialog";
import {
	ApplicationHistoryEntrySchema,
	CandidateProfileSchema,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import { FieldAssistantCard } from "../../src/entrypoints/sidepanel/FieldAssistantCard";
import { QuickCopyProfileTab } from "../../src/entrypoints/sidepanel/QuickCopyProfileTab";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { AiProvidersView } from "../../src/features/ai/components/AiProvidersView";
import { DictionaryView } from "../../src/features/dictionary/components/DictionaryView";
import { AddJobModal } from "../../src/features/history/components/AddJobModal";
import { HistoryView } from "../../src/features/history/components/HistoryView";
import { OnboardingWizard } from "../../src/features/onboarding/components/OnboardingWizard";
import { ProfileStrengthCard } from "../../src/features/onboarding/components/ProfileStrengthCard";
import { AllowedSitesView } from "../../src/features/permissions/components/AllowedSitesView";
import { EducationList } from "../../src/features/profile/components/EducationList";
import { ExperienceList } from "../../src/features/profile/components/ExperienceList";
import { ProfileForm } from "../../src/features/profile/components/ProfileForm";
import { TabQueueView } from "../../src/features/queue/components/TabQueueView";
import { ProfileDiffView } from "../../src/features/vault/components/ProfileDiffModal";
import { ResumeUploadDropzone } from "../../src/features/vault/components/ResumeUploadDropzone";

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
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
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
			Element: happyWindow.Element,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			FocusEvent: happyWindow.FocusEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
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

		const g = globalThis as Record<string, unknown>;
		for (const [key, value] of Object.entries(originalGlobals)) {
			if (value === undefined) {
				Reflect.deleteProperty(g, key);
			} else {
				g[key] = value;
			}
		}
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

	it("useNativeDialog falls back to open attribute when showModal/close are absent, honors shouldRestoreFocus, and uses fallbackFocusRef when opener disconnects", async () => {
		const dialogProto = happyWindow.HTMLDialogElement.prototype as unknown as {
			showModal?: (() => void) | undefined;
			close?: (() => void) | undefined;
		};
		const origShowModal = dialogProto.showModal;
		const origClose = dialogProto.close;
		dialogProto.showModal = undefined;
		dialogProto.close = undefined;

		let restoreFocus = true;
		let closeCount = 0;

		function Harness() {
			const [open, setOpen] = useState(false);
			const [showOpener, setShowOpener] = useState(true);
			const dialogRef = useRef<HTMLDialogElement>(null);
			const fallbackRef = useRef<HTMLButtonElement>(null);

			useNativeDialog({
				dialogRef,
				open,
				onClose: () => {
					closeCount += 1;
					setOpen(false);
				},
				fallbackFocusRef: fallbackRef,
				shouldRestoreFocus: () => restoreFocus,
			});

			return (
				<div>
					{showOpener ? (
						<button type="button" id="hook-opener" onClick={() => setOpen(true)}>
							Open Hook Dialog
						</button>
					) : null}
					<button type="button" id="hook-fallback" ref={fallbackRef}>
						Fallback Target
					</button>
					<button type="button" id="remove-opener" onClick={() => setShowOpener(false)}>
						Remove Opener
					</button>
					{open ? (
						<dialog ref={dialogRef} tabIndex={-1}>
							<button type="button" id="hook-close" onClick={() => setOpen(false)}>
								Close
							</button>
						</dialog>
					) : null}
				</div>
			);
		}

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<Harness />);
			});

			const opener = container.querySelector<HTMLButtonElement>("#hook-opener");
			const fallback = container.querySelector<HTMLButtonElement>("#hook-fallback");
			opener?.focus();

			// Open via attribute fallback and intercept cancel event
			await act(async () => {
				opener?.click();
			});
			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog?.hasAttribute("open")).toBe(true);
			expect(document.activeElement).toBe(dialog);

			await act(async () => {
				const cancelEvent = new Event("cancel", { cancelable: true });
				dialog?.dispatchEvent(cancelEvent);
				expect(cancelEvent.defaultPrevented).toBe(true);
			});
			expect(closeCount).toBe(1);
			expect(container.querySelector("dialog")).toBeNull();
			expect(document.activeElement).toBe(opener);

			// Skip focus restoration when shouldRestoreFocus returns false
			restoreFocus = false;
			await act(async () => {
				opener?.click();
			});
			await act(async () => {
				container.querySelector<HTMLButtonElement>("#hook-close")?.click();
			});
			expect(document.activeElement).not.toBe(opener);

			// Restore to fallbackFocusRef when previousActive is disconnected
			restoreFocus = true;
			opener?.focus();
			await act(async () => {
				opener?.click();
			});
			await act(async () => {
				container.querySelector<HTMLButtonElement>("#remove-opener")?.click();
			});
			await act(async () => {
				container.querySelector<HTMLButtonElement>("#hook-close")?.click();
			});
			expect(document.activeElement).toBe(fallback);
		} finally {
			dialogProto.showModal = origShowModal;
			dialogProto.close = origClose;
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

		// Unsorted sortable column renders muted ArrowUpDown; active sorted column renders brand-colored ArrowDown; non-sortable column renders no icon
		const initialCompanyIcon = headers[0]?.querySelector("button svg");
		const initialDateIcon = headers[1]?.querySelector("button svg");
		expect(initialCompanyIcon).not.toBeNull();
		expect(initialCompanyIcon?.getAttribute("aria-hidden")).toBe("true");
		expect(initialCompanyIcon?.getAttribute("class")).toContain("lucide-arrow-up-down");
		expect(initialCompanyIcon?.getAttribute("class")).toContain("text-ink-muted");
		expect(initialDateIcon).not.toBeNull();
		expect(initialDateIcon?.getAttribute("aria-hidden")).toBe("true");
		expect(initialDateIcon?.getAttribute("class")).toContain("lucide-arrow-down");
		expect(initialDateIcon?.getAttribute("class")).toContain("text-brand");
		expect(headers[2]?.querySelector("svg")).toBeNull();

		const companySortBtn = headers[0]?.querySelector("button");
		await act(async () => {
			companySortBtn?.click();
		});
		expect(headers[0]?.getAttribute("aria-sort")).toBe("ascending");
		expect(headers[1]?.getAttribute("aria-sort")).toBe("none");
		expect(headers[0]?.querySelector("button svg")?.getAttribute("class")).toContain(
			"lucide-arrow-up",
		);
		expect(headers[0]?.querySelector("button svg")?.getAttribute("class")).toContain("text-brand");
		expect(headers[1]?.querySelector("button svg")?.getAttribute("class")).toContain(
			"lucide-arrow-up-down",
		);

		await act(async () => {
			companySortBtn?.click();
		});
		expect(headers[0]?.getAttribute("aria-sort")).toBe("descending");
		expect(headers[0]?.querySelector("button svg")?.getAttribute("class")).toContain(
			"lucide-arrow-down",
		);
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
			onboardingCompleted: true,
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
			'input[placeholder="Filter by company, role, URL, or platform..."]',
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

		const progressBar = container.querySelector(
			'[role="progressbar"][aria-label="Autofill progress"]',
		);
		expect(progressBar).not.toBeNull();
		expect(progressBar?.getAttribute("aria-label")).toBe("Autofill progress");
		expect(progressBar?.getAttribute("aria-valuemin")).toBe("0");
		expect(progressBar?.getAttribute("aria-valuemax")).toBe("100");
		expect(progressBar?.getAttribute("aria-valuenow")).toBe("50");

		const expandStrengthBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Expand profile strength"]',
		);
		if (expandStrengthBtn) {
			await act(async () => {
				expandStrengthBtn.click();
			});
		}

		const profileStrengthBar = container.querySelector(
			'[role="progressbar"][aria-label="Profile strength"]',
		);
		expect(profileStrengthBar).not.toBeNull();
		expect(profileStrengthBar?.getAttribute("aria-valuemin")).toBe("0");
		expect(profileStrengthBar?.getAttribute("aria-valuemax")).toBe("100");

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

	it("Tabs wires tablist, tabpanel, aria-controls/aria-labelledby, roving tabIndex, and Arrow/Home/End navigation", async () => {
		function TabsHarness() {
			const [tab, setTab] = useState("first");
			return (
				<Tabs value={tab} onChange={setTab} idPrefix="demo">
					<TabList aria-label="Demo tabs">
						<Tab value="first">First</Tab>
						<Tab value="second">Second</Tab>
						<Tab value="third">Third</Tab>
					</TabList>
					<TabPanel value="first">Panel One</TabPanel>
					<TabPanel value="second">Panel Two</TabPanel>
					<TabPanel value="third">Panel Three</TabPanel>
				</Tabs>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<TabsHarness />);
		});

		const tablist = container.querySelector('[role="tablist"]');
		expect(tablist?.getAttribute("aria-label")).toBe("Demo tabs");
		const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
		expect(tabs.length).toBe(3);

		expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
		expect(tabs[0]?.getAttribute("tabindex")).toBe("0");
		expect(tabs[1]?.getAttribute("aria-selected")).toBe("false");
		expect(tabs[1]?.getAttribute("tabindex")).toBe("-1");
		expect(tabs[2]?.getAttribute("tabindex")).toBe("-1");

		const panel1 = container.querySelector('[role="tabpanel"]');
		expect(panel1?.id).toBe(tabs[0]?.getAttribute("aria-controls") ?? "");
		expect(panel1?.getAttribute("aria-labelledby")).toBe(tabs[0]?.id ?? null);
		expect(panel1?.textContent).toBe("Panel One");

		tabs[0]?.focus();
		await act(async () => {
			tabs[0]?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
			);
		});
		expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
		expect(tabs[1]?.getAttribute("tabindex")).toBe("0");
		expect(tabs[0]?.getAttribute("tabindex")).toBe("-1");
		expect(document.activeElement).toBe(tabs[1] ?? null);
		expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe("Panel Two");

		await act(async () => {
			tabs[1]?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
			);
		});
		expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(tabs[2] ?? null);
		expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe("Panel Three");

		await act(async () => {
			tabs[2]?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }),
			);
		});
		expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(tabs[0] ?? null);

		await act(async () => {
			tabs[0]?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
			);
		});
		expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(tabs[2] ?? null);
	});

	it("SidePanelApp uses Tabs with linked tabpanel and keyboard switching plus focus-visible Setup Wizard", async () => {
		const incompleteProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "",
				email: "",
				country: "",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
		});
		await localStore.setProfile(incompleteProfile);
		await localStore.setDictionary(DictionaryStoreSchema.parse({}));
		await localStore.setHistory(HistoryStoreSchema.parse({}));
		await localStore.setSettings(ExtensionSettingsSchema.parse({}));

		(globalThis as Record<string, unknown>).chrome = {
			permissions: { getAll: async () => ({ origins: [] }), remove: async () => true },
			storage: { onChanged: { addListener: () => {}, removeListener: () => {} } },
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async () => ({ ok: true }),
			},
			tabs: {
				query: async () => [{ id: 1, url: "https://boards.greenhouse.io/acme/jobs/1" }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
		expect(tabs.length).toBe(2);
		expect(tabs[0]?.textContent).toBe("Autofill");
		expect(tabs[1]?.textContent).toBe("Profile");
		expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
		expect(tabs[0]?.getAttribute("tabindex")).toBe("0");
		expect(tabs[1]?.getAttribute("tabindex")).toBe("-1");

		const autofillPanel = container.querySelector('[role="tabpanel"]');
		expect(autofillPanel?.id).toBe(tabs[0]?.getAttribute("aria-controls") ?? "");
		expect(autofillPanel?.getAttribute("aria-labelledby")).toBe(tabs[0]?.id ?? null);

		const setupWizardBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Finish Setup Wizard",
		);
		expect(setupWizardBtn).toBeDefined();
		expect(setupWizardBtn?.className).toContain("focus-visible:outline-2");

		tabs[0]?.focus();
		await act(async () => {
			tabs[0]?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
			);
		});
		expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
		expect(tabs[1]?.getAttribute("tabindex")).toBe("0");
		expect(document.activeElement).toBe(tabs[1] ?? null);

		const profilePanel = container.querySelector('[role="tabpanel"]');
		expect(profilePanel?.id).toBe(tabs[1]?.getAttribute("aria-controls") ?? "");
		expect(profilePanel?.getAttribute("aria-labelledby")).toBe(tabs[1]?.id ?? null);
	});

	it("ProgressBar, LiveStatus, and Button xs enforce WCAG semantics and 24x24px targets across views", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			skills: ["TypeScript", "React"],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<ProgressBar value={140} label="Clamped progress" />
					<LiveStatus message="Saved draft" />
					<LiveStatus message="Network error" politeness="assertive" visuallyHidden={false} />
					<Button size="xs">Compact Action</Button>
					<ProfileStrengthCard profile={profile} onNavigate={() => {}} />
					<QuickCopyProfileTab profile={profile} activeVariant={null} onOpenDashboard={() => {}} />
					<ProfileDiffView
						variantName="Resume.pdf"
						diff={{
							isPopulatedProfile: true,
							hasChanges: true,
							personalDiffs: [
								{
									key: "phone",
									label: "Phone",
									kind: "added",
									currentValue: "",
									incomingValue: "555-0100",
								},
							],
							experienceDiff: {
								hasChanges: false,
								currentCount: 0,
								incomingCount: 0,
								currentPreview: [],
								incomingPreview: [],
							},
							educationDiff: {
								hasChanges: false,
								currentCount: 0,
								incomingCount: 0,
								currentPreview: [],
								incomingPreview: [],
							},
						}}
						onApply={() => {}}
						onKeepCurrent={() => {}}
					/>
				</div>,
			);
		});

		const clampedBar = container.querySelector(
			'[role="progressbar"][aria-label="Clamped progress"]',
		);
		expect(clampedBar?.getAttribute("aria-valuenow")).toBe("100");
		expect(clampedBar?.getAttribute("aria-valuemin")).toBe("0");
		expect(clampedBar?.getAttribute("aria-valuemax")).toBe("100");

		const strengthBar = container.querySelector(
			'[role="progressbar"][aria-label="Profile strength"]',
		);
		expect(strengthBar).not.toBeNull();
		expect(strengthBar?.getAttribute("aria-valuenow")).toBe("50");

		const politeStatus = container.querySelector('[role="status"][aria-live="polite"]');
		expect(politeStatus?.textContent).toBe("Saved draft");
		expect(politeStatus?.className).toContain("sr-only");

		const assertiveAlert = container.querySelector('[role="alert"][aria-live="assertive"]');
		expect(assertiveAlert?.textContent).toBe("Network error");
		expect(assertiveAlert?.className).not.toContain("sr-only");

		const compactBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Compact Action"),
		);
		expect(compactBtn?.className).toContain("min-h-6");
		expect(compactBtn?.className).toContain("min-w-6");
		expect(compactBtn?.className).toContain("focus-visible:outline-2");

		const uploadResumeAction = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button"),
		).find((b) => b.textContent?.includes("Upload Resume"));
		expect(uploadResumeAction?.className).toContain("min-h-6");
		expect(uploadResumeAction?.className).toContain("min-w-6");
		expect(uploadResumeAction?.className).toContain("focus-visible:outline-2");

		const skillCopyBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.startsWith("TypeScript"),
		);
		expect(skillCopyBtn).toBeDefined();
		expect(skillCopyBtn?.className).toContain("min-h-6");
		expect(skillCopyBtn?.className).toContain("min-w-6");
		expect(skillCopyBtn?.className).toContain("focus-visible:outline-2");

		const backBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
			b.textContent?.includes("Back to Resume Vault"),
		);
		expect(backBtn?.className).toContain("min-h-6");
		expect(backBtn?.className).toContain("min-w-6");
		expect(backBtn?.className).toContain("focus-visible:outline-2");
	});

	it("QuickCopyProfileTab announces copies via LiveStatus, uses --color-success token, and handles clipboard failures", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
			},
		});

		const copiedTexts: string[] = [];
		let shouldReject = false;
		let copyErrorCount = 0;
		const originalClipboard = navigator.clipboard;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					if (shouldReject) {
						throw new Error("Clipboard permission denied");
					}
					copiedTexts.push(text);
				},
			},
		});

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<QuickCopyProfileTab
						profile={profile}
						activeVariant={null}
						onOpenDashboard={() => {}}
						onCopyError={() => {
							copyErrorCount += 1;
						}}
					/>,
				);
			});

			// LiveStatus container must be mounted BEFORE any copy happens
			const statusRegion = container.querySelector('[role="status"][aria-live="polite"]');
			expect(statusRegion).not.toBeNull();
			expect(statusRegion?.textContent).toBe("");

			const copyBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Copy Full Name"]',
			);
			expect(copyBtn).not.toBeNull();
			expect(copyBtn?.className).toContain("focus-visible:outline-2");
			copyBtn?.focus();

			await act(async () => {
				copyBtn?.click();
				await flushMicrotasks();
			});

			expect(copiedTexts).toEqual(["Ada Lovelace"]);
			expect(statusRegion?.textContent).toBe("Copied Full Name.");
			expect(document.activeElement).toBe(copyBtn);
			expect(copyBtn?.innerHTML).toContain("text-ok");
			expect(copyBtn?.innerHTML).not.toContain("text-success");
			expect(copyErrorCount).toBe(0);

			shouldReject = true;
			const copyEmailBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Copy Email"]',
			);
			expect(copyEmailBtn).not.toBeNull();

			await act(async () => {
				copyEmailBtn?.click();
				await flushMicrotasks();
			});

			expect(statusRegion?.textContent).toBe("Could not copy Email.");
			expect(copyErrorCount).toBe(1);
		} finally {
			Object.defineProperty(navigator, "clipboard", {
				configurable: true,
				value: originalClipboard,
			});
		}
	});

	it("QuickCopyProfileTab separates copy row text from buttons, qualifies repeated entry labels, and aligns Skills Label in Name", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
			},
			workAuthorization: {
				authorizedInUS: true,
			},
			experience: [
				{
					id: "exp-1",
					company: "Analytical Engines",
					title: "Principal Programmer",
					startDate: "2022",
					endDate: "2024",
					summary: "Designed algorithms\nfor analytical engines",
				},
				{
					id: "exp-2",
					company: "Analytical Engines",
					title: "Principal Programmer",
					startDate: "2020",
					endDate: "2022",
				},
				{
					id: "exp-3",
					company: "Babbage Labs",
					title: "Research Fellow",
					startDate: "2018",
					endDate: "2020",
				},
			],
			education: [
				{
					id: "edu-1",
					school: "University of London",
					degree: "B.S.",
					startDate: "2014",
					endDate: "2018",
				},
				{
					id: "edu-2",
					school: "University of London",
					degree: "M.S.",
					startDate: "2018",
					endDate: "2020",
				},
			],
			skills: ["TypeScript", "Algorithms"],
		});

		const copiedTexts: string[] = [];
		const originalClipboard = navigator.clipboard;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					copiedTexts.push(text);
				},
			},
		});

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<QuickCopyProfileTab profile={profile} activeVariant={null} onOpenDashboard={() => {}} />,
				);
			});

			// Copy row buttons must not wrap profile values; values must be readable sibling text in <li>
			const copyFullNameBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Copy Full Name"]',
			);
			expect(copyFullNameBtn).not.toBeNull();
			expect(copyFullNameBtn?.textContent?.trim()).toBe("");
			expect(copyFullNameBtn?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
			expect(copyFullNameBtn?.className).toContain("after:absolute");
			expect(copyFullNameBtn?.className).toContain("after:inset-0");

			const fullNameRow = copyFullNameBtn?.closest("li");
			expect(fullNameRow).not.toBeNull();
			expect(fullNameRow?.textContent).toContain("Full Name");
			expect(fullNameRow?.textContent).toContain("Ada Lovelace");
			expect(fullNameRow?.className).toContain("has-[button:focus-visible]");

			// Section lists link to their h2 headings via aria-labelledby
			const contactList = fullNameRow?.closest("ul");
			expect(contactList).not.toBeNull();
			const contactHeadingId = contactList?.getAttribute("aria-labelledby");
			expect(contactHeadingId).toBeTruthy();
			const contactHeading = contactHeadingId
				? container.querySelector(`#${CSS.escape(contactHeadingId)}`)
				: null;
			expect(contactHeading?.tagName).toBe("H2");
			expect(contactHeading?.textContent).toContain("Contact & Links");

			// Experience and Education render h3 headings with aria-labelledby lists and unique context-qualified buttons
			const h3Headings = Array.from(container.querySelectorAll("h3")).map((h) =>
				h.textContent?.trim(),
			);
			expect(h3Headings).toEqual([
				"Principal Programmer · Analytical Engines",
				"Principal Programmer · Analytical Engines",
				"Research Fellow · Babbage Labs",
				"University of London",
				"University of London",
			]);

			const exp1CompanyBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Copy Company for Principal Programmer, Analytical Engines #1"]',
			);
			const exp2CompanyBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Copy Company for Principal Programmer, Analytical Engines #2"]',
			);
			const exp3CompanyBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Copy Company for Research Fellow, Babbage Labs"]',
			);
			expect(exp1CompanyBtn).not.toBeNull();
			expect(exp2CompanyBtn).not.toBeNull();
			expect(exp3CompanyBtn).not.toBeNull();

			const edu1DatesBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Copy Dates for University of London #1"]',
			);
			const edu2DatesBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Copy Dates for University of London #2"]',
			);
			expect(edu1DatesBtn).not.toBeNull();
			expect(edu2DatesBtn).not.toBeNull();

			// Entry lists link to their h3 headings via aria-labelledby
			const exp3List = exp3CompanyBtn?.closest("ul");
			const exp3HeadingId = exp3List?.getAttribute("aria-labelledby");
			expect(exp3HeadingId).toBeTruthy();
			const exp3Heading = exp3HeadingId
				? container.querySelector(`#${CSS.escape(exp3HeadingId)}`)
				: null;
			expect(exp3Heading?.tagName).toBe("H3");
			expect(exp3Heading?.textContent).toBe("Research Fellow · Babbage Labs");

			// Skills Copy All button has no static aria-label and keeps visible label at start of accessible name
			const copyAllSkillsBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.startsWith("Copy All"));
			expect(copyAllSkillsBtn).toBeDefined();
			expect(copyAllSkillsBtn?.hasAttribute("aria-label")).toBe(false);
			expect(copyAllSkillsBtn?.textContent).toBe("Copy All skills");

			await act(async () => {
				copyAllSkillsBtn?.click();
				await flushMicrotasks();
			});

			expect(copiedTexts).toEqual(["TypeScript, Algorithms"]);
			expect(copyAllSkillsBtn?.hasAttribute("aria-label")).toBe(false);
			expect(copyAllSkillsBtn?.textContent).toBe("Copied all skills");

			// Individual skill buttons keep visible skill name at start of accessible name and hide decorative icons
			const tsSkillBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.startsWith("TypeScript"),
			);
			expect(tsSkillBtn).toBeDefined();
			expect(tsSkillBtn?.hasAttribute("aria-label")).toBe(false);
			expect(tsSkillBtn?.textContent).toBe("TypeScript, copy skill");
			expect(tsSkillBtn?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

			await act(async () => {
				tsSkillBtn?.click();
				await flushMicrotasks();
			});

			expect(tsSkillBtn?.textContent).toBe("TypeScript, copied");
			expect(tsSkillBtn?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
		} finally {
			Object.defineProperty(navigator, "clipboard", {
				configurable: true,
				value: originalClipboard,
			});
		}
	});

	it("OnboardingWizard sets aria-current='step', disables unreachable steps, adds focus rings, and links required Input errors", async () => {
		const emptyProfile = CandidateProfileSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={emptyProfile}
					onProfileChange={() => {}}
					onComplete={() => {}}
				/>,
			);
		});

		const stepButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Onboarding steps"] button'),
		);
		expect(stepButtons.length).toBe(3);
		expect(stepButtons[0]?.getAttribute("aria-current")).toBe("step");
		expect(stepButtons[0]?.disabled).toBe(false);
		expect(stepButtons[1]?.getAttribute("aria-current")).toBeNull();
		expect(stepButtons[1]?.disabled).toBe(false);
		expect(stepButtons[2]?.getAttribute("aria-current")).toBeNull();
		expect(stepButtons[2]?.disabled).toBe(true);
		for (const btn of stepButtons) {
			expect(btn.className).toContain("focus-visible:outline-2");
		}

		// Move to Step 2
		await act(async () => {
			stepButtons[1]?.click();
		});
		const step2Buttons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Onboarding steps"] button'),
		);
		expect(step2Buttons[1]?.getAttribute("aria-current")).toBe("step");
		expect(step2Buttons[2]?.disabled).toBe(true);

		const getInputByLabel = (labelText: string) => {
			const label = Array.from(container.querySelectorAll("label")).find(
				(l) => l.textContent?.trim() === labelText,
			);
			const id = label?.getAttribute("for");
			return id ? container.querySelector<HTMLInputElement>(`#${id}`) : null;
		};

		const requiredLabels = ["First Name", "Last Name", "Email", "Country"];
		for (const labelText of requiredLabels) {
			const input = getInputByLabel(labelText);
			expect(input).not.toBeNull();
			expect(input?.required).toBe(true);
		}

		const saveContinueBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button"),
		).find((b) => b.textContent?.includes("Save & Continue"));
		await act(async () => {
			saveContinueBtn?.click();
		});

		for (const labelText of requiredLabels) {
			const input = getInputByLabel(labelText);
			expect(input?.getAttribute("aria-invalid")).toBe("true");
			const describedBy = input?.getAttribute("aria-describedby");
			expect(describedBy).toBeTruthy();
			const errorEl = describedBy ? container.querySelector(`#${describedBy}`) : null;
			expect(errorEl?.getAttribute("role")).toBe("alert");
			expect(errorEl?.textContent?.trim().length).toBeGreaterThan(0);
		}
	});

	it("ContentOverlayController announces AI draft success/error in shadow DOM live regions and overlay.css enforces 24x24px .pipo-pill-link", async () => {
		const overlayCssSource = readFileSync(
			resolve(process.cwd(), "src/entrypoints/overlay.css"),
			"utf-8",
		);
		const pillLinkMatch = overlayCssSource.match(/\.pipo-pill-link\s*\{([^}]+)\}/);
		expect(pillLinkMatch).not.toBeNull();
		const pillLinkRules = pillLinkMatch?.[1] ?? "";
		expect(pillLinkRules).toContain("min-height: 24px");
		expect(pillLinkRules).toContain("min-width: 24px");
		expect(pillLinkRules).toContain("display: inline-flex");
		expect(pillLinkRules).not.toContain("padding: 0;");

		const { ContentOverlayController } = await import("../../src/entrypoints/contentOverlay");
		const captured: { shadow: ShadowRoot | null } = { shadow: null };
		const origAttachShadow = happyWindow.HTMLElement.prototype.attachShadow;
		happyWindow.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const result = origAttachShadow.call(this, init);
			captured.shadow = result as unknown as ShadowRoot;
			return result;
		};

		let nextDraftResult: { ok: boolean; error?: string } = { ok: true };
		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onAskAiDraft: async () => nextDraftResult,
		});

		const focusedField = DetectedFieldSchema.parse({
			fieldId: "cover-note",
			label: "Why do you want to join?",
			kind: "textarea",
			required: true,
			filled: false,
			selector: "#cover-note",
		});

		try {
			await act(async () => {
				overlay.setAiConfigured(true);
				overlay.updateFillStatus(1, 3, [focusedField]);
				overlay.setFocusedTextField(focusedField);
			});

			const shadow = captured.shadow;
			const draftStatus = shadow?.querySelector('[data-testid="pipo-draft-status"]');
			const draftAlert = shadow?.querySelector('[data-testid="pipo-draft-alert"]');
			expect(draftStatus?.getAttribute("role")).toBe("status");
			expect(draftStatus?.getAttribute("aria-live")).toBe("polite");
			expect(draftStatus?.textContent).toBe("");
			expect(draftAlert?.getAttribute("role")).toBe("alert");
			expect(draftAlert?.getAttribute("aria-live")).toBe("assertive");
			expect(draftAlert?.textContent).toBe("");

			const askBtn = Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(b) => b.textContent?.includes("Ask Pipo"),
			);
			expect(askBtn).toBeDefined();
			expect(askBtn?.getAttribute("role")).toBeNull();
			expect(askBtn?.getAttribute("aria-live")).toBeNull();

			const dispatchTrustedClick = (el: HTMLElement) => {
				const evt = new MouseEvent("click", { bubbles: true, cancelable: true });
				Object.defineProperty(evt, "isTrusted", { value: true });
				el.dispatchEvent(evt);
			};

			// Success outcome -> role="status"
			await act(async () => {
				if (askBtn) dispatchTrustedClick(askBtn);
			});
			await flushMicrotasks();
			expect(draftStatus?.textContent).toBe("Drafted!");
			expect(draftAlert?.textContent).toBe("");

			// Error outcome -> role="alert"
			nextDraftResult = { ok: false, error: "API key missing" };
			await act(async () => {
				if (askBtn) dispatchTrustedClick(askBtn);
			});
			await flushMicrotasks();
			expect(draftAlert?.textContent).toBe("API key missing");
			expect(draftStatus?.textContent).toBe("");
		} finally {
			happyWindow.HTMLElement.prototype.attachShadow = origAttachShadow;
			await act(async () => {
				overlay.unmount();
			});
		}
	});

	it("DataTable supports headerVisuallyHidden and never sets tabIndex or aria-selected on table rows", async () => {
		interface Row {
			id: string;
			company: string;
		}
		const columns: DataTableColumn<Row>[] = [
			{ key: "company", header: "Company", render: (r) => r.company },
			{
				key: "actions",
				header: "Actions",
				headerVisuallyHidden: true,
				render: () => <button type="button">Edit</button>,
			},
		];

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<DataTable
					rows={[
						{ id: "1", company: "Stripe" },
						{ id: "2", company: "Datadog" },
					]}
					columns={columns}
					getRowKey={(r) => r.id}
					selectedRowKey="1"
				/>,
			);
		});

		const headers = Array.from(container.querySelectorAll("thead th"));
		expect(headers.length).toBe(2);
		expect(headers[1]?.getAttribute("scope")).toBe("col");
		const srOnly = headers[1]?.querySelector("span.sr-only");
		expect(srOnly?.textContent).toBe("Actions");

		const bodyRows = Array.from(container.querySelectorAll("tbody tr"));
		expect(bodyRows.length).toBe(2);
		for (const tr of bodyRows) {
			expect(tr.getAttribute("tabindex")).toBeNull();
			expect(tr.getAttribute("aria-selected")).toBeNull();
		}
		expect(bodyRows[0]?.className).toContain("bg-brand-soft");
	});

	it("SideDrawer renders semantic aside named via aria-labelledby, manages focus and Escape, guards modal dialogs, and uses fallbackFocusRef when trigger is removed", async () => {
		function DrawerHarness() {
			const [open, setOpen] = useState(false);
			const [showTrigger, setShowTrigger] = useState(true);
			const [modalOpen, setModalOpen] = useState(false);
			const fallbackRef = useRef<HTMLButtonElement>(null);

			return (
				<div>
					<button ref={fallbackRef} type="button" id="fallback-btn">
						Fallback target
					</button>
					{showTrigger ? (
						<button type="button" id="drawer-trigger" onClick={() => setOpen(true)}>
							Open drawer
						</button>
					) : null}
					<SideDrawer
						open={open}
						title="Role Details"
						subtitle="Stripe"
						closeLabel="Close detail drawer"
						fallbackFocusRef={fallbackRef}
						onClose={() => setOpen(false)}
					>
						<button type="button" id="open-nested-modal" onClick={() => setModalOpen(true)}>
							Open Modal
						</button>
						<button
							type="button"
							id="remove-trigger-and-close"
							onClick={() => {
								setShowTrigger(false);
								setOpen(false);
							}}
						>
							Delete Trigger
						</button>
					</SideDrawer>
					<Modal open={modalOpen} title="Nested Confirm" onClose={() => setModalOpen(false)}>
						<p>Confirm?</p>
					</Modal>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DrawerHarness />);
		});

		const trigger = container.querySelector<HTMLButtonElement>("#drawer-trigger");
		const fallback = container.querySelector<HTMLButtonElement>("#fallback-btn");
		expect(trigger).not.toBeNull();
		expect(fallback).not.toBeNull();

		// Open drawer -> moves focus into <aside>
		trigger?.focus();
		await act(async () => {
			trigger?.click();
		});

		const aside = container.querySelector<HTMLElement>("aside");
		expect(aside).not.toBeNull();
		const titleId = aside?.getAttribute("aria-labelledby");
		expect(titleId).toBeTruthy();
		const heading = aside?.querySelector<HTMLHeadingElement>(`h2#${CSS.escape(titleId ?? "")}`);
		expect(heading?.textContent).toBe("Role Details");
		expect(aside?.contains(document.activeElement)).toBe(true);

		// Open nested modal -> Escape must NOT close SideDrawer
		const openModalBtn = aside?.querySelector<HTMLButtonElement>("#open-nested-modal");
		await act(async () => {
			openModalBtn?.click();
		});
		expect(container.querySelector("dialog[open]")).not.toBeNull();

		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(container.querySelector("aside")).not.toBeNull();

		// Close nested modal via cancel event
		const dialog = container.querySelector<HTMLDialogElement>("dialog");
		await act(async () => {
			dialog?.dispatchEvent(new Event("cancel", { cancelable: true }));
		});
		expect(container.querySelector("dialog")).toBeNull();

		// Escape with no modal open closes SideDrawer and restores focus to trigger
		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(container.querySelector("aside")).toBeNull();
		expect(document.activeElement).toBe(trigger);

		// Reopen, remove trigger and close -> restores focus to fallbackFocusRef
		trigger?.focus();
		await act(async () => {
			trigger?.click();
		});
		const deleteTriggerBtn = container.querySelector<HTMLButtonElement>(
			"#remove-trigger-and-close",
		);
		await act(async () => {
			deleteTriggerBtn?.click();
		});
		expect(container.querySelector("aside")).toBeNull();
		expect(document.activeElement).toBe(fallback);
	});

	it("HistoryView avoids nesting interactive controls inside focusable ancestors", async () => {
		const history = HistoryStoreSchema.parse({
			entries: [
				{
					id: "h-1",
					canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
					company: "Stripe",
					role: "Staff Engineer",
					atsPlatform: "greenhouse",
					status: "saved",
					notes: "",
					jobDescription: "Role summary.",
					createdAt: "2026-02-01T00:00:00.000Z",
					updatedAt: "2026-02-02T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<HistoryView history={history} onHistoryChange={() => {}} />);
		});

		const interactiveEls = Array.from(
			container.querySelectorAll<HTMLElement>("tbody button, tbody select, tbody a"),
		);
		expect(interactiveEls.length).toBeGreaterThanOrEqual(4);
		for (const el of interactiveEls) {
			const focusableAncestor = el.parentElement?.closest(
				'button, a[href], select, input, textarea, [tabindex]:not([tabindex="-1"])',
			);
			expect(focusableAncestor).toBeNull();
		}
	});

	it("ProfileForm renders ChipRemoveButton with 24x24px targets, focus-visible rings, and aria-hidden icons for countries and skills", async () => {
		const profile = CandidateProfileSchema.parse({
			workAuthorization: {
				authorizedCountries: ["United States", "Canada"],
			},
			skills: ["TypeScript", "React"],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm profile={profile} onSaved={() => {}} />);
		});

		const countryRemoveBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove authorized country United States"]',
		);
		const skillRemoveBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove skill TypeScript"]',
		);

		for (const btn of [countryRemoveBtn, skillRemoveBtn]) {
			expect(btn).not.toBeNull();
			expect(btn?.getAttribute("type")).toBe("button");
			expect(btn?.className).toContain("min-h-6");
			expect(btn?.className).toContain("min-w-6");
			expect(btn?.className).toContain("focus-visible:outline-2");
			expect(btn?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");
			const icon = btn?.querySelector("svg");
			expect(icon).not.toBeNull();
			expect(icon?.getAttribute("aria-hidden")).toBe("true");
		}

		await act(async () => {
			countryRemoveBtn?.click();
			skillRemoveBtn?.click();
		});

		expect(
			container.querySelector('button[aria-label="Remove authorized country United States"]'),
		).toBeNull();
		expect(
			container.querySelector('button[aria-label="Remove authorized country Canada"]'),
		).not.toBeNull();
		expect(container.querySelector('button[aria-label="Remove skill TypeScript"]')).toBeNull();
		expect(container.querySelector('button[aria-label="Remove skill React"]')).not.toBeNull();
	});

	it("Modal drawer variant supports hideHeader with ariaLabel, Tab trapping, fallbackFocusRef, and shouldRestoreFocus", async () => {
		let showModalCalls = 0;
		const origShowModal = happyWindow.HTMLDialogElement.prototype.showModal;
		happyWindow.HTMLDialogElement.prototype.showModal = function () {
			showModalCalls += 1;
			return origShowModal.call(this);
		};

		function DrawerHarness() {
			const [open, setOpen] = useState(false);
			const [showTrigger, setShowTrigger] = useState(true);
			const [yieldFocus, setYieldFocus] = useState(false);
			const fallbackRef = useRef<HTMLButtonElement | null>(null);
			const customFocusRef = useRef<HTMLButtonElement | null>(null);

			return (
				<div>
					{showTrigger ? (
						<button type="button" id="drawer-trigger" onClick={() => setOpen(true)}>
							Open Drawer
						</button>
					) : null}
					<button ref={fallbackRef} type="button" id="drawer-fallback">
						Fallback Target
					</button>
					<button ref={customFocusRef} type="button" id="drawer-custom">
						Custom Target
					</button>
					<Modal
						open={open}
						variant="drawer"
						hideHeader
						ariaLabel="Mobile job details"
						fallbackFocusRef={fallbackRef}
						shouldRestoreFocus={() => !yieldFocus}
						onClose={() => setOpen(false)}
					>
						<button type="button" id="drawer-first">
							First Action
						</button>
						<button
							type="button"
							id="drawer-remove-trigger"
							onClick={() => {
								setShowTrigger(false);
								setOpen(false);
							}}
						>
							Remove Trigger & Close
						</button>
						<button
							type="button"
							id="drawer-yield-close"
							onClick={() => {
								setYieldFocus(true);
								setOpen(false);
								customFocusRef.current?.focus();
							}}
						>
							Yield Focus & Close
						</button>
					</Modal>
				</div>
			);
		}

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<DrawerHarness />);
			});

			const trigger = container.querySelector<HTMLButtonElement>("#drawer-trigger");
			const fallback = container.querySelector<HTMLButtonElement>("#drawer-fallback");
			trigger?.focus();
			await act(async () => {
				trigger?.click();
			});

			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog).not.toBeNull();
			expect(showModalCalls).toBe(1);
			expect(dialog?.getAttribute("aria-modal")).toBe("true");
			expect(dialog?.getAttribute("aria-label")).toBe("Mobile job details");
			expect(dialog?.getAttribute("aria-labelledby")).toBeNull();
			expect(dialog?.querySelector("h2")).toBeNull();
			expect(dialog?.className).toContain("fixed");
			expect(dialog?.className).toContain("right-0");

			// Tab / Shift+Tab wraps inside drawer
			const firstBtn = dialog?.querySelector<HTMLButtonElement>("#drawer-first");
			const lastBtn = dialog?.querySelector<HTMLButtonElement>("#drawer-yield-close");
			lastBtn?.focus();
			await act(async () => {
				dialog?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
				);
			});
			expect(document.activeElement).toBe(firstBtn ?? null);

			await act(async () => {
				dialog?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Tab",
						shiftKey: true,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
			expect(document.activeElement).toBe(lastBtn ?? null);

			// Escape key closes drawer and restores focus to trigger
			await act(async () => {
				dialog?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
				);
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(document.activeElement).toBe(trigger ?? null);

			// Reopen, unmount trigger, and close -> restores focus to fallbackFocusRef
			await act(async () => {
				trigger?.click();
			});
			const removeBtn = container.querySelector<HTMLButtonElement>("#drawer-remove-trigger");
			await act(async () => {
				removeBtn?.click();
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(document.activeElement).toBe(fallback ?? null);
		} finally {
			happyWindow.HTMLDialogElement.prototype.showModal = origShowModal;
		}
	});

	it("Popover wires aria-expanded and aria-controls without aria-haspopup, supports alignment, and dismisses on outside click or Escape with focus restoration", async () => {
		function PopoverHarness() {
			const [open, setOpen] = useState(false);
			return (
				<div>
					<button type="button" id="outside-btn">
						Outside
					</button>
					<Popover
						open={open}
						onOpenChange={setOpen}
						align="start"
						trigger={(triggerProps) => (
							<button {...triggerProps} type="button" id="popover-trigger">
								Options
							</button>
						)}
					>
						<p>Cache explanation text</p>
						<button type="button" id="popover-action" onClick={() => setOpen(false)}>
							Force Refresh
						</button>
					</Popover>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<PopoverHarness />);
		});

		const trigger = container.querySelector<HTMLButtonElement>("#popover-trigger");
		const outside = container.querySelector<HTMLButtonElement>("#outside-btn");
		expect(trigger).not.toBeNull();
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(trigger?.getAttribute("aria-haspopup")).toBeNull();
		expect(trigger?.getAttribute("aria-controls")).toBeNull();

		// Open popover
		await act(async () => {
			trigger?.click();
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		const panelId = trigger?.getAttribute("aria-controls") ?? "";
		expect(panelId.length).toBeGreaterThan(0);
		const panel = document.getElementById(panelId);
		expect(panel).not.toBeNull();
		expect(panel?.className).toContain("left-0");
		expect(panel?.textContent).toContain("Cache explanation text");

		// Escape closes popover and restores focus to trigger
		const innerAction = panel?.querySelector<HTMLButtonElement>("#popover-action");
		innerAction?.focus();
		expect(document.activeElement).toBe(innerAction ?? null);
		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(trigger?.getAttribute("aria-controls")).toBeNull();
		expect(document.getElementById(panelId)).toBeNull();
		expect(document.activeElement).toBe(trigger ?? null);

		// Reopen and dismiss via outside click
		await act(async () => {
			trigger?.click();
		});
		expect(trigger?.getAttribute("aria-controls")).toBe(panelId);
		expect(document.getElementById(panelId)).not.toBeNull();
		await act(async () => {
			outside?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(trigger?.getAttribute("aria-controls")).toBeNull();
		expect(document.getElementById(panelId)).toBeNull();
	});

	it("Popover stays open on non-focusable inner clicks and null-relatedTarget focusout during inner pointer press while preserving interactive controls and dismissal", async () => {
		let actionClicks = 0;

		function PopoverInnerClickHarness() {
			const [open, setOpen] = useState(false);
			const [value, setValue] = useState("");
			return (
				<div>
					<button type="button" id="inner-guard-outside">
						Outside
					</button>
					<Popover
						open={open}
						onOpenChange={setOpen}
						trigger={(triggerProps) => (
							<button {...triggerProps} type="button" id="inner-guard-trigger">
								Refresh options
							</button>
						)}
					>
						<p id="inner-guard-helper">Cached jobs are reused for 15 minutes.</p>
						<hr id="inner-guard-divider" />
						<input
							id="inner-guard-input"
							type="text"
							value={value}
							onChange={(e) => setValue(e.target.value)}
						/>
						<button
							type="button"
							id="inner-guard-action"
							onClick={() => {
								actionClicks += 1;
							}}
						>
							Force Refresh
						</button>
					</Popover>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<PopoverInnerClickHarness />);
		});

		const trigger = container.querySelector<HTMLButtonElement>("#inner-guard-trigger");
		const outside = container.querySelector<HTMLButtonElement>("#inner-guard-outside");
		expect(trigger).not.toBeNull();
		expect(trigger?.getAttribute("aria-controls")).toBeNull();

		// Open popover and focus inner action button
		await act(async () => {
			trigger?.click();
		});
		const panelId = trigger?.getAttribute("aria-controls") ?? "";
		expect(panelId.length).toBeGreaterThan(0);
		const panel = document.getElementById(panelId);
		const helperText = panel?.querySelector<HTMLParagraphElement>("#inner-guard-helper");
		const divider = panel?.querySelector<HTMLHRElement>("#inner-guard-divider");
		const innerInput = panel?.querySelector<HTMLInputElement>("#inner-guard-input");
		const innerButton = panel?.querySelector<HTMLButtonElement>("#inner-guard-action");
		expect(panel).not.toBeNull();
		expect(helperText).not.toBeNull();
		expect(divider).not.toBeNull();
		expect(innerInput).not.toBeNull();
		expect(innerButton).not.toBeNull();

		innerButton?.focus();
		expect(document.activeElement).toBe(innerButton ?? null);

		// Clicking non-focusable panel padding, <hr>, and <p> prevents default blur and keeps popover open
		for (const target of [panel, divider, helperText]) {
			const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
			await act(async () => {
				target?.dispatchEvent(mouseDown);
			});
			expect(mouseDown.defaultPrevented).toBe(true);
			expect(trigger?.getAttribute("aria-expanded")).toBe("true");
			expect(document.getElementById(panelId)).not.toBeNull();

			// Even if a browser emits focusout with relatedTarget: null during the inner pointer press, popover stays open
			await act(async () => {
				innerButton?.dispatchEvent(
					new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
				);
			});
			expect(trigger?.getAttribute("aria-expanded")).toBe("true");
			expect(document.getElementById(panelId)).not.toBeNull();

			await act(async () => {
				window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
			});
		}

		// Interactive <input> and <button> are NOT default-prevented on mousedown and remain usable
		const inputMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
		await act(async () => {
			innerInput?.dispatchEvent(inputMouseDown);
			innerInput?.focus();
		});
		expect(inputMouseDown.defaultPrevented).toBe(false);
		expect(document.activeElement).toBe(innerInput ?? null);
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		await act(async () => {
			window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
		});

		const buttonMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
		await act(async () => {
			innerButton?.dispatchEvent(buttonMouseDown);
			innerButton?.dispatchEvent(
				new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
			);
			window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
			innerButton?.click();
		});
		expect(buttonMouseDown.defaultPrevented).toBe(false);
		expect(actionClicks).toBe(1);
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");

		// focusout with relatedTarget: null stays open unconditionally; outside clicks dismiss via mousedown
		await act(async () => {
			innerButton?.dispatchEvent(
				new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
			);
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		expect(document.getElementById(panelId)).not.toBeNull();

		// Tab focusout to outside control closes popover
		await act(async () => {
			document
				.getElementById("inner-guard-action")
				?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }));
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(trigger?.getAttribute("aria-controls")).toBeNull();
		expect(document.getElementById(panelId)).toBeNull();

		// Reopen: outside mousedown and Escape still dismiss
		await act(async () => {
			trigger?.click();
		});
		await act(async () => {
			outside?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");

		await act(async () => {
			trigger?.click();
		});
		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(trigger ?? null);
	});

	it("SideDrawer uses focus({ preventScroll: true }) on open, focusKey switch, and close, and renders sticky desktop + fixed mobile slide-over backdrop classes", async () => {
		const focusCalls: Array<{ target: string; options: FocusOptions | undefined }> = [];
		const originalFocus = happyWindow.HTMLElement.prototype.focus;
		happyWindow.HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
			focusCalls.push({
				target: this.id || this.tagName.toLowerCase(),
				options,
			});
			return (originalFocus as (options?: FocusOptions) => void).call(this, options);
		};

		try {
			function ResponsiveDrawerHarness() {
				const [open, setOpen] = useState(false);
				const [focusKey, setFocusKey] = useState<string>("row-1");
				const [showTrigger, setShowTrigger] = useState(true);
				const fallbackRef = useRef<HTMLButtonElement>(null);

				return (
					<div>
						<button ref={fallbackRef} type="button" id="fallback-target">
							Fallback
						</button>
						{showTrigger ? (
							<button type="button" id="row-1-trigger" onClick={() => setOpen(true)}>
								Row 1
							</button>
						) : null}
						<button type="button" id="row-2-trigger" onClick={() => setFocusKey("row-2")}>
							Row 2
						</button>
						<button
							type="button"
							id="delete-trigger-btn"
							onClick={() => {
								setShowTrigger(false);
								setOpen(false);
							}}
						>
							Remove trigger & close
						</button>
						<SideDrawer
							open={open}
							title="Application Details"
							subtitle="Stripe"
							focusKey={focusKey}
							fallbackFocusRef={fallbackRef}
							onClose={() => setOpen(false)}
						>
							<p>Drawer body</p>
						</SideDrawer>
					</div>
				);
			}

			root = createRootFn(container);
			await act(async () => {
				root?.render(<ResponsiveDrawerHarness />);
			});

			const trigger = container.querySelector<HTMLButtonElement>("#row-1-trigger");
			const row2Trigger = container.querySelector<HTMLButtonElement>("#row-2-trigger");
			trigger?.focus();
			focusCalls.length = 0;

			// Open drawer
			await act(async () => {
				trigger?.click();
			});

			const aside = container.querySelector<HTMLElement>("aside[aria-labelledby]");
			expect(aside).not.toBeNull();
			expect(container.querySelector("dialog")).toBeNull();

			// Desktop sticky + internal scroll classes
			expect(aside?.className).toContain("sticky");
			expect(aside?.className).toContain("top-6");
			expect(aside?.className).toContain("max-h-[calc(100dvh-3rem)]");
			const body = aside?.lastElementChild as HTMLElement | null;
			expect(body?.className).toContain("overflow-y-auto");
			expect(
				focusCalls.some((c) => c.target === "aside" && c.options?.preventScroll === true),
			).toBe(true);

			// Switch focusKey while focus is outside drawer -> focuses aside with preventScroll
			row2Trigger?.focus();
			focusCalls.length = 0;
			await act(async () => {
				row2Trigger?.click();
			});
			expect(
				focusCalls.some((c) => c.target === "aside" && c.options?.preventScroll === true),
			).toBe(true);

			// Closing desktop drawer via Close button calls onClose and restores focus with preventScroll
			focusCalls.length = 0;
			const closeBtn = aside?.querySelector<HTMLButtonElement>('button[aria-label="Close drawer"]');
			await act(async () => {
				closeBtn?.click();
			});
			expect(container.querySelector("aside")).toBeNull();
			expect(
				focusCalls.some((c) => c.target === "row-2-trigger" && c.options?.preventScroll === true),
			).toBe(true);

			// Reopen, remove trigger and close -> restores fallbackFocusRef with preventScroll
			trigger?.focus();
			await act(async () => {
				trigger?.click();
			});
			focusCalls.length = 0;
			await act(async () => {
				container.querySelector<HTMLButtonElement>("#delete-trigger-btn")?.click();
			});
			expect(container.querySelector("aside")).toBeNull();
			expect(
				focusCalls.some((c) => c.target === "fallback-target" && c.options?.preventScroll === true),
			).toBe(true);
		} finally {
			happyWindow.HTMLElement.prototype.focus = originalFocus;
		}
	});

	it("DataTable skips re-sorting when columns array changes with the same active sortValue accessor and skips re-rendering under React.memo when props are stable", async () => {
		interface Item {
			id: string;
			name: string;
			score: number;
		}
		const items: Item[] = [
			{ id: "1", name: "Beta", score: 80 },
			{ id: "2", name: "Alpha", score: 95 },
		];
		const getRowKey = (row: Item) => row.id;
		let sortCalls = 0;
		const sortByScore = (row: Item) => {
			sortCalls += 1;
			return row.score;
		};
		let cellRenders = 0;

		function MemoHarness() {
			const [tick, setTick] = useState(0);
			const [colEpoch, setColEpoch] = useState(0);

			const columns: DataTableColumn<Item>[] = [
				{
					key: "name",
					header: "Name",
					render: (row) => {
						cellRenders += 1;
						return <span>{row.name}</span>;
					},
				},
				{
					key: "score",
					header: "Score",
					sortable: true,
					sortValue: sortByScore,
					render: (row) => <span>{row.score}</span>,
				},
			];
			const stableColumns = useRef(columns);
			if (colEpoch > 0) {
				stableColumns.current = columns;
			}

			return (
				<div>
					<button type="button" id="rerender-parent" onClick={() => setTick((t) => t + 1)}>
						Tick {tick}
					</button>
					<button type="button" id="recreate-cols" onClick={() => setColEpoch((e) => e + 1)}>
						Cols {colEpoch}
					</button>
					<DataTable
						rows={items}
						columns={stableColumns.current}
						getRowKey={getRowKey}
						defaultSortKey="score"
						defaultSortDir="desc"
					/>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<MemoHarness />);
		});
		expect(sortCalls).toBeGreaterThan(0);
		expect(cellRenders).toBe(2);

		// Re-rendering parent with stable props -> React.memo skips DataTable render & sort
		sortCalls = 0;
		cellRenders = 0;
		await act(async () => {
			container.querySelector<HTMLButtonElement>("#rerender-parent")?.click();
		});
		expect(cellRenders).toBe(0);
		expect(sortCalls).toBe(0);

		// Recreating columns array with the same active sortValue accessor -> zero re-sorts
		sortCalls = 0;
		await act(async () => {
			container.querySelector<HTMLButtonElement>("#recreate-cols")?.click();
		});
		expect(sortCalls).toBe(0);
	});

	it("Popover dismisses on focusout leaving container and isolates Escape when nested inside a Modal", async () => {
		function NestedPopoverModalHarness() {
			const [modalOpen, setModalOpen] = useState(true);
			const [popoverOpen, setPopoverOpen] = useState(false);

			return (
				<div>
					<Modal open={modalOpen} title="Parent Modal" onClose={() => setModalOpen(false)}>
						<div className="flex items-center gap-2">
							<Popover
								open={popoverOpen}
								onOpenChange={setPopoverOpen}
								trigger={(triggerProps) => (
									<button {...triggerProps} type="button" id="nested-popover-trigger">
										Refresh options
									</button>
								)}
							>
								<p id="nested-popover-helper">Modal popover helper text</p>
								<button type="button" id="nested-popover-action">
									Force Refresh
								</button>
							</Popover>
							<button type="button" id="next-control">
								Next Control
							</button>
						</div>
					</Modal>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<NestedPopoverModalHarness />);
		});

		const trigger = container.querySelector<HTMLButtonElement>("#nested-popover-trigger");
		const nextControl = container.querySelector<HTMLButtonElement>("#next-control");
		expect(container.querySelector("dialog")).not.toBeNull();

		// Open popover and verify focusout within container keeps it open
		await act(async () => {
			trigger?.click();
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		const forceRefreshBtn = container.querySelector<HTMLButtonElement>("#nested-popover-action");
		expect(forceRefreshBtn).not.toBeNull();

		await act(async () => {
			trigger?.dispatchEvent(
				new FocusEvent("focusout", { bubbles: true, relatedTarget: forceRefreshBtn }),
			);
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");

		// Clicking non-focusable helper text inside a Modal-nested Popover still prevents default blur despite ancestor <dialog tabIndex={-1}>
		const nestedHelper = container.querySelector<HTMLParagraphElement>("#nested-popover-helper");
		expect(nestedHelper).not.toBeNull();
		const nestedMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
		await act(async () => {
			nestedHelper?.dispatchEvent(nestedMouseDown);
			forceRefreshBtn?.dispatchEvent(
				new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
			);
			window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
		});
		expect(nestedMouseDown.defaultPrevented).toBe(true);
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");

		// Tabbing past Force Refresh to nextControl outside containerRef closes the popover
		await act(async () => {
			forceRefreshBtn?.dispatchEvent(
				new FocusEvent("focusout", { bubbles: true, relatedTarget: nextControl }),
			);
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(container.querySelector("#nested-popover-action")).toBeNull();
		expect(container.querySelector("dialog")).not.toBeNull();

		// Reopen popover inside Modal and press Escape -> closes ONLY Popover, returns focus to trigger, Modal stays open
		await act(async () => {
			trigger?.click();
		});
		const reopenedAction = container.querySelector<HTMLButtonElement>("#nested-popover-action");
		reopenedAction?.focus();
		expect(document.activeElement).toBe(reopenedAction);

		await act(async () => {
			reopenedAction?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(container.querySelector("#nested-popover-action")).toBeNull();
		expect(container.querySelector("dialog")).not.toBeNull();
		expect(document.activeElement).toBe(trigger);
	});

	it("Modal skips hidden, inert, aria-hidden, display:none, and visibility:hidden descendants during Tab trapping and supports body-first fallback focus", async () => {
		function HiddenControlsModalHarness() {
			return (
				<Modal open title="Focus Trap Modal" onClose={() => {}}>
					<button type="button" id="hidden-attr" hidden>
						Hidden attr
					</button>
					<div inert>
						<button type="button" id="inert-child">
							Inert child
						</button>
					</div>
					<div aria-hidden="true">
						<button type="button" id="aria-hidden-child">
							Aria hidden child
						</button>
					</div>
					<div style={{ display: "none" }}>
						<button type="button" id="display-none-child">
							Display none child
						</button>
					</div>
					<div style={{ visibility: "hidden" }}>
						<button type="button" id="visibility-hidden-child">
							Visibility hidden child
						</button>
					</div>
					<button type="button" id="visible-body-first">
						First visible body button
					</button>
					<button type="button" id="visible-body-last">
						Last visible body button
					</button>
				</Modal>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<HiddenControlsModalHarness />);
		});

		const dialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(dialog).not.toBeNull();

		// Without initialFocusRef, Modal focuses the first visible focusable element in body (not Close dialog or hidden buttons)
		const firstVisibleBody = container.querySelector<HTMLButtonElement>("#visible-body-first");
		const lastVisibleBody = container.querySelector<HTMLButtonElement>("#visible-body-last");
		const closeDialogBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Close dialog"]',
		);
		expect(document.activeElement).toBe(firstVisibleBody);

		// getFocusableElements only includes Close dialog + the two visible body buttons
		expect(closeDialogBtn).not.toBeNull();
		expect(firstVisibleBody).not.toBeNull();
		expect(lastVisibleBody).not.toBeNull();
		const focusable = dialog ? getFocusableElements(dialog) : [];
		expect(focusable).toEqual([
			closeDialogBtn as HTMLElement,
			firstVisibleBody as HTMLElement,
			lastVisibleBody as HTMLElement,
		]);

		// Tab from last visible button wraps to Close dialog (skipping all hidden/inert/aria-hidden buttons)
		lastVisibleBody?.focus();
		await act(async () => {
			dialog?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
			);
		});
		expect(document.activeElement).toBe(closeDialogBtn);

		// Shift+Tab from Close dialog wraps to last visible button
		await act(async () => {
			dialog?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Tab",
					shiftKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		expect(document.activeElement).toBe(lastVisibleBody);
	});

	it("AddJobModal focuses the Company input on open and destructive ConfirmDialog focuses Cancel", async () => {
		function FocusTargetsHarness() {
			const [addOpen, setAddOpen] = useState(false);
			const [confirmOpen, setConfirmOpen] = useState(false);

			return (
				<div>
					<button type="button" id="open-add-job" onClick={() => setAddOpen(true)}>
						Add Job
					</button>
					<button type="button" id="open-confirm-delete" onClick={() => setConfirmOpen(true)}>
						Delete Job
					</button>
					<AddJobModal
						open={addOpen}
						statusOptions={[{ value: "saved", label: "Saved" }]}
						resumeOptions={[{ value: "", label: "None" }]}
						onClose={() => setAddOpen(false)}
						onCreateJob={async () => true}
					/>
					<ConfirmDialog
						open={confirmOpen}
						title="Delete application"
						message="This cannot be undone."
						confirmLabel="Delete"
						cancelLabel="Cancel"
						danger
						onConfirm={() => setConfirmOpen(false)}
						onCancel={() => setConfirmOpen(false)}
					/>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<FocusTargetsHarness />);
		});

		const addTrigger = container.querySelector<HTMLButtonElement>("#open-add-job");
		addTrigger?.focus();
		await act(async () => {
			addTrigger?.click();
		});

		const companyInput = container.querySelector<HTMLInputElement>(
			'input[placeholder="e.g. Stripe"]',
		);
		expect(companyInput).not.toBeNull();
		expect(document.activeElement).toBe(companyInput);

		// Close AddJobModal and verify focus returns to trigger
		const addCloseBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Close dialog"]',
		);
		await act(async () => {
			addCloseBtn?.click();
		});
		expect(document.activeElement).toBe(addTrigger);

		// Open destructive ConfirmDialog and verify focus lands on Cancel button (not Close dialog)
		const confirmTrigger = container.querySelector<HTMLButtonElement>("#open-confirm-delete");
		confirmTrigger?.focus();
		await act(async () => {
			confirmTrigger?.click();
		});

		const cancelBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((btn) => btn.textContent?.trim() === "Cancel");
		expect(cancelBtn).not.toBeUndefined();
		expect(document.activeElement).toBe(cancelBtn ?? null);
	});

	it("SideDrawer renders native showModal <dialog> below lg, traps Tab, yields to nested modals, and transitions cleanly across lg", async () => {
		let matchesDesktop = false;
		let showModalCalls = 0;
		let closeCalls = 0;
		const changeListeners = new Set<(event: MediaQueryListEvent) => void>();
		const originalMatchMedia = happyWindow.matchMedia;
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

		const mockMatchMedia = (query: string) =>
			({
				matches: query === "(min-width: 1024px)" ? matchesDesktop : false,
				media: query,
				onchange: null,
				addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
					changeListeners.add(listener);
				},
				removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
					changeListeners.delete(listener);
				},
				dispatchEvent: () => true,
			}) as unknown as MediaQueryList;

		happyWindow.matchMedia = mockMatchMedia as unknown as typeof happyWindow.matchMedia;
		globalThis.matchMedia = mockMatchMedia;

		function MobileDrawerHarness() {
			const [open, setOpen] = useState(false);
			const [nestedOpen, setNestedOpen] = useState(false);
			const [focusKey, setFocusKey] = useState<string>("row-1");
			return (
				<div>
					<button type="button" id="outside-opener" onClick={() => setOpen(true)}>
						Open Drawer
					</button>
					<button type="button" id="switch-focus-key" onClick={() => setFocusKey("row-2")}>
						Switch Focus Key
					</button>
					<SideDrawer
						open={open}
						title="Mobile Details"
						closeLabel="Close mobile drawer"
						focusKey={focusKey}
						onClose={() => setOpen(false)}
					>
						<button type="button" id="drawer-first-body" onClick={() => setNestedOpen(true)}>
							Open Nested
						</button>
						<button type="button" id="drawer-last-body">
							Last Action
						</button>
					</SideDrawer>
					<Modal open={nestedOpen} title="Nested" onClose={() => setNestedOpen(false)}>
						<button type="button" id="nested-action">
							Nested Action
						</button>
					</Modal>
				</div>
			);
		}

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<MobileDrawerHarness />);
			});

			const opener = container.querySelector<HTMLButtonElement>("#outside-opener");
			opener?.focus();
			await act(async () => {
				opener?.click();
			});

			const mobileDialog = container.querySelector<HTMLDialogElement>("dialog[aria-labelledby]");
			expect(mobileDialog).not.toBeNull();
			expect(container.querySelector("aside")).toBeNull();
			expect(showModalCalls).toBe(1);
			expect(mobileDialog?.open).toBe(true);
			expect(mobileDialog?.getAttribute("aria-modal")).toBe("true");
			expect(mobileDialog?.contains(document.activeElement)).toBe(true);

			const closeBtn = mobileDialog?.querySelector<HTMLButtonElement>(
				'button[aria-label="Close mobile drawer"]',
			);
			const lastBtn = mobileDialog?.querySelector<HTMLButtonElement>("#drawer-last-body");
			expect(closeBtn).not.toBeNull();
			expect(lastBtn).not.toBeNull();

			// Tab on last focusable element wraps to first (close button)
			lastBtn?.focus();
			const tabForward = new KeyboardEvent("keydown", {
				key: "Tab",
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				document.dispatchEvent(tabForward);
			});
			expect(tabForward.defaultPrevented).toBe(true);
			expect(document.activeElement).toBe(closeBtn ?? null);

			// Shift+Tab on first focusable element wraps to last
			const tabBackward = new KeyboardEvent("keydown", {
				key: "Tab",
				shiftKey: true,
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				document.dispatchEvent(tabBackward);
			});
			expect(tabBackward.defaultPrevented).toBe(true);
			expect(document.activeElement).toBe(lastBtn ?? null);

			// Open nested Modal -> SideDrawer yields Tab and Escape handling
			const openNestedBtn = mobileDialog?.querySelector<HTMLButtonElement>("#drawer-first-body");
			await act(async () => {
				openNestedBtn?.click();
			});
			const openDialogs = Array.from(container.querySelectorAll<HTMLDialogElement>("dialog[open]"));
			expect(openDialogs.length).toBe(2);

			const nestedEsc = new KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				document.dispatchEvent(nestedEsc);
			});
			expect(container.querySelectorAll("dialog[open]").length).toBe(2);

			// Close nested modal via cancel
			const nestedDialog = openDialogs.find((d) => d !== mobileDialog);
			await act(async () => {
				nestedDialog?.dispatchEvent(new Event("cancel", { cancelable: true }));
			});
			expect(container.querySelectorAll("dialog[open]").length).toBe(1);

			// Resize viewport across lg (>= 1024px) while drawer is open -> closes native dialog & renders non-modal <aside>
			matchesDesktop = true;
			await act(async () => {
				for (const listener of changeListeners) {
					listener({ matches: true, media: "(min-width: 1024px)" } as MediaQueryListEvent);
				}
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(closeCalls).toBeGreaterThanOrEqual(2);
			const desktopAside = container.querySelector<HTMLElement>("aside[aria-labelledby]");
			expect(desktopAside).not.toBeNull();
			expect(desktopAside?.getAttribute("role")).toBeNull();
			expect(desktopAside?.getAttribute("aria-modal")).toBeNull();

			const desktopLastBtn = desktopAside?.querySelector<HTMLButtonElement>("#drawer-last-body");
			desktopLastBtn?.focus();
			const desktopTab = new KeyboardEvent("keydown", {
				key: "Tab",
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				document.dispatchEvent(desktopTab);
			});
			expect(desktopTab.defaultPrevented).toBe(false);

			// Resize back below lg -> native <dialog> reopens with showModal() and backdrop mousedown closes drawer & restores focus to opener
			matchesDesktop = false;
			await act(async () => {
				for (const listener of changeListeners) {
					listener({ matches: false, media: "(min-width: 1024px)" } as MediaQueryListEvent);
				}
			});
			const reopenedDialog = container.querySelector<HTMLDialogElement>("dialog[aria-labelledby]");
			expect(reopenedDialog).not.toBeNull();
			expect(reopenedDialog?.open).toBe(true);
			expect(container.querySelector("aside")).toBeNull();

			await act(async () => {
				reopenedDialog?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(document.activeElement).toBe(opener);
		} finally {
			happyWindow.matchMedia = originalMatchMedia;
			happyWindow.HTMLDialogElement.prototype.showModal = origShowModal;
			happyWindow.HTMLDialogElement.prototype.close = origClose;
		}
	});

	it("DataTable sets aria-current='true', non-color left border cue, and sr-only Selected label on selected rows without aria-selected", async () => {
		interface Row {
			id: string;
			company: string;
			role: string;
		}
		const columns: DataTableColumn<Row>[] = [
			{ key: "company", header: "Company", render: (r) => r.company },
			{ key: "role", header: "Role", render: (r) => r.role },
		];

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<DataTable
					rows={[
						{ id: "r1", company: "Stripe", role: "Frontend Engineer" },
						{ id: "r2", company: "Linear", role: "Product Engineer" },
					]}
					columns={columns}
					getRowKey={(r) => r.id}
					selectedRowKey="r1"
				/>,
			);
		});

		const bodyRows = Array.from(container.querySelectorAll("tbody tr"));
		expect(bodyRows.length).toBe(2);

		// Selected row: aria-current="true", non-color border accent, sr-only Selected cue in first cell, no aria-selected
		expect(bodyRows[0]?.getAttribute("aria-current")).toBe("true");
		expect(bodyRows[0]?.getAttribute("aria-selected")).toBeNull();
		expect(bodyRows[0]?.className).toContain("border-l-2");
		expect(bodyRows[0]?.className).toContain("border-l-brand");
		const selectedFirstCell = bodyRows[0]?.querySelector("td");
		expect(selectedFirstCell?.querySelector("span.sr-only")?.textContent).toBe("Selected");

		// Unselected row: no aria-current, no aria-selected, no sr-only Selected cue
		expect(bodyRows[1]?.getAttribute("aria-current")).toBeNull();
		expect(bodyRows[1]?.getAttribute("aria-selected")).toBeNull();
		expect(bodyRows[1]?.querySelector("span.sr-only")).toBeNull();
	});

	it("ProfileStrengthCard marks status icons aria-hidden and exposes sr-only Completed text for completed items", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			skills: ["TypeScript", "React"],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileStrengthCard profile={profile} onNavigate={() => {}} />);
		});

		const items = Array.from(container.querySelectorAll("ul li"));
		expect(items.length).toBeGreaterThan(0);

		let completedCount = 0;
		let incompleteCount = 0;
		for (const item of items) {
			const icon = item.querySelector("svg");
			expect(icon?.getAttribute("aria-hidden")).toBe("true");
			const srStatus = item.querySelector("span.sr-only");
			if (item.querySelector("span.line-through")) {
				completedCount += 1;
				expect(srStatus?.textContent).toBe(", Completed");
			} else {
				incompleteCount += 1;
				expect(srStatus).toBeNull();
			}
		}
		expect(completedCount).toBeGreaterThan(0);
		expect(incompleteCount).toBeGreaterThan(0);
	});

	it("AddJobModal marks required fields, focuses first invalid field, and prevents duplicate submission while saving", async () => {
		const setInputValue = (el: HTMLInputElement, value: string) => {
			const setter = Object.getOwnPropertyDescriptor(
				happyWindow.HTMLInputElement.prototype,
				"value",
			)?.set;
			if (setter) {
				setter.call(el, value);
			} else {
				el.value = value;
			}
			el.dispatchEvent(new Event("input", { bubbles: true }));
			el.dispatchEvent(new Event("change", { bubbles: true }));
		};

		let createCalls = 0;
		let resolveCreate: ((ok: boolean) => void) | null = null;
		let rejectCreate: ((err: Error) => void) | null = null;
		let closeCalls = 0;

		function ModalHarness() {
			const [open, setOpen] = useState(true);
			return (
				<AddJobModal
					open={open}
					statusOptions={[{ value: "saved", label: "Saved" }]}
					resumeOptions={[{ value: "", label: "No linked resume" }]}
					onClose={() => {
						closeCalls += 1;
						setOpen(false);
					}}
					onCreateJob={() => {
						createCalls += 1;
						return new Promise<boolean>((resolve, reject) => {
							resolveCreate = resolve;
							rejectCreate = reject;
						});
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ModalHarness />);
		});

		const dialog = container.querySelector<HTMLDialogElement>("dialog");
		const form = dialog?.querySelector<HTMLFormElement>("form#add-job-form");
		expect(form?.noValidate).toBe(true);

		const inputs = Array.from(dialog?.querySelectorAll<HTMLInputElement>("input") ?? []);
		const companyInput = inputs[0] as HTMLInputElement;
		const roleInput = inputs[1] as HTMLInputElement;
		const urlInput = inputs[2] as HTMLInputElement;

		// Company and Role have required attributes and visual Required badges
		expect(companyInput.required).toBe(true);
		expect(roleInput.required).toBe(true);
		expect(urlInput.required).toBe(false);
		expect(dialog?.textContent).toContain("Required");

		const saveBtn = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
			(b) => b.textContent?.trim() === "Save Job",
		) as HTMLButtonElement;
		const cancelBtn = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
			(b) => b.textContent?.trim() === "Cancel",
		) as HTMLButtonElement;
		const closeDialogBtn = dialog?.querySelector<HTMLButtonElement>(
			'button[aria-label="Close dialog"]',
		) as HTMLButtonElement;

		// 1. Submit empty -> focuses Company input
		urlInput.focus();
		await act(async () => {
			saveBtn.click();
		});
		expect(document.activeElement).toBe(companyInput);
		expect(createCalls).toBe(0);

		// 2. Fill Company only -> submit focuses Role input
		await act(async () => {
			setInputValue(companyInput, "Stripe");
		});
		urlInput.focus();
		await act(async () => {
			saveBtn.click();
		});
		expect(document.activeElement).toBe(roleInput);
		expect(createCalls).toBe(0);

		// 3. Fill Role + invalid URL -> submit focuses Job URL input
		await act(async () => {
			setInputValue(roleInput, "Staff Frontend Engineer");
			setInputValue(urlInput, "javascript:alert(1)");
		});
		companyInput.focus();
		await act(async () => {
			saveBtn.click();
		});
		expect(document.activeElement).toBe(urlInput);
		expect(createCalls).toBe(0);

		// 4. Fix URL and submit twice while in flight -> single call, disabled controls, Saving...
		await act(async () => {
			setInputValue(urlInput, "https://boards.greenhouse.io/stripe/jobs/42");
		});
		await act(async () => {
			saveBtn.click();
		});
		await act(async () => {
			form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});

		expect(createCalls).toBe(1);
		expect(saveBtn.disabled).toBe(true);
		expect(saveBtn.getAttribute("aria-busy")).toBe("true");
		expect(saveBtn.textContent?.trim()).toBe("Saving...");
		expect(cancelBtn.disabled).toBe(true);
		expect(closeDialogBtn.disabled).toBe(true);

		// Escape does not dismiss while submitting
		await act(async () => {
			dialog?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(closeCalls).toBe(0);
		expect(container.querySelector("dialog")).not.toBeNull();

		// 5. Rejecting clears busy state and keeps form input intact for retry
		await act(async () => {
			rejectCreate?.(new Error("Storage write failed"));
			await Promise.resolve();
		});
		await flushMicrotasks();

		expect(saveBtn.disabled).toBe(false);
		expect(saveBtn.getAttribute("aria-busy")).toBeNull();
		expect(saveBtn.textContent?.trim()).toBe("Save Job");
		expect(cancelBtn.disabled).toBe(false);
		expect(companyInput.value).toBe("Stripe");
		expect(roleInput.value).toBe("Staff Frontend Engineer");
		expect(container.querySelector("dialog")).not.toBeNull();

		// 6. Retry and resolve true -> closes modal
		await act(async () => {
			saveBtn.click();
		});
		expect(createCalls).toBe(2);
		await act(async () => {
			resolveCreate?.(true);
			await Promise.resolve();
		});
		await flushMicrotasks();

		expect(closeCalls).toBe(1);
		expect(container.querySelector("dialog")).toBeNull();
	});

	it("trapFocusOnTab focuses an empty container with or without preventScroll options", async () => {
		const emptyContainer = document.createElement("div");
		emptyContainer.tabIndex = -1;
		container.appendChild(emptyContainer);

		const focusCalls: Array<Array<FocusOptions | undefined>> = [];
		const origFocus = emptyContainer.focus.bind(emptyContainer);
		emptyContainer.focus = ((...args: [FocusOptions?]) => {
			focusCalls.push(args);
			origFocus(...args);
		}) as typeof emptyContainer.focus;

		// Non-Tab key is ignored
		const enterEvent = new KeyboardEvent("keydown", {
			key: "Enter",
			bubbles: true,
			cancelable: true,
		});
		trapFocusOnTab(enterEvent, emptyContainer);
		expect(enterEvent.defaultPrevented).toBe(false);
		expect(focusCalls).toHaveLength(0);

		// Without fallbackFocusOptions (Modal behavior): calls container.focus() with no arguments
		const tabWithoutOptions = new KeyboardEvent("keydown", {
			key: "Tab",
			bubbles: true,
			cancelable: true,
		});
		trapFocusOnTab(tabWithoutOptions, emptyContainer);
		expect(tabWithoutOptions.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(emptyContainer);
		expect(focusCalls).toHaveLength(1);
		expect(focusCalls[0]).toEqual([]);

		// With { preventScroll: true } (SideDrawer behavior): forwards options to container.focus
		const tabWithPreventScroll = new KeyboardEvent("keydown", {
			key: "Tab",
			shiftKey: true,
			bubbles: true,
			cancelable: true,
		});
		trapFocusOnTab(tabWithPreventScroll, emptyContainer, { preventScroll: true });
		expect(tabWithPreventScroll.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(emptyContainer);
		expect(focusCalls).toHaveLength(2);
		expect(focusCalls[1]).toEqual([{ preventScroll: true }]);

		// Modal with hideHeader and no focusable children traps Tab on the dialog element without options
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<Modal open hideHeader ariaLabel="Empty modal" onClose={() => {}}>
					<p>Read-only notice</p>
				</Modal>,
			);
		});
		const emptyDialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(emptyDialog).not.toBeNull();
		const dialogFocusCalls: Array<Array<FocusOptions | undefined>> = [];
		if (emptyDialog) {
			const origDialogFocus = emptyDialog.focus.bind(emptyDialog);
			emptyDialog.focus = ((...args: [FocusOptions?]) => {
				dialogFocusCalls.push(args);
				origDialogFocus(...args);
			}) as typeof emptyDialog.focus;
		}
		const modalTabEvent = new KeyboardEvent("keydown", {
			key: "Tab",
			bubbles: true,
			cancelable: true,
		});
		await act(async () => {
			emptyDialog?.dispatchEvent(modalTabEvent);
		});
		expect(modalTabEvent.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(emptyDialog);
		expect(dialogFocusCalls).toEqual([[]]);
	});

	it("Checkbox enforces a 24x24px minimum hit area around a 16x16px native checkbox with aria-label or visible label", async () => {
		const changes: boolean[] = [];

		function Harness() {
			const [iconOnlyChecked, setIconOnlyChecked] = useState(false);
			const [labeledChecked, setLabeledChecked] = useState(true);
			return (
				<div>
					<Checkbox
						id="cb-icon"
						aria-label="Select Senior Engineer"
						checked={iconOnlyChecked}
						onChange={(e) => {
							setIconOnlyChecked(e.target.checked);
							changes.push(e.target.checked);
						}}
					/>
					<Checkbox
						id="cb-labeled"
						label="Enhance with AI"
						accent="ai"
						checked={labeledChecked}
						onChange={(e) => setLabeledChecked(e.target.checked)}
					/>
					<Checkbox
						id="cb-disabled"
						aria-label="Disabled option"
						disabled
						checked={false}
						onChange={() => {}}
					/>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const iconInput = container.querySelector<HTMLInputElement>("#cb-icon");
		const iconLabel = iconInput?.closest("label");
		expect(iconInput?.type).toBe("checkbox");
		expect(iconInput?.getAttribute("aria-label")).toBe("Select Senior Engineer");
		expect(iconInput?.className).toContain("h-4");
		expect(iconInput?.className).toContain("w-4");
		expect(iconInput?.className).toContain("focus-visible:outline-2");
		expect(iconLabel?.getAttribute("for")).toBe("cb-icon");
		expect(iconLabel?.className).toContain("min-h-6");
		expect(iconLabel?.className).toContain("min-w-6");
		expect(iconLabel?.className).toContain("p-1");

		await act(async () => {
			iconInput?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }),
			);
		});
		expect(iconInput?.checked).toBe(true);
		expect(changes).toEqual([true]);

		const labeledInput = container.querySelector<HTMLInputElement>("#cb-labeled");
		const labeledWrapper = labeledInput?.closest("label");
		expect(labeledWrapper?.textContent).toContain("Enhance with AI");
		expect(labeledWrapper?.className).toContain("min-h-6");
		expect(labeledWrapper?.className).toContain("min-w-6");
		expect(labeledInput?.className).toContain("accent-[var(--color-ai)]");

		const disabledInput = container.querySelector<HTMLInputElement>("#cb-disabled");
		const disabledWrapper = disabledInput?.closest("label");
		expect(disabledInput?.disabled).toBe(true);
		expect(disabledWrapper?.className).toContain("cursor-not-allowed");
	});

	it("Input and Select use fluid min-h-9 py-1.5 instead of fixed h-9 for 200% text resize", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<Input id="fluid-input" label="Full Name" value="Jane Doe" onChange={() => {}} />
					<Select
						id="fluid-select"
						label="Country"
						value="US"
						onChange={() => {}}
						options={[{ value: "US", label: "United States" }]}
					/>
				</div>,
			);
		});

		const inputEl = container.querySelector<HTMLInputElement>("#fluid-input");
		const selectEl = container.querySelector<HTMLSelectElement>("#fluid-select");
		expect(inputEl?.className).toContain("min-h-9");
		expect(inputEl?.className).toContain("py-1.5");
		expect(inputEl?.className).not.toMatch(/(^|\s)h-9(\s|$)/);

		expect(selectEl?.className).toContain("min-h-9");
		expect(selectEl?.className).toContain("py-1.5");
		expect(selectEl?.className).not.toMatch(/(^|\s)h-9(\s|$)/);
	});

	it("DataTable sortable header buttons enforce min-h-6 min-w-6 for visible and headerVisuallyHidden columns", async () => {
		interface Row {
			id: string;
			name: string;
			rank: number;
		}
		const columns: DataTableColumn<Row>[] = [
			{
				key: "name",
				header: "Company",
				sortable: true,
				sortValue: (r) => r.name,
				render: (r) => r.name,
			},
			{
				key: "rank",
				header: "Rank",
				headerVisuallyHidden: true,
				sortable: true,
				sortValue: (r) => r.rank,
				render: (r) => r.rank,
			},
		];

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<DataTable
					rows={[
						{ id: "1", name: "Acme", rank: 1 },
						{ id: "2", name: "Beta", rank: 2 },
					]}
					columns={columns}
					getRowKey={(r) => r.id}
				/>,
			);
		});

		const sortButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>("thead th button"),
		);
		expect(sortButtons).toHaveLength(2);
		for (const btn of sortButtons) {
			expect(btn.className).toContain("min-h-6");
			expect(btn.className).toContain("min-w-6");
			expect(btn.className).toContain("px-1");
			expect(btn.className).toContain("py-1");
		}
		expect(sortButtons[1]?.querySelector(".sr-only")?.textContent).toBe("Rank");
	});

	it("OnboardingWizard and ProfileForm expose WCAG 1.3.5 autoComplete tokens and omit unexplained asterisks", async () => {
		const emptyProfile = CandidateProfileSchema.parse({});
		const getInputByLabel = (labelText: string) => {
			const label = Array.from(container.querySelectorAll("label")).find(
				(l) => l.textContent?.trim() === labelText,
			);
			const id = label?.getAttribute("for");
			return id ? container.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`) : null;
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={emptyProfile}
					onProfileChange={() => {}}
					onComplete={() => {}}
				/>,
			);
		});

		const step2Button = container.querySelectorAll<HTMLButtonElement>(
			'nav[aria-label="Onboarding steps"] button',
		)[1];
		await act(async () => {
			step2Button?.click();
		});

		const wizardExpectedTokens: Record<string, string> = {
			"First Name": "given-name",
			"Last Name": "family-name",
			Email: "email",
			Phone: "tel",
			City: "address-level2",
			"State / Region": "address-level1",
			Country: "country-name",
			"LinkedIn URL (optional)": "url",
		};
		for (const [labelText, token] of Object.entries(wizardExpectedTokens)) {
			const input = getInputByLabel(labelText);
			expect(input).not.toBeNull();
			expect(input?.getAttribute("autocomplete")).toBe(token);
		}
		for (const label of Array.from(container.querySelectorAll("label"))) {
			expect(label.textContent?.trim().endsWith("*")).toBe(false);
		}
		const requiredBadges = Array.from(container.querySelectorAll("span")).filter(
			(s) => s.textContent?.trim() === "Required",
		);
		expect(requiredBadges.length).toBeGreaterThanOrEqual(4);

		await act(async () => {
			root?.render(<ProfileForm profile={emptyProfile} onSaved={() => {}} />);
		});

		const profileExpectedTokens: Record<string, string> = {
			"First Name": "given-name",
			"Last Name": "family-name",
			"Preferred Name": "nickname",
			Email: "email",
			"Phone Country Code": "tel-country-code",
			Phone: "tel-national",
			"Street Address": "street-address",
			City: "address-level2",
			"State / Region": "address-level1",
			Country: "country-name",
			"Postal Code": "postal-code",
			"LinkedIn URL": "url",
			"GitHub URL": "url",
			"Portfolio URL": "url",
			"Website URL": "url",
		};
		for (const [labelText, token] of Object.entries(profileExpectedTokens)) {
			const input = getInputByLabel(labelText);
			expect(input).not.toBeNull();
			expect(input?.getAttribute("autocomplete")).toBe(token);
		}
		expect(getInputByLabel("Pronouns")?.getAttribute("autocomplete")).toBeNull();
		expect(getInputByLabel("Referral Source")?.getAttribute("autocomplete")).toBeNull();
	});

	it("ExperienceList, EducationList, ProfileDiffView, NullableBooleanField, ResumeUploadDropzone, and TabQueueView expose semantic fieldsets, legends, and linked instructions", async () => {
		root = createRootFn(container);

		// 1. ExperienceList & EducationList fieldsets with first-child legends
		await act(async () => {
			root?.render(
				<div>
					<ExperienceList
						items={[
							{
								id: "exp-1",
								title: "Engineer",
								company: "Acme",
								location: "Remote",
								startDate: "2022",
								endDate: "Present",
								current: true,
								summary: "",
								bullets: [],
							},
							{
								id: "exp-2",
								title: "Analyst",
								company: "Beta",
								location: "NYC",
								startDate: "2020",
								endDate: "2022",
								current: false,
								summary: "",
								bullets: [],
							},
						]}
						onChange={() => {}}
					/>
					<EducationList
						items={[
							{
								id: "edu-1",
								school: "MIT",
								degree: "BS",
								fieldOfStudy: "CS",
								startDate: "2016",
								endDate: "2020",
								gpa: "3.9",
							},
							{
								id: "edu-2",
								school: "Stanford",
								degree: "MS",
								fieldOfStudy: "AI",
								startDate: "2020",
								endDate: "2022",
								gpa: "4.0",
							},
						]}
						onChange={() => {}}
					/>
				</div>,
			);
		});

		const listFieldsets = Array.from(container.querySelectorAll("fieldset"));
		expect(listFieldsets).toHaveLength(4);
		expect(listFieldsets.map((fs) => fs.firstElementChild?.tagName)).toEqual([
			"LEGEND",
			"LEGEND",
			"LEGEND",
			"LEGEND",
		]);
		expect(listFieldsets.map((fs) => fs.firstElementChild?.textContent?.trim())).toEqual([
			"Role #1",
			"Role #2",
			"Education #1",
			"Education #2",
		]);

		// 2. ProfileDiffView personal diff checkboxes fieldset + legend
		await act(async () => {
			root?.render(
				<ProfileDiffView
					variantName="Resume.pdf"
					diff={{
						isPopulatedProfile: true,
						hasChanges: true,
						personalDiffs: [
							{
								key: "email",
								label: "Email",
								currentValue: "old@example.com",
								incomingValue: "new@example.com",
								kind: "changed",
							},
						],
						experienceDiff: {
							hasChanges: false,
							currentCount: 0,
							incomingCount: 0,
							currentPreview: [],
							incomingPreview: [],
						},
						educationDiff: {
							hasChanges: false,
							currentCount: 0,
							incomingCount: 0,
							currentPreview: [],
							incomingPreview: [],
						},
					}}
					onApply={() => {}}
					onKeepCurrent={() => {}}
				/>,
			);
		});

		const diffFieldset = container.querySelector("fieldset");
		expect(diffFieldset).not.toBeNull();
		expect(diffFieldset?.firstElementChild?.tagName).toBe("LEGEND");
		expect(diffFieldset?.firstElementChild?.textContent?.trim()).toBe(
			"Personal Information differences",
		);
		expect(diffFieldset?.querySelectorAll('input[type="checkbox"]').length).toBe(1);

		// 3. NullableBooleanField legend, no aria-invalid on fieldset, and description/error aria-describedby
		await act(async () => {
			root?.render(
				<div>
					<div id="desc-only">
						<NullableBooleanField
							id="nbf-desc"
							label="Relocate"
							description="Optional relocation preference."
							value={null}
							onChange={() => {}}
						/>
					</div>
					<div id="desc-and-error">
						<NullableBooleanField
							id="nbf-both"
							label="Authorized"
							description="Legal work authorization."
							error="Required selection."
							value={null}
							onChange={() => {}}
						/>
					</div>
				</div>,
			);
		});

		const descOnlyFs = container.querySelector("#desc-only fieldset");
		expect(descOnlyFs?.firstElementChild?.tagName).toBe("LEGEND");
		expect(descOnlyFs?.firstElementChild?.textContent?.trim()).toBe("Relocate");
		expect(descOnlyFs?.getAttribute("aria-invalid")).toBeNull();
		expect(descOnlyFs?.getAttribute("aria-describedby")).toBe("nbf-desc-description");
		expect(container.querySelector("#nbf-desc-description")?.textContent).toBe(
			"Optional relocation preference.",
		);

		const bothFs = container.querySelector("#desc-and-error fieldset");
		expect(bothFs?.firstElementChild?.tagName).toBe("LEGEND");
		expect(bothFs?.getAttribute("aria-invalid")).toBeNull();
		expect(bothFs?.getAttribute("aria-describedby")).toBe("nbf-both-description nbf-both-error");

		// 4. ResumeUploadDropzone linked format & 15 MB instructions + file input aria-label
		await act(async () => {
			root?.render(<ResumeUploadDropzone onFileSelected={() => {}} />);
		});

		const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
		const chooseFileBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Choose File",
		);
		expect(fileInput?.getAttribute("aria-label")).toBe("Upload resume file");
		const inputDescribedBy = fileInput?.getAttribute("aria-describedby");
		const buttonDescribedBy = chooseFileBtn?.getAttribute("aria-describedby");
		expect(inputDescribedBy).toBeTruthy();
		expect(buttonDescribedBy).toBe(inputDescribedBy);
		const dropzoneIds = (inputDescribedBy ?? "").split(/\s+/).filter(Boolean);
		expect(dropzoneIds).toHaveLength(2);
		const dropzoneTexts = dropzoneIds.map(
			(id) => container.querySelector(`#${CSS.escape(id)}`)?.textContent ?? "",
		);
		expect(dropzoneTexts[0]).toContain(".pdf, .docx, or .md");
		expect(dropzoneTexts[1]).toContain("15");

		// 5. TabQueueView Job links textarea linked to helper span
		await act(async () => {
			root?.render(<TabQueueView />);
		});
		await flushMicrotasks();

		const queueTextarea = container.querySelector<HTMLTextAreaElement>("textarea");
		expect(queueTextarea).not.toBeNull();
		const queueDescribedBy = queueTextarea?.getAttribute("aria-describedby");
		expect(queueDescribedBy).toBeTruthy();
		const queueHelper = queueDescribedBy
			? container.querySelector(`#${CSS.escape(queueDescribedBy)}`)
			: null;
		expect(queueHelper?.tagName).toBe("SPAN");
		expect(queueHelper?.textContent?.trim()).toBe(
			"Invalid lines and duplicate links are skipped automatically.",
		);
	});

	it("AddJobModal announces live duplicates via role=alert while preserving initial Company focus", async () => {
		const setInputValue = (el: HTMLInputElement, value: string) => {
			const setter = Object.getOwnPropertyDescriptor(
				happyWindow.HTMLInputElement.prototype,
				"value",
			)?.set;
			if (setter) {
				setter.call(el, value);
			} else {
				el.value = value;
			}
			el.dispatchEvent(new Event("input", { bubbles: true }));
			el.dispatchEvent(new Event("change", { bubbles: true }));
		};

		const existingEntries = [
			ApplicationHistoryEntrySchema.parse({
				id: "dup-saved-1",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/999",
				rawUrl: "https://boards.greenhouse.io/stripe/jobs/999",
				jobKey: "greenhouse:stripe:999",
				roleFingerprint: "stripe::frontend engineer",
				company: "Stripe",
				role: "Frontend Engineer",
				atsPlatform: "greenhouse",
				status: "saved",
				createdAt: "2026-12-10T00:00:00.000Z",
				updatedAt: "2026-12-10T00:00:00.000Z",
			}),
		];

		const openedIds: string[] = [];
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<AddJobModal
					open
					statusOptions={[{ value: "saved", label: "Saved" }]}
					resumeOptions={[{ value: "", label: "No linked resume" }]}
					existingEntries={existingEntries}
					onClose={() => {}}
					onCreateJob={async () => true}
					onOpenExisting={(entryId) => {
						openedIds.push(entryId);
					}}
					onMergeExisting={async () => true}
				/>,
			);
		});

		const dialog = container.querySelector<HTMLDialogElement>("dialog") as HTMLDialogElement;
		const inputs = Array.from(dialog.querySelectorAll<HTMLInputElement>("input"));
		const companyInput = inputs[0] as HTMLInputElement;
		const urlInput = inputs[2] as HTMLInputElement;

		// Initial focus lands on Company input and no alert is shown before matching input
		expect(document.activeElement).toBe(companyInput);
		expect(dialog.querySelector('[role="alert"]')).toBeNull();

		// Typing matching URL renders role="alert" banner with Open Existing and Merge & Update
		await act(async () => {
			setInputValue(urlInput, "https://boards.greenhouse.io/stripe/jobs/999");
		});
		const alertEl = dialog.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("Duplicate Application Detected");

		const openExistingBtn = Array.from(
			alertEl?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.trim() === "Open Existing");
		expect(openExistingBtn).toBeDefined();
		await act(async () => {
			openExistingBtn?.click();
		});
		expect(openedIds).toEqual(["dup-saved-1"]);
	});
});
