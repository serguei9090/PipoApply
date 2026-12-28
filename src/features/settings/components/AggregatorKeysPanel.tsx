import { CircleAlert, CircleCheck, Compass, ExternalLink, Eye, EyeOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	Badge,
	Button,
	Card,
	Input,
	Select,
	type SelectOption,
	Switch,
	Toast,
	type ToastVariant,
} from "../../../components/ui";
import {
	type AggregatorConfig,
	AggregatorConfigSchema,
	DEFAULT_AGGREGATOR_CONFIG,
	VALID_ADZUNA_COUNTRY_CODE_SET,
} from "../../../core/schema";
import { STORAGE_KEYS, localStore } from "../../../core/storage";

const ADZUNA_ORIGIN = "https://api.adzuna.com/*";
const JSEARCH_ORIGIN = "https://jsearch.p.rapidapi.com/*";
const ADZUNA_KEYS_URL = "https://developer.adzuna.com/";
const JSEARCH_KEYS_URL = "https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch";
const SAVE_DEBOUNCE_MS = 300;

const ADZUNA_COUNTRY_OPTIONS: SelectOption[] = [
	{ value: "us", label: "United States (us)" },
	{ value: "gb", label: "United Kingdom (gb)" },
	{ value: "ca", label: "Canada (ca)" },
	{ value: "au", label: "Australia (au)" },
	{ value: "de", label: "Germany (de)" },
	{ value: "fr", label: "France (fr)" },
	{ value: "nl", label: "Netherlands (nl)" },
	{ value: "in", label: "India (in)" },
	{ value: "br", label: "Brazil (br)" },
	{ value: "at", label: "Austria (at)" },
	{ value: "be", label: "Belgium (be)" },
	{ value: "ch", label: "Switzerland (ch)" },
	{ value: "es", label: "Spain (es)" },
	{ value: "it", label: "Italy (it)" },
	{ value: "mx", label: "Mexico (mx)" },
	{ value: "nz", label: "New Zealand (nz)" },
	{ value: "pl", label: "Poland (pl)" },
	{ value: "sg", label: "Singapore (sg)" },
	{ value: "za", label: "South Africa (za)" },
];

const VALID_ADZUNA_COUNTRIES = VALID_ADZUNA_COUNTRY_CODE_SET;

type ProviderKey = "adzuna" | "jsearch";
type ProviderSaveState = "idle" | "saving" | "error";

const PROVIDER_TOGGLE_CONFIG: Record<
	ProviderKey,
	{
		origin: string;
		hostLabel: string;
		enabledKey: "adzunaEnabled" | "jsearchEnabled";
		errorMessage: string;
	}
> = {
	adzuna: {
		origin: ADZUNA_ORIGIN,
		hostLabel: "api.adzuna.com",
		enabledKey: "adzunaEnabled",
		errorMessage: "Failed to update Adzuna API toggle in storage.",
	},
	jsearch: {
		origin: JSEARCH_ORIGIN,
		hostLabel: "jsearch.p.rapidapi.com",
		enabledKey: "jsearchEnabled",
		errorMessage: "Failed to update JSearch API toggle in storage.",
	},
};

export interface AggregatorKeysPanelProps {
	reloadTrigger?: number;
	embedded?: boolean;
	onOpenJobDiscovery?: () => void;
	onConfigSaved?: (next: AggregatorConfig) => void;
}

function normalizeAdzunaCredentials(
	apiKeys: AggregatorConfig["apiKeys"],
	invalidCountryFallback: string,
): Pick<AggregatorConfig["apiKeys"], "adzunaAppId" | "adzunaAppKey" | "adzunaCountry"> {
	const normalizedCountry = apiKeys.adzunaCountry.trim().toLowerCase();
	return {
		adzunaAppId: apiKeys.adzunaAppId.trim(),
		adzunaAppKey: apiKeys.adzunaAppKey.trim(),
		adzunaCountry: VALID_ADZUNA_COUNTRIES.has(normalizedCountry)
			? normalizedCountry
			: invalidCountryFallback,
	};
}

function consumeSelfWritePayload(map: Map<string, number>, serialized: string): boolean {
	const count = map.get(serialized) ?? 0;
	if (count <= 0) return false;
	if (count === 1) {
		map.delete(serialized);
	} else {
		map.set(serialized, count - 1);
	}
	return true;
}

