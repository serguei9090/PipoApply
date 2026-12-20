import { CircleCheck, CircleX, ExternalLink, Eye, EyeOff, Lock, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageHeader } from "../../../components/common";
import { Button, Card, Input, Select, Toast, type ToastVariant } from "../../../components/ui";
import { AI_PROVIDER_DEFAULTS, type ConfiguredAiProviderId } from "../../../core/ai";
import type { AiProviderId, ExtensionSettings } from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { OllamaCorsHelper } from "./OllamaCorsHelper";

export interface AiTestConnectionResult {
	ok: boolean;
	message?: string;
	error?: string;
	code?: string;
	status?: number;
	models?: string[];
}

export interface AiProvidersViewProps {
	settings: ExtensionSettings;
	onSettingsChange: (next: ExtensionSettings) => void;
	onTestConnection?: (
		provider: AiProviderId,
		settings: ExtensionSettings,
	) => Promise<AiTestConnectionResult>;
}

interface ProviderUiMeta {
	id: ConfiguredAiProviderId;
	name: string;
	description: string;
	keyUrl: string;
	keyLabel: string;
	supportsEndpoint: boolean;
}

interface ProviderMeta extends ProviderUiMeta {
	defaultModel: string;
	defaultEndpoint?: string;
	requiresApiKey: boolean;
}

const PROVIDER_UI_METADATA: ProviderUiMeta[] = [
	{
		id: "gemini",
		name: "Google Gemini",
		description: "Google AI Studio API for Gemini and Gemma models.",
		keyUrl: "https://aistudio.google.com/apikey",
		keyLabel: "Get Gemini API Key",
		supportsEndpoint: false,
	},
	{
		id: "openrouter",
		name: "OpenRouter",
		description: "Single API key for Gemini, Claude, Llama, and community models.",
		keyUrl: "https://openrouter.ai/keys",
		keyLabel: "Get OpenRouter Key",
		supportsEndpoint: false,
	},
	{
		id: "openai-compat",
		name: "OpenAI-Compatible / LM Studio",
		description: "OpenAI API, LM Studio, vLLM, or any OpenAI-compatible endpoint.",
		keyUrl: "https://platform.openai.com/api-keys",
		keyLabel: "OpenAI API Keys",
		supportsEndpoint: true,
	},
	{
		id: "ollama",
		name: "Local Ollama",
		description: "Run open-weight models locally on your machine.",
		keyUrl: "https://ollama.com/download",
		keyLabel: "Install Ollama",
		supportsEndpoint: true,
	},
	{
		id: "anthropic",
		name: "Anthropic",
		description: "Direct Claude API access for concise, high-quality application drafts.",
		keyUrl: "https://console.anthropic.com/settings/keys",
		keyLabel: "Get Anthropic Key",
		supportsEndpoint: false,
	},
];

const PROVIDERS: ProviderMeta[] = PROVIDER_UI_METADATA.map((ui) => {
	const defaults = AI_PROVIDER_DEFAULTS[ui.id];
	return {
		...ui,
		defaultModel: defaults.defaultModel,
		defaultEndpoint: ui.supportsEndpoint ? defaults.defaultBaseUrl : undefined,
		requiresApiKey: defaults.requiresApiKey,
	};
});

function isOllamaCorsFailure(provider: AiProviderId, result: AiTestConnectionResult | null) {
	if (provider !== "ollama" || !result || result.ok) return false;
	if (result.code === "OLLAMA_CORS_ERROR" || result.status === 403) return true;
	const text = `${result.error ?? ""} ${result.message ?? ""}`.toLowerCase();
	return text.includes("ollama_cors_error") || text.includes("403") || text.includes("cors");
}

