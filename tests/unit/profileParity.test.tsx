import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { fillForm, resolveProfileValue } from "../../src/core/engine/humanFiller";
import { type CandidateProfile, CandidateProfileSchema } from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

interface SavedGlobals {
	window: unknown;
	document: unknown;
	navigator: unknown;
	HTMLElement: unknown;
	HTMLInputElement: unknown;
	HTMLSelectElement: unknown;
	HTMLTextAreaElement: unknown;
	Event: unknown;
	MouseEvent: unknown;
	KeyboardEvent: unknown;
	IS_REACT_ACT_ENVIRONMENT: unknown;
}

describe("EEO, visa, address, international work auth, and skills parity", () => {
	let happyWindow: Window;
	let savedGlobals: SavedGlobals;
	let originalSetProfile: typeof localStore.setProfile;

	beforeEach(() => {
		happyWindow = new Window({ url: "https://example.com/" });
		const g = globalThis as Record<string, unknown>;
		savedGlobals = {
			window: g.window,
			document: g.document,
			navigator: g.navigator,
			HTMLElement: g.HTMLElement,
			HTMLInputElement: g.HTMLInputElement,
			HTMLSelectElement: g.HTMLSelectElement,
			HTMLTextAreaElement: g.HTMLTextAreaElement,
			Event: g.Event,
			MouseEvent: g.MouseEvent,
			KeyboardEvent: g.KeyboardEvent,
			IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
		};

		g.window = happyWindow;
		g.document = happyWindow.document;
		g.navigator = happyWindow.navigator;
		g.HTMLElement = happyWindow.HTMLElement;
		g.HTMLInputElement = happyWindow.HTMLInputElement;
		g.HTMLSelectElement = happyWindow.HTMLSelectElement;
		g.HTMLTextAreaElement = happyWindow.HTMLTextAreaElement;
		g.Event = happyWindow.Event;
		g.MouseEvent = happyWindow.MouseEvent;
		g.KeyboardEvent = happyWindow.KeyboardEvent;
		g.IS_REACT_ACT_ENVIRONMENT = true;

		originalSetProfile = localStore.setProfile;
	});

	afterEach(() => {
		localStore.setProfile = originalSetProfile;
		happyWindow.close();
		const g = globalThis as Record<string, unknown>;
		for (const [key, value] of Object.entries(savedGlobals)) {
			if (value === undefined) {
				delete g[key];
			} else {
				g[key] = value;
			}
		}
	});

	it("renders all OFCCP race categories without Hispanic/Latino, plus separate Hispanic and Sexual Orientation selectors in EeoSection", async () => {
		const { createRoot } = await import("react-dom/client");
		const { EeoSection } = await import("../../src/features/profile/components/EeoSection");

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		let latestEeo = CandidateProfileSchema.parse({}).eeo;
		const renderSection = (eeo: CandidateProfile["eeo"]) =>
			act(() => {
				root.render(
					<EeoSection
						eeo={eeo}
						onChange={(next) => {
							latestEeo = next;
						}}
					/>,
				);
			});

		await renderSection(latestEeo);

		const selects = Array.from(container.querySelectorAll("select"));
		const getSelectByLabel = (labelText: string): HTMLSelectElement => {
			for (const select of selects) {
				const label = container.querySelector(`label[for="${select.id}"]`);
				if (label?.textContent?.trim() === labelText) {
					return select;
				}
			}
			throw new Error(`Select with label "${labelText}" not found`);
		};

		const hispanicSelect = getSelectByLabel("Hispanic or Latino");
		const raceSelect = getSelectByLabel("Race");
		const orientationSelect = getSelectByLabel("Sexual Orientation");

		const raceOptionValues = Array.from(raceSelect.options).map((o) => o.value);
		expect(raceOptionValues).toContain("American Indian or Alaska Native");
		expect(raceOptionValues).toContain("Native Hawaiian or Other Pacific Islander");
		expect(raceOptionValues).not.toContain("Hispanic or Latino");

		await act(() => {
			hispanicSelect.value = "Yes";
			hispanicSelect.dispatchEvent(new Event("change", { bubbles: true }));
		});
		expect(latestEeo.hispanicLatino).toBe("Yes");

		await renderSection(latestEeo);
		await act(() => {
			raceSelect.value = "American Indian or Alaska Native";
			raceSelect.dispatchEvent(new Event("change", { bubbles: true }));
		});
		expect(latestEeo.raceEthnicity).toBe("American Indian or Alaska Native");

		await renderSection(latestEeo);
		await act(() => {
			orientationSelect.value = "Bisexual";
			orientationSelect.dispatchEvent(new Event("change", { bubbles: true }));
		});
		expect(latestEeo.sexualOrientation).toBe("Bisexual");

		await act(() => {
			root.unmount();
		});
	});

	it("allows editing and saving street address, pronouns, phone country code, visa status, authorized countries, skills, and EEO fields in ProfileForm", async () => {
		const { createRoot } = await import("react-dom/client");
		const { ProfileForm } = await import("../../src/features/profile/components/ProfileForm");

		let savedProfile: CandidateProfile | null = null;
		localStore.setProfile = async (next) => {
			savedProfile = next;
		};

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		const initialProfile = CandidateProfileSchema.parse({});

		await act(() => {
			root.render(
				<ProfileForm
					profile={initialProfile}
					onSaved={(next) => {
						savedProfile = next;
					}}
				/>,
			);
		});

		const getControlByLabel = <T extends HTMLInputElement | HTMLSelectElement>(
			labelText: string,
		): T => {
			const labels = Array.from(container.querySelectorAll("label"));
			for (const label of labels) {
				if (label.textContent?.trim() === labelText) {
					const forId = label.getAttribute("for");
					if (forId) {
						const el = document.getElementById(forId) as T | null;
						if (el) return el;
					}
				}
			}
			throw new Error(`Control with label "${labelText}" not found`);
		};

		const setInputValue = (input: HTMLInputElement, value: string) => {
			const setter = Object.getOwnPropertyDescriptor(
				window.HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(input, value);
			input.dispatchEvent(new Event("input", { bubbles: true }));
			input.dispatchEvent(new Event("change", { bubbles: true }));
		};

		await act(() => {
			setInputValue(getControlByLabel<HTMLInputElement>("Pronouns"), "they/them");
			setInputValue(getControlByLabel<HTMLInputElement>("Phone Country Code"), "+44");
			setInputValue(getControlByLabel<HTMLInputElement>("Street Address"), "221B Baker Street");
			setInputValue(getControlByLabel<HTMLInputElement>("Visa Status"), "UK Skilled Worker");
			setInputValue(
				getControlByLabel<HTMLInputElement>("Authorized Work Countries"),
				"United Kingdom, Canada",
			);
			setInputValue(getControlByLabel<HTMLInputElement>("Profile Skills"), "TypeScript, GraphQL");
		});

		await act(() => {
			const hispanicSelect = getControlByLabel<HTMLSelectElement>("Hispanic or Latino");
			hispanicSelect.value = "No";
			hispanicSelect.dispatchEvent(new Event("change", { bubbles: true }));

			const raceSelect = getControlByLabel<HTMLSelectElement>("Race");
			raceSelect.value = "Native Hawaiian or Other Pacific Islander";
			raceSelect.dispatchEvent(new Event("change", { bubbles: true }));

			const orientationSelect = getControlByLabel<HTMLSelectElement>("Sexual Orientation");
			orientationSelect.value = "Queer";
			orientationSelect.dispatchEvent(new Event("change", { bubbles: true }));
		});

		const saveButton = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Save Profile"),
		);
		expect(saveButton).toBeDefined();

		await act(async () => {
			saveButton?.click();
			await Promise.resolve();
		});

		expect(savedProfile).not.toBeNull();
		const finalProfile = savedProfile as unknown as CandidateProfile;
		expect(finalProfile.personal.pronouns).toBe("they/them");
		expect(finalProfile.personal.phoneCountryCode).toBe("+44");
		expect(finalProfile.personal.streetAddress).toBe("221B Baker Street");
		expect(finalProfile.workAuthorization.visaStatus).toBe("UK Skilled Worker");
		expect(finalProfile.workAuthorization.authorizedCountries).toEqual([
			"United Kingdom",
			"Canada",
		]);
		expect(finalProfile.skills).toEqual(["TypeScript", "GraphQL"]);
		expect(finalProfile.eeo.hispanicLatino).toBe("No");
		expect(finalProfile.eeo.raceEthnicity).toBe("Native Hawaiian or Other Pacific Islander");
		expect(finalProfile.eeo.sexualOrientation).toBe("Queer");

		await act(() => {
			root.unmount();
		});
	});

	it("fills street address, pronouns, phone country code, visa status, Hispanic ethnicity, race, and sexual orientation when present and skips them when empty", async () => {
		const html = `
			<form id="application_form">
				<label for="street_address">Street Address</label>
				<input id="street_address" name="street_address" type="text" />

				<label for="pronouns">Preferred Pronouns</label>
				<input id="pronouns" name="pronouns" type="text" />

				<label for="phone_country_code">Phone Country Code</label>
				<input id="phone_country_code" name="phone_country_code" type="text" />

				<label for="visa_status">Visa Status</label>
				<input id="visa_status" name="visa_status" type="text" />

				<label for="job_application_hispanic_ethnicity">Are you Hispanic or Latino?</label>
				<select id="job_application_hispanic_ethnicity" name="job_application[hispanic_ethnicity]">
					<option value="">Select...</option>
					<option value="Yes">Yes</option>
					<option value="No">No</option>
				</select>

				<label for="job_application_race">Race</label>
				<select id="job_application_race" name="job_application[race]">
					<option value="">Select...</option>
					<option value="White">White</option>
					<option value="Asian">Asian</option>
				</select>

				<label for="sexual_orientation">Sexual Orientation</label>
				<select id="sexual_orientation" name="sexual_orientation">
					<option value="">Select...</option>
					<option value="Bisexual">Bisexual</option>
					<option value="Decline to self-identify">Decline to self-identify</option>
				</select>
			</form>
		`;

		const populatedProfile = CandidateProfileSchema.parse({
			personal: {
				streetAddress: "742 Evergreen Terrace",
				pronouns: "she/her",
				phoneCountryCode: "+1",
			},
			workAuthorization: {
				visaStatus: "H-1B",
			},
			eeo: {
				hispanicLatino: "Yes",
				raceEthnicity: "White",
				sexualOrientation: "Bisexual",
			},
		});

		expect(resolveProfileValue("streetAddress", populatedProfile)).toBe("742 Evergreen Terrace");
		expect(resolveProfileValue("pronouns", populatedProfile)).toBe("she/her");
		expect(resolveProfileValue("phoneCountryCode", populatedProfile)).toBe("+1");
		expect(resolveProfileValue("hispanicLatino", populatedProfile)).toBe("Yes");

		document.body.innerHTML = html;
		const populatedResult = await fillForm(
			document,
			"https://boards.greenhouse.io/acme/jobs/12345",
			{
				profile: populatedProfile,
				delayRangeMs: [0, 0],
				applyHighlights: false,
				scrollToFirstMissing: false,
			},
		);

		expect(populatedResult.filledCount).toBe(7);
		expect((document.getElementById("street_address") as HTMLInputElement).value).toBe(
			"742 Evergreen Terrace",
		);
		expect((document.getElementById("pronouns") as HTMLInputElement).value).toBe("she/her");
		expect((document.getElementById("phone_country_code") as HTMLInputElement).value).toBe("+1");
		expect((document.getElementById("visa_status") as HTMLInputElement).value).toBe("H-1B");
		expect(
			(document.getElementById("job_application_hispanic_ethnicity") as HTMLSelectElement).value,
		).toBe("Yes");
		expect((document.getElementById("job_application_race") as HTMLSelectElement).value).toBe(
			"White",
		);
		expect((document.getElementById("sexual_orientation") as HTMLSelectElement).value).toBe(
			"Bisexual",
		);

		// Empty profile must skip all optional fields without guessing defaults
		const emptyProfile = CandidateProfileSchema.parse({});
		expect(resolveProfileValue("streetAddress", emptyProfile)).toBeNull();
		expect(resolveProfileValue("pronouns", emptyProfile)).toBeNull();
		expect(resolveProfileValue("phoneCountryCode", emptyProfile)).toBeNull();
		expect(resolveProfileValue("visaStatus", emptyProfile)).toBeNull();
		expect(resolveProfileValue("hispanicLatino", emptyProfile)).toBeNull();
		expect(resolveProfileValue("sexualOrientation", emptyProfile)).toBeNull();

		document.body.innerHTML = html;
		const emptyResult = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/12345", {
			profile: emptyProfile,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		expect(emptyResult.filledCount).toBe(0);
		expect((document.getElementById("street_address") as HTMLInputElement).value).toBe("");
		expect(
			(document.getElementById("job_application_hispanic_ethnicity") as HTMLSelectElement).value,
		).toBe("");
		expect((document.getElementById("sexual_orientation") as HTMLSelectElement).value).toBe("");
	});

	it("displays street address, pronouns, phone country code, authorized countries, visa status, and merged profile skills in QuickCopyProfileTab", async () => {
		const { createRoot } = await import("react-dom/client");
		const { QuickCopyProfileTab } = await import(
			"../../src/entrypoints/sidepanel/QuickCopyProfileTab"
		);

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Mateo",
				lastName: "Silva",
				pronouns: "he/him",
				phoneCountryCode: "+1",
				phone: "555-0199",
				streetAddress: "500 Market St",
			},
			workAuthorization: {
				authorizedInUS: true,
				authorizedCountries: ["United States", "Canada"],
				visaStatus: "US Citizen",
			},
			skills: ["TypeScript", "SQL"],
		});

		// Render WITHOUT an active resume variant first
		await act(() => {
			root.render(
				<QuickCopyProfileTab profile={profile} activeVariant={null} onOpenDashboard={() => {}} />,
			);
		});

		const textWithoutVariant = container.textContent ?? "";
		expect(textWithoutVariant).toContain("500 Market St");
		expect(textWithoutVariant).toContain("he/him");
		expect(textWithoutVariant).toContain("+1");
		expect(textWithoutVariant).toContain("United States, Canada");
		expect(textWithoutVariant).toContain("US Citizen");
		expect(textWithoutVariant).toContain("TypeScript");
		expect(textWithoutVariant).toContain("SQL");

		// Render WITH an active resume variant to verify deduplicated skill merging
		await act(() => {
			root.render(
				<QuickCopyProfileTab
					profile={profile}
					activeVariant={{
						id: "var-1",
						name: "Staff Engineer",
						blobKey: null,
						fileName: "mateo.pdf",
						mimeType: "application/pdf",
						fileSizeBytes: 100,
						summary: "",
						skills: ["sql", "Rust"],
						rawText: "",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					}}
					onOpenDashboard={() => {}}
				/>,
			);
		});

		const skillsHeading = Array.from(container.querySelectorAll("h2")).find(
			(h) => h.textContent?.trim() === "Skills",
		);
		const skillsList = skillsHeading?.id
			? container.querySelector(`ul[aria-labelledby="${skillsHeading.id}"]`)
			: null;
		const skillButtons = Array.from(skillsList?.querySelectorAll("button") ?? []).map(
			(btn) => btn.textContent,
		);
		expect(skillButtons).toEqual(["TypeScript, copy skill", "SQL, copy skill", "Rust, copy skill"]);

		await act(() => {
			root.unmount();
		});
	});

	it("falls back streetAddress to structured location when streetAddress is empty while preserving exact streetAddress and empty-profile null", () => {
		const withStreet = CandidateProfileSchema.parse({
			personal: {
				streetAddress: "742 Evergreen Terrace",
				city: "Boston",
				state: "MA",
				country: "United States",
			},
		});
		expect(resolveProfileValue("streetAddress", withStreet)).toBe("742 Evergreen Terrace");

		const withStructuredLocation = CandidateProfileSchema.parse({
			personal: {
				location: "Boston, MA",
				city: "Boston",
				state: "MA",
				country: "United States",
			},
		});
		expect(resolveProfileValue("streetAddress", withStructuredLocation)).toBe(
			"Boston, MA, United States",
		);

		const withFreeformLocation = CandidateProfileSchema.parse({
			personal: {
				location: "Remote - US",
			},
		});
		expect(resolveProfileValue("streetAddress", withFreeformLocation)).toBe("Remote - US");

		const emptyProfile = CandidateProfileSchema.parse({});
		expect(resolveProfileValue("streetAddress", emptyProfile)).toBeNull();
	});

	it("resolves profileSummary from active variant with fallback to first experience summary and fills Workable cover letter textarea safely", async () => {
		const variantSummaryProfile = CandidateProfileSchema.parse({
			experience: [
				{
					id: "exp-1",
					company: "Acme Analytics",
					title: "Senior Data Analyst",
					summary: "Experience-level summary",
				},
			],
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Analytics Resume",
					summary: "Variant-level summary",
					rawText: "Raw resume text that must never be copied into cover letter",
					coverLetterText: "Dear Hiring Manager, I am excited to apply.",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		expect(resolveProfileValue("profileSummary", variantSummaryProfile)).toBe(
			"Variant-level summary",
		);

		const expFallbackProfile = CandidateProfileSchema.parse({
			experience: [
				{
					id: "exp-1",
					company: "Acme Analytics",
					title: "Senior Data Analyst",
					summary: "Experience-level summary",
				},
			],
		});
		expect(resolveProfileValue("profileSummary", expFallbackProfile)).toBe(
			"Experience-level summary",
		);
		expect(resolveProfileValue("profileSummary", CandidateProfileSchema.parse({}))).toBeNull();

		const workableHtml = `
			<form data-ui="application-form">
				<label for="headline">Headline</label>
				<input id="headline" name="headline" type="text" />
				<label for="summary">Summary</label>
				<textarea id="summary" name="summary"></textarea>
				<label for="cover_letter">Cover letter *</label>
				<textarea id="cover_letter" name="cover_letter" required></textarea>
			</form>
		`;

		// 1. Fills headline, summary, and cover letter textarea when coverLetterText is provided
		document.body.innerHTML = workableHtml;
		const filledRes = await fillForm(document, "https://apply.workable.com/example/j/12345/", {
			profile: variantSummaryProfile,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});
		expect(filledRes.filledCount).toBe(3);
		expect((document.getElementById("headline") as HTMLInputElement).value).toBe(
			"Senior Data Analyst",
		);
		expect((document.getElementById("summary") as HTMLTextAreaElement).value).toBe(
			"Variant-level summary",
		);
		expect((document.getElementById("cover_letter") as HTMLTextAreaElement).value).toBe(
			"Dear Hiring Manager, I am excited to apply.",
		);

		// 2. Leaves cover letter textarea unmatched when coverLetterText is absent (never copies rawText)
		const baseVariant = variantSummaryProfile.variants[0];
		expect(baseVariant).toBeDefined();
		const noCoverLetterProfile = CandidateProfileSchema.parse({
			...variantSummaryProfile,
			variants: baseVariant
				? [
						{
							...baseVariant,
							coverLetterText: undefined,
						},
					]
				: [],
		});
		document.body.innerHTML = workableHtml;
		const noCoverRes = await fillForm(document, "https://apply.workable.com/example/j/12345/", {
			profile: noCoverLetterProfile,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});
		expect(noCoverRes.filledCount).toBe(2);
		expect((document.getElementById("cover_letter") as HTMLTextAreaElement).value).toBe("");
		expect(noCoverRes.missingFields.map((f) => f.id)).toEqual(["cover_letter"]);

		// 3. Dictionary exact match takes precedence over coverLetterText
		document.body.innerHTML = workableHtml;
		await fillForm(document, "https://apply.workable.com/example/j/12345/", {
			profile: variantSummaryProfile,
			dictionary: [
				{
					id: "dict-cover-1",
					normalizedLabel: "cover letter",
					fieldType: "textarea",
					answerValue: "Custom dictionary cover letter answer",
					keywords: ["cover", "letter"],
					usageCount: 1,
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});
		expect((document.getElementById("cover_letter") as HTMLTextAreaElement).value).toBe(
			"Custom dictionary cover letter answer",
		);
	});
});
