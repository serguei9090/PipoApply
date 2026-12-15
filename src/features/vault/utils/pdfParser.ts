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
	const loadingTask = pdfjsLib.getDocument({
		data: bytes,
		verbosity: pdfjsLib.VerbosityLevel?.ERRORS ?? 0,
	});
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

type SectionKey = "summary" | "experience" | "education" | "skills" | "other";

const SECTION_PATTERNS: Array<{
	key: SectionKey;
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
			/^(?:technical\s+skills|core\s+competencies(?:\s*(?:&|and)\s*technical\s+(?:stack|skills))?|skills(?:\s*(?:&|and)\s*tools)?|technologies|technical\s+stack|proficiencies)\s*:?$/i,
	},
	{
		key: "other",
		regex:
			/^(?:(?:selected\s+)?certifications?(?:\s*(?:&|and)\s*(?:licenses?|training))?|awards?(?:\s*(?:&|and)\s*honors?)?|honors?(?:\s*(?:&|and)\s*awards?)?|(?:selected\s+)?projects?|publications?|languages?|volunteer(?:ing|\s+experience)?)\s*:?$/i,
	},
];

function matchSectionHeader(line: string): SectionKey | null {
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

	const linkedinMatch = text.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[^\s|)\],]+/i);
	if (linkedinMatch) {
		const raw = linkedinMatch[0];
		personal.linkedinUrl = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
	}

	const githubMatch = text.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/[^\s|)\],]+/i);
	if (githubMatch) {
		const raw = githubMatch[0];
		personal.githubUrl = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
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

const TOPIC_BULLET_REGEX = /^[A-Z][A-Za-z0-9\s&/+-]{1,40}:\s+\S/;
const INSTITUTION_REGEX = /\b(?:University|Universidad|College|Institute|School|Academy)\b/i;

function isLikelyRoleHeader(line: string, hasDate: boolean): boolean {
	if (line.length > 110) return false;
	if (TOPIC_BULLET_REGEX.test(line)) return false;
	if (/\.\s*$/.test(line) && !/\b(?:Inc|LLC|Ltd|Corp|Co)\.\s*$/i.test(line)) {
		return false;
	}
	return hasDate || /\s(?:\||—|–)\s/.test(line);
}

function appendOrStartBullet(bullets: string[], line: string, forceNew: boolean): void {
	if (forceNew || bullets.length === 0) {
		bullets.push(line);
		return;
	}
	const prev = bullets[bullets.length - 1] ?? "";
	const prevEndedSentence = /[.!?]$/.test(prev);
	const startsNewSentence = /^[A-Z]/.test(line);
	if (prevEndedSentence && startsNewSentence) {
		bullets.push(line);
	} else {
		bullets[bullets.length - 1] = `${prev} ${line}`;
	}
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
		const isLocationDateSubheader =
			current !== null &&
			!current.startDate &&
			!current.endDate &&
			current.bullets.length === 0 &&
			dateMatch !== null &&
			line.length <= 110;

		if (isLocationDateSubheader && current && dateMatch) {
			const startDate = dateMatch[1]?.trim() ?? "";
			const endDate = dateMatch[2]?.trim() ?? "";
			const remainingLocation = line
				.replace(dateMatch[0], "")
				.replace(/^[|—–,\s-]+|[|—–,\s-]+$/g, "")
				.trim();
			current.startDate = startDate;
			current.endDate = endDate;
			current.current = /present|current/i.test(endDate);
			if (remainingLocation) {
				current.location = remainingLocation;
			}
			continue;
		}

		if (isLikelyRoleHeader(line, dateMatch !== null)) {
			if (current) entries.push(current);
			const startDate = dateMatch?.[1]?.trim() ?? "";
			const endDate = dateMatch?.[2]?.trim() ?? "";
			const withoutDate = dateMatch ? line.replace(dateMatch[0], "").trim() : line;
			const cleaned = withoutDate.replace(/[|—–-]+$/, "").trim();

			let title = cleaned;
			let company = "";
			const sepMatch = cleaned.match(/^(.+?)\s*(?:\||—|–)\s*(.+)$/);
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
			const isTopicLine = TOPIC_BULLET_REGEX.test(line);
			if (
				!current.company &&
				current.bullets.length === 0 &&
				!isTopicLine &&
				line.length <= 60 &&
				!/[.!?]$/.test(line)
			) {
				current.company = line;
			} else {
				appendOrStartBullet(current.bullets, line, isTopicLine);
			}
		}
	}

	if (current) entries.push(current);
	return entries;
}

