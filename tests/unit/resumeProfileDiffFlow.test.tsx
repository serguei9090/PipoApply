import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type * as ReactDomClient from "react-dom/client";
import type { ToastVariant } from "../../src/components/ui";
import { type CandidateProfile, CandidateProfileSchema } from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { ProfileDiffView } from "../../src/features/vault/components/ProfileDiffModal";
import { ProfileDiffPromptModal } from "../../src/features/vault/components/ProfileDiffPromptModal";
import {
	type PendingProfileDiff,
	type UseResumeProfileDiffFlowOptions,
	type UseResumeProfileDiffFlowResult,
	useResumeProfileDiffFlow,
} from "../../src/features/vault/hooks/useResumeProfileDiffFlow";
import { type ProfilePatch, computeProfileDiff } from "../../src/features/vault/utils/profileDiff";

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const buttons = Array.from(container.querySelectorAll("button"));
	const button = buttons.find((el) => el.textContent?.trim() === text);
	if (!button) {
		const available = buttons.map((b) => b.textContent?.trim()).join(", ");
		throw new Error(`Button "${text}" not found. Available: ${available}`);
	}
	return button;
}

function restoreGlobal(key: string, value: unknown) {
	if (value === undefined) {
		Reflect.deleteProperty(globalThis, key);
	} else {
		(globalThis as Record<string, unknown>)[key] = value;
	}
}

function makeBaseProfile(overrides?: Partial<CandidateProfile["personal"]>): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Grace",
			lastName: "Hopper",
			fullName: "Grace Hopper",
			email: "grace@navy.mil",
			phone: "(555) 111-2222",
			...overrides,
		},
	});
}

