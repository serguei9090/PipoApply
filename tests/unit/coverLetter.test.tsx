import { afterEach, describe, expect, it } from "bun:test";
import { buildCoverLetterMessages } from "@/core/ai";
import {
	type ResumeFilePayload,
	buildCoverLetterFileName,
	buildCoverLetterPdfPayload,
	encodeCoverLetterPdfBytes,
	isAutoSaveEligibleField,
} from "@/core/engine";
import { PipoMessageSchema } from "@/core/messaging/protocol";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DetectedField,
	DetectedFieldSchema,
	ExtensionSettingsSchema,
} from "@/core/schema";
import { decodeBase64ChunksToBytes, localStore } from "@/core/storage";
import { Window } from "happy-dom";

function makeProfile(overrides: Partial<CandidateProfile> = {}): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Alex",
			lastName: "Chen",
			fullName: "Alex Chen",
			email: "alex@example.com",
			location: "San Francisco, CA",
		},
		experience: [
			{
				id: "exp-1",
				company: "Northstar Labs",
				title: "Senior Frontend Engineer",
				startDate: "2022-01",
				endDate: "",
				current: true,
				summary: "Led React and TypeScript platform architecture.",
				bullets: [
					"Migrated legacy dashboard to modular design system, reducing bundle size by 34%.",
				],
			},
		],
		eeo: {
			gender: "SENTINEL_GENDER_NONBINARY",
			hispanicLatino: "SENTINEL_HISPANIC_YES",
			race: "SENTINEL_RACE_ASIAN",
			veteranStatus: "SENTINEL_VETERAN_PROTECTED",
			disabilityStatus: "SENTINEL_DISABILITY_YES",
		},
		...overrides,
	});
}

function makeField(overrides: Partial<DetectedField> = {}): DetectedField {
	return DetectedFieldSchema.parse({
		fieldId: "field-1",
		frameId: 0,
		selector: "#cover_letter",
		kind: "textarea",
		label: "Cover Letter",
		normalizedLabel: "cover letter",
		name: "cover_letter",
		id: "cover_letter",
		placeholder: "",
		required: false,
		filled: false,
		currentValue: "",
		isEeo: false,
		isOpenEnded: true,
		maxLength: null,
		options: [],
		...overrides,
	});
}

describe("buildCoverLetterMessages", () => {
	it("strictly excludes profile.eeo demographic fields and grounds prompt in active variant and JD", () => {
		const profile = makeProfile();
		const messages = buildCoverLetterMessages({
			company: "Acme Corp",
			role: "Senior Frontend Engineer",
			jobDescription: "Build accessible React and TypeScript web applications.",
			tone: "balanced",
			variant: {
				name: "Frontend Variant",
				summary: "6 years building React and TypeScript systems",
				skills: ["React", "TypeScript", "Accessibility"],
				rawText: "Alex Chen — Senior Frontend Engineer at Northstar Labs.",
			},
			profile,
		});

		expect(messages).toHaveLength(2);
		const combined = `${messages[0]?.content ?? ""}\n${messages[1]?.content ?? ""}`;

		// EEO sentinel values must NEVER appear
		expect(combined).not.toContain("SENTINEL_GENDER_NONBINARY");
		expect(combined).not.toContain("SENTINEL_HISPANIC_YES");
		expect(combined).not.toContain("SENTINEL_RACE_ASIAN");
		expect(combined).not.toContain("SENTINEL_VETERAN_PROTECTED");
		expect(combined).not.toContain("SENTINEL_DISABILITY_YES");
		expect(combined).not.toContain('"eeo"');

		// Grounded context
		expect(combined).toContain("Acme Corp");
		expect(combined).toContain("Senior Frontend Engineer");
		expect(combined).toContain("Frontend Variant");
		expect(combined).toContain("Build accessible React and TypeScript web applications.");
		expect(combined).toContain("three-paragraph first-person cover letter");
		expect(combined).toContain("placeholder");
		expect(combined).toContain("Balanced");
	});

	it("switches prompt guidance when tone is concise", () => {
		const messages = buildCoverLetterMessages({
			company: "Acme Corp",
			role: "Frontend Engineer",
			tone: "concise",
			profile: makeProfile(),
		});

		expect(messages[1]?.content).toContain("Tone: Concise");
		expect(messages[1]?.content).toContain("130-180 words");
	});
});

