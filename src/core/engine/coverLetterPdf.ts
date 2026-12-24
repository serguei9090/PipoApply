import { type ResumeFilePayload, encodeBytesToBase64Chunks } from "../storage/blobVault";

const PAGE_WIDTH_PT = 612; // US Letter 8.5 in
const PAGE_HEIGHT_PT = 792; // US Letter 11 in
const MARGIN_LEFT_PT = 72; // 1 in
const MARGIN_TOP_PT = 72;
const MARGIN_BOTTOM_PT = 72;
const FONT_SIZE_PT = 11;
const LINE_HEIGHT_PT = 15.5;
const USABLE_WIDTH_PT = PAGE_WIDTH_PT - MARGIN_LEFT_PT * 2; // 468pt
const DEFAULT_GLYPH_WIDTH_AFM = 556;

/**
 * Complete Adobe WinAnsiEncoding (Windows-1252) mapping for bytes 0x80-0x9F.
 * Undefined slots (0x81, 0x8D, 0x8F, 0x90, 0x9D) are intentionally omitted.
 */
const WIN_ANSI_EXTENDED_MAP = new Map<number, number>([
	[0x20ac, 0x80], // €
	[0x201a, 0x82], // ‚
	[0x0192, 0x83], // ƒ
	[0x201e, 0x84], // „
	[0x2026, 0x85], // …
	[0x2020, 0x86], // †
	[0x2021, 0x87], // ‡
	[0x02c6, 0x88], // ˆ
	[0x2030, 0x89], // ‰
	[0x0160, 0x8a], // Š
	[0x2039, 0x8b], // ‹
	[0x0152, 0x8c], // Œ
	[0x017d, 0x8e], // Ž
	[0x2018, 0x91], // ‘
	[0x2019, 0x92], // ’
	[0x201c, 0x93], // “
	[0x201d, 0x94], // ”
	[0x2022, 0x95], // •
	[0x2013, 0x96], // –
	[0x2014, 0x97], // —
	[0x02dc, 0x98], // ˜
	[0x2122, 0x99], // ™
	[0x0161, 0x9a], // š
	[0x203a, 0x9b], // ›
	[0x0153, 0x9c], // œ
	[0x017e, 0x9e], // ž
	[0x0178, 0x9f], // Ÿ
]);

/**
 * Adobe Helvetica AFM glyph advance widths (1/1000 em) indexed by WinAnsi byte - 0x20
 * for bytes 0x20..0xFF.
 */
const HELVETICA_WINANSI_WIDTHS: readonly number[] = [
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
	// 0x70-0x7F
	556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 350,
	// 0x80-0x8F
	556, 350, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350,
	// 0x90-0x9F
	350, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 350, 500, 667,
	// 0xA0-0xAF
	278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333,
	// 0xB0-0xBF
	400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611,
	// 0xC0-0xCF
	667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
	// 0xD0-0xDF
	722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
	// 0xE0-0xEF
	556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278,
	// 0xF0-0xFF
	556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
];

const SPACE_WIDTH_AFM = HELVETICA_WINANSI_WIDTHS[0] ?? 278;

export interface CoverLetterPdfOptions {
	candidateName?: string;
	company?: string;
	fileName?: string;
}

export interface CoverLetterPdfEncodeReport {
	bytes: Uint8Array;
	replacedCharCount: number;
}

export interface CoverLetterPdfPayloadReport {
	payload: ResumeFilePayload;
	replacedCharCount: number;
}

function sanitizeFileNamePart(raw?: string): string {
	if (!raw) return "";
	return raw
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.replace(/[^a-zA-Z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 40);
}

/**
 * Generates a clean PDF filename using the candidate name and company name when available.
 * Example: `Alex_Chen_Acme_Corp_Cover_Letter.pdf`.
 */
export function buildCoverLetterFileName(candidateName?: string, company?: string): string {
	const parts = [sanitizeFileNamePart(candidateName), sanitizeFileNamePart(company)].filter(
		Boolean,
	);
	if (parts.length === 0) {
		return "Cover_Letter.pdf";
	}
	return `${parts.join("_")}_Cover_Letter.pdf`;
}

/**
 * Normalizes line endings, NFC combining marks, non-WinAnsi typographic symbols,
 * and exotic whitespace so the built-in Helvetica Type1 font (WinAnsiEncoding)
 * renders clean glyphs without corruption.
 */
function normalizePdfText(raw: string): string {
	return raw
		.normalize("NFC")
		.replace(/\r\n?/g, "\n")
		.replace(/\u2032/g, "'")
		.replace(/\u2033/g, '"')
		.replace(/\u2212/g, "-")
		.replace(/[\u25CF\u25E6]/g, "\u2022")
		.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, " ")
		.replace(/\t/g, "    ");
}

