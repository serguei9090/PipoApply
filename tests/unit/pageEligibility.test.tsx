import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import {
	classifyTabUrl,
	formatDisplayUrl,
	getFillDisabledHelper,
	getHttpsOriginPattern,
	resolvePageEligibility,
} from "../../src/entrypoints/sidepanel/pageEligibility";

function makeScan(overrides: Partial<FrameScanSummary> = {}): FrameScanSummary {
	return {
		frameId: 0,
		url: "https://boards.greenhouse.io/acme/jobs/123",
		atsPlatform: "greenhouse",
		company: "Acme Corp",
		role: "Senior Frontend Engineer",
		jobKey: "greenhouse:acme/123",
		jobDescription: "",
		fieldCount: 6,
		requiredCount: 3,
		hasFileInput: true,
		hasAttachmentChip: false,
		hasCaptcha: false,
		hasLoginWall: false,
		gateSeverity: "none",
		gateReasons: [],
		fields: [],
		...overrides,
	};
}

function createDeferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 4) {
	for (let i = 0; i < rounds; i++) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

describe("pageEligibility pure helpers", () => {
	it("classifies https, http, and unsupported browser URLs accurately", () => {
		expect(classifyTabUrl("https://boards.greenhouse.io/acme/jobs/1")).toBe("https");
		expect(classifyTabUrl("http://careers.acme.example/apply")).toBe("http");
		expect(classifyTabUrl("chrome://settings")).toBe("unsupported");
		expect(classifyTabUrl("about:blank")).toBe("unsupported");
		expect(classifyTabUrl("chrome-extension://abcdef/dashboard.html")).toBe("unsupported");
		expect(classifyTabUrl("file:///tmp/form.html")).toBe("unsupported");
		expect(classifyTabUrl("")).toBe("unsupported");
		expect(classifyTabUrl("not-a-valid-url")).toBe("unsupported");
	});

	it("returns https origin pattern only for https URLs", () => {
		expect(getHttpsOriginPattern("https://careers.acme.example/jobs/42?ref=1")).toBe(
			"https://careers.acme.example/*",
		);
		expect(getHttpsOriginPattern("http://careers.acme.example/jobs/42")).toBeNull();
		expect(getHttpsOriginPattern("chrome://settings")).toBeNull();
		expect(getHttpsOriginPattern("about:blank")).toBeNull();
	});

	it("formats display URLs cleanly", () => {
		expect(formatDisplayUrl("https://careers.acme.example/jobs/42/")).toBe(
			"careers.acme.example/jobs/42",
		);
		expect(formatDisplayUrl("http://example.com/")).toBe("example.com");
		expect(formatDisplayUrl("chrome://settings")).toBe("chrome://settings");
		expect(formatDisplayUrl("about:blank")).toBe("about:blank");
	});

	it("resolves all six page-eligibility states deterministically", () => {
		expect(
			resolvePageEligibility({
				tabId: 1,
				tabUrl: "https://boards.greenhouse.io/acme/jobs/123",
				scanning: true,
				needsPermission: false,
				scan: null,
			}),
		).toBe("scanning");

		expect(
			resolvePageEligibility({
				tabId: 1,
				tabUrl: "chrome://settings",
				scanning: false,
				needsPermission: false,
				scan: null,
			}),
		).toBe("unsupported_url");

		expect(
			resolvePageEligibility({
				tabId: null,
				tabUrl: "https://boards.greenhouse.io/acme/jobs/123",
				scanning: false,
				needsPermission: false,
				scan: null,
			}),
		).toBe("unsupported_url");

		expect(
			resolvePageEligibility({
				tabId: 1,
				tabUrl: "http://careers.acme.example/jobs/42",
				scanning: false,
				needsPermission: false,
				scan: null,
			}),
		).toBe("https_required");

		expect(
			resolvePageEligibility({
				tabId: 1,
				tabUrl: "https://careers.acme.example/jobs/42",
				scanning: false,
				needsPermission: true,
				scan: null,
			}),
		).toBe("needs_permission");

		expect(
			resolvePageEligibility({
				tabId: 1,
				tabUrl: "https://boards.greenhouse.io/acme/jobs/123",
				scanning: false,
				needsPermission: false,
				scan: makeScan({ fieldCount: 0 }),
			}),
		).toBe("no_fields");

		expect(
			resolvePageEligibility({
				tabId: 1,
				tabUrl: "https://boards.greenhouse.io/acme/jobs/123",
				scanning: false,
				needsPermission: false,
				scan: null,
			}),
		).toBe("no_fields");

		expect(
			resolvePageEligibility({
				tabId: 1,
				tabUrl: "https://boards.greenhouse.io/acme/jobs/123",
				scanning: false,
				needsPermission: false,
				scan: makeScan({ fieldCount: 5 }),
			}),
		).toBe("ready");
	});

	it("returns concise helper lines for non-ready states and null for ready", () => {
		expect(getFillDisabledHelper("scanning")).toContain("Scanning");
		expect(getFillDisabledHelper("unsupported_url")).toContain("unavailable");
		expect(getFillDisabledHelper("https_required")).toContain("HTTPS");
		expect(getFillDisabledHelper("needs_permission")).toBe("Allow this site to enable Fill Page.");
		expect(getFillDisabledHelper("no_fields")).toContain("No fillable fields");
		expect(getFillDisabledHelper("ready")).toBeNull();
	});
});

describe("SidePanelApp unified page-eligibility states and permission feedback", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const origGlobals = new Map<string, unknown>();
	const origGetProfile = localStore.getProfile;
	const origGetDictionary = localStore.getDictionary;
	const origGetHistory = localStore.getHistory;
	const origGetSettings = localStore.getSettings;

	const readyProfile = CandidateProfileSchema.parse({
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
		activeVariantId: "var-primary",
		variants: [
			{
				id: "var-primary",
				name: "Primary Resume",
				fileName: "ada-resume.pdf",
				blobKey: "blob-primary",
				mimeType: "application/pdf",
				sizeBytes: 2048,
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	});

	beforeEach(async () => {
		happyWindow = new Window({ url: "chrome-extension://test-id/sidepanel.html" });
		const keys = [
			"window",
			"document",
			"navigator",
			"HTMLElement",
			"HTMLInputElement",
			"HTMLTextAreaElement",
			"HTMLSelectElement",
			"Element",
			"Node",
			"Event",
			"KeyboardEvent",
			"MouseEvent",
			"matchMedia",
			"IS_REACT_ACT_ENVIRONMENT",
			"chrome",
		];
		for (const key of keys) {
			origGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
		}

		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Element: happyWindow.Element,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			matchMedia: () => ({
				matches: false,
				media: "",
				addEventListener: () => {},
				removeEventListener: () => {},
			}),
			IS_REACT_ACT_ENVIRONMENT: true,
		});

		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;

		container = document.createElement("div");
		document.body.appendChild(container);

		localStore.getProfile = async () => readyProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.getHistory = origGetHistory;
		localStore.getSettings = origGetSettings;
		await happyWindow.close();
		for (const [key, value] of origGlobals.entries()) {
			if (value === undefined) {
				Reflect.deleteProperty(globalThis, key);
			} else {
				(globalThis as Record<string, unknown>)[key] = value;
			}
		}
		origGlobals.clear();
	});

	function findButton(label: string): HTMLButtonElement | undefined {
		return Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === label,
		);
	}

	it("renders Unsupported Page on chrome://settings and about:blank, disables Fill Page, and hides the sticky footer", async () => {
		for (const unsupportedUrl of ["chrome://settings", "about:blank"]) {
			let scanCalls = 0;
			(globalThis as Record<string, unknown>).chrome = {
				tabs: {
					query: async () => [{ id: 12, url: unsupportedUrl }],
					onActivated: { addListener: () => {}, removeListener: () => {} },
					onUpdated: { addListener: () => {}, removeListener: () => {} },
				},
				storage: { onChanged: { addListener: () => {}, removeListener: () => {} } },
				runtime: {
					onMessage: { addListener: () => {}, removeListener: () => {} },
					sendMessage: async (msg: { type?: string }) => {
						if (msg?.type === "SCAN_FRAME") scanCalls += 1;
						return undefined;
					},
				},
			};

			await act(async () => {
				root = createRootFn(container);
				root.render(<SidePanelApp />);
			});
			await flushMicrotasks();

			expect(scanCalls).toBe(0);
			const card = container.querySelector('[data-page-eligibility="unsupported_url"]');
			expect(card).not.toBeNull();
			expect(card?.textContent).toContain("Unavailable");
			expect(card?.querySelector("h2")?.textContent?.trim()).toBe("Unsupported Page");
			expect(container.textContent).not.toContain("Job Application Page");
			expect(findButton("Fill Page")?.disabled).toBe(true);
			expect(container.textContent).toContain("Autofill is unavailable on this browser page.");
			expect(findButton("Save Job")).toBeUndefined();
			expect(container.querySelector('button[aria-label="Rescan page"]')).toBeNull();
			expect(container.querySelector("footer")).toBeNull();
			expect(findButton("Mark Submitted")).toBeUndefined();

			const openProfileBtn = findButton("Open Profile");
			expect(openProfileBtn).toBeDefined();

			await act(async () => {
				root?.unmount();
				root = null;
			});
		}
	});

	it("renders HTTPS Required on http:// URLs, skips SCAN_FRAME, and disables Fill Page", async () => {
		let scanCalls = 0;
		let permissionChecks = 0;
		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 14, url: "http://careers.acme.example/jobs/42" }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: {
				contains: async () => {
					permissionChecks += 1;
					return false;
				},
				request: async () => true,
			},
			storage: { onChanged: { addListener: () => {}, removeListener: () => {} } },
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: { type?: string }) => {
					if (msg?.type === "SCAN_FRAME") scanCalls += 1;
					return undefined;
				},
			},
		};

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(scanCalls).toBe(0);
		expect(permissionChecks).toBe(0);
		const card = container.querySelector('[data-page-eligibility="https_required"]');
		expect(card).not.toBeNull();
		expect(card?.textContent).toContain("Insecure HTTP");
		expect(card?.querySelector("h2")?.textContent?.trim()).toBe("HTTPS Required");
		expect(container.textContent).toContain("secure HTTPS connection");
		expect(container.textContent).not.toContain("Job Application Page");
		expect(container.textContent).not.toContain("No Fields Found");
		expect(findButton("Save Job")).toBeUndefined();
		expect(container.querySelector('button[aria-label="Rescan page"]')).toBeNull();
		expect(container.querySelector("footer")).toBeNull();
		expect(findButton("Mark Submitted")).toBeUndefined();
		expect(findButton("Fill Page")?.disabled).toBe(true);
		expect(container.textContent).toContain("Switch to an HTTPS page to enable Fill Page.");
		expect(findButton("Open Profile")).toBeDefined();
	});

	it("handles pending, denied, error, and retry-grant permission flows on unpermitted HTTPS custom sites", async () => {
		const activeUrl = "https://careers.acme.example/jobs/42";
		let hasPermission = false;
		let requestCalls = 0;
		let registerCalls = 0;
		let pendingDeferred = createDeferred<boolean>();

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 22, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: {
				contains: async () => hasPermission,
				request: () => {
					requestCalls += 1;
					return pendingDeferred.promise;
				},
			},
			storage: { onChanged: { addListener: () => {}, removeListener: () => {} } },
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: { type?: string }) => {
					if (msg?.type === "REGISTER_CUSTOM_ORIGIN_SCRIPT") {
						registerCalls += 1;
						return { ok: true };
					}
					if (msg?.type === "SCAN_FRAME" && hasPermission) {
						return {
							type: "SCAN_RESULT",
							tabId: 22,
							summary: makeScan({
								url: activeUrl,
								atsPlatform: "custom",
								company: "Acme",
								role: "Frontend Engineer",
								fieldCount: 5,
							}),
						};
					}
					return undefined;
				},
			},
		};

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const permCard = container.querySelector('[data-page-eligibility="needs_permission"]');
		expect(permCard).not.toBeNull();
		expect(permCard?.textContent).toContain("Permission Needed");
		expect(permCard?.querySelector("h2")?.textContent?.trim()).toBe("Site Access Required");
		expect(findButton("Save Job")).toBeDefined();
		expect(container.querySelector('button[aria-label="Rescan page"]')).toBeNull();
		expect(container.querySelector("footer")).not.toBeNull();
		expect(findButton("Fill Page")?.disabled).toBe(true);
		expect(container.textContent).toContain("Allow this site to enable Fill Page.");

		// 1. Click Allow This Site & Scan -> synchronously invokes chrome.permissions.request & enters pending state
		const allowBtn = findButton("Allow This Site & Scan");
		expect(allowBtn?.disabled).toBe(false);
		await act(async () => {
			allowBtn?.click();
		});
		expect(requestCalls).toBe(1);
		const requestingBtn = findButton("Requesting Access...");
		expect(requestingBtn?.disabled).toBe(true);

		// 2. Decline permission (granted = false) -> shows inline amber feedback and re-enables retry
		pendingDeferred.resolve(false);
		await flushMicrotasks();
		expect(container.textContent).toContain("Permission was not granted.");
		const retryAfterDeny = findButton("Allow This Site & Scan");
		expect(retryAfterDeny?.disabled).toBe(false);
		expect(findButton("Fill Page")?.disabled).toBe(true);

		// 3. Reject permission promise -> shows inline alert error and keeps retry usable
		pendingDeferred = createDeferred<boolean>();
		await act(async () => {
			retryAfterDeny?.click();
		});
		expect(requestCalls).toBe(2);
		pendingDeferred.reject(new Error("Browser blocked permission prompt."));
		await flushMicrotasks();
		const alertEl = container.querySelector('[role="alert"]');
		expect(alertEl?.textContent).toContain("Browser blocked permission prompt.");
		const retryAfterError = findButton("Allow This Site & Scan");
		expect(retryAfterError?.disabled).toBe(false);

		// 4. Retry and grant -> registers custom origin script, rescans, and transitions to ready
		pendingDeferred = createDeferred<boolean>();
		hasPermission = true;
		await act(async () => {
			retryAfterError?.click();
		});
		expect(requestCalls).toBe(3);
		pendingDeferred.resolve(true);
		await flushMicrotasks();

		expect(registerCalls).toBe(1);
		expect(container.querySelector('[data-page-eligibility="ready"]')).not.toBeNull();
		expect(container.textContent).toContain("Frontend Engineer");
		expect(container.textContent).toContain("5 fields");
		expect(findButton("Save Job")).toBeDefined();
		expect(container.querySelector('button[aria-label="Rescan page"]')).not.toBeNull();
		expect(findButton("Fill Page")?.disabled).toBe(false);
	});

	it("renders No Fields Found on zero-field permitted HTTPS pages with Rescan recovery to ready", async () => {
		const activeUrl = "https://boards.greenhouse.io/acme/jobs/123";
		let currentFieldCount = 0;
		let scanCalls = 0;

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 30, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: { onChanged: { addListener: () => {}, removeListener: () => {} } },
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: { type?: string }) => {
					if (msg?.type === "SCAN_FRAME") {
						scanCalls += 1;
						return {
							type: "SCAN_RESULT",
							tabId: 30,
							summary: makeScan({ fieldCount: currentFieldCount }),
						};
					}
					return undefined;
				},
			},
		};

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(scanCalls).toBe(1);
		const noFieldsCard = container.querySelector('[data-page-eligibility="no_fields"]');
		expect(noFieldsCard).not.toBeNull();
		expect(noFieldsCard?.textContent).toContain("0 Fields");
		expect(noFieldsCard?.querySelector("h2")?.textContent?.trim()).toBe("No Fields Found");
		expect(findButton("Save Job")).toBeDefined();
		expect(container.querySelector('button[aria-label="Rescan page"]')).toBeNull();
		expect(container.querySelector("footer")).not.toBeNull();
		expect(findButton("Fill Page")?.disabled).toBe(true);
		expect(container.textContent).toContain("No fillable fields detected on this page.");
		expect(findButton("Open Profile")).toBeDefined();

		// Dynamic form loads; clicking Rescan transitions to ready
		currentFieldCount = 7;
		const rescanBtn = findButton("Rescan");
		expect(rescanBtn).toBeDefined();
		await act(async () => {
			rescanBtn?.click();
		});
		await flushMicrotasks();

		expect(scanCalls).toBe(2);
		expect(container.querySelector('[data-page-eligibility="ready"]')).not.toBeNull();
		expect(container.textContent).toContain("Greenhouse");
		expect(container.textContent).toContain("7 fields");
		expect(findButton("Save Job")).toBeDefined();
		expect(container.querySelector('button[aria-label="Rescan page"]')).not.toBeNull();
		expect(findButton("Fill Page")?.disabled).toBe(false);
		expect(findButton("Open Profile")).toBeUndefined();
	});

	it("singularizes '1 field' in the ready status card and scopes Swap on Page to resume-only attachment", async () => {
		const activeUrl = "https://boards.greenhouse.io/acme/jobs/123";
		const sentMessages: Array<Record<string, unknown>> = [];
		let attachDeferred = createDeferred<Record<string, unknown>>();
		let resumeResponse: Record<string, unknown> = {
			type: "RESUME_FILE_RESPONSE",
			found: true,
			fileName: "ada-resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: ["JVBERi0xLjQK"],
		};

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 35, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: { onChanged: { addListener: () => {}, removeListener: () => {} } },
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: Record<string, unknown>) => {
					sentMessages.push(msg);
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							tabId: 35,
							summary: makeScan({ fieldCount: 1, hasFileInput: true }),
						};
					}
					if (msg.type === "GET_RESUME_FILE") {
						return resumeResponse;
					}
					if (msg.type === "ATTACH_GENERATED_FILE") {
						return attachDeferred.promise;
					}
					return undefined;
				},
			},
		};

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const readyCard = container.querySelector('[data-page-eligibility="ready"]');
		expect(readyCard).not.toBeNull();
		expect(readyCard?.textContent).toContain("1 field");
		expect(readyCard?.textContent).not.toContain("1 fields");

		// 1. Click Swap on Page -> pending "Swapping..." state, GET_RESUME_FILE + ATTACH_GENERATED_FILE (no FILL_FRAME)
		const swapBtn = findButton("Swap on Page");
		expect(swapBtn).toBeDefined();
		expect(swapBtn?.disabled).toBe(false);

		await act(async () => {
			swapBtn?.click();
		});
		await flushMicrotasks(1);

		const swappingBtn = findButton("Swapping...");
		expect(swappingBtn?.disabled).toBe(true);
		expect(sentMessages.some((m) => m.type === "FILL_FRAME")).toBe(false);
		expect(sentMessages.find((m) => m.type === "GET_RESUME_FILE")).toEqual({
			type: "GET_RESUME_FILE",
			variantId: "var-primary",
			kind: "resume",
		});
		expect(sentMessages.find((m) => m.type === "ATTACH_GENERATED_FILE")).toEqual({
			type: "ATTACH_GENERATED_FILE",
			tabId: 35,
			frameId: 0,
			targetKind: "resume",
			fileName: "ada-resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: ["JVBERi0xLjQK"],
		});

		attachDeferred.resolve({ ok: true, status: "attached", fileName: "ada-resume.pdf" });
		await flushMicrotasks();
		expect(findButton("Swap on Page")?.disabled).toBe(false);
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Attached ada-resume.pdf to the resume field.",
		);

		// 2. already_same response shows info toast and resets pending state
		attachDeferred = createDeferred<Record<string, unknown>>();
		await act(async () => {
			findButton("Swap on Page")?.click();
		});
		await flushMicrotasks(1);
		attachDeferred.resolve({ ok: true, status: "already_same", fileName: "ada-resume.pdf" });
		await flushMicrotasks();
		expect(findButton("Swap on Page")?.disabled).toBe(false);
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"ada-resume.pdf is already attached to the resume field.",
		);

		// 3. Missing resume blob shows danger toast and resets pending state
		resumeResponse = {
			type: "RESUME_FILE_RESPONSE",
			found: false,
			fileName: "ada-resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [],
			error: "Resume PDF blob not found in local vault.",
		};
		await act(async () => {
			findButton("Swap on Page")?.click();
		});
		await flushMicrotasks();
		expect(findButton("Swap on Page")?.disabled).toBe(false);
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Resume PDF blob not found in local vault.",
		);
		expect(sentMessages.some((m) => m.type === "FILL_FRAME")).toBe(false);
	});
});
