import { z } from "zod";
import {
	CandidateProfileSchema,
	DictionaryStoreSchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	SCHEMA_VERSION,
} from "../schema";
import { type LocalStore, localStore, migrateStorageValue } from "./localStore";

export const BackupPayloadSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION),
	exportedAt: z.string(),
	profile: CandidateProfileSchema,
	dictionary: DictionaryStoreSchema,
	history: HistoryStoreSchema,
	settings: ExtensionSettingsSchema,
});

export type BackupPayload = z.infer<typeof BackupPayloadSchema>;

export interface BackupParseSuccess {
	ok: true;
	data: BackupPayload;
}

export interface BackupParseFailure {
	ok: false;
	error: string;
}

export type BackupParseResult = BackupParseSuccess | BackupParseFailure;

function stripSecretsFromSettings(settings: ExtensionSettings): ExtensionSettings {
	return {
		...settings,
		apiKeys: {},
	};
}

export async function exportBackupPayload(store: LocalStore = localStore): Promise<BackupPayload> {
	const [profile, dictionary, history, settings] = await Promise.all([
		store.getProfile(),
		store.getDictionary(),
		store.getHistory(),
		store.getSettings(),
	]);

	return BackupPayloadSchema.parse({
		schemaVersion: SCHEMA_VERSION,
		exportedAt: new Date().toISOString(),
		profile,
		dictionary,
		history,
		settings: stripSecretsFromSettings(settings),
	});
}

export async function exportBackupJson(store: LocalStore = localStore): Promise<string> {
	const payload = await exportBackupPayload(store);
	return JSON.stringify(payload, null, 2);
}

export function parseBackupJson(rawJson: string): BackupParseResult {
	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(rawJson);
	} catch (err) {
		return {
			ok: false,
			error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
		};
	}

	let candidate: unknown = parsedJson;
	if (
		parsedJson !== null &&
		typeof parsedJson === "object" &&
		!Array.isArray(parsedJson) &&
		(parsedJson as Record<string, unknown>).schemaVersion === 1
	) {
		const raw = parsedJson as Record<string, unknown>;
		candidate = {
			...raw,
			schemaVersion: SCHEMA_VERSION,
			profile: migrateStorageValue("profile", raw.profile),
			dictionary: migrateStorageValue("dictionary", raw.dictionary),
			history: migrateStorageValue("history", raw.history),
			settings: migrateStorageValue("settings", raw.settings),
		};
	}

	const result = BackupPayloadSchema.safeParse(candidate);
	if (!result.success) {
		const summary = result.error.issues
			.slice(0, 5)
			.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
			.join("; ");
		return {
			ok: false,
			error: `Backup schema validation failed: ${summary}`,
		};
	}

	return {
		ok: true,
		data: {
			...result.data,
			settings: stripSecretsFromSettings(result.data.settings),
		},
	};
}

export async function importBackupJson(
	rawJson: string,
	store: LocalStore = localStore,
): Promise<BackupParseResult> {
	const parsed = parseBackupJson(rawJson);
	if (!parsed.ok) {
		return parsed;
	}

	const existingSettings = await store.getSettings();
	const mergedSettings: ExtensionSettings = {
		...parsed.data.settings,
		// Never overwrite local API keys from a portable backup file
		apiKeys: existingSettings.apiKeys,
	};

	await Promise.all([
		store.setProfile(parsed.data.profile),
		store.setDictionary(parsed.data.dictionary),
		store.setHistory(parsed.data.history),
		store.setSettings(mergedSettings),
	]);

	return parsed;
}
