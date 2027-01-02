import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import type { AtsPlatform } from "../../schema";
import {
	type DeepDomScanContext,
	createDeepDomScanContext,
	getParentOrHost,
	queryDeepSelector,
	querySelectorInRoots,
} from "../domUtils";
import {
	COMBINED_AUTH_WITHOUT_SPONSORSHIP_RE,
	NON_PERSONAL_LOCATION_EXCLUSION_RE,
	PURE_REQUIRE_SPONSORSHIP_RE,
	VISA_STATUS_LABEL_RE,
	VISA_STATUS_SPONSORSHIP_EXCLUDE_RE,
	extractGenericMetadata,
	resolveGenericCanonicalKey,
} from "./generic";
import {
	CANONICAL_ALIASES,
	CANONICAL_FIELD_CONTRACTS,
	type CanonicalFieldKey,
	type DateSegment,
	type FieldIdentity,
	OPEN_ENDED_ELIGIBLE_FIELD_KINDS,
	type PageMetadata,
} from "./types";

const NON_APPLICANT_MODIFIER_RE = /\b(reference|references|emergency|emergencycontact|referrer)\b/i;
const PERSONAL_INFO_TITLE_RE = /\bpersonal[\s_-]*info(?:--|[\s_-]+)title\b/i;

export const NON_US_COUNTRY_RE =
	/\b(united\s+kingdom|u\.?\s*k\.?|great\s+britain|britain|england|scotland|wales|canada|canadian|australia|australian|new\s+zealand|european\s+union|eu|eea|germany|german|france|french|ireland|irish|netherlands|dutch|spain|spanish|italy|italian|portugal|sweden|swedish|norway|denmark|finland|switzerland|swiss|austria|belgium|poland|czechia|czech\s+republic|romania|ukraine|israel|india|singapore|japan|japanese|south\s+korea|korea|china|hong\s+kong|taiwan|philippines|mexico|brazil|argentina|colombia|chile|united\s+arab\s+emirates|uae|saudi\s+arabia|south\s+africa|nigeria)\b/i;

const EXPLICIT_US_TEXT_RE =
	/\b(?:united\s+states(?:\s+of\s+america)?|u\.?\s*s\.?\s*a\.?|u\.s\.(?:a\.)?|(?:in|within)\s+(?:the\s+)?u\.?\s*s\.?(?:\s*a\.?)?|u\.?\s*s\.?[\s-]+(?:work|authorization|authorized|employment|visa|citizen|citizenship|resident|based|role|roles|job|jobs|sponsorship))\b/i;

const EXPLICIT_US_UPPERCASE_RE = /\bUS\b/;

function normalizeIdentifierTokens(text: string): string {
	return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-./[\]]+/g, " ");
}

export function hasExplicitNonUsCountryMention(text: string): boolean {
	if (!text.trim()) return false;
	return NON_US_COUNTRY_RE.test(normalizeIdentifierTokens(text));
}

export function fieldExplicitlyMentionsUS(field: FieldIdentity): boolean {
	const rawParts = [
		field.label,
		field.ariaLabel,
		field.placeholder,
		field.normalizedLabel,
		field.name,
		field.id,
		field.automationId ?? "",
	].filter((part) => part.trim().length > 0);
	if (rawParts.length === 0) return false;

	const rawText = rawParts.join(" ");
	if (EXPLICIT_US_TEXT_RE.test(rawText) || EXPLICIT_US_UPPERCASE_RE.test(rawText)) {
		return true;
	}

	const normalized = normalizeIdentifierTokens(rawText);
	return EXPLICIT_US_TEXT_RE.test(normalized) || EXPLICIT_US_UPPERCASE_RE.test(normalized);
}

export function hasNonApplicantModifier(text: string): boolean {
	if (!text.trim()) return false;
	if (PERSONAL_INFO_TITLE_RE.test(text)) return true;
	const normalized = normalizeIdentifierTokens(text);
	return (
		NON_APPLICANT_MODIFIER_RE.test(normalized) || /\bpersonal\s+info\s+title\b/i.test(normalized)
	);
}

