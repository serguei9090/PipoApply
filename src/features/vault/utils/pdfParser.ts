import type {
	CandidateProfile,
	EducationEntry,
	ExperienceEntry,
	PersonalInfo,
	ResumeVariant,
} from "../../../core/schema";

export interface ResumeFileMeta {
	id?: string;
	name?: string;
	fileName?: string;
	mimeType?: string;
	fileSizeBytes?: number;
	blobKey?: string | null;
}

export interface ParsedResumeResult {
	profilePatch: Partial<CandidateProfile>;
	variant: ResumeVariant;
}

export async function extractTextFromPdf(data: ArrayBuffer | Uint8Array): Promise<string> {
	const pdfjsLib = await import("pdfjs-dist");
	if (typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function") {
		pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.min.mjs");
	}
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	const loadingTask = pdfjsLib.getDocument({ data: bytes });
	const doc = await loadingTask.promise;

	const pages: string[] = [];
	try {
		for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
			const page = await doc.getPage(pageNum);
			const content = await page.getTextContent();
			const lines: string[] = [];
			let currentLine = "";

			for (const item of content.items) {
				if (!("str" in item)) continue;
				const text = item.str;
				if (currentLine.length > 0 && !currentLine.endsWith(" ") && !text.startsWith(" ")) {
					currentLine += " ";
				}
				currentLine += text;
				if ("hasEOL" in item && item.hasEOL) {
					lines.push(currentLine.trim());
					currentLine = "";
				}
			}
			if (currentLine.trim().length > 0) {
				lines.push(currentLine.trim());
			}
			pages.push(lines.join("\n"));
		}
	} finally {
		await doc.destroy();
	}

	return pages.join("\n\n").trim();
}

const SECTION_PATTERNS: Array<{
	key: "summary" | "experience" | "education" | "skills";
	regex: RegExp;
}> = [
	{
		key: "summary",
		regex:
			/^(?:professional\s+summary|executive\s+summary|summary|profile|about\s+me|objective)\s*:?$/i,
	},
	{
		key: "experience",
		regex:
			/^(?:work\s+experience|professional\s+experience|experience|employment(?:\s+history)?|career\s+history)\s*:?$/i,
	},
	{
		key: "education",
		regex: /^(?:education|academic\s+background|education\s*&\s*certifications)\s*:?$/i,
	},
	{
		key: "skills",
		regex:
			/^(?:technical\s+skills|core\s+competencies|skills(?:\s*&\s*tools)?|technologies|proficiencies)\s*:?$/i,
	},
];

function matchSectionHeader(
	line: string,
): "summary" | "experience" | "education" | "skills" | null {
	const cleaned = line
		.replace(/^#+\s*/, "")
		.replace(/\*\*/g, "")
		.trim();
	if (cleaned.length === 0 || cleaned.length > 60) return null;
	for (const pattern of SECTION_PATTERNS) {
		if (pattern.regex.test(cleaned)) {
			return pattern.key;
		}
	}
	return null;
}

const DATE_RANGE_REGEX =
	/((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\d{4})\s*(?:-|–|—|to)\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\d{4}|Present|Current)/i;

function extractContactInfo(headerLines: string[]): Partial<PersonalInfo> {
	const text = headerLines.join("\n");
	const personal: Partial<PersonalInfo> = {};

	const firstLine = headerLines.find((l) => l.trim().length > 0)?.trim() ?? "";
	if (
		firstLine &&
		!firstLine.includes("@") &&
		!firstLine.includes("http") &&
		firstLine.split(/\s+/).length <= 5
	) {
		const cleanName = firstLine
			.replace(/^#+\s*/, "")
			.replace(/\*\*/g, "")
			.trim();
		personal.fullName = cleanName;
		const parts = cleanName.split(/\s+/);
		if (parts.length >= 2) {
			personal.firstName = parts[0] ?? "";
			personal.lastName = parts.slice(1).join(" ");
		}
	}

	const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
	if (emailMatch) {
		personal.email = emailMatch[0];
	}

	const phoneMatch = text.match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/);
	if (phoneMatch) {
		personal.phone = phoneMatch[0].trim();
	}

	const linkedinMatch = text.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s|)\],]+/i);
	if (linkedinMatch) {
		personal.linkedinUrl = linkedinMatch[0];
	}

	const githubMatch = text.match(/https?:\/\/(?:www\.)?github\.com\/[^\s|)\],]+/i);
	if (githubMatch) {
		personal.githubUrl = githubMatch[0];
	}

	const urlMatches = text.match(/https?:\/\/[^\s|)\],]+/gi) ?? [];
	for (const url of urlMatches) {
		const lower = url.toLowerCase();
		if (!lower.includes("linkedin.com") && !lower.includes("github.com")) {
			personal.portfolioUrl = url;
			break;
		}
	}

	return personal;
}

