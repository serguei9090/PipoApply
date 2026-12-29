# `src/core/storage`

## Overview

Local-first persistence layer for PipoApply: schema-validated `chrome.storage.local` access with versioned migration (`localStore.ts`), live `chrome.storage.onChanged` schema-sync helper (`syncStorageChange.ts`), IndexedDB binary resume storage with MV3 base64 chunking (`blobVault.ts`), and secret-stripped portable JSON backup/restore (`backupJson.ts`).

## Interface

Barrel re-exports in `index.ts` expose all symbols from `localStore.ts`, `syncStorageChange.ts`, `blobVault.ts`, and `backupJson.ts`:

- **Storage Change Sync Helper (`syncStorageChange.ts`)**
  - `syncStorageChange.ts:StorageValueSchema`, `SyncStorageChangeBaseOptions`, `SyncStorageChangeLoaderOptions`, `SyncStorageChangeActionOptions`, `SyncStorageChangeOptions` — Strict TypeScript contracts for Zod-compatible schemas and loader/action fallback options.
  - `syncStorageChange.ts:syncStorageChange<T>(options)` — Guards against missing `change` records or inactive/unmounted callers, parses `change.newValue` via `schema.safeParse`, and invokes either `loadFallback` (applying the resolved value only while active) or `onFallback` when `newValue` is undefined or fails validation.

- **Structured Local Store (`localStore.ts`)**
  - `localStore.ts:STORAGE_KEYS`, `ALL_STORAGE_KEYS`, `QUARANTINE_KEY_PREFIX`, `getQuarantineStorageKey`, `StorageKey`, `StorageSchemaMap`, `StorageBackend`, `LocalStore` — Key constants, quarantine key helpers, and typed store contracts for `profile`, `dictionary`, `history`, `settings`, `queueState`, `aggregatorConfig`, and `aggregatorCache`.
  - `localStore.ts:MigrationIssue`, `StorageMigrationResult`, `QuarantineSnapshot`, `QuarantineExportOptions` — Migration diagnostic and quarantined snapshot export contracts.
  - `localStore.ts:migrateStorageValue<K>(key: K, raw: unknown): StorageSchemaMap[K]` / `localStore.ts:migrateStorageValueWithMetadata<K>(key: K, raw: unknown): StorageMigrationResult<StorageSchemaMap[K]>` — Runs sequential schema migrators up to `SCHEMA_VERSION` (including `migrateProfileV1ToV2` for `profile` v1 → v2), validates with Zod, and on corruption performs per-field partial salvage across the five core root stores (`profile`, `dictionary`, `history`, `settings`, `queueState`) as well as `aggregatorCache` (dropping invalid cached jobs while preserving valid jobs and metadata; falling back to schema defaults for `aggregatorConfig` or non-record payloads) while recording `MigrationIssue` diagnostics and salvage/upgrade metadata.
  - `localStore.ts:createMemoryStorageBackend(initialData?): StorageBackend` — In-memory `StorageBackend` using `structuredClone` for tests and non-extension environments.
  - `localStore.ts:createLocalStore(backend?): LocalStore` / `localStore.ts:localStore` — Factory and default singleton wrapping `chrome.storage.local` (or memory fallback).
- **Binary Resume Vault (`blobVault.ts`)**
  - `blobVault.ts:BLOB_VAULT_DB_NAME` (`"pipoapply-vault"`), `BLOB_VAULT_STORE_NAME` (`"resumes"`), `BLOB_VAULT_DB_VERSION` (`1`), `BASE64_CHUNK_THRESHOLD_BYTES` (4 MB), `MAX_RESUME_BLOB_BYTES` (15 MB).
  - `blobVault.ts:ResumeBlobRecord`, `ResumeFilePayload`, `BlobVault` — Record and vault interfaces.
  - `blobVault.ts:assertWithinSizeLimit(byteLength: number): void` — Throws if `byteLength > MAX_RESUME_BLOB_BYTES`.
  - `blobVault.ts:encodeBytesToBase64Chunks(input, chunkSizeBytes?): string[]` / `blobVault.ts:decodeBase64ChunksToBytes(chunks): Uint8Array` — 3-byte-aligned base64 chunking and reassembly for MV3 message passing.
  - `blobVault.ts:createMemoryBlobVault(): BlobVault`, `blobVault.ts:createIndexedDbBlobVault(idbFactory?): BlobVault`, `blobVault.ts:blobVault` — In-memory and IndexedDB implementations plus default singleton.