export function hasNonPersonalLocationModifier(text: string): boolean {
	if (!text.trim()) return false;
	return NON_PERSONAL_LOCATION_EXCLUSION_RE.test(normalizeIdentifierTokens(text));
}

const LEGAL_CONSENT_CHECKBOX_RE =
	/\b(?:consent|privacy[\s_-]*(?:policy|notice|statement|terms|agreement)|terms[\s_-]*(?:of[\s_-]*(?:service|use)|and[\s_-]*conditions)|data[\s_-]*(?:processing|protection|retention|privacy)|processing[\s_-]*of[\s_-]*(?:my|your|personal|application)[\s_-]*data|retain[\s_-]*(?:my|your)[\s_-]*data|gdpr|ccpa|attest(?:ation)?|certif(?:y|ication)|acknowledg(?:e|ment|ement)|affirm|declare|declaration|warrant|i[\s_-]+(?:hereby[\s_-]+)?(?:agree|accept|confirm|understand|authorize)|agree[\s_-]+to\b|by[\s_-]+checking[\s_-]+this[\s_-]+box|background[\s_-]*check|true[\s_-]+and[\s_-]+(?:accurate|correct|complete)|legal[\s_-]*(?:consent|notice|terms|agreement|disclaimer|attestation))\b/i;

export function isLegalOrConsentCheckboxField(field: FieldIdentity): boolean {
	if (field.kind !== "checkbox") return false;
	const rawText = [
		field.label,
		field.normalizedLabel,
		field.ariaLabel,
		field.placeholder,
		field.name,
		field.id,
		field.automationId ?? "",
	]
		.filter((part) => part.trim().length > 0)
		.join(" ");
	if (!rawText) return false;
	return LEGAL_CONSENT_CHECKBOX_RE.test(normalizeIdentifierTokens(rawText));
}

export function validateCanonicalKeyForField(
	key: CanonicalFieldKey | null,
	field: FieldIdentity,
): CanonicalFieldKey | null {
	if (!key) return null;
	if (isLegalOrConsentCheckboxField(field)) {
		return null;
	}
	const contract = CANONICAL_FIELD_CONTRACTS[key];
	if (!contract.allowedKinds.includes(field.kind)) {
		return null;
	}
	if (
		field.isOpenEnded &&
		OPEN_ENDED_ELIGIBLE_FIELD_KINDS.has(field.kind) &&
		!contract.allowOpenEnded
	) {
		return null;
	}
	const identityText = [
		field.automationId ?? "",
		field.id,
		field.name,
		field.label,
		field.normalizedLabel,
		field.ariaLabel,
		field.placeholder,
	]
		.filter((part) => part.trim().length > 0)
		.join(" ");

	if (contract.rejectNonApplicantModifier && hasNonApplicantModifier(identityText)) {
		return null;
	}
	if (
		key === "authorizedInUS" ||
		key === "authorizedWithoutSponsorship" ||
		key === "requiresSponsorship"
	) {
		if (hasExplicitNonUsCountryMention(identityText)) {
			return null;
		}
		const workAuthText = identityText.replace(/_/g, " ");
		if (key === "authorizedInUS") {
			if (
				COMBINED_AUTH_WITHOUT_SPONSORSHIP_RE.test(workAuthText) ||
				PURE_REQUIRE_SPONSORSHIP_RE.test(workAuthText) ||
				(VISA_STATUS_LABEL_RE.test(workAuthText) &&
					!VISA_STATUS_SPONSORSHIP_EXCLUDE_RE.test(workAuthText))
			) {
				return null;
			}
		} else if (
			key === "requiresSponsorship" &&
			COMBINED_AUTH_WITHOUT_SPONSORSHIP_RE.test(workAuthText)
		) {
			return null;
		}
	}
	if (
		(key === "location" || key === "experienceLocation") &&
		hasNonPersonalLocationModifier(identityText)
	) {
		return null;
	}
	return key;
}

export interface FormatTenantNameOptions {
	stripPrefix?: RegExp;
}