async function requestHostPermission(origin: string): Promise<boolean> {
	if (typeof chrome === "undefined" || !chrome.permissions?.request) {
		return true;
	}
	try {
		return await chrome.permissions.request({ origins: [origin] });
	} catch {
		return false;
	}
}

function getAdzunaMissingHint(apiKeys: AggregatorConfig["apiKeys"]): string | null {
	if (!apiKeys.adzunaEnabled) return null;
	const hasId = apiKeys.adzunaAppId.trim().length > 0;
	const hasKey = apiKeys.adzunaAppKey.trim().length > 0;
	const validCountry = VALID_ADZUNA_COUNTRIES.has(apiKeys.adzunaCountry.trim().toLowerCase());
	if (!hasId && !hasKey) return "App ID & Key required";
	if (!hasId) return "App ID required";
	if (!hasKey) return "App Key required";
	if (!validCountry) return "Valid country required";
	return null;
}

function getJSearchMissingHint(apiKeys: AggregatorConfig["apiKeys"]): string | null {
	if (!apiKeys.jsearchEnabled) return null;
	if (!apiKeys.jsearchApiKey.trim()) return "RapidAPI Key required";
	return null;
}

function ProviderStatusBadge({
	enabled,
	saveState,
	missingHint,
}: {
	enabled: boolean;
	saveState: ProviderSaveState;
	missingHint: string | null;
}) {
	if (!enabled) return null;
	if (saveState === "saving") {
		return (
			<output className="inline-flex" aria-live="polite">
				<Badge variant="neutral">Saving…</Badge>
			</output>
		);
	}
	if (saveState === "error") {
		return (
			<Badge variant="danger" icon={<CircleAlert className="h-3 w-3" aria-hidden="true" />}>
				Save failed
			</Badge>
		);
	}
	if (missingHint) {
		return (
			<output className="inline-flex" aria-live="polite">
				<Badge variant="warning" icon={<CircleAlert className="h-3 w-3" aria-hidden="true" />}>
					{missingHint}
				</Badge>
			</output>
		);
	}
	return (
		<output className="inline-flex" aria-live="polite">
			<Badge variant="success" icon={<CircleCheck className="h-3 w-3" aria-hidden="true" />}>
				Saved locally
			</Badge>
		</output>
	);
}

