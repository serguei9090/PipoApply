import { z } from "zod";
import { AtsPlatformSchema } from "./historySchema";
import { SCHEMA_VERSION } from "./profileSchema";

export const QueueItemStatusSchema = z.enum([
	"pending",
	"opening",
	"filling",
	"filled",
	"needs_user_check",
	"submitted",
	"failed",
	"skipped",
]);

export const NeedsUserCheckKindSchema = z.enum(["attention", "gate", "other"]);

export const QueueItemSchema = z.object({
	id: z.string(),
	url: z.string(),
	canonicalUrl: z.string().default(""),
	company: z.string().default(""),
	role: z.string().default(""),
	atsPlatform: AtsPlatformSchema.default("custom"),
	tabId: z.number().int().nullable().default(null),
	status: QueueItemStatusSchema.default("pending"),
	reason: z.string().default(""),
	needsUserCheckKind: NeedsUserCheckKindSchema.optional(),
	hasCompletedFill: z.boolean().default(false),
	updatedAt: z.string(),
});

export const QueueStateSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
	groupId: z.number().int().nullable().default(null),
	items: z.array(QueueItemSchema).default([]),
	activeIndex: z.number().int().nonnegative().default(0),
	status: z.enum(["idle", "running", "paused", "completed"]).default("idle"),
	nextRunAt: z.number().int().nullable().default(null),
});

export type QueueItemStatus = z.infer<typeof QueueItemStatusSchema>;
export type NeedsUserCheckKind = z.infer<typeof NeedsUserCheckKindSchema>;
export type QueueItem = z.infer<typeof QueueItemSchema>;
export type QueueState = z.infer<typeof QueueStateSchema>;