describe("coverLetterPdf client-side PDF encoder", () => {
	it("builds clean filenames from candidate and company names", () => {
		expect(buildCoverLetterFileName("Alex Chen", "Acme Corp.")).toBe(
			"Alex_Chen_Acme_Corp_Cover_Letter.pdf",
		);
		expect(buildCoverLetterFileName("José García", "Stripe")).toBe(
			"Jose_Garcia_Stripe_Cover_Letter.pdf",
		);
		expect(buildCoverLetterFileName("", "")).toBe("Cover_Letter.pdf");
	});

	it("encodes a valid single-page PDF 1.4 document with exact xref offsets and escaped characters", () => {
		const draft = [
			"Dear Acme Corp Hiring Team,",
			"",
			"I am excited to apply for Senior Frontend Engineer (React/TypeScript) — I've built “fast” UIs with \\zero\\ regressions.",
			"",
			"Thank you for your time and consideration.",
		].join("\n");

		const bytes = encodeCoverLetterPdfBytes(draft);
		const text = new TextDecoder("latin1").decode(bytes);

		expect(text.startsWith("%PDF-1.4\n")).toBe(true);
		expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
		expect(text).toContain("/Type /Catalog /Pages 2 0 R");
		expect(text).toContain("/Type /Pages /Kids [4 0 R] /Count 1");
		expect(text).toContain("/BaseFont /Helvetica /Encoding /WinAnsiEncoding");
		// Escaped parentheses and backslashes
		expect(text).toContain("\\(React/TypeScript\\)");
		expect(text).toContain("\\\\zero\\\\");

		// Verify xref offsets point directly to each object header
		const xrefMatch = text.match(/xref\n0 (\d+)\n([\s\S]*?)\ntrailer/);
		expect(xrefMatch).not.toBeNull();
		const xrefLines = (xrefMatch?.[2] ?? "").split("\n");
		// Entry 1 should point to "1 0 obj"
		const obj1Offset = Number.parseInt((xrefLines[1] ?? "").slice(0, 10), 10);
		expect(text.slice(obj1Offset, obj1Offset + 7)).toBe("1 0 obj");
	});

	it("paginates long cover letters into multiple PDF pages", () => {
		const longParagraph =
			"Over the past six years I have architected high-throughput web applications with React, TypeScript, and resilient state management.";
		const longText = Array.from({ length: 30 }, () => longParagraph).join("\n\n");

		const bytes = encodeCoverLetterPdfBytes(longText);
		const text = new TextDecoder("latin1").decode(bytes);

		expect(text).toContain("/Count 3");
		expect(text).toContain("/Kids [4 0 R 6 0 R 8 0 R]");
	});

	it("builds a ResumeFilePayload whose base64Chunks decode back to valid PDF bytes", () => {
		const payload = buildCoverLetterPdfPayload("Dear Hiring Team,\n\nThank you.", {
			candidateName: "Alex Chen",
			company: "Acme Corp",
		});

		expect(payload.fileName).toBe("Alex_Chen_Acme_Corp_Cover_Letter.pdf");
		expect(payload.mimeType).toBe("application/pdf");
		expect(payload.base64Chunks.length).toBeGreaterThan(0);

		const decoded = decodeBase64ChunksToBytes(payload.base64Chunks);
		const header = new TextDecoder("latin1").decode(decoded.subarray(0, 8));
		expect(header).toBe("%PDF-1.4");
	});
});

describe("protocol schemas for cover letter messages", () => {
	it("parses ASK_AI_COVER_LETTER and ATTACH_GENERATED_FILE messages", () => {
		const askParsed = PipoMessageSchema.safeParse({
			type: "ASK_AI_COVER_LETTER",
			company: "Acme Corp",
			role: "Frontend Engineer",
			jobDescription: "React and TypeScript",
		});
		expect(askParsed.success).toBe(true);
		if (askParsed.success && askParsed.data.type === "ASK_AI_COVER_LETTER") {
			expect(askParsed.data.tone).toBe("balanced");
		}

		const attachParsed = PipoMessageSchema.safeParse({
			type: "ATTACH_GENERATED_FILE",
			fileName: "Alex_Chen_Acme_Corp_Cover_Letter.pdf",
			base64Chunks: ["JVBERi0xLjQK"],
		});
		expect(attachParsed.success).toBe(true);
		if (attachParsed.success && attachParsed.data.type === "ATTACH_GENERATED_FILE") {
			expect(attachParsed.data.targetKind).toBe("cover_letter");
			expect(attachParsed.data.mimeType).toBe("application/pdf");
		}
	});
});

