import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { ZodError } from "zod";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	PersonalInfoSchema,
	validateProfileEmail,
	validateProfileUrl,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import {
	ProfileForm,
	type ProfileFormHandle,
} from "../../src/features/profile/components/ProfileForm";

function makeProfile(
	personalOverrides: Partial<CandidateProfile["personal"]> = {},
	profileOverrides: Partial<Omit<CandidateProfile, "personal">> = {},
): CandidateProfile {
	return CandidateProfileSchema.parse({
		onboardingCompleted: true,
		...profileOverrides,
		personal: {
			firstName: "Alex",
			lastName: "Rivera",
			fullName: "Alex Rivera",
			email: "alex@example.com",
			phone: "(555) 234-5678",
			city: "San Francisco",
			state: "CA",
			country: "United States",
			postalCode: "94107",
			...personalOverrides,
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
			...(profileOverrides.workAuthorization ?? {}),
		},
	});
}

function setInputValue(happyWindow: Window, input: HTMLInputElement, value: string) {
	const valueTracker = (input as unknown as { _valueTracker?: { setValue: (v: string) => void } })
		._valueTracker;
	const previousValue = input.value;
	const nativeSetter = Object.getOwnPropertyDescriptor(
		happyWindow.HTMLInputElement.prototype,
		"value",
	)?.set;
	nativeSetter?.call(input, value);
	if (valueTracker) {
		valueTracker.setValue(previousValue);
	}
	input.dispatchEvent(new happyWindow.Event("input", { bubbles: true }) as unknown as Event);
}

