import { z } from "zod";
import { SCHEMA_VERSION } from "./profileSchema";

export const ThemeModeSchema = z.enum(["system", "light", "dark"]);

export const OverlayCornerSchema = z.enum(["bottom-right", "bottom-left", "top-left", "top-right"]);

export const AiProviderIdSchema = z.enum([
	"none",
	"gemini",
	"openrouter",
	"openai-compat",
	"ollama",
	"anthropic",
]);

export const AutofillCategoryKeySchema = z.enum([
	"contactPersonal",
	"experienceEducation",
	"documents",
	"workAuthEeo",
	"customQa",
]);

export const AutofillCategoriesSchema = z.object({
	contactPersonal: z.boolean().default(true),
	experienceEducation: z.boolean().default(true),
	documents: z.boolean().default(true),
	workAuthEeo: z.boolean().default(true),
	customQa: z.boolean().default(true),
});

export type AutofillCategories = z.infer<typeof AutofillCategoriesSchema>;
export type AutofillCategoryKey = keyof AutofillCategories;

export const DEFAULT_AUTOFILL_CATEGORIES: AutofillCategories = AutofillCategoriesSchema.parse({});

export const EndpointUrlSchema = z.string().refine((value) => {
	const trimmed = value.trim();
	if (!trimmed) return true;
	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}, "Endpoint must be empty or a valid http:// or https:// URL");

export const ExtensionSettingsSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
	theme: ThemeModeSchema.default("system"),
	aiProvider: AiProviderIdSchema.default("none"),
	models: z.record(z.string(), z.string()).default({}),
	endpoints: z.record(z.string(), EndpointUrlSchema).default({}),
	apiKeys: z.record(z.string(), z.string()).default({}),
	autoLogOnFill: z.boolean().default(true),
	showOverlay: z.boolean().default(true),
	overlayCorner: OverlayCornerSchema.default("bottom-right"),
	autoSaveAnswers: z.boolean().default(false),
	autofillCategories: AutofillCategoriesSchema.default(() => ({
		...DEFAULT_AUTOFILL_CATEGORIES,
	})),
});

export type ThemeMode = z.infer<typeof ThemeModeSchema>;
export type OverlayCorner = z.infer<typeof OverlayCornerSchema>;
export type AiProviderId = z.infer<typeof AiProviderIdSchema>;
export type ExtensionSettings = z.infer<typeof ExtensionSettingsSchema>;
