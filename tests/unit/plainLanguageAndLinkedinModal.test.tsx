import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { BUILTIN_ATS_PORTALS } from "../../src/core/permissions/originRegistry";
import {
	AtsPlatformSchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FieldKind,
	FieldKindSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { parseBackupJson } from "../../src/core/storage";
import {
	SUPPORTED_RESUME_FORMATS_TEXT,
	getAtsPlatformLabel,
	getFieldKindLabel,
} from "../../src/core/ui";
import { FieldAssistantCard } from "../../src/entrypoints/sidepanel/FieldAssistantCard";
import { DictionaryView } from "../../src/features/dictionary/components/DictionaryView";
import { HistoryView } from "../../src/features/history/components/HistoryView";
import { OnboardingWizard } from "../../src/features/onboarding/components/OnboardingWizard";
import { ProfileForm } from "../../src/features/profile/components/ProfileForm";
import { SettingsView } from "../../src/features/settings/components/SettingsView";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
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

describe("displayLabels helpers", () => {
	it("maps all 10 built-in ATS platforms and custom to formatted display labels", () => {
		expect(BUILTIN_ATS_PORTALS.length).toBe(10);
		for (const portal of BUILTIN_ATS_PORTALS) {
			expect(getAtsPlatformLabel(portal.platform)).toBe(portal.label);
		}
		expect(getAtsPlatformLabel("icims")).toBe("iCIMS");
		expect(getAtsPlatformLabel("smartrecruiters")).toBe("SmartRecruiters");
		expect(getAtsPlatformLabel("bamboohr")).toBe("BambooHR");
		expect(getAtsPlatformLabel("custom")).toBe("Custom site");

		// Verify every schema enum value resolves to a non-empty display label
		for (const platform of AtsPlatformSchema.options) {
			const label = getAtsPlatformLabel(platform);
			expect(label.length).toBeGreaterThan(0);
		}
	});

	it("maps all FieldKind and DictionaryFieldType values to plain-language labels", () => {
		const expected: Record<FieldKind, string> = {
			text: "Short text",
			textarea: "Long text",
			select: "Dropdown",
			combobox: "Searchable dropdown",
			radio: "Multiple choice",
			checkbox: "Checkbox",
			date: "Date",
			number: "Number",
			email: "Email",
			tel: "Phone",
			url: "Website",
			file: "File upload",
		};
		for (const kind of FieldKindSchema.options) {
			expect(getFieldKindLabel(kind)).toBe(expected[kind]);
		}
	});

	it("exports SUPPORTED_RESUME_FORMATS_TEXT listing PDF, DOCX, and Markdown", () => {
		expect(SUPPORTED_RESUME_FORMATS_TEXT).toBe("PDF, DOCX, or Markdown");
	});
});

describe("backupJson plain-language error messages", () => {
	it("returns plain-language error for malformed JSON while preserving diagnostic details", () => {
		const result = parseBackupJson("{ not valid json");
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toBe(
				"This file could not be read as a PipoApply backup. Please choose a valid .json backup file.",
			);
			expect(result.error).not.toContain("JSON.parse");
			expect(result.details).toBeTruthy();
		}
	});

	it("returns plain-language error for schema mismatch without raw dot-paths while preserving details", () => {
		const result = parseBackupJson(JSON.stringify({ schemaVersion: 999, profile: { bad: true } }));
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toBe("This file is not a valid PipoApply backup.");
			expect(result.error).not.toContain("schemaVersion");
			expect(result.error).not.toContain("Backup schema validation failed");
			expect(result.details).toContain("schemaVersion");
		}
	});
});