function SecretKeyInput({
	label,
	placeholder,
	value,
	visible,
	onToggleVisible,
	onChange,
	onBlur,
	className,
}: {
	label: string;
	placeholder: string;
	value: string;
	visible: boolean;
	onToggleVisible: () => void;
	onChange: (value: string) => void;
	onBlur: () => void;
	className?: string;
}) {
	return (
		<div
			className={className ? `flex items-start gap-1.5 ${className}` : "flex items-start gap-1.5"}
		>
			<div className="min-w-0 flex-1">
				<Input
					label={label}
					type={visible ? "text" : "password"}
					monospace
					placeholder={placeholder}
					value={value}
					onChange={(e) => onChange(e.target.value)}
					onBlur={onBlur}
				/>
			</div>
			<Button
				type="button"
				variant="secondary"
				size="md"
				className="mt-5 shrink-0"
				aria-label={visible ? `Hide ${label}` : `Show ${label}`}
				onClick={onToggleVisible}
			>
				{visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
			</Button>
		</div>
	);
}

export function AggregatorKeysPanel({
	reloadTrigger = 0,
	embedded = false,
	onOpenJobDiscovery,
	onConfigSaved,
}: AggregatorKeysPanelProps) {
	const [config, setConfig] = useState<AggregatorConfig>(DEFAULT_AGGREGATOR_CONFIG);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const [saveState, setSaveState] = useState<Record<ProviderKey, ProviderSaveState>>({
		adzuna: "idle",
		jsearch: "idle",
	});
	const [showAdzunaKey, setShowAdzunaKey] = useState(false);
	const [showJSearchKey, setShowJSearchKey] = useState(false);

	const mountedRef = useRef(true);
	const persistedConfigRef = useRef<AggregatorConfig>(DEFAULT_AGGREGATOR_CONFIG);
	const latestConfigRef = useRef<AggregatorConfig>(DEFAULT_AGGREGATOR_CONFIG);
	const adzunaTimerRef = useRef<number | null>(null);
	const jsearchTimerRef = useRef<number | null>(null);
	const adzunaPendingRef = useRef(false);
	const jsearchPendingRef = useRef(false);
	const loadSeqRef = useRef(0);
	const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
	const selfWritePayloadsRef = useRef<Map<string, number>>(new Map());
	const onConfigSavedRef = useRef(onConfigSaved);
	onConfigSavedRef.current = onConfigSaved;

	const clearProviderTimer = useCallback((provider: ProviderKey) => {
		const timerRef = provider === "adzuna" ? adzunaTimerRef : jsearchTimerRef;
		if (timerRef.current !== null) {
			window.clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	const cancelPendingSaves = useCallback(() => {
		clearProviderTimer("adzuna");
		clearProviderTimer("jsearch");
		adzunaPendingRef.current = false;
		jsearchPendingRef.current = false;
		if (mountedRef.current) {
			setSaveState({ adzuna: "idle", jsearch: "idle" });
		}
	}, [clearProviderTimer]);

	const applyExternalConfig = useCallback((next: AggregatorConfig) => {
		persistedConfigRef.current = next;
		latestConfigRef.current = next;
		if (mountedRef.current) {
			setConfig(next);
			setSaveState({ adzuna: "idle", jsearch: "idle" });
		}
	}, []);

	const load = useCallback(async () => {
		const seq = ++loadSeqRef.current;
		try {
			const loaded = await localStore.getAggregatorConfig();
			if (!mountedRef.current || seq !== loadSeqRef.current) return;
			applyExternalConfig(loaded);
		} catch (err) {
			if (!mountedRef.current || seq !== loadSeqRef.current) return;
			setToast({
				message:
					err instanceof Error ? err.message : "Failed to load Job Discovery API key settings.",
				variant: "danger",
			});
		}
	}, [applyExternalConfig]);

	const enqueuePersist = useCallback(
		(
			buildNext: (base: AggregatorConfig) => AggregatorConfig,
			providers: ProviderKey[],
			options?: { revertToggleOnFailure?: boolean; errorMessage?: string },
		) => {
			const run = async () => {
				const prevPersisted = persistedConfigRef.current;
				const nextPersisted = buildNext(prevPersisted);
				const serialized = JSON.stringify(nextPersisted);
				const prevCount = selfWritePayloadsRef.current.get(serialized) ?? 0;
				selfWritePayloadsRef.current.set(serialized, prevCount + 1);
				if (selfWritePayloadsRef.current.size > 12) {
					const oldestKey = selfWritePayloadsRef.current.keys().next().value;
					if (oldestKey !== undefined) {
						selfWritePayloadsRef.current.delete(oldestKey);
					}
				}

				try {
					await localStore.setAggregatorConfig(nextPersisted);
					persistedConfigRef.current = nextPersisted;
					onConfigSavedRef.current?.(nextPersisted);
					if (mountedRef.current) {
						setSaveState((prev) => {
							const updated = { ...prev };
							for (const provider of providers) {
								const stillPending =
									provider === "adzuna" ? adzunaPendingRef.current : jsearchPendingRef.current;
								if (!stillPending) {
									updated[provider] = "idle";
								}
							}
							return updated;
						});
					}
				} catch (err) {
					consumeSelfWritePayload(selfWritePayloadsRef.current, serialized);
					if (mountedRef.current) {
						if (options?.revertToggleOnFailure) {
							const reverted: AggregatorConfig = {
								...latestConfigRef.current,
								apiKeys: {
									...latestConfigRef.current.apiKeys,
									...(providers.includes("adzuna")
										? { adzunaEnabled: prevPersisted.apiKeys.adzunaEnabled }
										: {}),
									...(providers.includes("jsearch")
										? { jsearchEnabled: prevPersisted.apiKeys.jsearchEnabled }
										: {}),
								},
							};
							latestConfigRef.current = reverted;
							setConfig(reverted);
						}
						setSaveState((prev) => {
							const updated = { ...prev };
							for (const provider of providers) {
								updated[provider] = "error";
							}
							return updated;
						});
						setToast({
							message:
								err instanceof Error
									? err.message
									: (options?.errorMessage ?? "Failed to save Job Discovery API keys."),
							variant: "danger",
						});
					}
				}
			};
			writeQueueRef.current = writeQueueRef.current.then(run, run);
			return writeQueueRef.current;
		},
		[],
	);

	const enqueuePersistRef = useRef(enqueuePersist);
	enqueuePersistRef.current = enqueuePersist;

	const flushProvider = useCallback(
		(provider: ProviderKey, options?: { normalizeDraft?: boolean; force?: boolean }) => {
			clearProviderTimer(provider);
			const pendingRef = provider === "adzuna" ? adzunaPendingRef : jsearchPendingRef;
			const shouldPersist = pendingRef.current || Boolean(options?.force);
			pendingRef.current = false;

			const draftKeys = latestConfigRef.current.apiKeys;

			if (options?.normalizeDraft) {
				if (provider === "adzuna") {
					const normalized = normalizeAdzunaCredentials(draftKeys, draftKeys.adzunaCountry);
					if (
						normalized.adzunaAppId !== draftKeys.adzunaAppId ||
						normalized.adzunaAppKey !== draftKeys.adzunaAppKey ||
						normalized.adzunaCountry !== draftKeys.adzunaCountry
					) {
						const normalizedDraft: AggregatorConfig = {
							...latestConfigRef.current,
							apiKeys: {
								...draftKeys,
								...normalized,
							},
						};
						latestConfigRef.current = normalizedDraft;
						setConfig(normalizedDraft);
					}
				} else {
					const trimmedKey = draftKeys.jsearchApiKey.trim();
					if (trimmedKey !== draftKeys.jsearchApiKey) {
						const normalizedDraft: AggregatorConfig = {
							...latestConfigRef.current,
							apiKeys: {
								...draftKeys,
								jsearchApiKey: trimmedKey,
							},
						};
						latestConfigRef.current = normalizedDraft;
						setConfig(normalizedDraft);
					}
				}
			}

			if (!shouldPersist) return;

			if (mountedRef.current) {
				setSaveState((prev) => ({ ...prev, [provider]: "saving" }));
			}

			if (provider === "adzuna") {
				const normalizedAdzuna = normalizeAdzunaCredentials(draftKeys, "us");
				void enqueuePersist(
					(base) => ({
						...base,
						apiKeys: {
							...base.apiKeys,
							...normalizedAdzuna,
						},
					}),
					["adzuna"],
				);
			} else {
				const jsearchApiKey = draftKeys.jsearchApiKey.trim();
				void enqueuePersist(
					(base) => ({
						...base,
						apiKeys: {
							...base.apiKeys,
							jsearchApiKey,
						},
					}),
					["jsearch"],
				);
			}
		},
		[clearProviderTimer, enqueuePersist],
	);

	const scheduleProviderSave = useCallback(
		(provider: ProviderKey) => {
			const pendingRef = provider === "adzuna" ? adzunaPendingRef : jsearchPendingRef;
			const timerRef = provider === "adzuna" ? adzunaTimerRef : jsearchTimerRef;
			pendingRef.current = true;
			clearProviderTimer(provider);
			setSaveState((prev) => ({ ...prev, [provider]: "saving" }));
			timerRef.current = window.setTimeout(() => {
				timerRef.current = null;
				flushProvider(provider);
			}, SAVE_DEBOUNCE_MS);
		},
		[clearProviderTimer, flushProvider],
	);

	// Initial load + fallback reloadTrigger (used when chrome.storage.onChanged is unavailable)
	useEffect(() => {
		void reloadTrigger;
		selfWritePayloadsRef.current.clear();
		cancelPendingSaves();
		void load();
	}, [cancelPendingSaves, load, reloadTrigger]);

	// Reactive storage sync via chrome.storage.onChanged
	useEffect(() => {
		const storageOnChanged = typeof chrome !== "undefined" ? chrome.storage?.onChanged : undefined;
		if (!storageOnChanged?.addListener) return;

		const handleStorageChanged = (
			changes: Record<string, chrome.storage.StorageChange>,
			areaName: string,
		) => {
			if (areaName !== "local") return;
			const configChange = changes[STORAGE_KEYS.aggregatorConfig];
			if (!configChange) return;

			if (configChange.newValue !== undefined) {
				const parsed = AggregatorConfigSchema.safeParse(configChange.newValue);
				if (parsed.success) {
					const serialized = JSON.stringify(parsed.data);
					if (consumeSelfWritePayload(selfWritePayloadsRef.current, serialized)) {
						return;
					}
					cancelPendingSaves();
					applyExternalConfig(parsed.data);
				} else {
					cancelPendingSaves();
					void load();
				}
			} else {
				selfWritePayloadsRef.current.clear();
				cancelPendingSaves();
				void load();
			}
		};

		storageOnChanged.addListener(handleStorageChanged);
		return () => {
			storageOnChanged.removeListener(handleStorageChanged);
		};
	}, [applyExternalConfig, cancelPendingSaves, load]);

	// Unmount flush for pending debounced credential edits
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (adzunaTimerRef.current !== null) {
				window.clearTimeout(adzunaTimerRef.current);
				adzunaTimerRef.current = null;
			}
			if (jsearchTimerRef.current !== null) {
				window.clearTimeout(jsearchTimerRef.current);
				jsearchTimerRef.current = null;
			}
			const flushAdzuna = adzunaPendingRef.current;
			const flushJSearch = jsearchPendingRef.current;
			adzunaPendingRef.current = false;
			jsearchPendingRef.current = false;

			if (flushAdzuna || flushJSearch) {
				const draftKeys = latestConfigRef.current.apiKeys;
				const providers: ProviderKey[] = [];
				if (flushAdzuna) providers.push("adzuna");
				if (flushJSearch) providers.push("jsearch");

				const normalizedAdzuna = normalizeAdzunaCredentials(draftKeys, "us");
				const jsearchApiKey = draftKeys.jsearchApiKey.trim();

				void enqueuePersistRef.current(
					(base) => ({
						...base,
						apiKeys: {
							...base.apiKeys,
							...(flushAdzuna ? normalizedAdzuna : {}),
							...(flushJSearch
								? {
										jsearchApiKey,
									}
								: {}),
						},
					}),
					providers,
				);
			}
		};
	}, []);

	const handleToggleProvider = async (provider: ProviderKey, enabled: boolean) => {
		const { origin, hostLabel, enabledKey, errorMessage } = PROVIDER_TOGGLE_CONFIG[provider];
		if (enabled) {
			const granted = await requestHostPermission(origin);
			if (!granted) {
				setToast({
					message: `Host permission for ${hostLabel} was declined.`,
					variant: "warning",
				});
				return;
			}
		} else {
			clearProviderTimer(provider);
			const pendingRef = provider === "adzuna" ? adzunaPendingRef : jsearchPendingRef;
			pendingRef.current = false;
		}

		const nextDraft: AggregatorConfig = {
			...latestConfigRef.current,
			apiKeys: { ...latestConfigRef.current.apiKeys, [enabledKey]: enabled },
		};
		latestConfigRef.current = nextDraft;
		setConfig(nextDraft);
		setSaveState((prev) => ({ ...prev, [provider]: enabled ? "saving" : "idle" }));

		await enqueuePersist(
			(base) => ({
				...base,
				apiKeys: { ...base.apiKeys, [enabledKey]: enabled },
			}),
			[provider],
			{
				revertToggleOnFailure: true,
				errorMessage,
			},
		);
	};

	const handleAdzunaFieldChange = (
		field: "adzunaAppId" | "adzunaAppKey" | "adzunaCountry",
		value: string,
		options?: { immediate?: boolean },
	) => {
		const nextDraft: AggregatorConfig = {
			...latestConfigRef.current,
			apiKeys: { ...latestConfigRef.current.apiKeys, [field]: value },
		};
		latestConfigRef.current = nextDraft;
		setConfig(nextDraft);

		if (options?.immediate) {
			adzunaPendingRef.current = true;
			flushProvider("adzuna");
		} else {
			scheduleProviderSave("adzuna");
		}
	};

	const handleJSearchFieldChange = (value: string) => {
		const nextDraft: AggregatorConfig = {
			...latestConfigRef.current,
			apiKeys: { ...latestConfigRef.current.apiKeys, jsearchApiKey: value },
		};
		latestConfigRef.current = nextDraft;
		setConfig(nextDraft);
		scheduleProviderSave("jsearch");
	};

	const rawCountry = config.apiKeys.adzunaCountry;
	const normalizedCountry = rawCountry.trim().toLowerCase();
	const countryOptions: SelectOption[] = VALID_ADZUNA_COUNTRIES.has(normalizedCountry)
		? ADZUNA_COUNTRY_OPTIONS
		: [
				{
					value: rawCountry,
					label: rawCountry ? `${rawCountry} (invalid)` : "Select country...",
					disabled: true,
				},
				...ADZUNA_COUNTRY_OPTIONS,
			];

	const adzunaMissingHint = getAdzunaMissingHint(config.apiKeys);
	const jsearchMissingHint = getJSearchMissingHint(config.apiKeys);

	const panelContent = (
		<div className={embedded ? "space-y-3" : "space-y-4"}>
			<p className="text-xs text-ink-muted">
				Optional paid/keyed sources for broader local or non-remote job search. Both enforce a
				strict 12-hour cooldown to stay within free-tier limits, and keys auto-save locally while
				being stripped from JSON backups.
			</p>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<div className="space-y-2 rounded-[var(--radius-md)] border border-border p-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<Switch
							label="Enable Adzuna API"
							checked={config.apiKeys.adzunaEnabled}
							onChange={(checked) => void handleToggleProvider("adzuna", checked)}
						/>
						<ProviderStatusBadge
							enabled={config.apiKeys.adzunaEnabled}
							saveState={saveState.adzuna}
							missingHint={adzunaMissingHint}
						/>
					</div>
					<a
						href={ADZUNA_KEYS_URL}
						target="_blank"
						rel="noreferrer"
						className="inline-flex items-center gap-1 rounded text-xs font-medium text-[var(--color-primary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						Get Adzuna Keys
						<ExternalLink className="h-3 w-3" aria-hidden="true" />
					</a>
				</div>
				{config.apiKeys.adzunaEnabled ? (
					<div className="grid grid-cols-1 items-start gap-2 pt-2 sm:grid-cols-3">
						<Input
							label="Adzuna App ID"
							monospace
							placeholder="e.g. a1b2c3d4"
							value={config.apiKeys.adzunaAppId}
							onChange={(e) => handleAdzunaFieldChange("adzunaAppId", e.target.value)}
							onBlur={() => flushProvider("adzuna", { normalizeDraft: true })}
						/>
						<SecretKeyInput
							label="Adzuna App Key"
							placeholder="Enter App Key"
							value={config.apiKeys.adzunaAppKey}
							visible={showAdzunaKey}
							onToggleVisible={() => setShowAdzunaKey((prev) => !prev)}
							onChange={(value) => handleAdzunaFieldChange("adzunaAppKey", value)}
							onBlur={() => flushProvider("adzuna", { normalizeDraft: true })}
						/>
						<Select
							label="Country Code"
							value={VALID_ADZUNA_COUNTRIES.has(normalizedCountry) ? normalizedCountry : rawCountry}
							options={countryOptions}
							onChange={(e) =>
								handleAdzunaFieldChange("adzunaCountry", e.target.value, { immediate: true })
							}
							onBlur={() => flushProvider("adzuna", { normalizeDraft: true })}
						/>
					</div>
				) : null}
			</div>

			<div className="space-y-2 rounded-[var(--radius-md)] border border-border p-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<Switch
							label="Enable JSearch (RapidAPI)"
							checked={config.apiKeys.jsearchEnabled}
							onChange={(checked) => void handleToggleProvider("jsearch", checked)}
						/>
						<ProviderStatusBadge
							enabled={config.apiKeys.jsearchEnabled}
							saveState={saveState.jsearch}
							missingHint={jsearchMissingHint}
						/>
					</div>
					<a
						href={JSEARCH_KEYS_URL}
						target="_blank"
						rel="noreferrer"
						className="inline-flex items-center gap-1 rounded text-xs font-medium text-[var(--color-primary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						Get RapidAPI Key
						<ExternalLink className="h-3 w-3" aria-hidden="true" />
					</a>
				</div>
				{config.apiKeys.jsearchEnabled ? (
					<SecretKeyInput
						label="RapidAPI Key"
						placeholder="Enter RapidAPI Key"
						value={config.apiKeys.jsearchApiKey}
						visible={showJSearchKey}
						onToggleVisible={() => setShowJSearchKey((prev) => !prev)}
						onChange={handleJSearchFieldChange}
						onBlur={() => flushProvider("jsearch", { normalizeDraft: true })}
						className="pt-2"
					/>
				) : null}
			</div>
		</div>
	);

	if (embedded) {
		return (
			<div className="border-t border-border pt-3">
				<p className="mb-2 text-xs font-medium text-ink-secondary">
					Optional Paid API Sources (Adzuna &amp; JSearch)
				</p>
				{panelContent}
			</div>
		);
	}

	return (
		<Card
			header={
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="text-sm font-semibold text-ink">
						Optional Job Discovery API Keys (Adzuna &amp; JSearch)
					</h2>
					{onOpenJobDiscovery ? (
						<Button
							type="button"
							variant="secondary"
							size="sm"
							leftIcon={<Compass className="h-3.5 w-3.5" aria-hidden="true" />}
							onClick={onOpenJobDiscovery}
						>
							Open Job Discovery
						</Button>
					) : null}
				</div>
			}
		>
			{panelContent}
		</Card>
	);
}