function blurInput(happyWindow: Window, input: HTMLInputElement) {
	input.dispatchEvent(
		new happyWindow.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
	);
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
	const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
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

describe("Profile links card, required badges, inline validation, ZodError mapping, and autofill-paused toast", () => {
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
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		CSS: globalThis.CSS,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalSetProfile = localStore.setProfile;

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html#profile" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			Element: happyWindow.Element,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			Event: happyWindow.Event,
			FocusEvent: happyWindow.FocusEvent,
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
		localStore.setProfile = originalSetProfile;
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

	it("accepts empty strings and valid email/HTTP(S) URLs in PersonalInfoSchema while rejecting malformed values", () => {
		expect(validateProfileEmail("")).toBeUndefined();
		expect(validateProfileEmail("   ")).toBeUndefined();
		expect(validateProfileEmail("alex@example.com")).toBeUndefined();
		expect(validateProfileEmail("alex@invalid")).toBe("Enter a valid email address.");

		expect(validateProfileUrl("")).toBeUndefined();
		expect(validateProfileUrl("   ")).toBeUndefined();
		expect(validateProfileUrl("https://linkedin.com/in/alex")).toBeUndefined();
		expect(validateProfileUrl("http://localhost:3000/portfolio")).toBeUndefined();
		expect(validateProfileUrl("linkedin.com/in/alex")).toBe(
			"Include https:// at the start of this URL.",
		);
		expect(validateProfileUrl("ftp://example.com/profile")).toBe(
			"Enter a valid URL starting with http:// or https://.",
		);
		expect(validateProfileUrl("javascript:alert(1)")).toBe(
			"Enter a valid URL starting with http:// or https://.",
		);

		expect(() => PersonalInfoSchema.parse({})).not.toThrow();
		expect(() =>
			PersonalInfoSchema.parse({
				email: "",
				linkedinUrl: "",
				githubUrl: "",
				portfolioUrl: "",
				websiteUrl: "",
			}),
		).not.toThrow();
		expect(() => PersonalInfoSchema.parse({ email: "alex@invalid" })).toThrow(ZodError);
		expect(() => PersonalInfoSchema.parse({ linkedinUrl: "linkedin.com/in/alex" })).toThrow(
			ZodError,
		);
	});

	it("places profile link inputs with type='url' at the top of Links & Application Defaults and focuses LinkedIn URL on focusSection('linksDefaults')", async () => {
		const formRef = createRef<ProfileFormHandle>();
		const scrolledTargets: string[] = [];
		const origScrollIntoView = happyWindow.HTMLElement.prototype.scrollIntoView;
		happyWindow.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
			scrolledTargets.push(this.id);
		};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<ProfileForm ref={formRef} profile={makeProfile()} onSaved={() => {}} />);
			});

			// Form uses semantic <form noValidate>
			const formEl = container.querySelector("form");
			expect(formEl).not.toBeNull();
			expect(formEl?.noValidate).toBe(true);

			const contactCard = container.querySelector<HTMLElement>("#profile-section-contact");
			const linksCard = container.querySelector<HTMLElement>("#profile-section-links-defaults");
			expect(contactCard).not.toBeNull();
			expect(linksCard).not.toBeNull();
			expect(linksCard?.textContent).toContain("Links & Application Defaults");
			expect(linksCard?.textContent).toContain("Profile Links");

			const linkedInInput = findInputByLabel(container, "LinkedIn URL");
			const githubInput = findInputByLabel(container, "GitHub URL");
			const portfolioInput = findInputByLabel(container, "Portfolio URL");
			const websiteInput = findInputByLabel(container, "Website URL");

			for (const urlInput of [linkedInInput, githubInput, portfolioInput, websiteInput]) {
				expect(urlInput.type).toBe("url");
				expect(linksCard?.contains(urlInput)).toBe(true);
				expect(contactCard?.contains(urlInput)).toBe(false);
			}

			await act(async () => {
				formRef.current?.focusSection("linksDefaults");
			});

			expect(scrolledTargets).toEqual(["profile-section-links-defaults"]);
			expect(document.activeElement).toBe(linkedInInput);
		} finally {
			happyWindow.HTMLElement.prototype.scrollIntoView = origScrollIntoView;
		}
	});

	it("exposes required attributes and amber Required badges when core contact fields are empty", async () => {
		const emptyProfile = CandidateProfileSchema.parse({ onboardingCompleted: true });

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm profile={emptyProfile} onSaved={() => {}} />);
		});

		const requiredLabels = ["First Name", "Last Name", "Email", "Country"];
		for (const labelText of requiredLabels) {
			const input = findInputByLabel(container, labelText);
			expect(input.required).toBe(true);
			const fieldWrapper = input.parentElement;
			expect(fieldWrapper?.textContent).toContain("Required");
		}

		// Filling a required field hides its Required badge while keeping the required attribute
		const countryInput = findInputByLabel(container, "Country");
		await act(async () => {
			setInputValue(happyWindow, countryInput, "United States");
		});
		expect(countryInput.required).toBe(true);
		expect(countryInput.parentElement?.textContent).not.toContain("Required");
	});

	it("validates malformed email and non-HTTP(S) URLs on blur, blocks save, and focuses the first invalid field", async () => {
		let saveCalls = 0;
		localStore.setProfile = async () => {
			saveCalls += 1;
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm profile={makeProfile()} onSaved={() => {}} />);
		});

		const emailInput = findInputByLabel(container, "Email");
		const linkedInInput = findInputByLabel(container, "LinkedIn URL");

		// Malformed email on blur shows role="alert"
		await act(async () => {
			setInputValue(happyWindow, emailInput, "alex@invalid");
		});
		await act(async () => {
			blurInput(happyWindow, emailInput);
		});

		expect(emailInput.getAttribute("aria-invalid")).toBe("true");
		const emailAlert = emailInput.parentElement?.querySelector('[role="alert"]');
		expect(emailAlert?.textContent).toBe("Enter a valid email address.");

		// Scheme-less URL on blur shows role="alert"
		await act(async () => {
			setInputValue(happyWindow, linkedInInput, "linkedin.com/in/alex");
		});
		await act(async () => {
			blurInput(happyWindow, linkedInInput);
		});

		expect(linkedInInput.getAttribute("aria-invalid")).toBe("true");
		const linkedInAlert = linkedInInput.parentElement?.querySelector('[role="alert"]');
		expect(linkedInAlert?.textContent).toBe("Include https:// at the start of this URL.");

		// Clicking Save Profile blocks persistence and focuses the first invalid input (Email)
		await act(async () => {
			findButtonByText(container, "Save Profile").click();
		});
		await flushMicrotasks();

		expect(saveCalls).toBe(0);
		expect(document.activeElement).toBe(emailInput);

		// Fixing Email and testing non-HTTP(S) protocol on LinkedIn URL focuses LinkedIn URL on save
		await act(async () => {
			setInputValue(happyWindow, emailInput, "alex@example.com");
			setInputValue(happyWindow, linkedInInput, "ftp://linkedin.com/in/alex");
		});
		await act(async () => {
			findButtonByText(container, "Save Profile").click();
		});
		await flushMicrotasks();

		expect(saveCalls).toBe(0);
		expect(document.activeElement).toBe(linkedInInput);
		expect(linkedInInput.parentElement?.querySelector('[role="alert"]')?.textContent).toBe(
			"Enter a valid URL starting with http:// or https://.",
		);

		// Fixing LinkedIn URL allows save to succeed
		await act(async () => {
			setInputValue(happyWindow, linkedInInput, "https://linkedin.com/in/alex");
		});
		await act(async () => {
			findButtonByText(container, "Save Profile").click();
		});
		await flushMicrotasks();

		expect(saveCalls).toBe(1);
		expect(linkedInInput.getAttribute("aria-invalid")).toBeNull();
	});

	it("maps ZodError issues from localStore.setProfile to inline field errors with plain language", async () => {
		localStore.setProfile = async () => {
			throw new ZodError([
				{
					code: "invalid_type",
					expected: "string",
					received: "number",
					path: ["personal", "city"],
					message: "Expected string, received number",
				},
			]);
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm profile={makeProfile()} onSaved={() => {}} />);
		});

		await act(async () => {
			findButtonByText(container, "Save Profile").click();
		});
		await flushMicrotasks();

		const cityInput = findInputByLabel(container, "City");
		expect(cityInput.getAttribute("aria-invalid")).toBe("true");
		const cityAlert = cityInput.parentElement?.querySelector('[role="alert"]');
		expect(cityAlert?.textContent).toBe("Enter a valid value for this field.");
		expect(cityAlert?.textContent).not.toContain("invalid_type");
		expect(document.activeElement).toBe(cityInput);
	});

	it("persists draft locally and shows a warning toast when clearing a required contact field pauses autofill", async () => {
		const savedProfiles: CandidateProfile[] = [];
		localStore.setProfile = async (next: CandidateProfile) => {
			savedProfiles.push(structuredClone(next));
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm profile={makeProfile()} onSaved={() => {}} />);
		});

		// Clear Country (workAuth is already set, so Country is the only missing core field)
		const countryInput = findInputByLabel(container, "Country");
		await act(async () => {
			setInputValue(happyWindow, countryInput, "");
		});

		expect(countryInput.parentElement?.textContent).toContain("Required");

		await act(async () => {
			findButtonByText(container, "Save Profile").click();
		});
		await flushMicrotasks();

		expect(savedProfiles.length).toBe(1);
		expect(savedProfiles[0]?.personal.country).toBe("");

		const statusToast = container.querySelector('[role="status"]');
		expect(statusToast).not.toBeNull();
		expect(statusToast?.textContent).toContain(
			"Profile saved locally, but autofill is paused until Country is filled.",
		);
		expect(statusToast?.className).toContain("--color-warning");
	});
});
