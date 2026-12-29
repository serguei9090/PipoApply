import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { NullableBooleanField } from "../../src/components/ui/NullableBooleanField";
import { fillForm, resolveProfileValue } from "../../src/core/engine/humanFiller";
import { handleExtensionInstalled } from "../../src/core/onboarding/installHandler";
import {
	calculateProfileStrength,
	isNonUsCountry,
	isUsCountry,
} from "../../src/core/profile/profileStrength";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	SCHEMA_VERSION,
} from "../../src/core/schema";
import {
	createLocalStore,
	createMemoryStorageBackend,
	localStore,
	migrateStorageValue,
} from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import {
	SidePanelApp,
	buildFillCompleteToast,
	isEmptyProfile,
} from "../../src/entrypoints/sidepanel/SidePanelApp";
import { OnboardingWizard } from "../../src/features/onboarding/components/OnboardingWizard";
import { ProfileStrengthCard } from "../../src/features/onboarding/components/ProfileStrengthCard";
import { ProfileForm } from "../../src/features/profile/components/ProfileForm";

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

function findInputByLabel(container: HTMLElement, labelText: string): HTMLInputElement {
	const labels = Array.from(container.querySelectorAll("label"));
	const label = labels.find((el) => el.textContent?.trim() === labelText);
	if (!label) throw new Error(`Label not found: ${labelText}`);
	const htmlFor = label.getAttribute("for");
	const input = htmlFor
		? container.querySelector<HTMLInputElement>(`#${CSS.escape(htmlFor)}`)
		: label.querySelector<HTMLInputElement>("input");
	if (!input) throw new Error(`Input not found for label: ${labelText}`);
	return input;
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

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("safe cold-start defaults & autofill null handling", () => {
	it("parses fresh empty profile with empty strings and null work-authorization booleans", () => {
		const profile = CandidateProfileSchema.parse({});
		expect(profile.schemaVersion).toBe(SCHEMA_VERSION);
		expect(profile.onboardingCompleted).toBe(false);
		expect(profile.personal.country).toBe("");
		expect(profile.workAuthorization.noticePeriod).toBe("");
		expect(profile.workAuthorization.authorizedInUS).toBeNull();
		expect(profile.workAuthorization.requiresSponsorship).toBeNull();
		expect(profile.workAuthorization.willingToRelocate).toBeNull();
		expect(profile.applicationDefaults.referralSource).toBe("");
		expect(profile.applicationDefaults.referredBy).toBe("");
		expect(profile.applicationDefaults.underNonCompete).toBeNull();
		expect(profile.applicationDefaults.previouslyEmployed).toBeNull();
	});

	it("returns null from resolveProfileValue and leaves unset job form fields untouched", async () => {
		const emptyProfile = CandidateProfileSchema.parse({});
		expect(resolveProfileValue("country", emptyProfile)).toBeNull();
		expect(resolveProfileValue("authorizedInUS", emptyProfile)).toBeNull();
		expect(resolveProfileValue("requiresSponsorship", emptyProfile)).toBeNull();
		expect(resolveProfileValue("willingToRelocate", emptyProfile)).toBeNull();
		expect(resolveProfileValue("noticePeriod", emptyProfile)).toBeNull();
		expect(resolveProfileValue("referralSource", emptyProfile)).toBeNull();
		expect(resolveProfileValue("referredBy", emptyProfile)).toBeNull();
		expect(resolveProfileValue("underNonCompete", emptyProfile)).toBeNull();
		expect(resolveProfileValue("previouslyEmployed", emptyProfile)).toBeNull();

		const url = "https://boards.greenhouse.io/acme/jobs/11111";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="auth">Are you legally authorized to work in the United States?</label>
					<select id="auth" name="question_auth">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>

					<label for="spons">Will you now or in the future require sponsorship?</label>
					<select id="spons" name="question_spons">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>

					<label for="country">Country</label>
					<input id="country" name="country" type="text" />

					<label for="referral">How did you hear about this role?</label>
					<input id="referral" name="referral" type="text" />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const result = await fillForm(doc, url, {
			profile: emptyProfile,
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(0);
		expect((doc.getElementById("auth") as HTMLSelectElement).value).toBe("");
		expect((doc.getElementById("spons") as HTMLSelectElement).value).toBe("");
		expect((doc.getElementById("country") as HTMLInputElement).value).toBe("");
		expect((doc.getElementById("referral") as HTMLInputElement).value).toBe("");
		await win.close();
	});
});

describe("schema v1 -> v2 migration & install lifecycle", () => {
	it("migrates v1 profiles preserving prior values and marking onboardingCompleted true", () => {
		const v1Profile = {
			schemaVersion: 1,
			personal: {
				firstName: "Grace",
				lastName: "Hopper",
				email: "grace@navy.mil",
				country: "Canada",
			},
			workAuthorization: {
				authorizedInUS: false,
				requiresSponsorship: true,
			},
			applicationDefaults: {
				referralSource: "Conference",
			},
		};

		const migrated = migrateStorageValue("profile", v1Profile);
		expect(migrated.schemaVersion).toBe(SCHEMA_VERSION);
		expect(migrated.onboardingCompleted).toBe(true);
		expect(migrated.personal.country).toBe("Canada");
		expect(migrated.workAuthorization.authorizedInUS).toBe(false);
		expect(migrated.workAuthorization.requiresSponsorship).toBe(true);
		// Omitted v1 fields preserve v1 defaults
		expect(migrated.workAuthorization.noticePeriod).toBe("2 weeks");
		expect(migrated.applicationDefaults.referralSource).toBe("Conference");
		expect(migrated.applicationDefaults.referredBy).toBe("N/A");
		expect(migrated.applicationDefaults.underNonCompete).toBe(false);
	});

	it("opens dashboard.html#onboarding and stores onboardingCompleted: false on fresh install", async () => {
		const backend = createMemoryStorageBackend();
		const store = createLocalStore(backend);
		const openedUrls: string[] = [];

		const res = await handleExtensionInstalled(
			{ reason: "install" },
			{
				store,
				getUrl: (path) => `chrome-extension://test-id/${path}`,
				openTab: (url) => {
					openedUrls.push(url);
				},
			},
		);

		expect(res.openedOnboarding).toBe(true);
		expect(openedUrls).toEqual(["chrome-extension://test-id/dashboard.html#onboarding"]);
		const stored = await store.getProfile();
		expect(stored.onboardingCompleted).toBe(false);
	});

	it("preserves an existing populated profile and skips onboarding on install", async () => {
		const backend = createMemoryStorageBackend({
			profile: {
				schemaVersion: SCHEMA_VERSION,
				onboardingCompleted: false,
				personal: {
					firstName: "Pipo",
					lastName: "Tester",
					email: "pipo.e2e.tester@example.com",
				},
				variants: [
					{
						id: "var-1",
						name: "Data Analyst Resume",
						fileName: "resume.pdf",
						createdAt: "2026-01-01T00:00:00Z",
						updatedAt: "2026-01-01T00:00:00Z",
					},
				],
				activeVariantId: "var-1",
			},
		});
		const store = createLocalStore(backend);
		const originalSetProfile = store.setProfile;
		let setProfileCalls = 0;
		store.setProfile = async (profile) => {
			setProfileCalls += 1;
			return originalSetProfile(profile);
		};
		const openedUrls: string[] = [];

		const res = await handleExtensionInstalled(
			{ reason: "install" },
			{
				store,
				getUrl: (path) => `chrome-extension://test-id/${path}`,
				openTab: (url) => {
					openedUrls.push(url);
				},
			},
		);

		expect(res.openedOnboarding).toBe(false);
		expect(openedUrls).toEqual([]);
		expect(setProfileCalls).toBe(0);
		const stored = await store.getProfile();
		expect(stored.personal.firstName).toBe("Pipo");
		expect(stored.personal.lastName).toBe("Tester");
		expect(stored.personal.email).toBe("pipo.e2e.tester@example.com");
		expect(stored.variants).toHaveLength(1);
	});

	it("does NOT open onboarding on update and migrates existing v1 profile silently", async () => {
		const backend = createMemoryStorageBackend({
			profile: {
				schemaVersion: 1,
				personal: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
			},
		});
		const store = createLocalStore(backend);
		const openedUrls: string[] = [];

		const res = await handleExtensionInstalled(
			{ reason: "update" },
			{
				store,
				getUrl: (path) => `chrome-extension://test-id/${path}`,
				openTab: (url) => {
					openedUrls.push(url);
				},
			},
		);

		expect(res.openedOnboarding).toBe(false);
		expect(openedUrls).toEqual([]);
		const migrated = await store.getProfile();
		expect(migrated.onboardingCompleted).toBe(true);
		expect(migrated.personal.country).toBe("United States");
		expect(migrated.workAuthorization.authorizedInUS).toBe(true);
	});
});

describe("calculateProfileStrength", () => {
	it("computes completeness across all 5 sections and gates canFillPage on core fields", () => {
		const empty = CandidateProfileSchema.parse({});
		const emptyStrength = calculateProfileStrength(empty);
		expect(emptyStrength.score).toBe(0);
		expect(emptyStrength.canFillPage).toBe(false);
		expect(emptyStrength.sections.length).toBe(5);
		const resumeSection = emptyStrength.sections.find((s) => s.id === "resume");
		expect(resumeSection?.label).toBe("Resume");
		expect(resumeSection?.missingItems[0]).toContain("PDF, DOCX, or Markdown");

		const contactOnly = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "United States",
			},
		});
		const contactOnlyStrength = calculateProfileStrength(contactOnly);
		expect(contactOnlyStrength.score).toBe(25);
		expect(contactOnlyStrength.canFillPage).toBe(false);

		const coreReady = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		const coreReadyStrength = calculateProfileStrength(coreReady);
		expect(coreReadyStrength.score).toBe(50);
		expect(coreReadyStrength.canFillPage).toBe(true);

		const full = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "United States",
				linkedinUrl: "https://linkedin.com/in/janedoe",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			experience: [{ id: "e1", company: "Acme", title: "Engineer" }],
			variants: [
				{
					id: "v1",
					name: "Main Resume",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			activeVariantId: "v1",
		});
		const fullStrength = calculateProfileStrength(full);
		expect(fullStrength.score).toBe(100);
		expect(fullStrength.canFillPage).toBe(true);
	});

	it("recognizes common US country strings and makes US work authorization optional for non-US countries", () => {
		for (const us of [
			"United States",
			"United States of America",
			"US",
			"USA",
			"U.S.",
			"U.S.A.",
			"  u.s.  ",
		]) {
			expect(isUsCountry(us)).toBe(true);
			expect(isNonUsCountry(us)).toBe(false);
		}
		expect(isUsCountry("")).toBe(false);
		expect(isUsCountry(null)).toBe(false);
		expect(isNonUsCountry("")).toBe(false);
		expect(isUsCountry("Germany")).toBe(false);
		expect(isNonUsCountry("Germany")).toBe(true);
		expect(isNonUsCountry("United Kingdom")).toBe(true);
		expect(isNonUsCountry("Canada")).toBe(true);

		const nonUsReady = CandidateProfileSchema.parse({
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "lukas.weber@example.de",
				country: "Germany",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
		});
		const nonUsStrength = calculateProfileStrength(nonUsReady);
		expect(nonUsStrength.canFillPage).toBe(true);
		expect(nonUsStrength.score).toBe(35);
		expect(nonUsStrength.completedCount).toBe(1);
		expect(nonUsStrength.totalCount).toBe(4);
		expect(nonUsStrength.missingCoreReasons).toEqual([]);
		const nonUsWorkAuthSection = nonUsStrength.sections.find((s) => s.id === "workAuthorization");
		expect(nonUsWorkAuthSection?.applicable).toBe(false);
		expect(nonUsWorkAuthSection?.weight).toBe(0);
		expect(nonUsWorkAuthSection?.requiredForFill).toBe(false);
		expect(nonUsWorkAuthSection?.complete).toBe(false);
		expect(nonUsWorkAuthSection?.missingItems).toEqual([]);
		expect(Object.fromEntries(nonUsStrength.sections.map((s) => [s.id, s.weight]))).toEqual({
			contact: 35,
			workAuthorization: 0,
			resume: 25,
			experienceEducation: 20,
			linksDefaults: 20,
		});

		const nonUsFull = CandidateProfileSchema.parse({
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "lukas.weber@example.de",
				country: "Germany",
				linkedinUrl: "https://linkedin.com/in/lukasweber",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
			experience: [
				{
					id: "exp-de-1",
					company: "Berlin Tech",
					title: "Senior Engineer",
					startDate: "2023-01",
				},
			],
			variants: [
				{
					id: "v-de-1",
					name: "DE Resume",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			activeVariantId: "v-de-1",
		});
		const nonUsFullStrength = calculateProfileStrength(nonUsFull);
		expect(nonUsFullStrength.score).toBe(100);
		expect(nonUsFullStrength.completedCount).toBe(4);
		expect(nonUsFullStrength.totalCount).toBe(4);
		expect(nonUsFullStrength.canFillPage).toBe(true);

		const nonUsPartialWorkAuth = CandidateProfileSchema.parse({
			...nonUsFull,
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: null,
			},
		});
		const nonUsPartialStrength = calculateProfileStrength(nonUsPartialWorkAuth);
		expect(nonUsPartialStrength.canFillPage).toBe(true);
		expect(nonUsPartialStrength.score).toBe(75);
		expect(nonUsPartialStrength.completedCount).toBe(4);
		expect(nonUsPartialStrength.totalCount).toBe(5);
		expect(Object.fromEntries(nonUsPartialStrength.sections.map((s) => [s.id, s.weight]))).toEqual({
			contact: 25,
			workAuthorization: 25,
			resume: 20,
			experienceEducation: 15,
			linksDefaults: 15,
		});
		const nonUsPartialWorkAuthSection = nonUsPartialStrength.sections.find(
			(s) => s.id === "workAuthorization",
		);
		expect(nonUsPartialWorkAuthSection?.applicable).toBe(true);
		expect(nonUsPartialWorkAuthSection?.requiredForFill).toBe(false);
		expect(nonUsPartialWorkAuthSection?.complete).toBe(false);
		expect(nonUsPartialWorkAuthSection?.missingItems).toEqual(["Visa sponsorship"]);

		const emptyCountryProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Alex",
				lastName: "Rivera",
				email: "alex@example.com",
				country: "",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
		});
		const emptyCountryStrength = calculateProfileStrength(emptyCountryProfile);
		expect(emptyCountryStrength.totalCount).toBe(5);
		expect(Object.fromEntries(emptyCountryStrength.sections.map((s) => [s.id, s.weight]))).toEqual({
			contact: 25,
			workAuthorization: 25,
			resume: 20,
			experienceEducation: 15,
			linksDefaults: 15,
		});
		expect(
			emptyCountryStrength.sections.find((s) => s.id === "workAuthorization")?.applicable,
		).toBe(true);
		expect(
			emptyCountryStrength.sections.find((s) => s.id === "workAuthorization")?.requiredForFill,
		).toBe(true);

		const nonUsMissingContact = CandidateProfileSchema.parse({
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "",
				country: "United Kingdom",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
		});
		const nonUsBlockedStrength = calculateProfileStrength(nonUsMissingContact);
		expect(nonUsBlockedStrength.canFillPage).toBe(false);
		expect(nonUsBlockedStrength.missingCoreReasons).toEqual(["Missing contact info: Email"]);

		const usPartialWorkAuth = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "U.S.",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: null,
			},
		});
		const usPartialStrength = calculateProfileStrength(usPartialWorkAuth);
		expect(usPartialStrength.canFillPage).toBe(false);
		expect(usPartialStrength.totalCount).toBe(5);
		expect(usPartialStrength.missingCoreReasons).toEqual([
			"Confirm work authorization: Visa sponsorship",
		]);
		expect(usPartialStrength.sections.find((s) => s.id === "workAuthorization")?.applicable).toBe(
			true,
		);
		expect(
			usPartialStrength.sections.find((s) => s.id === "workAuthorization")?.requiredForFill,
		).toBe(true);
	});
});

