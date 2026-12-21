import type { CandidateProfile } from "../schema";
import { type LocalStore, localStore } from "../storage";

export interface InstallHandlerDeps {
	store?: LocalStore;
	openTab?: (url: string) => Promise<unknown> | unknown;
	getUrl?: (path: string) => string;
}

function hasNonEmptyString(values: Record<string, unknown>): boolean {
	return Object.values(values).some(
		(value) => typeof value === "string" && value.trim().length > 0,
	);
}

function hasPopulatedProfile(profile: CandidateProfile): boolean {
	if (profile.onboardingCompleted) {
		return true;
	}
	if (
		profile.variants.length > 0 ||
		profile.experience.length > 0 ||
		profile.education.length > 0 ||
		profile.skills.length > 0
	) {
		return true;
	}
	if (hasNonEmptyString(profile.personal) || hasNonEmptyString(profile.eeo)) {
		return true;
	}
	if (
		profile.workAuthorization.authorizedInUS !== null ||
		profile.workAuthorization.requiresSponsorship !== null ||
		profile.workAuthorization.willingToRelocate !== null ||
		profile.workAuthorization.authorizedCountries.length > 0 ||
		profile.workAuthorization.visaStatus.trim().length > 0 ||
		profile.workAuthorization.noticePeriod.trim().length > 0 ||
		profile.workAuthorization.salaryExpectation.trim().length > 0
	) {
		return true;
	}
	if (
		profile.applicationDefaults.referralSource.trim().length > 0 ||
		profile.applicationDefaults.salaryExpectation.trim().length > 0 ||
		profile.applicationDefaults.referredBy.trim().length > 0 ||
		profile.applicationDefaults.underNonCompete !== null ||
		profile.applicationDefaults.previouslyEmployed !== null
	) {
		return true;
	}
	return false;
}

export async function handleExtensionInstalled(
	details: Pick<chrome.runtime.InstalledDetails, "reason">,
	deps: InstallHandlerDeps = {},
): Promise<{ openedOnboarding: boolean }> {
	const store = deps.store ?? localStore;

	if (details.reason === "install") {
		const profile = await store.getProfile();
		if (hasPopulatedProfile(profile)) {
			return { openedOnboarding: false };
		}

		// Persist initial profile record explicitly so onboardingCompleted: false is stored.
		await store.setProfile({ ...profile, onboardingCompleted: false });

		const getUrl =
			deps.getUrl ??
			((path: string) =>
				typeof chrome !== "undefined" && chrome.runtime?.getURL
					? chrome.runtime.getURL(path)
					: path);
		const openTab =
			deps.openTab ??
			((url: string) =>
				typeof chrome !== "undefined" && chrome.tabs?.create
					? chrome.tabs.create({ url })
					: undefined);

		await openTab(getUrl("dashboard.html#onboarding"));
		return { openedOnboarding: true };
	}

	if (details.reason === "update") {
		// Trigger storage migration silently for existing v1 users without opening onboarding.
		await store.getProfile();
	}

	return { openedOnboarding: false };
}
