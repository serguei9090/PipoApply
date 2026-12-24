import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	registerCustomOriginScript,
	syncCustomOriginContentScripts,
	unregisterCustomOriginScript,
} from "../../src/core/permissions/dynamicScripts";
import {
	BUILTIN_ATS_MATCH_PATTERNS,
	BUILTIN_ATS_PORTALS,
	MANIFEST_REQUIRED_HOST_PERMISSIONS,
	REQUIRED_AI_ORIGINS,
	REQUIRED_AI_ORIGIN_PATTERNS,
	buildDynamicScriptId,
	filterCustomGrantedOrigins,
	isBuiltinAtsUrl,
	isManifestDeclaredOrigin,
} from "../../src/core/permissions/originRegistry";
import { CandidateProfileSchema, ExtensionSettingsSchema } from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { QuickCopyProfileTab } from "../../src/entrypoints/sidepanel/QuickCopyProfileTab";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { extractJobKey } from "../../src/features/history/utils/historyDedup";
import { AllowedSitesView } from "../../src/features/permissions/components/AllowedSitesView";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("originRegistry", () => {
	it("defines 10 built-in ATS portals and 6 required AI origins without wildcard all-sites permissions", () => {
		expect(BUILTIN_ATS_PORTALS.length).toBe(10);
		expect(REQUIRED_AI_ORIGINS.length).toBe(6);
		expect(MANIFEST_REQUIRED_HOST_PERMISSIONS).not.toContain("<all_urls>");
		expect(MANIFEST_REQUIRED_HOST_PERMISSIONS).not.toContain("https://*/*");
	});

	it("recognizes all 10 built-in ATS URLs", () => {
		const urls = [
			"https://boards.greenhouse.io/acme/jobs/123",
			"https://jobs.lever.co/acme/abc-123/apply",
			"https://jobs.ashbyhq.com/acme/abc-123/application",
			"https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Role_JR1/apply",
			"https://acme.wd5.myworkdaysite.com/recruiting/acme/Careers/job/Remote/Role_JR1",
			"https://careers-acme.icims.com/jobs/1234/engineer/job",
			"https://jobs.smartrecruiters.com/Acme/743999-engineer",
			"https://acme.bamboohr.com/careers/42",
			"https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=100",
			"https://ats.rippling.com/acme/jobs/uuid-123",
			"https://ats.eu.rippling.com/acme/jobs/uuid-123",
			"https://apply.workable.com/acme/j/ABC123/apply/",
		];
		for (const url of urls) {
			expect(isBuiltinAtsUrl(url)).toBe(true);
		}
		expect(isBuiltinAtsUrl("https://app.rippling.com/dashboard")).toBe(false);
		expect(isBuiltinAtsUrl("https://careers.customcompany.com/jobs/1")).toBe(false);
	});

	it("keeps every built-in ATS pattern valid for Chrome MV3 and matches Workday/Rippling hosts in historyDedup", () => {
		// Chrome match patterns allow '*' only as the entire host or leftmost subdomain label
		for (const pattern of BUILTIN_ATS_MATCH_PATTERNS) {
			const match = pattern.match(/^(\*|https?):\/\/([^/]+)\/\*$/);
			expect(match).not.toBeNull();
			const host = match?.[2] ?? "";
			const labels = host.split(".");
			for (let i = 1; i < labels.length; i += 1) {
				expect(labels[i]).not.toContain("*");
			}
		}

		expect(
			extractJobKey(
				"https://acme.wd5.myworkdaysite.com/recruiting/acme/External/job/Remote/Role_JR-42",
			),
		).toEqual({
			atsPlatform: "workday",
			jobKey: "workday:acme/JR-42",
		});

		expect(extractJobKey("https://ats.eu.rippling.com/acme/jobs/uuid-999")).toEqual({
			atsPlatform: "rippling",
			jobKey: "rippling:acme/uuid-999",
		});

		expect(extractJobKey("https://ats.rippling.com/en-US/acme/jobs/uuid-100")).toEqual({
			atsPlatform: "rippling",
			jobKey: "rippling:acme/uuid-100",
		});

		// Non-ATS Rippling hosts must not match as Rippling ATS
		expect(extractJobKey("https://app.rippling.com/acme/jobs/uuid-100")).toEqual({
			atsPlatform: "custom",
			jobKey: "",
		});
	});

	it("filters out myworkdayjobs.com, all built-in ATS patterns, and all 6 AI origins from custom domains", () => {
		const allChromeOrigins = [
			...BUILTIN_ATS_MATCH_PATTERNS,
			...REQUIRED_AI_ORIGIN_PATTERNS,
			"https://careers.customcompany.com/*",
			"https://jobs.startup.io/*",
		];

		expect(isManifestDeclaredOrigin("*://*.myworkdayjobs.com/*")).toBe(true);
		expect(isManifestDeclaredOrigin("https://api.openai.com/*")).toBe(true);
		expect(isManifestDeclaredOrigin("http://localhost:11434/*")).toBe(true);
		expect(isManifestDeclaredOrigin("https://careers.customcompany.com/*")).toBe(false);

		const customOnly = filterCustomGrantedOrigins(allChromeOrigins);
		expect(customOnly).toEqual([
			"https://careers.customcompany.com/*",
			"https://jobs.startup.io/*",
		]);
	});
});

