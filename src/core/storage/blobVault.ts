export const BLOB_VAULT_DB_NAME = "pipoapply-vault";
export const BLOB_VAULT_STORE_NAME = "resumes";
export const BLOB_VAULT_DB_VERSION = 1;

/** Chunk threshold for MV3 message passing (4 MB). */
export const BASE64_CHUNK_THRESHOLD_BYTES = 4 * 1024 * 1024;

/** Hard ceiling for stored/transferred PDF resume files (15 MB). */
export const MAX_RESUME_BLOB_BYTES = 15 * 1024 * 1024;

export interface ResumeBlobRecord {
	key: string;
	fileName: string;
	mimeType: string;
	sizeBytes: number;
	data: ArrayBuffer;
	updatedAt: string;
}

export interface ResumeFilePayload {
	fileName: string;
	mimeType: string;
	base64Chunks: string[];
}

export interface BlobVault {
	put(
		key: string,
		data: Blob | ArrayBuffer | Uint8Array,
		meta: { fileName: string; mimeType?: string },
	): Promise<ResumeBlobRecord>;
	get(key: string): Promise<ResumeBlobRecord | null>;
	delete(key: string): Promise<void>;
	listKeys(): Promise<string[]>;
	clear(): Promise<void>;
	getFilePayload(key: string): Promise<ResumeFilePayload | null>;
}

async function toArrayBuffer(input: Blob | ArrayBuffer | Uint8Array): Promise<ArrayBuffer> {
	if (input instanceof ArrayBuffer) {
		return input.slice(0);
	}
	if (input instanceof Uint8Array) {
		const copy = new Uint8Array(input.byteLength);
		copy.set(input);
		return copy.buffer;
	}
	return input.arrayBuffer();
}

export function assertWithinSizeLimit(byteLength: number): void {
	if (byteLength > MAX_RESUME_BLOB_BYTES) {
		const mb = (byteLength / (1024 * 1024)).toFixed(2);
		throw new Error(
			`Resume file size (${mb} MB) exceeds the maximum allowed limit of ${MAX_RESUME_BLOB_BYTES / (1024 * 1024)} MB.`,
		);
	}
}

function uint8ToBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) {
		const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
	const binary = atob(base64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

/**
 * Encodes an ArrayBuffer or Uint8Array into base64 chunks.
 * Splits into chunks of at most `chunkSizeBytes` (default 4 MB) aligned to 3-byte boundaries
 * so every chunk is independently valid base64 without padding corruption.
 */
export function encodeBytesToBase64Chunks(
	input: ArrayBuffer | Uint8Array,
	chunkSizeBytes: number = BASE64_CHUNK_THRESHOLD_BYTES,
): string[] {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	assertWithinSizeLimit(bytes.byteLength);

	if (bytes.byteLength === 0) {
		return [""];
	}

	// Align chunk size to a multiple of 3 bytes for clean base64 encoding
	const alignedChunkSize = Math.max(3, Math.floor(chunkSizeBytes / 3) * 3);
	if (bytes.byteLength <= alignedChunkSize) {
		return [uint8ToBase64(bytes)];
	}

	const chunks: string[] = [];
	for (let offset = 0; offset < bytes.byteLength; offset += alignedChunkSize) {
		const slice = bytes.subarray(offset, Math.min(offset + alignedChunkSize, bytes.byteLength));
		chunks.push(uint8ToBase64(slice));
	}
	return chunks;
}

export function decodeBase64ChunksToBytes(chunks: string[]): Uint8Array {
	if (chunks.length === 0) {
		return new Uint8Array(0);
	}
	const decodedParts = chunks.map((chunk) => base64ToUint8(chunk));
	const totalLength = decodedParts.reduce((sum, part) => sum + part.byteLength, 0);
	assertWithinSizeLimit(totalLength);

	const combined = new Uint8Array(totalLength);
	let offset = 0;
	for (const part of decodedParts) {
		combined.set(part, offset);
		offset += part.byteLength;
	}
	return combined;
}

function openVaultDb(idbFactory: IDBFactory): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = idbFactory.open(BLOB_VAULT_DB_NAME, BLOB_VAULT_DB_VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(BLOB_VAULT_STORE_NAME)) {
				db.createObjectStore(BLOB_VAULT_STORE_NAME, { keyPath: "key" });
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB vault"));
	});
}