function mapWinAnsiByte(codePoint: number): number | null {
	if (codePoint >= 0x20 && codePoint <= 0x7e) {
		return codePoint;
	}
	if (codePoint >= 0xa0 && codePoint <= 0xff) {
		return codePoint;
	}
	return WIN_ANSI_EXTENDED_MAP.get(codePoint) ?? null;
}

function toWinAnsiByte(codePoint: number): number {
	return mapWinAnsiByte(codePoint) ?? 0x3f; // '?'
}

function glyphWidthAfm(codePoint: number): number {
	const byte = toWinAnsiByte(codePoint);
	return HELVETICA_WINANSI_WIDTHS[byte - 0x20] ?? DEFAULT_GLYPH_WIDTH_AFM;
}

function measureTextAfmUnits(text: string): number {
	let total = 0;
	for (const ch of text) {
		total += glyphWidthAfm(ch.codePointAt(0) ?? 0x3f);
	}
	return total;
}

/**
 * Measures the rendered advance width (in points) of a single line of text in
 * 11pt Helvetica using Adobe Helvetica AFM glyph widths.
 */
export function measureHelveticaTextWidthPt(text: string): number {
	const normalized = normalizePdfText(text).replace(/\n/g, " ");
	return (measureTextAfmUnits(normalized) * FONT_SIZE_PT) / 1000;
}

/**
 * Pre-flight inspection helper that returns all unique normalized characters
 * in `text` (in first-seen order) that cannot be encoded as WinAnsi bytes and
 * would otherwise be replaced with `?` in the generated PDF.
 */
export function findUnsupportedPdfCharacters(text: string): string[] {
	const normalized = normalizePdfText(text);
	const unsupported = new Set<string>();
	for (const ch of normalized) {
		if (ch === "\n") continue;
		const cp = ch.codePointAt(0);
		if (cp === undefined || mapWinAnsiByte(cp) === null) {
			unsupported.add(ch);
		}
	}
	return Array.from(unsupported);
}

function escapePdfLiteralString(line: string): { bytes: Uint8Array; replacedCharCount: number } {
	const out: number[] = [0x28]; // '('
	let replacedCharCount = 0;
	for (const ch of line) {
		const cp = ch.codePointAt(0);
		const mapped = cp === undefined ? null : mapWinAnsiByte(cp);
		const byte = mapped ?? 0x3f;
		if (mapped === null) {
			replacedCharCount += 1;
		}
		if (byte === 0x5c || byte === 0x28 || byte === 0x29) {
			out.push(0x5c); // '\\'
		}
		out.push(byte);
	}
	out.push(0x29); // ')'
	return { bytes: new Uint8Array(out), replacedCharCount };
}

function fitsWithinWidth(afmUnits: number, maxWidthPt: number): boolean {
	return afmUnits * FONT_SIZE_PT <= maxWidthPt * 1000;
}

function splitLongTokenByWidth(
	word: string,
	maxWidthPt: number,
): { completedLines: string[]; remainder: string; remainderAfm: number } {
	const completedLines: string[] = [];
	let chunk = "";
	let chunkAfm = 0;

	for (const ch of word) {
		const chAfm = glyphWidthAfm(ch.codePointAt(0) ?? 0x3f);
		if (chunk.length > 0 && !fitsWithinWidth(chunkAfm + chAfm, maxWidthPt)) {
			completedLines.push(chunk);
			chunk = ch;
			chunkAfm = chAfm;
		} else {
			chunk += ch;
			chunkAfm += chAfm;
		}
	}

	return { completedLines, remainder: chunk, remainderAfm: chunkAfm };
}

