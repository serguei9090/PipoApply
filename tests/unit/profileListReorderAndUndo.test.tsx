import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createRef, useState } from "react";
import type { Root } from "react-dom/client";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type EducationEntry,
	type ExperienceEntry,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { EducationList } from "../../src/features/profile/components/EducationList";
import { ExperienceList } from "../../src/features/profile/components/ExperienceList";
import {
	ProfileForm,
	type ProfileFormHandle,
} from "../../src/features/profile/components/ProfileForm";

function makeExperience(id: string, overrides: Partial<ExperienceEntry> = {}): ExperienceEntry {
	return {
		id,
		company: "Acme Corp",
		title: "Staff Frontend Engineer",
		location: "Remote, US",
		startDate: "Mar 2023",
		endDate: "Present",
		current: true,
		summary: "Led micro-frontend platform",
		bullets: ["Architected platform", "Led team of 6"],
		...overrides,
	};
}

function makeEducation(id: string, overrides: Partial<EducationEntry> = {}): EducationEntry {
	return {
		id,
		school: "University of Washington",
		degree: "B.S.",
		fieldOfStudy: "Computer Science",
		startDate: "2016",
		endDate: "2020",
		gpa: "3.9",
		...overrides,
	};
}

function setInputValue(input: HTMLInputElement, value: string) {
	const valueTracker = (input as unknown as { _valueTracker?: { setValue: (v: string) => void } })
		._valueTracker;
	const previousValue = input.value;
	const nativeSetter = Object.getOwnPropertyDescriptor(
		window.HTMLInputElement.prototype,
		"value",
	)?.set;
	nativeSetter?.call(input, value);
	if (valueTracker) {
		valueTracker.setValue(previousValue);
	}
	input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
	return Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
		(button) => button.textContent?.trim() === text,
	);
}

