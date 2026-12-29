import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import {
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	SCHEMA_VERSION,
} from "../../src/core/schema";
import { type QuarantineSnapshot, localStore } from "../../src/core/storage";
import { CoverLetterCard } from "../../src/entrypoints/sidepanel/CoverLetterCard";
import {
	AiProvidersView,
	type AiTestConnectionResult,
} from "../../src/features/ai/components/AiProvidersView";
import { OllamaCorsHelper } from "../../src/features/ai/components/OllamaCorsHelper";
import { invalidateProviderModelCatalog } from "../../src/features/ai/modelCatalogCache";
import { DictionaryView } from "../../src/features/dictionary/components/DictionaryView";
import { HistoryView } from "../../src/features/history/components/HistoryView";
import { ProfileForm } from "../../src/features/profile/components/ProfileForm";
import {
	QuarantineBanner,
	QuarantineRecoverySection,
} from "../../src/features/settings/components/QuarantineRecovery";
import { ResumeUploadDropzone } from "../../src/features/vault/components/ResumeUploadDropzone";

function setControlValue(
	control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
	value: string,
) {
	const proto =
		control instanceof window.HTMLSelectElement
			? window.HTMLSelectElement.prototype
			: control instanceof window.HTMLTextAreaElement
				? window.HTMLTextAreaElement.prototype
				: window.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (setter) {
		setter.call(control, value);
	} else {
		control.value = value;
	}
	control.dispatchEvent(new window.Event("input", { bubbles: true }));
	control.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const button = Array.from(container.querySelectorAll("button")).find(
		(btn) => btn.textContent?.trim() === text,
	);
	if (!button) {
		const available = Array.from(container.querySelectorAll("button"))
			.map((b) => b.textContent?.trim())
			.join(", ");
		throw new Error(`Button "${text}" not found. Available: ${available}`);
	}
	return button;
}

function assertNoInteractiveControlsInLiveContainers(container: HTMLElement) {
	const containers = Array.from(container.querySelectorAll('output, [role="alert"]'));
	for (const el of containers) {
		const interactive = el.querySelectorAll("button, a[href], input, select, textarea, dialog");
		expect(interactive.length).toBe(0);
	}
}

async function waitMs(ms: number) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

