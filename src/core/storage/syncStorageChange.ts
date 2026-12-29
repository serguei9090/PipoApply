export interface StorageValueSchema<T> {
	safeParse(data: unknown): { success: true; data: T } | { success: false };
}

export interface SyncStorageChangeBaseOptions<T> {
	change: chrome.storage.StorageChange | undefined;
	schema: StorageValueSchema<T>;
	isActive: () => boolean;
	onValue: (value: T) => void;
}

export interface SyncStorageChangeLoaderOptions<T> extends SyncStorageChangeBaseOptions<T> {
	loadFallback: () => Promise<T>;
	onFallback?: never;
}

export interface SyncStorageChangeActionOptions<T> extends SyncStorageChangeBaseOptions<T> {
	onFallback: () => void | Promise<void>;
	loadFallback?: never;
}

export type SyncStorageChangeOptions<T> =
	| SyncStorageChangeLoaderOptions<T>
	| SyncStorageChangeActionOptions<T>;

/**
 * Synchronizes a single `chrome.storage.onChanged` entry using a Zod-compatible
 * schema, applying parsed values while active or falling back to an async loader
 * or custom fallback action when `newValue` is missing or fails validation.
 */
export function syncStorageChange<T>(options: SyncStorageChangeOptions<T>): void {
	const { change, schema, isActive, onValue } = options;
	if (!change || !isActive()) return;

	if (change.newValue !== undefined) {
		const parsed = schema.safeParse(change.newValue);
		if (parsed.success) {
			if (isActive()) {
				onValue(parsed.data);
			}
			return;
		}
	}

	if ("loadFallback" in options && options.loadFallback) {
		void options.loadFallback().then((loaded) => {
			if (isActive()) {
				onValue(loaded);
			}
		});
		return;
	}

	void options.onFallback();
}
