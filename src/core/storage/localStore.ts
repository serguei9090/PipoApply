import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DictionaryStore,
	DictionaryStoreSchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
	type HistoryStore,
	HistoryStoreSchema,
	type QueueState,
	QueueStateSchema,
	SCHEMA_VERSION,
} from "../schema";

export const STORAGE_KEYS = {
	profile: "profile",
	dictionary: "dictionary",
	history: "history",
	settings: "settings",
	queueState: "queueState",
} as const;

export type StorageKey = keyof typeof STORAGE_KEYS;

export interface StorageSchemaMap {
	profile: CandidateProfile;
	dictionary: DictionaryStore;
	history: HistoryStore;
	settings: ExtensionSettings;
	queueState: QueueState;
}

export interface StorageBackend {
	get(keys: string | string[]): Promise<Record<string, unknown>>;
	set(items: Record<string, unknown>): Promise<void>;
	remove(keys: string | string[]): Promise<void>;
	clear(): Promise<void>;
}

type MigratorFn = (raw: Record<string, unknown>) => Record<string, unknown>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function migrateProfileV1ToV2(raw: Record<string, unknown>): Record<string, unknown> {
	const personal = isPlainRecord(raw.personal) ? raw.personal : {};
	const workAuthorization = isPlainRecord(raw.workAuthorization) ? raw.workAuthorization : {};
	const applicationDefaults = isPlainRecord(raw.applicationDefaults) ? raw.applicationDefaults : {};

	return {
		...raw,
		// Existing v1 profiles bypass the first-install onboarding wizard automatically.
		onboardingCompleted:
			typeof raw.onboardingCompleted === "boolean" ? raw.onboardingCompleted : true,
		personal: {
			country: "United States",
			...personal,
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
			willingToRelocate: false,
			noticePeriod: "2 weeks",
			...workAuthorization,
		},
		applicationDefaults: {
			referralSource: "LinkedIn",
			underNonCompete: false,
			previouslyEmployed: false,
			referredBy: "N/A",
			...applicationDefaults,
		},
	};
}

const MIGRATORS: Partial<Record<StorageKey, Record<number, MigratorFn>>> = {
	profile: {
		1: migrateProfileV1ToV2,
	},
};

function getSchemaForKey<K extends StorageKey>(key: K) {
	switch (key) {
		case "profile":
			return CandidateProfileSchema;
		case "dictionary":
			return DictionaryStoreSchema;
		case "history":
			return HistoryStoreSchema;
		case "settings":
			return ExtensionSettingsSchema;
		case "queueState":
			return QueueStateSchema;
	}
}

export function migrateStorageValue<K extends StorageKey>(
	key: K,
	raw: unknown,
): StorageSchemaMap[K] {
	const schema = getSchemaForKey(key);
	if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
		return schema.parse({}) as StorageSchemaMap[K];
	}

	let record: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
	let version = typeof record.schemaVersion === "number" ? record.schemaVersion : 0;

	if (version < SCHEMA_VERSION) {
		const keyMigrators = MIGRATORS[key];
		while (version < SCHEMA_VERSION) {
			const step = keyMigrators?.[version];
			if (step) {
				record = step(record);
			}
			version += 1;
		}
		record.schemaVersion = SCHEMA_VERSION;
	}

	const parsed = schema.safeParse(record);
	if (parsed.success) {
		return parsed.data as StorageSchemaMap[K];
	}

	return schema.parse({}) as StorageSchemaMap[K];
}

export function createMemoryStorageBackend(
	initialData: Record<string, unknown> = {},
): StorageBackend {
	const store = new Map<string, unknown>(Object.entries(initialData));

	return {
		async get(keys: string | string[]): Promise<Record<string, unknown>> {
			const keyList = Array.isArray(keys) ? keys : [keys];
			const result: Record<string, unknown> = {};
			for (const k of keyList) {
				if (store.has(k)) {
					result[k] = structuredClone(store.get(k));
				}
			}
			return result;
		},
		async set(items: Record<string, unknown>): Promise<void> {
			for (const [k, v] of Object.entries(items)) {
				store.set(k, structuredClone(v));
			}
		},
		async remove(keys: string | string[]): Promise<void> {
			const keyList = Array.isArray(keys) ? keys : [keys];
			for (const k of keyList) {
				store.delete(k);
			}
		},
		async clear(): Promise<void> {
			store.clear();
		},
	};
}

function getDefaultBackend(): StorageBackend {
	if (typeof chrome !== "undefined" && chrome.storage?.local) {
		return {
			get: (keys) => chrome.storage.local.get(keys),
			set: (items) => chrome.storage.local.set(items),
			remove: (keys) => chrome.storage.local.remove(keys),
			clear: () => chrome.storage.local.clear(),
		};
	}
	return createMemoryStorageBackend();
}

export interface LocalStore {
	get<K extends StorageKey>(key: K): Promise<StorageSchemaMap[K]>;
	set<K extends StorageKey>(key: K, value: StorageSchemaMap[K]): Promise<void>;
	remove(key: StorageKey): Promise<void>;
	clear(): Promise<void>;
	getProfile(): Promise<CandidateProfile>;
	setProfile(profile: CandidateProfile): Promise<void>;
	getDictionary(): Promise<DictionaryStore>;
	setDictionary(dictionary: DictionaryStore): Promise<void>;
	getHistory(): Promise<HistoryStore>;
	setHistory(history: HistoryStore): Promise<void>;
	getSettings(): Promise<ExtensionSettings>;
	setSettings(settings: ExtensionSettings): Promise<void>;
	getQueueState(): Promise<QueueState>;
	setQueueState(queueState: QueueState): Promise<void>;
}

export function createLocalStore(backend: StorageBackend = getDefaultBackend()): LocalStore {
	async function get<K extends StorageKey>(key: K): Promise<StorageSchemaMap[K]> {
		const rawMap = await backend.get(key);
		const rawValue = rawMap[key];
		const migrated = migrateStorageValue(key, rawValue);

		// Persist migrated shape if an older version was upgraded
		if (
			rawValue &&
			typeof rawValue === "object" &&
			(rawValue as Record<string, unknown>).schemaVersion !== SCHEMA_VERSION
		) {
			await backend.set({ [key]: migrated });
		}

		return migrated;
	}

	async function set<K extends StorageKey>(key: K, value: StorageSchemaMap[K]): Promise<void> {
		const schema = getSchemaForKey(key);
		const validated = schema.parse({
			...value,
			schemaVersion: SCHEMA_VERSION,
		});
		await backend.set({ [key]: validated });
	}

	return {
		get,
		set,
		remove: (key) => backend.remove(key),
		clear: () => backend.clear(),
		getProfile: () => get("profile"),
		setProfile: (profile) => set("profile", profile),
		getDictionary: () => get("dictionary"),
		setDictionary: (dictionary) => set("dictionary", dictionary),
		getHistory: () => get("history"),
		setHistory: (history) => set("history", history),
		getSettings: () => get("settings"),
		setSettings: (settings) => set("settings", settings),
		getQueueState: () => get("queueState"),
		setQueueState: (queueState) => set("queueState", queueState),
	};
}

export const localStore: LocalStore = createLocalStore();
