import { type LocalStore, localStore } from "../storage";

export interface InstallHandlerDeps {
	store?: LocalStore;
	openTab?: (url: string) => Promise<unknown> | unknown;
	getUrl?: (path: string) => string;
}

export async function handleExtensionInstalled(
	details: Pick<chrome.runtime.InstalledDetails, "reason">,
	deps: InstallHandlerDeps = {},
): Promise<{ openedOnboarding: boolean }> {
	const store = deps.store ?? localStore;

	if (details.reason === "install") {
		const profile = await store.getProfile();
		if (profile.onboardingCompleted !== false) {
			await store.setProfile({ ...profile, onboardingCompleted: false });
		} else {
			// Persist initial profile record explicitly so onboardingCompleted: false is stored.
			await store.setProfile({ ...profile, onboardingCompleted: false });
		}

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
