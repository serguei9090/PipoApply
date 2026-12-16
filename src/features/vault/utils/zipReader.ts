import { MAX_RESUME_BLOB_BYTES, assertWithinSizeLimit } from "../../../core/storage/blobVault";

export interface ZipEntry {
	name: string;
	compressedSize: number;
	uncompressedSize: number;
	compressionMethod: number;
	encrypted: boolean;
	readBytes: () => Promise<Uint8Array>;
	readText: () => Promise<string>;
}

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIR_HEADER_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

/** OLE2 Compound Document magic bytes used by encrypted/password-protected Office files (.docx). */
const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function isOle2Container(bytes: Uint8Array): boolean {
	if (bytes.byteLength < OLE2_MAGIC.length) return false;
	for (let i = 0; i < OLE2_MAGIC.length; i++) {
		if (bytes[i] !== OLE2_MAGIC[i]) return false;
	}
	return true;
}

function findEndOfCentralDirectory(view: DataView, byteLength: number): number {
	// EOCD is at least 22 bytes; comment length can be up to 65535 bytes.
	const minOffset = Math.max(0, byteLength - 22 - 65535);
	for (let offset = byteLength - 22; offset >= minOffset; offset--) {
		if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
			return offset;
		}
	}
	return -1;
}

interface BunInflateGlobal {
	Bun?: {
		inflateSync?: (data: Uint8Array) => Uint8Array;
	};
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
	if (typeof DecompressionStream === "function") {
		const stream = new DecompressionStream("deflate-raw");
		const writer = stream.writable.getWriter();
		const writePromise = writer.write(compressed as BufferSource).then(() => writer.close());
		const readPromise = new Response(stream.readable).arrayBuffer();
		const [, buffer] = await Promise.all([writePromise, readPromise]);
		return new Uint8Array(buffer);
	}

	const bunGlobal = globalThis as unknown as BunInflateGlobal;
	if (typeof bunGlobal.Bun?.inflateSync === "function") {
		return new Uint8Array(bunGlobal.Bun.inflateSync(compressed));
	}

	throw new Error("This browser environment does not support deflate decompression.");
}

export function readZipEntries(data: ArrayBuffer | Uint8Array): ZipEntry[] {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	assertWithinSizeLimit(bytes.byteLength);

	if (isOle2Container(bytes)) {
		throw new Error(
			"This file appears to be password-protected or encrypted. Remove password protection and try again.",
		);
	}

	if (bytes.byteLength < 22) {
		throw new Error("Invalid or corrupted archive: file is too small.");
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const eocdOffset = findEndOfCentralDirectory(view, bytes.byteLength);
	if (eocdOffset < 0) {
		throw new Error("Invalid or corrupted ZIP archive.");
	}

	const totalEntries = view.getUint16(eocdOffset + 10, true);
	const centralDirSize = view.getUint32(eocdOffset + 12, true);
	const centralDirOffset = view.getUint32(eocdOffset + 16, true);

	if (centralDirOffset + centralDirSize > bytes.byteLength) {
		throw new Error("Invalid or corrupted ZIP archive: central directory is truncated.");
	}

	const decoder = new TextDecoder("utf-8");
	const entries: ZipEntry[] = [];
	let cursor = centralDirOffset;

	for (let i = 0; i < totalEntries; i++) {
		if (cursor + 46 > bytes.byteLength) {
			throw new Error("Invalid or corrupted ZIP archive: unexpected end of central directory.");
		}
		if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIGNATURE) {
			throw new Error("Invalid or corrupted ZIP archive: invalid central directory signature.");
		}

		const generalPurposeFlags = view.getUint16(cursor + 8, true);
		const compressionMethod = view.getUint16(cursor + 10, true);
		const compressedSize = view.getUint32(cursor + 20, true);
		const uncompressedSize = view.getUint32(cursor + 24, true);
		const fileNameLength = view.getUint16(cursor + 28, true);
		const extraFieldLength = view.getUint16(cursor + 30, true);
		const commentLength = view.getUint16(cursor + 32, true);
		const localHeaderOffset = view.getUint32(cursor + 42, true);

		const nameStart = cursor + 46;
		const nameEnd = nameStart + fileNameLength;
		if (nameEnd > bytes.byteLength) {
			throw new Error("Invalid or corrupted ZIP archive: truncated file name.");
		}

		const name = decoder.decode(bytes.subarray(nameStart, nameEnd));
		const encrypted = (generalPurposeFlags & 0x01) !== 0;

		const readBytes = async (): Promise<Uint8Array> => {
			if (encrypted) {
				throw new Error(
					"This archive is password-protected or encrypted. Remove password protection and try again.",
				);
			}
			if (uncompressedSize > MAX_RESUME_BLOB_BYTES) {
				assertWithinSizeLimit(uncompressedSize);
			}
			if (localHeaderOffset + 30 > bytes.byteLength) {
				throw new Error(`Corrupted ZIP entry "${name}": local header is out of bounds.`);
			}
			if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIGNATURE) {
				throw new Error(`Corrupted ZIP entry "${name}": invalid local file header.`);
			}

			const localNameLen = view.getUint16(localHeaderOffset + 26, true);
			const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
			const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
			const dataEnd = dataStart + compressedSize;
			if (dataEnd > bytes.byteLength) {
				throw new Error(`Corrupted ZIP entry "${name}": compressed data is truncated.`);
			}

			const compressedSlice = bytes.subarray(dataStart, dataEnd);
			let result: Uint8Array;
			if (compressionMethod === 0) {
				result = compressedSlice.slice(0);
			} else if (compressionMethod === 8) {
				try {
					result = await inflateRawBytes(compressedSlice);
				} catch {
					throw new Error(`Corrupted ZIP entry "${name}": failed to decompress data.`);
				}
			} else {
				throw new Error(`Unsupported ZIP compression method (${compressionMethod}) for "${name}".`);
			}

			assertWithinSizeLimit(result.byteLength);
			return result;
		};

		entries.push({
			name,
			compressedSize,
			uncompressedSize,
			compressionMethod,
			encrypted,
			readBytes,
			readText: async () => new TextDecoder("utf-8").decode(await readBytes()),
		});

		cursor = nameEnd + extraFieldLength + commentLength;
	}

	return entries;
}