describe("dynamicScripts", () => {
	function createMockScriptingApi() {
		const scripts = new Map<string, chrome.scripting.RegisteredContentScript>();
		const calls = { register: 0, update: 0, unregister: 0 };

		const api = {
			getRegisteredContentScripts: async (filter?: { ids?: string[] }) => {
				if (filter?.ids) {
					return filter.ids
						.map((id) => scripts.get(id))
						.filter((s): s is chrome.scripting.RegisteredContentScript => Boolean(s));
				}
				return Array.from(scripts.values());
			},
			registerContentScripts: async (items: chrome.scripting.RegisteredContentScript[]) => {
				calls.register += 1;
				for (const item of items) {
					if (scripts.has(item.id)) {
						throw new Error(`Duplicate script ID '${item.id}'`);
					}
					scripts.set(item.id, item);
				}
			},
			updateContentScripts: async (items: chrome.scripting.RegisteredContentScript[]) => {
				calls.update += 1;
				for (const item of items) {
					scripts.set(item.id, item);
				}
			},
			unregisterContentScripts: async (filter?: { ids?: string[] }) => {
				calls.unregister += 1;
				for (const id of filter?.ids ?? []) {
					scripts.delete(id);
				}
			},
		};

		return { api, scripts, calls };
	}

	it("registers persistent content scripts idempotently and skips manifest-declared origins", async () => {
		const { api, scripts, calls } = createMockScriptingApi();

		// Built-in ATS and AI origins are skipped
		const skippedAts = await registerCustomOriginScript("*://*.myworkdayjobs.com/*", api);
		expect(skippedAts.skipped).toBe(true);
		const skippedAi = await registerCustomOriginScript("https://api.openai.com/*", api);
		expect(skippedAi.skipped).toBe(true);
		expect(scripts.size).toBe(0);

		// First registration creates persistent content.js script
		const first = await registerCustomOriginScript("https://careers.acme.com/*", api);
		expect(first.ok).toBe(true);
		expect(calls.register).toBe(1);
		const scriptId = buildDynamicScriptId("https://careers.acme.com/*");
		expect(scripts.get(scriptId)).toMatchObject({
			id: scriptId,
			matches: ["https://careers.acme.com/*"],
			js: ["content.js"],
			allFrames: true,
			runAt: "document_idle",
			persistAcrossSessions: true,
		});

		// Second registration updates idempotently instead of failing
		const second = await registerCustomOriginScript("https://careers.acme.com/*", api);
		expect(second.ok).toBe(true);
		expect(calls.register).toBe(1);
		expect(calls.update).toBe(1);

		// Unregistration removes the script
		const removed = await unregisterCustomOriginScript("https://careers.acme.com/*", api);
		expect(removed.ok).toBe(true);
		expect(scripts.size).toBe(0);
	});

	it("syncCustomOriginContentScripts reconciles granted custom permissions and removes stale scripts", async () => {
		const { api, scripts } = createMockScriptingApi();
		await registerCustomOriginScript("https://stale.example.com/*", api);

		const permissionsApi = {
			getAll: async () => ({
				origins: [
					...BUILTIN_ATS_MATCH_PATTERNS,
					...REQUIRED_AI_ORIGIN_PATTERNS,
					"https://careers.active.com/*",
				],
			}),
		};

		const result = await syncCustomOriginContentScripts(permissionsApi, api);
		expect(result.registered).toEqual([buildDynamicScriptId("https://careers.active.com/*")]);
		expect(result.unregistered).toEqual([buildDynamicScriptId("https://stale.example.com/*")]);
		expect(Array.from(scripts.keys())).toEqual([
			buildDynamicScriptId("https://careers.active.com/*"),
		]);
	});
});

