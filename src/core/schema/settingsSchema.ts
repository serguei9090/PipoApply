import { z } from "zod";
import { SCHEMA_VERSION } from "./profileSchema";

export const ThemeModeSchema = z.enum(["system", "light", "dark"]);

export const AiProviderIdSchema = z.enum([
	"none",
	"gemini",
	"openrouter",
	"openai-compat",
	"ollama",
	"anthropic",
]);

export const ExtensionSettingsSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
	theme: ThemeModeSchema.default("system"),
	aiProvider: AiProviderIdSchema.default("none"),
	models: z.record(z.string(), z.string()).default({}),
	endpoints: z.record(z.string(), z.string()).default({}),
	apiKeys: z.record(z.string(), z.string()).default({}),
	autoLogOnFill: z.boolean().default(true),
	showOverlay: z.boolean().default(true),
	autoSaveAnswers: z.boolean().default(false),
});

export type ThemeMode = z.infer<typeof ThemeModeSchema>;
export type AiProviderId = z.infer<typeof AiProviderIdSchema>;
export type ExtensionSettings = z.infer<typeof ExtensionSettingsSchema>;
