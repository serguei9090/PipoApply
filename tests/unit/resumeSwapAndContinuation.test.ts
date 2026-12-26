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
});
