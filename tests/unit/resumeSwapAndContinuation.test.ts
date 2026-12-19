import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type {
	FillCompleteMessage,
	GetResumeFileMessage,
	ResumeFileResponse,
} from "../../src/core/messaging/protocol";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

let activeCleanup: (() => Promise<void>) | null = null;

afterEach(async () => {
	if (activeCleanup) {
		await activeCleanup();
		activeCleanup = null;
	}
});

function setupDomGlobals(html: string, url = "https://boards.greenhouse.io/acme/jobs/77") {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLButtonElement: globalThis.HTMLButtonElement,
		Element: globalThis.Element,
		Node: globalThis.Node,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		MouseEvent: globalThis.MouseEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
		MutationObserver: globalThis.MutationObserver,
		CSS: globalThis.CSS,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		File: globalThis.File,
		DataTransfer: globalThis.DataTransfer,
		chrome: (globalThis as unknown as { chrome?: unknown }).chrome,
	};

	const win = new Window({ url });
	win.document.body.innerHTML = html;

	Object.assign(globalThis, {
		window: win,
		document: win.document,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		HTMLTextAreaElement: win.HTMLTextAreaElement,
		HTMLSelectElement: win.HTMLSelectElement,
		HTMLButtonElement: win.HTMLButtonElement,
		Element: win.Element,
		Node: win.Node,
		Event: win.Event,
		FocusEvent: win.FocusEvent,
		MouseEvent: win.MouseEvent,
		KeyboardEvent: win.KeyboardEvent,
		MutationObserver: win.MutationObserver,
		File: win.File,
		DataTransfer: win.DataTransfer,
		CSS: {
			escape: (v: string) => v.replace(/([^\w-])/g, "\\$1"),
		},
	});

	return {
		win,
		doc: win.document as unknown as Document,
		cleanup: async () => {
			await new Promise((r) => setTimeout(r, 30));
			await win.close();
			Object.assign(globalThis, prev);
		},
	};
}

function installContentChromeMock(onSendMessage?: (msg: unknown) => unknown | Promise<unknown>) {
	const sentMessages: unknown[] = [];
	const listeners: Array<
		(
			message: unknown,
			sender: unknown,
			sendResponse: (res?: unknown) => void,
		) => boolean | undefined
	> = [];

	const storageData: Record<string, unknown> = {};
	const chromeMock = {
		runtime: {
			id: "test-ext-id",
			sendMessage: async (msg: unknown) => {
				sentMessages.push(msg);
				if (onSendMessage) {
					return await onSendMessage(msg);
				}
				return { ok: true };
			},
			onMessage: {
				addListener: (fn: (typeof listeners)[number]) => {
					listeners.push(fn);
				},
			},
		},
		storage: {
			local: {
				get: async (keys?: string | string[] | Record<string, unknown>) => {
					if (!keys) return { ...storageData };
					if (typeof keys === "string") {
						return keys in storageData ? { [keys]: storageData[keys] } : {};
					}
					if (Array.isArray(keys)) {
						const out: Record<string, unknown> = {};
						for (const k of keys) {
							if (k in storageData) out[k] = storageData[k];
						}
						return out;
					}
					const out: Record<string, unknown> = { ...keys };
					for (const k of Object.keys(keys)) {
						if (k in storageData) out[k] = storageData[k];
					}
					return out;
				},
				set: async (items: Record<string, unknown>) => {
					Object.assign(storageData, items);
				},
			},
			onChanged: {
				addListener: () => {},
			},
		},
	};

	(globalThis as unknown as { chrome: unknown }).chrome = chromeMock;

	const dispatchMessage = async <T = unknown>(message: unknown): Promise<T> => {
		return await new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("Message handler timed out")), 4000);
			let handled = false;
			for (const listener of listeners) {
				const res = listener(message, {}, (response) => {
					clearTimeout(timer);
					resolve(response as T);
				});
				if (res === true) {
					handled = true;
				}
			}
			if (!handled) {
				clearTimeout(timer);
				reject(new Error("No async listener handled message"));
			}
		});
	};

	return { sentMessages, dispatchMessage };
}

function patchLocalStore(getProfileFn: () => CandidateProfile) {
	const origGetProfile = localStore.getProfile;
	const origGetDictionary = localStore.getDictionary;
	const origGetSettings = localStore.getSettings;

	localStore.getProfile = async () => getProfileFn();
	localStore.getDictionary = async () => DictionaryStoreSchema.parse({ entries: [] });
	localStore.getSettings = async () =>
		ExtensionSettingsSchema.parse({
			showOverlay: false,
			autoLogOnFill: false,
			autoSaveAnswers: false,
		});

	return () => {
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.getSettings = origGetSettings;
	};
}

function makeBaseProfile(overrides: Record<string, unknown> = {}): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Ada",
			lastName: "Lovelace",
			email: "ada@example.com",
			phone: "555-0100",
			location: "Miami, FL",
			country: "United States",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
		},
		...overrides,
	});
}