function splitDegreeAndField(text: string): { degree: string; fieldOfStudy: string } {
	const inMatch = text.match(/^(.+?)\s+in\s+(.+)$/i);
	if (inMatch?.[1] && inMatch[2]) {
		return {
			degree: inMatch[1].trim(),
			fieldOfStudy: inMatch[2].trim(),
		};
	}
	if (text.includes(",")) {
		const subParts = text.split(/\s*,\s*/).filter(Boolean);
		return {
			degree: subParts[0] ?? "",
			fieldOfStudy: subParts.slice(1).join(", "),
		};
	}
	return { degree: text, fieldOfStudy: "" };
}

function parseEducationLines(lines: string[]): EducationEntry[] {
	const mergedLines: string[] = [];
	for (const rawLine of lines) {
		const cleanedLine = rawLine.replace(/^[-*•▪◦]\s+/, "").trim();
		if (!cleanedLine) continue;
		if (mergedLines.length > 0 && /^(?:[—–|]|\()/.test(cleanedLine)) {
			mergedLines[mergedLines.length - 1] = `${mergedLines[mergedLines.length - 1]} ${cleanedLine}`;
		} else {
			mergedLines.push(cleanedLine);
		}
	}

	const entries: EducationEntry[] = [];
	for (const line of mergedLines) {
		const dateMatch = line.match(DATE_RANGE_REGEX);
		const yearMatch = !dateMatch ? line.match(/\b(19|20)\d{2}\b/) : null;
		const startDate = dateMatch?.[1]?.trim() ?? "";
		const endDate = dateMatch?.[2]?.trim() ?? yearMatch?.[0] ?? "";

		const cleaned = line
			.replace(dateMatch?.[0] ?? "", "")
			.replace(/\(\s*\)/g, "")
			.replace(/[|—–-]+$/, "")
			.trim();

		const primaryParts = cleaned.split(/\s*(?:\||—|–)\s*/).filter(Boolean);
		const parts = primaryParts.length > 1 ? primaryParts : cleaned.split(/\s*,\s*/).filter(Boolean);

		const institutionIdx = parts.findIndex((p) => INSTITUTION_REGEX.test(p));
		let school = "";
		let degree = "";
		let fieldOfStudy = "";

		if (institutionIdx >= 0) {
			school = parts[institutionIdx] ?? cleaned;
			const remaining = parts.filter((_, idx) => idx !== institutionIdx);
			if (remaining.length === 1 && remaining[0]) {
				const split = splitDegreeAndField(remaining[0]);
				degree = split.degree;
				fieldOfStudy = split.fieldOfStudy;
			} else {
				degree = remaining[0] ?? "";
				fieldOfStudy = remaining[1] ?? "";
			}
		} else {
			school = parts[0] ?? cleaned;
			if (parts.length === 2 && parts[1]) {
				const split = splitDegreeAndField(parts[1]);
				degree = split.degree;
				fieldOfStudy = split.fieldOfStudy;
			} else {
				degree = parts[1] ?? "";
				fieldOfStudy = parts[2] ?? "";
			}
		}

		entries.push({
			id: `edu-${entries.length + 1}`,
			school,
			degree,
			fieldOfStudy,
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
	const sections: Record<"header" | SectionKey, string[]> = {
		header: [],
		summary: [],
		experience: [],
		education: [],
		skills: [],
		other: [],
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
			preferredName: "",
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