describe("LiveStatus workflows and isolated interactive containers", () => {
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

	const originalLocalStore = {
		exportQuarantineJson: localStore.exportQuarantineJson,
		dismissQuarantine: localStore.dismissQuarantine,
		setSettings: localStore.setSettings,
	};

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

		Object.assign(localStore, originalLocalStore);
		Object.assign(globalThis, originalGlobals);
	});

	it("ResumeUploadDropzone announces parsing start and completion in a persistent polite LiveStatus without moving focus", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(<ResumeUploadDropzone loading={false} onFileSelected={() => {}} />);
		});

		const liveRegion = container.querySelector('[role="status"][aria-live="polite"]');
		expect(liveRegion).not.toBeNull();
		expect(liveRegion?.textContent).toBe("");

		const chooseBtn = findButtonByText(container, "Choose File");
		chooseBtn.focus();
		expect(document.activeElement).toBe(chooseBtn);

		await act(async () => {
			root?.render(
				<ResumeUploadDropzone loading={true} enhanceWithAi={true} onFileSelected={() => {}} />,
			);
		});
		expect(container.querySelector('[role="status"][aria-live="polite"]')).toBe(liveRegion);
		expect(liveRegion?.textContent).toBe("Parsing & enhancing resume with AI...");

		await act(async () => {
			root?.render(
				<ResumeUploadDropzone loading={false} enhanceWithAi={true} onFileSelected={() => {}} />,
			);
		});
		expect(liveRegion?.textContent).toBe("Resume parsing complete.");
	});

	it("DictionaryView mounts a persistent polite LiveStatus and debounces search filter count and empty-result announcements", async () => {
		const store = DictionaryStoreSchema.parse({
			entries: [
				{
					id: "d-1",
					normalizedLabel: "desired salary",
					keywords: ["desired", "salary"],
					answerValue: "150000",
					fieldType: "number",
					createdAt: "2026-12-01T00:00:00.000Z",
					usageCount: 2,
				},
				{
					id: "d-2",
					normalizedLabel: "work authorization",
					keywords: ["work", "authorization"],
					answerValue: "Yes",
					fieldType: "text",
					createdAt: "2026-12-02T00:00:00.000Z",
					usageCount: 1,
				},
			],
		});

		root = createRootFn(container);
		// Mounted persistently even when empty
		await act(async () => {
			root?.render(
				<DictionaryView
					dictionary={DictionaryStoreSchema.parse({ entries: [] })}
					onDictionaryChange={() => {}}
				/>,
			);
		});
		const persistentStatus = container.querySelector('[role="status"][aria-live="polite"]');
		expect(persistentStatus).not.toBeNull();
		expect(persistentStatus?.textContent).toBe("");

		await act(async () => {
			root?.render(<DictionaryView dictionary={store} onDictionaryChange={() => {}} />);
		});
		const liveStatus = container.querySelector('[role="status"][aria-live="polite"]');
		expect(liveStatus).toBe(persistentStatus);
		expect(liveStatus?.textContent).toBe("2 saved answers");

		const searchInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Search saved questions or answers"]',
		);
		expect(searchInput).not.toBeNull();

		await act(async () => {
			if (searchInput) setControlValue(searchInput, "nomatch-xyz");
		});
		// Debounced: should NOT announce immediately on keystroke
		expect(liveStatus?.textContent).toBe("2 saved answers");

		await waitMs(350);
		expect(liveStatus?.textContent).toBe("Showing 0 of 2 saved answers. No matches found.");
	});

	it("HistoryView announces debounced search counts, status filter updates, and empty-result transitions via persistent LiveStatus", async () => {
		const history = HistoryStoreSchema.parse({
			entries: [
				{
					id: "h-1",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/1",
					company: "Acme Corp",
					role: "Staff Engineer",
					atsPlatform: "greenhouse",
					status: "submitted",
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-01T00:00:00.000Z",
				},
				{
					id: "h-2",
					canonicalUrl: "https://jobs.lever.co/beta/2",
					company: "Beta Labs",
					role: "Frontend Engineer",
					atsPlatform: "lever",
					status: "interview",
					createdAt: "2026-12-02T00:00:00.000Z",
					updatedAt: "2026-12-02T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<HistoryView history={history} onHistoryChange={() => {}} />);
		});

		const liveStatus = container.querySelector('[role="status"][aria-live="polite"]');
		expect(liveStatus).not.toBeNull();
		expect(liveStatus?.textContent).toBe("");

		const statusSelect = container.querySelector<HTMLSelectElement>(
			'select[aria-label="Filter by status"]',
		);
		expect(statusSelect).not.toBeNull();
		await act(async () => {
			if (statusSelect) setControlValue(statusSelect, "interview");
		});
		expect(liveStatus?.textContent).toBe("Showing 1 of 2 applications.");

		const searchInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Filter application history"]',
		);
		expect(searchInput).not.toBeNull();
		await act(async () => {
			if (searchInput) setControlValue(searchInput, "nonexistent");
		});
		// Debounced on search input
		expect(liveStatus?.textContent).toBe("Showing 1 of 2 applications.");

		await waitMs(350);
		expect(liveStatus?.textContent).toBe("No matching applications. Showing 0 of 2 applications.");
	});

	it("AiProvidersView announces model loading and catalog syncing states in a persistent polite LiveStatus", async () => {
		invalidateProviderModelCatalog("openrouter");
		localStore.setSettings = async () => {};

		let resolveTest: ((res: AiTestConnectionResult) => void) | null = null;
		const onTestConnection = () =>
			new Promise<AiTestConnectionResult>((resolve) => {
				resolveTest = resolve;
			});

		const settings = ExtensionSettingsSchema.parse({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "sk-or-test" },
			models: { openrouter: "google/gemini-2.5-flash" },
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<AiProvidersView
					settings={settings}
					onSettingsChange={() => {}}
					onTestConnection={onTestConnection}
				/>,
			);
		});

		const liveStatus = container.querySelector('[role="status"][aria-live="polite"]');
		expect(liveStatus).not.toBeNull();
		// Auto-fetches on mount when API key is configured
		expect(liveStatus?.textContent).toBe("Loading available models from your provider...");

		await act(async () => {
			resolveTest?.({
				ok: true,
				models: ["google/gemini-2.5-flash", "openai/gpt-4o-mini"],
			});
			await Promise.resolve();
		});
		expect(liveStatus?.textContent).toBe("Loaded 2 available models.");

		// Trigger manual refresh while catalog is already populated -> announces syncing state
		const testBtn = findButtonByText(container, "Test & Refresh Models");
		await act(async () => {
			testBtn.click();
			await Promise.resolve();
		});
		expect(liveStatus?.textContent).toBe("Syncing model catalog...");

		await act(async () => {
			resolveTest?.({
				ok: true,
				models: ["google/gemini-2.5-flash", "openai/gpt-4o-mini", "anthropic/claude-3.5-sonnet"],
			});
			await Promise.resolve();
		});
		expect(liveStatus?.textContent).toBe("Loaded 3 available models.");
	});

	it("CoverLetterCard announces pending tone changes and draft replacement in persistent LiveStatus while keeping Undo and Dismiss outside", async () => {
		let callCount = 0;
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<CoverLetterCard
					aiConfigured={true}
					hasActiveTab={true}
					defaultExpanded={true}
					onGenerate={async (tone) => {
						callCount += 1;
						return { ok: true, text: `Draft #${callCount} (${tone})` };
					}}
					onAttachPdf={async () => ({ ok: true })}
					onFillTextBox={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
				/>,
			);
		});

		const liveStatus = container.querySelector('[role="status"][aria-live="polite"]');
		expect(liveStatus).not.toBeNull();
		expect(liveStatus?.textContent).toBe("");

		await act(async () => {
			findButtonByText(container, "Generate Cover Letter").click();
			await Promise.resolve();
		});

		// Switch tone -> polite LiveStatus announces pending tone change
		await act(async () => {
			findButtonByText(container, "Concise").click();
		});
		expect(liveStatus?.textContent).toBe("Tone switched to Concise — click Regenerate to apply.");

		// Regenerate -> replaces draft and announces replacement while keeping Undo/Dismiss outside LiveStatus
		await act(async () => {
			findButtonByText(container, "Regenerate").click();
			await Promise.resolve();
		});
		expect(liveStatus?.textContent).toBe("Draft replaced. Use Undo to restore the previous draft.");

		const undoBtn = findButtonByText(container, "Undo");
		const dismissBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss undo notice"]',
		);
		expect(undoBtn.closest('[role="status"], [role="alert"], output')).toBeNull();
		expect(dismissBtn?.closest('[role="status"], [role="alert"], output')).toBeNull();

		await act(async () => {
			undoBtn.click();
		});
		expect(liveStatus?.textContent).toBe("Previous draft restored.");
	});

	it("ProfileForm announces chip additions/removals (including repeats) and renders zero <output> wrappers around interactive banners", async () => {
		const initialProfile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "+1-555-0100",
				city: "London",
				state: "LN",
				country: "United Kingdom",
				postalCode: "SW1A",
			},
		});

		function Harness() {
			const [profile, setProfile] = useState(initialProfile);
			return (
				<>
					<button
						type="button"
						onClick={() =>
							setProfile((prev) => ({
								...prev,
								personal: { ...prev.personal, city: "Cambridge" },
							}))
						}
					>
						Trigger Background Update
					</button>
					<ProfileForm profile={profile} onSaved={setProfile} />
				</>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		// Add skill chip
		const skillInput = container.querySelector<HTMLInputElement>(
			'input[placeholder*="TypeScript"]',
		);
		expect(skillInput).not.toBeNull();
		await act(async () => {
			if (skillInput) setControlValue(skillInput, "TypeScript");
		});
		const addSkillBtn = findButtonByText(container, "Add Skill");
		await act(async () => {
			addSkillBtn.click();
		});

		const statusTexts = () =>
			Array.from(container.querySelectorAll('[role="status"][aria-live="polite"]')).map(
				(el) => el.textContent ?? "",
			);
		expect(statusTexts()).toContain("Added skill: TypeScript.");
		expect(statusTexts()).toContain("You have unsaved profile changes.");

		// Add and remove an authorized country chip
		const countryInput = container.querySelector<HTMLInputElement>('input[placeholder*="Canada"]');
		expect(countryInput).not.toBeNull();
		await act(async () => {
			if (countryInput) setControlValue(countryInput, "Canada");
		});
		await act(async () => {
			findButtonByText(container, "Add Country").click();
		});
		expect(statusTexts()).toContain("Added authorized country: Canada.");

		const removeCountryBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove authorized country Canada"]',
		);
		await act(async () => {
			removeCountryBtn?.click();
		});
		expect(statusTexts()).toContain("Removed authorized country: Canada.");

		// Trigger background update while dirty
		await act(async () => {
			findButtonByText(container, "Trigger Background Update").click();
		});
		expect(statusTexts()).toContain(
			"Profile data was updated in the background. Your unsaved edits are still intact.",
		);

		// Zero <output> elements in ProfileForm and no interactive controls inside <output> or [role="alert"]
		expect(container.querySelectorAll("output").length).toBe(0);
		assertNoInteractiveControlsInLiveContainers(container);

		// Remove skill chip
		const removeSkillBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove skill TypeScript"]',
		);
		await act(async () => {
			removeSkillBtn?.click();
		});
		expect(statusTexts()).toContain("Removed skill: TypeScript.");

		// Re-add identical skill to verify repeat-safe announcement
		await act(async () => {
			if (skillInput) setControlValue(skillInput, "TypeScript");
		});
		await act(async () => {
			addSkillBtn.click();
		});
		await waitMs(10);
		expect(statusTexts()).toContain("Added skill: TypeScript.");
	});

	it("QuarantineBanner and QuarantineRecoverySection isolate interactive controls from assertive LiveStatus alerts", async () => {
		const snapshot: QuarantineSnapshot = {
			key: "profile",
			quarantinedAt: "2026-05-01T12:00:00.000Z",
			schemaVersion: SCHEMA_VERSION,
			rawPayload: { personal: { email: 123 } },
			issues: [{ path: "personal.email", message: "Expected string" }],
		};

		localStore.exportQuarantineJson = async () => {
			throw new Error("Disk full");
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<QuarantineBanner
						quarantines={[snapshot]}
						onQuarantinesChanged={async () => {}}
						onOpenSettings={() => {}}
					/>
					<QuarantineRecoverySection
						quarantines={[snapshot]}
						onQuarantinesChanged={async () => {}}
					/>
				</div>,
			);
		});

		const bannerSection = container.querySelector('section[aria-label="Data recovery notice"]');
		expect(bannerSection).not.toBeNull();
		expect(bannerSection?.getAttribute("role")).toBeNull();
		assertNoInteractiveControlsInLiveContainers(container);

		// Trigger export error in QuarantineBanner and QuarantineRecoverySection
		const downloadButtons = Array.from(container.querySelectorAll("button")).filter(
			(b) => b.textContent?.trim() === "Download Backup Copy",
		);
		expect(downloadButtons).toHaveLength(2);

		await act(async () => {
			downloadButtons[0]?.click();
			downloadButtons[1]?.click();
			await Promise.resolve();
		});

		const alerts = Array.from(container.querySelectorAll('[role="alert"]')).map(
			(el) => el.textContent ?? "",
		);
		expect(alerts).toContain("Data recovered from a saved data issue.");
		expect(alerts.filter((text) => text.includes("Disk full")).length).toBe(2);
		assertNoInteractiveControlsInLiveContainers(container);
	});

	it("OllamaCorsHelper isolates OS instructions and Copy button from role=alert and re-announces repeated copies via polite LiveStatus", async () => {
		let copyCalls = 0;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async () => {
					copyCalls += 1;
				},
			},
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<OllamaCorsHelper errorDetail="403 Forbidden from localhost:11434" />);
		});

		const alertEl = container.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("403 Forbidden from localhost:11434");
		assertNoInteractiveControlsInLiveContainers(container);

		const politeStatus = container.querySelector('[role="status"][aria-live="polite"]');
		expect(politeStatus).not.toBeNull();
		expect(politeStatus?.textContent).toBe("");

		const copyBtn = findButtonByText(container, "Copy");
		expect(copyBtn.closest('[role="alert"]')).toBeNull();

		await act(async () => {
			copyBtn.click();
			await Promise.resolve();
		});
		expect(copyCalls).toBe(1);
		expect(politeStatus?.textContent).toBe("Copied OLLAMA_ORIGINS command to clipboard.");

		// Copy a second time immediately -> clears and re-announces cleanly
		await act(async () => {
			copyBtn.click();
			await Promise.resolve();
		});
		await waitMs(10);
		expect(copyCalls).toBe(2);
		expect(politeStatus?.textContent).toBe("Copied OLLAMA_ORIGINS command to clipboard.");
	});
});