function wrapParagraph(paragraph: string, maxWidthPt: number): string[] {
	const trimmed = paragraph.trim();
	if (!trimmed) return [""];

	const words = trimmed.split(/\s+/);
	const lines: string[] = [];
	let current = "";
	let currentAfm = 0;

	for (const word of words) {
		const wordAfm = measureTextAfmUnits(word);

		if (!current) {
			if (fitsWithinWidth(wordAfm, maxWidthPt)) {
				current = word;
				currentAfm = wordAfm;
			} else {
				const split = splitLongTokenByWidth(word, maxWidthPt);
				lines.push(...split.completedLines);
				current = split.remainder;
				currentAfm = split.remainderAfm;
			}
			continue;
		}

		if (fitsWithinWidth(currentAfm + SPACE_WIDTH_AFM + wordAfm, maxWidthPt)) {
			current = `${current} ${word}`;
			currentAfm += SPACE_WIDTH_AFM + wordAfm;
		} else {
			lines.push(current);
			if (fitsWithinWidth(wordAfm, maxWidthPt)) {
				current = word;
				currentAfm = wordAfm;
			} else {
				const split = splitLongTokenByWidth(word, maxWidthPt);
				lines.push(...split.completedLines);
				current = split.remainder;
				currentAfm = split.remainderAfm;
			}
		}
	}

	if (current) {
		lines.push(current);
	}
	return lines;
}

function layoutLines(text: string): string[] {
	const normalized = normalizePdfText(text).trim();
	if (!normalized) return [];

	const rawLines = normalized.split("\n");
	const wrapped: string[] = [];
	let previousWasBlank = false;

	for (const rawLine of rawLines) {
		if (!rawLine.trim()) {
			if (wrapped.length > 0 && !previousWasBlank) {
				wrapped.push("");
				previousWasBlank = true;
			}
			continue;
		}
		previousWasBlank = false;
		wrapped.push(...wrapParagraph(rawLine, USABLE_WIDTH_PT));
	}

	return wrapped;
}

function paginateLines(lines: string[]): string[][] {
	const usableHeight = PAGE_HEIGHT_PT - MARGIN_TOP_PT - MARGIN_BOTTOM_PT;
	const maxLinesPerPage = Math.max(1, Math.floor(usableHeight / LINE_HEIGHT_PT));

	if (lines.length === 0) {
		return [[]];
	}

	const pages: string[][] = [];
	let currentPage: string[] = [];

	for (const line of lines) {
		if (currentPage.length === 0 && line === "") {
			// Avoid starting a continuation page with a blank separator line.
			continue;
		}
		currentPage.push(line);
		if (currentPage.length >= maxLinesPerPage) {
			pages.push(currentPage);
			currentPage = [];
		}
	}

	if (currentPage.length > 0 || pages.length === 0) {
		pages.push(currentPage);
	}
	return pages;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
	const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return merged;
}

function asciiBytes(str: string): Uint8Array {
	const bytes = new Uint8Array(str.length);
	for (let i = 0; i < str.length; i += 1) {
		bytes[i] = str.charCodeAt(i) & 0xff;
	}
	return bytes;
}

function buildPageContentStream(pageLines: string[]): {
	bytes: Uint8Array;
	replacedCharCount: number;
} {
	const startY = PAGE_HEIGHT_PT - MARGIN_TOP_PT - FONT_SIZE_PT;
	const parts: Uint8Array[] = [
		asciiBytes(
			`BT\n/F1 ${FONT_SIZE_PT} Tf\n${LINE_HEIGHT_PT} TL\n1 0 0 1 ${MARGIN_LEFT_PT} ${startY} Tm\n`,
		),
	];
	let replacedCharCount = 0;

	for (let i = 0; i < pageLines.length; i += 1) {
		const line = pageLines[i] ?? "";
		if (i > 0) {
			parts.push(asciiBytes("T*\n"));
		}
		if (line.length > 0) {
			const escaped = escapePdfLiteralString(line);
			replacedCharCount += escaped.replacedCharCount;
			parts.push(escaped.bytes);
			parts.push(asciiBytes(" Tj\n"));
		}
	}

	parts.push(asciiBytes("ET\n"));
	return { bytes: concatUint8Arrays(parts), replacedCharCount };
}

/**
 * Encodes plain-text cover letter content into a valid, self-contained single-page
 * or multi-page PDF 1.4 binary document using built-in Helvetica (WinAnsiEncoding),
 * returning both the binary PDF bytes and the exact count of non-WinAnsi characters
 * replaced with `?`.
 */