describe("ExperienceList and EducationList reorder, primary badge, and inline undo", () => {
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
		HTMLButtonElement: globalThis.HTMLButtonElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalSetProfile = localStore.setProfile;

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLButtonElement: happyWindow.HTMLButtonElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			Event: happyWindow.Event,
			FocusEvent: happyWindow.FocusEvent,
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
		localStore.setProfile = originalSetProfile;
		Object.assign(globalThis, originalGlobals);
	});

	it("inserts new ExperienceList roles at index 0, shows Primary for ATS badge on index 0, and focuses Job Title", async () => {
		let latestItems: ExperienceEntry[] = [];
		const existing = makeExperience("exp-existing", {
			title: "Senior Engineer",
			company: "Helios Systems",
		});

		function Harness() {
			const [items, setItems] = useState<ExperienceEntry[]>([existing]);
			latestItems = items;
			return <ExperienceList items={items} onChange={setItems} />;
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const addRoleBtn = findButtonByText(container, "Add Role");
		expect(addRoleBtn).toBeDefined();

		await act(async () => {
			addRoleBtn?.click();
		});

		expect(latestItems).toHaveLength(2);
		expect(latestItems[0]?.title).toBe("");
		expect(latestItems[1]?.id).toBe("exp-existing");

		const badges = Array.from(container.querySelectorAll("span")).filter(
			(el) => el.textContent?.trim() === "Primary for ATS",
		);
		expect(badges).toHaveLength(1);

		const jobTitleInputs = Array.from(
			container.querySelectorAll<HTMLInputElement>('input[placeholder="Senior Data Analyst"]'),
		);
		expect(jobTitleInputs).toHaveLength(2);
		expect(document.activeElement).toBe(jobTitleInputs[0] ?? null);
	});

	it("inserts new EducationList entries at index 0, shows Primary for ATS badge on index 0, and focuses School / University", async () => {
		let latestItems: EducationEntry[] = [];
		const existing = makeEducation("edu-existing", { school: "Stanford University" });

		function Harness() {
			const [items, setItems] = useState<EducationEntry[]>([existing]);
			latestItems = items;
			return <EducationList items={items} onChange={setItems} />;
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const addEduBtn = findButtonByText(container, "Add Education");
		expect(addEduBtn).toBeDefined();

		await act(async () => {
			addEduBtn?.click();
		});

		expect(latestItems).toHaveLength(2);
		expect(latestItems[0]?.school).toBe("");
		expect(latestItems[1]?.id).toBe("edu-existing");

		const badges = Array.from(container.querySelectorAll("span")).filter(
			(el) => el.textContent?.trim() === "Primary for ATS",
		);
		expect(badges).toHaveLength(1);

		const schoolInputs = Array.from(
			container.querySelectorAll<HTMLInputElement>('input[placeholder="State University"]'),
		);
		expect(schoolInputs).toHaveLength(2);
		expect(document.activeElement).toBe(schoolInputs[0] ?? null);
	});

	it("disables boundary move buttons, swaps adjacent ExperienceList items, preserves focus, announces via LiveStatus, and exposes unique aria-labels", async () => {
		let latestItems: ExperienceEntry[] = [];
		const initial = [
			makeExperience("exp-1", { title: "Staff Engineer", company: "Acme Corp" }),
			makeExperience("exp-2", { title: "Senior Designer", company: "Northstar Labs" }),
			makeExperience("exp-3", { title: "", company: "" }),
		];

		function Harness() {
			const [items, setItems] = useState<ExperienceEntry[]>(initial);
			latestItems = items;
			return <ExperienceList items={items} onChange={setItems} />;
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const moveUp1 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Move role 1 up: Staff Engineer at Acme Corp"]',
		);
		const moveDown1 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Move role 1 down: Staff Engineer at Acme Corp"]',
		);
		const remove1 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove role 1: Staff Engineer at Acme Corp"]',
		);
		const moveUp2 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Move role 2 up: Senior Designer at Northstar Labs"]',
		);
		const moveDown3 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Move role 3 down"]',
		);
		const remove3 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove role 3"]',
		);

		expect(moveUp1?.disabled).toBe(true);
		expect(moveDown1?.disabled).toBe(false);
		expect(remove1).not.toBeNull();
		expect(moveUp2?.disabled).toBe(false);
		expect(moveDown3?.disabled).toBe(true);
		expect(remove3).not.toBeNull();

		// Move role 2 up to position 1
		await act(async () => {
			moveUp2?.click();
		});

		expect(latestItems.map((i) => i.id)).toEqual(["exp-2", "exp-1", "exp-3"]);
		const statusRegion = container.querySelector<HTMLElement>(
			'[role="status"][aria-live="polite"]',
		);
		expect(statusRegion?.textContent).toContain(
			"Moved Senior Designer at Northstar Labs to position 1 (Primary for ATS).",
		);

		// At position 1, Move Up is disabled so focus stays on the moved card's enabled Move Down button
		const movedCardDownBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Move role 1 down: Senior Designer at Northstar Labs"]',
		);
		expect(document.activeElement).toBe(movedCardDownBtn);

		// Move role 1 back down to position 2 -> Move Down is still enabled, so focus stays on Move Down
		await act(async () => {
			movedCardDownBtn?.click();
		});
		expect(latestItems.map((i) => i.id)).toEqual(["exp-1", "exp-2", "exp-3"]);
		const role2DownBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Move role 2 down: Senior Designer at Northstar Labs"]',
		);
		expect(document.activeElement).toBe(role2DownBtn);
	});

	it("restores removed ExperienceList entry at exact original index (including bullets), clamps index if list shrank, and supports Dismiss", async () => {
		let setItemsExternal: ((next: ExperienceEntry[]) => void) | null = null;
		let latestItems: ExperienceEntry[] = [];
		const initial = [
			makeExperience("exp-1", { title: "Role One", company: "Alpha" }),
			makeExperience("exp-2", {
				title: "Senior Product Designer",
				company: "Northstar Labs",
				bullets: ["Shipped v2 design system", "Reduced friction by 40%"],
			}),
			makeExperience("exp-3", { title: "Role Three", company: "Gamma" }),
		];

		function Harness() {
			const [items, setItems] = useState<ExperienceEntry[]>(initial);
			setItemsExternal = setItems;
			latestItems = items;
			return <ExperienceList items={items} onChange={setItems} />;
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		// Remove middle item (index 1)
		const remove2 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove role 2: Senior Product Designer at Northstar Labs"]',
		);
		await act(async () => {
			remove2?.click();
		});

		expect(latestItems.map((i) => i.id)).toEqual(["exp-1", "exp-3"]);
		const banner = container.querySelector<HTMLElement>('[data-undo-banner="experience"]');
		expect(banner?.textContent).toContain("Removed Senior Product Designer at Northstar Labs.");

		// Click Undo -> restores at index 1 with all bullets intact
		const undoBtn = banner ? findButtonByText(banner, "Undo") : undefined;
		expect(undoBtn).toBeDefined();
		await act(async () => {
			undoBtn?.click();
		});

		expect(latestItems.map((i) => i.id)).toEqual(["exp-1", "exp-2", "exp-3"]);
		expect(latestItems[1]?.bullets).toEqual([
			"Shipped v2 design system",
			"Reduced friction by 40%",
		]);
		expect(container.querySelector('[data-undo-banner="experience"]')).toBeNull();
		const statusRegion = container.querySelector<HTMLElement>(
			'[role="status"][aria-live="polite"]',
		);
		expect(statusRegion?.textContent).toContain(
			"Restored Senior Product Designer at Northstar Labs to position 2.",
		);

		// Remove last item (index 2), then shrink list to 1 item before clicking Undo -> clamps to index 1
		const remove3 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove role 3: Role Three at Gamma"]',
		);
		await act(async () => {
			remove3?.click();
		});
		await act(async () => {
			setItemsExternal?.([initial[0] as ExperienceEntry]);
		});
		const clampedBanner = container.querySelector<HTMLElement>('[data-undo-banner="experience"]');
		const clampedUndoBtn = clampedBanner ? findButtonByText(clampedBanner, "Undo") : undefined;
		await act(async () => {
			clampedUndoBtn?.click();
		});
		expect(latestItems.map((i) => i.id)).toEqual(["exp-1", "exp-3"]);

		// Remove and Dismiss hides banner without restoring
		const removeFirst = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove role 1: Role One at Alpha"]',
		);
		await act(async () => {
			removeFirst?.click();
		});
		const dismissBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
		expect(dismissBtn).not.toBeNull();
		await act(async () => {
			dismissBtn?.click();
		});
		expect(container.querySelector('[data-undo-banner="experience"]')).toBeNull();
		expect(latestItems.map((i) => i.id)).toEqual(["exp-3"]);
	});

	it("deep-clones ExperienceList bullets on remove so mutating the original array does not affect undo restoration", async () => {
		let latestItems: ExperienceEntry[] = [];
		const originalBullets = ["Architected platform", "Led team of 6"];
		const initial = [
			makeExperience("exp-1", {
				title: "Staff Engineer",
				company: "Acme Corp",
				bullets: originalBullets,
			}),
		];

		function Harness() {
			const [items, setItems] = useState<ExperienceEntry[]>(initial);
			latestItems = items;
			return <ExperienceList items={items} onChange={setItems} />;
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const removeBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove role 1: Staff Engineer at Acme Corp"]',
		);
		await act(async () => {
			removeBtn?.click();
		});
		expect(latestItems).toHaveLength(0);

		// Mutate the original bullets array after removal
		originalBullets.push("Mutated after remove");

		const banner = container.querySelector<HTMLElement>('[data-undo-banner="experience"]');
		const undoBtn = banner ? findButtonByText(banner, "Undo") : undefined;
		await act(async () => {
			undoBtn?.click();
		});

		expect(latestItems).toHaveLength(1);
		expect(latestItems[0]?.bullets).toEqual(["Architected platform", "Led team of 6"]);
		expect(latestItems[0]?.bullets).not.toBe(originalBullets);
	});

	it("supports EducationList reorder, accessible labels, and single-item undo restoration", async () => {
		let latestItems: EducationEntry[] = [];
		const initial = [
			makeEducation("edu-1", { school: "MIT", degree: "B.S." }),
			makeEducation("edu-2", { school: "University of Washington", degree: "M.S." }),
		];

		function Harness() {
			const [items, setItems] = useState<EducationEntry[]>(initial);
			latestItems = items;
			return <EducationList items={items} onChange={setItems} />;
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const moveUp2 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Move education 2 up: University of Washington"]',
		);
		expect(moveUp2?.disabled).toBe(false);

		await act(async () => {
			moveUp2?.click();
		});

		expect(latestItems.map((e) => e.id)).toEqual(["edu-2", "edu-1"]);
		const statusRegion = container.querySelector<HTMLElement>(
			'[role="status"][aria-live="polite"]',
		);
		expect(statusRegion?.textContent).toContain(
			"Moved University of Washington to position 1 (Primary for ATS).",
		);

		const remove1 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove education 1: University of Washington"]',
		);
		await act(async () => {
			remove1?.click();
		});

		expect(latestItems.map((e) => e.id)).toEqual(["edu-1"]);
		const banner = container.querySelector<HTMLElement>('[data-undo-banner="education"]');
		expect(banner?.textContent).toContain("Removed M.S. at University of Washington.");

		const undoBtn = banner ? findButtonByText(banner, "Undo") : undefined;
		await act(async () => {
			undoBtn?.click();
		});

		expect(latestItems.map((e) => e.id)).toEqual(["edu-2", "edu-1"]);
		expect(statusRegion?.textContent).toContain("Restored University of Washington to position 1.");
	});

	it("integrates with ProfileForm: marks dirty on reorder, preserves other unsaved edits on Undo, and clears undo banners on Save and Reset", async () => {
		const dirtyStates: boolean[] = [];
		localStore.setProfile = async () => {};

		const initialProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			experience: [
				makeExperience("exp-1", { title: "Lead Engineer", company: "Acme" }),
				makeExperience("exp-2", { title: "Software Engineer", company: "Globex" }),
			],
			education: [
				makeEducation("edu-1", { school: "MIT", degree: "B.S." }),
				makeEducation("edu-2", { school: "Stanford", degree: "M.S." }),
			],
		});

		const formRef = createRef<ProfileFormHandle>();

		function ProfileHarness() {
			const [profile, setProfile] = useState<CandidateProfile>(initialProfile);
			return (
				<ProfileForm
					ref={formRef}
					profile={profile}
					onSaved={setProfile}
					onDirtyChange={(dirty) => dirtyStates.push(dirty)}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileHarness />);
		});

		// 1. Reorder marks form dirty
		const moveEduUp = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Move education 2 up: Stanford"]',
		);
		await act(async () => {
			moveEduUp?.click();
		});
		expect(dirtyStates.at(-1)).toBe(true);

		// 2. Edit First Name in Personal Information, then remove & undo an Experience role
		const firstNameInput = container.querySelector<HTMLInputElement>(
			'input[data-field-path="personal.firstName"]',
		);
		expect(firstNameInput).not.toBeNull();
		await act(async () => {
			if (firstNameInput) {
				setInputValue(firstNameInput, "Grace");
			}
		});

		const removeRole2 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove role 2: Software Engineer at Globex"]',
		);
		await act(async () => {
			removeRole2?.click();
		});
		expect(container.querySelector('[data-undo-banner="experience"]')).not.toBeNull();

		const expBanner = container.querySelector<HTMLElement>('[data-undo-banner="experience"]');
		const expUndoBtn = expBanner ? findButtonByText(expBanner, "Undo") : undefined;
		await act(async () => {
			expUndoBtn?.click();
		});

		// Unsaved First Name edit must still be intact
		expect(firstNameInput?.value).toBe("Grace");
		expect(
			container.querySelector('button[aria-label="Remove role 2: Software Engineer at Globex"]'),
		).not.toBeNull();

		// 3. Remove an experience entry and Save -> pending undo banner clears
		const removeRole1 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove role 1: Lead Engineer at Acme"]',
		);
		await act(async () => {
			removeRole1?.click();
		});
		expect(container.querySelector('[data-undo-banner="experience"]')).not.toBeNull();

		await act(async () => {
			await formRef.current?.save();
		});
		await flushMicrotasks();
		expect(container.querySelector('[data-undo-banner="experience"]')).toBeNull();

		// 4. Remove an education entry, type a pending skill input, and click Reset -> opens ConfirmDialog
		const removeEdu1 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove education 1: Stanford"]',
		);
		await act(async () => {
			removeEdu1?.click();
		});
		expect(container.querySelector('[data-undo-banner="education"]')).not.toBeNull();

		const skillInput = container.querySelector<HTMLInputElement>(
			'input[placeholder*="TypeScript, Python, SQL"]',
		);
		expect(skillInput).not.toBeNull();
		await act(async () => {
			if (skillInput) {
				setInputValue(skillInput, "Rust");
			}
		});
		expect(skillInput?.value).toBe("Rust");

		const resetBtn = findButtonByText(container, "Reset");
		expect(resetBtn).toBeDefined();
		await act(async () => {
			resetBtn?.click();
		});

		// Dialog opens without immediately discarding edits, pending input, or undo banner
		const dialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(dialog).not.toBeNull();
		expect(dialog?.textContent).toContain("Discard unsaved profile changes?");
		expect(container.querySelector('[data-undo-banner="education"]')).not.toBeNull();
		expect(skillInput?.value).toBe("Rust");

		// Clicking "Keep editing" closes the dialog and preserves edits and undo banner
		const keepEditingBtn = dialog ? findButtonByText(dialog, "Keep editing") : undefined;
		expect(keepEditingBtn).toBeDefined();
		expect(document.activeElement).toBe(keepEditingBtn ?? null);
		await act(async () => {
			keepEditingBtn?.click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(container.querySelector('[data-undo-banner="education"]')).not.toBeNull();
		expect(skillInput?.value).toBe("Rust");

		// Clicking Reset again and confirming "Discard changes" clears edits, pending input, and undo banner
		const resetBtnAgain = findButtonByText(container, "Reset");
		expect(resetBtnAgain).toBeDefined();
		await act(async () => {
			resetBtnAgain?.click();
		});
		const confirmDialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(confirmDialog).not.toBeNull();
		const discardBtn = confirmDialog
			? findButtonByText(confirmDialog, "Discard changes")
			: undefined;
		expect(discardBtn).toBeDefined();
		await act(async () => {
			discardBtn?.click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(container.querySelector('[data-undo-banner="education"]')).toBeNull();
		expect(skillInput?.value).toBe("");
		expect(dirtyStates.at(-1)).toBe(false);
	});

	it("disables Reset while saving and closes the Reset confirmation dialog when a save completes", async () => {
		let resolveSave: (() => void) | null = null;
		localStore.setProfile = () =>
			new Promise<void>((resolve) => {
				resolveSave = resolve;
			});

		const initialProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
		});

		const formRef = createRef<ProfileFormHandle>();

		function ProfileHarness() {
			const [profile, setProfile] = useState<CandidateProfile>(initialProfile);
			return <ProfileForm ref={formRef} profile={profile} onSaved={setProfile} />;
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileHarness />);
		});

		const firstNameInput = container.querySelector<HTMLInputElement>(
			'input[data-field-path="personal.firstName"]',
		);
		expect(firstNameInput).not.toBeNull();
		await act(async () => {
			if (firstNameInput) {
				setInputValue(firstNameInput, "Grace");
			}
		});

		const resetBtn = findButtonByText(container, "Reset");
		const saveBtn = findButtonByText(container, "Save Profile");
		expect(resetBtn).toBeDefined();
		expect(saveBtn).toBeDefined();
		expect(resetBtn?.disabled).toBe(false);

		// Open Reset confirmation dialog, then trigger imperative save while dialog is open
		await act(async () => {
			resetBtn?.click();
		});
		expect(container.querySelector("dialog")).not.toBeNull();

		let savePromise: Promise<boolean> | undefined;
		await act(async () => {
			savePromise = formRef.current?.save();
		});

		// While save is in flight, Reset button and ConfirmDialog actions are disabled
		expect(resetBtn?.disabled).toBe(true);
		const activeDialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(activeDialog).not.toBeNull();
		const keepEditingBtn = activeDialog
			? findButtonByText(activeDialog, "Keep editing")
			: undefined;
		const discardBtn = activeDialog ? findButtonByText(activeDialog, "Discard changes") : undefined;
		expect(keepEditingBtn?.disabled).toBe(true);
		expect(discardBtn?.disabled).toBe(true);

		// Completing the save clears isDirty and closes the stale ConfirmDialog
		await act(async () => {
			resolveSave?.();
			await savePromise;
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(findButtonByText(container, "Reset")).toBeUndefined();
		expect(firstNameInput?.value).toBe("Grace");
	});
});
