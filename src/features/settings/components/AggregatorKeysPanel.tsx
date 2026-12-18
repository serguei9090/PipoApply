import { useCallback, useEffect, useState } from "react";
import { Button, Card, Input, Switch, Toast } from "../../../components/ui";
import { type AggregatorConfig, DEFAULT_AGGREGATOR_CONFIG } from "../../../core/schema";
import { localStore } from "../../../core/storage";

const ADZUNA_ORIGIN = "https://api.adzuna.com/*";
const JSEARCH_ORIGIN = "https://jsearch.p.rapidapi.com/*";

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
	const [toast, setToast] = useState<{ message: string; variant: "success" | "warning" } | null>(
		null,
	);

	const load = useCallback(async () => {
		setConfig(await localStore.getAggregatorConfig());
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
		}
		const next: AggregatorConfig = {
			...config,
			apiKeys: { ...config.apiKeys, adzunaEnabled: enabled },
		};
		setConfig(next);
		await localStore.setAggregatorConfig(next);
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
		}
		const next: AggregatorConfig = {
			...config,
			apiKeys: { ...config.apiKeys, jsearchEnabled: enabled },
		};
		setConfig(next);
		await localStore.setAggregatorConfig(next);
	};

	const handleSaveKeys = async () => {
		await localStore.setAggregatorConfig(config);
		setToast({
			message: "Job Discovery API keys saved locally (never included in JSON backups).",
			variant: "success",
		});
	};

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
					<Switch
						label="Enable Adzuna API"
						checked={config.apiKeys.adzunaEnabled}
						onChange={(checked) => void handleToggleAdzuna(checked)}
					/>
					{config.apiKeys.adzunaEnabled ? (
						<div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-3">
							<Input
								label="Adzuna App ID"
								value={config.apiKeys.adzunaAppId}
								onChange={(e) =>
									setConfig({
										...config,
										apiKeys: { ...config.apiKeys, adzunaAppId: e.target.value },
									})
								}
							/>
							<Input
								label="Adzuna App Key"
								type="password"
								value={config.apiKeys.adzunaAppKey}
								onChange={(e) =>
									setConfig({
										...config,
										apiKeys: { ...config.apiKeys, adzunaAppKey: e.target.value },
									})
								}
							/>
							<Input
								label="Country Code"
								placeholder="us"
								value={config.apiKeys.adzunaCountry}
								onChange={(e) =>
									setConfig({
										...config,
										apiKeys: { ...config.apiKeys, adzunaCountry: e.target.value },
									})
								}
							/>
						</div>
					) : null}
				</div>

				<div className="space-y-2 rounded-[var(--radius-md)] border border-border p-3">
					<Switch
						label="Enable JSearch (RapidAPI)"
						checked={config.apiKeys.jsearchEnabled}
						onChange={(checked) => void handleToggleJSearch(checked)}
					/>
					{config.apiKeys.jsearchEnabled ? (
						<div className="pt-2">
							<Input
								label="RapidAPI Key"
								type="password"
								value={config.apiKeys.jsearchApiKey}
								onChange={(e) =>
									setConfig({
										...config,
										apiKeys: { ...config.apiKeys, jsearchApiKey: e.target.value },
									})
								}
							/>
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