function runTransaction<T>(
	db: IDBDatabase,
	mode: IDBTransactionMode,
	operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	return new Promise((resolve, reject) => {
		const tx = db.transaction(BLOB_VAULT_STORE_NAME, mode);
		const store = tx.objectStore(BLOB_VAULT_STORE_NAME);
		const req = operation(store);
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error("IndexedDB transaction failed"));
	});
}

export function createMemoryBlobVault(): BlobVault {
	const store = new Map<string, ResumeBlobRecord>();

	return {
		async put(key, data, meta) {
			const buffer = await toArrayBuffer(data);
			assertWithinSizeLimit(buffer.byteLength);
			const record: ResumeBlobRecord = {
				key,
				fileName: meta.fileName,
				mimeType: meta.mimeType ?? "application/pdf",
				sizeBytes: buffer.byteLength,
				data: buffer,
				updatedAt: new Date().toISOString(),
			};
			store.set(key, record);
			return record;
		},
		async get(key) {
			const rec = store.get(key);
			if (!rec) return null;
			return { ...rec, data: rec.data.slice(0) };
		},
		async delete(key) {
			store.delete(key);
		},
		async listKeys() {
			return Array.from(store.keys());
		},
		async clear() {
			store.clear();
		},
		async getFilePayload(key) {
			const rec = store.get(key);
			if (!rec) return null;
			return {
				fileName: rec.fileName,
				mimeType: rec.mimeType,
				base64Chunks: encodeBytesToBase64Chunks(rec.data),
			};
		},
	};
}

export function createIndexedDbBlobVault(idbFactory?: IDBFactory): BlobVault {
	const factory = idbFactory ?? (typeof indexedDB !== "undefined" ? indexedDB : undefined);
	if (!factory) {
		return createMemoryBlobVault();
	}

	return {
		async put(key, data, meta) {
			const buffer = await toArrayBuffer(data);
			assertWithinSizeLimit(buffer.byteLength);
			const record: ResumeBlobRecord = {
				key,
				fileName: meta.fileName,
				mimeType: meta.mimeType ?? "application/pdf",
				sizeBytes: buffer.byteLength,
				data: buffer,
				updatedAt: new Date().toISOString(),
			};
			const db = await openVaultDb(factory);
			try {
				await runTransaction(db, "readwrite", (store) => store.put(record));
				return record;
			} finally {
				db.close();
			}
		},
		async get(key) {
			const db = await openVaultDb(factory);
			try {
				const result = await runTransaction<ResumeBlobRecord | undefined>(db, "readonly", (store) =>
					store.get(key),
				);
				return result ?? null;
			} finally {
				db.close();
			}
		},
		async delete(key) {
			const db = await openVaultDb(factory);
			try {
				await runTransaction(db, "readwrite", (store) => store.delete(key));
			} finally {
				db.close();
			}
		},
		async listKeys() {
			const db = await openVaultDb(factory);
			try {
				const keys = await runTransaction<IDBValidKey[]>(db, "readonly", (store) =>
					store.getAllKeys(),
				);
				return keys.map((k) => String(k));
			} finally {
				db.close();
			}
		},
		async clear() {
			const db = await openVaultDb(factory);
			try {
				await runTransaction(db, "readwrite", (store) => store.clear());
			} finally {
				db.close();
			}
		},
		async getFilePayload(key) {
			const rec = await this.get(key);
			if (!rec) return null;
			return {
				fileName: rec.fileName,
				mimeType: rec.mimeType,
				base64Chunks: encodeBytesToBase64Chunks(rec.data),
			};
		},
	};
}

export const blobVault: BlobVault = createIndexedDbBlobVault();