describe("FieldAssistantCard and auto-save exclusion for cover letters", () => {
	it("shows optional cover letter text boxes in FieldAssistantCard while keeping auto-save excluded", async () => {
		const { isCustomAssistantField } = await import("@/entrypoints/sidepanel/FieldAssistantCard");

		const coverTextarea = makeField({
			kind: "textarea",
			label: "Cover Letter (Optional)",
			normalizedLabel: "cover letter optional",
			required: false,
		});
		const coverFile = makeField({
			kind: "file",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
			required: false,
		});
		const firstNameField = makeField({
			kind: "text",
			label: "First Name",
			normalizedLabel: "first name",
			required: false,
		});

		expect(isCustomAssistantField(coverTextarea)).toBe(true);
		expect(isCustomAssistantField(coverFile)).toBe(false);
		expect(isCustomAssistantField(firstNameField)).toBe(false);

		// Global Answer Dictionary auto-save MUST continue to reject cover letter labels
		expect(
			isAutoSaveEligibleField(
				coverTextarea,
				"Dear Acme Corp Hiring Team, I am excited to apply for this role.",
				{ company: "Acme Corp" },
			),
		).toBe(false);
		expect(isAutoSaveEligibleField(coverTextarea, "Generic short text without company name.")).toBe(
			false,
		);
	});
});