describe("plain-language UI views and LinkedIn guidance modal", () => {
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
		Event: globalThis.Event,
		CSS: globalThis.CSS,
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
			Event: happyWindow.Event,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			IS_REACT_ACT_ENVIRONMENT: true,
		});

		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;

		container = document.createElement("div");
		document.body.appendChild(container);
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container.remove();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("HistoryView shows formatted Platform labels and filters by both display name and raw slug", async () => {
		const history = HistoryStoreSchema.parse({
			entries: [
				{
					id: "entry-1",
					canonicalUrl: "https://jobs.smartrecruiters.com/acme/123",
					rawUrl: "https://jobs.smartrecruiters.com/acme/123",
					company: "Acme Corp",
					role: "Staff Engineer",
					atsPlatform: "smartrecruiters",
					status: "filled",
					createdAt: "2026-05-01T10:00:00.000Z",
					updatedAt: "2026-05-01T10:00:00.000Z",
				},
				{
					id: "entry-2",
					canonicalUrl: "https://careers.example.com/jobs/456",
					rawUrl: "https://careers.example.com/jobs/456",
					company: "Beta Labs",
					role: "Product Designer",
					atsPlatform: "custom",
					status: "saved",
					createdAt: "2026-05-02T10:00:00.000Z",
					updatedAt: "2026-05-02T10:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<HistoryView history={history} onHistoryChange={() => {}} />);
		});

		const text = container.textContent ?? "";
		expect(text).toContain("Platform");
		expect(text).toContain("SmartRecruiters");
		expect(text).toContain("Custom site");

		const searchInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Filter application history"]',
		);
		expect(searchInput?.placeholder).toBe("Filter by company, role, URL, or platform...");

		const setNativeInputValue = (input: HTMLInputElement, value: string) => {
			const setter = Object.getOwnPropertyDescriptor(
				happyWindow.HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(input, value);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		};

		// Filter by formatted display name ("Custom site")
		await act(async () => {
			if (searchInput) setNativeInputValue(searchInput, "Custom site");
		});
		expect(container.textContent).toContain("Beta Labs");
		expect(container.textContent).not.toContain("Acme Corp");

		// Filter by raw slug ("smartrecruiters")
		await act(async () => {
			if (searchInput) setNativeInputValue(searchInput, "smartrecruiters");
		});
		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).not.toContain("Beta Labs");
	});

	it("DictionaryView, DictionaryRow, and FieldAssistantCard show plain field-type labels and Question copy", async () => {
		const dictionary = DictionaryStoreSchema.parse({
			entries: [
				{
					id: "d1",
					normalizedLabel: "work arrangement preference",
					keywords: ["work", "arrangement"],
					answerValue: "Remote",
					fieldType: "combobox",
					createdAt: "2026-05-01T10:00:00.000Z",
					usageCount: 2,
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<DictionaryView dictionary={dictionary} onDictionaryChange={() => {}} />
					<FieldAssistantCard
						fields={[
							{
								fieldId: "f1",
								frameId: 0,
								name: "bio",
								id: "bio",
								automationId: "",
								label: "Tell us about yourself",
								normalizedLabel: "tell us about yourself",
								placeholder: "",
								ariaLabel: "",
								kind: "textarea",
								required: false,
								maxLength: null,
								options: [],
								currentValue: "",
								selector: "#bio",
								isEeo: false,
								isOpenEnded: true,
								filled: false,
								fillSource: "none",
							},
						]}
						dictionaryEntries={[]}
						isAutoFilling={false}
						onFocusField={() => {}}
						onConfirmField={() => {}}
						onAskPipo={async () => ({ ok: true, value: "" })}
						onSaveField={async () => ({ ok: true })}
						onOpenAiSettings={() => {}}
					/>
				</div>,
			);
		});

		const text = container.textContent ?? "";
		expect(text).toContain("Add Saved Answer");
		expect(text).toContain("recurring application questions");
		expect(text).toContain("Searchable dropdown");
		expect(text).toContain("Long text");
		expect(text).not.toContain("Add New Mapping");
		expect(text).not.toContain("combobox");
		expect(text).not.toContain("textarea");

		// Open row edit mode and verify "Question" label instead of "Normalized Question Label"
		const editBtn = findButtonByText(container, "Edit");
		await act(async () => {
			editBtn.click();
		});
		expect(container.textContent).toContain("Question");
		expect(container.textContent).not.toContain("Normalized Question Label");
	});

	it("SettingsView lists all 10 built-in job boards and OnboardingWizard lists PDF, DOCX, or Markdown", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<SettingsView
						settings={ExtensionSettingsSchema.parse({})}
						onSettingsChange={() => {}}
						onDataReloaded={async () => {}}
						quarantines={[]}
					/>
					<OnboardingWizard
						profile={CandidateProfileSchema.parse({})}
						onProfileChange={() => {}}
						onComplete={() => {}}
					/>
				</div>,
			);
		});
		await flushMicrotasks();

		const text = container.textContent ?? "";
		for (const portal of BUILTIN_ATS_PORTALS) {
			expect(text).toContain(portal.label);
		}
		expect(text).toContain("resume files");
		expect(text).not.toContain("resume PDFs");
		expect(text).toContain(SUPPORTED_RESUME_FORMATS_TEXT);
	});

	it("ProfileForm opens LinkedIn export guidance modal before opening file picker and closes on file selection", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm profile={CandidateProfileSchema.parse({})} onSaved={() => {}} />);
		});

		const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
		expect(fileInput).not.toBeNull();

		let pickerClicks = 0;
		if (fileInput) {
			fileInput.click = () => {
				pickerClicks += 1;
			};
		}

		// Modal is initially closed
		expect(container.querySelector("dialog")).toBeNull();

		// Clicking "Import from LinkedIn" opens the guidance modal without immediately clicking the file input
		const importBtn = findButtonByText(container, "Import from LinkedIn");
		await act(async () => {
			importBtn.click();
		});
		expect(pickerClicks).toBe(0);

		const dialog = container.querySelector("dialog");
		expect(dialog).not.toBeNull();
		expect(dialog?.textContent).toContain("Save to PDF");
		expect(dialog?.textContent).toContain("Data privacy");
		expect(dialog?.textContent).toContain("Get a copy of your data");

		// Clicking "Choose LinkedIn File" triggers the hidden file input
		const chooseBtn = findButtonByText(container, "Choose LinkedIn File");
		await act(async () => {
			chooseBtn.click();
		});
		expect(pickerClicks).toBe(1);

		// Selecting a file closes the modal
		if (fileInput) {
			const dt = new happyWindow.DataTransfer();
			dt.items.add(new happyWindow.File(["%PDF-1.4"], "Profile.pdf", { type: "application/pdf" }));
			Object.defineProperty(fileInput, "files", {
				value: dt.files,
				configurable: true,
			});
			await act(async () => {
				fileInput.dispatchEvent(new Event("change", { bubbles: true }));
			});
			await flushMicrotasks();
		}

		expect(container.querySelector("dialog")).toBeNull();
	});
});
