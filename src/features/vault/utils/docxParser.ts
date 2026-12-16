import { parseResumeText } from "./pdfParser";
import type { ParsedResumeResult, ResumeFileMeta } from "./resumeParserCommon";
import { readZipEntries } from "./zipReader";

export const DOCX_MIME_TYPE =
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const XML_NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

function decodeXmlEntities(text: string): string {
	return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
		if (entity.startsWith("#x") || entity.startsWith("#X")) {
			const code = Number.parseInt(entity.slice(2), 16);
			return Number.isNaN(code) ? match : String.fromCodePoint(code);
		}
		if (entity.startsWith("#")) {
			const code = Number.parseInt(entity.slice(1), 10);
			return Number.isNaN(code) ? match : String.fromCodePoint(code);
		}
		return XML_NAMED_ENTITIES[entity] ?? match;
	});
}

function extractParagraphText(paragraphXml: string): string {
	// Replace tabs with a separator space and explicit line breaks with newlines
	const withBreaks = paragraphXml
		.replace(/<w:tab\b[^>]*\/>/g, " | ")
		.replace(/<w:(?:br|cr)\b[^>]*\/>/g, "\n");

	const chunks: string[] = [];
	const tokenRe = /<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>|\n/g;
	for (const match of withBreaks.matchAll(tokenRe)) {
		if (match[0] === "\n") {
			chunks.push("\n");
		} else if (match[1] !== undefined) {
			chunks.push(decodeXmlEntities(match[1]));
		}
	}

	return chunks
		.join("")
		.split("\n")
		.map((line) => line.replace(/\s+/g, " ").trim())
		.join("\n")
		.trim();
}

export function extractTextFromWordXml(documentXml: string): string {
	const lines: string[] = [];
	const paragraphRe = /<w:p(?:\s+[^>]*)?>([\s\S]*?)<\/w:p>/g;

	for (const match of documentXml.matchAll(paragraphRe)) {
		const paragraphContent = match[1] ?? "";
		const text = extractParagraphText(paragraphContent);
		if (text.length > 0) {
			lines.push(text);
		}
	}

	return lines.join("\n").trim();
}

export async function extractTextFromDocx(data: ArrayBuffer | Uint8Array): Promise<string> {
	let entries: ReturnType<typeof readZipEntries>;
	try {
		entries = readZipEntries(data);
	} catch (err) {
		if (err instanceof Error && /password-protected|exceeds the maximum/i.test(err.message)) {
			throw err;
		}
		throw new Error(
			"Invalid or corrupted DOCX file. Please verify the file opens in Word and try again.",
		);
	}

	const documentEntry = entries.find((entry) => entry.name.toLowerCase() === "word/document.xml");
	if (!documentEntry) {
		throw new Error(
			"Invalid DOCX file: missing word/document.xml. Please upload a valid .docx resume.",
		);
	}

	const xml = await documentEntry.readText();
	return extractTextFromWordXml(xml);
}

export async function parseDocxResume(
	data: ArrayBuffer | Uint8Array,
	fileMeta: ResumeFileMeta = {},
): Promise<ParsedResumeResult> {
	const rawText = await extractTextFromDocx(data);
	const byteLength = data instanceof Uint8Array ? data.byteLength : data.byteLength;

	return parseResumeText(rawText, {
		...fileMeta,
		fileName: fileMeta.fileName ?? "resume.docx",
		mimeType: fileMeta.mimeType ?? DOCX_MIME_TYPE,
		fileSizeBytes: fileMeta.fileSizeBytes ?? byteLength,
	});
}
