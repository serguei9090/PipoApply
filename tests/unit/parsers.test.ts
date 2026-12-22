import { describe, expect, it } from "bun:test";
import { createInflateRaw } from "node:zlib";
import { type ApplicationHistoryEntry, ResumeVariantSchema } from "../../src/core/schema";
import { MAX_RESUME_BLOB_BYTES, createMemoryBlobVault } from "../../src/core/storage";
import {
	buildRoleFingerprint,
	extractJobKey,
	findDuplicateApplication,
	normalizeCanonicalUrl,
} from "../../src/features/history/utils/historyDedup";
import {
	parseCsvRows,
	parseLinkedInCsvBundle,
	parseLinkedInImportFile,
} from "../../src/features/profile/utils/linkedinImport";
import { getAttachmentBadgeLabel } from "../../src/features/vault/components/VariantCard";
import {
	DOCX_MIME_TYPE,
	extractTextFromDocx,
	parseDocxResume,
} from "../../src/features/vault/utils/docxParser";
import { parseMarkdownResume } from "../../src/features/vault/utils/markdownParser";
import { parseResumeText } from "../../src/features/vault/utils/pdfParser";
import { importResumeFile } from "../../src/features/vault/utils/resumeImport";
import { readZipEntries } from "../../src/features/vault/utils/zipReader";

