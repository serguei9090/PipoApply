import type { EducationEntry, ExperienceEntry, PersonalInfo } from "../../../core/schema";
import {
	DATE_RANGE_REGEX,
	type ParsedResumeResult,
	type ResumeFileMeta,
	buildParsedResumeResult,
	extractContactDetails,
	parseSkillsList,
} from "./resumeParserCommon";

const MD_LINK_REGEX = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

function stripMarkdownFormatting(text: string): string {
	return text
		.replace(MD_LINK_REGEX, "$1")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/\*([^*]+)\*/g, "$1")
		.replace(/`([^`]+)`/g, "$1")
		.trim();
}

function classifyHeading(
	heading: string,
): "summary" | "experience" | "education" | "skills" | "other" {
	const normalized = heading.toLowerCase().trim();
	if (/^(?:professional\s+)?summary|profile|about|objective/.test(normalized)) return "summary";
	if (/^(?:work\s+|professional\s+)?experience|employment|career/.test(normalized)) {
		return "experience";
	}
	if (/^education|academic/.test(normalized)) return "education";
	if (/^(?:technical\s+)?skills|competencies|technologies|tools/.test(normalized)) return "skills";
	return "other";
}

function extractPersonalFromMarkdown(headerLines: string[]): PersonalInfo {
	const joined = headerLines.join("\n");

	let fullName: string | undefined;
	for (const line of headerLines) {
		const h1Match = line.match(/^#\s+(.+)$/);
		if (h1Match?.[1]) {
			fullName = stripMarkdownFormatting(h1Match[1]);
			break;
		}
	}

	const extraUrls: string[] = [];
	for (const match of joined.matchAll(MD_LINK_REGEX)) {
		if (match[2]) extraUrls.push(match[2]);
	}

	return extractContactDetails(joined, { fullName, extraUrls });
}

function parseExperienceBlock(lines: string[]): ExperienceEntry[] {
	const entries: ExperienceEntry[] = [];
	let current: ExperienceEntry | null = null;

	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		if (!trimmed) continue;

		if (/^###\s+/.test(trimmed)) {
			if (current) entries.push(current);
			const headingText = stripMarkdownFormatting(trimmed.replace(/^###\s+/, ""));
			const dateMatch = headingText.match(DATE_RANGE_REGEX);
			const withoutDate = dateMatch ? headingText.replace(dateMatch[0], "").trim() : headingText;
			const cleaned = withoutDate.replace(/[|—–-]+$/, "").trim();

			let title = cleaned;
			let company = "";
			const sepMatch = cleaned.match(/^(.+?)\s*(?:\||—|–|\s+-\s+|\s+at\s+)\s*(.+)$/i);
			if (sepMatch) {
				title = sepMatch[1]?.trim() ?? cleaned;
				company = sepMatch[2]?.trim() ?? "";
			}

			const endDate = dateMatch?.[2]?.trim() ?? "";
			current = {
				id: `exp-${entries.length + 1}`,
				company,
				title,
				location: "",
				startDate: dateMatch?.[1]?.trim() ?? "",
				endDate,
				current: /present|current/i.test(endDate),
				summary: "",
				bullets: [],
			};
			continue;
		}

		if (/^[-*+]\s+/.test(trimmed)) {
			const bullet = stripMarkdownFormatting(trimmed.replace(/^[-*+]\s+/, ""));
			if (current && bullet) {
				current.bullets.push(bullet);
			}
			continue;
		}

		// Sub-line (e.g., italicized date/location under ### Role | Company)
		if (current) {
			const cleanLine = stripMarkdownFormatting(trimmed);
			const dateMatch = cleanLine.match(DATE_RANGE_REGEX);
			if (dateMatch && !current.startDate) {
				current.startDate = dateMatch[1]?.trim() ?? "";
				current.endDate = dateMatch[2]?.trim() ?? "";
				current.current = /present|current/i.test(current.endDate);
				const remainder = cleanLine
					.replace(dateMatch[0], "")
					.replace(/^[\s|—–-]+|[\s|—–-]+$/g, "")
					.trim();
				if (remainder && !current.location) {
					current.location = remainder;
				}
			} else if (!current.summary && current.bullets.length === 0) {
				current.summary = cleanLine;
			}
		}
	}

	if (current) entries.push(current);
	return entries;
}

function parseEducationBlock(lines: string[]): EducationEntry[] {
	const entries: EducationEntry[] = [];
	for (const rawLine of lines) {
		const trimmed = rawLine.replace(/^[-*+###]\s+/, "").trim();
		if (!trimmed) continue;
		const cleanLine = stripMarkdownFormatting(trimmed);
		const dateMatch = cleanLine.match(DATE_RANGE_REGEX);
		const yearMatch = !dateMatch ? cleanLine.match(/\b(19|20)\d{2}\b/) : null;
		const startDate = dateMatch?.[1]?.trim() ?? "";
		const endDate = dateMatch?.[2]?.trim() ?? yearMatch?.[0] ?? "";

		const withoutDate = cleanLine
			.replace(dateMatch?.[0] ?? "", "")
			.replace(/[|—–-]+$/, "")
			.trim();
		const parts = withoutDate.split(/\s*(?:\||—|–|,)\s*/).filter(Boolean);

		entries.push({
			id: `edu-${entries.length + 1}`,
			school: parts[0] ?? withoutDate,
			degree: parts[1] ?? "",
			fieldOfStudy: parts[2] ?? "",
			startDate,
			endDate,
			gpa: "",
		});
	}
	return entries;
}

export function parseMarkdownResume(
	markdown: string,
	fileMeta: ResumeFileMeta = {},
): ParsedResumeResult {
	const lines = markdown.split(/\r?\n/);
	const headerLines: string[] = [];
	const sections: Record<"summary" | "experience" | "education" | "skills", string[]> = {
		summary: [],
		experience: [],
		education: [],
		skills: [],
	};

	let currentSection: "header" | "summary" | "experience" | "education" | "skills" | "other" =
		"header";

	for (const line of lines) {
		const h2Match = line.match(/^##\s+(.+)$/);
		if (h2Match?.[1]) {
			currentSection = classifyHeading(h2Match[1]);
			continue;
		}
		if (currentSection === "header") {
			headerLines.push(line);
		} else if (currentSection !== "other") {
			sections[currentSection].push(line);
		}
	}

	const personal = extractPersonalFromMarkdown(headerLines);
	const experience = parseExperienceBlock(sections.experience);
	const education = parseEducationBlock(sections.education);
	const skills = parseSkillsList(sections.skills, stripMarkdownFormatting);
	const summary = sections.summary
		.map((l) => stripMarkdownFormatting(l))
		.filter(Boolean)
		.join(" ");

	return buildParsedResumeResult({
		rawText: markdown,
		fileMeta,
		defaults: {
			defaultFileName: "resume.md",
			fallbackName: "Markdown Resume",
			defaultMimeType: "text/markdown",
		},
		personal,
		experience,
		education,
		summary,
		skills,
	});
}