function parseExperienceLines(lines: string[]): ExperienceEntry[] {
	const entries: ExperienceEntry[] = [];
	let current: ExperienceEntry | null = null;

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;

		const isBullet = /^[-*•▪◦]\s+/.test(line);
		if (isBullet) {
			const bulletText = line.replace(/^[-*•▪◦]\s+/, "").trim();
			if (current && bulletText) {
				current.bullets.push(bulletText);
			}
			continue;
		}

		const dateMatch = line.match(DATE_RANGE_REGEX);
		const looksLikeHeader =
			dateMatch !== null ||
			line.includes(" | ") ||
			line.includes(" — ") ||
			line.includes(" - ") ||
			line.includes(" at ");

		if (looksLikeHeader) {
			if (current) entries.push(current);
			const startDate = dateMatch?.[1]?.trim() ?? "";
			const endDate = dateMatch?.[2]?.trim() ?? "";
			const withoutDate = dateMatch ? line.replace(dateMatch[0], "").trim() : line;
			const cleaned = withoutDate.replace(/[|—–-]+$/, "").trim();

			let title = cleaned;
			let company = "";
			const sepMatch = cleaned.match(/^(.+?)\s*(?:\||—|–|\s+-\s+|\s+at\s+)\s*(.+)$/i);
			if (sepMatch) {
				title = sepMatch[1]?.trim() ?? cleaned;
				company = sepMatch[2]?.trim() ?? "";
			}

			current = {
				id: `exp-${entries.length + 1}`,
				company,
				title,
				location: "",
				startDate,
				endDate,
				current: /present|current/i.test(endDate),
				summary: "",
				bullets: [],
			};
		} else if (current) {
			if (!current.company && current.bullets.length === 0) {
				current.company = line;
			} else {
				current.summary = current.summary ? `${current.summary} ${line}` : line;
			}
		}
	}

	if (current) entries.push(current);
	return entries;
}

function parseEducationLines(lines: string[]): EducationEntry[] {
	const entries: EducationEntry[] = [];
	for (const rawLine of lines) {
		const line = rawLine.replace(/^[-*•▪◦]\s+/, "").trim();
		if (!line) continue;

		const dateMatch = line.match(DATE_RANGE_REGEX);
		const yearMatch = !dateMatch ? line.match(/\b(19|20)\d{2}\b/) : null;
		const startDate = dateMatch?.[1]?.trim() ?? "";
		const endDate = dateMatch?.[2]?.trim() ?? yearMatch?.[0] ?? "";

		const cleaned = line
			.replace(dateMatch?.[0] ?? "", "")
			.replace(/[|—–-]+$/, "")
			.trim();
		const parts = cleaned.split(/\s*(?:\||—|–|,)\s*/).filter(Boolean);

		entries.push({
			id: `edu-${entries.length + 1}`,
			school: parts[0] ?? cleaned,
			degree: parts[1] ?? "",
			fieldOfStudy: parts[2] ?? "",
			startDate,
			endDate,
			gpa: "",
		});
	}
	return entries;
}

function parseSkillsLines(lines: string[]): string[] {
	const skills = new Set<string>();
	for (const rawLine of lines) {
		const withoutPrefix = rawLine
			.replace(/^[-*•▪◦]\s+/, "")
			.replace(/^[^:]{1,35}:\s*/, "")
			.trim();
		if (!withoutPrefix) continue;
		const tokens = withoutPrefix.split(/[,|•;/]+/);
		for (const token of tokens) {
			const clean = token.replace(/\*\*/g, "").trim();
			if (clean.length > 0 && clean.length <= 50) {
				skills.add(clean);
			}
		}
	}
	return Array.from(skills);
}

export function parseResumeText(
	rawText: string,
	fileMeta: ResumeFileMeta = {},
): ParsedResumeResult {
	const lines = rawText.split(/\r?\n/);
	const sections: Record<"header" | "summary" | "experience" | "education" | "skills", string[]> = {
		header: [],
		summary: [],
		experience: [],
		education: [],
		skills: [],
	};

	let activeSection: keyof typeof sections = "header";
	for (const line of lines) {
		const detected = matchSectionHeader(line);
		if (detected) {
			activeSection = detected;
			continue;
		}
		sections[activeSection].push(line);
	}

	const personalPatch = extractContactInfo(sections.header);
	const experience = parseExperienceLines(sections.experience);
	const education = parseEducationLines(sections.education);
	const skills = parseSkillsLines(sections.skills);
	const summary = sections.summary
		.map((l) => l.trim())
		.filter(Boolean)
		.join(" ");

	const now = new Date().toISOString();
	const fileName = fileMeta.fileName ?? "resume.pdf";
	const defaultName = fileName.replace(/\.[^.]+$/, "") || "Imported Resume";

	const variant: ResumeVariant = {
		id: fileMeta.id ?? `var-${Date.now()}`,
		name: fileMeta.name ?? defaultName,
		blobKey: fileMeta.blobKey ?? null,
		fileName,
		mimeType: fileMeta.mimeType ?? "application/pdf",
		fileSizeBytes: fileMeta.fileSizeBytes ?? rawText.length,
		summary,
		skills,
		rawText,
		createdAt: now,
		updatedAt: now,
	};

	const profilePatch: Partial<CandidateProfile> = {
		personal: {
			firstName: personalPatch.firstName ?? "",
			lastName: personalPatch.lastName ?? "",
			fullName: personalPatch.fullName ?? "",
			email: personalPatch.email ?? "",
			phone: personalPatch.phone ?? "",
			location: personalPatch.location ?? "",
			city: "",
			state: "",
			country: "United States",
			postalCode: "",
			linkedinUrl: personalPatch.linkedinUrl ?? "",
			githubUrl: personalPatch.githubUrl ?? "",
			portfolioUrl: personalPatch.portfolioUrl ?? "",
			websiteUrl: "",
		},
		experience,
		education,
	};

	return { profilePatch, variant };
}

export async function parsePdfResume(
	data: ArrayBuffer | Uint8Array,
	fileMeta: ResumeFileMeta = {},
): Promise<ParsedResumeResult> {
	const rawText = await extractTextFromPdf(data);
	const byteLength = data instanceof Uint8Array ? data.byteLength : data.byteLength;
	return parseResumeText(rawText, {
		...fileMeta,
		mimeType: fileMeta.mimeType ?? "application/pdf",
		fileSizeBytes: fileMeta.fileSizeBytes ?? byteLength,
	});
}
