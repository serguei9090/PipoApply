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
import { ResumeVaultView } from "../../src/features/vault/components/ResumeVaultView";
import { importResumeFile } from "../../src/features/vault/utils/resumeImport";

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

		// Enter rename mode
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

			// 1. Download button triggers download and revokes object URL
			const downloadBtn = container.querySelector(
				'button[aria-label="Download Staff Engineer PDF"]',
			) as HTMLButtonElement | null;
			expect(downloadBtn).not.toBeNull();
			await act(async () => {
				downloadBtn?.click();
			});
			await flushMicrotasks();

			expect(clickedDownloads).toEqual([{ href: "blob:mock-1", download: "staff.pdf" }]);
			expect(revokedUrls).toContain("blob:mock-1");

			// 2. Click-to-preview on variant name opens PDF iframe modal
			const titlePreviewBtn = Array.from(container.querySelectorAll("h3 button")).find((b) =>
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

		const confirmBtn = Array.from(container.querySelectorAll("button")).find(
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
});