- **Portable JSON Backup (`backupJson.ts`)**
  - `backupJson.ts:SAFE_DOCUMENT_MIME_TYPES`, `backupJson.ts:normalizeSafeDocumentMimeType(mimeType)`, `backupJson.ts:hasPdfMagicHeader(data)` — Allowlist of supported resume document MIME types (`application/pdf`, DOCX, `text/markdown`, `text/plain`), MIME normalization helper, and `%PDF-` magic-header validator.
  - `backupJson.ts:BackupBlobEntrySchema` / `backupJson.ts:BackupBlobEntry`, `backupJson.ts:BackupPayloadSchema` / `BackupPayload`, `BackupParseSuccess`, `BackupParseFailure`, `BackupParseResult`.
  - `backupJson.ts:exportBackupPayload(store?, vault?)` / `backupJson.ts:exportBackupJson(store?, vault?)` — Exports `profile`, `dictionary`, `history`, `settings` (with `apiKeys` and `endpoints` stripped), and base64-chunked `blobs` for referenced resume and cover letter files.
  - `backupJson.ts:parseBackupJson(rawJson)` — Parses and validates a backup JSON string (including legacy backups without `blobs`), stripping any `apiKeys` and `endpoints` and emitting warnings when endpoint overrides are ignored.
  - `backupJson.ts:importBackupJson(rawJson, store?, vault?)` — Validates and restores backup data and embedded blobs while preserving existing local `settings.apiKeys` and `settings.endpoints`, avoiding unverified switches to custom-endpoint `aiProvider` values, allowlisting safe document MIME types (skipping disallowed types such as `text/html` or `image/svg+xml` with a warning, and inferring `application/pdf` vs `application/octet-stream` for legacy empty `mimeType` entries), skipping invalid/oversized blobs gracefully, and returning warnings for ignored endpoints or missing/skipped files.

## Invariants

- **Secret & Endpoint Protection:** `backupJson.ts` strips `settings.apiKeys` and `settings.endpoints` on both export and parse, and `importBackupJson` preserves the local store's existing `apiKeys` and `endpoints` (and refuses to switch `aiProvider` to an unverified custom-endpoint provider) so portable backups never leak credentials or redirect local API keys to untrusted hosts. Likewise, `localStore.ts:exportQuarantineJson` strips `settings.apiKeys` and `settings.endpoints`, and allowlists only non-secret `aggregatorConfig.apiKeys` fields (`adzunaEnabled`, `adzunaCountry`, `jsearchEnabled`) while blanking known credential keys (`adzunaAppId`, `adzunaAppKey`, `jsearchApiKey`) and dropping unknown keys, by default via `sanitizeQuarantinedPayload` unless `options.includeSecrets === true`.
- **15 MB Resume Ceiling:** `blobVault.ts` enforces `MAX_RESUME_BLOB_BYTES` on `put`, `encodeBytesToBase64Chunks`, and `decodeBase64ChunksToBytes`. Chunks are aligned to multiples of 3 bytes so each base64 chunk is independently valid.
- **Schema Safety, Partial Salvage & Quarantine:** `localStore.ts:get` runs sequential schema migrators (including `migrateProfileV1ToV2`) up to `SCHEMA_VERSION`, performs per-field partial salvage across all five core root stores (`profile`, `dictionary`, `history`, `settings`, `queueState`) plus `aggregatorCache` on validation failure, writes an immutable `quarantine:<key>` (`QuarantineSnapshot`) snapshot before persisting any salvaged value (preserving an existing snapshot if one is already stored), and persists upgraded or salvaged values back to storage; `localStore.ts:set` validates via Zod before writing.

## Side Effects

- Reads/writes `chrome.storage.local` via `localStore` (writes immutable `quarantine:<key>` snapshots before persisting salvaged values, and persists upgraded or salvaged values on read).
- Opens, transacts against, and closes IndexedDB database `pipoapply-vault` on each `blobVault` operation.

## Verification

```bash
bun test
```
