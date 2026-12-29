import { afterEach, describe, expect, it } from "bun:test";
import { buildCoverLetterMessages } from "@/core/ai";
import {
	type ResumeFilePayload,
	buildCoverLetterFileName,
	buildCoverLetterPdfPayloadWithReport,
	encodeCoverLetterPdfWithReport,
	findUnsupportedPdfCharacters,
	isAutoSaveEligibleField,
} from "@/core/engine";
import { PipoMessageSchema } from "@/core/messaging/protocol";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DetectedField,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	FrameScanSummarySchema,
	HistoryStoreSchema,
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
			country: "United States",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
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

// Adobe Helvetica AFM glyph advance widths (1/1000 em) for printable ASCII 0x20..0x7E
const HELVETICA_ASCII_WIDTHS_AFM: readonly number[] = [
	// 0x20-0x2F
	278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
	// 0x30-0x3F
	556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
	// 0x40-0x4F
	1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
	// 0x50-0x5F
	667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
	// 0x60-0x6F
	333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
	// 0x70-0x7E
	556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

function measureHelvetica11PtWidth(text: string): number {
	let afmUnits = 0;
	for (const ch of text) {
		const cp = ch.codePointAt(0) ?? 0x3f;
		afmUnits += HELVETICA_ASCII_WIDTHS_AFM[cp - 0x20] ?? 556;
	}
	return (afmUnits * 11) / 1000;
}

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

		const bytes = encodeCoverLetterPdfWithReport(draft).bytes;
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

		const bytes = encodeCoverLetterPdfWithReport(longText).bytes;
		const text = new TextDecoder("latin1").decode(bytes);

		expect(text).toContain("/Count 3");
		expect(text).toContain("/Kids [4 0 R 6 0 R 8 0 R]");
	});

	it("builds a ResumeFilePayload whose base64Chunks decode back to valid PDF bytes", () => {
		const payload = buildCoverLetterPdfPayloadWithReport("Dear Hiring Team,\n\nThank you.", {
			candidateName: "Alex Chen",
			company: "Acme Corp",
		}).payload;

		expect(payload.fileName).toBe("Alex_Chen_Acme_Corp_Cover_Letter.pdf");
		expect(payload.mimeType).toBe("application/pdf");
		expect(payload.base64Chunks.length).toBeGreaterThan(0);

		const decoded = decodeBase64ChunksToBytes(payload.base64Chunks);
		const header = new TextDecoder("latin1").decode(decoded.subarray(0, 8));
		expect(header).toBe("%PDF-1.4");
	});

	it("normalizes NFD accents to NFC and encodes all WinAnsi 0x80-0x9F characters to exact PDF bytes without '?'", () => {
		const winAnsiEntries: Array<[string, number]> = [
			["\u20AC", 0x80], // €
			["\u201A", 0x82], // ‚
			["\u0192", 0x83], // ƒ
			["\u201E", 0x84], // „
			["\u2026", 0x85], // …
			["\u2020", 0x86], // †
			["\u2021", 0x87], // ‡
			["\u02C6", 0x88], // ˆ
			["\u2030", 0x89], // ‰
			["\u0160", 0x8a], // Š
			["\u2039", 0x8b], // ‹
			["\u0152", 0x8c], // Œ
			["\u017D", 0x8e], // Ž
			["\u2018", 0x91], // ‘
			["\u2019", 0x92], // ’
			["\u201C", 0x93], // “
			["\u201D", 0x94], // ”
			["\u2022", 0x95], // •
			["\u2013", 0x96], // –
			["\u2014", 0x97], // —
			["\u02DC", 0x98], // ˜
			["\u2122", 0x99], // ™
			["\u0161", 0x9a], // š
			["\u203A", 0x9b], // ›
			["\u0153", 0x9c], // œ
			["\u017E", 0x9e], // ž
			["\u0178", 0x9f], // Ÿ
		];

		const allWinAnsiLine = winAnsiEntries.map(([ch]) => ch).join("");
		const nfdLine = "Jose\u0301 re\u0301sume\u0301 na\u0308ive fac\u0327ade";
		const pdfBytes = encodeCoverLetterPdfWithReport(`${allWinAnsiLine}\n\n${nfdLine}`).bytes;
		// Decode 1:1 byte-to-charCode (TextDecoder("latin1") aliases windows-1252 and remaps 0x80-0x9F)
		const rawBinary = Array.from(pdfBytes, (b) => String.fromCharCode(b)).join("");

		// Extract the rendered literal string payloads from the content stream
		const tjMatches = Array.from(rawBinary.matchAll(/\(([^)]*)\) Tj/g)).map((m) => m[1] ?? "");
		expect(tjMatches).toHaveLength(2);

		const winAnsiEncoded = tjMatches[0] ?? "";
		expect(winAnsiEncoded).not.toContain("?");
		expect(winAnsiEncoded.length).toBe(winAnsiEntries.length);
		for (let i = 0; i < winAnsiEntries.length; i += 1) {
			const expectedByte = winAnsiEntries[i]?.[1] ?? -1;
			expect(winAnsiEncoded.charCodeAt(i)).toBe(expectedByte);
		}

		const nfdEncoded = tjMatches[1] ?? "";
		expect(nfdEncoded).not.toContain("?");
		// José (0xE9), résumé (0xE9), näive (0xEB), façade (0xE7)
		expect(nfdEncoded).toBe("Jos\xe9 r\xe9sum\xe9 n\xe4ive fa\xe7ade");
	});

	it("wraps wide uppercase glyphs (W, M) and long URLs within 468pt in 11pt Helvetica", () => {
		const wideW = "W".repeat(70);
		const wideM = "M".repeat(70);
		const longUrl =
			"https://portfolio.example.com/engineering/projects/2026/distributed-systems-architecture-case-study-with-benchmarks-and-diagrams";
		const narrowI = "i".repeat(120);

		const pdfBytes = encodeCoverLetterPdfWithReport(
			`${wideW}\n\n${wideM}\n\n${longUrl}\n\n${narrowI}`,
		).bytes;
		const latin1 = new TextDecoder("latin1").decode(pdfBytes);

		const renderedLines = Array.from(latin1.matchAll(/\(([^)]*)\) Tj/g)).map((m) => m[1] ?? "");
		// Every rendered line must stay within 468pt usable width
		expect(renderedLines.length).toBeGreaterThanOrEqual(6);
		for (const line of renderedLines) {
			expect(measureHelvetica11PtWidth(line)).toBeLessThanOrEqual(468);
		}

		// Wide 'W' (944 units => 10.384pt each) fits at most 45 per line, so 70 W's wrap to 2 lines
		const wLines = renderedLines.filter((l) => /^W+$/.test(l));
		expect(wLines).toHaveLength(2);
		expect(wLines[0]?.length).toBe(45);
		expect(wLines[1]?.length).toBe(25);

		// Wide 'M' (833 units => 9.163pt each) fits at most 51 per line, so 70 M's wrap to 2 lines
		const mLines = renderedLines.filter((l) => /^M+$/.test(l));
		expect(mLines).toHaveLength(2);
		expect(mLines[0]?.length).toBe(51);
		expect(mLines[1]?.length).toBe(19);

		// Long URL is split across multiple lines and reconstructs intact
		const urlLines = renderedLines.filter(
			(l) => !/^W+$/.test(l) && !/^M+$/.test(l) && !/^i+$/.test(l),
		);
		expect(urlLines.length).toBeGreaterThanOrEqual(2);
		expect(urlLines.join("")).toBe(longUrl);

		// Narrow 'i' (222 units => 2.442pt each): 120 i's = 293.04pt <= 468pt, stays on 1 line
		const iLines = renderedLines.filter((l) => /^i+$/.test(l));
		expect(iLines).toHaveLength(1);
		expect(iLines[0]?.length).toBe(120);
	});

	it("detects unsupported Cyrillic, CJK, Arabic, Latin Extended, and emoji characters via findUnsupportedPdfCharacters", () => {
		// Valid ASCII, Latin-1, NFD accents, and WinAnsi 0x80-0x9F symbols produce an empty list
		expect(
			findUnsupportedPdfCharacters("Dear Jose\u0301, our €120k™ Œuvre — “ready” • 5‰… ŠšŽžŸƒ†‡‹›!"),
		).toEqual([]);

		// Cyrillic, CJK, Arabic, Latin Extended, and emoji are detected and deduplicated
		expect(findUnsupportedPdfCharacters("Hello Привет Привет")).toEqual([
			"П",
			"р",
			"и",
			"в",
			"е",
			"т",
		]);
		expect(findUnsupportedPdfCharacters("Tokyo 東京 2026")).toEqual(["東", "京"]);
		expect(findUnsupportedPdfCharacters("Greeting: مرحبا")).toEqual(["م", "ر", "ح", "ب", "ا"]);
		expect(findUnsupportedPdfCharacters("Shipped 🚀 fast 🚀 with Łukasz")).toEqual(["🚀", "Ł"]);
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

		const payload = buildCoverLetterPdfPayloadWithReport(
			"Dear Acme Corp Hiring Team,\n\nExcited to apply for the Senior Frontend Engineer role.",
			{ candidateName: "Alex Chen", company: "Acme Corp" },
		).payload;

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

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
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

		const firstPayload = buildCoverLetterPdfPayloadWithReport(
			"Dear Acme Corp Hiring Team,\n\nInitial draft paragraph for the role.",
			{ candidateName: "Alex Chen", company: "Acme Corp" },
		).payload;
		const firstResponse = await sendAttach(firstPayload);
		expect(firstResponse.ok).toBe(true);
		expect(firstResponse.status).toBe("attached");

		const coverInput = happyWin.document.getElementById(
			"cover_letter_file",
		) as unknown as HTMLInputElement;
		const firstBytes = await coverInput.files?.[0]?.text();
		expect(firstBytes).toContain("Initial draft paragraph for the role.");

		// Edit draft text and re-attach with the same deterministic filename
		const editedPayload = buildCoverLetterPdfPayloadWithReport(
			"Dear Acme Corp Hiring Team,\n\nRevised draft highlighting TypeScript systems.",
			{ candidateName: "Alex Chen", company: "Acme Corp" },
		).payload;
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

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
		const { initContentScript } = await import("@/entrypoints/content");
		initContentScript();

		const payload = buildCoverLetterPdfPayloadWithReport(
			"Dear Acme Corp Hiring Team,\n\nRemounted cover letter PDF content.",
			{ candidateName: "Alex Chen", company: "Acme Corp" },
		).payload;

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
		const fileField = makeField({
			fieldId: "cover-file-1",
			kind: "file",
			selector: "#cover_letter_file",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
		});
		const textField = makeField({
			fieldId: "cover-text-1",
			kind: "textarea",
			selector: "#cover_letter_text",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
		});

		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					candidateName: "Alex Chen",
					aiConfigured: true,
					hasActiveTab: true,
					coverLetterFileField: fileField,
					coverLetterTextField: textField,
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
		expect(editor?.className).not.toContain("outline-none");
		expect(editor?.className).toContain("focus-visible:outline-2");
		expect(editor?.className).toContain("focus-visible:outline-offset-0");
		expect(editor?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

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

		// Re-render unconfigured state -> shows Configure AI button with indigo AI tokens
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

	it("adapts delivery buttons to detected cover letter fields (file-only, text-only, neither)", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		const fileField = makeField({
			fieldId: "cover-file-only",
			kind: "file",
			selector: "#cover_file",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
		});
		const textField = makeField({
			fieldId: "cover-text-only",
			kind: "textarea",
			selector: "#cover_text",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
		});

		const baseProps = {
			company: "Acme Corp",
			role: "Senior Frontend Engineer",
			candidateName: "Alex Chen",
			aiConfigured: true,
			hasActiveTab: true,
			defaultExpanded: true,
			onGenerate: async () => ({ ok: true, text: "Dear Hiring Team,\n\nHello world." }),
			onAttachPdf: async () => ({ ok: true }),
			onFillTextBox: async () => ({ ok: true }),
			onOpenAiSettings: () => {},
		};

		// 1. File field only -> Attach as PDF primary, no Fill Text Box
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					...baseProps,
					coverLetterFileField: fileField,
					coverLetterTextField: null,
				}),
			);
		});
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.includes("Generate Cover Letter"))
				?.click();
		});

		const buttonsFileOnly = Array.from(container.querySelectorAll("button"));
		const attachOnlyBtn = buttonsFileOnly.find((b) => b.textContent?.includes("Attach as PDF"));
		const fillMissingBtn = buttonsFileOnly.find((b) => b.textContent?.includes("Fill Text Box"));
		expect(attachOnlyBtn).toBeDefined();
		expect(attachOnlyBtn?.disabled).toBe(false);
		expect(attachOnlyBtn?.className).toContain("bg-brand");
		expect(fillMissingBtn).toBeUndefined();

		// 2. Text field only -> Fill Text Box primary, no Attach as PDF
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					...baseProps,
					coverLetterFileField: null,
					coverLetterTextField: textField,
				}),
			);
		});
		const buttonsTextOnly = Array.from(container.querySelectorAll("button"));
		const fillOnlyBtn = buttonsTextOnly.find((b) => b.textContent?.includes("Fill Text Box"));
		const attachMissingBtn = buttonsTextOnly.find((b) => b.textContent?.includes("Attach as PDF"));
		expect(fillOnlyBtn).toBeDefined();
		expect(fillOnlyBtn?.disabled).toBe(false);
		expect(fillOnlyBtn?.className).toContain("bg-brand");
		expect(attachMissingBtn).toBeUndefined();

		// 3. Neither field -> Copy (primary) and Download PDF with quiet status note, no page-delivery buttons
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					...baseProps,
					coverLetterFileField: null,
					coverLetterTextField: null,
				}),
			);
		});
		const buttonsNeither = Array.from(container.querySelectorAll("button"));
		expect(buttonsNeither.find((b) => b.textContent?.includes("Attach as PDF"))).toBeUndefined();
		expect(buttonsNeither.find((b) => b.textContent?.includes("Fill Text Box"))).toBeUndefined();
		const copyBtns = buttonsNeither.filter((b) => b.textContent?.trim() === "Copy");
		const downloadBtns = buttonsNeither.filter((b) => b.textContent?.trim() === "Download PDF");
		expect(copyBtns).toHaveLength(1);
		expect(copyBtns[0]?.className).toContain("bg-brand");
		expect(downloadBtns).toHaveLength(1);
		expect(container.textContent).toContain("No cover letter field detected on this page.");

		await act(async () => {
			root.unmount();
		});
	});

	it("preserves Copied icon contrast, icon sizing, and grid vs fullWidth classes across delivery modes", async () => {
		const win = setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		let copiedText = "";
		Object.defineProperty(win.navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					copiedText = text;
				},
			},
		});

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		const fileField = makeField({
			fieldId: "cover-file-copy-test",
			kind: "file",
			selector: "#cover_file",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
		});

		const baseProps = {
			company: "Acme Corp",
			role: "Senior Frontend Engineer",
			candidateName: "Alex Chen",
			aiConfigured: true,
			hasActiveTab: true,
			defaultExpanded: true,
			onGenerate: async () => ({ ok: true, text: "Dear Hiring Team,\n\nCopy test draft." }),
			onAttachPdf: async () => ({ ok: true }),
			onFillTextBox: async () => ({ ok: true }),
			onOpenAiSettings: () => {},
		};

		// 1. File-only mode: fullWidth Attach as PDF + compact secondary Copy/Download PDF
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					...baseProps,
					coverLetterFileField: fileField,
					coverLetterTextField: null,
				}),
			);
		});
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.includes("Generate Cover Letter"))
				?.click();
		});

		const attachBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Attach as PDF"),
		);
		expect(attachBtn?.className).toContain("w-full");
		expect(attachBtn?.className).not.toContain("min-w-0");

		const compactCopyBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Copy",
		);
		const compactDownloadBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Download PDF",
		);
		expect(compactCopyBtn).toBeDefined();
		expect(compactCopyBtn?.className).toContain("min-h-6");
		expect(compactCopyBtn?.className).not.toContain("min-w-0");
		expect(compactDownloadBtn?.className).toContain("min-h-6");
		expect(compactDownloadBtn?.className).not.toContain("min-w-0");

		await act(async () => {
			compactCopyBtn?.click();
		});
		expect(copiedText).toBe("Dear Hiring Team,\n\nCopy test draft.");

		const compactCopiedBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Copied",
		);
		const compactCheckSvg = compactCopiedBtn?.querySelector("svg");
		expect(compactCheckSvg?.getAttribute("class")).toContain("h-3 w-3");
		expect(compactCheckSvg?.getAttribute("class")).toContain("text-[var(--color-success)]");

		// 2. Fallback (no field) mode: primary Copy + secondary Download PDF in 2-col grid, no success color on Check
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					...baseProps,
					coverLetterFileField: null,
					coverLetterTextField: null,
				}),
			);
		});

		const primaryCopiedBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Copied",
		);
		const primaryDownloadBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Download PDF",
		);
		expect(primaryCopiedBtn?.className).toContain("bg-brand");
		expect(primaryCopiedBtn?.className).toContain("min-h-8");
		expect(primaryCopiedBtn?.className).toContain("min-w-0 leading-tight");
		expect(primaryDownloadBtn?.className).toContain("min-h-8");
		expect(primaryDownloadBtn?.className).toContain("min-w-0 leading-tight");

		const primaryCheckSvg = primaryCopiedBtn?.querySelector("svg");
		expect(primaryCheckSvg?.getAttribute("class")).toContain("h-3.5 w-3.5");
		expect(primaryCheckSvg?.getAttribute("class")).not.toContain("text-[var(--color-success)]");

		await act(async () => {
			root.unmount();
		});
	});

	it("supports Undo after Regenerate overwrites manual edits, clears on edit/dismiss, and shows tone-change notice", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		let callCount = 0;
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					aiConfigured: true,
					hasActiveTab: true,
					defaultExpanded: true,
					onGenerate: async (tone) => {
						callCount += 1;
						return { ok: true, text: `Generated draft #${callCount} (${tone})` };
					},
					onAttachPdf: async () => ({ ok: true }),
					onFillTextBox: async () => ({ ok: true }),
					onOpenAiSettings: () => {},
				}),
			);
		});

		// Initial generate
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.includes("Generate Cover Letter"))
				?.click();
		});
		const editor = container.querySelector<HTMLTextAreaElement>(
			'textarea[aria-label="Cover letter editor"]',
		);
		expect(editor?.value).toBe("Generated draft #1 (balanced)");
		expect(container.textContent).not.toContain("Draft replaced.");

		// Manually edit the draft
		const manualText = "My carefully edited custom cover letter paragraph.";
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				window.HTMLTextAreaElement.prototype,
				"value",
			)?.set;
			setter?.call(editor, manualText);
			editor?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(editor?.value).toBe(manualText);

		// Switch tone from Balanced -> Concise -> shows regeneration notice
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.trim() === "Concise")
				?.click();
		});
		expect(container.textContent).toContain("click Regenerate to apply");

		// Click Regenerate -> replaces draft and reveals Undo banner
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.includes("Regenerate"))
				?.click();
		});
		expect(editor?.value).toBe("Generated draft #2 (concise)");
		expect(container.textContent).toContain("Draft replaced.");
		expect(container.textContent).not.toContain("click Regenerate to apply");

		// Click Undo -> restores exact manual text and hides Undo banner
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.trim() === "Undo")
				?.click();
		});
		expect(editor?.value).toBe(manualText);
		expect(container.textContent).not.toContain("Draft replaced.");

		// Regenerate again, then dismiss the Undo banner via close button
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.includes("Regenerate"))
				?.click();
		});
		expect(container.textContent).toContain("Draft replaced.");
		await act(async () => {
			container
				.querySelector<HTMLButtonElement>('button[aria-label="Dismiss undo notice"]')
				?.click();
		});
		expect(container.textContent).not.toContain("Draft replaced.");

		// Regenerate again, then start typing -> Undo banner clears
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.includes("Regenerate"))
				?.click();
		});
		expect(container.textContent).toContain("Draft replaced.");
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				window.HTMLTextAreaElement.prototype,
				"value",
			)?.set;
			setter?.call(editor, "Started a new edit.");
			editor?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(container.textContent).not.toContain("Draft replaced.");

		await act(async () => {
			root.unmount();
		});
	});

	it("uses indigo --color-ai tokens for unconfigured AI, accurate pre-generation copy, Saved cover letter label, and dismissible inline alert", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		// Collapsed + unconfigured AI -> uses --color-ai* and zero --color-danger*
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					staticCoverLetterFileName: "Alex_Cover_Letter.pdf",
					hasActiveResume: false,
					hasJobDescription: false,
					aiConfigured: false,
					hasActiveTab: true,
					defaultExpanded: false,
					onGenerate: async () => ({ ok: false }),
					onAttachPdf: async () => ({ ok: false }),
					onFillTextBox: async () => ({ ok: false }),
					onOpenAiSettings: () => {},
				}),
			);
		});
		expect(container.innerHTML).toContain("--color-ai");
		expect(container.innerHTML).not.toContain("--color-danger");

		// Expand the card -> uses --color-ai* and zero --color-danger*, plain-language label, accurate copy
		await act(async () => {
			container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click();
		});
		expect(container.innerHTML).toContain("--color-ai");
		expect(container.innerHTML).not.toContain("--color-danger");
		expect(container.textContent).toContain("Saved cover letter: Alex_Cover_Letter.pdf");
		expect(container.textContent).not.toContain("Vault file preserved");
		expect(container.textContent).toContain("using your profile");
		expect(container.textContent).not.toContain("active resume");
		expect(container.textContent).not.toContain("job description");

		// Resume only
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					hasActiveResume: true,
					hasJobDescription: false,
					aiConfigured: true,
					hasActiveTab: true,
					defaultExpanded: true,
					onGenerate: async () => ({ ok: false, error: "Network request timed out." }),
					onAttachPdf: async () => ({ ok: false }),
					onFillTextBox: async () => ({ ok: false }),
					onOpenAiSettings: () => {},
				}),
			);
		});
		expect(container.textContent).toContain("using your active resume.");
		expect(container.textContent).not.toContain("job description");

		// JD only
		await act(async () => {
			root.render(
				React.createElement(CoverLetterCard, {
					hasActiveResume: false,
					hasJobDescription: true,
					aiConfigured: true,
					hasActiveTab: true,
					defaultExpanded: true,
					onGenerate: async () => ({ ok: false, error: "Network request timed out." }),
					onAttachPdf: async () => ({ ok: false }),
					onFillTextBox: async () => ({ ok: false }),
					onOpenAiSettings: () => {},
				}),
			);
		});
		expect(container.textContent).toContain("using the job description.");
		expect(container.textContent).not.toContain("active resume");

		// Trigger error -> single dismissible inline role="alert"
		await act(async () => {
			Array.from(container.querySelectorAll("button"))
				.find((b) => b.textContent?.includes("Generate Cover Letter"))
				?.click();
		});
		const alertEl = container.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("Network request timed out.");

		await act(async () => {
			container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss error"]')?.click();
		});
		expect(container.querySelector('[role="alert"]')).toBeNull();

		await act(async () => {
			root.unmount();
		});
	});

	it("renders cover letter errors only in CoverLetterCard inline alert with zero SidePanelApp error toasts", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const profile = makeProfile();
		const settings = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
			apiKeys: { gemini: "AIza-test-key" },
		});
		const fileField = makeField({
			fieldId: "cl-file-1",
			kind: "file",
			selector: "#cl_file",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
		});

		const storageData: Record<string, unknown> = {};

		let generateAttempt = 0;
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-ext-id",
				getURL: (path: string) => `chrome-extension://test-ext-id/${path}`,
				connect: () => ({
					onMessage: { addListener: () => {} },
					onDisconnect: { addListener: () => {} },
					disconnect: () => {},
				}),
				onMessage: {
					addListener: () => {},
					removeListener: () => {},
				},
				sendMessage: async (msg: { type?: string }) => {
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							summary: {
								frameId: 0,
								url: "https://boards.greenhouse.io/acme/jobs/123",
								atsPlatform: "greenhouse",
								company: "Acme Corp",
								role: "Senior Frontend Engineer",
								jobKey: "greenhouse:123",
								jobDescription: "Build React UIs.",
								fieldCount: 1,
								requiredCount: 0,
								fields: [fileField],
								hasFileInput: true,
								hasCaptcha: false,
								hasLoginWall: false,
								gateSeverity: "none",
								canUndo: false,
								undoableFieldCount: 0,
							},
						};
					}
					if (msg.type === "ASK_AI_COVER_LETTER") {
						generateAttempt += 1;
						if (generateAttempt === 1) {
							return { ok: false, error: "Rate limit exceeded. Try again shortly." };
						}
						return { ok: true, text: "Dear Acme Corp Hiring Team,\n\nExcited to apply." };
					}
					if (msg.type === "ATTACH_GENERATED_FILE") {
						return { ok: false, status: "failed", error: "Upload input rejected PDF." };
					}
					return { ok: true };
				},
			},
			tabs: {
				query: async () => [
					{ id: 42, url: "https://boards.greenhouse.io/acme/jobs/123", active: true },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				create: async () => ({}),
			},
			permissions: {
				contains: async () => true,
				request: async () => true,
			},
			storage: {
				local: {
					get: async (keys: string | string[]) => {
						if (typeof keys === "string") {
							return { [keys]: storageData[keys] };
						}
						const out: Record<string, unknown> = {};
						for (const k of keys) out[k] = storageData[k];
						return out;
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(storageData, items);
					},
				},
				onChanged: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
		};

		const origGetProfile = localStore.getProfile;
		const origGetDictionary = localStore.getDictionary;
		const origGetHistory = localStore.getHistory;
		const origGetSettings = localStore.getSettings;

		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => settings;

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { SidePanelApp } = await import("@/entrypoints/sidepanel/SidePanelApp");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		try {
			await act(async () => {
				root.render(React.createElement(SidePanelApp));
				await new Promise((resolve) => setTimeout(resolve, 60));
			});

			// Trigger cover letter generation failure
			const genBtn = Array.from(container.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Generate Cover Letter"),
			);
			expect(genBtn).toBeDefined();
			await act(async () => {
				genBtn?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			const alertsAfterGenError = container.querySelectorAll('[role="alert"]');
			expect(alertsAfterGenError).toHaveLength(1);
			expect(alertsAfterGenError[0]?.textContent).toContain(
				"Rate limit exceeded. Try again shortly.",
			);
			// No top-level toast should contain the error message
			const statusesAfterGenError = Array.from(
				container.querySelectorAll('[role="status"], output'),
			);
			expect(
				statusesAfterGenError.some((el) =>
					el.textContent?.includes("Rate limit exceeded. Try again shortly."),
				),
			).toBe(false);

			// Generate succeeds on second attempt, then trigger Attach as PDF failure
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Attach as PDF"))
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			const alertsAfterAttachError = container.querySelectorAll('[role="alert"]');
			expect(alertsAfterAttachError).toHaveLength(1);
			expect(alertsAfterAttachError[0]?.textContent).toContain("Upload input rejected PDF.");
			const statusesAfterAttachError = Array.from(
				container.querySelectorAll('[role="status"], output'),
			);
			expect(
				statusesAfterAttachError.some((el) =>
					el.textContent?.includes("Upload input rejected PDF."),
				),
			).toBe(false);
		} finally {
			await act(async () => {
				root.unmount();
			});
			localStore.getProfile = origGetProfile;
			localStore.getDictionary = origGetDictionary;
			localStore.getHistory = origGetHistory;
			localStore.getSettings = origGetSettings;
		}
	});

	it("shows a dismissible inline PDF character warning for unsupported Unicode and reports download exceptions in the error alert", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		const originalCreateObjectURL = URL.createObjectURL;

		try {
			await act(async () => {
				root.render(
					React.createElement(CoverLetterCard, {
						company: "Acme Corp",
						role: "Staff Engineer",
						candidateName: "Alex Chen",
						aiConfigured: true,
						hasActiveTab: true,
						defaultExpanded: true,
						onGenerate: async () => ({
							ok: true,
							text: "Dear Jose\u0301, excited about the €150k™ Œuvre role!",
						}),
						onAttachPdf: async () => ({ ok: true }),
						onFillTextBox: async () => ({ ok: true }),
						onOpenAiSettings: () => {},
					}),
				);
			});

			// Generate valid WinAnsi + NFD draft -> no warning banner
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
			});
			expect(container.querySelector('[data-testid="cover-letter-pdf-warning"]')).toBeNull();

			// Edit draft to include unsupported characters (emoji + CJK + Cyrillic)
			const editor = container.querySelector<HTMLTextAreaElement>(
				'textarea[aria-label="Cover letter editor"]',
			);
			const setter = Object.getOwnPropertyDescriptor(
				window.HTMLTextAreaElement.prototype,
				"value",
			)?.set;
			await act(async () => {
				setter?.call(editor, "Excited to build 🚀 in 東京 (Привет)!");
				editor?.dispatchEvent(new Event("input", { bubbles: true }));
			});

			const warningEl = container.querySelector('[data-testid="cover-letter-pdf-warning"]');
			expect(warningEl).not.toBeNull();
			expect(warningEl?.textContent).toContain("🚀");
			expect(warningEl?.textContent).toContain("東");
			expect(warningEl?.textContent).toContain("Fill Text Box or Copy");

			// Dismiss warning -> hides banner
			await act(async () => {
				container
					.querySelector<HTMLButtonElement>('button[aria-label="Dismiss PDF character warning"]')
					?.click();
			});
			expect(container.querySelector('[data-testid="cover-letter-pdf-warning"]')).toBeNull();

			// Trigger download failure -> displays inline role="alert" error instead of throwing
			URL.createObjectURL = () => {
				throw new Error("Blob URL quota exceeded");
			};
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.trim() === "Download PDF")
					?.click();
			});

			const alertEl = container.querySelector('[role="alert"]');
			expect(alertEl).not.toBeNull();
			expect(alertEl?.textContent).toContain("Blob URL quota exceeded");
		} finally {
			URL.createObjectURL = originalCreateObjectURL;
			await act(async () => {
				root.unmount();
			});
		}
	});

	it("downloads cover letter PDF via triggerBlobDownload with onDownloadSuccess and deferred URL revocation", async () => {
		const happyWin = setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		const createdBlobs: Blob[] = [];
		const revokedUrls: string[] = [];
		const clickedAnchors: Array<{
			href: string;
			download: string;
			isConnectedDuringClick: boolean;
		}> = [];
		const scheduledRevocations: Array<{ fn: () => void; delay: number }> = [];
		const downloadSuccessFiles: string[] = [];

		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		const origAnchorClick = happyWin.HTMLAnchorElement.prototype.click;
		const origSetTimeout = globalThis.setTimeout;

		URL.createObjectURL = ((blob: Blob) => {
			createdBlobs.push(blob);
			return "blob:cover-letter-success";
		}) as typeof URL.createObjectURL;
		URL.revokeObjectURL = ((url: string) => {
			revokedUrls.push(url);
		}) as typeof URL.revokeObjectURL;
		happyWin.HTMLAnchorElement.prototype.click = function () {
			clickedAnchors.push({
				href: this.getAttribute("href") ?? "",
				download: this.download,
				isConnectedDuringClick: this.isConnected,
			});
		};
		globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
			if (delay === 1000 && typeof fn === "function") {
				scheduledRevocations.push({ fn: () => fn(...args), delay });
				return 0 as unknown as ReturnType<typeof setTimeout>;
			}
			return origSetTimeout(fn, delay, ...args);
		}) as typeof setTimeout;

		try {
			await act(async () => {
				root.render(
					React.createElement(CoverLetterCard, {
						company: "Acme Corp",
						role: "Senior Frontend Engineer",
						candidateName: "Alex Chen",
						aiConfigured: true,
						hasActiveTab: true,
						defaultExpanded: true,
						onGenerate: async () => ({
							ok: true,
							text: "Dear Hiring Team,\n\nExcited to join Acme Corp.",
						}),
						onAttachPdf: async () => ({ ok: true }),
						onFillTextBox: async () => ({ ok: true }),
						onOpenAiSettings: () => {},
						onDownloadSuccess: (fileName) => {
							downloadSuccessFiles.push(fileName);
						},
					}),
				);
			});

			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
			});

			const downloadBtn = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Download PDF",
			);
			expect(downloadBtn).toBeDefined();

			await act(async () => {
				downloadBtn?.click();
			});

			const expectedFileName = buildCoverLetterFileName("Alex Chen", "Acme Corp");
			expect(createdBlobs).toHaveLength(1);
			expect(createdBlobs[0]?.type).toBe("application/pdf");
			const pdfText = await createdBlobs[0]?.text();
			expect(pdfText?.startsWith("%PDF-1.4")).toBe(true);

			expect(clickedAnchors).toEqual([
				{
					href: "blob:cover-letter-success",
					download: expectedFileName,
					isConnectedDuringClick: true,
				},
			]);
			expect(document.body.querySelectorAll("a")).toHaveLength(0);
			expect(downloadSuccessFiles).toEqual([expectedFileName]);
			expect(revokedUrls).toEqual([]);
			expect(scheduledRevocations).toHaveLength(1);
			expect(scheduledRevocations[0]?.delay).toBe(1000);

			scheduledRevocations[0]?.fn();
			expect(revokedUrls).toEqual(["blob:cover-letter-success"]);
		} finally {
			globalThis.setTimeout = origSetTimeout;
			happyWin.HTMLAnchorElement.prototype.click = origAnchorClick;
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
			await act(async () => {
				root.unmount();
			});
		}
	});

	it("removes temporary anchor, schedules URL revocation, and reports error alert when anchor.click() throws", async () => {
		const happyWin = setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		const revokedUrls: string[] = [];
		const scheduledRevocations: Array<{ fn: () => void; delay: number }> = [];
		const downloadSuccessFiles: string[] = [];

		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		const origAnchorClick = happyWin.HTMLAnchorElement.prototype.click;
		const origSetTimeout = globalThis.setTimeout;

		URL.createObjectURL = (() => "blob:cover-letter-error") as typeof URL.createObjectURL;
		URL.revokeObjectURL = ((url: string) => {
			revokedUrls.push(url);
		}) as typeof URL.revokeObjectURL;
		happyWin.HTMLAnchorElement.prototype.click = () => {
			throw new Error("Simulated anchor click failure");
		};
		globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
			if (delay === 1000 && typeof fn === "function") {
				scheduledRevocations.push({ fn: () => fn(...args), delay });
				return 0 as unknown as ReturnType<typeof setTimeout>;
			}
			return origSetTimeout(fn, delay, ...args);
		}) as typeof setTimeout;

		try {
			await act(async () => {
				root.render(
					React.createElement(CoverLetterCard, {
						company: "Acme Corp",
						role: "Senior Frontend Engineer",
						candidateName: "Alex Chen",
						aiConfigured: true,
						hasActiveTab: true,
						defaultExpanded: true,
						onGenerate: async () => ({
							ok: true,
							text: "Dear Hiring Team,\n\nExcited to join Acme Corp.",
						}),
						onAttachPdf: async () => ({ ok: true }),
						onFillTextBox: async () => ({ ok: true }),
						onOpenAiSettings: () => {},
						onDownloadSuccess: (fileName) => {
							downloadSuccessFiles.push(fileName);
						},
					}),
				);
			});

			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
			});

			const downloadBtn = Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Download PDF",
			);
			expect(downloadBtn).toBeDefined();

			await act(async () => {
				downloadBtn?.click();
			});

			const alertEl = container.querySelector('[role="alert"]');
			expect(alertEl).not.toBeNull();
			expect(alertEl?.textContent).toContain("Simulated anchor click failure");
			expect(document.body.querySelectorAll("a")).toHaveLength(0);
			expect(downloadSuccessFiles).toEqual([]);
			expect(revokedUrls).toEqual([]);
			expect(scheduledRevocations).toHaveLength(1);
			expect(scheduledRevocations[0]?.delay).toBe(1000);

			scheduledRevocations[0]?.fn();
			expect(revokedUrls).toEqual(["blob:cover-letter-error"]);
		} finally {
			globalThis.setTimeout = origSetTimeout;
			happyWin.HTMLAnchorElement.prototype.click = origAnchorClick;
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
			await act(async () => {
				root.unmount();
			});
		}
	});

	it("reports exact replacedCharCount via encodeCoverLetterPdfWithReport and buildCoverLetterPdfPayloadWithReport", () => {
		const winAnsiReport = encodeCoverLetterPdfWithReport(
			"Dear Jose\u0301, excited about the €150k™ Œuvre role!",
		);
		expect(winAnsiReport.replacedCharCount).toBe(0);
		expect(winAnsiReport.bytes.byteLength).toBeGreaterThan(0);

		const unsupportedText = "Excited to build 🚀 and 🚀 in 東京!";
		const encodeReport = encodeCoverLetterPdfWithReport(unsupportedText);
		// 🚀 (2 occurrences) + 東 (1) + 京 (1) = 4 total replaced glyphs
		expect(encodeReport.replacedCharCount).toBe(4);

		const payloadReport = buildCoverLetterPdfPayloadWithReport(unsupportedText, {
			candidateName: "Alex Chen",
			company: "Acme Corp",
		});
		expect(payloadReport.replacedCharCount).toBe(4);
		expect(payloadReport.payload.fileName).toBe("Alex_Chen_Acme_Corp_Cover_Letter.pdf");
		expect(payloadReport.payload.mimeType).toBe("application/pdf");
		expect(payloadReport.payload.base64Chunks.length).toBeGreaterThan(0);
	});

	it("unmasks 401/403/CORS API errors in CoverLetterCard with inline Configure AI while keeping retry enabled", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		let openedSettingsCount = 0;
		let attempt = 0;
		const errors = [
			{
				ok: false,
				code: "HTTP_ERROR",
				error: "401 Unauthorized: Your OpenAI API key was rejected or revoked.",
			},
			{
				ok: false,
				code: "OLLAMA_CORS_ERROR",
				error: "Ollama CORS error: allow extension origin in local server settings.",
			},
			{
				ok: false,
				error: "403 Forbidden: Access denied for selected model.",
			},
		];

		try {
			await act(async () => {
				root.render(
					React.createElement(CoverLetterCard, {
						company: "Acme Corp",
						role: "Senior Frontend Engineer",
						aiConfigured: true,
						hasActiveTab: true,
						defaultExpanded: true,
						onGenerate: async () => {
							const res = errors[attempt] ?? { ok: true, text: "Recovered cover letter." };
							attempt += 1;
							return res;
						},
						onAttachPdf: async () => ({ ok: true }),
						onFillTextBox: async () => ({ ok: true }),
						onOpenAiSettings: () => {
							openedSettingsCount += 1;
						},
					}),
				);
			});

			for (const expected of errors) {
				const genBtn = Array.from(container.querySelectorAll("button")).find((b) =>
					b.textContent?.includes("Generate Cover Letter"),
				);
				expect(genBtn).toBeDefined();
				expect(genBtn?.disabled).toBe(false);

				await act(async () => {
					genBtn?.click();
				});

				// Real API error is shown inside role="alert" and NOT masked behind the generic setup banner
				const alertEl = container.querySelector('[role="alert"]');
				expect(alertEl).not.toBeNull();
				expect(alertEl?.textContent).toContain(expected.error);
				expect(container.textContent).not.toContain(
					"Configure an AI provider key to generate tailored cover letters.",
				);

				const configBtn = Array.from(alertEl?.querySelectorAll("button") ?? []).find(
					(b) => b.textContent?.trim() === "Configure AI",
				);
				expect(configBtn).toBeDefined();
				await act(async () => {
					configBtn?.click();
				});
			}

			expect(openedSettingsCount).toBe(3);

			// Dismissing the error clears the alert
			await act(async () => {
				container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss error"]')?.click();
			});
			expect(container.querySelector('[role="alert"]')).toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
		}
	});

	it("suppresses pre-flight PDF character warning on text-only pages while keeping it on file-upload and fieldless pages", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		const textField = makeField({
			fieldId: "cl-text-only",
			kind: "textarea",
			selector: "#cl_text",
			label: "Cover Letter",
		});
		const fileField = makeField({
			fieldId: "cl-file-1",
			kind: "file",
			selector: "#cl_file",
			label: "Cover Letter",
		});

		const baseProps = {
			company: "Acme Corp",
			role: "Staff Engineer",
			candidateName: "Alex Chen",
			aiConfigured: true,
			hasActiveTab: true,
			defaultExpanded: true,
			onGenerate: async () => ({
				ok: true,
				text: "Excited to build 🚀 in 東京!",
			}),
			onAttachPdf: async () => ({ ok: true }),
			onFillTextBox: async () => ({ ok: true }),
			onOpenAiSettings: () => {},
		};

		try {
			// 1. Text-only page -> warning must be suppressed
			await act(async () => {
				root.render(
					React.createElement(CoverLetterCard, {
						...baseProps,
						coverLetterFileField: null,
						coverLetterTextField: textField,
					}),
				);
			});
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
			});
			expect(container.querySelector('[data-testid="cover-letter-pdf-warning"]')).toBeNull();

			// 2. File + text page -> warning is shown
			await act(async () => {
				root.render(
					React.createElement(CoverLetterCard, {
						...baseProps,
						coverLetterFileField: fileField,
						coverLetterTextField: textField,
					}),
				);
			});
			expect(container.querySelector('[data-testid="cover-letter-pdf-warning"]')).not.toBeNull();

			// 3. Neither field -> warning is shown because Download PDF is a primary action
			await act(async () => {
				root.render(
					React.createElement(CoverLetterCard, {
						...baseProps,
						coverLetterFileField: null,
						coverLetterTextField: null,
					}),
				);
			});
			expect(container.querySelector('[data-testid="cover-letter-pdf-warning"]')).not.toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
		}
	});

	it("forwards replacedCharCount on PDF download and attach and shows warning toasts in SidePanelApp", async () => {
		const happyWin = setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const profile = makeProfile();
		const settings = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
			apiKeys: { gemini: "AIza-test-key" },
		});
		const fileField = makeField({
			fieldId: "cl-file-toast",
			kind: "file",
			selector: "#cl_file",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
		});

		const storageData: Record<string, unknown> = {};
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-ext-id",
				getURL: (path: string) => `chrome-extension://test-ext-id/${path}`,
				connect: () => ({
					onMessage: { addListener: () => {} },
					onDisconnect: { addListener: () => {} },
					disconnect: () => {},
				}),
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: { type?: string; fileName?: string }) => {
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							summary: {
								frameId: 0,
								url: "https://boards.greenhouse.io/acme/jobs/456",
								atsPlatform: "greenhouse",
								company: "Acme Corp",
								role: "Senior Frontend Engineer",
								jobKey: "greenhouse:456",
								jobDescription: "Build React UIs.",
								fieldCount: 1,
								requiredCount: 0,
								fields: [fileField],
								hasFileInput: true,
								hasCaptcha: false,
								hasLoginWall: false,
								gateSeverity: "none",
								canUndo: false,
								undoableFieldCount: 0,
							},
						};
					}
					if (msg.type === "ASK_AI_COVER_LETTER") {
						return { ok: true, text: "Excited to build 🚀 in 東京!" };
					}
					if (msg.type === "ATTACH_GENERATED_FILE") {
						return {
							ok: true,
							status: "attached",
							fileName: msg.fileName ?? "Alex_Chen_Acme_Corp_Cover_Letter.pdf",
						};
					}
					return { ok: true };
				},
			},
			tabs: {
				query: async () => [
					{ id: 77, url: "https://boards.greenhouse.io/acme/jobs/456", active: true },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				create: async () => ({}),
			},
			permissions: { contains: async () => true, request: async () => true },
			storage: {
				local: {
					get: async (keys: string | string[]) => {
						if (typeof keys === "string") return { [keys]: storageData[keys] };
						const out: Record<string, unknown> = {};
						for (const k of keys) out[k] = storageData[k];
						return out;
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(storageData, items);
					},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const origGetProfile = localStore.getProfile;
		const origGetDictionary = localStore.getDictionary;
		const origGetHistory = localStore.getHistory;
		const origGetSettings = localStore.getSettings;
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		const origAnchorClick = happyWin.HTMLAnchorElement.prototype.click;

		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => settings;
		URL.createObjectURL = (() => "blob:replaced-pdf") as typeof URL.createObjectURL;
		URL.revokeObjectURL = () => {};
		happyWin.HTMLAnchorElement.prototype.click = () => {};

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { SidePanelApp } = await import("@/entrypoints/sidepanel/SidePanelApp");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		try {
			await act(async () => {
				root.render(React.createElement(SidePanelApp));
				await new Promise((resolve) => setTimeout(resolve, 60));
			});

			// Generate draft containing 3 unsupported glyphs (🚀, 東, 京)
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			// Attach as PDF -> warning toast reports exact count
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Attach as PDF"))
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
			expect(container.textContent).toContain(
				"Attached Alex_Chen_Acme_Corp_Cover_Letter.pdf (3 unsupported characters replaced with '?').",
			);

			// Download PDF -> warning toast reports exact count
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.trim() === "Download PDF")
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
			expect(container.textContent).toContain(
				"Downloaded Alex_Chen_Acme_Corp_Cover_Letter.pdf (3 unsupported characters replaced with '?').",
			);
		} finally {
			await act(async () => {
				root.unmount();
			});
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
			happyWin.HTMLAnchorElement.prototype.click = origAnchorClick;
			localStore.getProfile = origGetProfile;
			localStore.getDictionary = origGetDictionary;
			localStore.getHistory = origGetHistory;
			localStore.getSettings = origGetSettings;
		}
	});

	it("renders a dismissible neutral role='status' info notice for already_same in CoverLetterCard and clears it on edit or new action", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { CoverLetterCard } = await import("@/entrypoints/sidepanel/CoverLetterCard");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		const fileField = makeField({
			fieldId: "cl-file-dup",
			kind: "file",
			selector: "#cl_file",
			label: "Cover Letter",
		});
		const infoText =
			"Alex_Chen_Acme_Corp_Cover_Letter.pdf is already attached to the cover letter field.";

		try {
			await act(async () => {
				root.render(
					React.createElement(CoverLetterCard, {
						company: "Acme Corp",
						role: "Senior Frontend Engineer",
						candidateName: "Alex Chen",
						aiConfigured: true,
						hasActiveTab: true,
						coverLetterFileField: fileField,
						defaultExpanded: true,
						onGenerate: async () => ({
							ok: true,
							text: "Dear Hiring Team,\n\nExcited to join Acme Corp.",
						}),
						onAttachPdf: async () => ({
							ok: true,
							status: "already_same" as const,
							info: infoText,
						}),
						onFillTextBox: async () => ({ ok: true }),
						onOpenAiSettings: () => {},
					}),
				);
			});

			// Generate a draft
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
			});

			// Click Attach as PDF -> already_same renders neutral role="status" notice, NOT role="alert"
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Attach as PDF"))
					?.click();
			});

			const infoNotice = container.querySelector('[data-testid="cover-letter-info-notice"]');
			expect(infoNotice).not.toBeNull();
			expect(infoNotice?.getAttribute("role")).toBe("status");
			expect(infoNotice?.textContent).toContain(infoText);
			expect(container.querySelector('[role="alert"]')).toBeNull();

			// Dismissing notice removes it
			await act(async () => {
				container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss notice"]')?.click();
			});
			expect(container.querySelector('[data-testid="cover-letter-info-notice"]')).toBeNull();

			// Trigger again, then edit draft -> clears info notice
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Attach as PDF"))
					?.click();
			});
			expect(container.querySelector('[data-testid="cover-letter-info-notice"]')).not.toBeNull();

			const editor = container.querySelector<HTMLTextAreaElement>(
				'textarea[aria-label="Cover letter editor"]',
			);
			const setter = Object.getOwnPropertyDescriptor(
				window.HTMLTextAreaElement.prototype,
				"value",
			)?.set;
			await act(async () => {
				setter?.call(editor, "Updated cover letter draft.");
				editor?.dispatchEvent(new Event("input", { bubbles: true }));
			});
			expect(container.querySelector('[data-testid="cover-letter-info-notice"]')).toBeNull();

			// Trigger again, then click Regenerate -> clears info notice
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Attach as PDF"))
					?.click();
			});
			expect(container.querySelector('[data-testid="cover-letter-info-notice"]')).not.toBeNull();

			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Regenerate"))
					?.click();
			});
			expect(container.querySelector('[data-testid="cover-letter-info-notice"]')).toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
		}
	});

	it("shows a neutral role='status' info notice and info toast without danger alert when ATTACH_GENERATED_FILE returns already_same in SidePanelApp", async () => {
		setupDom(`<!doctype html><html><body><div id="root"></div></body></html>`);

		const profile = makeProfile();
		const settings = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
			apiKeys: { gemini: "AIza-test-key" },
		});
		const fileField = makeField({
			fieldId: "cl-file-already-same",
			kind: "file",
			selector: "#cl_file",
			label: "Cover Letter",
			normalizedLabel: "cover letter",
		});

		const storageData: Record<string, unknown> = {};
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-ext-id",
				getURL: (path: string) => `chrome-extension://test-ext-id/${path}`,
				connect: () => ({
					onMessage: { addListener: () => {} },
					onDisconnect: { addListener: () => {} },
					disconnect: () => {},
				}),
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: { type?: string; fileName?: string }) => {
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							summary: {
								frameId: 0,
								url: "https://boards.greenhouse.io/acme/jobs/789",
								atsPlatform: "greenhouse",
								company: "Acme Corp",
								role: "Senior Frontend Engineer",
								jobKey: "greenhouse:789",
								jobDescription: "Build React UIs.",
								fieldCount: 1,
								requiredCount: 0,
								fields: [fileField],
								hasFileInput: true,
								hasCaptcha: false,
								hasLoginWall: false,
								gateSeverity: "none",
								canUndo: false,
								undoableFieldCount: 0,
							},
						};
					}
					if (msg.type === "ASK_AI_COVER_LETTER") {
						return { ok: true, text: "Dear Hiring Team,\n\nExcited to join Acme Corp." };
					}
					if (msg.type === "ATTACH_GENERATED_FILE") {
						return {
							ok: true,
							status: "already_same",
							fileName: msg.fileName ?? "Alex_Chen_Acme_Corp_Cover_Letter.pdf",
						};
					}
					return { ok: true };
				},
			},
			tabs: {
				query: async () => [
					{ id: 88, url: "https://boards.greenhouse.io/acme/jobs/789", active: true },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				create: async () => ({}),
			},
			permissions: { contains: async () => true, request: async () => true },
			storage: {
				local: {
					get: async (keys: string | string[]) => {
						if (typeof keys === "string") return { [keys]: storageData[keys] };
						const out: Record<string, unknown> = {};
						for (const k of keys) out[k] = storageData[k];
						return out;
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(storageData, items);
					},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const origGetProfile = localStore.getProfile;
		const origGetDictionary = localStore.getDictionary;
		const origGetHistory = localStore.getHistory;
		const origGetSettings = localStore.getSettings;

		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => settings;

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { SidePanelApp } = await import("@/entrypoints/sidepanel/SidePanelApp");

		const container = document.getElementById("root") as HTMLElement;
		const root = createRoot(container);

		try {
			await act(async () => {
				root.render(React.createElement(SidePanelApp));
				await new Promise((resolve) => setTimeout(resolve, 60));
			});

			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Attach as PDF"))
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			const expectedMessage =
				"Alex_Chen_Acme_Corp_Cover_Letter.pdf is already attached to the cover letter field.";
			expect(container.querySelector('[role="alert"]')).toBeNull();

			const inlineNotice = container.querySelector('[data-testid="cover-letter-info-notice"]');
			expect(inlineNotice).not.toBeNull();
			expect(inlineNotice?.getAttribute("role")).toBe("status");
			expect(inlineNotice?.textContent).toContain(expectedMessage);

			const statusElements = Array.from(container.querySelectorAll('[role="status"]')).filter(
				(el) => el.textContent?.includes(expectedMessage),
			);
			// Both the top-level info toast and the inline CoverLetterCard status notice render
			expect(statusElements.length).toBe(2);
		} finally {
			await act(async () => {
				root.unmount();
			});
			localStore.getProfile = origGetProfile;
			localStore.getDictionary = origGetDictionary;
			localStore.getHistory = origGetHistory;
			localStore.getSettings = origGetSettings;
		}
	});

	it("forwards truncated metadata on Ask Pipo FILL_SINGLE_FIELD and shows warning toast when cover letter text box fill is truncated", async () => {
		const happyWin = setupDom("<!doctype html><html><body><div id='root'></div></body></html>");
		const profile = makeProfile();
		const settings = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
			apiKeys: { gemini: "sk-test-key" },
		});

		const scanSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: "https://boards.greenhouse.io/acme/jobs/123",
			atsPlatform: "greenhouse",
			company: "Acme Corp",
			role: "Staff Engineer",
			fieldCount: 2,
			requiredCount: 1,
			fields: [
				makeField({
					fieldId: "cl-text",
					kind: "textarea",
					label: "Cover Letter",
					normalizedLabel: "cover letter",
					selector: "#cover_letter",
					maxLength: 200,
					required: false,
				}),
				makeField({
					fieldId: "why-acme",
					kind: "textarea",
					label: "Why Acme?",
					normalizedLabel: "why acme",
					selector: "#why_acme",
					maxLength: 80,
					required: true,
				}),
			],
		});

		const sentMessages: Array<Record<string, unknown>> = [];
		const storageData: Record<string, unknown> = {};
		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 101, url: scanSummary.url, windowId: 1 }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: {
				contains: async () => true,
			},
			runtime: {
				id: "test-ext-id",
				connect: () => ({
					postMessage: () => {},
					disconnect: () => {},
					onMessage: { addListener: () => {}, removeListener: () => {} },
					onDisconnect: { addListener: () => {}, removeListener: () => {} },
				}),
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: Record<string, unknown>) => {
					sentMessages.push(msg);
					if (msg.type === "SCAN_FRAME") {
						return { type: "SCAN_RESULT", tabId: 101, summary: scanSummary };
					}
					if (msg.type === "GET_TAB_CATEGORY_OVERRIDES") {
						return { ok: true, overrides: null };
					}
					if (msg.type === "ASK_AI_COVER_LETTER") {
						return {
							ok: true,
							text: "Dear Acme Hiring Team, this is a very long generated cover letter exceeding the textarea maxLength limit.",
						};
					}
					if (msg.type === "ASK_AI_DRAFT") {
						return {
							ok: true,
							text: "Trimmed AI answer for Why Acme.",
							truncated: true,
							originalLength: 140,
							maxLength: 80,
						};
					}
					if (msg.type === "FILL_SINGLE_FIELD") {
						if (msg.selector === "#cover_letter") {
							return { ok: true, truncated: true, originalLength: 320, maxLength: 200 };
						}
						return { ok: true, truncated: Boolean(msg.truncated) };
					}
					return { ok: true };
				},
			},
			storage: {
				local: {
					get: async (keys: string | string[]) => {
						if (typeof keys === "string") return { [keys]: storageData[keys] };
						const out: Record<string, unknown> = {};
						for (const k of keys) out[k] = storageData[k];
						return out;
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(storageData, items);
					},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const origGetProfile = localStore.getProfile;
		const origGetDictionary = localStore.getDictionary;
		const origGetHistory = localStore.getHistory;
		const origGetSettings = localStore.getSettings;

		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => settings;

		const React = await import("react");
		const { act } = React;
		const { createRoot } = await import("react-dom/client");
		const { SidePanelApp } = await import("@/entrypoints/sidepanel/SidePanelApp");

		const container = happyWin.document.getElementById("root") as unknown as HTMLElement;
		const root = createRoot(container);

		try {
			await act(async () => {
				root.render(React.createElement(SidePanelApp));
				await new Promise((resolve) => setTimeout(resolve, 60));
			});

			// 1. Generate cover letter and click Fill Text Box -> shows warning toast with maxLength
			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Generate Cover Letter"))
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			await act(async () => {
				Array.from(container.querySelectorAll("button"))
					.find((b) => b.textContent?.includes("Fill Text Box"))
					?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			expect(container.textContent).toContain(
				"Filled cover letter text box (trimmed to 200 chars) — review before submitting.",
			);

			// 2. Click Ask Pipo on "Why Acme?" -> FILL_SINGLE_FIELD carries truncated: true and attentionReason: "truncated"
			const askPipoButtons = Array.from(container.querySelectorAll("button")).filter((b) =>
				b.textContent?.includes("Ask Pipo"),
			);
			expect(askPipoButtons.length).toBeGreaterThanOrEqual(1);

			await act(async () => {
				askPipoButtons[0]?.click();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			const aiFillMsg = sentMessages.find(
				(m) => m.type === "FILL_SINGLE_FIELD" && m.selector === "#why_acme",
			);
			expect(aiFillMsg).toBeDefined();
			expect(aiFillMsg?.truncated).toBe(true);
			expect(aiFillMsg?.attentionReason).toBe("truncated");
			expect(container.textContent).toContain(
				'Pipo drafted "Why Acme?" (trimmed to 80 chars) — review before submitting.',
			);
		} finally {
			await act(async () => {
				root.unmount();
			});
			localStore.getProfile = origGetProfile;
			localStore.getDictionary = origGetDictionary;
			localStore.getHistory = origGetHistory;
			localStore.getSettings = origGetSettings;
		}
	});
});
