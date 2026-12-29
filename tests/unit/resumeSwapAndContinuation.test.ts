import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { fillForm } from "../../src/core/engine";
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
	HistoryStoreSchema,
} from "../../src/core/schema";
import { blobVault, localStore } from "../../src/core/storage";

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
			let settled = false;
			for (const listener of listeners) {
				const res = listener(message, {}, (response) => {
					settled = true;
					clearTimeout(timer);
					resolve(response as T);
				});
				if (res === true) {
					handled = true;
				}
			}
			if (!handled && !settled) {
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
			overwriteExisting: true,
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

		// Case 2: Text-only step with vault blob keys -> zero GET_RESUME_FILE calls, no warnings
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
		expect(kinds).toEqual([]);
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

		// Step 1: manual FILL_FRAME on text-only step -> zero GET_RESUME_FILE calls
		await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 103,
			frameId: 0,
			variantId: "v1",
			overwriteExisting: false,
		});
		expect(requestedVariants).toEqual([]);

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
		expect(requestedVariants).toEqual(["v2"]);
	});

	test("preserves existing unmounted resume chip when overwriteExisting is false", async () => {
		const env = setupDomGlobals(`
			<form>
				<div class="field">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</div>
				<div class="resume-section" id="resume-section">
					<h3>Resume *</h3>
					<span class="attached-name">Manual_Resume.pdf</span>
					<button type="button" id="remove-resume" aria-label="Remove resume">×</button>
				</div>
			</form>
		`);

		const removeBtn = env.doc.getElementById("remove-resume") as HTMLButtonElement;
		let removeClicked = false;
		removeBtn.addEventListener("click", () => {
			removeClicked = true;
		});

		const profile = makeBaseProfile({
			activeVariantId: "v-new",
			variants: [
				{
					id: "v-new",
					name: "Staff Engineer",
					fileName: "Vault_Resume.pdf",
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

		const { dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE" && m.kind === "resume") {
				const res: ResumeFileResponse = {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: "Vault_Resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4 vault")],
				};
				return res;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 104,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		});

		expect(removeClicked).toBe(false);
		expect(env.doc.querySelector(".attached-name")?.textContent).toBe("Manual_Resume.pdf");
		expect((env.doc.getElementById("first_name") as HTMLInputElement).value).toBe("Ada");
	});

	test("rejects unlabeled preview icon buttons and clicks explicit remove controls", async () => {
		const env = setupDomGlobals(`
			<form>
				<div class="resume-section" id="resume-only-unlabeled">
					<h3>Resume *</h3>
					<span class="attached-name">Manual_Resume.pdf</span>
					<button type="button" id="preview-only-btn" class="icon-btn"><svg></svg></button>
				</div>
			</form>
		`);

		activeCleanup = async () => {
			await env.cleanup();
		};

		const { clearScopedAttachmentChip } = await import("../../src/core/engine");

		const previewOnlyBtn = env.doc.getElementById("preview-only-btn") as HTMLButtonElement;
		let previewOnlyClicked = false;
		previewOnlyBtn.addEventListener("click", () => {
			previewOnlyClicked = true;
		});

		const clearedUnlabeled = clearScopedAttachmentChip(env.doc, {
			targetSectionRe: /\bresume\b|\bcv\b/i,
			otherSectionRe: /\bcover\s*letter\b/i,
			skipIfMatchesFileName: "New_Resume.pdf",
		});
		expect(clearedUnlabeled).toBe(false);
		expect(previewOnlyClicked).toBe(false);

		// Add an icon-only remove button with explicit title alongside the unlabeled preview button
		const section = env.doc.getElementById("resume-only-unlabeled") as HTMLDivElement;
		section.innerHTML = `
			<h3>Resume *</h3>
			<span class="attached-name">Old_Resume.pdf</span>
			<button type="button" id="preview-btn" class="icon-btn"><svg></svg></button>
			<button type="button" id="upload-btn" aria-label="Upload resume">Attach</button>
			<button type="button" id="icon-remove-btn" data-testid="delete-resume-chip"><svg></svg></button>
		`;
		let previewClicked = false;
		let uploadClicked = false;
		let iconRemoveClicked = false;
		(env.doc.getElementById("preview-btn") as HTMLButtonElement).addEventListener("click", () => {
			previewClicked = true;
		});
		(env.doc.getElementById("upload-btn") as HTMLButtonElement).addEventListener("click", () => {
			uploadClicked = true;
		});
		(env.doc.getElementById("icon-remove-btn") as HTMLButtonElement).addEventListener(
			"click",
			() => {
				iconRemoveClicked = true;
			},
		);

		const clearedExplicit = clearScopedAttachmentChip(env.doc, {
			targetSectionRe: /\bresume\b|\bcv\b/i,
			otherSectionRe: /\bcover\s*letter\b/i,
			skipIfMatchesFileName: "New_Resume.pdf",
		});
		expect(clearedExplicit).toBe(true);
		expect(previewClicked).toBe(false);
		expect(uploadClicked).toBe(false);
		expect(iconRemoveClicked).toBe(true);
	});

	test("removes unmounted resume chip inside open Shadow DOM on overwriteExisting: true without touching cover letter chip", async () => {
		const env = setupDomGlobals(`
			<form>
				<div class="cover-letter-section" id="cover-section">
					<h3>Cover Letter</h3>
					<span>My_Cover_Letter.pdf</span>
					<button type="button" id="remove-cover" aria-label="Remove cover letter">×</button>
				</div>
				<div id="shadow-host"></div>
			</form>
		`);

		const coverRemoveBtn = env.doc.getElementById("remove-cover") as HTMLButtonElement;
		let coverRemoveClicked = false;
		coverRemoveBtn.addEventListener("click", () => {
			coverRemoveClicked = true;
		});

		const host = env.doc.getElementById("shadow-host") as HTMLDivElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<div class="resume-section" id="shadow-resume-section">
				<h3>Resume *</h3>
				<span class="attached-name">Shadow_Old_Resume.pdf</span>
				<button type="button" id="shadow-preview" class="icon-btn"><svg></svg></button>
				<button type="button" id="shadow-remove" title="Remove resume"><svg></svg></button>
			</div>
		`;

		const shadowPreview = shadow.getElementById("shadow-preview") as HTMLButtonElement;
		const shadowRemove = shadow.getElementById("shadow-remove") as HTMLButtonElement;
		const shadowSection = shadow.getElementById("shadow-resume-section") as HTMLDivElement;
		let shadowPreviewClicked = false;
		let shadowRemoveClicked = false;
		shadowPreview.addEventListener("click", () => {
			shadowPreviewClicked = true;
		});
		shadowRemove.addEventListener("click", () => {
			shadowRemoveClicked = true;
			shadowSection.innerHTML = `
				<label for="shadow_resume_input">Resume *</label>
				<input id="shadow_resume_input" name="resume" type="file" required />
			`;
		});

		const profile = makeBaseProfile({
			activeVariantId: "v-shadow",
			variants: [
				{
					id: "v-shadow",
					name: "Shadow Variant",
					fileName: "Shadow_New_Resume.pdf",
					blobKey: "blob-shadow",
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

		const { fillForm } = await import("../../src/core/engine");

		const result = await fillForm(env.doc, "https://boards.greenhouse.io/acme/jobs/77", {
			profile,
			resumeFile: {
				fileName: "Shadow_New_Resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 shadow new")],
			},
			overwriteExisting: true,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		expect(coverRemoveClicked).toBe(false);
		expect(shadowPreviewClicked).toBe(false);
		expect(shadowRemoveClicked).toBe(true);
		const mountedShadowInput = shadow.getElementById(
			"shadow_resume_input",
		) as HTMLInputElement | null;
		expect(mountedShadowInput).not.toBeNull();
		expect(mountedShadowInput?.files?.[0]?.name).toBe("Shadow_New_Resume.pdf");
		expect(result.missingFields).toHaveLength(0);
	});

	test("FILL_FRAME with replaceDocuments: true and overwriteExisting: false swaps unmounted chips while preserving manual text fields", async () => {
		const env = setupDomGlobals(`
			<form>
				<div class="field">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" value="ManualName" required />
				</div>
				<div class="resume-section" id="resume-section">
					<h3>Resume *</h3>
					<span class="attached-name" data-filename="Old_Resume.pdf">Old...</span>
					<button type="button" id="remove-resume" aria-label="Remove resume">×</button>
				</div>
				<div class="cover-section" id="cover-section">
					<h3>Cover Letter</h3>
					<span class="attached-name" data-filename="Old_Cover.pdf">OldCL...</span>
					<button type="button" id="remove-cover" aria-label="Remove cover letter">×</button>
				</div>
			</form>
		`);

		const resumeSection = env.doc.getElementById("resume-section") as HTMLDivElement;
		const coverSection = env.doc.getElementById("cover-section") as HTMLDivElement;
		let resumeRemoveClicked = false;
		let coverRemoveClicked = false;

		env.doc.getElementById("remove-resume")?.addEventListener("click", () => {
			resumeRemoveClicked = true;
			resumeSection.innerHTML = `
				<label for="resume_input">Resume *</label>
				<input id="resume_input" name="resume" type="file" required />
			`;
		});
		env.doc.getElementById("remove-cover")?.addEventListener("click", () => {
			coverRemoveClicked = true;
			coverSection.innerHTML = `
				<label for="cover_input">Attach</label>
				<input id="cover_input" name="cover_letter" type="file" />
			`;
		});

		const profile = makeBaseProfile({
			activeVariantId: "v-swap",
			variants: [
				{
					id: "v-swap",
					name: "Staff Engineer",
					fileName: "Swap_Resume.pdf",
					blobKey: "blob-swap-resume",
					coverLetterFileName: "Swap_Cover.pdf",
					coverLetterBlobKey: "blob-swap-cover",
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

		const { dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE" && m.kind === "resume") {
				return {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: "Swap_Resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4 swap resume")],
				} satisfies ResumeFileResponse;
			}
			if (m.type === "GET_RESUME_FILE" && m.kind === "cover_letter") {
				return {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: "Swap_Cover.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4 swap cover")],
				} satisfies ResumeFileResponse;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 109,
			frameId: 0,
			variantId: "v-swap",
			overwriteExisting: false,
			replaceDocuments: true,
		});

		expect(resumeRemoveClicked).toBe(true);
		expect(coverRemoveClicked).toBe(true);
		expect((env.doc.getElementById("first_name") as HTMLInputElement).value).toBe("ManualName");
		expect((env.doc.getElementById("resume_input") as HTMLInputElement).files?.[0]?.name).toBe(
			"Swap_Resume.pdf",
		);
		expect((env.doc.getElementById("cover_input") as HTMLInputElement).files?.[0]?.name).toBe(
			"Swap_Cover.pdf",
		);
		expect(fillRes.filledCount).toBe(2);
		expect(fillRes.warnings).toBeUndefined();
	});

	test("surfaces missing-resume warning when preScan.hasAttachmentChip is true without a mounted file input", async () => {
		const env = setupDomGlobals(`
			<form>
				<div class="resume-section" id="resume-section">
					<h3>Resume *</h3>
					<span class="attached-name">Existing_Resume.pdf</span>
					<button type="button" id="remove-resume" aria-label="Remove resume">×</button>
				</div>
			</form>
		`);

		const profile = makeBaseProfile({
			activeVariantId: "v-missing-blob",
			variants: [
				{
					id: "v-missing-blob",
					name: "Staff Engineer",
					fileName: "Missing_Resume.pdf",
					blobKey: "blob-missing",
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

		const { dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE") {
				return {
					type: "RESUME_FILE_RESPONSE",
					found: false,
					fileName: "",
					mimeType: "application/pdf",
					base64Chunks: [],
				} satisfies ResumeFileResponse;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 110,
			frameId: 0,
			variantId: "v-missing-blob",
			overwriteExisting: false,
			replaceDocuments: true,
		});

		expect(fillRes.warnings).toContain("Resume PDF blob not found in local vault.");
	});

	test("ATTACH_GENERATED_FILE on workable.html selects #resume, attaches resume.pdf, and leaves #photo empty", async () => {
		const { readFileSync } = await import("node:fs");
		const { resolve } = await import("node:path");
		const fixtureHtml = readFileSync(resolve(import.meta.dir, "../fixtures/workable.html"), "utf8");
		const env = setupDomGlobals(fixtureHtml, "https://apply.workable.com/acme/j/123456/");

		const profile = makeBaseProfile();
		const restoreStore = patchLocalStore(() => profile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { dispatchMessage } = installContentChromeMock(() => ({ ok: true }));

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const attachRes = await dispatchMessage<{ ok?: boolean; status?: string }>({
			type: "ATTACH_GENERATED_FILE",
			tabId: 111,
			frameId: 0,
			targetKind: "resume",
			fileName: "resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [btoa("%PDF-1.4 resume")],
		});

		expect(attachRes.ok).toBe(true);
		expect(attachRes.status).toBe("attached");
		const photoInput = env.doc.getElementById("photo") as HTMLInputElement;
		const resumeInput = env.doc.getElementById("resume") as HTMLInputElement;
		expect(photoInput.files?.length ?? 0).toBe(0);
		expect(resumeInput.files?.[0]?.name).toBe("resume.pdf");
	});

	test("photo-only form skips GET_RESUME_FILE prefetching and emits no missing-resume warning when no vault blob exists", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="avatar">Profile Photo</label>
				<input id="avatar" name="avatar" type="file" accept="image/*" />
			</form>
		`);

		const profile = makeBaseProfile({ variants: [] });
		const restoreStore = patchLocalStore(() => profile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { sentMessages, dispatchMessage } = installContentChromeMock(() => ({ ok: true }));

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 112,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		});

		expect(fillRes.warnings).toBeUndefined();
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "GET_RESUME_FILE"),
		).toHaveLength(0);
	});

	test("pauses automatic step continuation after a trusted manual DOM edit", async () => {
		const env = setupDomGlobals(`
			<div id="wizard">
				<h2>Step 1: Contact</h2>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</div>
		`);

		const profile = makeBaseProfile();
		const restoreStore = patchLocalStore(() => profile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Step 1: user-initiated fill arms stepContinuation
		await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 113,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		});
		const firstNameInput = env.doc.getElementById("first_name") as HTMLInputElement;
		expect(firstNameInput.value).toBe("Ada");

		// Simulate a trusted manual DOM edit on Step 1 -> should pause continuation
		firstNameInput.value = "Ada Byron";
		const trustedInput = new env.win.Event("input", { bubbles: true });
		Object.defineProperty(trustedInput, "isTrusted", { value: true });
		firstNameInput.dispatchEvent(trustedInput as unknown as Event);

		// Advance to Step 2 -> must NOT auto-fill because continuation was paused by manual edit
		const wizard = env.doc.getElementById("wizard") as HTMLDivElement;
		wizard.innerHTML = `
			<h2>Step 2: Details</h2>
			<label for="email">Email *</label>
			<input id="email" name="email" type="email" required />
		`;

		await new Promise((r) => setTimeout(r, 400));
		const step2Email = env.doc.getElementById("email") as HTMLInputElement | null;
		expect(step2Email?.value).toBe("");
	});

	test("superseded FILL_FRAME during GET_RESUME_FILE exits quietly without clearing isFilling, metadata, or continuation", async () => {
		const env = setupDomGlobals(`
			<div id="wizard">
				<h2>Step 1: Contact</h2>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="resume_input">Resume *</label>
				<input id="resume_input" name="resume" type="file" required />
			</div>
		`);

		const profile = makeBaseProfile({
			activeVariantId: "v1",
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

		const restoreStore = patchLocalStore(() => profile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const v1Resume = { resolve: null as ((res: ResumeFileResponse) => void) | null };
		const v2Resume = { resolve: null as ((res: ResumeFileResponse) => void) | null };
		let deferredV1 = false;
		let deferredV2 = false;
		let markV1!: () => void;
		let markV2!: () => void;
		const v1Requested = new Promise<void>((resolve) => {
			markV1 = resolve;
		});
		const v2Requested = new Promise<void>((resolve) => {
			markV2 = resolve;
		});

		const { sentMessages, dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE" && m.kind === "resume") {
				if (m.variantId === "v1" && !deferredV1) {
					deferredV1 = true;
					markV1();
					return new Promise<ResumeFileResponse>((resolve) => {
						v1Resume.resolve = resolve;
					});
				}
				if (m.variantId === "v2" && !deferredV2) {
					deferredV2 = true;
					markV2();
					return new Promise<ResumeFileResponse>((resolve) => {
						v2Resume.resolve = resolve;
					});
				}
				return {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: "Resume_V2.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4 v2")],
				} satisfies ResumeFileResponse;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();
		await new Promise((r) => setTimeout(r, 20));
		sentMessages.length = 0;

		const run1Promise = dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 120,
			frameId: 0,
			variantId: "v1",
			overwriteExisting: true,
		});
		await v1Requested;

		const run2Promise = dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 120,
			frameId: 0,
			variantId: "v2",
			overwriteExisting: true,
		});
		await v2Requested;

		// Resolve superseded run 1 while run 2 is still awaiting GET_RESUME_FILE
		v1Resume.resolve?.({
			type: "RESUME_FILE_RESPONSE",
			found: true,
			fileName: "Resume_V1.pdf",
			mimeType: "application/pdf",
			base64Chunks: [btoa("%PDF-1.4 v1")],
		});
		const run1Res = await run1Promise;
		expect(run1Res.cancelled).toBe(true);

		// While run 2 is still in flight, superseded run 1 must not broadcast FILL_COMPLETE or unpause watchers
		const marker = env.doc.createElement("div");
		marker.id = "mid-fill-mutation";
		env.doc.getElementById("wizard")?.appendChild(marker);
		await new Promise((r) => setTimeout(r, 320));

		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "FILL_COMPLETE"),
		).toHaveLength(0);
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "SCAN_RESULT"),
		).toHaveLength(0);

		// Now let run 2 finish
		v2Resume.resolve?.({
			type: "RESUME_FILE_RESPONSE",
			found: true,
			fileName: "Resume_V2.pdf",
			mimeType: "application/pdf",
			base64Chunks: [btoa("%PDF-1.4 v2")],
		});
		const run2Res = await run2Promise;
		expect(run2Res.cancelled).toBe(false);

		const completeBroadcasts = sentMessages.filter(
			(m) => (m as { type?: string }).type === "FILL_COMPLETE",
		) as FillCompleteMessage[];
		expect(completeBroadcasts).toHaveLength(1);
		expect(completeBroadcasts[0]?.fillRunId).toBe(run2Res.fillRunId);
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "SCAN_RESULT").length,
		).toBeGreaterThanOrEqual(1);

		const resumeInput = env.doc.getElementById("resume_input") as HTMLInputElement;
		expect(resumeInput.files?.[0]?.name).toBe("Resume_V2.pdf");

		// Review metadata from run 2 is preserved
		const scanRes = await dispatchMessage<{
			summary: { fields: Array<{ name: string; fillSource?: string }> };
		}>({
			type: "SCAN_FRAME",
			tabId: 120,
			frameId: 0,
		});
		const firstNameField = scanRes.summary.fields.find((f) => f.name === "first_name");
		expect(firstNameField?.fillSource).toBe("profile");

		// Step continuation remains active for run 2
		const wizard = env.doc.getElementById("wizard") as HTMLDivElement;
		wizard.innerHTML = `
			<h2>Step 2: Details</h2>
			<label for="last_name">Last Name *</label>
			<input id="last_name" name="last_name" type="text" required />
		`;
		const deadline = Date.now() + 2000;
		let step2Value = "";
		while (Date.now() < deadline) {
			step2Value = (env.doc.getElementById("last_name") as HTMLInputElement | null)?.value ?? "";
			if (step2Value) break;
			await new Promise((r) => setTimeout(r, 40));
		}
		expect(step2Value).toBe("Lovelace");
	});

	test("superseded FILL_FRAME aborted mid-fillForm does not pause stepContinuation or flush watchers during replacement fill", async () => {
		const env = setupDomGlobals(`
			<div id="wizard">
				<h2>Step 1: Contact</h2>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="last_name">Last Name *</label>
				<input id="last_name" name="last_name" type="text" required />
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
				<label for="phone">Phone *</label>
				<input id="phone" name="phone" type="tel" required />
				<label for="resume_input">Resume</label>
				<input id="resume_input" name="resume" type="file" />
			</div>
		`);

		const profile = makeBaseProfile({
			activeVariantId: "v2",
			variants: [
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

		const restoreStore = patchLocalStore(() => profile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const run2State: {
			resolveResume: ((res: ResumeFileResponse) => void) | null;
			promise: Promise<FillCompleteMessage> | null;
		} = {
			resolveResume: null,
			promise: null,
		};
		let supersededTriggered = false;

		const { sentMessages, dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as { type?: string; variantId?: string | null; kind?: string };
			if (m.type === "FILL_PROGRESS" && !supersededTriggered) {
				supersededTriggered = true;
				// Trigger replacement run while run 1 is mid-fillForm
				run2State.promise = dispatchMessage<FillCompleteMessage>({
					type: "FILL_FRAME",
					tabId: 121,
					frameId: 0,
					variantId: "v2",
					overwriteExisting: true,
				});
				return { ok: true };
			}
			if (m.type === "GET_RESUME_FILE" && m.kind === "resume") {
				if (m.variantId === "v2" && !run2State.resolveResume) {
					return new Promise<ResumeFileResponse>((resolve) => {
						run2State.resolveResume = resolve;
					});
				}
				return {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: "Resume_V2.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4 v2")],
				} satisfies ResumeFileResponse;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();
		await new Promise((r) => setTimeout(r, 20));
		sentMessages.length = 0;

		// Run 1 starts without document category so it immediately enters fillForm
		const run1Res = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 121,
			frameId: 0,
			variantId: null,
			overwriteExisting: true,
			enabledCategories: {
				personal: true,
				workAuth: true,
				documents: false,
				eeo: true,
				customQuestions: true,
			},
		});

		expect(supersededTriggered).toBe(true);
		expect(run1Res.cancelled).toBe(true);
		expect(run2State.promise).not.toBeNull();

		// Wait past mutation watcher debounce while run 2 is still blocked on GET_RESUME_FILE
		const extra = env.doc.createElement("span");
		extra.textContent = "loading";
		env.doc.getElementById("wizard")?.appendChild(extra);
		await new Promise((r) => setTimeout(r, 320));

		// Superseded run 1 must not have broadcast FILL_COMPLETE or pushed SCAN_RESULT
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "FILL_COMPLETE"),
		).toHaveLength(0);
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "SCAN_RESULT"),
		).toHaveLength(0);

		// Allow run 2 to proceed and complete
		run2State.resolveResume?.({
			type: "RESUME_FILE_RESPONSE",
			found: true,
			fileName: "Resume_V2.pdf",
			mimeType: "application/pdf",
			base64Chunks: [btoa("%PDF-1.4 v2")],
		});
		if (!run2State.promise) {
			throw new Error("Expected replacement run promise to be created");
		}
		const run2Res = await run2State.promise;
		expect(run2Res.cancelled).toBe(false);

		const completeBroadcasts = sentMessages.filter(
			(m) => (m as { type?: string }).type === "FILL_COMPLETE",
		) as FillCompleteMessage[];
		expect(completeBroadcasts).toHaveLength(1);
		expect(completeBroadcasts[0]?.fillRunId).toBe(run2Res.fillRunId);

		// Step continuation must still be active (not paused by aborted run 1)
		const wizard = env.doc.getElementById("wizard") as HTMLDivElement;
		wizard.innerHTML = `
			<h2>Step 2: Location</h2>
			<label for="location">Location *</label>
			<input id="location" name="location" type="text" required />
		`;
		const deadline = Date.now() + 2000;
		let step2Location = "";
		while (Date.now() < deadline) {
			step2Location = (env.doc.getElementById("location") as HTMLInputElement | null)?.value ?? "";
			if (step2Location) break;
			await new Promise((r) => setTimeout(r, 40));
		}
		expect(step2Location).toBe("Miami, FL");
	});

	test("standalone CANCEL_FILL still resets isFilling, flushes watchers, broadcasts cancelled FILL_COMPLETE, and pauses continuation", async () => {
		const env = setupDomGlobals(`
			<div id="wizard">
				<h2>Step 1: Contact</h2>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="last_name">Last Name *</label>
				<input id="last_name" name="last_name" type="text" required />
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
				<label for="phone">Phone *</label>
				<input id="phone" name="phone" type="tel" required />
			</div>
		`);

		const profile = makeBaseProfile({ variants: [] });
		const restoreStore = patchLocalStore(() => profile);
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		let cancelSent = false;
		const { sentMessages, dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as { type?: string };
			if (m.type === "FILL_PROGRESS" && !cancelSent) {
				cancelSent = true;
				void dispatchMessage({ type: "CANCEL_FILL", tabId: 122, frameId: 0 });
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();
		await new Promise((r) => setTimeout(r, 20));
		sentMessages.length = 0;

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 122,
			frameId: 0,
			variantId: null,
			overwriteExisting: true,
		});

		expect(cancelSent).toBe(true);
		expect(fillRes.cancelled).toBe(true);

		// Standalone CANCEL_FILL must still broadcast FILL_COMPLETE and push SCAN_RESULT (isFilling reset)
		const completeBroadcasts = sentMessages.filter(
			(m) => (m as { type?: string }).type === "FILL_COMPLETE",
		) as FillCompleteMessage[];
		expect(completeBroadcasts).toHaveLength(1);
		expect(completeBroadcasts[0]?.cancelled).toBe(true);
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "SCAN_RESULT").length,
		).toBeGreaterThanOrEqual(1);

		// Watchers must be unpaused after standalone cancel, while stepContinuation stays paused
		sentMessages.length = 0;
		const wizard = env.doc.getElementById("wizard") as HTMLDivElement;
		wizard.innerHTML = `
			<h2>Step 2: Location</h2>
			<label for="location">Location *</label>
			<input id="location" name="location" type="text" required />
		`;
		const scanDeadline = Date.now() + 1500;
		while (
			Date.now() < scanDeadline &&
			sentMessages.filter((m) => (m as { type?: string }).type === "SCAN_RESULT").length === 0
		) {
			await new Promise((r) => setTimeout(r, 40));
		}

		// Watcher is active (pushed SCAN_RESULT), but Step 2 did NOT auto-fill
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "SCAN_RESULT").length,
		).toBeGreaterThanOrEqual(1);
		expect((env.doc.getElementById("location") as HTMLInputElement).value).toBe("");
	});

	test("text-only and photo-only forms with vault blobs send zero GET_RESUME_FILE calls and transfer zero base64 bytes", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="avatar">Profile Photo</label>
				<input id="avatar" name="avatar" type="file" accept="image/*" />
			</form>
		`);

		const profile = makeBaseProfile({
			activeVariantId: "v-large",
			variants: [
				{
					id: "v-large",
					name: "Large Vault Variant",
					fileName: "Large_Resume.pdf",
					blobKey: "blob-large-resume",
					coverLetterFileName: "Large_Cover.pdf",
					coverLetterBlobKey: "blob-large-cover",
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

		let transferredBase64Bytes = 0;
		const { sentMessages, dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE") {
				const chunk = btoa("%PDF-1.4 ".padEnd(4096, "A"));
				transferredBase64Bytes += chunk.length;
				return {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: m.kind === "cover_letter" ? "Large_Cover.pdf" : "Large_Resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: [chunk],
				} satisfies ResumeFileResponse;
			}
			return { ok: true };
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 130,
			frameId: 0,
			variantId: "v-large",
			overwriteExisting: false,
		});

		const documentFetches = sentMessages.filter(
			(m) => (m as { type?: string }).type === "GET_RESUME_FILE",
		);
		expect(documentFetches).toHaveLength(0);
		expect(transferredBase64Bytes).toBe(0);
		expect(fillRes.warnings).toBeUndefined();
		expect((env.doc.getElementById("first_name") as HTMLInputElement).value).toBe("Ada");
	});

	test("text-only form with vault blobs performs zero pre-fill fetches and lazily fetches once when a conditional file input is revealed during rescan", async () => {
		const env = setupDomGlobals(`
			<form id="app-form">
				<label for="work_auth">Are you legally authorized to work in the US? *</label>
				<select id="work_auth" name="work_auth" required>
					<option value="">Select...</option>
					<option value="Yes">Yes</option>
					<option value="No">No</option>
				</select>
				<div id="conditional-docs"></div>
			</form>
		`);

		const profile = makeBaseProfile({
			activeVariantId: "v-cond",
			variants: [
				{
					id: "v-cond",
					name: "Conditional Variant",
					fileName: "Conditional_Resume.pdf",
					blobKey: "blob-cond-resume",
					coverLetterFileName: "Conditional_Cover.pdf",
					coverLetterBlobKey: "blob-cond-cover",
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

		let fetchesBeforeReveal = -1;
		const { sentMessages, dispatchMessage } = installContentChromeMock((msg) => {
			const m = msg as GetResumeFileMessage;
			if (m.type === "GET_RESUME_FILE") {
				return {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: m.kind === "cover_letter" ? "Conditional_Cover.pdf" : "Conditional_Resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa(`%PDF-1.4 ${m.kind}`)],
				} satisfies ResumeFileResponse;
			}
			return { ok: true };
		});

		const selectEl = env.doc.getElementById("work_auth") as HTMLSelectElement;
		const docsContainer = env.doc.getElementById("conditional-docs") as HTMLDivElement;
		selectEl.addEventListener("change", () => {
			if (selectEl.value === "Yes" && !env.doc.getElementById("conditional_resume")) {
				fetchesBeforeReveal = sentMessages.filter(
					(m) => (m as { type?: string }).type === "GET_RESUME_FILE",
				).length;
				docsContainer.innerHTML = `
					<label for="conditional_resume">Resume *</label>
					<input id="conditional_resume" name="resume" type="file" required />
				`;
			}
		});

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 131,
			frameId: 0,
			variantId: "v-cond",
			overwriteExisting: false,
		});

		expect(fetchesBeforeReveal).toBe(0);
		const fileFetches = sentMessages.filter(
			(m) => (m as { type?: string }).type === "GET_RESUME_FILE",
		) as GetResumeFileMessage[];
		expect(fileFetches.map((m) => m.kind)).toEqual(["resume"]);

		const revealedInput = env.doc.getElementById("conditional_resume") as HTMLInputElement | null;
		expect(revealedInput?.files?.[0]?.name).toBe("Conditional_Resume.pdf");
		expect(fillRes.warnings).toBeUndefined();
		expect(fillRes.missingFields).toHaveLength(0);
	});

	test("fillForm memoizes null lazy-load responses across multiple file inputs and stops immediately when aborted during loadDocumentFile", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="resume_a">Resume *</label>
				<input id="resume_a" name="resume" type="file" required />
				<label for="resume_b">CV</label>
				<input id="resume_b" name="cv" type="file" />
			</form>
		`);
		activeCleanup = async () => {
			await env.cleanup();
		};

		const profile = makeBaseProfile();
		const nullCalls: Array<"resume" | "cover_letter"> = [];
		await fillForm(env.doc, "https://boards.greenhouse.io/acme/jobs/77", {
			profile,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
			loadDocumentFile: async (kind) => {
				nullCalls.push(kind);
				return null;
			},
		});
		expect(nullCalls).toEqual(["resume"]);

		const abortController = new AbortController();
		let abortedCalls = 0;
		const abortedRes = await fillForm(env.doc, "https://boards.greenhouse.io/acme/jobs/77", {
			profile,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
			signal: abortController.signal,
			loadDocumentFile: async () => {
				abortedCalls += 1;
				abortController.abort();
				return {
					fileName: "Aborted.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4 aborted")],
				};
			},
		});
		expect(abortedCalls).toBe(1);
		expect(abortedRes.cancelled).toBe(true);
		expect((env.doc.getElementById("resume_a") as HTMLInputElement).files?.length ?? 0).toBe(0);
	});
});