describe("OnboardingWizard & SidePanelApp UI flows", () => {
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
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		getSettings: localStore.getSettings,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html#onboarding" });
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

		localStore.getProfile = originalLocalStore.getProfile;
		localStore.setProfile = originalLocalStore.setProfile;
		localStore.getDictionary = originalLocalStore.getDictionary;
		localStore.getHistory = originalLocalStore.getHistory;
		localStore.getSettings = originalLocalStore.getSettings;
		Object.assign(globalThis, originalGlobals);
	});

	it("guides a new user through the 3-step onboarding wizard and marks onboardingCompleted true", async () => {
		let savedProfile = CandidateProfileSchema.parse({});
		localStore.setProfile = async (next: CandidateProfile) => {
			savedProfile = structuredClone(next);
		};

		let completedProfile: CandidateProfile | null = null;
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={savedProfile}
					onProfileChange={(next) => {
						savedProfile = next;
					}}
					onComplete={(next) => {
						completedProfile = next;
					}}
				/>,
			);
		});

		// Step 1 -> enter details manually (no resume imported yet)
		expect(container.textContent).toContain("Step 1: Import your resume");
		await act(async () => {
			findButtonByText(container, "Enter details manually").click();
		});

		// Step 2: attempting to continue without core fields shows validation alert
		expect(container.textContent).toContain("Step 2: Confirm contact info & work authorization");
		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Missing contact info",
		);

		// Fill core contact fields + work authorization
		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Jane");
			setInputValue(findInputByLabel(container, "Last Name"), "Doe");
			setInputValue(findInputByLabel(container, "Email"), "jane@example.com");
			setInputValue(findInputByLabel(container, "Country"), "United States");
		});

		const fieldsets = Array.from(container.querySelectorAll("fieldset"));
		expect(fieldsets.length).toBeGreaterThanOrEqual(2);
		const authYes = Array.from(fieldsets[0]?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Yes",
		) as HTMLButtonElement;
		const sponsNo = Array.from(fieldsets[1]?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "No",
		) as HTMLButtonElement;

		await act(async () => {
			authYes.click();
			sponsNo.click();
		});

		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		await flushMicrotasks();

		// Step 3: readiness summary -> finish
		expect(container.textContent).toContain("You're ready to start applying");
		expect(container.textContent).toContain("Profile Strength");
		await act(async () => {
			findButtonByText(container, "Start Applying").click();
		});
		await flushMicrotasks();

		expect(completedProfile).not.toBeNull();
		expect(savedProfile.onboardingCompleted).toBe(true);
		expect(savedProfile.personal.country).toBe("United States");
		expect(savedProfile.workAuthorization.authorizedInUS).toBe(true);
		expect(savedProfile.workAuthorization.requiresSponsorship).toBe(false);
	});

	it("shows single setup card in SidePanel when profile is empty and routes Start Guided Setup and Open Profile CTAs", async () => {
		const openedUrls: string[] = [];
		Object.assign(globalThis, {
			chrome: {
				tabs: {
					query: async () => [{ id: 42, url: "https://boards.greenhouse.io/acme/jobs/12345" }],
					create: async ({ url }: { url: string }) => {
						openedUrls.push(url);
					},
					onActivated: { addListener: () => {}, removeListener: () => {} },
					onUpdated: { addListener: () => {}, removeListener: () => {} },
				},
				runtime: {
					getURL: (path: string) => `chrome-extension://id/${path}`,
					sendMessage: async () => undefined,
					onMessage: { addListener: () => {}, removeListener: () => {} },
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			},
		});

		localStore.getProfile = async () => CandidateProfileSchema.parse({});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Set up autofill in one step");
		expect(container.textContent).not.toContain("Profile Strength");
		expect(container.querySelector('section[aria-label="Autofill Categories"]')).toBeNull();
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Fill Page",
			),
		).toBeUndefined();

		// Header Dashboard button has visible label
		const dashboardBtn = findButtonByText(container, "Dashboard");
		expect(dashboardBtn.getAttribute("aria-label")).toBe("Open Dashboard");

		// Clicking Start Guided Setup opens dashboard.html#onboarding
		await act(async () => {
			findButtonByText(container, "Start Guided Setup").click();
		});
		await flushMicrotasks();
		expect(openedUrls).toContain("chrome-extension://id/dashboard.html#onboarding");

		// Clicking Open Profile in the setup card opens dashboard.html#profile
		const setupHeading = Array.from(container.querySelectorAll("h2")).find((h) =>
			h.textContent?.includes("Set up autofill in one step"),
		);
		const setupCard = setupHeading?.closest("div")?.parentElement?.parentElement;
		expect(setupCard).not.toBeNull();
		await act(async () => {
			if (setupCard) {
				findButtonByText(setupCard, "Open Profile").click();
			}
		});
		await flushMicrotasks();
		expect(openedUrls).toContain("chrome-extension://id/dashboard.html#profile");
	});

	it("swaps SidePanel from inline setup card to Active Resume Variant selector on storage change", async () => {
		let currentProfile = CandidateProfileSchema.parse({});
		const storageListeners: Array<
			(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
		> = [];

		Object.assign(globalThis, {
			chrome: {
				tabs: {
					query: async () => [{ id: 42, url: "https://boards.greenhouse.io/acme/jobs/12345" }],
					create: async () => {},
					onActivated: { addListener: () => {}, removeListener: () => {} },
					onUpdated: { addListener: () => {}, removeListener: () => {} },
				},
				runtime: {
					getURL: (path: string) => `chrome-extension://id/${path}`,
					sendMessage: async (msg: { type?: string }) => {
						if (msg?.type === "SCAN_FRAME") {
							return {
								type: "SCAN_RESULT",
								tabId: 42,
								summary: {
									frameId: 0,
									url: "https://boards.greenhouse.io/acme/jobs/12345",
									atsPlatform: "greenhouse",
									company: "Acme",
									role: "Software Engineer",
									jobKey: "greenhouse:acme/12345",
									fieldCount: 4,
									requiredCount: 2,
									hasFileInput: true,
									hasCaptcha: false,
									fields: [],
								},
							};
						}
						return undefined;
					},
					onMessage: { addListener: () => {}, removeListener: () => {} },
				},
				storage: {
					onChanged: {
						addListener: (
							fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
						) => {
							storageListeners.push(fn);
						},
						removeListener: () => {},
					},
				},
			},
		});

		localStore.getProfile = async () => currentProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(isEmptyProfile(currentProfile)).toBe(true);
		expect(container.textContent).toContain("Set up autofill in one step");
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Fill Page",
			),
		).toBeUndefined();

		// Simulate uploading a resume + saving core details in Dashboard
		currentProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			variants: [
				{
					id: "v1",
					name: "Main Resume",
					fileName: "jane-doe.pdf",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			activeVariantId: "v1",
		});

		await act(async () => {
			for (const listener of storageListeners) {
				listener({ profile: { oldValue: undefined, newValue: currentProfile } }, "local");
			}
		});
		await flushMicrotasks();

		expect(isEmptyProfile(currentProfile)).toBe(false);
		expect(container.textContent).not.toContain("Set up autofill in one step");
		expect(container.textContent).toContain("Active Resume Variant");
		expect(container.textContent).toContain("jane-doe.pdf");
		expect(findButtonByText(container, "Fill Page").disabled).toBe(false);
	});

	it("emits a warning toast with recovery copy when FILL_COMPLETE has filledCount === 0", () => {
		const toast = buildFillCompleteToast({
			type: "FILL_COMPLETE",
			frameId: 0,
			filledCount: 0,
			totalCount: 6,
			missingFields: [],
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
		});

		expect(toast.variant).toBe("warning");
		expect(toast.message).toContain("0 of 6");
		expect(toast.message).toContain("Profile or Dictionary");
		expect(toast.shouldReloadStores).toBe(false);
	});

	it("shows Import from Resume banner in Dashboard Profile view when no resume exists and omits Job Aggregator from sidebar", async () => {
		happyWindow.location.hash = "#profile";
		localStore.getProfile = async () => CandidateProfileSchema.parse({});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const navText = container.querySelector("nav")?.textContent ?? "";
		expect(navText).not.toContain("Job Aggregator");
		expect(navText).not.toContain("P4");
		expect(container.textContent).toContain("Skip manual typing — import your resume");

		// Clicking Import from Resume routes to Resume Vault
		await act(async () => {
			findButtonByText(container, "Import from Resume").click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Resume Vault");
	});

	it("hides Import from Resume banner in Dashboard Profile view when a resume variant already exists", async () => {
		happyWindow.location.hash = "#profile";
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: { firstName: "Jane", email: "jane@example.com" },
				variants: [
					{
						id: "v1",
						name: "Main Resume",
						createdAt: "2026-01-01T00:00:00Z",
						updatedAt: "2026-01-01T00:00:00Z",
					},
				],
				activeVariantId: "v1",
			});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		expect(container.textContent).not.toContain("Skip manual typing — import your resume");
	});

	it("scrolls and focuses matching ProfileForm sections from ProfileStrengthCard without opening the unsaved-changes modal", async () => {
		happyWindow.location.hash = "#profile";
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				onboardingCompleted: true,
			});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		const scrolledTargets: Array<{ id: string; behavior: ScrollBehavior | undefined }> = [];
		const origScrollIntoView = happyWindow.HTMLElement.prototype.scrollIntoView;
		const origMatchMedia = happyWindow.matchMedia;
		let reducedMotion = false;

		happyWindow.HTMLElement.prototype.scrollIntoView = function (
			options?: boolean | ScrollIntoViewOptions,
		) {
			scrolledTargets.push({
				id: this.id,
				behavior: typeof options === "object" ? options.behavior : undefined,
			});
		};
		happyWindow.matchMedia = ((query: string) => ({
			matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		})) as unknown as typeof happyWindow.matchMedia;

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<DashboardApp />);
			});
			await flushMicrotasks();

			// Verify multi-format Resume label in checklist
			expect(container.textContent).not.toContain("Resume PDF");
			expect(container.textContent).toContain("Upload a PDF, DOCX, or Markdown resume");

			// Make the profile form dirty to ensure in-page checklist clicks do not trigger unsaved modal
			await act(async () => {
				setInputValue(findInputByLabel(container, "First Name"), "Ada");
			});
			expect(container.textContent).toContain("You have unsaved profile changes.");

			const sectionCases = [
				{
					buttonText: "Edit Contact",
					sectionId: "profile-section-contact",
					reduced: false,
					expectedBehavior: "smooth" as const,
				},
				{
					buttonText: "Confirm Auth",
					sectionId: "profile-section-work-authorization",
					reduced: true,
					expectedBehavior: "auto" as const,
				},
				{
					buttonText: "Add History",
					sectionId: "profile-section-experience-education",
					reduced: false,
					expectedBehavior: "smooth" as const,
				},
				{
					buttonText: "Add Links",
					sectionId: "profile-section-links-defaults",
					reduced: true,
					expectedBehavior: "auto" as const,
				},
			];

			for (const testCase of sectionCases) {
				reducedMotion = testCase.reduced;
				scrolledTargets.length = 0;

				await act(async () => {
					findButtonByText(container, testCase.buttonText).click();
				});

				expect(scrolledTargets).toEqual([
					{ id: testCase.sectionId, behavior: testCase.expectedBehavior },
				]);
				const targetSection = container.querySelector<HTMLElement>(`#${testCase.sectionId}`);
				expect(targetSection).not.toBeNull();
				expect(targetSection?.contains(document.activeElement)).toBe(true);
				expect(container.querySelector("dialog")).toBeNull();
			}

			// Navigating to another dashboard tab ("vault") while dirty still opens the unsaved-changes modal
			await act(async () => {
				findButtonByText(container, "Upload Resume").click();
			});
			expect(container.querySelector("dialog")?.textContent).toContain("Unsaved profile changes");
		} finally {
			happyWindow.HTMLElement.prototype.scrollIntoView = origScrollIntoView;
			happyWindow.matchMedia = origMatchMedia;
		}
	});

	it("lets non-US applicants complete OnboardingWizard Step 2 without setting US work authorization", async () => {
		let savedProfile = CandidateProfileSchema.parse({});
		localStore.setProfile = async (next: CandidateProfile) => {
			savedProfile = structuredClone(next);
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={savedProfile}
					onProfileChange={(next) => {
						savedProfile = next;
					}}
					onComplete={(next) => {
						savedProfile = next;
					}}
				/>,
			);
		});

		await act(async () => {
			findButtonByText(container, "Enter details manually").click();
		});

		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Lukas");
			setInputValue(findInputByLabel(container, "Last Name"), "Weber");
			setInputValue(findInputByLabel(container, "Email"), "lukas.weber@example.de");
			setInputValue(findInputByLabel(container, "Country"), "Germany");
		});

		expect(container.textContent).toContain("US Work Authorization (Optional)");
		expect(container.textContent).toContain("Optional for Germany");
		expect(container.textContent).toContain(
			"Not applying in the US? Leave these as Not set to skip US work-authorization questions during autofill.",
		);
		expect(container.textContent).not.toContain("Work Authorization (Required)");
		expect(container.textContent).not.toContain("Required");

		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("You're ready to start applying");
		expect(container.textContent).toContain("1 of 4 applicable sections complete.");
		expect(container.textContent).toContain("US Work Authorization");
		expect(container.textContent).toContain("Not required for Germany");
		expect(container.textContent).not.toContain("Complete Setup");
		expect(container.textContent).not.toContain("Confirm Auth");
		expect(savedProfile.personal.country).toBe("Germany");
		expect(savedProfile.workAuthorization.authorizedInUS).toBeNull();
		expect(savedProfile.workAuthorization.requiresSponsorship).toBeNull();
		expect(calculateProfileStrength(savedProfile).canFillPage).toBe(true);
	});

	it("renders ProfileStrengthCard paused banner with only blocking core sections", async () => {
		const nonUsMissingEmail = CandidateProfileSchema.parse({
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "",
				country: "Germany",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileStrengthCard profile={nonUsMissingEmail} onNavigate={() => {}} />);
		});

		expect(container.textContent).toContain("Confirm contact details before autofilling.");
		expect(container.textContent).toContain("Autofill paused until core details are confirmed");
		expect(container.textContent).toContain("Missing contact info: Email");
		expect(container.textContent).not.toContain("Confirm work authorization");
	});

	it("matches ProfileForm required indicators and helper copy to US vs non-US country", async () => {
		const nonUsProfile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "lukas@example.de",
				country: "Germany",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm profile={nonUsProfile} onSaved={() => {}} />);
		});

		const workAuthCard = container.querySelector("#profile-section-work-authorization");
		expect(workAuthCard?.textContent).toContain("Requires US visa sponsorship");
		expect(workAuthCard?.textContent).toContain(
			"Leave as Not set to skip US work-authorization questions during autofill.",
		);
		expect(workAuthCard?.textContent).not.toContain("Required");

		await act(async () => {
			setInputValue(findInputByLabel(container, "Country"), "United States");
		});

		expect(workAuthCard?.textContent).toContain("Requires visa sponsorship");
		expect(workAuthCard?.textContent).not.toContain("Requires US visa sponsorship");
		expect(workAuthCard?.textContent).toContain(
			"Required for US profiles before autofilling job applications.",
		);
		expect(workAuthCard?.textContent).toContain("Required");
	});

	it("hides ProfileStrengthCard on Dashboard Profile and Side Panel when a non-US profile reaches 100% across 4 applicable sections", async () => {
		const completeNonUsProfile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "lukas.weber@example.de",
				country: "Germany",
				linkedinUrl: "https://linkedin.com/in/lukasweber",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
			experience: [
				{
					id: "exp-1",
					company: "Berlin Tech",
					title: "Staff Engineer",
					startDate: "2022-01",
				},
			],
			variants: [
				{
					id: "v1",
					name: "Lukas Resume",
					fileName: "lukas-weber.pdf",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			activeVariantId: "v1",
		});

		happyWindow.location.hash = "#profile";
		localStore.getProfile = async () => completeNonUsProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		expect(container.textContent).not.toContain("Profile Strength");
		expect(container.textContent).toContain("Requires US visa sponsorship");

		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.textContent).not.toContain("Profile Strength");
	});

	it("renders ProfileStrengthCard with muted optional US Work Authorization row and no Confirm Auth button for incomplete non-US profiles", async () => {
		const incompleteNonUsProfile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "lukas.weber@example.de",
				country: "Germany",
			},
			workAuthorization: {
				authorizedInUS: null,
				requiresSponsorship: null,
			},
			variants: [
				{
					id: "v1",
					name: "Lukas Resume",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			activeVariantId: "v1",
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileStrengthCard profile={incompleteNonUsProfile} onNavigate={() => {}} />);
		});

		expect(container.textContent).toContain("60%");
		expect(container.textContent).toContain("2 of 4 applicable sections complete.");
		expect(container.textContent).toContain("US Work Authorization");
		expect(container.textContent).toContain("Optional");
		expect(container.textContent).toContain("Not required for Germany");
		expect(container.textContent).not.toContain("Confirm Auth");
		expect(container.textContent).toContain("Add History");
		expect(container.textContent).toContain("Add Links");
	});

	it("renders NullableBooleanField inline error styling, ARIA attributes, and role='alert' while staying backward-compatible", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="with-error">
						<NullableBooleanField
							id="us-auth"
							label="Authorized to work in the United States"
							description="Used for legal work-authorization questions on job forms."
							required
							error="Please select Yes or No to confirm US work authorization."
							value={null}
							onChange={() => {}}
						/>
					</div>
					<div id="without-error">
						<NullableBooleanField
							id="relocate"
							label="Willing to relocate (optional)"
							value={null}
							onChange={() => {}}
						/>
					</div>
				</div>,
			);
		});

		const errorCard = container.querySelector("#with-error > div");
		const errorFieldset = container.querySelector("#with-error fieldset");
		const errorLegend = errorFieldset?.firstElementChild;
		const errorDescription = container.querySelector("#us-auth-description");
		const errorAlert = container.querySelector('#with-error p[role="alert"]');
		expect(errorCard?.className).toContain("border-[var(--color-danger-border)]");
		expect(errorCard?.className).toContain("bg-[var(--color-danger-soft)]");
		expect(errorLegend?.tagName).toBe("LEGEND");
		expect(errorLegend?.textContent).toBe("Authorized to work in the United States");
		expect(errorFieldset?.getAttribute("aria-invalid")).toBeNull();
		expect(errorFieldset?.getAttribute("aria-describedby")).toBe(
			"us-auth-description us-auth-error",
		);
		expect(errorDescription?.textContent).toBe(
			"Used for legal work-authorization questions on job forms.",
		);
		expect(errorAlert?.id).toBe("us-auth-error");
		expect(errorAlert?.textContent).toBe(
			"Please select Yes or No to confirm US work authorization.",
		);

		const neutralFieldset = container.querySelector("#without-error fieldset");
		expect(neutralFieldset?.firstElementChild?.tagName).toBe("LEGEND");
		expect(neutralFieldset?.firstElementChild?.textContent).toBe("Willing to relocate (optional)");
		expect(neutralFieldset?.getAttribute("aria-invalid")).toBeNull();
		expect(neutralFieldset?.getAttribute("aria-describedby")).toBeNull();
		expect(container.querySelector('#without-error [role="alert"]')).toBeNull();
	});

	it("validates Step 2 email format and US work authorization inline, scrolls respecting reduced motion, and focuses the first invalid control", async () => {
		const profile = CandidateProfileSchema.parse({});
		const scrolled: Array<{ tag: string; behavior: ScrollBehavior | undefined }> = [];
		const origScrollIntoView = happyWindow.HTMLElement.prototype.scrollIntoView;
		const origMatchMedia = happyWindow.matchMedia;
		let reducedMotion = false;

		happyWindow.HTMLElement.prototype.scrollIntoView = function (
			options?: boolean | ScrollIntoViewOptions,
		) {
			scrolled.push({
				tag: this.tagName,
				behavior: typeof options === "object" ? options.behavior : undefined,
			});
		};
		happyWindow.matchMedia = ((query: string) => ({
			matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		})) as unknown as typeof happyWindow.matchMedia;

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<OnboardingWizard profile={profile} onProfileChange={() => {}} onComplete={() => {}} />,
				);
			});

			await act(async () => {
				findButtonByText(container, "Enter details manually").click();
			});

			// Step 2 uses a <form noValidate>
			const form = container.querySelector("form");
			expect(form).not.toBeNull();
			expect(form?.hasAttribute("novalidate")).toBe(true);

			// Fill First Name, Last Name, Country, and an invalid email; leave US work auth unset
			await act(async () => {
				setInputValue(findInputByLabel(container, "First Name"), "Jane");
				setInputValue(findInputByLabel(container, "Last Name"), "Doe");
				setInputValue(findInputByLabel(container, "Email"), "jane.doe@");
				setInputValue(findInputByLabel(container, "Country"), "United States");
			});

			scrolled.length = 0;
			await act(async () => {
				form?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
			});

			const emailInput = findInputByLabel(container, "Email");
			expect(emailInput.getAttribute("aria-invalid")).toBe("true");
			expect(document.activeElement).toBe(emailInput);
			expect(scrolled[0]?.behavior).toBe("smooth");
			expect(container.textContent).toContain("Enter a valid email address.");
			expect(container.textContent).toContain(
				"Please select Yes or No to confirm US work authorization.",
			);
			expect(container.textContent).toContain(
				"Please select Yes or No to confirm visa sponsorship.",
			);

			// Fix email -> next failure focuses first invalid US work authorization group with reduced motion
			reducedMotion = true;
			scrolled.length = 0;
			await act(async () => {
				setInputValue(emailInput, "jane.doe@example.com");
			});
			await act(async () => {
				findButtonByText(container, "Save & Continue").click();
			});

			expect(scrolled[0]?.behavior).toBe("auto");
			const fieldsets = Array.from(container.querySelectorAll("fieldset"));
			expect(fieldsets[0]?.getAttribute("aria-invalid")).toBeNull();
			expect(fieldsets[1]?.getAttribute("aria-invalid")).toBeNull();
			expect(fieldsets[0]?.getAttribute("aria-describedby")).toContain("-error");
			expect(fieldsets[1]?.getAttribute("aria-describedby")).toContain("-error");
			expect(fieldsets[0]?.contains(document.activeElement)).toBe(true);
		} finally {
			happyWindow.HTMLElement.prototype.scrollIntoView = origScrollIntoView;
			happyWindow.matchMedia = origMatchMedia;
		}
	});

	it("clears Step 2 validation errors on Back navigation, stepper navigation, and resume upload", async () => {
		let savedProfile = CandidateProfileSchema.parse({});
		localStore.setProfile = async (next: CandidateProfile) => {
			savedProfile = structuredClone(next);
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={savedProfile}
					onProfileChange={(next) => {
						savedProfile = next;
					}}
					onComplete={() => {}}
				/>,
			);
		});

		// Navigate to Step 2 and trigger validation errors
		await act(async () => {
			findButtonByText(container, "Enter details manually").click();
		});
		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		expect(container.querySelectorAll('[role="alert"]').length).toBeGreaterThan(0);

		// Navigate back via Back button -> return to Step 2 -> zero stale errors
		await act(async () => {
			findButtonByText(container, "Back").click();
		});
		await act(async () => {
			findButtonByText(container, "Enter details manually").click();
		});
		expect(container.querySelectorAll('[role="alert"]').length).toBe(0);

		// Trigger errors again, navigate via Step 1 stepper -> upload markdown resume -> return to Step 2
		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		expect(container.querySelectorAll('[role="alert"]').length).toBeGreaterThan(0);

		const stepButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Onboarding steps"] button'),
		);
		await act(async () => {
			stepButtons[0]?.click();
		});

		const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
		expect(fileInput).not.toBeNull();
		const mdFile = new happyWindow.File(
			["# Jane Doe\njane.doe@example.com\n\n## Experience\n- Engineer at Acme\n"],
			"jane-doe.md",
			{ type: "text/markdown" },
		) as unknown as File;
		Object.defineProperty(fileInput, "files", {
			value: [mdFile],
			configurable: true,
		});
		await act(async () => {
			fileInput?.dispatchEvent(new window.Event("change", { bubbles: true }));
		});
		await flushMicrotasks();

		// After resume upload, Step 1 switches to primary "Continue to Review"
		expect(findButtonByText(container, "Continue to Review")).toBeDefined();
		expect(container.textContent).not.toContain("Enter details manually");
		expect(container.textContent).not.toContain("Skip for now");

		await act(async () => {
			findButtonByText(container, "Continue to Review").click();
		});
		expect(container.querySelectorAll('[role="alert"]').length).toBe(0);
	});

	it("shows one state-aware Step 1 CTA and unlocks Step 3 in the stepper whenever strength.canFillPage is true while persisting Step 2 edits", async () => {
		let savedProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			variants: [
				{
					id: "v1",
					name: "Main Resume",
					fileName: "jane-doe.pdf",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			activeVariantId: "v1",
		});
		const persistedSnapshots: CandidateProfile[] = [];
		localStore.setProfile = async (next: CandidateProfile) => {
			savedProfile = structuredClone(next);
			persistedSnapshots.push(savedProfile);
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={savedProfile}
					onProfileChange={(next) => {
						savedProfile = next;
					}}
					onComplete={() => {}}
				/>,
			);
		});

		// With an existing resume variant, Step 1 shows only the primary "Continue to Review" CTA
		expect(findButtonByText(container, "Continue to Review").className).toContain("bg-brand");
		expect(container.textContent).not.toContain("Enter details manually");
		expect(container.textContent).not.toContain("Skip for now");

		// Step 3 is unlocked directly from Step 1 when canFillPage is true
		const step1Nav = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Onboarding steps"] button'),
		);
		expect(step1Nav[2]?.disabled).toBe(false);

		// Go to Step 2, edit City, and jump straight to Step 3 via the stepper
		await act(async () => {
			findButtonByText(container, "Continue to Review").click();
		});
		await act(async () => {
			setInputValue(findInputByLabel(container, "City"), "Seattle");
		});
		const step2Nav = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Onboarding steps"] button'),
		);
		expect(step2Nav[2]?.disabled).toBe(false);
		await act(async () => {
			step2Nav[2]?.click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("You're ready to start applying");
		expect(persistedSnapshots.at(-1)?.personal.city).toBe("Seattle");
	});

	it("deep-links Step 3 ProfileStrengthCard 'Add History' and 'Add Links' actions into ProfileForm sections via DashboardApp", async () => {
		const scrolledTargets: Array<{ id: string; behavior: ScrollBehavior | undefined }> = [];
		const origScrollIntoView = happyWindow.HTMLElement.prototype.scrollIntoView;
		const origMatchMedia = happyWindow.matchMedia;

		happyWindow.HTMLElement.prototype.scrollIntoView = function (
			options?: boolean | ScrollIntoViewOptions,
		) {
			scrolledTargets.push({
				id: this.id,
				behavior: typeof options === "object" ? options.behavior : undefined,
			});
		};
		happyWindow.matchMedia = ((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		})) as unknown as typeof happyWindow.matchMedia;

		try {
			const cases = [
				{ buttonText: "Add History", expectedAnchor: "profile-section-experience-education" },
				{ buttonText: "Add Links", expectedAnchor: "profile-section-links-defaults" },
			] as const;

			for (const testCase of cases) {
				if (root) {
					await act(async () => {
						root?.unmount();
					});
					root = null;
				}
				scrolledTargets.length = 0;
				happyWindow.location.hash = "#onboarding";
				let storedProfile = CandidateProfileSchema.parse({
					onboardingCompleted: false,
					personal: {
						firstName: "Jane",
						lastName: "Doe",
						email: "jane@example.com",
						country: "United States",
					},
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
				});
				localStore.getProfile = async () => storedProfile;
				localStore.setProfile = async (next: CandidateProfile) => {
					storedProfile = structuredClone(next);
				};
				localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
				localStore.getHistory = async () => HistoryStoreSchema.parse({});
				localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

				root = createRootFn(container);
				await act(async () => {
					root?.render(<DashboardApp />);
				});
				await flushMicrotasks();

				// Jump directly to Step 3 via stepper (canFillPage is true)
				const navButtons = Array.from(
					container.querySelectorAll<HTMLButtonElement>(
						'nav[aria-label="Onboarding steps"] button',
					),
				);
				await act(async () => {
					navButtons[2]?.click();
				});
				await flushMicrotasks();

				// Click optional section CTA on Step 3
				await act(async () => {
					findButtonByText(container, testCase.buttonText).click();
				});
				await flushMicrotasks();

				expect(storedProfile.onboardingCompleted).toBe(true);
				expect(happyWindow.location.hash).toBe("#profile");
				expect(scrolledTargets).toEqual([{ id: testCase.expectedAnchor, behavior: "smooth" }]);
				const targetSection = container.querySelector<HTMLElement>(`#${testCase.expectedAnchor}`);
				expect(targetSection).not.toBeNull();
				expect(targetSection?.contains(document.activeElement)).toBe(true);
			}
		} finally {
			happyWindow.HTMLElement.prototype.scrollIntoView = origScrollIntoView;
			happyWindow.matchMedia = origMatchMedia;
		}
	});

	it("validates LinkedIn URL inline on blur and Step 2 submit, focuses the field, and accepts empty, whitespace-only, and https:// URLs", async () => {
		let savedProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane.doe@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		let setProfileCalls = 0;
		localStore.setProfile = async (next: CandidateProfile) => {
			setProfileCalls += 1;
			savedProfile = structuredClone(next);
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={savedProfile}
					onProfileChange={(next) => {
						savedProfile = next;
					}}
					onComplete={() => {}}
				/>,
			);
		});

		await act(async () => {
			findButtonByText(container, "Enter details manually").click();
		});

		const linkedInInput = findInputByLabel(container, "LinkedIn URL (optional)");
		expect(linkedInInput.type).toBe("url");

		// Blur with a scheme-less URL shows inline guidance immediately
		await act(async () => {
			linkedInInput.focus();
			setInputValue(linkedInInput, "linkedin.com/in/jane-doe");
			linkedInInput.blur();
		});
		expect(linkedInInput.getAttribute("aria-invalid")).toBe("true");
		expect(container.textContent).toContain("Include https:// at the start of this URL.");

		// Editing the LinkedIn field clears the inline error
		await act(async () => {
			setInputValue(linkedInInput, "linkedin.com/in/jane-doe-updated");
		});
		expect(linkedInInput.getAttribute("aria-invalid")).toBeNull();

		// Submitting Step 2 with a scheme-less URL blocks save, shows banner + inline error, and focuses LinkedIn input
		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		await flushMicrotasks();
		expect(setProfileCalls).toBe(0);
		expect(linkedInInput.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(linkedInInput);
		const alerts = Array.from(container.querySelectorAll('[role="alert"]')).map((el) =>
			el.textContent?.trim(),
		);
		expect(alerts).toContain("Include https:// at the start of this URL.");

		// Whitespace-only LinkedIn URL stays valid and advances to Step 3
		await act(async () => {
			setInputValue(linkedInInput, "   ");
			linkedInInput.blur();
		});
		expect(linkedInInput.getAttribute("aria-invalid")).toBeNull();
		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		await flushMicrotasks();
		expect(setProfileCalls).toBe(1);
		expect(container.textContent).toContain("You're ready to start applying");

		// Go back to Step 2 and verify empty and https:// URLs both save cleanly
		await act(async () => {
			findButtonByText(container, "Back").click();
		});
		await act(async () => {
			setInputValue(findInputByLabel(container, "LinkedIn URL (optional)"), "");
		});
		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		await flushMicrotasks();
		expect(setProfileCalls).toBe(2);
		expect(container.textContent).toContain("You're ready to start applying");

		await act(async () => {
			findButtonByText(container, "Back").click();
		});
		await act(async () => {
			setInputValue(
				findInputByLabel(container, "LinkedIn URL (optional)"),
				"https://linkedin.com/in/jane-doe",
			);
		});
		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		await flushMicrotasks();
		expect(setProfileCalls).toBe(3);
		expect(savedProfile.personal.linkedinUrl).toBe("https://linkedin.com/in/jane-doe");
		expect(container.textContent).toContain("You're ready to start applying");
	});

	it("catches a pre-filled scheme-less LinkedIn URL when jumping to Step 3 and focuses the LinkedIn input before saving", async () => {
		const prefilledProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane.doe@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		// Simulate a resume import / external draft that pre-filled a scheme-less LinkedIn URL
		prefilledProfile.personal.linkedinUrl = "linkedin.com/in/jane-doe";

		let setProfileCalls = 0;
		localStore.setProfile = async () => {
			setProfileCalls += 1;
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={prefilledProfile}
					onProfileChange={() => {}}
					onComplete={() => {}}
				/>,
			);
		});

		const stepButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Onboarding steps"] button'),
		);
		expect(stepButtons[2]?.disabled).toBe(false);

		await act(async () => {
			stepButtons[2]?.click();
		});
		await flushMicrotasks();

		expect(setProfileCalls).toBe(0);
		expect(container.textContent).toContain("Step 2: Confirm contact info & work authorization");
		const linkedInInput = findInputByLabel(container, "LinkedIn URL (optional)");
		expect(linkedInInput.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(linkedInInput);
		expect(container.textContent).toContain("Include https:// at the start of this URL.");
	});

	it("formats ZodError save failures into safe toast copy instead of raw JSON across Step 2, stepper jump, and finish", async () => {
		const createLinkedInZodError = () => {
			try {
				CandidateProfileSchema.parse({
					personal: {
						linkedinUrl: "linkedin.com/in/jane-doe",
					},
				});
			} catch (err) {
				return err;
			}
			throw new Error("Expected CandidateProfileSchema.parse to throw");
		};

		const baseProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane.doe@example.com",
				country: "United States",
				linkedinUrl: "https://linkedin.com/in/jane-doe",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});

		// 1. handleContinueFromStep2 catch path
		localStore.setProfile = async () => {
			throw createLinkedInZodError();
		};
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard profile={baseProfile} onProfileChange={() => {}} onComplete={() => {}} />,
			);
		});
		await act(async () => {
			findButtonByText(container, "Enter details manually").click();
		});
		await act(async () => {
			findButtonByText(container, "Save & Continue").click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain(
			"Some profile fields are invalid. Please review the highlighted entries and try saving again.",
		);
		expect(container.textContent).not.toContain('"code"');
		expect(container.textContent).not.toContain('"path"');
		const linkedInInput = findInputByLabel(container, "LinkedIn URL (optional)");
		expect(linkedInInput.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(linkedInInput);
		expect(container.textContent).toContain("Include https:// at the start of this URL.");

		// 2. handleJumpToStep(3) from Step 1 catch path
		await act(async () => {
			findButtonByText(container, "Back").click();
		});
		const step1Nav = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Onboarding steps"] button'),
		);
		await act(async () => {
			step1Nav[2]?.click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain(
			"Some profile fields are invalid. Please review the highlighted entries and try saving again.",
		);
		expect(container.textContent).not.toContain('"code"');

		// 3. handleFinish on Step 3 catch path
		let shouldThrow = false;
		localStore.setProfile = async () => {
			if (shouldThrow) {
				throw createLinkedInZodError();
			}
		};
		await act(async () => {
			step1Nav[2]?.click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain("You're ready to start applying");

		shouldThrow = true;
		await act(async () => {
			findButtonByText(container, "Start Applying").click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain(
			"Some profile fields are invalid. Please review the highlighted entries and try saving again.",
		);
		expect(container.textContent).not.toContain('"code"');
	});
});