describe("ProfileDiffPromptModal & useResumeProfileDiffFlow", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: ReactDomClient.Root | null = null;
	let createRootFn: typeof ReactDomClient.createRoot;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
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
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Event: happyWindow.Event,
			MouseEvent: happyWindow.MouseEvent,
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
		for (const [key, value] of Object.entries(originalGlobals)) {
			restoreGlobal(key, value);
		}
	});

	describe("ProfileDiffPromptModal", () => {
		it('renders "added to" wording by default and fires keep/review callbacks', async () => {
			let keptCount = 0;
			let reviewCount = 0;
			root = createRootFn(container);

			await act(async () => {
				root?.render(
					<ProfileDiffPromptModal
						open
						variantName="Staff Engineer Resume"
						onKeepCurrent={() => {
							keptCount += 1;
						}}
						onReviewDifferences={() => {
							reviewCount += 1;
						}}
					/>,
				);
			});

			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("Update Master Profile?");
			expect(dialog?.textContent).toContain(
				"Staff Engineer Resume was added to your Resume Vault.",
			);

			await act(async () => {
				findButtonByText(container, "No, Keep Current Profile").click();
			});
			expect(keptCount).toBe(1);

			await act(async () => {
				findButtonByText(container, "Yes, Review Differences").click();
			});
			expect(reviewCount).toBe(1);
		});

		it('renders "updated in" wording for action="updated" and hides when closed', async () => {
			root = createRootFn(container);

			await act(async () => {
				root?.render(
					<ProfileDiffPromptModal
						open
						variantName="Core Resume"
						action="updated"
						onKeepCurrent={() => {}}
						onReviewDifferences={() => {}}
					/>,
				);
			});

			expect(container.textContent).toContain("Core Resume was updated in your Resume Vault.");

			await act(async () => {
				root?.render(
					<ProfileDiffPromptModal
						open={false}
						variantName="Core Resume"
						action="updated"
						onKeepCurrent={() => {}}
						onReviewDifferences={() => {}}
					/>,
				);
			});

			expect(container.querySelector("dialog")).toBeNull();
		});
	});

	describe("useResumeProfileDiffFlow", () => {
		function mountHook<TMeta = undefined>(options: UseResumeProfileDiffFlowOptions<TMeta>) {
			let current: UseResumeProfileDiffFlowResult<TMeta> | null = null;
			function Harness({ hookOptions }: { hookOptions: UseResumeProfileDiffFlowOptions<TMeta> }) {
				current = useResumeProfileDiffFlow(hookOptions);
				return null;
			}

			root = createRootFn(container);
			const render = async (nextOptions: UseResumeProfileDiffFlowOptions<TMeta> = options) => {
				await act(async () => {
					root?.render(<Harness hookOptions={nextOptions} />);
				});
			};

			return {
				render,
				getCurrent: () => {
					if (!current) {
						throw new Error("Hook did not render");
					}
					return current;
				},
			};
		}

		it("manages added flow: openPrompt -> startReview -> handleApplyProfileDiff with metadata and getter profile", async () => {
			let currentProfile = makeBaseProfile();
			const persisted: CandidateProfile[] = [];
			const changed: CandidateProfile[] = [];
			const appliedMeta: Array<{
				email: string;
				meta?: { fileName: string; skillsCount: number };
			}> = [];
			const toasts: Array<{ message: string; variant: ToastVariant }> = [];

			localStore.setProfile = async (next) => {
				persisted.push(structuredClone(next));
			};

			const harness = mountHook<{ fileName: string; skillsCount: number }>({
				profile: () => currentProfile,
				onProfileChange: (next) => {
					currentProfile = next;
					changed.push(next);
				},
				onProfileApplied: (updated, pending) => {
					appliedMeta.push({ email: updated.personal.email, meta: pending.meta });
				},
				onToast: (toast) => {
					toasts.push(toast);
				},
			});
			await harness.render();

			expect(harness.getCurrent().pendingDiff).toBeNull();

			const patch: ProfilePatch = {
				personal: { email: "ada@example.com" },
			};
			const diff = computeProfileDiff(currentProfile, patch);

			await act(async () => {
				harness.getCurrent().openPrompt({
					variantName: "Ada Resume",
					profilePatch: patch,
					diff,
					meta: { fileName: "ada.md", skillsCount: 4 },
				});
			});

			expect(harness.getCurrent().pendingDiff?.step).toBe("prompt");
			expect(harness.getCurrent().pendingDiff?.action).toBe("added");

			await act(async () => {
				harness.getCurrent().startReview();
			});
			expect(harness.getCurrent().pendingDiff?.step).toBe("review");

			await act(async () => {
				await harness.getCurrent().handleApplyProfileDiff({
					personalKeys: ["email"],
					replaceExperience: false,
					replaceEducation: false,
				});
			});

			expect(harness.getCurrent().pendingDiff).toBeNull();
			expect(persisted).toHaveLength(1);
			expect(persisted[0]?.personal.email).toBe("ada@example.com");
			expect(changed).toHaveLength(1);
			expect(appliedMeta).toEqual([
				{ email: "ada@example.com", meta: { fileName: "ada.md", skillsCount: 4 } },
			]);
			expect(toasts).toEqual([
				{
					message: 'Added "Ada Resume" and applied selected profile updates.',
					variant: "success",
				},
			]);
		});

		it("manages updated flow for both apply and keep-current actions and respects custom toast formatters", async () => {
			const baseProfile = makeBaseProfile();
			const toasts: Array<{ message: string; variant: ToastVariant }> = [];
			localStore.setProfile = async () => {};

			const harness = mountHook({
				profile: baseProfile,
				onProfileChange: () => {},
				onToast: (toast) => {
					toasts.push(toast);
				},
			});
			await harness.render();

			const patch: ProfilePatch = {
				personal: { email: "updated@example.com" },
			};
			const diff = computeProfileDiff(baseProfile, patch);

			// 1. Keep current on "updated"
			await act(async () => {
				harness.getCurrent().openPrompt({
					variantName: "Backend Resume",
					action: "updated",
					profilePatch: patch,
					diff,
				});
			});
			await act(async () => {
				harness.getCurrent().handleKeepCurrentProfile();
			});
			expect(harness.getCurrent().pendingDiff).toBeNull();
			expect(toasts[0]).toEqual({
				message: 'Updated "Backend Resume" in Resume Vault (Master Profile unchanged).',
				variant: "success",
			});

			// 2. Apply on "updated"
			await act(async () => {
				harness.getCurrent().openPrompt({
					variantName: "Backend Resume",
					action: "updated",
					profilePatch: patch,
					diff,
				});
			});
			await act(async () => {
				await harness.getCurrent().handleApplyProfileDiff({
					personalKeys: ["email"],
					replaceExperience: false,
					replaceEducation: false,
				});
			});
			expect(toasts[1]).toEqual({
				message: 'Updated "Backend Resume" and applied selected profile updates.',
				variant: "success",
			});

			// 3. Custom keep-current formatter (OnboardingWizard "to Resume Vault" wording)
			const customToasts: Array<{ message: string; variant: ToastVariant }> = [];
			await harness.render({
				profile: baseProfile,
				onProfileChange: () => {},
				onToast: (toast) => {
					customToasts.push(toast);
				},
				formatKeepCurrentToast: (pending: PendingProfileDiff<undefined>) =>
					`Added "${pending.variantName}" to Resume Vault (Master Profile unchanged).`,
			});
			await act(async () => {
				harness.getCurrent().openPrompt({
					variantName: "Onboarding Resume",
					profilePatch: patch,
					diff,
				});
			});
			await act(async () => {
				harness.getCurrent().handleKeepCurrentProfile();
			});
			expect(customToasts).toEqual([
				{
					message: 'Added "Onboarding Resume" to Resume Vault (Master Profile unchanged).',
					variant: "success",
				},
			]);
		});

		it("surfaces storage errors and synchronous apply errors via danger toast with caller fallback", async () => {
			const baseProfile = makeBaseProfile();
			const toasts: Array<{ message: string; variant: ToastVariant }> = [];

			// 1. Async non-Error rejection uses caller fallback string
			localStore.setProfile = async () => {
				throw "quota-string-error";
			};

			const harness = mountHook({
				profile: baseProfile,
				onProfileChange: () => {},
				onToast: (toast) => {
					toasts.push(toast);
				},
				applyErrorFallback: "Could not apply profile updates.",
			});
			await harness.render();

			const patch: ProfilePatch = {
				personal: { email: "new@example.com" },
			};
			const diff = computeProfileDiff(baseProfile, patch);

			await act(async () => {
				harness.getCurrent().openPrompt({
					variantName: "Resume A",
					profilePatch: patch,
					diff,
				});
			});
			await act(async () => {
				await harness.getCurrent().handleApplyProfileDiff({
					personalKeys: ["email"],
					replaceExperience: false,
					replaceEducation: false,
				});
			});

			expect(harness.getCurrent().pendingDiff).not.toBeNull();
			expect(toasts[0]).toEqual({
				message: "Could not apply profile updates.",
				variant: "danger",
			});

			// 2. Synchronous error thrown inside profile getter / applySelectedProfileDiff is caught
			await harness.render({
				profile: () => {
					throw new Error("Synchronous diff failure");
				},
				onProfileChange: () => {},
				onToast: (toast) => {
					toasts.push(toast);
				},
				applyErrorFallback: "Failed to apply profile updates.",
			});
			await act(async () => {
				await harness.getCurrent().handleApplyProfileDiff({
					personalKeys: ["email"],
					replaceExperience: false,
					replaceEducation: false,
				});
			});

			expect(harness.getCurrent().pendingDiff).not.toBeNull();
			expect(harness.getCurrent().applyError).toBe("Synchronous diff failure");
			expect(toasts[1]).toEqual({
				message: "Synchronous diff failure",
				variant: "danger",
			});
		});

		it("tracks in-flight saving state, blocks duplicate applies and keep-current while saving, and clears applyError on retry or keep-current", async () => {
			const baseProfile = makeBaseProfile();
			const toasts: Array<{ message: string; variant: ToastVariant }> = [];
			let resolveSave: (() => void) | null = null;
			let saveCalls = 0;

			localStore.setProfile = async () => {
				saveCalls += 1;
				await new Promise<void>((resolve) => {
					resolveSave = resolve;
				});
			};

			const harness = mountHook({
				profile: baseProfile,
				onProfileChange: () => {},
				onToast: (toast) => {
					toasts.push(toast);
				},
			});
			await harness.render();

			const patch: ProfilePatch = {
				personal: { email: "busy@example.com" },
			};
			const diff = computeProfileDiff(baseProfile, patch);

			await act(async () => {
				harness.getCurrent().openPrompt({
					variantName: "Busy Resume",
					profilePatch: patch,
					diff,
				});
			});
			await act(async () => {
				harness.getCurrent().startReview();
			});

			expect(harness.getCurrent().saving).toBe(false);
			expect(harness.getCurrent().applyError).toBeNull();

			let firstApplyPromise: Promise<void> | undefined;
			await act(async () => {
				firstApplyPromise = harness.getCurrent().handleApplyProfileDiff({
					personalKeys: ["email"],
					replaceExperience: false,
					replaceEducation: false,
				});
			});

			expect(harness.getCurrent().saving).toBe(true);
			expect(saveCalls).toBe(1);

			// Duplicate apply and keep-current while in flight are ignored
			await act(async () => {
				await harness.getCurrent().handleApplyProfileDiff({
					personalKeys: ["email"],
					replaceExperience: false,
					replaceEducation: false,
				});
				harness.getCurrent().handleKeepCurrentProfile();
			});
			expect(saveCalls).toBe(1);
			expect(harness.getCurrent().pendingDiff).not.toBeNull();
			expect(harness.getCurrent().saving).toBe(true);

			// Finish save
			await act(async () => {
				resolveSave?.();
				await firstApplyPromise;
			});

			expect(harness.getCurrent().saving).toBe(false);
			expect(harness.getCurrent().pendingDiff).toBeNull();
			expect(harness.getCurrent().applyError).toBeNull();
			expect(toasts).toHaveLength(1);
			expect(toasts[0]?.variant).toBe("success");

			// Error persistence, clearApplyError, and clearing on keep-current / openPrompt
			localStore.setProfile = async () => {
				throw new Error("Quota exceeded");
			};

			await act(async () => {
				harness.getCurrent().openPrompt({
					variantName: "Failing Resume",
					profilePatch: patch,
					diff,
				});
			});
			await act(async () => {
				await harness.getCurrent().handleApplyProfileDiff({
					personalKeys: ["email"],
					replaceExperience: false,
					replaceEducation: false,
				});
			});
			expect(harness.getCurrent().saving).toBe(false);
			expect(harness.getCurrent().applyError).toBe("Quota exceeded");

			await act(async () => {
				harness.getCurrent().clearApplyError();
			});
			expect(harness.getCurrent().applyError).toBeNull();

			// Trigger error again and verify handleKeepCurrentProfile clears it
			await act(async () => {
				await harness.getCurrent().handleApplyProfileDiff({
					personalKeys: ["email"],
					replaceExperience: false,
					replaceEducation: false,
				});
			});
			expect(harness.getCurrent().applyError).toBe("Quota exceeded");

			await act(async () => {
				harness.getCurrent().handleKeepCurrentProfile();
			});
			expect(harness.getCurrent().pendingDiff).toBeNull();
			expect(harness.getCurrent().applyError).toBeNull();
		});
	});

	describe("ProfileDiffView inline error alert and busy state", () => {
		function makeRichDiff() {
			const baseProfile = makeBaseProfile({ location: "" });
			const patch: ProfilePatch = {
				personal: {
					email: "grace.hopper@invalid",
					location: "San Francisco, CA",
				},
				experience: [
					{
						id: "exp-1",
						company: "U.S. Navy",
						title: "Principal Systems Architect",
						location: "",
						startDate: "2019",
						endDate: "Present",
						current: true,
						summary: "",
						bullets: [],
					},
				],
				education: [
					{
						id: "edu-1",
						school: "Yale University",
						degree: "Ph.D.",
						fieldOfStudy: "Mathematics",
						startDate: "1930",
						endDate: "1934",
						gpa: "",
					},
				],
			};
			return computeProfileDiff(baseProfile, patch);
		}

		it("renders an inline danger alert with role=alert and aria-live=assertive and invokes onDismissError", async () => {
			let dismissedCount = 0;
			const diff = makeRichDiff();
			root = createRootFn(container);

			await act(async () => {
				root?.render(
					<ProfileDiffView
						variantName="LinkedIn Profile PDF"
						diff={diff}
						error="Could not save profile updates: Enter a valid email address."
						onDismissError={() => {
							dismissedCount += 1;
						}}
						onApply={() => {}}
						onKeepCurrent={() => {}}
					/>,
				);
			});

			const alert = container.querySelector('[role="alert"]');
			expect(alert).not.toBeNull();
			expect(alert?.getAttribute("aria-live")).toBe("assertive");
			expect(alert?.textContent).toContain(
				"Could not save profile updates: Enter a valid email address.",
			);

			const dismissBtn = alert?.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss notification"]',
			);
			expect(dismissBtn).not.toBeNull();
			await act(async () => {
				dismissBtn?.click();
			});
			expect(dismissedCount).toBe(1);
		});

		it("disables header/footer actions and checkboxes, shows Saving... spinners, and blocks re-entry while saving", async () => {
			let applyCalls = 0;
			let keepCalls = 0;
			const diff = makeRichDiff();
			root = createRootFn(container);

			await act(async () => {
				root?.render(
					<ProfileDiffView
						variantName="LinkedIn Profile PDF"
						diff={diff}
						keepCurrentLabel="Cancel Import"
						saving
						onApply={() => {
							applyCalls += 1;
						}}
						onKeepCurrent={() => {
							keepCalls += 1;
						}}
					/>,
				);
			});

			const savingButtons = Array.from(container.querySelectorAll("button")).filter(
				(btn) => btn.textContent?.trim() === "Saving...",
			);
			expect(savingButtons).toHaveLength(2);
			for (const btn of savingButtons) {
				expect(btn.disabled).toBe(true);
				expect(btn.getAttribute("aria-busy")).toBe("true");
				expect(btn.querySelector("svg.animate-spin")).not.toBeNull();
			}

			expect(findButtonByText(container, "Back to Resume Vault").disabled).toBe(true);
			expect(findButtonByText(container, "Select All").disabled).toBe(true);
			expect(findButtonByText(container, "Keep Current Profile").disabled).toBe(true);
			expect(findButtonByText(container, "Cancel Import").disabled).toBe(true);

			const checkboxes = Array.from(
				container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
			);
			expect(checkboxes.length).toBeGreaterThanOrEqual(4);
			for (const checkbox of checkboxes) {
				expect(checkbox.disabled).toBe(true);
			}

			await act(async () => {
				for (const btn of savingButtons) {
					btn.click();
				}
				findButtonByText(container, "Cancel Import").click();
			});
			expect(applyCalls).toBe(0);
			expect(keepCalls).toBe(0);
		});
	});
});
