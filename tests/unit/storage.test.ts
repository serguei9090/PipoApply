import { describe, expect, it } from "bun:test";
import { SCHEMA_VERSION } from "../../src/core/schema";
import {
	MAX_RESUME_BLOB_BYTES,
	createLocalStore,
	createMemoryBlobVault,
	createMemoryStorageBackend,
	decodeBase64ChunksToBytes,
	encodeBytesToBase64Chunks,
	exportBackupJson,
	importBackupJson,
	migrateStorageValue,
	parseBackupJson,
} from "../../src/core/storage";

describe("localStore", () => {
	it("returns schema defaults when storage is empty", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const profile = await store.getProfile();
		const dict = await store.getDictionary();
		const history = await store.getHistory();
		const settings = await store.getSettings();
		const queue = await store.getQueueState();

		expect(profile.schemaVersion).toBe(SCHEMA_VERSION);
		expect(profile.onboardingCompleted).toBe(false);
		expect(profile.personal.country).toBe("");
		expect(profile.workAuthorization.authorizedInUS).toBeNull();
		expect(profile.workAuthorization.requiresSponsorship).toBeNull();
		expect(dict.entries).toEqual([]);
		expect(history.entries).toEqual([]);
		expect(settings.theme).toBe("system");
		expect(queue.status).toBe("idle");
	});

	it("migrates unversioned storage records to schemaVersion 1", async () => {
		const backend = createMemoryStorageBackend({
			settings: { theme: "dark", aiProvider: "gemini" },
		});
		const store = createLocalStore(backend);

		const settings = await store.getSettings();
		expect(settings.schemaVersion).toBe(SCHEMA_VERSION);
		expect(settings.theme).toBe("dark");
		expect(settings.aiProvider).toBe("gemini");

		const persisted = await backend.get("settings");
		expect((persisted.settings as { schemaVersion?: number }).schemaVersion).toBe(SCHEMA_VERSION);
	});

	it("falls back to defaults on corrupted storage values", () => {
		const migrated = migrateStorageValue("history", { entries: "not-an-array" });
		expect(migrated.schemaVersion).toBe(SCHEMA_VERSION);
		expect(migrated.entries).toEqual([]);
	});

	it("round-trips typed profile and dictionary updates", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const profile = await store.getProfile();
		profile.personal.firstName = "Ada";
		profile.personal.lastName = "Lovelace";
		profile.personal.email = "ada@example.com";
		await store.setProfile(profile);

		const loaded = await store.getProfile();
		expect(loaded.personal.firstName).toBe("Ada");
		expect(loaded.personal.email).toBe("ada@example.com");
	});
});

describe("blobVault & base64 chunking", () => {
	it("stores, retrieves, lists, and deletes binary blobs", async () => {
		const vault = createMemoryBlobVault();
		const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]); // %PDF-1.7

		const record = await vault.put("resume-main", bytes, {
			fileName: "Ada_Resume.pdf",
			mimeType: "application/pdf",
		});
		expect(record.sizeBytes).toBe(8);
		expect(await vault.listKeys()).toEqual(["resume-main"]);

		const fetched = await vault.get("resume-main");
		expect(fetched?.fileName).toBe("Ada_Resume.pdf");
		expect(new Uint8Array(fetched?.data ?? new ArrayBuffer(0))).toEqual(bytes);

		const payload = await vault.getFilePayload("resume-main");
		expect(payload).not.toBeNull();
		expect(payload?.base64Chunks.length).toBe(1);
		expect(decodeBase64ChunksToBytes(payload?.base64Chunks ?? [])).toEqual(bytes);

		await vault.delete("resume-main");
		expect(await vault.get("resume-main")).toBeNull();
	});

	it("splits and reassembles multi-chunk base64 payloads accurately", () => {
		const original = new Uint8Array(100);
		for (let i = 0; i < original.length; i++) {
			original[i] = i % 256;
		}
		const chunks = encodeBytesToBase64Chunks(original, 30);
		expect(chunks.length).toBeGreaterThan(1);

		const decoded = decodeBase64ChunksToBytes(chunks);
		expect(decoded).toEqual(original);
	});

	it("enforces the 15 MB hard size guard", () => {
		const oversized = new Uint8Array(MAX_RESUME_BLOB_BYTES + 1);
		expect(() => encodeBytesToBase64Chunks(oversized)).toThrow(/exceeds the maximum allowed limit/);
	});
});

describe("backupJson", () => {
	it("exports non-secret JSON and restores without overwriting local API keys", async () => {
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const profile = await sourceStore.getProfile();
		profile.personal.fullName = "Grace Hopper";
		await sourceStore.setProfile(profile);

		const settings = await sourceStore.getSettings();
		settings.theme = "dark";
		settings.apiKeys = { gemini: "secret-key-123" };
		await sourceStore.setSettings(settings);

		const json = await exportBackupJson(sourceStore);
		expect(json).not.toContain("secret-key-123");

		const targetStore = createLocalStore(createMemoryStorageBackend());
		const targetSettings = await targetStore.getSettings();
		targetSettings.apiKeys = { openrouter: "local-target-secret" };
		await targetStore.setSettings(targetSettings);

		const importResult = await importBackupJson(json, targetStore);
		expect(importResult.ok).toBe(true);

		const restoredProfile = await targetStore.getProfile();
		const restoredSettings = await targetStore.getSettings();
		expect(restoredProfile.personal.fullName).toBe("Grace Hopper");
		expect(restoredSettings.theme).toBe("dark");
		expect(restoredSettings.apiKeys).toEqual({ openrouter: "local-target-secret" });
	});

	it("rejects malformed JSON and invalid schemas", () => {
		expect(parseBackupJson("{not-json").ok).toBe(false);
		expect(parseBackupJson(JSON.stringify({ schemaVersion: 999 })).ok).toBe(false);
	});
});
