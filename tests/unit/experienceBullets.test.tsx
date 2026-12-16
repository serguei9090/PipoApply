import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createRef, useState } from "react";
import type { Root } from "react-dom/client";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type ExperienceEntry,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import {
	ExperienceList,
	normalizeBullets,
	parseRawBullets,
} from "../../src/features/profile/components/ExperienceList";
import {
	ProfileForm,
	type ProfileFormHandle,
} from "../../src/features/profile/components/ProfileForm";

function makeExperience(bullets: string[] = []): ExperienceEntry {
	return {
		id: "exp-1",
		company: "Acme Corp",
		title: "Senior Engineer",
		location: "Remote",
		startDate: "Jan 2022",
		endDate: "Present",
		current: true,
		summary: "",
		bullets,
	};
}

function makeProfile(experience: ExperienceEntry[] = [makeExperience()]): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Ada",
			lastName: "Lovelace",
			fullName: "Ada Lovelace",
			email: "ada@example.com",
		},
		experience,
	});
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
	const valueTracker = (
		textarea as unknown as { _valueTracker?: { setValue: (v: string) => void } }
	)._valueTracker;
	const previousValue = textarea.value;
	const nativeSetter = Object.getOwnPropertyDescriptor(
		window.HTMLTextAreaElement.prototype,
		"value",
	)?.set;
	nativeSetter?.call(textarea, value);
	if (valueTracker) {
		valueTracker.setValue(previousValue);
	}
	textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function blurElement(element: HTMLElement) {
	element.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
	element.dispatchEvent(new window.FocusEvent("blur", { bubbles: false }));
}

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("bullet helpers", () => {
	it("parseRawBullets preserves trailing spaces and blank lines", () => {
		expect(parseRawBullets("Led analytics ")).toEqual(["Led analytics "]);
		expect(parseRawBullets("Led analytics\n")).toEqual(["Led analytics", ""]);
		expect(parseRawBullets("First line\n\nSecond line \n")).toEqual([
			"First line",
			"",
			"Second line ",
			"",
		]);
		expect(parseRawBullets("   ")).toEqual(["   "]);
	});

	it("parseRawBullets returns an empty array for empty input", () => {
		expect(parseRawBullets("")).toEqual([]);
	});

	it("normalizeBullets trims lines and drops empty or whitespace-only entries", () => {
		expect(normalizeBullets(["  Led analytics  ", "", "   ", "\tBuilt pipelines\t"])).toEqual([
			"Led analytics",
			"Built pipelines",
		]);
		expect(normalizeBullets(["", "   ", "\t"])).toEqual([]);
		expect(normalizeBullets([])).toEqual([]);
	});
});

describe("ExperienceList and ProfileForm bullet editing", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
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

	it("preserves trailing spaces and newlines while typing, clears to [], and normalizes on blur", async () => {
		const changeLog: ExperienceEntry[][] = [];

		function Harness() {
			const [items, setItems] = useState<ExperienceEntry[]>([makeExperience()]);
			return (
				<ExperienceList
					items={items}
					onChange={(next) => {
						changeLog.push(next);
						setItems(next);
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
		expect(textarea).not.toBeNull();
		if (!textarea) return;

		// Typing trailing space and newline preserves raw content
		await act(async () => {
			setTextareaValue(textarea, "Led analytics \n\n  Built pipelines  \n");
		});
		expect(textarea.value).toBe("Led analytics \n\n  Built pipelines  \n");
		expect(changeLog.at(-1)?.[0]?.bullets).toEqual([
			"Led analytics ",
			"",
			"  Built pipelines  ",
			"",
		]);

		// Blur trims lines and removes blank entries
		await act(async () => {
			blurElement(textarea);
		});
		expect(textarea.value).toBe("Led analytics\nBuilt pipelines");
		expect(changeLog.at(-1)?.[0]?.bullets).toEqual(["Led analytics", "Built pipelines"]);

		// Blurring again when already normalized does not emit another update
		const updatesBeforeNoopBlur = changeLog.length;
		await act(async () => {
			blurElement(textarea);
		});
		expect(changeLog.length).toBe(updatesBeforeNoopBlur);

		// Clearing all text produces [] instead of [""]
		await act(async () => {
			setTextareaValue(textarea, "");
		});
		expect(textarea.value).toBe("");
		expect(changeLog.at(-1)?.[0]?.bullets).toEqual([]);
	});

	it("normalizes experience bullets on save without blurring and resets dirty state", async () => {
		const persistedProfiles: CandidateProfile[] = [];
		const savedCallbacks: CandidateProfile[] = [];
		const dirtyStates: boolean[] = [];

		localStore.setProfile = async (next: CandidateProfile) => {
			persistedProfiles.push(structuredClone(next));
		};

		const formRef = createRef<ProfileFormHandle>();

		function ProfileHarness() {
			const [profile, setProfile] = useState<CandidateProfile>(() => makeProfile());
			return (
				<ProfileForm
					ref={formRef}
					profile={profile}
					onSaved={(next) => {
						savedCallbacks.push(structuredClone(next));
						setProfile(next);
					}}
					onDirtyChange={(dirty) => {
						dirtyStates.push(dirty);
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileHarness />);
		});

		const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
		expect(textarea).not.toBeNull();
		if (!textarea) return;

		// Type untrimmed bullets with blank lines and save WITHOUT blurring
		await act(async () => {
			setTextareaValue(textarea, "  Led analytics  \n\n  Built pipelines  \n");
		});
		expect(dirtyStates.at(-1)).toBe(true);

		let savedOk = false;
		await act(async () => {
			savedOk = (await formRef.current?.save()) ?? false;
		});
		await flushMicrotasks();

		expect(savedOk).toBe(true);
		expect(persistedProfiles.length).toBe(1);
		expect(persistedProfiles[0]?.experience[0]?.bullets).toEqual([
			"Led analytics",
			"Built pipelines",
		]);
		expect(savedCallbacks.length).toBe(1);
		expect(savedCallbacks[0]?.experience[0]?.bullets).toEqual(["Led analytics", "Built pipelines"]);
		expect(textarea.value).toBe("Led analytics\nBuilt pipelines");
		expect(dirtyStates.at(-1)).toBe(false);

		// Clearing all text back to empty resets dirty state when saved profile has empty bullets
		await act(async () => {
			setTextareaValue(textarea, "   ");
		});
		await act(async () => {
			savedOk = (await formRef.current?.save()) ?? false;
		});
		await flushMicrotasks();
		expect(persistedProfiles.at(-1)?.experience[0]?.bullets).toEqual([]);
		expect(dirtyStates.at(-1)).toBe(false);

		await act(async () => {
			setTextareaValue(textarea, "Temp");
		});
		expect(dirtyStates.at(-1)).toBe(true);

		await act(async () => {
			setTextareaValue(textarea, "");
		});
		expect(dirtyStates.at(-1)).toBe(false);
	});
});
