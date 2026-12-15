import { z } from "zod";
import { SCHEMA_VERSION } from "./profileSchema";

export const DictionaryFieldTypeSchema = z.enum([
	"text",
	"textarea",
	"select",
	"combobox",
	"radio",
	"checkbox",
	"date",
	"number",
]);

export const DictionaryEntrySchema = z.object({
	id: z.string(),
	normalizedLabel: z.string(),
	keywords: z.array(z.string()).default([]),
	answerValue: z.string(),
	fieldType: DictionaryFieldTypeSchema.default("text"),
	createdAt: z.string(),
	updatedAt: z.string().optional(),
	usageCount: z.number().int().nonnegative().default(0),
});

export const DictionaryStoreSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
	entries: z.array(DictionaryEntrySchema).default([]),
});

export type DictionaryFieldType = z.infer<typeof DictionaryFieldTypeSchema>;
export type DictionaryEntry = z.infer<typeof DictionaryEntrySchema>;
export type DictionaryStore = z.infer<typeof DictionaryStoreSchema>;