describe("parseResumeText (PDF text heuristics)", () => {
	it("extracts personal contact info, summary, experience, education, and skills", () => {
		const sampleText = [
			"Jane Doe",
			"jane.doe@example.com | (555) 123-4567 | https://linkedin.com/in/janedoe | https://github.com/janedoe",
			"",
			"SUMMARY",
			"Senior Data Analyst focused on mobile gaming and ad monetization.",
			"",
			"WORK EXPERIENCE",
			"Senior Data Analyst | Acme Games | Jan 2022 - Present",
			"- Built Snowflake + dbt pipelines for ad revenue attribution.",
			"- Improved ARPDAU by 14% across iOS and Android.",
			"",
			"EDUCATION",
			"University of Florida | PhD | Statistics | 2016 - 2020",
			"",
			"TECHNICAL SKILLS",
			"Languages: SQL, Python, TypeScript",
			"BI & Cloud: Snowflake, Looker, Hex, dbt",
		].join("\n");

		const { profilePatch, variant } = parseResumeText(sampleText, {
			fileName: "Jane_Doe_Senior.pdf",
			blobKey: "blob-1",
		});

		expect(profilePatch.personal?.fullName).toBe("Jane Doe");
		expect(profilePatch.personal?.firstName).toBe("Jane");
		expect(profilePatch.personal?.lastName).toBe("Doe");
		expect(profilePatch.personal?.email).toBe("jane.doe@example.com");
		expect(profilePatch.personal?.phone).toBe("(555) 123-4567");
		expect(profilePatch.personal?.linkedinUrl).toBe("https://linkedin.com/in/janedoe");
		expect(profilePatch.personal?.githubUrl).toBe("https://github.com/janedoe");

		expect(profilePatch.experience?.length).toBe(1);
		expect(profilePatch.experience?.[0]?.title).toBe("Senior Data Analyst");
		expect(profilePatch.experience?.[0]?.company).toBe("Acme Games");
		expect(profilePatch.experience?.[0]?.current).toBe(true);
		expect(profilePatch.experience?.[0]?.bullets.length).toBe(2);

		expect(profilePatch.education?.length).toBe(1);
		expect(profilePatch.education?.[0]?.school).toBe("University of Florida");
		expect(profilePatch.education?.[0]?.degree).toBe("PhD");

		expect(variant.name).toBe("Jane_Doe_Senior");
		expect(variant.blobKey).toBe("blob-1");
		expect(variant.skills).toContain("SQL");
		expect(variant.skills).toContain("Snowflake");
		expect(variant.summary).toContain("Senior Data Analyst");
	});

	it("handles real-world PDF quirks: schemeless URLs, two-line headers, dropped bullets, degree-first education, and section boundaries", () => {
		const realWorldText = [
			"Cinthya Rodriguez, PhD",
			"Miami, FL | cinthya@example.com | (305) 555-0199 | linkedin.com/in/cinthya-rodriguez | github.com/crhdez",
			"",
			"CORE COMPETENCIES & TECHNICAL STACK",
			"Analytics: SQL (Snowflake), Python (Pandas), dbt, Looker, Hex",
			"",
			"PROFESSIONAL EXPERIENCE",
			"Senior Data Analyst | Stillfront Group",
			"Miami, FL | Oct 2021 – Oct 2024",
			"Ad Monetization: Owned waterfall optimization and mediation testing at scale across",
			"AppLovin MAX and LevelPlay, improving ARPDAU by 14%.",
			"Collaborated with product teams at multiple studios to launch live-ops A/B tests and",
			"automated executive dashboards in Looker.",
			"",
			"Associate Professor — Universidad de Cienfuegos",
			"Cienfuegos, Cuba | Sep 2011 – Sep 2021",
			"Led quantitative research methods courses and mentored graduate students at the faculty of education.",
			"",
			"EDUCATION",
			"Doctor of Science (PhD) — Universidad de Cienfuegos, Cuba (Jan 2017 – Jun 2019)",
			"Master's Degree, Education — Universidad de Cienfuegos, Cuba (Jan 2014 – Jun 2016)",
			"",
			"SELECTED CERTIFICATIONS",
			"Snowflake SnowPro Core Certification (2024)",
			"Google Data Analytics Professional Certificate",
			"",
			"AWARDS",
			"National Science Research Award (2019)",
			"",
			"PROJECTS",
			"Ad Monetization Analytics Dashboard — React & SQL",
		].join("\n");

		const { profilePatch, variant } = parseResumeText(realWorldText, {
			fileName: "Cinthya_Rodriguez_Senior.pdf",
		});

		// Fix 6: schemeless LinkedIn and GitHub URLs get https:// prepended
		expect(profilePatch.personal?.linkedinUrl).toBe("https://linkedin.com/in/cinthya-rodriguez");
		expect(profilePatch.personal?.githubUrl).toBe("https://github.com/crhdez");

		// Fix 5: CORE COMPETENCIES & TECHNICAL STACK maps to skills
		expect(variant.skills).toContain("SQL (Snowflake)");
		expect(variant.skills).toContain("dbt");
		expect(variant.skills).toContain("Looker");

		// Fixes 1, 2, 3: exactly 2 roles (no fake roles from " at " or line 2 metadata),
		// two-line headers merged, and dropped-bullet lines preserved with wrapped continuations
		expect(profilePatch.experience?.length).toBe(2);

		const role1 = profilePatch.experience?.[0];
		expect(role1?.title).toBe("Senior Data Analyst");
		expect(role1?.company).toBe("Stillfront Group");
		expect(role1?.location).toBe("Miami, FL");
		expect(role1?.startDate).toBe("Oct 2021");
		expect(role1?.endDate).toBe("Oct 2024");
		expect(role1?.current).toBe(false);
		expect(role1?.summary).toBe("");
		expect(role1?.bullets).toEqual([
			"Ad Monetization: Owned waterfall optimization and mediation testing at scale across AppLovin MAX and LevelPlay, improving ARPDAU by 14%.",
			"Collaborated with product teams at multiple studios to launch live-ops A/B tests and automated executive dashboards in Looker.",
		]);

		const role2 = profilePatch.experience?.[1];
		expect(role2?.title).toBe("Associate Professor");
		expect(role2?.company).toBe("Universidad de Cienfuegos");
		expect(role2?.location).toBe("Cienfuegos, Cuba");
		expect(role2?.startDate).toBe("Sep 2011");
		expect(role2?.endDate).toBe("Sep 2021");
		expect(role2?.bullets).toEqual([
			"Led quantitative research methods courses and mentored graduate students at the faculty of education.",
		]);

		// Fixes 4 & 5: degree-first education parsed cleanly without leftover "()",
		// and certifications/awards/projects do not bleed into education
		expect(profilePatch.education?.length).toBe(2);
		expect(profilePatch.education?.[0]).toMatchObject({
			school: "Universidad de Cienfuegos, Cuba",
			degree: "Doctor of Science (PhD)",
			fieldOfStudy: "",
			startDate: "Jan 2017",
			endDate: "Jun 2019",
		});
		expect(profilePatch.education?.[1]).toMatchObject({
			school: "Universidad de Cienfuegos, Cuba",
			degree: "Master's Degree",
			fieldOfStudy: "Education",
			startDate: "Jan 2014",
			endDate: "Jun 2016",
		});
	});

	it('parses education lines using "in" separator and wrapped multi-line entries', () => {
		const rawText = [
			"Jane Doe",
			"jane@example.com",
			"",
			"EDUCATION",
			"Master's Degree, Education",
			"— Universidad de Cienfuegos, Cuba",
			"(Jan 2014 – Jun 2016)",
			"Bachelor of Science (B.S.) in Computer Engineering",
			"— Universidad de Cienfuegos, Cuba",
			"(Sep 2006 – Jul 2011)",
		].join("\n");

		const { profilePatch } = parseResumeText(rawText, { fileName: "edu.pdf" });
		expect(profilePatch.education?.length).toBe(2);
		expect(profilePatch.education?.[0]).toMatchObject({
			school: "Universidad de Cienfuegos, Cuba",
			degree: "Master's Degree",
			fieldOfStudy: "Education",
			startDate: "Jan 2014",
			endDate: "Jun 2016",
		});
		expect(profilePatch.education?.[1]).toMatchObject({
			school: "Universidad de Cienfuegos, Cuba",
			degree: "Bachelor of Science (B.S.)",
			fieldOfStudy: "Computer Engineering",
			startDate: "Sep 2006",
			endDate: "Jul 2011",
		});
	});
});