describe("AllowedSitesView & QuickCopyProfileTab UI", () => {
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
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		getSettings: localStore.getSettings,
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
		Object.assign(localStore, originalLocalStore);
		Object.assign(globalThis, originalGlobals);
		await happyWindow.close();
	});

	it("AllowedSitesView hides manifest ATS & AI origins from Granted Custom Domains and unregisters script on revoke", async () => {
		let currentOrigins = [
			...BUILTIN_ATS_MATCH_PATTERNS,
			...REQUIRED_AI_ORIGIN_PATTERNS,
			"https://careers.acme.com/*",
		];
		const sentMessages: unknown[] = [];

		(globalThis as Record<string, unknown>).chrome = {
			permissions: {
				getAll: async () => ({ origins: [...currentOrigins] }),
				remove: async ({ origins }: { origins: string[] }) => {
					currentOrigins = currentOrigins.filter((o) => !origins.includes(o));
					return true;
				},
			},
			runtime: {
				sendMessage: async (msg: unknown) => {
					sentMessages.push(msg);
					return { ok: true };
				},
			},
		};

		await act(async () => {
			root = createRootFn(container);
			root.render(<AllowedSitesView />);
		});
		await flushMicrotasks();

		const text = container.textContent ?? "";
		expect(text).toContain("Built-in Job Boards");
		expect(text).toContain("AI Service Connections");
		expect(text).toContain("Built-in");
		expect(text).not.toContain("manifest");
		expect(text).not.toContain("API Origins");
		expect(text).toContain("Granted Custom Domains");
		expect(text).toContain("https://careers.acme.com/*");

		// Only 1 Revoke button should exist (for the 1 custom domain, never for workday or AI origins)
		const revokeButtons = Array.from(container.querySelectorAll("button")).filter(
			(b) => b.textContent?.trim() === "Revoke",
		);
		expect(revokeButtons.length).toBe(1);

		// Clicking Revoke opens ConfirmDialog naming the exact origin without revoking yet
		await act(async () => {
			revokeButtons[0]?.click();
		});
		await flushMicrotasks();

		const dialog = container.querySelector("dialog");
		expect(dialog).not.toBeNull();
		expect(dialog?.textContent ?? "").toContain("https://careers.acme.com/*");
		expect(sentMessages.length).toBe(0);

		const confirmBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Revoke Access",
		);
		expect(confirmBtn).toBeDefined();

		await act(async () => {
			confirmBtn?.click();
		});
		await flushMicrotasks();

		expect(sentMessages).toContainEqual({
			type: "UNREGISTER_CUSTOM_ORIGIN_SCRIPT",
			origin: "https://careers.acme.com/*",
		});
		expect(container.textContent ?? "").toContain("No custom sites granted yet");
	});

	it("AllowedSitesView keeps origin intact on Cancel and surfaces danger toast when remove returns false or throws", async () => {
		const currentOrigins = ["https://careers.acme.com/*"];
		let removeCalls = 0;
		let removeMode: "false" | "throw" = "false";

		(globalThis as Record<string, unknown>).chrome = {
			permissions: {
				getAll: async () => ({ origins: [...currentOrigins] }),
				remove: async () => {
					removeCalls += 1;
					if (removeMode === "throw") {
						throw new Error("Permission API unavailable");
					}
					return false;
				},
			},
			runtime: {
				sendMessage: async () => ({ ok: true }),
			},
		};

		await act(async () => {
			root = createRootFn(container);
			root.render(<AllowedSitesView />);
		});
		await flushMicrotasks();

		const getRevokeBtn = () =>
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Revoke",
			);

		// Cancel in ConfirmDialog does not call chrome.permissions.remove
		await act(async () => {
			getRevokeBtn()?.click();
		});
		expect(container.querySelector("dialog")).not.toBeNull();
		const cancelBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Cancel",
		);
		await act(async () => {
			cancelBtn?.click();
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(removeCalls).toBe(0);
		expect(container.textContent ?? "").toContain("https://careers.acme.com/*");

		// Confirm when chrome.permissions.remove returns false -> danger toast, row intact
		await act(async () => {
			getRevokeBtn()?.click();
		});
		const confirmBtn1 = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Revoke Access",
		);
		await act(async () => {
			confirmBtn1?.click();
		});
		await flushMicrotasks();

		expect(removeCalls).toBe(1);
		expect(container.textContent ?? "").toContain("https://careers.acme.com/*");
		const alert1 = container.querySelector('[role="alert"]');
		expect(alert1?.textContent ?? "").toContain("Could not revoke access");

		// Confirm when chrome.permissions.remove throws -> danger toast, row intact
		removeMode = "throw";
		await act(async () => {
			getRevokeBtn()?.click();
		});
		const confirmBtn2 = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Revoke Access",
		);
		await act(async () => {
			confirmBtn2?.click();
		});
		await flushMicrotasks();

		expect(removeCalls).toBe(2);
		expect(container.textContent ?? "").toContain("https://careers.acme.com/*");
		const alert2 = container.querySelector('[role="alert"]');
		expect(alert2?.textContent ?? "").toContain("Permission API unavailable");
	});

	it("AllowedSitesView locks ConfirmDialog and disables row Revoke buttons with Revoking... feedback until revocation and silent reload finish", async () => {
		let currentOrigins = ["https://careers.acme.com/*", "https://jobs.beta.io/*"];
		let removeCalls = 0;
		let getAllCalls = 0;
		let resolveRemove!: (removed: boolean) => void;
		let resolveSilentReload!: (value: { origins: string[] }) => void;

		(globalThis as Record<string, unknown>).chrome = {
			permissions: {
				getAll: () => {
					getAllCalls += 1;
					if (getAllCalls === 1) {
						return Promise.resolve({ origins: [...currentOrigins] });
					}
					return new Promise<{ origins: string[] }>((resolve) => {
						resolveSilentReload = resolve;
					});
				},
				remove: ({ origins }: { origins: string[] }) => {
					removeCalls += 1;
					return new Promise<boolean>((resolve) => {
						resolveRemove = (ok) => {
							if (ok) {
								currentOrigins = currentOrigins.filter((o) => !origins.includes(o));
							}
							resolve(ok);
						};
					});
				},
			},
			runtime: {
				sendMessage: async () => ({ ok: true }),
			},
		};

		await act(async () => {
			root = createRootFn(container);
			root.render(<AllowedSitesView />);
		});
		await flushMicrotasks();

		const acmeRowBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Revoke access for https://careers.acme.com/*"]',
		);
		const betaRowBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Revoke access for https://jobs.beta.io/*"]',
		);
		expect(acmeRowBtn).not.toBeNull();
		expect(betaRowBtn).not.toBeNull();

		await act(async () => {
			acmeRowBtn?.click();
		});
		await flushMicrotasks();

		const confirmBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Revoke Access",
		);
		expect(confirmBtn).toBeDefined();

		await act(async () => {
			confirmBtn?.click();
		});

		// While chrome.permissions.remove is pending: dialog locked, row shows disabled Revoking...
		const dialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(dialog).not.toBeNull();
		expect(acmeRowBtn?.disabled).toBe(true);
		expect(acmeRowBtn?.textContent?.trim()).toBe("Revoking...");
		expect(betaRowBtn?.disabled).toBe(true);
		expect(betaRowBtn?.textContent?.trim()).toBe("Revoke");

		const busyConfirmBtn = Array.from(
			dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.trim() === "Revoking...");
		expect(busyConfirmBtn?.disabled).toBe(true);
		expect(busyConfirmBtn?.getAttribute("aria-busy")).toBe("true");
		expect(busyConfirmBtn?.querySelector("svg")).not.toBeNull();

		const cancelBtn = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
			(b) => b.textContent?.trim() === "Cancel",
		);
		expect(cancelBtn?.disabled).toBe(true);

		const closeBtn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]');
		expect(closeBtn?.disabled).toBe(true);

		// Attempt duplicate confirm, Cancel, Close, Escape, native cancel, and backdrop click
		await act(async () => {
			busyConfirmBtn?.click();
			cancelBtn?.click();
			closeBtn?.click();
			dialog?.dispatchEvent(
				new happyWindow.KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
				}) as unknown as Event,
			);
			dialog?.dispatchEvent(
				new happyWindow.Event("cancel", { cancelable: true }) as unknown as Event,
			);
			dialog?.dispatchEvent(
				new happyWindow.MouseEvent("mousedown", { bubbles: true }) as unknown as Event,
			);
		});
		await flushMicrotasks();

		expect(removeCalls).toBe(1);
		expect(container.querySelector("dialog")).not.toBeNull();

		// Resolve remove -> dialog stays open while silent loadOrigins() is still pending
		await act(async () => {
			resolveRemove(true);
		});
		await flushMicrotasks();
		expect(container.querySelector("dialog")).not.toBeNull();

		// Resolve silent reload -> dialog closes, revoked row removed, sibling row re-enabled
		await act(async () => {
			resolveSilentReload({ origins: [...currentOrigins] });
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(
			container.querySelector('button[aria-label="Revoke access for https://careers.acme.com/*"]'),
		).toBeNull();
		expect(container.textContent ?? "").toContain("Revoked access for https://careers.acme.com/*");
		expect(container.textContent ?? "").toContain("https://jobs.beta.io/*");
		const remainingBetaBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Revoke access for https://jobs.beta.io/*"]',
		);
		expect(remainingBetaBtn?.disabled).toBe(false);
		expect(remainingBetaBtn?.textContent?.trim()).toBe("Revoke");
	});

	it("AllowedSitesView shows loading skeleton before permissions resolve, inline Retry error on failure, and EmptyState only on confirmed empty result", async () => {
		let resolveFirst!: (value: { origins: string[] }) => void;
		let rejectSecond!: (reason?: unknown) => void;
		let callCount = 0;

		(globalThis as Record<string, unknown>).chrome = {
			permissions: {
				getAll: () => {
					callCount += 1;
					if (callCount === 1) {
						return new Promise<{ origins: string[] }>((resolve) => {
							resolveFirst = resolve;
						});
					}
					if (callCount === 2) {
						return new Promise<{ origins: string[] }>((_resolve, reject) => {
							rejectSecond = reject;
						});
					}
					return Promise.resolve({ origins: [...BUILTIN_ATS_MATCH_PATTERNS] });
				},
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<AllowedSitesView />);
		});

		// While initial getAll() is pending: show skeleton, never flash EmptyState
		expect(
			container.querySelector('[role="status"][aria-label="Loading granted custom sites"]'),
		).not.toBeNull();
		expect(container.textContent ?? "").not.toContain("No custom sites granted yet");

		// Resolve with granted custom site
		await act(async () => {
			resolveFirst({ origins: ["https://careers.acme.com/*"] });
		});
		await flushMicrotasks();

		expect(
			container.querySelector('[role="status"][aria-label="Loading granted custom sites"]'),
		).toBeNull();
		expect(container.textContent ?? "").toContain("https://careers.acme.com/*");
		expect(container.textContent ?? "").not.toContain("No custom sites granted yet");

		// Remount for rejection + Retry recovery flow
		await act(async () => {
			root?.unmount();
		});
		root = createRootFn(container);
		await act(async () => {
			root?.render(<AllowedSitesView />);
		});

		expect(
			container.querySelector('[role="status"][aria-label="Loading granted custom sites"]'),
		).not.toBeNull();

		await act(async () => {
			rejectSecond(new Error("Chrome permissions service unavailable"));
		});
		await flushMicrotasks();

		// On error: show inline alert with Retry button, never flash EmptyState
		const errorAlert = container.querySelector('[role="alert"]');
		expect(errorAlert).not.toBeNull();
		expect(errorAlert?.textContent ?? "").toContain("Chrome permissions service unavailable");
		expect(container.textContent ?? "").not.toContain("No custom sites granted yet");

		const retryBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Retry",
		);
		expect(retryBtn).toBeDefined();

		// Clicking Retry succeeds with zero custom origins -> shows EmptyState
		await act(async () => {
			retryBtn?.click();
		});
		await flushMicrotasks();

		expect(container.querySelector('[role="alert"]')).toBeNull();
		expect(container.textContent ?? "").toContain("No custom sites granted yet");
	});

	it("QuickCopyProfileTab copies name, email, phone, and links on click via navigator.clipboard.writeText", async () => {
		const copiedLabels: string[] = [];
		const copiedValues: string[] = [];
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "+1-555-0100",
				linkedinUrl: "https://linkedin.com/in/adalovelace",
				githubUrl: "https://github.com/adalovelace",
			},
			experience: [
				{
					id: "exp-1",
					company: "Analytical Engines",
					title: "Principal Programmer",
				},
			],
			education: [
				{
					id: "edu-1",
					school: "University of London",
					degree: "B.S.",
					fieldOfStudy: "Mathematics",
				},
			],
		});

		const originalClipboard = navigator.clipboard;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					copiedValues.push(text);
				},
			},
		});

		try {
			await act(async () => {
				root = createRootFn(container);
				root.render(
					<QuickCopyProfileTab
						profile={profile}
						activeVariant={null}
						onOpenDashboard={() => {}}
						onCopied={(label) => {
							copiedLabels.push(label);
						}}
					/>,
				);
			});
			await flushMicrotasks();

			const copyEmailBtn = container.querySelector(
				'button[aria-label="Copy Email"]',
			) as HTMLButtonElement;
			const copyPhoneBtn = container.querySelector(
				'button[aria-label="Copy Phone"]',
			) as HTMLButtonElement;
			const copyLinkedinBtn = container.querySelector(
				'button[aria-label="Copy LinkedIn"]',
			) as HTMLButtonElement;
			const copyFullNameBtn = container.querySelector(
				'button[aria-label="Copy Full Name"]',
			) as HTMLButtonElement;

			expect(copyEmailBtn).not.toBeNull();
			expect(copyPhoneBtn).not.toBeNull();
			expect(copyLinkedinBtn).not.toBeNull();
			expect(copyFullNameBtn).not.toBeNull();

			await act(async () => {
				copyFullNameBtn.click();
				copyEmailBtn.click();
				copyPhoneBtn.click();
				copyLinkedinBtn.click();
				await flushMicrotasks();
			});

			expect(copiedValues).toEqual([
				"Ada Lovelace",
				"ada@example.com",
				"+1-555-0100",
				"https://linkedin.com/in/adalovelace",
			]);
			expect(copiedLabels).toEqual(["Full Name", "Email", "Phone", "LinkedIn"]);
		} finally {
			Object.defineProperty(navigator, "clipboard", {
				configurable: true,
				value: originalClipboard,
			});
		}
	});

	it("SidePanelApp enables Fill Page without permission prompt on new built-in ATS portals and shows Profile tab prompt on unpermitted sites", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "+1-555-0100",
				country: "United States",
				linkedinUrl: "https://linkedin.com/in/adalovelace",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => ({ schemaVersion: 2, entries: [] });
		localStore.getHistory = async () => ({ schemaVersion: 2, entries: [] });
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		let activeUrl = "https://apply.workable.com/acme/j/ABC123/apply/";
		let permissionContainsCalls = 0;

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 10, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: {
				contains: async () => {
					permissionContainsCalls += 1;
					return false;
				},
				request: async () => true,
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async () => ({
					type: "SCAN_RESULT",
					summary: {
						frameId: 0,
						url: activeUrl,
						atsPlatform: "workable",
						company: "Acme",
						role: "Engineer",
						jobKey: "workable:acme/ABC123",
						fieldCount: 3,
						requiredCount: 2,
						hasFileInput: true,
						hasCaptcha: false,
						fields: [],
					},
				}),
			},
		};

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		// Workable is built-in: zero permission prompts, Fill Page enabled!
		expect(permissionContainsCalls).toBe(0);
		expect(container.textContent ?? "").toContain("Workable");
		expect(container.textContent ?? "").not.toContain("Allow This Site & Scan");
		const fillBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Fill Page",
		);
		expect(fillBtn?.disabled).toBe(false);

		// Now switch to an unpermitted custom site: Allow This Site & Scan shown AND Quick-Copy expanded
		await act(async () => {
			root?.unmount();
		});
		activeUrl = "https://careers.unpermitted.example/jobs/42";
		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(permissionContainsCalls).toBe(1);
		expect(container.textContent ?? "").toContain("Allow This Site & Scan");
		// Compact manual-copy banner switches to the canonical Profile tab on click
		const openProfileBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Open Profile",
		);
		expect(openProfileBtn).toBeDefined();
		await act(async () => {
			openProfileBtn?.click();
		});
		const profileTab = container.querySelector<HTMLButtonElement>("#sidepanel-tab-profile");
		expect(profileTab?.getAttribute("aria-selected")).toBe("true");
		expect(container.textContent ?? "").toContain("ada@example.com");
		expect(container.querySelector('button[aria-label="Copy Email"]')).not.toBeNull();
	});

	it("SidePanelApp blocks Fill Page on chrome://, http://, zero-field tabs, and shows inline feedback on declined site permissions", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "+1-555-0100",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => ({ schemaVersion: 2, entries: [] });
		localStore.getHistory = async () => ({ schemaVersion: 2, entries: [] });
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		let activeUrl = "http://careers.legacy.example/jobs/9";
		let scanFrameCalls = 0;

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 15, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: {
				contains: async () => false,
				request: async () => false,
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: { type?: string }) => {
					if (msg?.type === "SCAN_FRAME") {
						scanFrameCalls += 1;
						return {
							type: "SCAN_RESULT",
							tabId: 15,
							summary: {
								frameId: 0,
								url: activeUrl,
								atsPlatform: "greenhouse",
								company: "Acme",
								role: "Engineer",
								jobKey: "greenhouse:acme/9",
								fieldCount: 0,
								requiredCount: 0,
								hasFileInput: false,
								hasCaptcha: false,
								fields: [],
							},
						};
					}
					return undefined;
				},
			},
		};

		// 1. HTTP URL skips SCAN_FRAME and renders HTTPS Required
		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(scanFrameCalls).toBe(0);
		expect(container.textContent ?? "").toContain("HTTPS Required");
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Fill Page",
			)?.disabled,
		).toBe(true);

		// 2. Unpermitted HTTPS custom site with declined permission shows inline retry feedback
		await act(async () => {
			root?.unmount();
		});
		activeUrl = "https://careers.unpermitted.example/jobs/9";
		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const allowBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Allow This Site & Scan",
		);
		expect(allowBtn?.disabled).toBe(false);
		await act(async () => {
			allowBtn?.click();
		});
		await flushMicrotasks();

		expect(container.textContent ?? "").toContain("Permission was not granted.");
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Allow This Site & Scan",
			)?.disabled,
		).toBe(false);

		// 3. Permitted built-in ATS with zero detected fields shows No Fields Found and disables Fill Page
		await act(async () => {
			root?.unmount();
		});
		activeUrl = "https://boards.greenhouse.io/acme/jobs/9";
		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.textContent ?? "").toContain("No Fields Found");
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Fill Page",
			)?.disabled,
		).toBe(true);
	});
});
