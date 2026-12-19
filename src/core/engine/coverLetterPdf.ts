import { type ResumeFilePayload, encodeBytesToBase64Chunks } from "../storage/blobVault";

const PAGE_WIDTH_PT = 612; // US Letter 8.5 in
const PAGE_HEIGHT_PT = 792; // US Letter 11 in
const MARGIN_LEFT_PT = 72; // 1 in
const MARGIN_TOP_PT = 72;
const MARGIN_BOTTOM_PT = 72;
const FONT_SIZE_PT = 11;
const LINE_HEIGHT_PT = 15.5;
const MAX_CHARS_PER_LINE = 82;

export interface CoverLetterPdfOptions {
	candidateName?: string;
	company?: string;
	fileName?: string;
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
 * Normalizes typography and replaces characters outside printable WinAnsi range
 * so the built-in Helvetica Type1 font renders clean glyphs without corruption.
 */
function normalizePdfText(raw: string): string {
	return raw
		.replace(/\r\n?/g, "\n")
		.replace(/[\u2018\u2019\u201A\u2032]/g, "'")
		.replace(/[\u201C\u201D\u201E\u2033]/g, '"')
		.replace(/\u2014/g, "--")
		.replace(/[\u2013\u2212]/g, "-")
		.replace(/\u2026/g, "...")
		.replace(/[\u2022\u25CF\u25E6]/g, "-")
		.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, " ")
		.replace(/\t/g, "    ");
}

function toWinAnsiByte(codePoint: number): number {
	if (codePoint >= 0x20 && codePoint <= 0x7e) {
		return codePoint;
	}
	if (codePoint >= 0xa0 && codePoint <= 0xff) {
		return codePoint;
	}
	return 0x3f; // '?'
}

function escapePdfLiteralString(line: string): Uint8Array {
	const out: number[] = [0x28]; // '('
	for (const ch of line) {
		const cp = ch.codePointAt(0) ?? 0x3f;
		const byte = toWinAnsiByte(cp);
		if (byte === 0x5c || byte === 0x28 || byte === 0x29) {
			out.push(0x5c); // '\\'
		}
		out.push(byte);
	}
	out.push(0x29); // ')'
	return new Uint8Array(out);
}

function wrapParagraph(paragraph: string, maxChars: number): string[] {
	const trimmed = paragraph.trim();
	if (!trimmed) return [""];

	const words = trimmed.split(/\s+/);
	const lines: string[] = [];
	let current = "";

	for (const word of words) {
		if (!current) {
			if (word.length <= maxChars) {
				current = word;
			} else {
				for (let i = 0; i < word.length; i += maxChars) {
					const chunk = word.slice(i, i + maxChars);
					if (i + maxChars < word.length) {
						lines.push(chunk);
					} else {
						current = chunk;
					}
				}
			}
			continue;
		}

		if (current.length + 1 + word.length <= maxChars) {
			current = `${current} ${word}`;
		} else {
			lines.push(current);
			if (word.length <= maxChars) {
				current = word;
			} else {
				current = "";
				for (let i = 0; i < word.length; i += maxChars) {
					const chunk = word.slice(i, i + maxChars);
					if (i + maxChars < word.length) {
						lines.push(chunk);
					} else {
						current = chunk;
					}
				}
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
		wrapped.push(...wrapParagraph(rawLine, MAX_CHARS_PER_LINE));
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

function buildPageContentStream(pageLines: string[]): Uint8Array {
	const startY = PAGE_HEIGHT_PT - MARGIN_TOP_PT - FONT_SIZE_PT;
	const parts: Uint8Array[] = [
		asciiBytes(
			`BT\n/F1 ${FONT_SIZE_PT} Tf\n${LINE_HEIGHT_PT} TL\n1 0 0 1 ${MARGIN_LEFT_PT} ${startY} Tm\n`,
		),
	];

	for (let i = 0; i < pageLines.length; i += 1) {
		const line = pageLines[i] ?? "";
		if (i > 0) {
			parts.push(asciiBytes("T*\n"));
		}
		if (line.length > 0) {
			parts.push(escapePdfLiteralString(line));
			parts.push(asciiBytes(" Tj\n"));
		}
	}

	parts.push(asciiBytes("ET\n"));
	return concatUint8Arrays(parts);
}

/**
 * Encodes plain-text cover letter content into a valid, self-contained single-page
 * or multi-page PDF 1.4 binary document using built-in Helvetica (WinAnsiEncoding).
 */
export function encodeCoverLetterPdfBytes(text: string): Uint8Array {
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
		const streamBytes = buildPageContentStream(pages[i] ?? []);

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

	return concatUint8Arrays(chunks);
}

/**
 * Converts edited cover letter text into a `ResumeFilePayload` ready for
 * `replaceOrAttachFile` or `ATTACH_GENERATED_FILE`.
 */
export function buildCoverLetterPdfPayload(
	text: string,
	options: CoverLetterPdfOptions = {},
): ResumeFilePayload {
	const fileName =
		options.fileName?.trim() || buildCoverLetterFileName(options.candidateName, options.company);
	const pdfBytes = encodeCoverLetterPdfBytes(text);
	const base64Chunks = encodeBytesToBase64Chunks(pdfBytes);

	return {
		fileName,
		mimeType: "application/pdf",
		base64Chunks,
	};
}