describe("content script ATTACH_GENERATED_FILE & CoverLetterCard UI", () => {
	let win: Window | null = null;
	const savedGlobals: Record<string, unknown> = {};
	const globalKeys = [
		"window",
		"document",
		"navigator",
		"HTMLElement",
		"HTMLInputElement",
		"HTMLTextAreaElement",
		"HTMLButtonElement",
		"HTMLSelectElement",
		"HTMLFormElement",
		"Element",
		"Node",
		"Event",
		"MouseEvent",
		"KeyboardEvent",
		"File",
		"DataTransfer",
		"Blob",
		"URL",
		"chrome",
		"IS_REACT_ACT_ENVIRONMENT",
	] as const;

	function setupDom(html: string, url = "https://boards.greenhouse.io/acme/jobs/123"): Window {
		for (const key of globalKeys) {
			savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
		}
		const happyWin = new Window({ url });
		happyWin.document.write(html);
		happyWin.document.close();

		const g = globalThis as Record<string, unknown>;
		g.window = happyWin;
		g.document = happyWin.document;
		g.navigator = happyWin.navigator;
		g.HTMLElement = happyWin.HTMLElement;
		g.HTMLInputElement = happyWin.HTMLInputElement;
		g.HTMLTextAreaElement = happyWin.HTMLTextAreaElement;
		g.HTMLButtonElement = happyWin.HTMLButtonElement;
		g.HTMLSelectElement = happyWin.HTMLSelectElement;
		g.HTMLFormElement = happyWin.HTMLFormElement;
		g.Element = happyWin.Element;
		g.Node = happyWin.Node;
		g.Event = happyWin.Event;
		g.MouseEvent = happyWin.MouseEvent;
		g.KeyboardEvent = happyWin.KeyboardEvent;
		g.File = happyWin.File;
		g.DataTransfer = happyWin.DataTransfer;
		g.IS_REACT_ACT_ENVIRONMENT = true;
		win = happyWin;
		return happyWin;
	}

	afterEach(async () => {
		if (win) {
			win.dispatchEvent(new win.Event("pagehide"));
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
		await localStore.clear();
		if (win) {
			await win.close();
			win = null;
		}
		const g = globalThis as Record<string, unknown>;
		for (const key of globalKeys) {
			if (savedGlobals[key] === undefined) {
				delete g[key];
			} else {
				g[key] = savedGlobals[key];
			}
		}
		await localStore.clear();
	});

	it("attaches generated cover letter PDF to a detected file input via ATTACH_GENERATED_FILE", async () => {
		const happyWin = setupDom(`
			<!doctype html>
			<html>
				<body>
					<h1>Senior Frontend Engineer</h1>
					<form>
						<label for="resume_file">Resume/CV</label>
						<input id="resume_file" name="resume" type="file" />
						<label for="cover_letter_file">Cover Letter</label>
						<input id="cover_letter_file" name="cover_letter" type="file" />
					</form>
				</body>
			</html>
		`);

		type MessageListener = (
			msg: unknown,
			sender: unknown,
			sendResponse: (res?: unknown) => void,
		) => boolean | undefined;
		const listeners: MessageListener[] = [];

		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-ext-id",
				onMessage: {
					addListener: (fn: MessageListener) => {
						listeners.push(fn);
					},
				},
				sendMessage: async () => ({ ok: true, frameId: 0 }),
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
				},
				onChanged: {
					addListener: () => {},
				},
			},
		};

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
		const { initContentScript } = await import("@/entrypoints/content");
		initContentScript();

		const payload = buildCoverLetterPdfPayload(
			"Dear Acme Corp Hiring Team,\n\nExcited to apply for the Senior Frontend Engineer role.",
			{ candidateName: "Alex Chen", company: "Acme Corp" },
		);

		const response = await new Promise<Record<string, unknown>>((resolve) => {
			for (const listener of listeners) {
				listener(
					{
						type: "ATTACH_GENERATED_FILE",
						targetKind: "cover_letter",
						fileName: payload.fileName,
						mimeType: payload.mimeType,
						base64Chunks: payload.base64Chunks,
					},
					{},
					(res) => resolve((res ?? {}) as Record<string, unknown>),
				);
			}
		});

		expect(response.ok).toBe(true);
		expect(response.fileName).toBe("Alex_Chen_Acme_Corp_Cover_Letter.pdf");

		const coverInput = happyWin.document.getElementById(
			"cover_letter_file",
		) as unknown as HTMLInputElement;
		expect(coverInput.files?.length).toBe(1);
		expect(coverInput.files?.[0]?.name).toBe("Alex_Chen_Acme_Corp_Cover_Letter.pdf");
		expect(coverInput.files?.[0]?.type).toBe("application/pdf");

		// Resume input must remain untouched
		const resumeInput = happyWin.document.getElementById(
			"resume_file",
		) as unknown as HTMLInputElement;
		expect(resumeInput.files?.length ?? 0).toBe(0);
	});

	it("force-replaces cover letter PDF bytes on re-attach with the same deterministic filename without touching resume", async () => {
		const happyWin = setupDom(`
			<!doctype html>
			<html>
				<body>
					<h1>Senior Frontend Engineer</h1>
					<form>
						<label for="resume_file">Resume/CV</label>
						<input id="resume_file" name="resume" type="file" />
						<label for="cover_letter_file">Cover Letter</label>
						<input id="cover_letter_file" name="cover_letter" type="file" />
					</form>
				</body>
			</html>
		`);

		type MessageListener = (
			msg: unknown,
			sender: unknown,
			sendResponse: (res?: unknown) => void,
		) => boolean | undefined;
		const listeners: MessageListener[] = [];

		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-ext-id",
				onMessage: {
					addListener: (fn: MessageListener) => {
						listeners.push(fn);
					},
				},
				sendMessage: async () => ({ ok: true, frameId: 0 }),
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
				},
				onChanged: {
					addListener: () => {},
				},
			},
		};

		const { initContentScript } = await import("@/entrypoints/content");
		initContentScript();

		const sendAttach = (payload: ResumeFilePayload) =>
			new Promise<Record<string, unknown>>((resolve) => {
				for (const listener of listeners) {
					listener(
						{
							type: "ATTACH_GENERATED_FILE",
							targetKind: "cover_letter",
							fileName: payload.fileName,
							mimeType: payload.mimeType,
							base64Chunks: payload.base64Chunks,
						},
						{},
						(res) => resolve((res ?? {}) as Record<string, unknown>),
					);
				}
			});

		const firstPayload = buildCoverLetterPdfPayload(
			"Dear Acme Corp Hiring Team,\n\nInitial draft paragraph for the role.",
			{ candidateName: "Alex Chen", company: "Acme Corp" },
		);
		const firstResponse = await sendAttach(firstPayload);
		expect(firstResponse.ok).toBe(true);
		expect(firstResponse.status).toBe("attached");

		const coverInput = happyWin.document.getElementById(
			"cover_letter_file",
		) as unknown as HTMLInputElement;
		const firstBytes = await coverInput.files?.[0]?.text();
		expect(firstBytes).toContain("Initial draft paragraph for the role.");

		// Edit draft text and re-attach with the same deterministic filename
		const editedPayload = buildCoverLetterPdfPayload(
			"Dear Acme Corp Hiring Team,\n\nRevised draft highlighting TypeScript systems.",
			{ candidateName: "Alex Chen", company: "Acme Corp" },
		);
		expect(editedPayload.fileName).toBe(firstPayload.fileName);

		const secondResponse = await sendAttach(editedPayload);
		expect(secondResponse.ok).toBe(true);
		expect(secondResponse.status).toBe("attached");
		expect(secondResponse.fileName).toBe("Alex_Chen_Acme_Corp_Cover_Letter.pdf");

		expect(coverInput.files?.length).toBe(1);
		expect(coverInput.files?.[0]?.name).toBe("Alex_Chen_Acme_Corp_Cover_Letter.pdf");
		const updatedBytes = await coverInput.files?.[0]?.text();
		expect(updatedBytes).toContain("Revised draft highlighting TypeScript systems.");
		expect(updatedBytes).not.toBe(firstBytes);

		// Resume input must remain untouched
		const resumeInput = happyWin.document.getElementById(
			"resume_file",
		) as unknown as HTMLInputElement;
		expect(resumeInput.files?.length ?? 0).toBe(0);
	});

	it("clears unmounted cover letter chip and re-attaches without clearing the resume chip", async () => {
		const happyWin = setupDom(`
			<!doctype html>
			<html>
				<body>
					<h1>Senior Frontend Engineer</h1>
					<form>
						<div class="field" id="resume_section">
							<label>Resume/CV</label>
							<div class="attachment-chip" id="resume_chip">
								<span>Alex_Resume.pdf</span>
								<button type="button" id="remove_resume" aria-label="Remove resume">×</button>
							</div>
						</div>
						<div class="field" id="cover_letter_section">
							<label>Cover Letter</label>
							<div class="attachment-chip" id="cover_chip">
								<span>Alex_Chen_Acme_Corp_Cover_Letter.pdf</span>
								<button type="button" id="remove_cover" aria-label="Remove cover letter">×</button>
							</div>
						</div>
					</form>
				</body>
			</html>
		`);

		let resumeRemoveClicks = 0;
		const removeResumeBtn = happyWin.document.getElementById("remove_resume");
		removeResumeBtn?.addEventListener("click", () => {
			resumeRemoveClicks += 1;
		});

		let coverRemoveClicks = 0;
		const removeCoverBtn = happyWin.document.getElementById("remove_cover");
		removeCoverBtn?.addEventListener("click", () => {
			coverRemoveClicks += 1;
			const section = happyWin.document.getElementById("cover_letter_section");
			const chip = happyWin.document.getElementById("cover_chip");
			chip?.remove();
			if (section) {
				const newInput = happyWin.document.createElement("input");
				newInput.id = "cover_letter_file";
				newInput.name = "cover_letter";
				newInput.type = "file";
				section.appendChild(newInput);
			}
		});

		type MessageListener = (
			msg: unknown,
			sender: unknown,
			sendResponse: (res?: unknown) => void,
		) => boolean | undefined;
		const listeners: MessageListener[] = [];

		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-ext-id",
				onMessage: {
					addListener: (fn: MessageListener) => {
						listeners.push(fn);
					},
				},
				sendMessage: async () => ({ ok: true, frameId: 0 }),
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
				},
				onChanged: {
					addListener: () => {},
				},
			},
		};

		const { initContentScript } = await import("@/entrypoints/content");
		initContentScript();

		const payload = buildCoverLetterPdfPayload(
			"Dear Acme Corp Hiring Team,\n\nRemounted cover letter PDF content.",
			{ candidateName: "Alex Chen", company: "Acme Corp" },
		);

		const response = await new Promise<Record<string, unknown>>((resolve) => {
			for (const listener of listeners) {
				listener(
					{
						type: "ATTACH_GENERATED_FILE",
						targetKind: "cover_letter",
						fileName: payload.fileName,
						mimeType: payload.mimeType,
						base64Chunks: payload.base64Chunks,
					},
					{},
					(res) => resolve((res ?? {}) as Record<string, unknown>),
				);
			}
		});

		expect(response.ok).toBe(true);
		expect(response.status).toBe("attached");
		expect(coverRemoveClicks).toBe(1);
		expect(resumeRemoveClicks).toBe(0);
		expect(happyWin.document.getElementById("resume_chip")).not.toBeNull();

		const coverInput = happyWin.document.getElementById(
			"cover_letter_file",
		) as unknown as HTMLInputElement;
		expect(coverInput).not.toBeNull();
		expect(coverInput.files?.length).toBe(1);
		expect(coverInput.files?.[0]?.name).toBe("Alex_Chen_Acme_Corp_Cover_Letter.pdf");
		expect(await coverInput.files?.[0]?.text()).toContain("Remounted cover letter PDF content.");
	});

	it("renders CoverLetterCard with tone toggles, generation, Attach as PDF, Fill Text Box, and Configure AI", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		let generatedTone = "";
		let attachedPayload: ResumeFilePayload | null = null;
		let filledText = "";
		let openedAiSettings = false;

		const sampleDraft =
			"Dear Acme Corp Hiring Team,\n\nI am excited to apply for the Senior Frontend Engineer role.";

		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					candidateName: "Alex Chen",
					aiConfigured: true,
					hasActiveTab: true,
					defaultExpanded: true,
					onGenerate: async (tone) => {
						generatedTone = tone;
						return { ok: true, text: sampleDraft };
					},
					onAttachPdf: async (payload) => {
						attachedPayload = payload;
						return { ok: true };
					},
					onFillTextBox: async (text) => {
						filledText = text;
						return { ok: true };
					},
					onOpenAiSettings: () => {
						openedAiSettings = true;
					},
				}),
			);
		});

		// Switch tone to Concise
		const conciseBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Concise",
		);
		expect(conciseBtn).toBeDefined();
		await act(async () => {
			conciseBtn?.click();
		});

		// Click Generate Cover Letter
		const generateBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Generate Cover Letter"),
		);
		expect(generateBtn).toBeDefined();
		await act(async () => {
			generateBtn?.click();
		});

		expect(generatedTone).toBe("concise");
		const editor = container.querySelector<HTMLTextAreaElement>(
			'textarea[aria-label="Cover letter editor"]',
		);
		expect(editor?.value).toBe(sampleDraft);

		// Word count is displayed
		const wordCountEl = container.querySelector('[data-testid="cover-letter-words"]');
		expect(wordCountEl?.textContent).toBe("16 words");

		// Click Attach as PDF
		const attachBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Attach as PDF"),
		);
		expect(attachBtn).toBeDefined();
		await act(async () => {
			attachBtn?.click();
		});
		expect(attachedPayload).not.toBeNull();
		expect((attachedPayload as unknown as ResumeFilePayload).fileName).toBe(
			"Alex_Chen_Acme_Corp_Cover_Letter.pdf",
		);

		// Click Fill Text Box
		const fillBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Fill Text Box"),
		);
		expect(fillBtn).toBeDefined();
		await act(async () => {
			fillBtn?.click();
		});
		expect(filledText).toBe(sampleDraft);

		// Re-render unconfigured state -> shows Configure AI button
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					candidateName: "Alex Chen",
					aiConfigured: false,
					hasActiveTab: true,
					defaultExpanded: true,
					onGenerate: async () => ({ ok: false }),
					onAttachPdf: async () => ({ ok: false }),
					onFillTextBox: async () => ({ ok: false }),
					onOpenAiSettings: () => {
						openedAiSettings = true;
					},
				}),
			);
		});

		const configBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Configure AI",
		);
		expect(configBtn).toBeDefined();
		await act(async () => {
			configBtn?.click();
		});
		expect(openedAiSettings).toBe(true);

		await act(async () => {
			root.unmount();
		});
	});
});
