import {
	type EducationEntry,
	type ExperienceEntry,
	type PersonalInfo,
	PersonalInfoSchema,
} from "../../../core/schema";
import { assertWithinSizeLimit } from "../../../core/storage/blobVault";
import { parsePdfResume } from "../../vault/utils/pdfParser";
import type { ProfilePatch } from "../../vault/utils/profileDiff";
import { extractContactDetails, splitFullName } from "../../vault/utils/resumeParserCommon";
import { readZipEntries } from "../../vault/utils/zipReader";

export interface LinkedInCsvBundle {
	profileCsv?: string;
	positionsCsv?: string;
	educationCsv?: string;
}

export interface LinkedInImportResult {
	source: "linkedin-pdf" | "linkedin-zip";
	sourceLabel: string;
	profilePatch: ProfilePatch;
}

/**
 * RFC 4180 CSV parser supporting quoted fields, escaped double quotes (""),
 * commas inside quotes, and multi-line quoted values.
 */
export function parseCsvRows(csvText: string): Array<Record<string, string>> {
	const cleaned = csvText.replace(/^\uFEFF/, "");
	const rows: string[][] = [];
	let currentRow: string[] = [];
	let currentField = "";
	let inQuotes = false;

	for (let i = 0; i < cleaned.length; i++) {
		const ch = cleaned[i];
		if (inQuotes) {
			if (ch === '"') {
				if (cleaned[i + 1] === '"') {
					currentField += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				currentField += ch;
			}
			continue;
		}

		if (ch === '"') {
			inQuotes = true;
		} else if (ch === ",") {
			currentRow.push(currentField.trim());
			currentField = "";
		} else if (ch === "\r") {
			if (cleaned[i + 1] === "\n") {
				i++;
			}
			currentRow.push(currentField.trim());
			if (currentRow.some((cell) => cell.length > 0)) {
				rows.push(currentRow);
			}
			currentRow = [];
			currentField = "";
		} else if (ch === "\n") {
			currentRow.push(currentField.trim());
			if (currentRow.some((cell) => cell.length > 0)) {
				rows.push(currentRow);
			}
			currentRow = [];
			currentField = "";
		} else {
			currentField += ch;
		}
	}

	if (currentField.length > 0 || currentRow.length > 0) {
		currentRow.push(currentField.trim());
		if (currentRow.some((cell) => cell.length > 0)) {
			rows.push(currentRow);
		}
	}

	if (rows.length < 2) {
		return [];
	}

	const headers = (rows[0] ?? []).map((h) => h.trim());
	const records: Array<Record<string, string>> = [];

	for (let r = 1; r < rows.length; r++) {
		const row = rows[r] ?? [];
		const record: Record<string, string> = {};
		for (let c = 0; c < headers.length; c++) {
			const header = headers[c];
			if (!header) continue;
			record[header.toLowerCase()] = (row[c] ?? "").trim();
		}
		records.push(record);
	}

	return records;
}

function getColumn(row: Record<string, string>, ...aliases: string[]): string {
	for (const alias of aliases) {
		const val = row[alias.toLowerCase()];
		if (val && val.trim().length > 0) {
			return val.trim();
		}
	}
	return "";
}

function parseGeoLocation(rawLocation: string): {
	location: string;
	city: string;
	state: string;
	country: string;
} {
	const cleaned = rawLocation.trim();
	if (!cleaned) {
		return { location: "", city: "", state: "", country: "" };
	}
	const parts = cleaned
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean);
	if (parts.length >= 3) {
		return {
			location: cleaned,
			city: parts[0] ?? "",
			state: parts[1] ?? "",
			country: parts[2] ?? "",
		};
	}
	if (parts.length === 2) {
		return {
			location: cleaned,
			city: parts[0] ?? "",
			state: parts[1] ?? "",
			country: "",
		};
	}
	return { location: cleaned, city: cleaned, state: "", country: "" };
}

