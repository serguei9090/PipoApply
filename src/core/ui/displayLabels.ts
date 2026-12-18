import { BUILTIN_ATS_PORTALS } from "../permissions/originRegistry";
import type { AtsPlatform, DictionaryFieldType, FieldKind } from "../schema";

export const SUPPORTED_RESUME_FORMATS_TEXT = "PDF, DOCX, or Markdown";

const ATS_PLATFORM_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
	BUILTIN_ATS_PORTALS.map((portal) => [portal.platform, portal.label]),
);

const FIELD_KIND_LABELS: Readonly<Record<FieldKind | DictionaryFieldType, string>> = {
	text: "Short text",
	textarea: "Long text",
	select: "Dropdown",
	combobox: "Searchable dropdown",
	radio: "Multiple choice",
	checkbox: "Checkbox",
	date: "Date",
	number: "Number",
	email: "Email",
	tel: "Phone",
	url: "Website",
	file: "File upload",
};

export function getAtsPlatformLabel(platform: AtsPlatform): string {
	if (platform === "custom") {
		return "Custom site";
	}
	return ATS_PLATFORM_LABELS[platform] ?? "Custom site";
}

export function getFieldKindLabel(kind: FieldKind | DictionaryFieldType): string {
	return FIELD_KIND_LABELS[kind] ?? kind;
}
