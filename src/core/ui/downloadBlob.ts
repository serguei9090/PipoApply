const DEFAULT_BLOB_REVOKE_DELAY_MS = 1000;

export function triggerBlobDownload(
	blob: Blob,
	fileName: string,
	revokeDelayMs = DEFAULT_BLOB_REVOKE_DELAY_MS,
): void {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = fileName;
	document.body.appendChild(anchor);
	try {
		anchor.click();
	} finally {
		anchor.remove();
		setTimeout(() => {
			URL.revokeObjectURL(url);
		}, revokeDelayMs);
	}
}