function extractUrlsFromLinkedInWebsites(rawWebsites: string): string[] {
	if (!rawWebsites.trim()) return [];
	const urls: string[] = [];
	// LinkedIn exports websites like "[PORTFOLIO:https://example.com,BLOG:https://blog.example.com]"
	const matches = rawWebsites.match(/https?:\/\/[^\s,\]]+/gi) ?? [];
	for (const url of matches) {
		const cleaned = url.replace(/[)\]]+$/, "").trim();
		if (cleaned && !urls.includes(cleaned)) {
			urls.push(cleaned);
		}
	}
	return urls;
}

function parseProfileCsv(csvText: string): Partial<PersonalInfo> | undefined {
	const rows = parseCsvRows(csvText);
	const row = rows[0];
	if (!row) return undefined;

	const firstName = getColumn(row, "First Name");
	const lastName = getColumn(row, "Last Name");
	const fullName = [firstName, lastName].filter(Boolean).join(" ").trim();
	const email = getColumn(row, "Email Address", "Email");
	const phone = getColumn(row, "Phone Numbers", "Phone");
	const geo = parseGeoLocation(getColumn(row, "Geo Location", "Location", "Address"));
	const postalCode = getColumn(row, "Zip Code", "Postal Code");
	const websites = getColumn(row, "Websites", "Website");
	const profileUrl = getColumn(row, "Profile URL", "LinkedIn URL", "Public Profile URL");

	const extraUrls = extractUrlsFromLinkedInWebsites(websites);
	if (profileUrl) {
		extraUrls.unshift(profileUrl);
	}

	const contact = extractContactDetails([email, phone, websites, profileUrl].join(" "), {
		fullName: fullName || undefined,
		extraUrls,
	});

	const nameParts = fullName ? splitFullName(fullName) : { fullName: "", firstName, lastName };
	return PersonalInfoSchema.parse({
		...contact,
		firstName: firstName || nameParts.firstName,
		lastName: lastName || nameParts.lastName,
		fullName: fullName || contact.fullName,
		email: email || contact.email,
		phone: phone || contact.phone,
		location: geo.location || contact.location,
		city: geo.city || contact.city,
		state: geo.state || contact.state,
		country: geo.country || contact.country,
		postalCode: postalCode || contact.postalCode,
	});
}

function parsePositionsCsv(csvText: string): ExperienceEntry[] {
	const rows = parseCsvRows(csvText);
	const entries: ExperienceEntry[] = [];

	for (const row of rows) {
		const company = getColumn(row, "Company Name", "Company");
		const title = getColumn(row, "Title", "Position");
		if (!company && !title) continue;

		const location = getColumn(row, "Location");
		const startDate = getColumn(row, "Started On", "Start Date");
		const finishedOn = getColumn(row, "Finished On", "End Date");
		const isCurrent = Boolean(startDate) && (!finishedOn || /present|current/i.test(finishedOn));
		const endDate = finishedOn || (isCurrent ? "Present" : "");
		const description = getColumn(row, "Description");
		const bullets = description
			? description
					.split(/\r?\n/)
					.map((line) => line.replace(/^[-*•▪◦]\s+/, "").trim())
					.filter(Boolean)
			: [];

		entries.push({
			id: `exp-li-${entries.length + 1}`,
			company,
			title,
			location,
			startDate,
			endDate,
			current: isCurrent,
			summary: "",
			bullets,
		});
	}

	return entries;
}

