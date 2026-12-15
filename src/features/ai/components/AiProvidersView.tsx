import { CheckCircle2, ExternalLink, Eye, EyeOff, Lock, Sparkles, XCircle } from "lucide-react";
import { useState } from "react";
import { PageHeader, PrivacyBadge } from "../../../components/common";
import { Badge, Button, Card, Input, Toast } from "../../../components/ui";
import type { AiProviderId, ExtensionSettings } from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { OllamaCorsHelper } from "./OllamaCorsHelper";

export interface AiTestConnectionResult {
	ok: boolean;
	message?: string;
	error?: string;
	code?: string;
	status?: number;
}

export interface AiProvidersViewProps {
	settings: ExtensionSettings;
	onSettingsChange: (next: ExtensionSettings) => void;
	onTestConnection?: (
		provider: AiProviderId,
		settings: ExtensionSettings,
	) => Promise<AiTestConnectionResult>;
}

interface ProviderMeta {
	id: Exclude<AiProviderId, "none">;
	name: string;
	badge: string;
	description: string;
	keyUrl: string;
	keyLabel: string;
	defaultModel: string;
	defaultEndpoint?: string;
	requiresApiKey: boolean;
	supportsEndpoint: boolean;
}

const PROVIDERS: ProviderMeta[] = [
	{
		id: "gemini",
		name: "Gemini Free Tier",
		badge: "Free Tier",
		description: "Google AI Studio API with generous free daily quota.",
		keyUrl: "https://aistudio.google.com/apikey",
		keyLabel: "Get Gemini API Key",
		defaultModel: "gemini-2.0-flash",
		requiresApiKey: true,
		supportsEndpoint: false,
	},
	{
		id: "openrouter",
		name: "OpenRouter",
		badge: "Multi-Model",
		description: "Single API key for Gemini, Claude, Llama, and free community models.",
		keyUrl: "https://openrouter.ai/keys",
		keyLabel: "Get OpenRouter Key",
		defaultModel: "google/gemini-2.0-flash-001",
		requiresApiKey: true,
		supportsEndpoint: false,
	},
	{
		id: "openai-compat",
		name: "OpenAI-Compatible / LM Studio",
		badge: "Custom",
		description: "OpenAI API, LM Studio, vLLM, or any OpenAI-compatible endpoint.",
		keyUrl: "https://platform.openai.com/api-keys",
		keyLabel: "OpenAI API Keys",
		defaultModel: "gpt-4o-mini",
		defaultEndpoint: "http://localhost:1234/v1",
		requiresApiKey: false,
		supportsEndpoint: true,
	},
	{
		id: "ollama",
		name: "Local Ollama",
		badge: "100% Local",
		description: "Run open-weight models locally on your machine with zero cloud calls.",
		keyUrl: "https://ollama.com/download",
		keyLabel: "Install Ollama",
		defaultModel: "llama3.2",
		defaultEndpoint: "http://localhost:11434",
		requiresApiKey: false,
		supportsEndpoint: true,
	},
	{
		id: "anthropic",
		name: "Anthropic",
		badge: "Claude",
		description: "Direct Claude API access for concise, high-quality application drafts.",
		keyUrl: "https://console.anthropic.com/settings/keys",
		keyLabel: "Get Anthropic Key",
		defaultModel: "claude-3-5-haiku-latest",
		requiresApiKey: true,
		supportsEndpoint: false,
	},
];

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
	const [showKey, setShowKey] = useState(false);
	const [testing, setTesting] = useState(false);
	const [testResult, setTestResult] = useState<AiTestConnectionResult | null>(null);
	const [toast, setToast] = useState<string | null>(null);

	const activeProvider = settings.aiProvider;
	const activeMeta = PROVIDERS.find((p) => p.id === activeProvider) ?? null;

	const persistSettings = async (next: ExtensionSettings, notice?: string) => {
		await localStore.setSettings(next);
		onSettingsChange(next);
		if (notice) setToast(notice);
	};

	const handleSelectProvider = async (providerId: AiProviderId) => {
		setTestResult(null);
		setShowKey(false);
		const meta = PROVIDERS.find((p) => p.id === providerId);
		const nextModels = { ...settings.models };
		const nextEndpoints = { ...settings.endpoints };

		if (meta) {
			if (!nextModels[meta.id]) nextModels[meta.id] = meta.defaultModel;
			if (meta.defaultEndpoint && !nextEndpoints[meta.id]) {
				nextEndpoints[meta.id] = meta.defaultEndpoint;
			}
		}

		await persistSettings(
			{
				...settings,
				aiProvider: providerId,
				models: nextModels,
				endpoints: nextEndpoints,
			},
			providerId === "none" ? "AI disabled (100% local mode)." : `Selected ${meta?.name}.`,
		);
	};

	const handleFieldChange = async (field: "apiKeys" | "endpoints" | "models", value: string) => {
		if (activeProvider === "none") return;
		setTestResult(null);
		await persistSettings({
			...settings,
			[field]: {
				...settings[field],
				[activeProvider]: value,
			},
		});
	};

	const handleTest = async () => {
		if (activeProvider === "none") return;
		setTesting(true);
		setTestResult(null);
		try {
			const res = onTestConnection
				? await onTestConnection(activeProvider, settings)
				: await sendRuntimeTestConnection(activeProvider, settings);
			setTestResult(res);
		} catch (err) {
			setTestResult({
				ok: false,
				error: err instanceof Error ? err.message : "Connection test failed.",
			});
		} finally {
			setTesting(false);
		}
	};

	const showCorsHelper = isOllamaCorsFailure(activeProvider, testResult);

	return (
		<div className="space-y-5">
			<PageHeader
				title="AI Providers"
				subtitle="Optional BYOK or local LLM configuration for open-ended application questions."
				actions={<PrivacyBadge aiProvider={activeProvider} />}
			/>

			{toast ? <Toast message={toast} variant="success" onDismiss={() => setToast(null)} /> : null}

			<Card>
				<div className="flex items-start gap-3 text-xs text-ink-secondary">
					<Lock
						className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]"
						aria-hidden="true"
					/>
					<p>
						<strong className="text-ink">Local-only key storage:</strong> Your API keys and
						endpoints are saved strictly in <code className="font-mono">chrome.storage.local</code>{" "}
						on this device. PipoApply has no backend server and only calls your selected provider
						when you explicitly click{" "}
						<span className="font-medium text-[var(--color-ai)]">Ask AI</span>.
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
							Disable AI (100% Local)
						</Button>
					) : null}
				</div>

				<div className="grid gap-3 sm:grid-cols-2">
					{PROVIDERS.map((provider) => {
						const selected = activeProvider === provider.id;
						return (
							<button
								key={provider.id}
								type="button"
								onClick={() => void handleSelectProvider(provider.id)}
								className={`flex flex-col justify-between rounded-[var(--radius-lg)] border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${
									selected
										? "border-[var(--color-ai)] bg-[var(--color-ai-soft)]"
										: "border-border bg-surface hover:border-border-strong"
								}`}
								aria-pressed={selected}
							>
								<div className="space-y-1.5">
									<div className="flex items-center justify-between gap-2">
										<span className="text-sm font-semibold text-ink">{provider.name}</span>
										<Badge variant={selected ? "ai" : "neutral"}>{provider.badge}</Badge>
									</div>
									<p className="text-xs text-ink-secondary">{provider.description}</p>
								</div>
								<div className="mt-3 flex items-center justify-between text-xs">
									<a
										href={provider.keyUrl}
										target="_blank"
										rel="noreferrer"
										onClick={(e) => e.stopPropagation()}
										className="inline-flex items-center gap-1 font-medium text-[var(--color-ai)] hover:underline"
									>
										{provider.keyLabel}
										<ExternalLink className="h-3 w-3" aria-hidden="true" />
									</a>
									{selected ? (
										<span className="font-medium text-[var(--color-ai)]">Active</span>
									) : null}
								</div>
							</button>
						);
					})}
				</div>
			</div>

			{activeMeta ? (
				<Card
					header={
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-sm font-semibold text-ink">{activeMeta.name} Configuration</h2>
							<Badge variant="ai">{activeMeta.id}</Badge>
						</div>
					}
				>
					<div className="space-y-4">
						{activeMeta.requiresApiKey || activeMeta.id === "openai-compat" ? (
							<div className="flex items-end gap-2">
								<div className="flex-1">
									<Input
										label={activeMeta.requiresApiKey ? "API Key" : "API Key (Optional)"}
										type={showKey ? "text" : "password"}
										className="font-mono"
										placeholder="Paste your API key"
										value={settings.apiKeys[activeMeta.id] ?? ""}
										onChange={(e) => void handleFieldChange("apiKeys", e.target.value)}
									/>
								</div>
								<Button
									type="button"
									variant="secondary"
									size="md"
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
								value={settings.endpoints[activeMeta.id] ?? activeMeta.defaultEndpoint ?? ""}
								onChange={(e) => void handleFieldChange("endpoints", e.target.value)}
							/>
						) : null}

						<Input
							label="Model"
							className="font-mono"
							placeholder={activeMeta.defaultModel}
							value={settings.models[activeMeta.id] ?? activeMeta.defaultModel}
							onChange={(e) => void handleFieldChange("models", e.target.value)}
						/>

						<div className="flex flex-wrap items-center gap-3 pt-1">
							<Button
								type="button"
								variant="ai"
								size="md"
								disabled={testing}
								leftIcon={<Sparkles className="h-4 w-4" />}
								onClick={() => void handleTest()}
							>
								{testing ? "Testing..." : "Test Connection"}
							</Button>
							<span className="text-xs text-ink-muted">Changes are saved automatically.</span>
						</div>

						{testResult ? (
							<div
								role={testResult.ok ? "status" : "alert"}
								aria-live="polite"
								className={`flex items-start gap-2 rounded-[var(--radius-md)] border px-3 py-2 text-xs ${
									testResult.ok
										? "border-[var(--color-success-border)] bg-[var(--color-success-soft)] text-[var(--color-success)]"
										: "border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] text-[var(--color-danger)]"
								}`}
							>
								{testResult.ok ? (
									<CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
								) : (
									<XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
								)}
								<span>
									{testResult.ok
										? (testResult.message ?? "Connection succeeded.")
										: (testResult.error ?? testResult.message ?? "Connection failed.")}
								</span>
							</div>
						) : null}
					</div>
				</Card>
			) : null}

			{showCorsHelper ? <OllamaCorsHelper errorDetail={testResult?.error} /> : null}
		</div>
	);
}