async function sendRuntimeTestConnection(
	provider: AiProviderId,
	settings: ExtensionSettings,
): Promise<AiTestConnectionResult> {
	if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
		return {
			ok: false,
			error: "Extension runtime is unavailable in this context.",
		};
	}

	try {
		const response = (await chrome.runtime.sendMessage({
			type: "TEST_AI_CONNECTION",
			provider,
			apiKey: settings.apiKeys[provider] ?? "",
			endpoint: settings.endpoints[provider] ?? "",
			model: settings.models[provider] ?? "",
		})) as AiTestConnectionResult | undefined;

		if (!response || typeof response.ok !== "boolean") {
			return {
				ok: false,
				error: "No response from background AI service worker.",
			};
		}
		return response;
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : "Connection test failed.",
		};
	}
}

export function AiProvidersView({
	settings,
	onSettingsChange,
	onTestConnection,
}: AiProvidersViewProps) {
	const [draftSettings, setDraftSettings] = useState<ExtensionSettings>(settings);
	const [showKey, setShowKey] = useState(false);
	const [testing, setTesting] = useState(false);
	const [testResult, setTestResult] = useState<AiTestConnectionResult | null>(null);
	const [availableModels, setAvailableModels] = useState<Record<string, string[]>>({});
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const [apiKeyError, setApiKeyError] = useState<string | null>(null);

	const apiKeyInputRef = useRef<HTMLInputElement>(null);
	const autoPingTimerRef = useRef<number | null>(null);
	const saveTimerRef = useRef<number | null>(null);
	const pendingSaveSettingsRef = useRef<ExtensionSettings | null>(null);
	const latestSettingsRef = useRef<ExtensionSettings>(settings);
	const testSeqRef = useRef(0);
	const persistSeqRef = useRef(0);

	const activeProvider = draftSettings.aiProvider;
	const activeMeta = PROVIDERS.find((p) => p.id === activeProvider) ?? null;

	const clearAutoPingTimer = useCallback(() => {
		if (autoPingTimerRef.current !== null) {
			window.clearTimeout(autoPingTimerRef.current);
			autoPingTimerRef.current = null;
		}
	}, []);

	const clearSaveTimer = useCallback(() => {
		if (saveTimerRef.current !== null) {
			window.clearTimeout(saveTimerRef.current);
			saveTimerRef.current = null;
		}
	}, []);

	useEffect(() => {
		if (saveTimerRef.current === null && pendingSaveSettingsRef.current === null) {
			setDraftSettings(settings);
			latestSettingsRef.current = settings;
		}
	}, [settings]);

	const persistSettings = useCallback(
		async (next: ExtensionSettings, notice?: string) => {
			const seq = ++persistSeqRef.current;
			try {
				await localStore.setSettings(next);
				if (seq !== persistSeqRef.current) return;
				onSettingsChange(next);
				if (notice) setToast({ message: notice, variant: "success" });
			} catch (err) {
				if (seq !== persistSeqRef.current) return;
				setToast({
					message: err instanceof Error ? err.message : "Failed to save AI provider settings.",
					variant: "danger",
				});
			}
		},
		[onSettingsChange],
	);

	const persistSettingsRef = useRef(persistSettings);
	persistSettingsRef.current = persistSettings;

	const flushPendingSave = useCallback(async () => {
		clearSaveTimer();
		const pending = pendingSaveSettingsRef.current;
		if (!pending) return;
		pendingSaveSettingsRef.current = null;
		await persistSettings(pending);
	}, [clearSaveTimer, persistSettings]);

	const runPingAndFetchModels = useCallback(
		async (
			provider: AiProviderId,
			effectiveSettings: ExtensionSettings,
			options?: { manual?: boolean },
		) => {
			clearAutoPingTimer();
			const seq = ++testSeqRef.current;
			if (provider === "none") {
				setTesting(false);
				setTestResult(null);
				setApiKeyError(null);
				return;
			}
			const meta = PROVIDERS.find((p) => p.id === provider);
			const key = (effectiveSettings.apiKeys[provider] ?? "").trim();
			if (meta?.requiresApiKey && !key) {
				setTesting(false);
				setTestResult(null);
				if (options?.manual) {
					setApiKeyError(`Enter your ${meta.name} API key before testing the connection.`);
					apiKeyInputRef.current?.focus();
				}
				return;
			}

			setApiKeyError(null);
			setTesting(true);
			setTestResult(null);
			try {
				const res = onTestConnection
					? await onTestConnection(provider, effectiveSettings)
					: await sendRuntimeTestConnection(provider, effectiveSettings);
				if (seq !== testSeqRef.current) return;
				setTestResult(res);

				if (res.ok && res.models && res.models.length > 0) {
					setAvailableModels((prev) => ({ ...prev, [provider]: res.models as string[] }));
					const currentLatest = latestSettingsRef.current;
					if (currentLatest.aiProvider !== provider) return;
					const currentModel = currentLatest.models[provider] ?? "";
					if (!currentModel || !res.models.includes(currentModel)) {
						const preferred =
							res.models.find((m) => m === meta?.defaultModel) ??
							res.models.find((m) => /flash|haiku|mini|llama/i.test(m)) ??
							res.models[0];
						if (preferred) {
							const nextWithModel: ExtensionSettings = {
								...currentLatest,
								models: { ...currentLatest.models, [provider]: preferred },
							};
							latestSettingsRef.current = nextWithModel;
							setDraftSettings(nextWithModel);
							clearSaveTimer();
							pendingSaveSettingsRef.current = null;
							await persistSettings(nextWithModel);
						}
					}
				}
			} catch (err) {
				if (seq !== testSeqRef.current) return;
				setTestResult({
					ok: false,
					error: err instanceof Error ? err.message : "Connection test failed.",
				});
			} finally {
				if (seq === testSeqRef.current) {
					setTesting(false);
				}
			}
		},
		[clearAutoPingTimer, clearSaveTimer, onTestConnection, persistSettings],
	);

	const scheduleAutoPing = useCallback(
		(provider: AiProviderId, nextSettings: ExtensionSettings) => {
			clearAutoPingTimer();
			autoPingTimerRef.current = window.setTimeout(() => {
				autoPingTimerRef.current = null;
				void runPingAndFetchModels(provider, nextSettings);
			}, 700);
		},
		[clearAutoPingTimer, runPingAndFetchModels],
	);

	useEffect(() => {
		return () => {
			testSeqRef.current += 1;
			if (autoPingTimerRef.current !== null) {
				window.clearTimeout(autoPingTimerRef.current);
				autoPingTimerRef.current = null;
			}
			if (saveTimerRef.current !== null) {
				window.clearTimeout(saveTimerRef.current);
				saveTimerRef.current = null;
			}
			const pending = pendingSaveSettingsRef.current;
			if (pending) {
				pendingSaveSettingsRef.current = null;
				void persistSettingsRef.current(pending);
			}
		};
	}, []);

	const handleSelectProvider = async (providerId: AiProviderId) => {
		const selectSeq = ++testSeqRef.current;
		clearAutoPingTimer();
		clearSaveTimer();
		pendingSaveSettingsRef.current = null;
		setTesting(false);
		setTestResult(null);
		setApiKeyError(null);
		setShowKey(false);

		const current = latestSettingsRef.current;
		const meta = PROVIDERS.find((p) => p.id === providerId);
		const nextModels = { ...current.models };
		const nextEndpoints = { ...current.endpoints };

		if (meta) {
			if (!nextModels[meta.id]) nextModels[meta.id] = meta.defaultModel;
			if (meta.defaultEndpoint && !nextEndpoints[meta.id]) {
				nextEndpoints[meta.id] = meta.defaultEndpoint;
			}
		}

		const nextSettings: ExtensionSettings = {
			...current,
			aiProvider: providerId,
			models: nextModels,
			endpoints: nextEndpoints,
		};

		latestSettingsRef.current = nextSettings;
		setDraftSettings(nextSettings);

		await persistSettings(
			nextSettings,
			providerId === "none" ? "AI disabled." : `Selected ${meta?.name}.`,
		);

		if (selectSeq !== testSeqRef.current) return;

		if (providerId !== "none") {
			const hasKey = Boolean((nextSettings.apiKeys[providerId] ?? "").trim());
			if (!meta?.requiresApiKey || hasKey) {
				void runPingAndFetchModels(providerId, nextSettings);
			}
		}
	};

	const handleFieldChange = (
		field: "apiKeys" | "endpoints" | "models",
		value: string,
		options?: { immediate?: boolean },
	) => {
		const current = latestSettingsRef.current;
		const provider = current.aiProvider;
		if (provider === "none") return;
		const nextSettings: ExtensionSettings = {
			...current,
			[field]: {
				...current[field],
				[provider]: value,
			},
		};
		latestSettingsRef.current = nextSettings;
		setDraftSettings(nextSettings);

		if (options?.immediate) {
			clearSaveTimer();
			pendingSaveSettingsRef.current = null;
			void persistSettings(nextSettings);
		} else {
			pendingSaveSettingsRef.current = nextSettings;
			clearSaveTimer();
			saveTimerRef.current = window.setTimeout(() => {
				saveTimerRef.current = null;
				const toSave = pendingSaveSettingsRef.current;
				pendingSaveSettingsRef.current = null;
				if (toSave) {
					void persistSettings(toSave);
				}
			}, 300);
		}

		if (field === "apiKeys") {
			setApiKeyError(null);
		}

		if (field === "apiKeys" || field === "endpoints") {
			setTestResult(null);
			scheduleAutoPing(provider, nextSettings);
		}
	};

	const handleManualTest = async () => {
		await flushPendingSave();
		const current = latestSettingsRef.current;
		if (current.aiProvider === "none") return;
		void runPingAndFetchModels(current.aiProvider, current, { manual: true });
	};

	const fetchedModels = activeProvider !== "none" ? (availableModels[activeProvider] ?? []) : [];
	const currentModelValue = activeMeta
		? (draftSettings.models[activeMeta.id] ?? activeMeta.defaultModel)
		: "";
	const showCorsHelper = isOllamaCorsFailure(activeProvider, testResult);

	return (
		<div className="space-y-5">
			<PageHeader
				title="AI Providers"
				subtitle="Connect your own AI provider key or local model to draft open-ended application answers."
			/>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<Card>
				<div className="flex items-start gap-3 text-xs text-ink-secondary">
					<Lock
						className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]"
						aria-hidden="true"
					/>
					<p>
						<strong className="text-ink">Saved privately on this device:</strong> Your personal API
						keys and provider settings are stored only in your browser on this device. PipoApply has
						no backend server and only contacts your selected provider when you click{" "}
						<span className="font-medium text-[var(--color-ai)]">Ask Pipo</span>.
					</p>
				</div>
			</Card>

			<div className="space-y-2">
				<div className="flex items-center justify-between">
					<h2 className="text-sm font-semibold text-ink">Select Provider</h2>
					{activeProvider !== "none" ? (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => void handleSelectProvider("none")}
						>
							Disable AI
						</Button>
					) : null}
				</div>

				<div className="grid gap-3 sm:grid-cols-2">
					{PROVIDERS.map((provider) => {
						const selected = activeProvider === provider.id;
						return (
							<div
								key={provider.id}
								className={`flex flex-col justify-between rounded-[var(--radius-lg)] border p-4 text-left transition-colors ${
									selected
										? "border-[var(--color-ai)] bg-[var(--color-ai-soft)]"
										: "border-border bg-surface hover:border-border-strong"
								}`}
							>
								<button
									type="button"
									onClick={() => void handleSelectProvider(provider.id)}
									aria-pressed={selected}
									className="space-y-1.5 rounded text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
								>
									<div className="flex items-center justify-between gap-2">
										<span className="text-sm font-semibold text-ink">{provider.name}</span>
										{selected ? (
											<span className="text-xs font-medium text-[var(--color-ai)]">Active</span>
										) : null}
									</div>
									<p className="text-xs text-ink-secondary">{provider.description}</p>
								</button>
								<div className="mt-3 flex items-center justify-between text-xs">
									<a
										href={provider.keyUrl}
										target="_blank"
										rel="noreferrer"
										className="inline-flex items-center gap-1 rounded font-medium text-[var(--color-ai)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
									>
										{provider.keyLabel}
										<ExternalLink className="h-3 w-3" aria-hidden="true" />
									</a>
								</div>
							</div>
						);
					})}
				</div>
			</div>

			{activeMeta ? (
				<Card
					header={
						<h2 className="text-sm font-semibold text-ink">{activeMeta.name} Configuration</h2>
					}
				>
					<div className="space-y-4">
						{activeMeta.requiresApiKey || activeMeta.id === "openai-compat" ? (
							<div className="flex items-start gap-2">
								<div className="flex-1">
									<Input
										ref={apiKeyInputRef}
										label={activeMeta.requiresApiKey ? "API Key" : "API Key (Optional)"}
										type={showKey ? "text" : "password"}
										className="font-mono"
										placeholder="Paste your API key — auto-saves & fetches models"
										value={draftSettings.apiKeys[activeMeta.id] ?? ""}
										error={apiKeyError ?? undefined}
										onChange={(e) => handleFieldChange("apiKeys", e.target.value)}
										onBlur={() => void flushPendingSave()}
									/>
								</div>
								<Button
									type="button"
									variant="secondary"
									size="md"
									className="mt-5 shrink-0"
									aria-label={showKey ? "Hide API key" : "Show API key"}
									onClick={() => setShowKey((prev) => !prev)}
								>
									{showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
								</Button>
							</div>
						) : null}

						{activeMeta.supportsEndpoint ? (
							<Input
								label="Base URL"
								className="font-mono"
								placeholder={activeMeta.defaultEndpoint}
								value={draftSettings.endpoints[activeMeta.id] ?? activeMeta.defaultEndpoint ?? ""}
								onChange={(e) => handleFieldChange("endpoints", e.target.value)}
								onBlur={() => void flushPendingSave()}
							/>
						) : null}

						{fetchedModels.length > 0 ? (
							<Select
								label={`Model (${fetchedModels.length} available)`}
								value={currentModelValue}
								options={
									fetchedModels.includes(currentModelValue)
										? fetchedModels.map((m) => ({ value: m, label: m }))
										: [
												{ value: currentModelValue, label: currentModelValue },
												...fetchedModels.map((m) => ({ value: m, label: m })),
											]
								}
								onChange={(e) => handleFieldChange("models", e.target.value, { immediate: true })}
							/>
						) : (
							<Input
								label="Model"
								className="font-mono"
								placeholder={activeMeta.defaultModel}
								value={currentModelValue}
								onChange={(e) => handleFieldChange("models", e.target.value)}
								onBlur={() => void flushPendingSave()}
							/>
						)}

						<div className="flex flex-wrap items-center gap-3">
							<Button
								type="button"
								variant="secondary"
								size="sm"
								disabled={testing}
								leftIcon={<RefreshCw className={`h-3.5 w-3.5 ${testing ? "animate-spin" : ""}`} />}
								onClick={() => void handleManualTest()}
							>
								{testing ? "Checking & Fetching Models..." : "Test & Refresh Models"}
							</Button>

							{testResult ? (
								<output
									className={`inline-flex items-center gap-1.5 text-xs font-medium ${
										testResult.ok ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"
									}`}
								>
									{testResult.ok ? (
										<CircleCheck className="h-4 w-4 shrink-0" />
									) : (
										<CircleX className="h-4 w-4 shrink-0" />
									)}
									<span>{testResult.ok ? testResult.message : testResult.error}</span>
								</output>
							) : null}
						</div>

						{showCorsHelper ? <OllamaCorsHelper /> : null}
					</div>
				</Card>
			) : null}
		</div>
	);
}
