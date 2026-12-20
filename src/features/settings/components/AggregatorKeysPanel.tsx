import { ExternalLink, Eye, EyeOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
	Button,
	Card,
	Input,
	Select,
	type SelectOption,
	Switch,
	Toast,
	type ToastVariant,
} from "../../../components/ui";
import { type AggregatorConfig, DEFAULT_AGGREGATOR_CONFIG } from "../../../core/schema";
import { localStore } from "../../../core/storage";

const ADZUNA_ORIGIN = "https://api.adzuna.com/*";
const JSEARCH_ORIGIN = "https://jsearch.p.rapidapi.com/*";
const ADZUNA_KEYS_URL = "https://developer.adzuna.com/";
const JSEARCH_KEYS_URL = "https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch";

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

const VALID_ADZUNA_COUNTRIES = new Set(ADZUNA_COUNTRY_OPTIONS.map((opt) => opt.value));

interface FieldErrors {
	adzunaAppId?: string;
	adzunaAppKey?: string;
	adzunaCountry?: string;
	jsearchApiKey?: string;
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

export function AggregatorKeysPanel() {
	const [config, setConfig] = useState<AggregatorConfig>(DEFAULT_AGGREGATOR_CONFIG);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
	const [showAdzunaKey, setShowAdzunaKey] = useState(false);
	const [showJSearchKey, setShowJSearchKey] = useState(false);

	const load = useCallback(async () => {
		try {
			setConfig(await localStore.getAggregatorConfig());
		} catch (err) {
			setToast({
				message:
					err instanceof Error ? err.message : "Failed to load Job Discovery API key settings.",
				variant: "danger",
			});
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const handleToggleAdzuna = async (enabled: boolean) => {
		if (enabled) {
			const granted = await requestHostPermission(ADZUNA_ORIGIN);
			if (!granted) {
				setToast({
					message: "Host permission for api.adzuna.com was declined.",
					variant: "warning",
				});
				return;
			}
		} else {
			setFieldErrors((prev) => ({
				...prev,
				adzunaAppId: undefined,
				adzunaAppKey: undefined,
				adzunaCountry: undefined,
			}));
		}
		const prev = config;
		const next: AggregatorConfig = {
			...config,
			apiKeys: { ...config.apiKeys, adzunaEnabled: enabled },
		};
		setConfig(next);
		try {
			await localStore.setAggregatorConfig(next);
		} catch (err) {
			setConfig(prev);
			setToast({
				message:
					err instanceof Error ? err.message : "Failed to update Adzuna API toggle in storage.",
				variant: "danger",
			});
		}
	};

	const handleToggleJSearch = async (enabled: boolean) => {
		if (enabled) {
			const granted = await requestHostPermission(JSEARCH_ORIGIN);
			if (!granted) {
				setToast({
					message: "Host permission for jsearch.p.rapidapi.com was declined.",
					variant: "warning",
				});
				return;
			}
		} else {
			setFieldErrors((prev) => ({
				...prev,
				jsearchApiKey: undefined,
			}));
		}
		const prev = config;
		const next: AggregatorConfig = {
			...config,
			apiKeys: { ...config.apiKeys, jsearchEnabled: enabled },
		};
		setConfig(next);
		try {
			await localStore.setAggregatorConfig(next);
		} catch (err) {
			setConfig(prev);
			setToast({
				message:
					err instanceof Error ? err.message : "Failed to update JSearch API toggle in storage.",
				variant: "danger",
			});
		}
	};

	const handleSaveKeys = async () => {
		const nextErrors: FieldErrors = {};
		const adzunaAppId = config.apiKeys.adzunaAppId.trim();
		const adzunaAppKey = config.apiKeys.adzunaAppKey.trim();
		const adzunaCountry = config.apiKeys.adzunaCountry.trim().toLowerCase();
		const jsearchApiKey = config.apiKeys.jsearchApiKey.trim();

		if (config.apiKeys.adzunaEnabled) {
			if (!adzunaAppId) {
				nextErrors.adzunaAppId = "Adzuna App ID is required when Adzuna is enabled.";
			}
			if (!adzunaAppKey) {
				nextErrors.adzunaAppKey = "Adzuna App Key is required.";
			}
			if (!VALID_ADZUNA_COUNTRIES.has(adzunaCountry)) {
				nextErrors.adzunaCountry = "Select a valid 2-letter Adzuna country code.";
			}
		}

		if (config.apiKeys.jsearchEnabled && !jsearchApiKey) {
			nextErrors.jsearchApiKey = "RapidAPI Key is required when JSearch is enabled.";
		}

		if (Object.keys(nextErrors).length > 0) {
			setFieldErrors(nextErrors);
			setToast({
				message: "Fix the highlighted Job Discovery fields before saving.",
				variant: "danger",
			});
			return;
		}

		const next: AggregatorConfig = {
			...config,
			apiKeys: {
				...config.apiKeys,
				adzunaAppId,
				adzunaAppKey,
				adzunaCountry: VALID_ADZUNA_COUNTRIES.has(adzunaCountry) ? adzunaCountry : "us",
				jsearchApiKey,
			},
		};

		try {
			await localStore.setAggregatorConfig(next);
			setConfig(next);
			setFieldErrors({});
			setToast({
				message: "Job Discovery API keys saved locally (never included in JSON backups).",
				variant: "success",
			});
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to save Job Discovery API keys.",
				variant: "danger",
			});
		}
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

	return (
		<Card
			header={
				<h2 className="text-sm font-semibold text-ink">
					Optional Job Discovery API Keys (Adzuna &amp; JSearch)
				</h2>
			}
		>
			<div className="space-y-4">
				<p className="text-xs text-ink-muted">
					Optional paid/keyed sources for broader local or non-remote job search. Both enforce a
					strict 12-hour cooldown to stay within free-tier limits, and keys are stripped from JSON
					backups.
				</p>

				{toast ? (
					<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
				) : null}

				<div className="space-y-2 rounded-[var(--radius-md)] border border-border p-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<Switch
							label="Enable Adzuna API"
							checked={config.apiKeys.adzunaEnabled}
							onChange={(checked) => void handleToggleAdzuna(checked)}
						/>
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
								error={fieldErrors.adzunaAppId}
								onChange={(e) => {
									setConfig({
										...config,
										apiKeys: { ...config.apiKeys, adzunaAppId: e.target.value },
									});
									if (fieldErrors.adzunaAppId) {
										setFieldErrors((prev) => ({ ...prev, adzunaAppId: undefined }));
									}
								}}
							/>
							<div className="flex items-start gap-1.5">
								<div className="min-w-0 flex-1">
									<Input
										label="Adzuna App Key"
										type={showAdzunaKey ? "text" : "password"}
										monospace
										placeholder="Enter App Key"
										value={config.apiKeys.adzunaAppKey}
										error={fieldErrors.adzunaAppKey}
										onChange={(e) => {
											setConfig({
												...config,
												apiKeys: { ...config.apiKeys, adzunaAppKey: e.target.value },
											});
											if (fieldErrors.adzunaAppKey) {
												setFieldErrors((prev) => ({ ...prev, adzunaAppKey: undefined }));
											}
										}}
									/>
								</div>
								<Button
									type="button"
									variant="secondary"
									size="md"
									className="mt-5 shrink-0"
									aria-label={showAdzunaKey ? "Hide Adzuna App Key" : "Show Adzuna App Key"}
									onClick={() => setShowAdzunaKey((prev) => !prev)}
								>
									{showAdzunaKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
								</Button>
							</div>
							<Select
								label="Country Code"
								value={
									VALID_ADZUNA_COUNTRIES.has(normalizedCountry) ? normalizedCountry : rawCountry
								}
								options={countryOptions}
								error={fieldErrors.adzunaCountry}
								onChange={(e) => {
									setConfig({
										...config,
										apiKeys: { ...config.apiKeys, adzunaCountry: e.target.value },
									});
									if (fieldErrors.adzunaCountry) {
										setFieldErrors((prev) => ({ ...prev, adzunaCountry: undefined }));
									}
								}}
							/>
						</div>
					) : null}
				</div>

				<div className="space-y-2 rounded-[var(--radius-md)] border border-border p-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<Switch
							label="Enable JSearch (RapidAPI)"
							checked={config.apiKeys.jsearchEnabled}
							onChange={(checked) => void handleToggleJSearch(checked)}
						/>
						<a
							href={JSEARCH_KEYS_URL}
							target="_blank"
							rel="noreferrer"
							className="inline-flex items-center gap-1 rounded text-xs font-medium text-ink-secondary hover:text-[var(--color-primary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							Get RapidAPI Key
							<ExternalLink className="h-3 w-3" aria-hidden="true" />
						</a>
					</div>
					{config.apiKeys.jsearchEnabled ? (
						<div className="flex items-start gap-1.5 pt-2">
							<div className="min-w-0 flex-1">
								<Input
									label="RapidAPI Key"
									type={showJSearchKey ? "text" : "password"}
									monospace
									placeholder="Enter RapidAPI Key"
									value={config.apiKeys.jsearchApiKey}
									error={fieldErrors.jsearchApiKey}
									onChange={(e) => {
										setConfig({
											...config,
											apiKeys: { ...config.apiKeys, jsearchApiKey: e.target.value },
										});
										if (fieldErrors.jsearchApiKey) {
											setFieldErrors((prev) => ({ ...prev, jsearchApiKey: undefined }));
										}
									}}
								/>
							</div>
							<Button
								type="button"
								variant="secondary"
								size="md"
								className="mt-5 shrink-0"
								aria-label={showJSearchKey ? "Hide RapidAPI Key" : "Show RapidAPI Key"}
								onClick={() => setShowJSearchKey((prev) => !prev)}
							>
								{showJSearchKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
							</Button>
						</div>
					) : null}
				</div>

				<Button variant="secondary" size="sm" onClick={() => void handleSaveKeys()}>
					Save Discovery API Keys
				</Button>
			</div>
		</Card>
	);
}