describe("ATTACH_VAULT_RESUME background handler and Side Panel swap", () => {
	const EXT_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
	const SIDEPANEL_SENDER = {
		id: EXT_ID,
		url: `chrome-extension://${EXT_ID}/sidepanel.html`,
	} as chrome.runtime.MessageSender;

	function installBackgroundChromeMock(
		onTabsSendMessage: (
			tabId: number,
			message: unknown,
			options?: unknown,
		) => unknown | Promise<unknown>,
	) {
		const tabsSendCalls: Array<{ tabId: number; message: unknown; options?: unknown }> = [];
		const sessionData: Record<string, unknown> = {};
		const origChrome = (globalThis as { chrome?: unknown }).chrome;

		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: EXT_ID,
				getURL: (path: string) => `chrome-extension://${EXT_ID}/${path}`,
				sendMessage: async () => undefined,
				onMessage: { addListener: () => {} },
				onInstalled: { addListener: () => {} },
				onStartup: { addListener: () => {} },
				onConnect: { addListener: () => {} },
			},
			tabs: {
				query: async () => [
					{ id: 77, active: true, url: "https://boards.greenhouse.io/acme/jobs/77" },
				],
				get: async (id: number) => ({ id, url: "https://boards.greenhouse.io/acme/jobs/77" }),
				sendMessage: async (tabId: number, message: unknown, options?: unknown) => {
					tabsSendCalls.push({ tabId, message, options });
					return await onTabsSendMessage(tabId, message, options);
				},
				onUpdated: { addListener: () => {} },
				onRemoved: { addListener: () => {} },
			},
			storage: {
				session: {
					get: async (keys: string | string[]) => {
						if (Array.isArray(keys)) {
							return Object.fromEntries(keys.map((k) => [k, sessionData[k]]));
						}
						return { [keys]: sessionData[keys] };
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(sessionData, items);
					},
				},
				onChanged: { addListener: () => {} },
			},
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			alarms: {
				create: async () => {},
				clear: async () => true,
				onAlarm: { addListener: () => {} },
			},
			permissions: {
				contains: async () => true,
				getAll: async () => ({ origins: [] }),
			},
		};

		return {
			tabsSendCalls,
			restoreChrome: () => {
				(globalThis as { chrome?: unknown }).chrome = origChrome;
			},
		};
	}

	test("ATTACH_VAULT_RESUME loads blobVault once and forwards ATTACH_GENERATED_FILE once for attached and already_same", async () => {
		const origGetProfile = localStore.getProfile;
		const origGetFilePayload = blobVault.getFilePayload;
		let nextTabResponse: Record<string, unknown> = {
			ok: true,
			status: "attached",
			fileName: "Staff_Resume.pdf",
		};
		const { tabsSendCalls, restoreChrome } = installBackgroundChromeMock(() => nextTabResponse);

		let vaultCalls = 0;
		const profile = makeBaseProfile({
			activeVariantId: "v-staff",
			variants: [
				{
					id: "v-staff",
					name: "Staff Engineer",
					fileName: "Staff_Resume.pdf",
					blobKey: "blob-staff",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});

		localStore.getProfile = async () => profile;
		blobVault.getFilePayload = async (key: string) => {
			vaultCalls += 1;
			if (key !== "blob-staff") return null;
			return {
				fileName: "Staff_Resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 staff")],
			};
		};

		activeCleanup = async () => {
			localStore.getProfile = origGetProfile;
			blobVault.getFilePayload = origGetFilePayload;
			restoreChrome();
		};

		const { handleBackgroundMessage } = await import("../../src/entrypoints/background");
		const dispatch = (msg: unknown) =>
			new Promise<Record<string, unknown>>((resolve) => {
				handleBackgroundMessage(msg, SIDEPANEL_SENDER, (res) => {
					resolve((res ?? {}) as Record<string, unknown>);
				});
			});

		// 1. attached
		const attachedRes = await dispatch({
			type: "ATTACH_VAULT_RESUME",
			tabId: 77,
			frameId: 3,
			variantId: "v-staff",
			kind: "resume",
		});
		expect(attachedRes).toEqual({
			ok: true,
			status: "attached",
			fileName: "Staff_Resume.pdf",
		});
		expect(vaultCalls).toBe(1);
		expect(tabsSendCalls).toHaveLength(1);
		expect(tabsSendCalls[0]).toEqual({
			tabId: 77,
			options: { frameId: 3 },
			message: {
				type: "ATTACH_GENERATED_FILE",
				tabId: 77,
				frameId: 3,
				targetKind: "resume",
				fileName: "Staff_Resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 staff")],
			},
		});

		// 2. already_same
		nextTabResponse = {
			ok: true,
			status: "already_same",
			fileName: "Staff_Resume.pdf",
		};
		const sameRes = await dispatch({
			type: "ATTACH_VAULT_RESUME",
			tabId: 77,
			frameId: 3,
			variantId: "v-staff",
			kind: "resume",
		});
		expect(sameRes).toEqual({
			ok: true,
			status: "already_same",
			fileName: "Staff_Resume.pdf",
		});
		expect(vaultCalls).toBe(2);
		expect(tabsSendCalls).toHaveLength(2);
	});

	test("ATTACH_VAULT_RESUME returns clear error without forwarding when vault blob or variant is missing", async () => {
		const origGetProfile = localStore.getProfile;
		const origGetFilePayload = blobVault.getFilePayload;
		const { tabsSendCalls, restoreChrome } = installBackgroundChromeMock(() => ({
			ok: true,
			status: "attached",
		}));

		let currentProfile = makeBaseProfile({
			activeVariantId: "v-missing",
			variants: [
				{
					id: "v-missing",
					name: "Missing Blob",
					fileName: "Missing.pdf",
					blobKey: "blob-missing",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});

		let vaultCalls = 0;
		localStore.getProfile = async () => currentProfile;
		blobVault.getFilePayload = async () => {
			vaultCalls += 1;
			return null;
		};

		activeCleanup = async () => {
			localStore.getProfile = origGetProfile;
			blobVault.getFilePayload = origGetFilePayload;
			restoreChrome();
		};

		const { handleAttachVaultResume } = await import("../../src/entrypoints/background");

		// Missing blob in vault
		const missingBlobRes = (await handleAttachVaultResume({
			type: "ATTACH_VAULT_RESUME",
			tabId: 77,
			frameId: 0,
			variantId: "v-missing",
			kind: "resume",
		})) as Record<string, unknown>;
		expect(missingBlobRes).toEqual({
			ok: false,
			error: "Resume PDF blob not found in local vault.",
		});
		expect(vaultCalls).toBe(1);
		expect(tabsSendCalls).toHaveLength(0);

		// Missing variant / blobKey
		currentProfile = makeBaseProfile({ variants: [] });
		const missingVariantRes = (await handleAttachVaultResume({
			type: "ATTACH_VAULT_RESUME",
			tabId: 77,
			frameId: 0,
			variantId: null,
			kind: "resume",
		})) as Record<string, unknown>;
		expect(missingVariantRes).toEqual({
			ok: false,
			error: "Active resume file not found in local vault.",
		});
		expect(vaultCalls).toBe(1);
		expect(tabsSendCalls).toHaveLength(0);
	});

	test("Side Panel Swap on Page sends one ATTACH_VAULT_RESUME without GET_RESUME_FILE or base64Chunks and handles attached, already_same, and missing blob", async () => {
		const env = setupDomGlobals(
			'<div id="root"></div>',
			"https://boards.greenhouse.io/acme/jobs/77",
		);
		const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown })
			.IS_REACT_ACT_ENVIRONMENT;
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

		const origGetProfile = localStore.getProfile;
		const origGetDictionary = localStore.getDictionary;
		const origGetHistory = localStore.getHistory;
		const origGetSettings = localStore.getSettings;
		const origGetFilePayload = blobVault.getFilePayload;

		const profile = makeBaseProfile({
			activeVariantId: "v-swap",
			variants: [
				{
					id: "v-swap",
					name: "Staff Engineer",
					fileName: "Staff_Resume.pdf",
					blobKey: "blob-swap",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});

		let blobPresent = true;
		let vaultCalls = 0;
		let nextTabResponse: Record<string, unknown> = {
			ok: true,
			status: "attached",
			fileName: "Staff_Resume.pdf",
		};

		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ theme: "dark" });
		blobVault.getFilePayload = async () => {
			vaultCalls += 1;
			if (!blobPresent) return null;
			return {
				fileName: "Staff_Resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 staff")],
			};
		};

		const sentRuntimeMessages: Array<Record<string, unknown>> = [];
		const tabsSendCalls: Array<{ tabId: number; message: unknown; options?: unknown }> = [];
		const activeUrl = "https://boards.greenhouse.io/acme/jobs/77";
		const { handleBackgroundMessage } = await import("../../src/entrypoints/background");

		(globalThis as { chrome?: unknown }).chrome = {
			tabs: {
				query: async () => [{ id: 88, active: true, url: activeUrl }],
				get: async (id: number) => ({ id, url: activeUrl }),
				sendMessage: async (tabId: number, message: unknown, options?: unknown) => {
					tabsSendCalls.push({ tabId, message, options });
					return nextTabResponse;
				},
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				onRemoved: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				session: {
					get: async () => ({}),
					set: async () => {},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				id: EXT_ID,
				getURL: (path: string) => `chrome-extension://${EXT_ID}/${path}`,
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: Record<string, unknown>) => {
					sentRuntimeMessages.push(msg);
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							tabId: 88,
							summary: {
								frameId: 0,
								url: activeUrl,
								atsPlatform: "greenhouse",
								company: "Acme",
								role: "Staff Engineer",
								jobKey: "greenhouse:acme/77",
								jobDescription: "",
								fieldCount: 2,
								requiredCount: 1,
								hasFileInput: true,
								hasDocumentFileInput: true,
								hasAttachmentChip: false,
								hasCaptcha: false,
								hasLoginWall: false,
								gateSeverity: "none",
								gateReasons: [],
								fields: [],
							},
						};
					}
					if (msg.type === "ATTACH_VAULT_RESUME") {
						return await new Promise<unknown>((resolve) => {
							handleBackgroundMessage(msg, SIDEPANEL_SENDER, resolve);
						});
					}
					return undefined;
				},
			},
		};

		const React = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		const container = env.doc.getElementById("root") as HTMLDivElement;
		const root = createRoot(container);

		activeCleanup = async () => {
			await React.act(async () => {
				root.unmount();
			});
			localStore.getProfile = origGetProfile;
			localStore.getDictionary = origGetDictionary;
			localStore.getHistory = origGetHistory;
			localStore.getSettings = origGetSettings;
			blobVault.getFilePayload = origGetFilePayload;
			(globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
			await env.cleanup();
		};

		const flush = async () => {
			for (let i = 0; i < 6; i += 1) {
				await React.act(async () => {
					await Promise.resolve();
				});
			}
		};

		await React.act(async () => {
			root.render(React.createElement(SidePanelApp));
		});
		await flush();

		const findSwapBtn = () =>
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Swap on Page",
			);

		// 1. Attached
		await React.act(async () => {
			findSwapBtn()?.click();
		});
		await flush();

		expect(sentRuntimeMessages.filter((m) => m.type === "GET_RESUME_FILE")).toHaveLength(0);
		expect(sentRuntimeMessages.filter((m) => m.type === "ATTACH_GENERATED_FILE")).toHaveLength(0);
		const swapCalls = sentRuntimeMessages.filter((m) => m.type === "ATTACH_VAULT_RESUME");
		expect(swapCalls).toHaveLength(1);
		expect(swapCalls[0]).toEqual({
			type: "ATTACH_VAULT_RESUME",
			tabId: 88,
			frameId: 0,
			variantId: "v-swap",
			kind: "resume",
		});
		expect("base64Chunks" in (swapCalls[0] ?? {})).toBe(false);
		expect(vaultCalls).toBe(1);
		expect(tabsSendCalls).toHaveLength(1);
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Attached Staff_Resume.pdf to the resume field.",
		);

		// 2. already_same
		nextTabResponse = { ok: true, status: "already_same", fileName: "Staff_Resume.pdf" };
		await React.act(async () => {
			findSwapBtn()?.click();
		});
		await flush();
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Staff_Resume.pdf is already attached to the resume field.",
		);
		expect(vaultCalls).toBe(2);
		expect(tabsSendCalls).toHaveLength(2);

		// 3. Missing vault blob
		blobPresent = false;
		await React.act(async () => {
			findSwapBtn()?.click();
		});
		await flush();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Resume PDF blob not found in local vault.",
		);
		expect(vaultCalls).toBe(3);
		expect(tabsSendCalls).toHaveLength(2);
		expect(sentRuntimeMessages.filter((m) => m.type === "GET_RESUME_FILE")).toHaveLength(0);
	});
});