export function formatTenantName(tenant: string, options?: FormatTenantNameOptions): string {
	if (!tenant) return "";
	const cleaned = options?.stripPrefix ? tenant.replace(options.stripPrefix, "") : tenant;
	const target = cleaned || tenant;
	return target
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

export function slugifyCompany(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

export const BASE_ATS_FIELD_MAP: Readonly<Record<string, CanonicalFieldKey>> = {
	firstname: "firstName",
	first_name: "firstName",
	lastname: "lastName",
	last_name: "lastName",
	email: "email",
	phone: "phone",
	city: "city",
	state: "state",
	country: "country",
	linkedin: "linkedinUrl",
	website: "websiteUrl",
	resume: "resumeFile",
	gender: "gender",
	ethnicity: "raceEthnicity",
};

export interface ResolveMappedCanonicalKeyOptions {
	normalizeCandidate?: (candidate: string) => string | readonly string[];
}

export type FileFieldCategory = "resume" | "cover_letter" | "non_document" | "generic_document";

export interface FilePayloadDescriptor {
	fileName?: string;
	mimeType?: string;
}

export interface ClassifyFileFieldOptions {
	ancestorTokens?: readonly string[];
}

type ClassifiableFileField = Pick<
	FieldIdentity,
	"kind" | "normalizedLabel" | "label" | "name" | "id" | "ariaLabel"
> &
	Partial<Pick<FieldIdentity, "placeholder" | "automationId" | "accept" | "fileCategory">>;

const RESUME_FILE_RE = /\b(resume|resumes|cv|curriculum)\b/i;
const COVER_LETTER_FILE_RE = /\b(cover[\s-]*letter)\b/i;
const NON_DOCUMENT_FILE_RE =
	/\b(?:photo|photos|photograph|avatar|headshot|picture|portrait|selfie|image|images|video|audio|voice|recording|showreel|transcript|transcripts|portfolio|portfolios|work[\s-]*samples?|writing[\s-]*samples?|code[\s-]*samples?|certificate|certificates|certification|certifications|diploma|diplomas|license|licenses|passport|id[\s-]*card|identification|vaccination|immunization|reference[\s-]*letters?|recommendation[\s-]*letters?|letters?[\s-]*of[\s-]*recommendation|pay[\s-]*stubs?|signature|slide[\s-]*deck|presentation)\b/i;

const MIME_TO_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
	"application/pdf": [".pdf"],
	"application/msword": [".doc"],
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
	"application/rtf": [".rtf"],
	"text/rtf": [".rtf"],
	"application/vnd.oasis.opendocument.text": [".odt"],
	"text/plain": [".txt"],
	"text/markdown": [".md", ".markdown"],
	"image/png": [".png"],
	"image/jpeg": [".jpg", ".jpeg"],
	"image/gif": [".gif"],
	"image/webp": [".webp"],
	"image/svg+xml": [".svg"],
};

const EXTENSION_TO_MIMES: Readonly<Record<string, readonly string[]>> = {
	".pdf": ["application/pdf"],
	".doc": ["application/msword"],
	".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
	".rtf": ["application/rtf", "text/rtf"],
	".odt": ["application/vnd.oasis.opendocument.text"],
	".txt": ["text/plain"],
	".md": ["text/markdown"],
	".markdown": ["text/markdown"],
	".png": ["image/png"],
	".jpg": ["image/jpeg"],
	".jpeg": ["image/jpeg"],
	".gif": ["image/gif"],
	".webp": ["image/webp"],
	".svg": ["image/svg+xml"],
};

const STANDARD_DOCUMENT_PROBES: readonly FilePayloadDescriptor[] = [
	{ fileName: "resume.pdf", mimeType: "application/pdf" },
	{ fileName: "resume.doc", mimeType: "application/msword" },
	{
		fileName: "resume.docx",
		mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	},
	{ fileName: "resume.rtf", mimeType: "application/rtf" },
	{ fileName: "resume.odt", mimeType: "application/vnd.oasis.opendocument.text" },
	{ fileName: "resume.txt", mimeType: "text/plain" },
	{ fileName: "resume.md", mimeType: "text/markdown" },
	{ fileName: "resume.markdown", mimeType: "text/markdown" },
];

function extractFileExtension(fileName?: string): string {
	if (!fileName) return "";
	const trimmed = fileName.trim().toLowerCase();
	const lastDot = trimmed.lastIndexOf(".");
	if (lastDot <= 0 || lastDot === trimmed.length - 1) return "";
	return trimmed.slice(lastDot);
}

export function isFileAcceptCompatible(
	accept: string | null | undefined,
	file: FilePayloadDescriptor,
): boolean {
	if (!accept || !accept.trim()) return true;
	const tokens = accept
		.split(",")
		.map((token) => token.trim().toLowerCase())
		.filter(Boolean);
	if (tokens.length === 0) return true;

	const rawMime = (file.mimeType ?? "").trim().toLowerCase().split(";")[0]?.trim() ?? "";
	const extension = extractFileExtension(file.fileName);

	const candidateMimes = new Set<string>();
	const candidateExtensions = new Set<string>();
	if (rawMime) {
		candidateMimes.add(rawMime);
		for (const ext of MIME_TO_EXTENSIONS[rawMime] ?? []) {
			candidateExtensions.add(ext);
		}
	}
	if (extension) {
		candidateExtensions.add(extension);
		for (const mime of EXTENSION_TO_MIMES[extension] ?? []) {
			candidateMimes.add(mime);
		}
	}

	for (const token of tokens) {
		if (token === "*" || token === "*/*") {
			return true;
		}
		if (token.startsWith(".")) {
			if (candidateExtensions.has(token)) {
				return true;
			}
			continue;
		}
		if (token.endsWith("/*")) {
			const prefix = token.slice(0, -1); // e.g. "image/" or "application/"
			for (const mime of candidateMimes) {
				if (mime.startsWith(prefix)) {
					return true;
				}
			}
			continue;
		}
		if (token.includes("/")) {
			if (candidateMimes.has(token)) {
				return true;
			}
		}
	}

	return false;
}

function classifyNormalizedFileText(
	text: string,
): Exclude<FileFieldCategory, "generic_document"> | null {
	if (!text.trim()) return null;
	if (RESUME_FILE_RE.test(text)) return "resume";
	if (COVER_LETTER_FILE_RE.test(text)) return "cover_letter";
	if (NON_DOCUMENT_FILE_RE.test(text)) return "non_document";
	return null;
}

export function collectFileAncestorTokens(element: Element | null | undefined): string[] {
	const tokens: string[] = [];
	if (!element) return tokens;

	let current: Element | null = getParentOrHost(element);
	for (let depth = 0; depth < 6 && current; depth += 1) {
		const tag = current.tagName?.toLowerCase() ?? "";
		if (tag === "body" || tag === "html") break;

		const aid = current.getAttribute("data-automation-id")?.trim() ?? "";
		const id = current.getAttribute("id")?.trim() ?? "";
		const ariaLabel = current.getAttribute("aria-label")?.trim() ?? "";
		const testId = current.getAttribute("data-testid")?.trim() ?? "";

		for (const attr of [aid, id, ariaLabel, testId]) {
			if (attr) tokens.push(attr);
		}

		if (aid === "workExperienceSection" || aid === "educationSection" || aid === "addressSection") {
			break;
		}
		current = getParentOrHost(current);
	}
	return tokens;
}

export function classifyFileField(
	field: ClassifiableFileField,
	options?: ClassifyFileFieldOptions,
): FileFieldCategory {
	if (field.kind !== "file") return "non_document";

	const accept = field.accept?.trim() ?? "";
	if (accept && !STANDARD_DOCUMENT_PROBES.some((probe) => isFileAcceptCompatible(accept, probe))) {
		return "non_document";
	}

	const labelText = normalizeIdentifierTokens(
		`${field.normalizedLabel} ${field.label} ${field.ariaLabel} ${field.placeholder ?? ""}`,
	);
	const fromLabel = classifyNormalizedFileText(labelText);
	if (fromLabel) return fromLabel;

	const attrText = normalizeIdentifierTokens(
		`${field.name} ${field.id} ${field.automationId ?? ""}`,
	);
	const fromAttr = classifyNormalizedFileText(attrText);
	if (fromAttr) return fromAttr;

	if (options?.ancestorTokens && options.ancestorTokens.length > 0) {
		const ancestorText = normalizeIdentifierTokens(options.ancestorTokens.join(" "));
		const fromAncestor = classifyNormalizedFileText(ancestorText);
		if (fromAncestor) return fromAncestor;
	}

	return "generic_document";
}

export function selectFileUploadTargetField<T extends ClassifiableFileField>(
	fields: readonly T[],
	targetKind: "resume" | "cover_letter",
	payload?: FilePayloadDescriptor,
): T | undefined {
	const effectivePayload: FilePayloadDescriptor = payload ?? {
		fileName: targetKind === "cover_letter" ? "cover-letter.pdf" : "resume.pdf",
		mimeType: "application/pdf",
	};

	const compatible = fields.filter(
		(f) => f.kind === "file" && isFileAcceptCompatible(f.accept, effectivePayload),
	);
	if (compatible.length === 0) return undefined;

	const getCategory = (f: T): FileFieldCategory => f.fileCategory ?? classifyFileField(f);

	if (targetKind === "cover_letter") {
		return compatible.find((f) => getCategory(f) === "cover_letter");
	}

	const explicitResume = compatible.find((f) => getCategory(f) === "resume");
	if (explicitResume) return explicitResume;

	return compatible.find((f) => getCategory(f) === "generic_document");
}

export function isCoverLetterFileField(field: ClassifiableFileField): boolean {
	if (field.kind !== "file") return false;
	return (field.fileCategory ?? classifyFileField(field)) === "cover_letter";
}

function matchesCoverLetterFieldText(
	field: Pick<FieldIdentity, "normalizedLabel" | "label" | "name" | "id" | "ariaLabel">,
): boolean {
	const labelText = `${field.normalizedLabel} ${field.label} ${field.ariaLabel}`.replace(/_/g, " ");
	if (/\b(resume|cv|curriculum)\b/i.test(labelText)) {
		return false;
	}
	const combined = `${labelText} ${field.name} ${field.id}`.replace(/_/g, " ");
	return /\bcover[\s_-]*letter\b/i.test(combined);
}

export function isCoverLetterTextField(
	field: Pick<FieldIdentity, "kind" | "normalizedLabel" | "label" | "name" | "id" | "ariaLabel">,
): boolean {
	if (field.kind !== "textarea" && field.kind !== "text") return false;
	return matchesCoverLetterFieldText(field);
}

export function resolveMappedCanonicalKey(
	field: FieldIdentity,
	fieldMap: Readonly<Record<string, CanonicalFieldKey>>,
	options?: ResolveMappedCanonicalKeyOptions,
): CanonicalFieldKey | null {
	if (field.kind === "file") {
		const genericFileKey = resolveGenericCanonicalKey(field);
		if (genericFileKey) return genericFileKey;
		const category = field.fileCategory ?? classifyFileField(field);
		if (category === "cover_letter" || category === "non_document") {
			return null;
		}
	}

	for (const candidate of [field.name, field.id]) {
		if (!candidate) continue;
		const normalized = options?.normalizeCandidate
			? options.normalizeCandidate(candidate)
			: candidate.trim().toLowerCase();
		const tokens = typeof normalized === "string" ? [normalized] : normalized;
		for (const token of tokens) {
			if (!token) continue;
			const direct = validateCanonicalKeyForField(fieldMap[token] ?? null, field);
			if (direct) {
				return direct;
			}
		}
	}

	return resolveGenericCanonicalKey(field);
}

export function getDefaultCanonicalAliases(key: CanonicalFieldKey): string[] {
	return CANONICAL_ALIASES[key] ?? [];
}

export function matchesAtsPlatform(
	platform: AtsPlatform,
	selector: string,
	url: string,
	doc: Document,
	scanContext?: DeepDomScanContext,
): boolean {
	if (detectAtsPlatformFromUrl(url) === platform) return true;
	return Boolean(
		scanContext
			? querySelectorInRoots(scanContext.roots, selector)
			: queryDeepSelector(doc, selector),
	);
}

export interface ExtractPlatformMetadataOptions {
	roleSelector: string;
	companySelector: string;
	companyAltSelector?: string;
	jobIdSelector?: string;
	tenantStripPrefix?: RegExp;
	useRawTenantFallback?: boolean;
	slugifyJobKeyTenant?: boolean;
}

export function extractPlatformMetadata(
	platform: AtsPlatform,
	options: ExtractPlatformMetadataOptions,
	url: string,
	doc: Document,
	scanContext?: DeepDomScanContext,
): PageMetadata {
	const ctx = scanContext ?? createDeepDomScanContext(doc);
	const fallback = extractGenericMetadata(url, doc, ctx);
	const parsed = parseAtsUrl(url);
	const isPlatformUrl = parsed.atsPlatform === platform;
	const tenant = isPlatformUrl ? parsed.tenantOrOrg : "";
	const urlJobId = isPlatformUrl ? parsed.jobId : "";
	const domJobId =
		!urlJobId && options.jobIdSelector
			? (querySelectorInRoots(ctx.roots, options.jobIdSelector)?.textContent?.trim() ?? "")
			: "";
	const jobId = urlJobId || domJobId;

	const role =
		querySelectorInRoots(ctx.roots, options.roleSelector)?.textContent?.trim() || fallback.role;

	const companyFromAlt = options.companyAltSelector
		? (querySelectorInRoots(ctx.roots, options.companyAltSelector)?.getAttribute("alt")?.trim() ??
			"")
		: "";
	const companyFromTenant = tenant
		? options.useRawTenantFallback
			? tenant
			: formatTenantName(
					tenant,
					options.tenantStripPrefix ? { stripPrefix: options.tenantStripPrefix } : undefined,
				)
		: "";
	const company =
		companyFromAlt ||
		querySelectorInRoots(ctx.roots, options.companySelector)?.textContent?.trim() ||
		companyFromTenant ||
		fallback.company;

	const jobKeyTenant = options.slugifyJobKeyTenant
		? slugifyCompany(tenant || company)
		: tenant || slugifyCompany(company);

	return {
		company,
		role,
		jobKey: (isPlatformUrl ? parsed.jobKey : "") || formatAtsJobKey(platform, jobKeyTenant, jobId),
		jobDescription: fallback.jobDescription,
	};
}

const MULTI_SEGMENT_DATE_FORMAT_RE =
	/\b(?:(?:mm|m)\s*[-/.]\s*(?:dd|d)\s*[-/.]\s*(?:yyyy|yy)|(?:dd|d)\s*[-/.]\s*(?:mm|m)\s*[-/.]\s*(?:yyyy|yy)|(?:yyyy|yy)\s*[-/.]\s*(?:mm|m)(?:\s*[-/.]\s*(?:dd|d))?|(?:mm|m)\s*[-/.]\s*(?:yyyy|yy)|month\s*(?:\/|&|and|-)\s*year|year\s*(?:\/|&|and|-)\s*month|day\s*(?:\/|&|and|-)\s*month|month\s*(?:\/|&|and|-)\s*day)\b/i;

const SELECT_NAMED_MONTH_RE =
	/^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?$/i;

function inferDateSegmentFromSelectOptions(element?: Element | null): DateSegment | null {
	if (!element || element.tagName?.toLowerCase() !== "select") {
		return null;
	}
	const selectEl = element as HTMLSelectElement;
	const options = Array.from(selectEl.options ?? []);
	const distinctNamedMonths = new Set<string>();
	const numericValues = new Set<number>();
	let nonNumericOptionCount = 0;

	for (const opt of options) {
		const rawVal = opt.value?.trim() ?? "";
		const rawText = opt.textContent?.trim() ?? "";
		if (!rawVal && !rawText) continue;
		// Skip placeholder options (empty value with prompt text like "Select...")
		if (!rawVal) continue;

		const labelLower = rawText.toLowerCase().replace(/\.$/, "");
		const valLower = rawVal.toLowerCase().replace(/\.$/, "");
		if (SELECT_NAMED_MONTH_RE.test(labelLower)) {
			distinctNamedMonths.add(labelLower.slice(0, 3));
			continue;
		}
		if (SELECT_NAMED_MONTH_RE.test(valLower)) {
			distinctNamedMonths.add(valLower.slice(0, 3));
			continue;
		}

		// Handle composite month labels like "05 - May" or "May (05)"
		const labelTokens = rawText
			.toLowerCase()
			.split(/[\s\-()/.,]+/)
			.filter(Boolean);
		const matchedNamedToken = labelTokens.find((token) => SELECT_NAMED_MONTH_RE.test(token));
		if (matchedNamedToken) {
			distinctNamedMonths.add(matchedNamedToken.slice(0, 3));
			continue;
		}

		const candidateNumText = /^\d{1,4}$/.test(rawText)
			? rawText
			: /^\d{1,4}$/.test(rawVal)
				? rawVal
				: "";
		if (candidateNumText) {
			numericValues.add(Number.parseInt(candidateNumText, 10));
		} else {
			nonNumericOptionCount += 1;
		}
	}

	if (distinctNamedMonths.size >= 6) {
		return "month";
	}

	if (numericValues.size > 0 && nonNumericOptionCount === 0) {
		const nums = Array.from(numericValues);
		const allYears = nums.every((n) => n >= 1900 && n <= 2100);
		if (allYears && nums.length >= 4) {
			return "year";
		}

		const allMonthNums = nums.every((n) => n >= 1 && n <= 12);
		if (allMonthNums && nums.length === 12) {
			return "month";
		}

		const allDayNums = nums.every((n) => n >= 1 && n <= 31);
		if (allDayNums && nums.length >= 28 && nums.length <= 31) {
			return "day";
		}
	}

	return null;
}

export function resolveGenericDateSegment(
	field: FieldIdentity,
	element?: Element | null,
): DateSegment | null {
	if (field.kind === "date") {
		return null;
	}

	const rawParts = [
		field.label,
		field.normalizedLabel,
		field.ariaLabel,
		field.placeholder,
		field.name,
		field.id,
		field.automationId ?? "",
	].filter((part) => part.trim().length > 0);

	const rawCombined = rawParts.join(" ");
	if (MULTI_SEGMENT_DATE_FORMAT_RE.test(rawCombined)) {
		return null;
	}

	const normalizedCombined = normalizeIdentifierTokens(rawCombined).toLowerCase();
	const detected = new Set<DateSegment>();

	if (/\byear\b/.test(normalizedCombined)) {
		detected.add("year");
	}
	if (/\bmonth\b/.test(normalizedCombined)) {
		detected.add("month");
	}
	if (/\bday\b/.test(normalizedCombined)) {
		detected.add("day");
	}

	for (const shortHint of [field.ariaLabel, field.placeholder]) {
		const trimmed = shortHint.trim().toLowerCase();
		if (!trimmed) continue;
		if (/^(?:yyyy|year|\(yyyy\))$/.test(trimmed)) {
			detected.add("year");
		} else if (/^(?:mm|month|\(mm\))$/.test(trimmed)) {
			detected.add("month");
		} else if (/^(?:dd|day|\(dd\))$/.test(trimmed)) {
			detected.add("day");
		}
	}

	if (detected.size === 1) {
		const [only] = detected;
		return only ?? null;
	}
	if (detected.size > 1) {
		return null;
	}

	return inferDateSegmentFromSelectOptions(element);
}

const REACT_SELECT_ELIGIBLE_INPUT_TYPES = new Set(["", "text", "search"]);

/**
 * Returns true when an element is eligible to be promoted to a custom combobox
 * by an adapter's `isReactSelect` heuristic: text-like `<input>` elements
 * (missing/empty `type`, `type="text"`, or `type="search"`) and non-input
 * triggers, while excluding native `<select>`, `<textarea>`, `[role="radiogroup"]`,
 * `[role="checkbox"]`, and non-text `<input>` types.
 */
export function isReactSelectEligibleElement(el: Element): boolean {
	const tag = el.tagName.toLowerCase();
	const role = el.getAttribute("role")?.toLowerCase();

	if (tag === "select" || tag === "textarea" || role === "radiogroup" || role === "checkbox") {
		return false;
	}

	if (tag === "input") {
		const type = (el.getAttribute("type") ?? "").trim().toLowerCase();
		return REACT_SELECT_ELIGIBLE_INPUT_TYPES.has(type);
	}

	return true;
}