describe("parseMarkdownResume", () => {
	it("parses headings, markdown links, experience bullets, education, and skills", () => {
		const md = [
			"# Jane Doe",
			"jane.doe@example.com | 555-987-6543 | [LinkedIn](https://www.linkedin.com/in/janedoe) | [Portfolio](https://janedoe.dev)",
			"",
			"## Summary",
			"Analytics leader specializing in experimentation and SQL.",
			"",
			"## Experience",
			"### Lead Data Analyst | Studio Nova",
			"*Mar 2021 - Present | Remote*",
			"- Designed **A/B testing** framework for live-ops events.",
			"- Automated weekly executive dashboards in Looker.",
			"",
			"## Education",
			"- MIT | MS | Data Science | 2019",
			"",
			"## Skills",
			"- **Core:** SQL, Python, dbt, Airflow",
		].join("\n");

		const { profilePatch, variant } = parseMarkdownResume(md, { fileName: "base_resume.md" });

		expect(profilePatch.personal?.fullName).toBe("Jane Doe");
		expect(profilePatch.personal?.email).toBe("jane.doe@example.com");
		expect(profilePatch.personal?.linkedinUrl).toBe("https://www.linkedin.com/in/janedoe");
		expect(profilePatch.personal?.portfolioUrl).toBe("https://janedoe.dev");

		expect(profilePatch.experience?.length).toBe(1);
		expect(profilePatch.experience?.[0]?.title).toBe("Lead Data Analyst");
		expect(profilePatch.experience?.[0]?.company).toBe("Studio Nova");
		expect(profilePatch.experience?.[0]?.startDate).toBe("Mar 2021");
		expect(profilePatch.experience?.[0]?.current).toBe(true);
		expect(profilePatch.experience?.[0]?.location).toBe("Remote");
		expect(profilePatch.experience?.[0]?.bullets[0]).toBe(
			"Designed A/B testing framework for live-ops events.",
		);

		expect(profilePatch.education?.length).toBe(1);
		expect(profilePatch.education?.[0]?.school).toBe("MIT");
		expect(variant.skills).toEqual(["SQL", "Python", "dbt", "Airflow"]);
		expect(variant.mimeType).toBe("text/markdown");
	});

	it("extracts scheme-less LinkedIn and GitHub links identically to PDF imports", () => {
		const md = [
			"# Alex Rivera",
			"alex@example.com | (415) 555-0142 | linkedin.com/in/alex-rivera | www.github.com/arivera",
			"",
			"## Skills",
			"- TypeScript, React, SQL",
		].join("\n");

		const pdfText = [
			"Alex Rivera",
			"alex@example.com | (415) 555-0142 | linkedin.com/in/alex-rivera | www.github.com/arivera",
			"",
			"SKILLS",
			"TypeScript, React, SQL",
		].join("\n");

		const mdResult = parseMarkdownResume(md, { fileName: "alex.md" });
		const pdfResult = parseResumeText(pdfText, { fileName: "alex.pdf" });

		expect(mdResult.profilePatch.personal?.linkedinUrl).toBe("https://linkedin.com/in/alex-rivera");
		expect(mdResult.profilePatch.personal?.githubUrl).toBe("https://www.github.com/arivera");
		expect(mdResult.profilePatch.personal?.linkedinUrl).toBe(
			pdfResult.profilePatch.personal?.linkedinUrl,
		);
		expect(mdResult.profilePatch.personal?.githubUrl).toBe(
			pdfResult.profilePatch.personal?.githubUrl,
		);
	});

	it("populates all PersonalInfoSchema defaults and uses TextEncoder byte length for fallback size", () => {
		const multiByteMd = "# José García\n## Summary\nAnalista de datos — España";
		const multiBytePdf = "José García\nSUMMARY\nAnalista de datos — España";

		const mdResult = parseMarkdownResume(multiByteMd);
		const pdfResult = parseResumeText(multiBytePdf);

		const expectedDefaults = {
			firstName: "José",
			lastName: "García",
			preferredName: "",
			fullName: "José García",
			email: "",
			phone: "",
			phoneCountryCode: "",
			pronouns: "",
			streetAddress: "",
			location: "",
			city: "",
			state: "",
			country: "",
			postalCode: "",
			linkedinUrl: "",
			githubUrl: "",
			portfolioUrl: "",
			websiteUrl: "",
		};

		expect(mdResult.profilePatch.personal).toEqual(expectedDefaults);
		expect(pdfResult.profilePatch.personal).toEqual(expectedDefaults);

		expect(mdResult.variant.fileSizeBytes).toBe(new TextEncoder().encode(multiByteMd).byteLength);
		expect(pdfResult.variant.fileSizeBytes).toBe(new TextEncoder().encode(multiBytePdf).byteLength);
		expect(pdfResult.variant.fileSizeBytes).toBeGreaterThan(multiBytePdf.length);
	});
});