describe("content script resume swap, text-only warning suppression, and step replay", () => {
	test("loads vault resume when preScan.hasFileInput is false so unmounted resume swap runs and attaches the new PDF", async () => {
		const env = setupDomGlobals(`
			<form>
				<div class="field">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</div>
				<div class="resume-section" id="resume-section">
					<h3>Resume *</h3>
					<span class="attached-name">Old_Resume.pdf</span>
					<button type="button" id="remove-resume" aria-label="Remove resume">×</button>
				</div>
			</form>
		`);

		const removeBtn = env.doc.getElementById("remove-resume") as HTMLButtonElement;
		const resumeSection = env.doc.getElementById("resume-section") as HTMLDivElement;
		let removeClicked = false;
		removeBtn.addEventListener("click", () => {
			removeClicked = true;
			resumeSection.innerHTML = `
				<label for="resume_input">Resume *</label>
				<input id="resume_input" name="resume" type="file" required />
			`;
		});

		const profile = makeBaseProfile({
			activeVariantId: "v-new",
			variants: [
				{
					id: "v-new",
					name: "Staff Engineer",
					fileName: "New_Resume.pdf",
					blobKey: "blob-new",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});

		const restoreStore = patchLocalStore(() => profile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { sentMessages, dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE" && m.kind === "resume") {
				const res: ResumeFileResponse = {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: "New_Resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4 new")],
				};
				return res;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 101,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		});

		const fileRequests = sentMessages.filter(
			(m) => (m as { type?: string }).type === "GET_RESUME_FILE",
		) as GetResumeFileMessage[];
		expect(fileRequests.map((r) => r.kind)).toEqual(["resume"]);
		expect(removeClicked).toBe(true);

		const mountedInput = env.doc.getElementById("resume_input") as HTMLInputElement | null;
		expect(mountedInput).not.toBeNull();
		expect(mountedInput?.files?.[0]?.name).toBe("New_Resume.pdf");
		expect(fillRes.warnings).toBeUndefined();
		expect(fillRes.missingFields).toHaveLength(0);
	});

	test("suppresses missing-resume warnings on text-only steps even when no resume is uploaded or vault blob is missing", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);

		let currentProfile = makeBaseProfile({ variants: [] });

		const restoreStore = patchLocalStore(() => currentProfile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { sentMessages, dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE") {
				const res: ResumeFileResponse = {
					type: "RESUME_FILE_RESPONSE",
					found: false,
					fileName: "",
					mimeType: "",
					base64Chunks: [],
				};
				return res;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Case 1: Text-only step with no vault resume at all -> no GET_RESUME_FILE call, no warnings
		const resNoVault = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 102,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		});
		expect(resNoVault.warnings).toBeUndefined();
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "GET_RESUME_FILE"),
		).toHaveLength(0);

		// Case 2: Text-only step with a blobKey whose vault fetch returns found: false -> still no warnings
		currentProfile = makeBaseProfile({
			activeVariantId: "v-missing",
			variants: [
				{
					id: "v-missing",
					name: "Missing Blob",
					fileName: "Missing.pdf",
					blobKey: "blob-missing",
					coverLetterBlobKey: "cover-missing",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});

		const resMissingBlob = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 102,
			frameId: 0,
			variantId: null,
			overwriteExisting: true,
		});
		expect(resMissingBlob.warnings).toBeUndefined();
		const kinds = (
			sentMessages.filter(
				(m) => (m as { type?: string }).type === "GET_RESUME_FILE",
			) as GetResumeFileMessage[]
		).map((m) => m.kind);
		expect(kinds).toEqual(["resume", "cover_letter"]);
	});

	test("honors explicit variantId on Step 1 and resolves updated profile.activeVariantId on auto-continued Step 2", async () => {
		const env = setupDomGlobals(`
			<div id="wizard">
				<h2>Step 1: Contact</h2>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</div>
		`);

		let activeVariantId: string | null = "v1";
		const makeProfile = () =>
			makeBaseProfile({
				activeVariantId,
				variants: [
					{
						id: "v1",
						name: "Variant 1",
						fileName: "Resume_V1.pdf",
						blobKey: "blob-v1",
						createdAt: "2026-01-01T00:00:00Z",
						updatedAt: "2026-01-01T00:00:00Z",
					},
					{
						id: "v2",
						name: "Variant 2",
						fileName: "Resume_V2.pdf",
						blobKey: "blob-v2",
						createdAt: "2026-01-01T00:00:00Z",
						updatedAt: "2026-01-01T00:00:00Z",
					},
				],
			});

		const restoreStore = patchLocalStore(makeProfile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const requestedVariants: Array<string | null> = [];
		const { dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE" && m.kind === "resume") {
				requestedVariants.push(m.variantId);
				const fileName = m.variantId === "v2" ? "Resume_V2.pdf" : "Resume_V1.pdf";
				const res: ResumeFileResponse = {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName,
					mimeType: "application/pdf",
					base64Chunks: [btoa(`%PDF-1.4 ${fileName}`)],
				};
				return res;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Step 1: manual FILL_FRAME with explicit variantId "v1"
		await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 103,
			frameId: 0,
			variantId: "v1",
			overwriteExisting: false,
		});
		expect(requestedVariants).toEqual(["v1"]);

		// User switches active variant to "v2" before advancing to Step 2
		activeVariantId = "v2";

		// Step 2 mounts with a resume file input
		const wizard = env.doc.getElementById("wizard") as HTMLDivElement;
		wizard.innerHTML = `
			<h2>Step 2: Documents</h2>
			<label for="step2_resume">Resume *</label>
			<input id="step2_resume" name="resume" type="file" required />
		`;

		// Wait for debounced mutation watcher (250ms) + async Step 2 fill to attach Resume_V2.pdf
		const deadline = Date.now() + 2000;
		let attachedName = "";
		while (Date.now() < deadline) {
			const step2Input = env.doc.getElementById("step2_resume") as HTMLInputElement | null;
			attachedName = step2Input?.files?.[0]?.name ?? "";
			if (attachedName) break;
			await new Promise((r) => setTimeout(r, 40));
		}

		expect(attachedName).toBe("Resume_V2.pdf");
		expect(requestedVariants).toEqual(["v1", "v2"]);
	});
});
