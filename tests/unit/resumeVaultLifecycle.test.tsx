import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import {
	type ResumeBlobRecord,
	blobVault,
	createMemoryBlobVault,
	localStore,
} from "../../src/core/storage";
import { HistoryView } from "../../src/features/history/components/HistoryView";
import { ProfileDiffView } from "../../src/features/vault/components/ProfileDiffModal";
import { ResumeUploadDropzone } from "../../src/features/vault/components/ResumeUploadDropzone";
import { ResumeVaultView } from "../../src/features/vault/components/ResumeVaultView";
import { computeProfileDiff } from "../../src/features/vault/utils/profileDiff";
import { applyProfilePatch, importResumeFile } from "../../src/features/vault/utils/resumeImport";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function setInputValue(input: HTMLInputElement, value: string) {
	const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
	descriptor?.set?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function openResumeOverflowMenu(
	container: HTMLElement,
	variantName: string,
): Promise<HTMLButtonElement> {
	const trigger = container.querySelector(
		`button[aria-label="More options for ${variantName}"]`,
	) as HTMLButtonElement | null;
	expect(trigger).not.toBeNull();
	if (trigger?.getAttribute("aria-expanded") !== "true") {
		await act(async () => {
			trigger?.click();
		});
	}
	return trigger as HTMLButtonElement;
}

async function openCoverLetterOverflowMenu(
	container: HTMLElement,
	variantName: string,
): Promise<HTMLButtonElement> {
	const trigger = container.querySelector(
		`button[aria-label="More cover letter options for ${variantName}"]`,
	) as HTMLButtonElement | null;
	expect(trigger).not.toBeNull();
	if (trigger?.getAttribute("aria-expanded") !== "true") {
		await act(async () => {
			trigger?.click();
		});
	}
	return trigger as HTMLButtonElement;
}

describe("Resume Vault lifecycle: preview, download, inline rename, and in-place replace", () => {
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
		HTMLAnchorElement: globalThis.HTMLAnchorElement,
		Element: globalThis.Element,
		Event: globalThis.Event,
		KeyboardEvent: globalThis.KeyboardEvent,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalBlobGet = blobVault.get;
	const originalBlobPut = blobVault.put;
	const originalBlobDelete = blobVault.delete;
	const originalSetProfile = localStore.setProfile;
	const originalCreateObjectURL = URL.createObjectURL;
	const originalRevokeObjectURL = URL.revokeObjectURL;

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLAnchorElement: happyWindow.HTMLAnchorElement,
			Element: happyWindow.Element,
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		container = document.createElement("div");
		document.body.appendChild(container);
		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		blobVault.get = originalBlobGet;
		blobVault.put = originalBlobPut;
		blobVault.delete = originalBlobDelete;
		localStore.setProfile = originalSetProfile;
		URL.createObjectURL = originalCreateObjectURL;
		URL.revokeObjectURL = originalRevokeObjectURL;

		container.remove();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("overwrites blob in place with importResumeFile and preserves previous blob on parse error", async () => {
		const memVault = createMemoryBlobVault();
		const initialMd = "# Alex Rivera\nalex@example.com\n\n## Skills\nTypeScript, Go";
		const initialFile = new File([initialMd], "resume-v1.md", { type: "text/markdown" });

		const first = await importResumeFile(initialFile, {
			vault: memVault,
			existingVariantId: "var-fixed-1",
			existingBlobKey: "resume:var-fixed-1",
			existingCreatedAt: "2026-01-01T00:00:00.000Z",
		});

		expect(first.variant.id).toBe("var-fixed-1");
		expect(first.variant.blobKey).toBe("resume:var-fixed-1");
		expect(first.variant.createdAt).toBe("2026-01-01T00:00:00.000Z");

		// Invalid DOCX should fail parsing before calling vault.put
		const corruptDocx = new File([new Uint8Array([1, 2, 3, 4])], "broken.docx", {
			type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		});
		await expect(
			importResumeFile(corruptDocx, {
				vault: memVault,
				existingVariantId: "var-fixed-1",
				existingBlobKey: "resume:var-fixed-1",
				existingCreatedAt: "2026-01-01T00:00:00.000Z",
			}),
		).rejects.toThrow();

		const untouchedBlob = await memVault.get("resume:var-fixed-1");
		expect(untouchedBlob?.fileName).toBe("resume-v1.md");
		expect(new TextDecoder().decode(untouchedBlob?.data)).toContain("TypeScript, Go");

		// Valid replacement overwrites the same key while keeping id and createdAt
		const updatedMd = "# Alex Rivera\nalex@example.com\n\n## Skills\nRust, Kubernetes";
		const updatedFile = new File([updatedMd], "resume-v2.md", { type: "text/markdown" });
		const second = await importResumeFile(updatedFile, {
			vault: memVault,
			existingVariantId: "var-fixed-1",
			existingBlobKey: "resume:var-fixed-1",
			existingCreatedAt: "2026-01-01T00:00:00.000Z",
		});

		expect(second.variant.id).toBe("var-fixed-1");
		expect(second.variant.blobKey).toBe("resume:var-fixed-1");
		expect(second.variant.createdAt).toBe("2026-01-01T00:00:00.000Z");
		expect(second.variant.fileName).toBe("resume-v2.md");
		expect(second.variant.skills).toContain("Rust");

		const replacedBlob = await memVault.get("resume:var-fixed-1");
		expect(replacedBlob?.fileName).toBe("resume-v2.md");
		expect(new TextDecoder().decode(replacedBlob?.data)).toContain("Rust, Kubernetes");
	});

	it("validates inline rename, supports Escape/Cancel, and persists trimmed names on Enter", async () => {
		const savedProfiles: CandidateProfile[] = [];
		localStore.setProfile = async (next) => {
			savedProfiles.push(next);
		};

		let currentProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Backend Resume",
					fileName: "backend.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: 1024,
					blobKey: "resume:var-1",
					summary: "",
					skills: ["Go"],
					rawText: "Backend engineer",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		const settings = ExtensionSettingsSchema.parse({});
		root = createRootFn(container);

		const renderView = async () => {
			await act(async () => {
				root?.render(
					<ResumeVaultView
						profile={currentProfile}
						settings={settings}
						onProfileChange={(next) => {
							currentProfile = next;
						}}
					/>,
				);
			});
		};

		await renderView();

		// Enter rename mode via overflow menu
		await openResumeOverflowMenu(container, "Backend Resume");
		const renameBtn = container.querySelector(
			'button[aria-label="Rename Backend Resume"]',
		) as HTMLButtonElement | null;
		expect(renameBtn).not.toBeNull();
		await act(async () => {
			renameBtn?.click();
		});

		const renameInput = container.querySelector(
			'input[aria-label="Rename resume"]',
		) as HTMLInputElement | null;
		expect(renameInput).not.toBeNull();
		expect(renameInput?.value).toBe("Backend Resume");

		// Blank name should be rejected
		await act(async () => {
			if (renameInput) setInputValue(renameInput, "   ");
		});
		const saveBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Save",
		);
		expect(saveBtn).toBeDefined();
		await act(async () => {
			saveBtn?.click();
		});
		expect(container.textContent).toContain("Resume name cannot be empty.");
		expect(savedProfiles).toHaveLength(0);

		// Escape cancels edit mode
		await act(async () => {
			renameInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(container.querySelector('input[aria-label="Rename resume"]')).toBeNull();

		// Rename again and commit with Enter
		await openResumeOverflowMenu(container, "Backend Resume");
		const renameBtn2 = container.querySelector(
			'button[aria-label="Rename Backend Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			renameBtn2?.click();
		});
		const renameInput2 = container.querySelector(
			'input[aria-label="Rename resume"]',
		) as HTMLInputElement | null;
		await act(async () => {
			if (renameInput2) setInputValue(renameInput2, "  Staff Backend Resume  ");
		});
		await act(async () => {
			renameInput2?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		await flushMicrotasks();

		expect(savedProfiles).toHaveLength(1);
		expect(currentProfile.variants[0]?.name).toBe("Staff Backend Resume");
		expect(currentProfile.variants[0]?.id).toBe("var-1");
		expect(currentProfile.variants[0]?.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
	});

	it("downloads stored blobs and revokes PDF preview object URLs on close and unmount", async () => {
		const pdfBytes = new TextEncoder().encode("%PDF-1.4 fake");
		const record: ResumeBlobRecord = {
			key: "resume:var-pdf",
			fileName: "staff.pdf",
			mimeType: "application/pdf",
			sizeBytes: pdfBytes.byteLength,
			data: pdfBytes.buffer,
			updatedAt: "2026-01-02T00:00:00.000Z",
		};
		blobVault.get = async (key) => (key === "resume:var-pdf" ? record : null);

		let urlCounter = 0;
		const createdUrls: string[] = [];
		const revokedUrls: string[] = [];
		URL.createObjectURL = () => {
			const url = `blob:mock-${++urlCounter}`;
			createdUrls.push(url);
			return url;
		};
		URL.revokeObjectURL = (url: string) => {
			revokedUrls.push(url);
		};

		const clickedDownloads: Array<{ href: string; download: string }> = [];
		const origAnchorClick = window.HTMLAnchorElement.prototype.click;
		window.HTMLAnchorElement.prototype.click = function clickSpy(this: HTMLAnchorElement) {
			clickedDownloads.push({ href: this.href, download: this.download });
		};

		const deferredRevokes: Array<{ fn: () => void; delay: number }> = [];
		const origSetTimeout = globalThis.setTimeout;
		globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
			if (typeof fn === "function" && typeof delay === "number" && delay >= 1000) {
				deferredRevokes.push({ fn: () => fn(...args), delay });
				return 0 as unknown as ReturnType<typeof setTimeout>;
			}
			return origSetTimeout(fn, delay, ...args);
		}) as typeof setTimeout;

		try {
			const profile = CandidateProfileSchema.parse({
				activeVariantId: "var-pdf",
				variants: [
					{
						id: "var-pdf",
						name: "Staff Engineer PDF",
						fileName: "staff.pdf",
						mimeType: "application/pdf",
						fileSizeBytes: pdfBytes.byteLength,
						blobKey: "resume:var-pdf",
						summary: "",
						skills: [],
						rawText: "Fallback extracted text",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
			});

			root = createRootFn(container);
			await act(async () => {
				root?.render(<ResumeVaultView profile={profile} onProfileChange={() => {}} />);
			});

			// 1. Download menu item triggers download and defers revoking object URL
			await openResumeOverflowMenu(container, "Staff Engineer PDF");
			const downloadBtn = container.querySelector(
				'button[aria-label="Download Staff Engineer PDF"]',
			) as HTMLButtonElement | null;
			expect(downloadBtn).not.toBeNull();
			await act(async () => {
				downloadBtn?.click();
			});
			await flushMicrotasks();

			expect(clickedDownloads).toEqual([{ href: "blob:mock-1", download: "staff.pdf" }]);
			expect(revokedUrls).not.toContain("blob:mock-1");
			expect(deferredRevokes).toHaveLength(1);
			expect(deferredRevokes[0]?.delay).toBeGreaterThanOrEqual(1000);
			deferredRevokes[0]?.fn();
			expect(revokedUrls).toContain("blob:mock-1");

			// 2. Click-to-preview on variant name opens PDF iframe modal
			const titlePreviewBtn = Array.from(container.querySelectorAll("h2 button")).find((b) =>
				b.textContent?.includes("Staff Engineer PDF"),
			) as HTMLButtonElement | undefined;
			expect(titlePreviewBtn).toBeDefined();
			await act(async () => {
				titlePreviewBtn?.click();
			});
			await flushMicrotasks();

			const iframe = container.querySelector("iframe");
			expect(iframe).not.toBeNull();
			expect(iframe?.getAttribute("src")).toBe("blob:mock-2");

			// Closing modal revokes preview URL
			const closeBtn = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Close",
			);
			expect(closeBtn).toBeDefined();
			await act(async () => {
				closeBtn?.click();
			});
			expect(revokedUrls).toContain("blob:mock-2");

			// 3. Open preview again and unmount -> cleanup effect revokes URL
			const previewBtn = container.querySelector(
				'button[aria-label="Preview Staff Engineer PDF"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				previewBtn?.click();
			});
			await flushMicrotasks();
			expect(createdUrls).toContain("blob:mock-3");

			await act(async () => {
				root?.unmount();
			});
			root = null;
			expect(revokedUrls).toContain("blob:mock-3");
		} finally {
			globalThis.setTimeout = origSetTimeout;
			window.HTMLAnchorElement.prototype.click = origAnchorClick;
		}
	});

	it("previews Markdown text directly and falls back to rawText with error toast when PDF blob is missing", async () => {
		blobVault.get = async () => null;

		const profile = CandidateProfileSchema.parse({
			activeVariantId: "var-md",
			variants: [
				{
					id: "var-md",
					name: "Markdown Resume",
					fileName: "resume.md",
					mimeType: "text/markdown",
					fileSizeBytes: 120,
					blobKey: "resume:var-md",
					summary: "",
					skills: [],
					rawText: "# Jane Doe\nStaff Platform Engineer",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-missing",
					name: "Missing PDF",
					fileName: "missing.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: 512,
					blobKey: "resume:var-missing",
					summary: "",
					skills: [],
					rawText: "Extracted fallback PDF content",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ResumeVaultView profile={profile} onProfileChange={() => {}} />);
		});

		// Markdown preview renders rawText in <pre>
		const mdPreviewBtn = container.querySelector(
			'button[aria-label="Preview Markdown Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			mdPreviewBtn?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector("iframe")).toBeNull();
		expect(container.querySelector("pre")?.textContent).toContain("Staff Platform Engineer");

		// Close preview
		const closeBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Close",
		);
		await act(async () => {
			closeBtn?.click();
		});

		// Missing PDF blob shows error toast and falls back to rawText
		const pdfPreviewBtn = container.querySelector(
			'button[aria-label="Preview Missing PDF"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			pdfPreviewBtn?.click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain("Saved file could not be found on this device");
		expect(container.querySelector("pre")?.textContent).toContain("Extracted fallback PDF content");
	});

	it("replaces file in place after confirmation while preserving variant ID, cover letter, and HistoryView badge", async () => {
		const memVault = createMemoryBlobVault();
		blobVault.get = memVault.get.bind(memVault);
		blobVault.put = memVault.put.bind(memVault);
		blobVault.delete = memVault.delete.bind(memVault);

		await memVault.put("resume:var-keep", new TextEncoder().encode("# Old Resume"), {
			fileName: "old.md",
			mimeType: "text/markdown",
		});

		let currentProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-keep",
			variants: [
				{
					id: "var-keep",
					name: "Staff Backend",
					fileName: "old.md",
					mimeType: "text/markdown",
					fileSizeBytes: 12,
					blobKey: "resume:var-keep",
					coverLetterBlobKey: "cover-var-keep",
					coverLetterFileName: "my-cover.pdf",
					coverLetterMimeType: "application/pdf",
					coverLetterSizeBytes: 512,
					summary: "Old summary",
					skills: ["Go"],
					rawText: "# Old Resume",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		localStore.setProfile = async (next) => {
			currentProfile = next;
		};

		root = createRootFn(container);
		const renderVault = async () => {
			await act(async () => {
				root?.render(
					<ResumeVaultView
						profile={currentProfile}
						onProfileChange={(next) => {
							currentProfile = next;
						}}
					/>,
				);
			});
		};

		await renderVault();

		// Trigger file selection on the hidden replace input
		const replaceInput = container.querySelector(
			'input[aria-label="Replace file input for Staff Backend"]',
		) as HTMLInputElement | null;
		expect(replaceInput).not.toBeNull();

		const newMd = "# Alex Rivera\nalex@example.com\n\n## Skills\nRust, Distributed Systems";
		const replacementFile = new File([newMd], "staff-backend-v2.md", {
			type: "text/markdown",
		});

		await act(async () => {
			if (replaceInput) {
				Object.defineProperty(replaceInput, "files", {
					value: [replacementFile],
					configurable: true,
				});
				replaceInput.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});

		// Confirmation dialog must appear before replacing
		expect(container.textContent).toContain("Replace Resume File");
		expect(container.textContent).toContain("staff-backend-v2.md");

		const dialog = container.querySelector("dialog");
		expect(dialog).not.toBeNull();
		const confirmBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Replace File",
		);
		expect(confirmBtn).toBeDefined();
		await act(async () => {
			confirmBtn?.click();
		});
		await flushMicrotasks();

		// Variant ID, name, activeVariantId, createdAt, and cover letter are preserved
		expect(currentProfile.variants).toHaveLength(1);
		expect(currentProfile.activeVariantId).toBe("var-keep");
		const updated = currentProfile.variants[0];
		expect(updated?.id).toBe("var-keep");
		expect(updated?.name).toBe("Staff Backend");
		expect(updated?.fileName).toBe("staff-backend-v2.md");
		expect(updated?.blobKey).toBe("resume:var-keep");
		expect(updated?.createdAt).toBe("2026-01-01T00:00:00.000Z");
		expect(updated?.coverLetterBlobKey).toBe("cover-var-keep");
		expect(updated?.coverLetterFileName).toBe("my-cover.pdf");
		expect(updated?.coverLetterSizeBytes).toBe(512);
		expect(updated?.skills).toContain("Rust");

		// Stored blob was overwritten in place
		const stored = await memVault.get("resume:var-keep");
		expect(stored?.fileName).toBe("staff-backend-v2.md");

		// HistoryView still resolves the linked resume badge for var-keep
		const history = HistoryStoreSchema.parse({
			entries: [
				{
					id: "app-1",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/123",
					company: "Acme Corp",
					role: "Staff Engineer",
					atsPlatform: "greenhouse",
					status: "submitted",
					resumeVariantId: "var-keep",
					createdAt: "2026-02-01T00:00:00.000Z",
					updatedAt: "2026-02-01T00:00:00.000Z",
				},
			],
		});

		await act(async () => {
			root?.render(
				<HistoryView
					history={history}
					variants={currentProfile.variants}
					onHistoryChange={() => {}}
				/>,
			);
		});

		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).toContain("Staff Backend");
		expect(container.textContent).not.toContain("Saved resume (removed)");
	});

	it("drops stale async PDF preview results when another preview opens or the modal closes mid-load", async () => {
		const pdfBytesA = new TextEncoder().encode("%PDF-1.4 A");
		const pdfBytesB = new TextEncoder().encode("%PDF-1.4 B");
		const resolvers: Record<string, (record: ResumeBlobRecord | null) => void> = {};

		blobVault.get = (key) =>
			new Promise<ResumeBlobRecord | null>((resolve) => {
				resolvers[key] = resolve;
			});

		let urlCounter = 0;
		const createdUrls: string[] = [];
		const revokedUrls: string[] = [];
		URL.createObjectURL = () => {
			const url = `blob:race-${++urlCounter}`;
			createdUrls.push(url);
			return url;
		};
		URL.revokeObjectURL = (url: string) => {
			revokedUrls.push(url);
		};

		const profile = CandidateProfileSchema.parse({
			activeVariantId: "var-a",
			variants: [
				{
					id: "var-a",
					name: "Slow PDF A",
					fileName: "a.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: pdfBytesA.byteLength,
					blobKey: "resume:var-a",
					summary: "",
					skills: [],
					rawText: "A text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-b",
					name: "Fast PDF B",
					fileName: "b.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: pdfBytesB.byteLength,
					blobKey: "resume:var-b",
					summary: "",
					skills: [],
					rawText: "B text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ResumeVaultView profile={profile} onProfileChange={() => {}} />);
		});

		const previewA = container.querySelector(
			'button[aria-label="Preview Slow PDF A"]',
		) as HTMLButtonElement | null;
		const previewB = container.querySelector(
			'button[aria-label="Preview Fast PDF B"]',
		) as HTMLButtonElement | null;

		// Click A (slow), then click B (fast)
		await act(async () => {
			previewA?.click();
			previewB?.click();
		});

		// Resolve B first -> opens modal with blob:race-1
		await act(async () => {
			resolvers["resume:var-b"]?.({
				key: "resume:var-b",
				fileName: "b.pdf",
				mimeType: "application/pdf",
				sizeBytes: pdfBytesB.byteLength,
				data: pdfBytesB.buffer,
				updatedAt: "2026-01-02T00:00:00.000Z",
			});
		});
		await flushMicrotasks();

		expect(container.querySelector("iframe")?.getAttribute("src")).toBe("blob:race-1");
		expect(container.textContent).toContain("Preview: Fast PDF B");

		// Now resolve stale A -> must NOT create a new object URL or overwrite B
		await act(async () => {
			resolvers["resume:var-a"]?.({
				key: "resume:var-a",
				fileName: "a.pdf",
				mimeType: "application/pdf",
				sizeBytes: pdfBytesA.byteLength,
				data: pdfBytesA.buffer,
				updatedAt: "2026-01-02T00:00:00.000Z",
			});
		});
		await flushMicrotasks();

		expect(createdUrls).toEqual(["blob:race-1"]);
		expect(container.querySelector("iframe")?.getAttribute("src")).toBe("blob:race-1");
		expect(container.textContent).toContain("Preview: Fast PDF B");

		// Start another slow preview for A, then close the open modal before A resolves
		await act(async () => {
			previewA?.click();
		});
		const closeBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Close",
		);
		expect(closeBtn).toBeDefined();
		await act(async () => {
			closeBtn?.click();
		});

		// Resolve A after close -> modal must stay closed and no new object URL created
		await act(async () => {
			resolvers["resume:var-a"]?.({
				key: "resume:var-a",
				fileName: "a.pdf",
				mimeType: "application/pdf",
				sizeBytes: pdfBytesA.byteLength,
				data: pdfBytesA.buffer,
				updatedAt: "2026-01-02T00:00:00.000Z",
			});
		});
		await flushMicrotasks();

		expect(createdUrls).toEqual(["blob:race-1"]);
		expect(revokedUrls).toEqual(["blob:race-1"]);
		expect(container.querySelector("iframe")).toBeNull();
	});

	it("manages inline rename focus, allows text-only title preview, and disambiguates Replace labels", async () => {
		localStore.setProfile = async () => {};

		const profile = CandidateProfileSchema.parse({
			activeVariantId: "var-text",
			variants: [
				{
					id: "var-text",
					name: "Text Only Resume",
					fileName: "",
					mimeType: "text/plain",
					fileSizeBytes: 0,
					blobKey: null,
					coverLetterBlobKey: "cover-var-text",
					coverLetterFileName: "cover.pdf",
					coverLetterMimeType: "application/pdf",
					coverLetterSizeBytes: 256,
					summary: "",
					skills: [],
					rawText: "Plain text resume body",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ResumeVaultView profile={profile} onProfileChange={() => {}} />);
		});

		// Initial mount must not steal focus to the More trigger button
		const moreBtnInitial = container.querySelector(
			'button[aria-label="More options for Text Only Resume"]',
		) as HTMLButtonElement | null;
		expect(moreBtnInitial).not.toBeNull();
		expect(document.activeElement).not.toBe(moreBtnInitial);

		// Distinct Replace File and Replace Cover Letter labels and aria-labels inside their menus
		await openResumeOverflowMenu(container, "Text Only Resume");
		const replaceFileBtn = container.querySelector(
			'button[aria-label="Replace file for Text Only Resume"]',
		) as HTMLButtonElement | null;
		expect(replaceFileBtn?.textContent?.trim()).toBe("Replace File");
		await act(async () => {
			moreBtnInitial?.click();
		});

		await openCoverLetterOverflowMenu(container, "Text Only Resume");
		const replaceCoverBtn = container.querySelector(
			'button[aria-label="Replace cover letter for Text Only Resume"]',
		) as HTMLButtonElement | null;
		expect(replaceCoverBtn?.textContent?.trim()).toBe("Replace Cover Letter");
		const coverMoreBtn = container.querySelector(
			'button[aria-label="More cover letter options for Text Only Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			coverMoreBtn?.click();
		});

		// Text-only variant (blobKey: null, rawText non-empty) has clickable h2 title button (no skipped h3)
		expect(container.querySelector("h3")).toBeNull();
		const titleBtn = container.querySelector("h2 button") as HTMLButtonElement | null;
		expect(titleBtn).not.toBeNull();
		expect(titleBtn?.textContent?.trim()).toBe("Text Only Resume");
		await act(async () => {
			titleBtn?.click();
		});
		const previewPre = container.querySelector("pre");
		expect(previewPre?.textContent).toContain("Plain text resume body");
		expect(previewPre?.getAttribute("tabindex")).toBe("0");
		expect(previewPre?.getAttribute("role")).toBe("region");
		expect(previewPre?.getAttribute("aria-label")).toContain("Text Only Resume");
		expect(previewPre?.className).toContain("focus-visible:outline-2");
		const closeBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Close",
		);
		await act(async () => {
			closeBtn?.click();
		});

		// Clicking Rename from the overflow menu focuses the input; empty submit links error via aria-invalid & aria-describedby; Escape restores focus to the More trigger
		await openResumeOverflowMenu(container, "Text Only Resume");
		const renameMenuItem = container.querySelector(
			'button[aria-label="Rename Text Only Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			renameMenuItem?.click();
		});
		const renameInput = container.querySelector(
			'input[aria-label="Rename resume"]',
		) as HTMLInputElement | null;
		expect(renameInput).not.toBeNull();
		expect(document.activeElement).toBe(renameInput);
		expect(renameInput?.getAttribute("aria-invalid")).toBeNull();
		expect(renameInput?.getAttribute("aria-describedby")).toBeNull();

		await act(async () => {
			if (renameInput) setInputValue(renameInput, "   ");
		});
		await act(async () => {
			renameInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		const renameAlert = container.querySelector('p[role="alert"]');
		expect(renameAlert?.textContent).toContain("Resume name cannot be empty.");
		expect(renameAlert?.id).toBeTruthy();
		expect(renameInput?.getAttribute("aria-invalid")).toBe("true");
		expect(renameInput?.getAttribute("aria-describedby")).toBe(renameAlert?.id);

		await act(async () => {
			if (renameInput) setInputValue(renameInput, "Valid Name");
		});
		expect(renameInput?.getAttribute("aria-invalid")).toBeNull();
		expect(renameInput?.getAttribute("aria-describedby")).toBeNull();

		await act(async () => {
			renameInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		const moreBtnAfterCancel = container.querySelector(
			'button[aria-label="More options for Text Only Resume"]',
		) as HTMLButtonElement | null;
		expect(document.activeElement).toBe(moreBtnAfterCancel);

		// Clicking Rename again and committing via Enter restores focus to the More trigger
		await openResumeOverflowMenu(container, "Text Only Resume");
		const renameMenuItem2 = container.querySelector(
			'button[aria-label="Rename Text Only Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			renameMenuItem2?.click();
		});
		const renameInput2 = container.querySelector(
			'input[aria-label="Rename resume"]',
		) as HTMLInputElement | null;
		expect(document.activeElement).toBe(renameInput2);
		await act(async () => {
			renameInput2?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		const moreBtnAfterSave = container.querySelector(
			'button[aria-label="More options for Text Only Resume"]',
		) as HTMLButtonElement | null;
		expect(document.activeElement).toBe(moreBtnAfterSave);
	});

	it("exposes variant-specific aria-labels on Set Active and Attach Cover Letter and uses h2 for non-previewable cards", async () => {
		localStore.setProfile = async () => {};

		const profile = CandidateProfileSchema.parse({
			activeVariantId: "var-active",
			variants: [
				{
					id: "var-active",
					name: "Primary Resume",
					fileName: "primary.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: 128,
					blobKey: "resume:var-active",
					summary: "",
					skills: [],
					rawText: "Primary resume text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-inactive",
					name: "Frontend Resume",
					fileName: "",
					mimeType: "text/plain",
					fileSizeBytes: 0,
					blobKey: null,
					summary: "",
					skills: [],
					rawText: "",
					createdAt: "2026-01-02T00:00:00.000Z",
					updatedAt: "2026-01-02T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ResumeVaultView profile={profile} onProfileChange={() => {}} />);
		});

		expect(container.querySelector("h3")).toBeNull();
		const headings = Array.from(container.querySelectorAll("h2")).map((h) => h.textContent?.trim());
		expect(headings).toEqual(["Primary Resume", "Frontend Resume"]);

		const setActiveBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Set Active for Frontend Resume"]',
		);
		expect(setActiveBtn).not.toBeNull();
		expect(setActiveBtn?.textContent?.trim()).toBe("Set Active");

		const attachCoverBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Attach cover letter for Frontend Resume"]',
		);
		expect(attachCoverBtn).not.toBeNull();
		expect(attachCoverBtn?.textContent?.trim()).toBe("+ Attach Cover Letter");
	});

	it("shows danger toasts on storage failures for rename, set active, remove cover letter, delete, and apply diff", async () => {
		const initialProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Existing",
				lastName: "User",
				email: "existing@example.com",
			},
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Primary Resume",
					fileName: "primary.md",
					mimeType: "text/markdown",
					fileSizeBytes: 64,
					blobKey: "resume:var-1",
					coverLetterBlobKey: "cover-var-1",
					coverLetterFileName: "cover.pdf",
					coverLetterMimeType: "application/pdf",
					coverLetterSizeBytes: 128,
					summary: "",
					skills: [],
					rawText: "Primary text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-2",
					name: "Secondary Resume",
					fileName: "secondary.md",
					mimeType: "text/markdown",
					fileSizeBytes: 64,
					blobKey: "resume:var-2",
					summary: "",
					skills: [],
					rawText: "Secondary text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ResumeVaultView profile={initialProfile} onProfileChange={() => {}} />);
		});

		// 1. Rename storage failure
		localStore.setProfile = async () => {
			throw new Error("Rename storage failure");
		};
		await openResumeOverflowMenu(container, "Primary Resume");
		const renameBtn = container.querySelector(
			'button[aria-label="Rename Primary Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			renameBtn?.click();
		});
		const renameInput = container.querySelector(
			'input[aria-label="Rename resume"]',
		) as HTMLInputElement | null;
		await act(async () => {
			if (renameInput) setInputValue(renameInput, "Renamed Resume");
		});
		await act(async () => {
			renameInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Rename storage failure",
		);

		// 2. Set active storage failure
		localStore.setProfile = async () => {
			throw new Error("Set active storage failure");
		};
		const setActiveBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Set Active",
		);
		await act(async () => {
			setActiveBtn?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Set active storage failure",
		);

		// 3. Remove cover letter storage failure closes confirmation dialog and shows danger toast
		blobVault.delete = async () => {
			throw new Error("Cover letter delete failure");
		};
		await openCoverLetterOverflowMenu(container, "Primary Resume");
		const removeCoverBtn = container.querySelector(
			'button[aria-label="Remove cover letter from Primary Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			removeCoverBtn?.click();
		});
		const removeCoverDialog = container.querySelector("dialog");
		expect(removeCoverDialog).not.toBeNull();
		expect(removeCoverDialog?.textContent).toContain("cover.pdf");
		expect(removeCoverDialog?.textContent).toContain("Primary Resume");
		const confirmRemoveCoverBtn = Array.from(
			removeCoverDialog?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Remove");
		expect(confirmRemoveCoverBtn).toBeDefined();
		await act(async () => {
			confirmRemoveCoverBtn?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector("dialog")).toBeNull();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Cover letter delete failure",
		);

		// 4. Delete variant storage failure closes confirmation dialog and shows danger toast
		blobVault.delete = async () => {
			throw new Error("Delete variant failure");
		};
		await openResumeOverflowMenu(container, "Primary Resume");
		const deleteBtn = container.querySelector(
			'button[aria-label="Delete Primary Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			deleteBtn?.click();
		});
		const deleteDialog = container.querySelector("dialog");
		expect(deleteDialog).not.toBeNull();
		const confirmDeleteBtn = Array.from(deleteDialog?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Delete",
		);
		await act(async () => {
			confirmDeleteBtn?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector("dialog")).toBeNull();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Delete variant failure",
		);

		// 5. Apply profile diff failure shows danger toast and keeps diff review open for retry
		const memVault = createMemoryBlobVault();
		blobVault.put = memVault.put.bind(memVault);
		let setProfileCalls = 0;
		localStore.setProfile = async () => {
			setProfileCalls += 1;
			if (setProfileCalls >= 2) {
				throw new Error("Diff apply storage failure");
			}
		};

		const uploadInput = container.querySelector(
			'input[type="file"][aria-label="Upload resume file"]',
		) as HTMLInputElement | null;
		expect(uploadInput).not.toBeNull();
		const diffMd = "# New Person\nnew.person@example.com\n\n## Skills\nTypeScript";
		const uploadFile = new File([diffMd], "new-resume.md", { type: "text/markdown" });
		await act(async () => {
			if (uploadInput) {
				Object.defineProperty(uploadInput, "files", {
					value: [uploadFile],
					configurable: true,
				});
				uploadInput.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		await flushMicrotasks();

		const reviewBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Yes, Review Differences",
		);
		expect(reviewBtn).toBeDefined();
		await act(async () => {
			reviewBtn?.click();
		});

		const applyBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Apply"),
		);
		expect(applyBtn).toBeDefined();
		await act(async () => {
			applyBtn?.click();
		});
		await flushMicrotasks();

		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Diff apply storage failure",
		);
		// Diff review view remains open so user can retry
		expect(
			Array.from(container.querySelectorAll("button")).some((b) =>
				b.textContent?.includes("Apply"),
			),
		).toBe(true);
	});

	it("applyProfilePatch ignores whitespace-only personal fields and respects overwriteEmptyOnly without mutating input", () => {
		const baseProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Existing",
				lastName: "   ",
				email: "existing@example.com",
				phone: "",
			},
			experience: [
				{
					id: "exp-1",
					company: "Acme",
					title: "Engineer",
					startDate: "2022",
					endDate: "Present",
					location: "Remote",
					bullets: [],
				},
			],
			education: [],
		});

		const patch = {
			personal: {
				firstName: "Incoming",
				lastName: "Rivera",
				email: "   ",
				phone: "\t\n  ",
				city: "Seattle",
			},
			experience: [
				{
					id: "exp-2",
					company: "NewCo",
					title: "Staff Engineer",
					startDate: "2024",
					endDate: "Present",
					current: true,
					location: "Seattle",
					summary: "",
					bullets: [],
				},
			],
			education: [
				{
					id: "edu-1",
					school: "UW",
					degree: "BS",
					fieldOfStudy: "CS",
					startDate: "2016",
					endDate: "2020",
					gpa: "",
				},
			],
		};

		const emptyOnlyResult = applyProfilePatch(baseProfile, patch);
		expect(emptyOnlyResult.personal.firstName).toBe("Existing");
		expect(emptyOnlyResult.personal.lastName).toBe("Rivera");
		expect(emptyOnlyResult.personal.email).toBe("existing@example.com");
		expect(emptyOnlyResult.personal.phone).toBe("");
		expect(emptyOnlyResult.personal.city).toBe("Seattle");
		expect(emptyOnlyResult.experience).toHaveLength(1);
		expect(emptyOnlyResult.experience[0]?.company).toBe("Acme");
		expect(emptyOnlyResult.education).toHaveLength(1);
		expect(emptyOnlyResult.education[0]?.school).toBe("UW");
		// Original profile is not mutated
		expect(baseProfile.personal.city).toBe("");
		expect(baseProfile.education).toHaveLength(0);

		const overwriteResult = applyProfilePatch(baseProfile, patch, { overwriteEmptyOnly: false });
		expect(overwriteResult.personal.firstName).toBe("Incoming");
		expect(overwriteResult.personal.email).toBe("existing@example.com");
		expect(overwriteResult.personal.phone).toBe("");
		expect(overwriteResult.experience[0]?.company).toBe("NewCo");
	});

	it("auto-merges empty profiles on both add and replace flows and ignores whitespace-only personal fields", async () => {
		const memVault = createMemoryBlobVault();
		blobVault.get = memVault.get.bind(memVault);
		blobVault.put = memVault.put.bind(memVault);
		blobVault.delete = memVault.delete.bind(memVault);

		let currentProfile = CandidateProfileSchema.parse({});
		localStore.setProfile = async (next) => {
			currentProfile = next;
		};

		root = createRootFn(container);
		const renderVault = async (settings = ExtensionSettingsSchema.parse({})) => {
			await act(async () => {
				root?.render(
					<ResumeVaultView
						profile={currentProfile}
						settings={settings}
						onProfileChange={(next) => {
							currentProfile = next;
						}}
					/>,
				);
			});
		};

		await renderVault();

		// 1. Add flow on empty profile auto-merges personal, experience, and education
		const uploadInput = container.querySelector(
			'input[type="file"][aria-label="Upload resume file"]',
		) as HTMLInputElement | null;
		expect(uploadInput).not.toBeNull();
		const addMd = [
			"# Jordan Lee",
			"jordan@example.com | (555) 123-4567",
			"",
			"## Experience",
			"### Senior Engineer — Orbit Labs (2021 - Present)",
			"- Built local-first tools",
			"",
			"## Education",
			"### State University — BS Computer Science (2017 - 2021)",
		].join("\n");
		const addFile = new File([addMd], "jordan-resume.md", { type: "text/markdown" });
		await act(async () => {
			if (uploadInput) {
				Object.defineProperty(uploadInput, "files", { value: [addFile], configurable: true });
				uploadInput.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		await flushMicrotasks();

		expect(currentProfile.variants).toHaveLength(1);
		expect(currentProfile.personal.fullName).toBe("Jordan Lee");
		expect(currentProfile.personal.email).toBe("jordan@example.com");
		expect(currentProfile.experience.length).toBeGreaterThan(0);
		expect(currentProfile.education.length).toBeGreaterThan(0);
		expect(container.textContent).toContain('Added "jordan-resume" to Resume Vault.');

		// 2. Replace flow on empty profile auto-merges and ignores whitespace-only AI personal fields
		currentProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-empty-replace",
			variants: [
				{
					id: "var-empty-replace",
					name: "General Resume",
					fileName: "old.md",
					mimeType: "text/markdown",
					fileSizeBytes: 10,
					blobKey: "resume:var-empty-replace",
					summary: "",
					skills: [],
					rawText: "# Old",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		const aiSettings = ExtensionSettingsSchema.parse({ aiProvider: "gemini" });
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async () => ({
					ok: true,
					data: {
						summary: "Enhanced summary",
						skills: ["TypeScript"],
						personal: {
							firstName: "   ",
							phone: "\t ",
							city: "Austin",
						},
						experience: [],
						education: [],
					},
				}),
			},
		};
		await renderVault(aiSettings);

		const aiCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
		expect(aiCheckbox).not.toBeNull();
		await act(async () => {
			aiCheckbox?.click();
		});

		const replaceInput = container.querySelector(
			'input[aria-label="Replace file input for General Resume"]',
		) as HTMLInputElement | null;
		expect(replaceInput).not.toBeNull();
		const replaceMd = "# Taylor Kim\ntaylor@example.com\n\n## Skills\nTypeScript";
		const replaceFile = new File([replaceMd], "taylor-v2.md", { type: "text/markdown" });
		await act(async () => {
			if (replaceInput) {
				Object.defineProperty(replaceInput, "files", { value: [replaceFile], configurable: true });
				replaceInput.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		const confirmBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((b) => b.textContent?.trim() === "Replace File");
		expect(confirmBtn).toBeDefined();
		await act(async () => {
			confirmBtn?.click();
		});
		await flushMicrotasks();

		expect(currentProfile.personal.fullName).toBe("Taylor Kim");
		expect(currentProfile.personal.firstName).toBe("");
		expect(currentProfile.personal.lastName).toBe("Kim");
		expect(currentProfile.personal.email).toBe("taylor@example.com");
		expect(currentProfile.personal.phone).toBe("");
		expect(currentProfile.personal.city).toBe("Austin");
		expect(container.textContent).toContain('Replaced file for "General Resume".');
	});

	it("prompts populated-profile diff for added and updated actions, respects mergeIntoProfile disabled, prioritizes aiWarning, and shows error fallback toasts", async () => {
		const memVault = createMemoryBlobVault();
		blobVault.get = memVault.get.bind(memVault);
		blobVault.put = memVault.put.bind(memVault);
		blobVault.delete = memVault.delete.bind(memVault);

		const populatedBase = () =>
			CandidateProfileSchema.parse({
				personal: {
					fullName: "Existing User",
					firstName: "Existing",
					lastName: "User",
					email: "existing@example.com",
				},
				activeVariantId: "var-1",
				variants: [
					{
						id: "var-1",
						name: "Core Resume",
						fileName: "core.md",
						mimeType: "text/markdown",
						fileSizeBytes: 32,
						blobKey: "resume:var-1",
						summary: "",
						skills: ["TypeScript"],
						rawText: "# Existing User\nexisting@example.com",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
			});

		let currentProfile = populatedBase();
		localStore.setProfile = async (next) => {
			currentProfile = next;
		};

		const aiSettings = ExtensionSettingsSchema.parse({ aiProvider: "gemini" });
		root = createRootFn(container);
		const renderVault = async (settings = aiSettings) => {
			await act(async () => {
				root?.render(
					<ResumeVaultView
						profile={currentProfile}
						settings={settings}
						onProfileChange={(next) => {
							currentProfile = next;
						}}
					/>,
				);
			});
		};

		await renderVault();

		// 1. Add flow on populated profile prompts with "added" wording
		const uploadInput = () =>
			container.querySelector(
				'input[type="file"][aria-label="Upload resume file"]',
			) as HTMLInputElement | null;
		const diffFile = new File(["# Morgan Chen\nmorgan@example.com"], "morgan.md", {
			type: "text/markdown",
		});
		await act(async () => {
			const input = uploadInput();
			if (input) {
				Object.defineProperty(input, "files", { value: [diffFile], configurable: true });
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Update Master Profile?");
		expect(container.textContent).toContain("morgan was added to your Resume Vault.");
		const keepBtnAdd = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "No, Keep Current Profile",
		);
		await act(async () => {
			keepBtnAdd?.click();
		});
		expect(container.textContent).toContain(
			'Added "morgan" in Resume Vault (Master Profile unchanged).',
		);

		// 2. Replace flow on populated profile prompts with "updated" wording
		currentProfile = populatedBase();
		await renderVault();
		const replaceInput = () =>
			container.querySelector(
				'input[aria-label="Replace file input for Core Resume"]',
			) as HTMLInputElement | null;
		await act(async () => {
			const input = replaceInput();
			if (input) {
				Object.defineProperty(input, "files", { value: [diffFile], configurable: true });
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		const confirmReplace1 = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((b) => b.textContent?.trim() === "Replace File");
		await act(async () => {
			confirmReplace1?.click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Update Master Profile?");
		expect(container.textContent).toContain("Core Resume was updated in your Resume Vault.");
		const keepBtnReplace = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "No, Keep Current Profile",
		);
		await act(async () => {
			keepBtnReplace?.click();
		});
		expect(container.textContent).toContain(
			'Updated "Core Resume" in Resume Vault (Master Profile unchanged).',
		);

		// 3. mergeIntoProfile disabled skips diff prompt and auto-merge for both add and replace
		currentProfile = populatedBase();
		await renderVault();
		const mergeSwitch = container.querySelector(
			'button[role="switch"]',
		) as HTMLButtonElement | null;
		expect(mergeSwitch).not.toBeNull();
		await act(async () => {
			mergeSwitch?.click();
		});

		await act(async () => {
			const input = uploadInput();
			if (input) {
				Object.defineProperty(input, "files", { value: [diffFile], configurable: true });
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		await flushMicrotasks();
		expect(container.textContent).not.toContain("Update Master Profile?");
		expect(currentProfile.personal.email).toBe("existing@example.com");
		expect(container.textContent).toContain('Added "morgan" to Resume Vault.');

		await renderVault();
		await act(async () => {
			const input = replaceInput();
			if (input) {
				Object.defineProperty(input, "files", { value: [diffFile], configurable: true });
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		const confirmReplace2 = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((b) => b.textContent?.trim() === "Replace File");
		await act(async () => {
			confirmReplace2?.click();
		});
		await flushMicrotasks();
		expect(container.textContent).not.toContain("Update Master Profile?");
		expect(currentProfile.personal.email).toBe("existing@example.com");
		expect(container.textContent).toContain('Replaced file for "Core Resume".');

		// 4. aiWarning takes precedence over success toast on both add and replace
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async () => ({ ok: false, error: "Rate limited" }),
			},
		};
		const aiCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
		expect(aiCheckbox).not.toBeNull();
		await act(async () => {
			aiCheckbox?.click();
		});

		await act(async () => {
			const input = uploadInput();
			if (input) {
				Object.defineProperty(input, "files", { value: [diffFile], configurable: true });
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		await flushMicrotasks();
		expect(container.textContent).toContain(
			"AI resume parsing failed (Rate limited). Used local parser instead.",
		);
		expect(container.textContent).not.toContain('Added "morgan" to Resume Vault.');

		await renderVault();
		await act(async () => {
			const input = replaceInput();
			if (input) {
				Object.defineProperty(input, "files", { value: [diffFile], configurable: true });
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		const confirmReplace3 = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((b) => b.textContent?.trim() === "Replace File");
		await act(async () => {
			confirmReplace3?.click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain(
			"AI resume parsing failed (Rate limited). Used local parser instead.",
		);
		expect(container.textContent).not.toContain('Replaced file for "Core Resume".');

		// 5. Non-Error throws show flow-specific fallback error toasts
		localStore.setProfile = async () => {
			throw "non-error-failure";
		};
		await act(async () => {
			const input = uploadInput();
			if (input) {
				Object.defineProperty(input, "files", { value: [diffFile], configurable: true });
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Failed to parse resume file.",
		);

		await act(async () => {
			const input = replaceInput();
			if (input) {
				Object.defineProperty(input, "files", { value: [diffFile], configurable: true });
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		const confirmReplace4 = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((b) => b.textContent?.trim() === "Replace File");
		await act(async () => {
			confirmReplace4?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Failed to replace resume file.",
		);
	});

	it("confirms cover letter removal before deleting blob and supports cancel", async () => {
		const deletedKeys: string[] = [];
		const savedProfiles: CandidateProfile[] = [];
		blobVault.delete = async (key) => {
			deletedKeys.push(key);
		};
		localStore.setProfile = async (next) => {
			savedProfiles.push(next);
		};

		let currentProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Primary Resume",
					fileName: "primary.md",
					mimeType: "text/markdown",
					fileSizeBytes: 64,
					blobKey: "resume:var-1",
					coverLetterBlobKey: "cover-var-1",
					coverLetterFileName: "my-cover-letter.pdf",
					coverLetterMimeType: "application/pdf",
					coverLetterSizeBytes: 256,
					summary: "",
					skills: [],
					rawText: "Primary text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		const renderView = async () => {
			await act(async () => {
				root?.render(
					<ResumeVaultView
						profile={currentProfile}
						onProfileChange={(next) => {
							currentProfile = next;
						}}
					/>,
				);
			});
		};
		await renderView();

		await openCoverLetterOverflowMenu(container, "Primary Resume");
		const removeBtn = container.querySelector(
			'button[aria-label="Remove cover letter from Primary Resume"]',
		) as HTMLButtonElement | null;
		expect(removeBtn).not.toBeNull();

		// Clicking remove opens confirmation dialog without deleting yet
		await act(async () => {
			removeBtn?.click();
		});
		const dialog = container.querySelector("dialog");
		expect(dialog).not.toBeNull();
		expect(dialog?.textContent).toContain("Remove Cover Letter");
		expect(dialog?.textContent).toContain("my-cover-letter.pdf");
		expect(dialog?.textContent).toContain("Primary Resume");
		expect(deletedKeys).toHaveLength(0);
		expect(savedProfiles).toHaveLength(0);

		// Cancel leaves cover letter intact
		const cancelBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Cancel",
		);
		expect(cancelBtn).toBeDefined();
		await act(async () => {
			cancelBtn?.click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(deletedKeys).toHaveLength(0);
		expect(savedProfiles).toHaveLength(0);
		expect(currentProfile.variants[0]?.coverLetterBlobKey).toBe("cover-var-1");

		// Confirm deletes blob, clears metadata, closes dialog, and shows success toast
		await openCoverLetterOverflowMenu(container, "Primary Resume");
		const removeBtn2 = container.querySelector(
			'button[aria-label="Remove cover letter from Primary Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			removeBtn2?.click();
		});
		const confirmDialog = container.querySelector("dialog");
		const confirmBtn = Array.from(confirmDialog?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Remove",
		);
		expect(confirmBtn).toBeDefined();
		await act(async () => {
			confirmBtn?.click();
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(deletedKeys).toEqual(["cover-var-1"]);
		expect(savedProfiles).toHaveLength(1);
		expect(currentProfile.variants[0]?.coverLetterBlobKey).toBeNull();
		expect(currentProfile.variants[0]?.coverLetterFileName).toBe("");
		expect(container.textContent).toContain("Removed paired cover letter.");
	});

	it("shows per-card replacing spinner and disables conflicting actions until replace settles", async () => {
		let resolvePut: ((record: ResumeBlobRecord) => void) | null = null;
		let rejectPut: ((err: Error) => void) | null = null;
		let lastPutRecord: ResumeBlobRecord | null = null;
		blobVault.put = (key, _data, meta) => {
			lastPutRecord = {
				key,
				fileName: meta.fileName,
				mimeType: meta.mimeType ?? "application/octet-stream",
				sizeBytes: 0,
				data: new ArrayBuffer(0),
				updatedAt: new Date().toISOString(),
			};
			return new Promise<ResumeBlobRecord>((resolve, reject) => {
				resolvePut = resolve;
				rejectPut = reject;
			});
		};
		localStore.setProfile = async () => {};

		let currentProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Primary Resume",
					fileName: "primary.md",
					mimeType: "text/markdown",
					fileSizeBytes: 64,
					blobKey: "resume:var-1",
					coverLetterBlobKey: "cover-var-1",
					coverLetterFileName: "cover.pdf",
					coverLetterMimeType: "application/pdf",
					coverLetterSizeBytes: 128,
					summary: "",
					skills: ["TypeScript"],
					rawText: "Primary text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-2",
					name: "Secondary Resume",
					fileName: "secondary.md",
					mimeType: "text/markdown",
					fileSizeBytes: 64,
					blobKey: "resume:var-2",
					summary: "",
					skills: ["Go"],
					rawText: "Secondary text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		const renderView = async () => {
			await act(async () => {
				root?.render(
					<ResumeVaultView
						profile={currentProfile}
						onProfileChange={(next) => {
							currentProfile = next;
						}}
					/>,
				);
			});
		};
		await renderView();

		const replaceInput = container.querySelector(
			'input[aria-label="Replace file input for Primary Resume"]',
		) as HTMLInputElement | null;
		expect(replaceInput).not.toBeNull();

		const nextFile = new File(["# Updated\n\n## Skills\nRust"], "primary-v2.md", {
			type: "text/markdown",
		});
		await act(async () => {
			if (replaceInput) {
				Object.defineProperty(replaceInput, "files", {
					value: [nextFile],
					configurable: true,
				});
				replaceInput.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});

		const confirmReplaceBtn = Array.from(
			container.querySelector("dialog")?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Replace File");
		expect(confirmReplaceBtn).toBeDefined();

		await act(async () => {
			confirmReplaceBtn?.click();
		});

		// While replace is in-flight, confirmation modal stays open with busy spinner and target card disables conflicting actions
		const activeReplaceDialog = container.querySelector("dialog");
		expect(activeReplaceDialog).not.toBeNull();
		const busyConfirmBtn = Array.from(activeReplaceDialog?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Replacing...",
		);
		expect(busyConfirmBtn).toBeDefined();
		expect(busyConfirmBtn?.disabled).toBe(true);
		expect(busyConfirmBtn?.querySelector(".animate-spin")).not.toBeNull();

		const primaryMoreBtn = container.querySelector(
			'button[aria-label="More options for Primary Resume"]',
		) as HTMLButtonElement | null;
		expect(primaryMoreBtn?.disabled).toBe(true);
		expect(primaryMoreBtn?.querySelector(".animate-spin")).not.toBeNull();

		expect(
			(
				container.querySelector(
					'button[aria-label="Preview Primary Resume"]',
				) as HTMLButtonElement | null
			)?.disabled,
		).toBe(true);
		expect(
			(
				container.querySelector(
					'button[aria-label="More cover letter options for Primary Resume"]',
				) as HTMLButtonElement | null
			)?.disabled,
		).toBe(true);

		// Other card remains enabled
		expect(
			(
				container.querySelector(
					'button[aria-label="More options for Secondary Resume"]',
				) as HTMLButtonElement | null
			)?.disabled,
		).toBe(false);
		expect(
			(
				container.querySelector(
					'button[aria-label="Set Active for Secondary Resume"]',
				) as HTMLButtonElement | null
			)?.disabled,
		).toBe(false);

		// Resolve replace -> dialog closes, state clears, and buttons re-enable
		await act(async () => {
			if (lastPutRecord) resolvePut?.(lastPutRecord);
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(primaryMoreBtn?.disabled).toBe(false);
		expect(primaryMoreBtn?.querySelector(".animate-spin")).toBeNull();

		// Error during replace also clears replacing state in finally
		await act(async () => {
			if (replaceInput) {
				Object.defineProperty(replaceInput, "files", {
					value: [nextFile],
					configurable: true,
				});
				replaceInput.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		const confirmReplaceBtn2 = Array.from(
			container.querySelector("dialog")?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Replace File");
		await act(async () => {
			confirmReplaceBtn2?.click();
		});
		expect(primaryMoreBtn?.disabled).toBe(true);

		await act(async () => {
			rejectPut?.(new Error("Replace write failed"));
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(primaryMoreBtn?.disabled).toBe(false);
		expect(primaryMoreBtn?.querySelector(".animate-spin")).toBeNull();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Replace write failed",
		);
	});

	it("blocks concurrent file drops in ResumeUploadDropzone while loading is active", async () => {
		const selectedFiles: File[] = [];
		root = createRootFn(container);

		await act(async () => {
			root?.render(
				<ResumeUploadDropzone
					loading={true}
					onFileSelected={(file) => {
						selectedFiles.push(file);
					}}
				/>,
			);
		});

		const dropzone = container.firstElementChild as HTMLDivElement | null;
		expect(dropzone).not.toBeNull();

		const file = new File(["# Concurrent\n"], "concurrent.md", { type: "text/markdown" });

		// DragOver while loading prevents default but does not set dragging highlight
		const dragOverEvent = new Event("dragover", { bubbles: true, cancelable: true });
		await act(async () => {
			dropzone?.dispatchEvent(dragOverEvent);
		});
		expect(dragOverEvent.defaultPrevented).toBe(true);
		expect(dropzone?.className).not.toContain("bg-brand-soft");

		// Drop while loading prevents default and ignores the file
		const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(dropEvent, "dataTransfer", {
			value: { files: [file] },
		});
		await act(async () => {
			dropzone?.dispatchEvent(dropEvent);
		});
		expect(dropEvent.defaultPrevented).toBe(true);
		expect(selectedFiles).toHaveLength(0);

		// When loading finishes, drop works normally
		await act(async () => {
			root?.render(
				<ResumeUploadDropzone
					loading={false}
					onFileSelected={(f) => {
						selectedFiles.push(f);
					}}
				/>,
			);
		});

		const dropEvent2 = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(dropEvent2, "dataTransfer", {
			value: { files: [file] },
		});
		await act(async () => {
			dropzone?.dispatchEvent(dropEvent2);
		});
		expect(dropEvent2.defaultPrevented).toBe(true);
		expect(selectedFiles).toEqual([file]);
	});

	it("displays replace-mode copy in ProfileDiffView after file replacement and respects explicit overrides", async () => {
		const memVault = createMemoryBlobVault();
		blobVault.put = memVault.put.bind(memVault);
		localStore.setProfile = async () => {};

		let currentProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Alex",
				lastName: "Rivera",
				email: "alex@example.com",
			},
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Backend Resume",
					fileName: "backend-v1.md",
					mimeType: "text/markdown",
					fileSizeBytes: 64,
					blobKey: "resume:var-1",
					summary: "",
					skills: ["Go"],
					rawText: "Backend v1",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<ResumeVaultView
					profile={currentProfile}
					onProfileChange={(next) => {
						currentProfile = next;
					}}
				/>,
			);
		});

		const replaceInput = container.querySelector(
			'input[aria-label="Replace file input for Backend Resume"]',
		) as HTMLInputElement | null;
		expect(replaceInput).not.toBeNull();

		const updatedMd = "# Jordan Lee\njordan@example.com\n\n## Skills\nRust";
		const updatedFile = new File([updatedMd], "backend-v2.md", { type: "text/markdown" });
		await act(async () => {
			if (replaceInput) {
				Object.defineProperty(replaceInput, "files", {
					value: [updatedFile],
					configurable: true,
				});
				replaceInput.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});

		const confirmReplaceBtn = Array.from(
			container.querySelector("dialog")?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Replace File");
		await act(async () => {
			confirmReplaceBtn?.click();
		});
		await flushMicrotasks();

		const reviewBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Yes, Review Differences",
		);
		expect(reviewBtn).toBeDefined();
		await act(async () => {
			reviewBtn?.click();
		});

		expect(container.textContent).toContain("Backend Resume was updated in your Resume Vault.");
		expect(container.textContent).toContain("Keep Current Profile (Keep Updated File Only)");

		// Explicit subtitle and keepCurrentLabel still override mode="replace" defaults
		const diff = computeProfileDiff(currentProfile, {
			personal: { email: "override@example.com" },
		});
		await act(async () => {
			root?.render(
				<ProfileDiffView
					variantName="Backend Resume"
					diff={diff}
					mode="replace"
					subtitle="Custom override subtitle."
					keepCurrentLabel="Custom Keep Label"
					onApply={() => {}}
					onKeepCurrent={() => {}}
				/>,
			);
		});

		expect(container.textContent).toContain("Custom override subtitle.");
		expect(container.textContent).toContain("Custom Keep Label");
		expect(container.textContent).not.toContain("Keep Current Profile (Keep Updated File Only)");
	});

	it("blocks text/html and non-PDF blobs from iframe preview, enforces application/pdf on valid PDFs, and coerces unsafe download MIME types", async () => {
		const htmlBytes = new TextEncoder().encode("<h1>PREVIEW_MARKER</h1>");
		const polyglotBytes = new TextEncoder().encode("%PDF-1.7\n<h1>POLYGLOT</h1>");
		const fakePdfBytes = new TextEncoder().encode("Not a real PDF header");
		const legacyValidPdfBytes = new TextEncoder().encode("%PDF-1.4 legacy valid");

		const records: Record<string, ResumeBlobRecord> = {
			"resume:var-html": {
				key: "resume:var-html",
				fileName: "resume.pdf",
				mimeType: "text/html",
				sizeBytes: htmlBytes.byteLength,
				data: htmlBytes.buffer,
				updatedAt: "2026-01-02T00:00:00.000Z",
			},
			"resume:var-polyglot": {
				key: "resume:var-polyglot",
				fileName: "polyglot.pdf",
				mimeType: "text/html;charset=utf-8",
				sizeBytes: polyglotBytes.byteLength,
				data: polyglotBytes.buffer,
				updatedAt: "2026-01-02T00:00:00.000Z",
			},
			"resume:var-corrupt": {
				key: "resume:var-corrupt",
				fileName: "corrupt.pdf",
				mimeType: "application/pdf",
				sizeBytes: fakePdfBytes.byteLength,
				data: fakePdfBytes.buffer,
				updatedAt: "2026-01-02T00:00:00.000Z",
			},
			"resume:var-legacy-pdf": {
				key: "resume:var-legacy-pdf",
				fileName: "legacy.pdf",
				mimeType: "",
				sizeBytes: legacyValidPdfBytes.byteLength,
				data: legacyValidPdfBytes.buffer,
				updatedAt: "2026-01-02T00:00:00.000Z",
			},
		};
		blobVault.get = async (key) => records[key] ?? null;

		const createdBlobs: Blob[] = [];
		URL.createObjectURL = (obj: Blob | MediaSource) => {
			if (obj instanceof Blob) {
				createdBlobs.push(obj);
			}
			return `blob:checked-${createdBlobs.length}`;
		};
		URL.revokeObjectURL = () => {};

		const origAnchorClick = window.HTMLAnchorElement.prototype.click;
		window.HTMLAnchorElement.prototype.click = () => {};

		const origSetTimeout = globalThis.setTimeout;
		globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
			if (typeof fn === "function" && typeof delay === "number" && delay >= 1000) {
				return 0 as unknown as ReturnType<typeof setTimeout>;
			}
			return origSetTimeout(fn, delay, ...args);
		}) as typeof setTimeout;

		try {
			const profile = CandidateProfileSchema.parse({
				activeVariantId: "var-html",
				variants: [
					{
						id: "var-html",
						name: "HTML Spoofed PDF",
						fileName: "resume.pdf",
						mimeType: "application/pdf",
						fileSizeBytes: htmlBytes.byteLength,
						blobKey: "resume:var-html",
						summary: "",
						skills: [],
						rawText: "Safe extracted text for HTML spoof",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
					{
						id: "var-polyglot",
						name: "Polyglot PDF",
						fileName: "polyglot.pdf",
						mimeType: "application/pdf",
						fileSizeBytes: polyglotBytes.byteLength,
						blobKey: "resume:var-polyglot",
						summary: "",
						skills: [],
						rawText: "Safe extracted text for polyglot",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
					{
						id: "var-corrupt",
						name: "Corrupt PDF",
						fileName: "corrupt.pdf",
						mimeType: "application/pdf",
						fileSizeBytes: fakePdfBytes.byteLength,
						blobKey: "resume:var-corrupt",
						summary: "",
						skills: [],
						rawText: "Safe extracted text for corrupt PDF",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
					{
						id: "var-legacy-pdf",
						name: "Legacy Empty MIME PDF",
						fileName: "legacy.pdf",
						mimeType: "application/pdf",
						fileSizeBytes: legacyValidPdfBytes.byteLength,
						blobKey: "resume:var-legacy-pdf",
						summary: "",
						skills: [],
						rawText: "Legacy fallback text",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
			});

			root = createRootFn(container);
			await act(async () => {
				root?.render(<ResumeVaultView profile={profile} onProfileChange={() => {}} />);
			});

			const clickClose = async () => {
				const closeBtn = Array.from(container.querySelectorAll("button")).find(
					(b) => b.textContent?.trim() === "Close",
				);
				await act(async () => {
					closeBtn?.click();
				});
			};

			// 1. text/html blob must NOT create an object URL or render an <iframe>
			const htmlPreviewBtn = container.querySelector(
				'button[aria-label="Preview HTML Spoofed PDF"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				htmlPreviewBtn?.click();
			});
			await flushMicrotasks();
			expect(createdBlobs).toHaveLength(0);
			expect(container.querySelector("iframe")).toBeNull();
			expect(container.querySelector("pre")?.textContent).toContain(
				"Safe extracted text for HTML spoof",
			);
			expect(container.textContent).toContain("Saved file is not a valid PDF document");
			await clickClose();

			// 2. text/html with %PDF- prefix (polyglot) must still be blocked by MIME check
			const polyglotPreviewBtn = container.querySelector(
				'button[aria-label="Preview Polyglot PDF"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				polyglotPreviewBtn?.click();
			});
			await flushMicrotasks();
			expect(createdBlobs).toHaveLength(0);
			expect(container.querySelector("iframe")).toBeNull();
			expect(container.querySelector("pre")?.textContent).toContain(
				"Safe extracted text for polyglot",
			);
			await clickClose();

			// 3. application/pdf without %PDF- magic header must fall back to extracted text
			const corruptPreviewBtn = container.querySelector(
				'button[aria-label="Preview Corrupt PDF"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				corruptPreviewBtn?.click();
			});
			await flushMicrotasks();
			expect(createdBlobs).toHaveLength(0);
			expect(container.querySelector("iframe")).toBeNull();
			expect(container.querySelector("pre")?.textContent).toContain(
				"Safe extracted text for corrupt PDF",
			);
			await clickClose();

			// 4. Legacy empty MIME with valid %PDF- bytes previews in iframe with explicit application/pdf Blob type
			const legacyPreviewBtn = container.querySelector(
				'button[aria-label="Preview Legacy Empty MIME PDF"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				legacyPreviewBtn?.click();
			});
			await flushMicrotasks();
			expect(createdBlobs).toHaveLength(1);
			expect(createdBlobs[0]?.type).toBe("application/pdf");
			expect(container.querySelector("iframe")?.getAttribute("src")).toBe("blob:checked-1");
			await clickClose();

			// 5. Downloading a blob with disallowed MIME (text/html) coerces Blob type to application/octet-stream
			await openResumeOverflowMenu(container, "HTML Spoofed PDF");
			const htmlDownloadBtn = container.querySelector(
				'button[aria-label="Download HTML Spoofed PDF"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				htmlDownloadBtn?.click();
			});
			await flushMicrotasks();
			expect(createdBlobs).toHaveLength(2);
			expect(createdBlobs[1]?.type).toBe("application/octet-stream");
		} finally {
			globalThis.setTimeout = origSetTimeout;
			window.HTMLAnchorElement.prototype.click = origAnchorClick;
		}
	});

	it("renders 3 preview items per ProfileDiffView column by default, toggles Show N more / Show less independently, and resets on diff change", async () => {
		const buildDiff = (labelPrefix: string) => ({
			isPopulatedProfile: true,
			hasChanges: true,
			personalDiffs: [],
			experienceDiff: {
				hasChanges: true,
				currentCount: 5,
				incomingCount: 6,
				currentPreview: Array.from({ length: 5 }, (_, i) => `${labelPrefix} Cur Role ${i + 1}`),
				incomingPreview: Array.from({ length: 6 }, (_, i) => `${labelPrefix} New Role ${i + 1}`),
			},
			educationDiff: {
				hasChanges: true,
				currentCount: 4,
				incomingCount: 2,
				currentPreview: Array.from({ length: 4 }, (_, i) => `${labelPrefix} Cur Edu ${i + 1}`),
				incomingPreview: Array.from({ length: 2 }, (_, i) => `${labelPrefix} New Edu ${i + 1}`),
			},
		});

		const firstDiff = buildDiff("V1");
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<ProfileDiffView
					variantName="Senior Frontend Engineer"
					diff={firstDiff}
					onApply={() => {}}
					onKeepCurrent={() => {}}
				/>,
			);
		});

		// Default view shows only first 3 items per column
		expect(container.textContent).toContain("V1 Cur Role 3");
		expect(container.textContent).not.toContain("V1 Cur Role 4");
		expect(container.textContent).toContain("V1 New Role 3");
		expect(container.textContent).not.toContain("V1 New Role 4");
		expect(container.textContent).toContain("V1 Cur Edu 3");
		expect(container.textContent).not.toContain("V1 Cur Edu 4");
		expect(container.textContent).toContain("V1 New Edu 2");

		const show2MoreBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Show 2 more",
		);
		const show3MoreBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Show 3 more",
		);
		const show1MoreBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Show 1 more",
		);
		expect(show2MoreBtn).toBeDefined();
		expect(show3MoreBtn).toBeDefined();
		expect(show1MoreBtn).toBeDefined();
		expect(show2MoreBtn?.getAttribute("aria-expanded")).toBe("false");

		// Expanding Current Profile experience does not expand New Resume or toggle the section checkbox
		const expCheckbox = container.querySelector(
			'input[type="checkbox"]',
		) as HTMLInputElement | null;
		expect(expCheckbox?.checked).toBe(false);

		await act(async () => {
			show2MoreBtn?.click();
		});
		expect(container.textContent).toContain("V1 Cur Role 4");
		expect(container.textContent).toContain("V1 Cur Role 5");
		expect(container.textContent).not.toContain("V1 New Role 4");
		expect(expCheckbox?.checked).toBe(false);

		const showLessBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Show less",
		);
		expect(showLessBtn).toBeDefined();
		expect(showLessBtn?.getAttribute("aria-expanded")).toBe("true");

		// Collapsing hides items 4 and 5 again
		await act(async () => {
			showLessBtn?.click();
		});
		expect(container.textContent).not.toContain("V1 Cur Role 4");

		// Re-expand and switch to a new diff object -> expand state resets
		const show3BtnAgain = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Show 3 more",
		);
		await act(async () => {
			show3BtnAgain?.click();
		});
		expect(container.textContent).toContain("V1 New Role 6");

		const secondDiff = buildDiff("V2");
		await act(async () => {
			root?.render(
				<ProfileDiffView
					variantName="Staff Frontend Engineer"
					diff={secondDiff}
					onApply={() => {}}
					onKeepCurrent={() => {}}
				/>,
			);
		});
		expect(container.textContent).toContain("V2 New Role 3");
		expect(container.textContent).not.toContain("V2 New Role 4");
	});

	it("validates cover letter format and pre-read size limit, infers safe MIME types, and clears coverLetterMimeType on removal", async () => {
		const memVault = createMemoryBlobVault();
		const putCalls: Array<{ key: string; fileName: string; mimeType?: string }> = [];
		blobVault.get = memVault.get.bind(memVault);
		blobVault.delete = memVault.delete.bind(memVault);
		blobVault.put = async (key, data, meta) => {
			putCalls.push({ key, fileName: meta.fileName, mimeType: meta.mimeType });
			return memVault.put(key, data, meta);
		};

		const savedProfiles: CandidateProfile[] = [];
		let currentProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-cl-1",
			variants: [
				{
					id: "var-cl-1",
					name: "Frontend Resume",
					fileName: "frontend.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: 512,
					blobKey: "resume:var-cl-1",
					summary: "",
					skills: [],
					rawText: "Frontend",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		localStore.setProfile = async (next) => {
			savedProfiles.push(next);
			currentProfile = next;
		};

		root = createRootFn(container);
		const renderVault = async () => {
			await act(async () => {
				root?.render(
					<ResumeVaultView
						profile={currentProfile}
						onProfileChange={(next) => {
							currentProfile = next;
						}}
					/>,
				);
			});
		};
		await renderVault();

		const selectCoverFile = async (file: File) => {
			const input = container.querySelector(
				'input[aria-label="Cover letter file input for Frontend Resume"]',
			) as HTMLInputElement | null;
			expect(input).not.toBeNull();
			await act(async () => {
				if (input) {
					Object.defineProperty(input, "files", { value: [file], configurable: true });
					input.dispatchEvent(new Event("change", { bubbles: true }));
				}
			});
			await flushMicrotasks();
		};

		// 1. Unsupported extension rejected before reading buffer or mutating storage
		let readCalled = false;
		const badFile = new File(["<html>bad</html>"], "cover.html", { type: "text/html" });
		badFile.arrayBuffer = async () => {
			readCalled = true;
			return new ArrayBuffer(0);
		};
		await selectCoverFile(badFile);
		expect(readCalled).toBe(false);
		expect(putCalls).toHaveLength(0);
		expect(savedProfiles).toHaveLength(0);
		expect(container.textContent).toContain("Unsupported cover letter format");

		// 2. Oversized file rejected before calling arrayBuffer()
		let oversizedReadCalled = false;
		const oversizedFile = new File(["x"], "huge-cover.pdf", { type: "application/pdf" });
		Object.defineProperty(oversizedFile, "size", { value: 16 * 1024 * 1024 });
		oversizedFile.arrayBuffer = async () => {
			oversizedReadCalled = true;
			return new ArrayBuffer(1);
		};
		await selectCoverFile(oversizedFile);
		expect(oversizedReadCalled).toBe(false);
		expect(putCalls).toHaveLength(0);
		expect(savedProfiles).toHaveLength(0);
		expect(container.textContent).toContain("exceeds the maximum allowed limit");

		// 3. First-time attachment with empty file.type infers MIME from extension without ConfirmDialog
		const extCases: Array<{ name: string; expectedMime: string }> = [
			{
				name: "letter.docx",
				expectedMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			},
			{ name: "letter.doc", expectedMime: "application/msword" },
			{ name: "letter.txt", expectedMime: "text/plain" },
			{ name: "letter.md", expectedMime: "text/markdown" },
		];

		for (const testCase of extCases) {
			// Reset variant to no cover letter so first-time attach runs immediately
			currentProfile = {
				...currentProfile,
				variants: currentProfile.variants.map((v) => ({
					...v,
					coverLetterBlobKey: null,
					coverLetterFileName: "",
					coverLetterMimeType: "",
					coverLetterSizeBytes: 0,
				})),
			};
			await renderVault();

			const file = new File(["Cover letter body"], testCase.name, { type: "" });
			await selectCoverFile(file);
			expect(container.querySelector("dialog")).toBeNull();
			expect(currentProfile.variants[0]?.coverLetterMimeType).toBe(testCase.expectedMime);
			expect(putCalls.at(-1)?.mimeType).toBe(testCase.expectedMime);
		}

		// 4. Removing cover letter clears coverLetterMimeType as well
		await renderVault();
		await openCoverLetterOverflowMenu(container, "Frontend Resume");
		const removeBtn = container.querySelector(
			'button[aria-label="Remove cover letter from Frontend Resume"]',
		) as HTMLButtonElement | null;
		expect(removeBtn).not.toBeNull();
		expect(removeBtn?.textContent?.trim()).toBe("Remove");
		await act(async () => {
			removeBtn?.click();
		});
		const confirmRemoveBtn = Array.from(
			container.querySelector("dialog")?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Remove");
		expect(confirmRemoveBtn).toBeDefined();
		await act(async () => {
			confirmRemoveBtn?.click();
		});
		await flushMicrotasks();

		expect(currentProfile.variants[0]?.coverLetterBlobKey).toBeNull();
		expect(currentProfile.variants[0]?.coverLetterFileName).toBe("");
		expect(currentProfile.variants[0]?.coverLetterMimeType).toBe("");
		expect(currentProfile.variants[0]?.coverLetterSizeBytes).toBe(0);
	});

	it("confirms before replacing an existing cover letter and supports cover letter preview and safe download", async () => {
		const memVault = createMemoryBlobVault();
		blobVault.get = memVault.get.bind(memVault);
		blobVault.put = memVault.put.bind(memVault);
		blobVault.delete = memVault.delete.bind(memVault);

		const pdfBytes = new TextEncoder().encode("%PDF-1.4 cover letter");
		await memVault.put("cover-var-p", pdfBytes, {
			fileName: "old-cover.pdf",
			mimeType: "application/pdf",
		});

		let currentProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-p",
			variants: [
				{
					id: "var-p",
					name: "Product Engineer",
					fileName: "product.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: 512,
					blobKey: "resume:var-p",
					coverLetterBlobKey: "cover-var-p",
					coverLetterFileName: "old-cover.pdf",
					coverLetterMimeType: "application/pdf",
					coverLetterSizeBytes: pdfBytes.byteLength,
					summary: "",
					skills: [],
					rawText: "Product resume",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		localStore.setProfile = async (next) => {
			currentProfile = next;
		};

		const createdBlobs: Blob[] = [];
		const revokedUrls: string[] = [];
		URL.createObjectURL = (obj: Blob | MediaSource) => {
			if (obj instanceof Blob) createdBlobs.push(obj);
			return `blob:cl-${createdBlobs.length}`;
		};
		URL.revokeObjectURL = (url: string) => {
			revokedUrls.push(url);
		};

		const clickedDownloads: Array<{ href: string; download: string }> = [];
		const origAnchorClick = window.HTMLAnchorElement.prototype.click;
		window.HTMLAnchorElement.prototype.click = function clickSpy(this: HTMLAnchorElement) {
			clickedDownloads.push({ href: this.href, download: this.download });
		};

		const origSetTimeout = globalThis.setTimeout;
		globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
			if (typeof fn === "function" && typeof delay === "number" && delay >= 1000) {
				return 0 as unknown as ReturnType<typeof setTimeout>;
			}
			return origSetTimeout(fn, delay, ...args);
		}) as typeof setTimeout;

		try {
			root = createRootFn(container);
			const renderVault = async () => {
				await act(async () => {
					root?.render(
						<ResumeVaultView
							profile={currentProfile}
							onProfileChange={(next) => {
								currentProfile = next;
							}}
						/>,
					);
				});
			};
			await renderVault();

			// 1. Preview PDF cover letter -> iframe + Download button, closing revokes URL
			const previewCoverBtn = container.querySelector(
				'button[aria-label="Preview cover letter for Product Engineer"]',
			) as HTMLButtonElement | null;
			expect(previewCoverBtn?.textContent?.trim()).toBe("Preview");
			await act(async () => {
				previewCoverBtn?.click();
			});
			await flushMicrotasks();
			expect(container.querySelector("iframe")?.getAttribute("src")).toBe("blob:cl-1");
			expect(container.textContent).toContain("Preview: old-cover.pdf");

			const closeBtn = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Close",
			);
			await act(async () => {
				closeBtn?.click();
			});
			expect(revokedUrls).toContain("blob:cl-1");

			// 2. Replace existing cover letter -> ConfirmDialog appears; cancel keeps old, confirm replaces
			const coverInput = container.querySelector(
				'input[aria-label="Cover letter file input for Product Engineer"]',
			) as HTMLInputElement | null;
			const nextTxtCover = new File(["Dear Hiring Manager,\nExcited to apply!"], "new-cover.txt", {
				type: "text/plain",
			});
			await act(async () => {
				if (coverInput) {
					Object.defineProperty(coverInput, "files", {
						value: [nextTxtCover],
						configurable: true,
					});
					coverInput.dispatchEvent(new Event("change", { bubbles: true }));
				}
			});
			expect(container.querySelector("dialog")?.textContent).toContain("Replace Cover Letter");
			expect(container.querySelector("dialog")?.textContent).toContain("old-cover.pdf");
			expect(container.querySelector("dialog")?.textContent).toContain("new-cover.txt");

			// Cancel keeps old cover letter
			const cancelBtn = Array.from(
				container.querySelector("dialog")?.querySelectorAll("button") ?? [],
			).find((b) => b.textContent?.trim() === "Cancel");
			await act(async () => {
				cancelBtn?.click();
			});
			expect(currentProfile.variants[0]?.coverLetterFileName).toBe("old-cover.pdf");

			// Select again and confirm replacement
			await act(async () => {
				if (coverInput) {
					Object.defineProperty(coverInput, "files", {
						value: [nextTxtCover],
						configurable: true,
					});
					coverInput.dispatchEvent(new Event("change", { bubbles: true }));
				}
			});
			const confirmReplaceBtn = Array.from(
				container.querySelector("dialog")?.querySelectorAll("button") ?? [],
			).find((b) => b.textContent?.trim() === "Replace Cover Letter");
			await act(async () => {
				confirmReplaceBtn?.click();
			});
			await flushMicrotasks();
			expect(currentProfile.variants[0]?.coverLetterFileName).toBe("new-cover.txt");
			expect(currentProfile.variants[0]?.coverLetterMimeType).toBe("text/plain");
			await renderVault();

			// 3. Preview .txt cover letter -> renders decoded text in <pre>
			const previewTxtBtn = container.querySelector(
				'button[aria-label="Preview cover letter for Product Engineer"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				previewTxtBtn?.click();
			});
			await flushMicrotasks();
			expect(container.querySelector("iframe")).toBeNull();
			expect(container.querySelector("pre")?.textContent).toContain("Dear Hiring Manager");
			const closeBtn2 = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Close",
			);
			await act(async () => {
				closeBtn2?.click();
			});

			// 4. Preview .docx cover letter -> clear fallback message with Download button
			await memVault.put("cover-var-p", new Uint8Array([80, 75, 3, 4]), {
				fileName: "word-cover.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			});
			currentProfile = {
				...currentProfile,
				variants: currentProfile.variants.map((v) => ({
					...v,
					coverLetterFileName: "word-cover.docx",
					coverLetterMimeType:
						"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				})),
			};
			await renderVault();

			const previewDocxBtn = container.querySelector(
				'button[aria-label="Preview cover letter for Product Engineer"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				previewDocxBtn?.click();
			});
			await flushMicrotasks();
			expect(container.textContent).toContain("Word documents (.doc/.docx)");
			const modalDownloadBtn = Array.from(
				container.querySelector("dialog")?.querySelectorAll("button") ?? [],
			).find((b) => b.textContent?.trim() === "Download");
			expect(modalDownloadBtn).toBeDefined();
			await act(async () => {
				modalDownloadBtn?.click();
			});
			await flushMicrotasks();
			expect(clickedDownloads.at(-1)?.download).toBe("word-cover.docx");
			const closeBtn3 = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Close",
			);
			await act(async () => {
				closeBtn3?.click();
			});

			// 5. Legacy cover letter with disallowed/empty MIME downloads safely as application/octet-stream
			await memVault.put("cover-var-p", new TextEncoder().encode("legacy bytes"), {
				fileName: "legacy-cover.doc",
				mimeType: "text/html",
			});
			await openCoverLetterOverflowMenu(container, "Product Engineer");
			const downloadCoverBtn = container.querySelector(
				'button[aria-label="Download cover letter for Product Engineer"]',
			) as HTMLButtonElement | null;
			expect(downloadCoverBtn?.textContent?.trim()).toBe("Download");
			await act(async () => {
				downloadCoverBtn?.click();
			});
			await flushMicrotasks();
			expect(createdBlobs.at(-1)?.type).toBe("application/octet-stream");
			expect(clickedDownloads.at(-1)?.download).toBe("legacy-cover.doc");
		} finally {
			globalThis.setTimeout = origSetTimeout;
			window.HTMLAnchorElement.prototype.click = origAnchorClick;
		}
	});

	it("consolidates secondary and destructive actions into keyboard-accessible overflow menus with danger separation", async () => {
		const downloadedKeys: string[] = [];
		blobVault.get = async (key) => {
			downloadedKeys.push(key);
			return {
				key,
				fileName: key.startsWith("cover-") ? "cover.pdf" : "fullstack.pdf",
				mimeType: "application/pdf",
				sizeBytes: 12,
				data: new TextEncoder().encode("%PDF-1.4 ok").buffer,
				updatedAt: "2026-01-01T00:00:00.000Z",
			};
		};
		URL.createObjectURL = () => "blob:menu-test";
		URL.revokeObjectURL = () => {};
		const origAnchorClick = window.HTMLAnchorElement.prototype.click;
		window.HTMLAnchorElement.prototype.click = () => {};

		try {
			const profile = CandidateProfileSchema.parse({
				activeVariantId: "var-active",
				variants: [
					{
						id: "var-active",
						name: "Active Frontend",
						fileName: "frontend.pdf",
						mimeType: "application/pdf",
						fileSizeBytes: 1024,
						blobKey: "resume:var-active",
						coverLetterBlobKey: "cover-var-active",
						coverLetterFileName: "cover-frontend.pdf",
						coverLetterMimeType: "application/pdf",
						coverLetterSizeBytes: 512,
						summary: "",
						skills: ["TypeScript"],
						rawText: "Frontend resume",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
					{
						id: "var-secondary",
						name: "Staff Full-Stack",
						fileName: "fullstack.pdf",
						mimeType: "application/pdf",
						fileSizeBytes: 2048,
						blobKey: "resume:var-secondary",
						coverLetterBlobKey: "cover-var-secondary",
						coverLetterFileName: "cover-fullstack.pdf",
						coverLetterMimeType: "application/pdf",
						coverLetterSizeBytes: 512,
						summary: "",
						skills: ["Python"],
						rawText: "Full-stack resume",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
			});

			root = createRootFn(container);
			await act(async () => {
				root?.render(<ResumeVaultView profile={profile} onProfileChange={() => {}} />);
			});

			// Resting state: secondary & destructive buttons are not rendered inline
			expect(container.querySelector('button[aria-label="Download Staff Full-Stack"]')).toBeNull();
			expect(container.querySelector('button[aria-label="Rename Staff Full-Stack"]')).toBeNull();
			expect(
				container.querySelector('button[aria-label="Replace file for Staff Full-Stack"]'),
			).toBeNull();
			expect(container.querySelector('button[aria-label="Delete Staff Full-Stack"]')).toBeNull();
			expect(
				container.querySelector('button[aria-label="Download cover letter for Staff Full-Stack"]'),
			).toBeNull();
			expect(
				container.querySelector('button[aria-label="Replace cover letter for Staff Full-Stack"]'),
			).toBeNull();
			expect(
				container.querySelector('button[aria-label="Remove cover letter from Staff Full-Stack"]'),
			).toBeNull();

			// Active card has 4 inline action buttons (Preview + More in header, Preview + More in cover row)
			// Non-active card has 3 inline header action buttons (Preview + Set Active + More) and 2 cover-row buttons (Preview + More)
			const activePreview = container.querySelector('button[aria-label="Preview Active Frontend"]');
			const activeMore = container.querySelector(
				'button[aria-label="More options for Active Frontend"]',
			);
			const activeCoverPreview = container.querySelector(
				'button[aria-label="Preview cover letter for Active Frontend"]',
			);
			const activeCoverMore = container.querySelector(
				'button[aria-label="More cover letter options for Active Frontend"]',
			);
			expect(activePreview).not.toBeNull();
			expect(activeMore).not.toBeNull();
			expect(activeCoverPreview).not.toBeNull();
			expect(activeCoverMore).not.toBeNull();
			expect(
				container.querySelector('button[aria-label="Set Active for Active Frontend"]'),
			).toBeNull();

			// Open resume overflow menu on non-active card and verify structure, divider, and danger tokens
			const resumeTrigger = await openResumeOverflowMenu(container, "Staff Full-Stack");
			const resumeMenu = container.querySelector(
				'[role="menu"][aria-label="Actions for Staff Full-Stack"]',
			) as HTMLElement | null;
			expect(resumeMenu).not.toBeNull();

			const resumeItems = Array.from(
				resumeMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
			);
			expect(resumeItems.map((b) => b.textContent?.trim())).toEqual([
				"Download",
				"Rename",
				"Replace File",
				"Delete",
			]);
			const resumeSeparator = resumeMenu?.querySelector("hr");
			expect(resumeSeparator).not.toBeNull();
			const deleteItem = resumeItems[3];
			expect(deleteItem?.className).toContain("text-[var(--color-danger)]");
			expect(deleteItem?.className).toContain("hover:bg-[var(--color-danger-soft)]");
			// Separator appears between Replace File and Delete
			const menuChildren = Array.from(resumeMenu?.children ?? []);
			expect(menuChildren.indexOf(resumeSeparator as Element)).toBe(3);
			expect(menuChildren.indexOf(deleteItem as Element)).toBe(4);

			// Keyboard navigation: first item focused on open, ArrowDown/ArrowUp/End/Home move focus, Escape closes and returns focus to trigger
			expect(document.activeElement).toBe(resumeItems[0] ?? null);
			await act(async () => {
				resumeMenu?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
				);
			});
			expect(document.activeElement).toBe(resumeItems[1] ?? null);
			await act(async () => {
				resumeMenu?.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
			});
			expect(document.activeElement).toBe(resumeItems[3] ?? null);
			await act(async () => {
				resumeMenu?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
			});
			expect(document.activeElement).toBe(resumeItems[0] ?? null);
			await act(async () => {
				resumeMenu?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
			});
			expect(document.activeElement).toBe(resumeItems[3] ?? null);
			await act(async () => {
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
			});
			expect(
				container.querySelector('[role="menu"][aria-label="Actions for Staff Full-Stack"]'),
			).toBeNull();
			expect(document.activeElement).toBe(resumeTrigger);

			// Dispatch Download from resume menu closes menu and triggers blob read
			await openResumeOverflowMenu(container, "Staff Full-Stack");
			const downloadResumeItem = container.querySelector(
				'button[aria-label="Download Staff Full-Stack"]',
			) as HTMLButtonElement | null;
			await act(async () => {
				downloadResumeItem?.click();
			});
			await flushMicrotasks();
			expect(downloadedKeys).toContain("resume:var-secondary");
			expect(
				container.querySelector('[role="menu"][aria-label="Actions for Staff Full-Stack"]'),
			).toBeNull();

			// Open cover-letter overflow menu and verify items, divider, danger styling, and Escape restoration
			const coverTrigger = await openCoverLetterOverflowMenu(container, "Staff Full-Stack");
			const coverMenu = container.querySelector(
				'[role="menu"][aria-label="Cover letter actions for Staff Full-Stack"]',
			) as HTMLElement | null;
			expect(coverMenu).not.toBeNull();

			const coverItems = Array.from(
				coverMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
			);
			expect(coverItems.map((b) => b.textContent?.trim())).toEqual([
				"Download",
				"Replace Cover Letter",
				"Remove",
			]);
			const coverSeparator = coverMenu?.querySelector("hr");
			expect(coverSeparator).not.toBeNull();
			const removeItem = coverItems[2];
			expect(removeItem?.className).toContain("text-[var(--color-danger)]");
			expect(removeItem?.className).toContain("hover:bg-[var(--color-danger-soft)]");
			const coverChildren = Array.from(coverMenu?.children ?? []);
			expect(coverChildren.indexOf(coverSeparator as Element)).toBe(2);
			expect(coverChildren.indexOf(removeItem as Element)).toBe(3);

			await act(async () => {
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
			});
			expect(
				container.querySelector(
					'[role="menu"][aria-label="Cover letter actions for Staff Full-Stack"]',
				),
			).toBeNull();
			expect(document.activeElement).toBe(coverTrigger);
		} finally {
			window.HTMLAnchorElement.prototype.click = origAnchorClick;
		}
	});

	it("locks all four ConfirmDialog modals during pending writes, blocks dismissal and double-clicks, and disables only targeted card actions", async () => {
		let deleteCalls = 0;
		let putCalls = 0;
		let setProfileCalls = 0;

		let resolveDelete: (() => void) | null = null;
		let resolvePut: ((record: ResumeBlobRecord) => void) | null = null;

		blobVault.delete = async () => {
			deleteCalls += 1;
			await new Promise<void>((resolve) => {
				resolveDelete = resolve;
			});
		};
		blobVault.put = async () => {
			putCalls += 1;
			return await new Promise<ResumeBlobRecord>((resolve) => {
				resolvePut = resolve;
			});
		};

		let currentProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Primary Resume",
					fileName: "primary.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: 1024,
					blobKey: "resume:var-1",
					coverLetterBlobKey: "cover-var-1",
					coverLetterFileName: "cover-1.pdf",
					coverLetterMimeType: "application/pdf",
					coverLetterSizeBytes: 512,
					summary: "",
					skills: ["TypeScript"],
					rawText: "Primary resume",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-2",
					name: "Secondary Resume",
					fileName: "secondary.pdf",
					mimeType: "application/pdf",
					fileSizeBytes: 1024,
					blobKey: "resume:var-2",
					summary: "",
					skills: ["Go"],
					rawText: "Secondary resume",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		localStore.setProfile = async (next) => {
			setProfileCalls += 1;
			currentProfile = next;
		};

		root = createRootFn(container);
		const renderView = async () => {
			await act(async () => {
				root?.render(
					<ResumeVaultView
						profile={currentProfile}
						onProfileChange={(next) => {
							currentProfile = next;
						}}
					/>,
				);
			});
		};
		await renderView();

		const assertDialogLocked = async (busyLabel: string) => {
			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			const buttons = Array.from(dialog?.querySelectorAll("button") ?? []);
			const cancelBtn = buttons.find((b) => b.textContent?.trim() === "Cancel");
			const closeBtn = dialog?.querySelector(
				'button[aria-label="Close dialog"]',
			) as HTMLButtonElement | null;
			const confirmBtn = buttons.find((b) => b.textContent?.trim() === busyLabel);

			expect(cancelBtn?.disabled).toBe(true);
			expect(closeBtn?.disabled).toBe(true);
			expect(confirmBtn?.disabled).toBe(true);
			expect(confirmBtn?.getAttribute("aria-busy")).toBe("true");
			expect(confirmBtn?.querySelector(".animate-spin")).not.toBeNull();

			// Escape, backdrop mousedown, and Cancel click must NOT dismiss while busy
			await act(async () => {
				dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
				dialog?.dispatchEvent(
					new happyWindow.MouseEvent("mousedown", { bubbles: true }) as unknown as Event,
				);
				cancelBtn?.click();
			});
			expect(container.querySelector("dialog")).not.toBeNull();
		};

		// 1. Replace Cover Letter modal: rapid double-click executes only 1 write and locks dialog
		const coverInput = container.querySelector(
			'input[aria-label="Cover letter file input for Primary Resume"]',
		) as HTMLInputElement | null;
		const nextCoverFile = new File(["Cover v2"], "cover-v2.txt", { type: "text/plain" });
		await act(async () => {
			if (coverInput) {
				Object.defineProperty(coverInput, "files", {
					value: [nextCoverFile],
					configurable: true,
				});
				coverInput.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		const confirmReplaceCoverBtn = Array.from(
			container.querySelector("dialog")?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Replace Cover Letter");
		expect(confirmReplaceCoverBtn).toBeDefined();
		await act(async () => {
			confirmReplaceCoverBtn?.click();
			confirmReplaceCoverBtn?.click();
		});
		await assertDialogLocked("Replacing...");
		expect(putCalls).toBe(1);
		expect(
			(
				container.querySelector(
					'button[aria-label="More options for Primary Resume"]',
				) as HTMLButtonElement | null
			)?.disabled,
		).toBe(true);
		expect(
			(
				container.querySelector(
					'button[aria-label="More options for Secondary Resume"]',
				) as HTMLButtonElement | null
			)?.disabled,
		).toBe(false);

		await act(async () => {
			resolvePut?.({
				key: "cover-var-1",
				fileName: "cover-v2.txt",
				mimeType: "text/plain",
				sizeBytes: 8,
				data: new TextEncoder().encode("Cover v2").buffer,
				updatedAt: new Date().toISOString(),
			});
		});
		await flushMicrotasks();
		expect(container.querySelector("dialog")).toBeNull();
		expect(putCalls).toBe(1);
		expect(setProfileCalls).toBe(1);
		await renderView();

		// 2. Remove Cover Letter modal: rapid double-click executes only 1 write and locks dialog
		await openCoverLetterOverflowMenu(container, "Primary Resume");
		const removeCoverItem = container.querySelector(
			'button[aria-label="Remove cover letter from Primary Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			removeCoverItem?.click();
		});
		const confirmRemoveCoverBtn = Array.from(
			container.querySelector("dialog")?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Remove");
		await act(async () => {
			confirmRemoveCoverBtn?.click();
			confirmRemoveCoverBtn?.click();
		});
		await assertDialogLocked("Removing...");
		expect(deleteCalls).toBe(1);
		await act(async () => {
			resolveDelete?.();
		});
		await flushMicrotasks();
		expect(container.querySelector("dialog")).toBeNull();
		expect(deleteCalls).toBe(1);
		expect(setProfileCalls).toBe(2);
		await renderView();

		// 3. Delete Resume Variant modal: rapid double-click executes only 1 write and locks dialog
		await openResumeOverflowMenu(container, "Primary Resume");
		const deleteItem = container.querySelector(
			'button[aria-label="Delete Primary Resume"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			deleteItem?.click();
		});
		const confirmDeleteBtn = Array.from(
			container.querySelector("dialog")?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Delete");
		await act(async () => {
			confirmDeleteBtn?.click();
			confirmDeleteBtn?.click();
		});
		await assertDialogLocked("Deleting...");
		expect(deleteCalls).toBe(2);
		await act(async () => {
			resolveDelete?.();
		});
		await flushMicrotasks();
		expect(container.querySelector("dialog")).toBeNull();
		expect(deleteCalls).toBe(2);
		expect(setProfileCalls).toBe(3);
	});
});