function parseEducationCsv(csvText: string): EducationEntry[] {
	const rows = parseCsvRows(csvText);
	const entries: EducationEntry[] = [];

	for (const row of rows) {
		const school = getColumn(row, "School Name", "School");
		const degree = getColumn(row, "Degree Name", "Degree");
		if (!school && !degree) continue;

		const fieldOfStudy = getColumn(row, "Field Of Study", "Field of Study", "Notes");
		const startDate = getColumn(row, "Start Date");
		const endDate = getColumn(row, "End Date");

		entries.push({
			id: `edu-li-${entries.length + 1}`,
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

export function parseLinkedInCsvBundle(bundle: LinkedInCsvBundle): ProfilePatch {
	const personal = bundle.profileCsv ? parseProfileCsv(bundle.profileCsv) : undefined;
	const experience = bundle.positionsCsv ? parsePositionsCsv(bundle.positionsCsv) : [];
	const education = bundle.educationCsv ? parseEducationCsv(bundle.educationCsv) : [];

	return {
		personal,
		experience,
		education,
	};
}

function normalizeLinkedInPdfPatch(patch: ProfilePatch): ProfilePatch {
	if (!patch.personal?.linkedinUrl) {
		return patch;
	}
	const cleanedLinkedin = patch.personal.linkedinUrl.replace(/\s*\(LinkedIn\)$/i, "").trim();
	return {
		...patch,
		personal: {
			...patch.personal,
			linkedinUrl: cleanedLinkedin,
		},
	};
}

function findCsvEntryName(entries: Array<{ name: string }>, targetFileName: string): string | null {
	const targetLower = targetFileName.toLowerCase();
	const match = entries.find((entry) => {
		const normalized = entry.name.replace(/\\/g, "/").toLowerCase();
		return normalized === targetLower || normalized.endsWith(`/${targetLower}`);
	});
	return match?.name ?? null;
}

export interface LinkedInImportOptions {
	parsePdf?: typeof parsePdfResume;
}

export async function parseLinkedInImportFile(
	file: File,
	options: LinkedInImportOptions = {},
): Promise<LinkedInImportResult> {
	const { parsePdf = parsePdfResume } = options;
	assertWithinSizeLimit(file.size);

	const lowerName = file.name.toLowerCase();
	const isPdf = lowerName.endsWith(".pdf") || file.type === "application/pdf";
	const isZip =
		lowerName.endsWith(".zip") ||
		file.type === "application/zip" ||
		file.type === "application/x-zip-compressed";

	if (!isPdf && !isZip) {
		throw new Error(
			"Unsupported LinkedIn export format. Choose a LinkedIn Save to PDF (.pdf) or LinkedIn data export archive (.zip).",
		);
	}

	const buffer = await file.arrayBuffer();
	assertWithinSizeLimit(buffer.byteLength);

	if (isPdf) {
		const parsed = await parsePdf(buffer, {
			fileName: file.name,
			mimeType: "application/pdf",
			fileSizeBytes: buffer.byteLength,
		});
		return {
			source: "linkedin-pdf",
			sourceLabel: file.name,
			profilePatch: normalizeLinkedInPdfPatch(parsed.profilePatch),
		};
	}

	const entries = readZipEntries(buffer);
	const profileName = findCsvEntryName(entries, "Profile.csv");
	const positionsName = findCsvEntryName(entries, "Positions.csv");
	const educationName = findCsvEntryName(entries, "Education.csv");

	if (!profileName && !positionsName && !educationName) {
		throw new Error(
			"No LinkedIn profile CSV files (Profile.csv, Positions.csv, or Education.csv) were found in this ZIP archive.",
		);
	}

	const [profileCsv, positionsCsv, educationCsv] = await Promise.all([
		profileName
			? entries.find((e) => e.name === profileName)?.readText()
			: Promise.resolve(undefined),
		positionsName
			? entries.find((e) => e.name === positionsName)?.readText()
			: Promise.resolve(undefined),
		educationName
			? entries.find((e) => e.name === educationName)?.readText()
			: Promise.resolve(undefined),
	]);

	const profilePatch = parseLinkedInCsvBundle({
		profileCsv,
		positionsCsv,
		educationCsv,
	});

	return {
		source: "linkedin-zip",
		sourceLabel: file.name,
		profilePatch,
	};
}