export function encodeCoverLetterPdfWithReport(text: string): CoverLetterPdfEncodeReport {
	const lines = layoutLines(text);
	const pages = paginateLines(lines);

	// Object numbering:
	// 1: Catalog
	// 2: Pages
	// 3: Font (/Helvetica)
	// For page i (0-based):
	//   pageObjId    = 4 + i * 2
	//   contentObjId = 5 + i * 2
	const pageObjIds = pages.map((_, idx) => 4 + idx * 2);
	const totalObjects = 3 + pages.length * 2;

	const chunks: Uint8Array[] = [];
	const offsets: number[] = new Array(totalObjects + 1).fill(0);
	let byteLength = 0;
	let replacedCharCount = 0;

	const pushChunk = (chunk: Uint8Array) => {
		chunks.push(chunk);
		byteLength += chunk.byteLength;
	};

	const pushObject = (objId: number, body: Uint8Array) => {
		offsets[objId] = byteLength;
		pushChunk(asciiBytes(`${objId} 0 obj\n`));
		pushChunk(body);
		pushChunk(asciiBytes("\nendobj\n"));
	};

	// PDF Header (including binary comment bytes per PDF 1.4 spec)
	pushChunk(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]));
	pushChunk(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

	// 1: Catalog
	pushObject(1, asciiBytes("<< /Type /Catalog /Pages 2 0 R >>"));

	// 2: Pages
	const kidsRefs = pageObjIds.map((id) => `${id} 0 R`).join(" ");
	pushObject(2, asciiBytes(`<< /Type /Pages /Kids [${kidsRefs}] /Count ${pages.length} >>`));

	// 3: Font
	pushObject(
		3,
		asciiBytes("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"),
	);

	// Page & Content objects
	for (let i = 0; i < pages.length; i += 1) {
		const pageObjId = 4 + i * 2;
		const contentObjId = 5 + i * 2;
		const streamResult = buildPageContentStream(pages[i] ?? []);
		replacedCharCount += streamResult.replacedCharCount;
		const streamBytes = streamResult.bytes;

		pushObject(
			pageObjId,
			asciiBytes(
				`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH_PT} ${PAGE_HEIGHT_PT}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>`,
			),
		);

		const streamObjBody = concatUint8Arrays([
			asciiBytes(`<< /Length ${streamBytes.byteLength} >>\nstream\n`),
			streamBytes,
			asciiBytes("endstream"),
		]);
		pushObject(contentObjId, streamObjBody);
	}

	// Cross-reference table
	const xrefOffset = byteLength;
	const xrefLines: string[] = [`xref\n0 ${totalObjects + 1}\n`, "0000000000 65535 f \n"];
	for (let id = 1; id <= totalObjects; id += 1) {
		const off = String(offsets[id] ?? 0).padStart(10, "0");
		xrefLines.push(`${off} 00000 n \n`);
	}
	pushChunk(asciiBytes(xrefLines.join("")));

	// Trailer
	pushChunk(
		asciiBytes(
			`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
		),
	);

	return {
		bytes: concatUint8Arrays(chunks),
		replacedCharCount,
	};
}

/**
 * Encodes plain-text cover letter content into a valid, self-contained single-page
 * or multi-page PDF 1.4 binary document using built-in Helvetica (WinAnsiEncoding).
 */
export function encodeCoverLetterPdfBytes(text: string): Uint8Array {
	return encodeCoverLetterPdfWithReport(text).bytes;
}

/**
 * Converts edited cover letter text into a `ResumeFilePayload` alongside the exact
 * count of non-WinAnsi characters replaced with `?`.
 */
export function buildCoverLetterPdfPayloadWithReport(
	text: string,
	options: CoverLetterPdfOptions = {},
): CoverLetterPdfPayloadReport {
	const fileName =
		options.fileName?.trim() || buildCoverLetterFileName(options.candidateName, options.company);
	const { bytes: pdfBytes, replacedCharCount } = encodeCoverLetterPdfWithReport(text);
	const base64Chunks = encodeBytesToBase64Chunks(pdfBytes);

	return {
		payload: {
			fileName,
			mimeType: "application/pdf",
			base64Chunks,
		},
		replacedCharCount,
	};
}

/**
 * Converts edited cover letter text into a `ResumeFilePayload` ready for
 * `replaceOrAttachFile` or `ATTACH_GENERATED_FILE`.
 */
export function buildCoverLetterPdfPayload(
	text: string,
	options: CoverLetterPdfOptions = {},
): ResumeFilePayload {
	return buildCoverLetterPdfPayloadWithReport(text, options).payload;
}