describe("historyDedup", () => {
	it("normalizes canonical URLs by stripping tracking params, hash, and trailing slashes", () => {
		const normalized = normalizeCanonicalUrl(
			"https://Job-Boards.Greenhouse.io/acme/jobs/123456/?utm_source=linkedin&gh_src=abc#app",
		);
		expect(normalized).toBe("https://job-boards.greenhouse.io/acme/jobs/123456");
	});

	it("extracts ATS jobKeys for Greenhouse, Lever, and Ashby", () => {
		expect(extractJobKey("https://job-boards.greenhouse.io/acme/jobs/7654321?gh_src=x")).toEqual({
			atsPlatform: "greenhouse",
			jobKey: "greenhouse:7654321",
		});
		expect(extractJobKey("https://acme.com/careers?gh_jid=998877")).toEqual({
			atsPlatform: "greenhouse",
			jobKey: "greenhouse:998877",
		});
		expect(
			extractJobKey("https://jobs.lever.co/acme/123e4567-e89b-12d3-a456-426614174000/apply"),
		).toEqual({
			atsPlatform: "lever",
			jobKey: "lever:acme/123e4567-e89b-12d3-a456-426614174000",
		});
		expect(
			extractJobKey(
				"https://jobs.ashbyhq.com/acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/application",
			),
		).toEqual({
			atsPlatform: "ashby",
			jobKey: "ashby:acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		});
	});

	it("builds normalized role fingerprints and detects exact vs soft duplicates", () => {
		expect(buildRoleFingerprint("Acme, Inc.", "Senior Data Analyst (Remote)")).toBe(
			"acme inc::senior data analyst remote",
		);

		const existing: ApplicationHistoryEntry[] = [
			{
				id: "hist-1",
				canonicalUrl: "https://job-boards.greenhouse.io/acme/jobs/55555",
				rawUrl: "https://job-boards.greenhouse.io/acme/jobs/55555",
				jobKey: "greenhouse:55555",
				roleFingerprint: "acme::senior data analyst",
				company: "Acme",
				role: "Senior Data Analyst",
				atsPlatform: "greenhouse",
				resumeVariantId: null,
				status: "submitted",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				notes: "",
				jobDescription: "",
				matchScore: null,
			},
		];

		// Exact match via jobKey even on a different domain (?gh_jid=55555)
		const exactByKey = findDuplicateApplication(
			{ url: "https://acme.com/careers?gh_jid=55555" },
			existing,
		);
		expect(exactByKey.matchType).toBe("exact");
		expect(exactByKey.matchedBy).toBe("jobKey");

		// Soft match via (company, role) on a different URL
		const softByRole = findDuplicateApplication(
			{
				url: "https://jobs.lever.co/acme/99999999-1111-2222-3333-444444444444",
				company: "Acme",
				role: "Senior Data Analyst",
			},
			existing,
		);
		expect(softByRole.matchType).toBe("soft");
		expect(softByRole.matchedBy).toBe("roleFingerprint");

		// No match
		const noMatch = findDuplicateApplication(
			{
				url: "https://jobs.ashbyhq.com/other/11111111-2222-3333-4444-555555555555",
				company: "Other Co",
				role: "Staff Engineer",
			},
			existing,
		);
		expect(noMatch.matchType).toBe("none");
	});
});

interface ZipBuildEntry {
	name: string;
	content: string | Uint8Array<ArrayBuffer>;
	deflate?: boolean;
	encrypted?: boolean;
	uncompressedSizeOverride?: number;
	rawCompressedBytes?: Uint8Array<ArrayBuffer>;
}

function buildTestZip(entries: ZipBuildEntry[]): Uint8Array<ArrayBuffer> {
	const encoder = new TextEncoder();
	const localParts: Uint8Array[] = [];
	const centralParts: Uint8Array[] = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBytes = encoder.encode(entry.name);
		const rawBytes: Uint8Array<ArrayBuffer> =
			typeof entry.content === "string"
				? new Uint8Array(encoder.encode(entry.content))
				: entry.content;
		const compressedBytes =
			entry.rawCompressedBytes ??
			(entry.deflate ? new Uint8Array(Bun.deflateSync(rawBytes)) : rawBytes);
		const method = entry.deflate ? 8 : 0;
		const flags = entry.encrypted ? 0x01 : 0x00;
		const declaredUncompressedSize = entry.uncompressedSizeOverride ?? rawBytes.length;

		const localHeader = new Uint8Array(30 + nameBytes.length);
		const lv = new DataView(localHeader.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint16(6, flags, true);
		lv.setUint16(8, method, true);
		lv.setUint32(18, compressedBytes.length, true);
		lv.setUint32(22, declaredUncompressedSize, true);
		lv.setUint16(26, nameBytes.length, true);
		localHeader.set(nameBytes, 30);

		localParts.push(localHeader, compressedBytes);

		const centralHeader = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(centralHeader.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, 20, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(8, flags, true);
		cv.setUint16(10, method, true);
		cv.setUint32(20, compressedBytes.length, true);
		cv.setUint32(24, declaredUncompressedSize, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint32(42, offset, true);
		centralHeader.set(nameBytes, 46);
		centralParts.push(centralHeader);

		offset += localHeader.length + compressedBytes.length;
	}

	const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);

	const totalSize = offset + centralSize + eocd.length;
	const out = new Uint8Array(totalSize);
	let pos = 0;
	for (const part of [...localParts, ...centralParts, eocd]) {
		out.set(part, pos);
		pos += part.length;
	}
	return out;
}

function buildMinimalDocx(
	paragraphs: string[],
	options: { deflate?: boolean } = {},
): Uint8Array<ArrayBuffer> {
	const bodyXml = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join("");
	const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`;
	return buildTestZip([
		{
			name: "word/document.xml",
			content: docXml,
			deflate: options.deflate ?? false,
		},
	]);
}

describe("DOCX parsing & vault blob persistence", () => {
	it("extracts text from stored and deflated .docx files and parses structured fields", async () => {
		const paragraphs = [
			"Elena Rostova",
			"elena@example.com | (415) 555-0188 | https://linkedin.com/in/elenarostova",
			"SUMMARY",
			"Staff Backend Engineer building distributed systems &amp; telemetry.",
			"WORK EXPERIENCE",
			"Staff Engineer | Orbital Labs | Jan 2022 &#x2013; Present",
			"- Designed multi-region event ingestion pipeline.",
			"EDUCATION",
			"Stanford University | MS | Computer Science | 2016 - 2018",
			"TECHNICAL SKILLS",
			"Go, TypeScript, PostgreSQL, Kubernetes",
		];

		const storedDocx = buildMinimalDocx(paragraphs, { deflate: false });
		const deflatedDocx = buildMinimalDocx(paragraphs, { deflate: true });

		const storedText = await extractTextFromDocx(storedDocx);
		expect(storedText).toContain("Elena Rostova");
		expect(storedText).toContain("distributed systems & telemetry.");

		const parsed = await parseDocxResume(deflatedDocx, {
			fileName: "Elena_Rostova_Resume.docx",
			blobKey: "resume:var-docx",
		});

		expect(parsed.profilePatch.personal?.fullName).toBe("Elena Rostova");
		expect(parsed.profilePatch.personal?.email).toBe("elena@example.com");
		expect(parsed.profilePatch.personal?.linkedinUrl).toBe("https://linkedin.com/in/elenarostova");
		expect(parsed.profilePatch.experience?.length).toBe(1);
		expect(parsed.profilePatch.experience?.[0]?.company).toBe("Orbital Labs");
		expect(parsed.profilePatch.education?.[0]?.school).toBe("Stanford University");
		expect(parsed.variant.skills).toContain("TypeScript");
		expect(parsed.variant.mimeType).toBe(DOCX_MIME_TYPE);
		expect(parsed.variant.blobKey).toBe("resume:var-docx");
	});

	it("rejects corrupt and password-protected .docx files with clear errors", async () => {
		const corrupt = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
		await expect(extractTextFromDocx(corrupt)).rejects.toThrow(/Invalid or corrupted DOCX/);

		const ole2Encrypted = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
		await expect(extractTextFromDocx(ole2Encrypted)).rejects.toThrow(/password-protected/i);

		const encryptedZip = buildTestZip([
			{ name: "word/document.xml", content: "<w:document/>", encrypted: true },
		]);
		await expect(extractTextFromDocx(encryptedZip)).rejects.toThrow(/password-protected/i);
	});

	it("aborts streaming deflate decompression when a spoofed entry exceeds MAX_RESUME_BLOB_BYTES", async () => {
		const zipBombBytes = buildTestZip([
			{
				name: "word/document.xml",
				content: new Uint8Array(32 * 1024 * 1024),
				deflate: true,
				uncompressedSizeOverride: 10,
			},
		]);

		const originalDecompressionStream = globalThis.DecompressionStream;
		let totalInflatedBytes = 0;

		class CountingDecompressionStream {
			readable: ReadableStream<Uint8Array<ArrayBuffer>>;
			writable: WritableStream<BufferSource>;

			constructor(format: CompressionFormat) {
				if (typeof originalDecompressionStream === "function") {
					const inner = new originalDecompressionStream(format);
					this.writable = inner.writable;
					const baseReadable = inner.readable;
					const origGetReader = baseReadable.getReader.bind(baseReadable);
					this.readable = {
						...baseReadable,
						getReader() {
							const reader = origGetReader();
							const origRead = reader.read.bind(reader);
							return {
								get closed() {
									return reader.closed;
								},
								cancel: (reason?: unknown) => reader.cancel(reason),
								releaseLock: () => reader.releaseLock(),
								async read() {
									const res = await origRead();
									if (!res.done && res.value) {
										totalInflatedBytes += res.value.byteLength;
									}
									return res;
								},
							};
						},
					} as ReadableStream<Uint8Array<ArrayBuffer>>;
					return;
				}

				const inflate = createInflateRaw({ chunkSize: 16 * 1024 });
				let aborted = false;
				let pullPending = false;
				let streamEnded = false;
				const bufferedChunks: Uint8Array<ArrayBuffer>[] = [];

				let readableController: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | null =
					null;

				const flushOneChunk = () => {
					if (!readableController || aborted || !pullPending) {
						return;
					}
					const next = bufferedChunks.shift();
					if (next) {
						pullPending = false;
						totalInflatedBytes += next.byteLength;
						readableController.enqueue(next);
						if (bufferedChunks.length === 0) {
							inflate.resume();
						}
						return;
					}
					if (streamEnded) {
						pullPending = false;
						readableController.close();
					}
				};

				inflate.on("data", (chunk: Buffer) => {
					if (aborted) {
						return;
					}
					const copy = new Uint8Array(chunk.byteLength);
					copy.set(chunk);
					bufferedChunks.push(copy);
					inflate.pause();
					flushOneChunk();
				});

				inflate.on("end", () => {
					streamEnded = true;
					flushOneChunk();
				});

				inflate.on("error", (err) => {
					if (!aborted && readableController) {
						readableController.error(err);
					}
				});

				this.readable = new ReadableStream<Uint8Array<ArrayBuffer>>({
					start(controller) {
						readableController = controller;
					},
					pull() {
						pullPending = true;
						flushOneChunk();
					},
					cancel() {
						aborted = true;
						bufferedChunks.length = 0;
						inflate.destroy();
					},
				});

				this.writable = new WritableStream<BufferSource>({
					write(chunk) {
						if (aborted) {
							return;
						}
						const view =
							chunk instanceof ArrayBuffer
								? new Uint8Array(chunk)
								: new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
						inflate.write(view);
					},
					close() {
						if (!aborted) {
							inflate.end();
						}
					},
					abort() {
						aborted = true;
						bufferedChunks.length = 0;
						inflate.destroy();
					},
				});
			}
		}

		globalThis.DecompressionStream =
			CountingDecompressionStream as unknown as typeof DecompressionStream;

		try {
			await expect(extractTextFromDocx(zipBombBytes)).rejects.toThrow(
				/exceeds the maximum allowed limit/i,
			);
			expect(totalInflatedBytes).toBeGreaterThan(MAX_RESUME_BLOB_BYTES);
			expect(totalInflatedBytes).toBeLessThanOrEqual(MAX_RESUME_BLOB_BYTES + 1024 * 1024);
		} finally {
			if (originalDecompressionStream === undefined) {
				Reflect.deleteProperty(globalThis, "DecompressionStream");
			} else {
				globalThis.DecompressionStream = originalDecompressionStream;
			}
		}
	});

	it("enforces MAX_RESUME_BLOB_BYTES in the non-browser zlib fallback and allows exact 15 MB entries", async () => {
		const zipBombBytes = buildTestZip([
			{
				name: "word/document.xml",
				content: new Uint8Array(32 * 1024 * 1024),
				deflate: true,
				uncompressedSizeOverride: 10,
			},
		]);

		const exactLimitZip = buildTestZip([
			{
				name: "exact.bin",
				content: new Uint8Array(MAX_RESUME_BLOB_BYTES),
				deflate: true,
			},
		]);

		const corruptDeflateZip = buildTestZip([
			{
				name: "word/document.xml",
				content: "placeholder",
				deflate: true,
				rawCompressedBytes: new Uint8Array([0xff, 0xff, 0xff, 0xff]),
			},
		]);

		const originalDecompressionStream = globalThis.DecompressionStream;
		Reflect.deleteProperty(globalThis, "DecompressionStream");

		try {
			await expect(extractTextFromDocx(zipBombBytes)).rejects.toThrow(
				/exceeds the maximum allowed limit/i,
			);

			const exactEntries = readZipEntries(exactLimitZip);
			const exactBytes = await exactEntries[0]?.readBytes();
			expect(exactBytes?.byteLength).toBe(MAX_RESUME_BLOB_BYTES);

			await expect(extractTextFromDocx(corruptDeflateZip)).rejects.toThrow(
				/Corrupted ZIP entry.*failed to decompress data/i,
			);
		} finally {
			if (originalDecompressionStream !== undefined) {
				globalThis.DecompressionStream = originalDecompressionStream;
			}
		}
	});

	it("persists both .docx and .md blobs in blobVault via importResumeFile and formats VariantCard badges", async () => {
		const vault = createMemoryBlobVault();
		const docxBytes = buildMinimalDocx([
			"Sam Patel",
			"sam@example.com",
			"TECHNICAL SKILLS",
			"Python, SQL",
		]);
		const docxFile = new File([docxBytes], "Sam_Patel.docx", { type: DOCX_MIME_TYPE });
		const docxResult = await importResumeFile(docxFile, { vault });

		expect(docxResult.variant.blobKey).not.toBeNull();
		expect(docxResult.variant.mimeType).toBe(DOCX_MIME_TYPE);
		const storedDocx = await vault.get(docxResult.variant.blobKey ?? "");
		expect(storedDocx).not.toBeNull();
		expect(storedDocx?.fileName).toBe("Sam_Patel.docx");
		expect(getAttachmentBadgeLabel(docxResult.variant)).toBe("DOCX Attached");

		const mdContent = "# Sam Patel\nsam@example.com\n\n## Skills\n- TypeScript, React";
		const mdFile = new File([mdContent], "Sam_Patel.md", { type: "text/markdown" });
		const mdResult = await importResumeFile(mdFile, { vault });

		expect(mdResult.variant.blobKey).not.toBeNull();
		expect(mdResult.variant.mimeType).toBe("text/markdown");
		const storedMd = await vault.get(mdResult.variant.blobKey ?? "");
		expect(storedMd).not.toBeNull();
		expect(new TextDecoder().decode(storedMd?.data)).toBe(mdContent);
		expect(getAttachmentBadgeLabel(mdResult.variant)).toBe("Markdown Attached");

		// Corrupt DOCX must not leave an orphaned blob in the vault
		const baseBadVault = createMemoryBlobVault();
		let putCalls = 0;
		const badVault = {
			...baseBadVault,
			async put(...args: Parameters<typeof baseBadVault.put>) {
				putCalls += 1;
				return baseBadVault.put(...args);
			},
		};
		const corruptFile = new File([new Uint8Array([0, 1, 2, 3])], "broken.docx", {
			type: DOCX_MIME_TYPE,
		});
		await expect(importResumeFile(corruptFile, { vault: badVault })).rejects.toThrow(
			/Invalid or corrupted DOCX/,
		);
		expect(putCalls).toBe(0);

		// Badge fallback checks
		const pdfVariant = ResumeVariantSchema.parse({
			id: "v-pdf",
			name: "PDF",
			fileName: "resume.pdf",
			mimeType: "application/pdf",
			blobKey: "resume:v-pdf",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		expect(getAttachmentBadgeLabel(pdfVariant)).toBe("PDF Attached");
	});
});

describe("LinkedIn PDF and archive CSV import", () => {
	it("parses RFC 4180 CSV rows with quoted commas, escaped quotes, and multiline descriptions", () => {
		const csv = [
			"Company Name,Title,Description,Location,Started On,Finished On",
			'"Acme, Inc.","Staff ""Platform"" Engineer","Built APIs\nLed 6 engineers","Austin, TX",Jan 2022,',
		].join("\n");

		const rows = parseCsvRows(csv);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.["company name"]).toBe("Acme, Inc.");
		expect(rows[0]?.title).toBe('Staff "Platform" Engineer');
		expect(rows[0]?.description).toBe("Built APIs\nLed 6 engineers");
	});

	it("parses LinkedIn CSV bundles into personal info, experience, and education", () => {
		const profileCsv = [
			"First Name,Last Name,Email Address,Geo Location,Zip Code,Websites",
			'Maya,Lin,maya@example.com,"Seattle, Washington, United States",98101,"[PORTFOLIO:https://mayalin.dev,OTHER:https://github.com/mayalin]"',
		].join("\n");
		const positionsCsv = [
			"Company Name,Title,Description,Location,Started On,Finished On",
			'CloudScale,Senior Engineer,"Built distributed storage\nCut latency by 35%","Seattle, WA",Mar 2021,',
			'Beta Corp,Software Engineer,Shipped core billing service,"Portland, OR",Jun 2018,Feb 2021',
		].join("\n");
		const educationCsv = [
			"School Name,Start Date,End Date,Notes,Degree Name,Activities",
			"University of Washington,2014,2018,Computer Science,Bachelor of Science,",
		].join("\n");

		const patch = parseLinkedInCsvBundle({ profileCsv, positionsCsv, educationCsv });
		expect(patch.personal?.firstName).toBe("Maya");
		expect(patch.personal?.lastName).toBe("Lin");
		expect(patch.personal?.fullName).toBe("Maya Lin");
		expect(patch.personal?.email).toBe("maya@example.com");
		expect(patch.personal?.city).toBe("Seattle");
		expect(patch.personal?.state).toBe("Washington");
		expect(patch.personal?.country).toBe("United States");
		expect(patch.personal?.postalCode).toBe("98101");
		expect(patch.personal?.portfolioUrl).toBe("https://mayalin.dev");
		expect(patch.personal?.githubUrl).toBe("https://github.com/mayalin");

		expect(patch.experience).toHaveLength(2);
		expect(patch.experience?.[0]).toMatchObject({
			company: "CloudScale",
			title: "Senior Engineer",
			current: true,
			endDate: "Present",
			bullets: ["Built distributed storage", "Cut latency by 35%"],
		});

		expect(patch.education).toHaveLength(1);
		expect(patch.education?.[0]).toMatchObject({
			school: "University of Washington",
			degree: "Bachelor of Science",
			fieldOfStudy: "Computer Science",
			startDate: "2014",
			endDate: "2018",
		});
	});

	it("imports LinkedIn ZIP archives (including nested folders) and LinkedIn Save to PDF exports", async () => {
		const zipBytes = buildTestZip([
			{
				name: "Basic_LinkedInDataExport/Profile.csv",
				content:
					'First Name,Last Name,Email Address,Geo Location\nJordan,Lee,jordan@example.com,"Denver, CO"',
				deflate: true,
			},
			{
				name: "Basic_LinkedInDataExport/Positions.csv",
				content:
					"Company Name,Title,Description,Location,Started On,Finished On\nApex AI,ML Engineer,Trained ranking models,Remote,Jan 2023,",
				deflate: true,
			},
		]);

		const zipFile = new File([zipBytes], "LinkedInDataExport.zip", { type: "application/zip" });
		const zipResult = await parseLinkedInImportFile(zipFile);
		expect(zipResult.source).toBe("linkedin-zip");
		expect(zipResult.profilePatch.personal?.fullName).toBe("Jordan Lee");
		expect(zipResult.profilePatch.personal?.email).toBe("jordan@example.com");
		expect(zipResult.profilePatch.experience?.[0]?.company).toBe("Apex AI");

		const pdfText = [
			"Jordan Lee",
			"jordan@example.com | www.linkedin.com/in/jordan-lee",
			"EXPERIENCE",
			"ML Engineer | Apex AI | Jan 2023 - Present",
			"- Trained ranking models for search.",
		].join("\n");
		const pdfFile = new File([new TextEncoder().encode(pdfText)], "Profile.pdf", {
			type: "application/pdf",
		});
		const pdfResult = await parseLinkedInImportFile(pdfFile, {
			parsePdf: async (data, meta) => parseResumeText(new TextDecoder().decode(data), meta),
		});
		expect(pdfResult.source).toBe("linkedin-pdf");
		expect(pdfResult.profilePatch.personal?.email).toBe("jordan@example.com");
		expect(pdfResult.profilePatch.personal?.linkedinUrl).toBe(
			"https://www.linkedin.com/in/jordan-lee",
		);
		expect(pdfResult.profilePatch.experience?.[0]?.company).toBe("Apex AI");

		const emptyZip = buildTestZip([{ name: "README.txt", content: "No CSVs here" }]);
		const emptyZipFile = new File([emptyZip], "empty.zip", { type: "application/zip" });
		await expect(parseLinkedInImportFile(emptyZipFile)).rejects.toThrow(/No LinkedIn profile CSV/);
	});
});
