import { RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog, PageHeader, applyDocumentTheme } from "../../../components/common";
import {
	Badge,
	Button,
	Card,
	Select,
	Switch,
	Toast,
	type ToastVariant,
} from "../../../components/ui";
import { BUILTIN_ATS_PORTALS } from "../../../core/permissions/originRegistry";
import {
	type AutofillCategoryKey,
	DEFAULT_AUTOFILL_CATEGORIES,
	type ExtensionSettings,
	type ThemeMode,
} from "../../../core/schema";
import { type QuarantineSnapshot, blobVault, localStore } from "../../../core/storage";
import { AggregatorKeysPanel } from "./AggregatorKeysPanel";
import { JsonBackupPanel } from "./JsonBackupPanel";
import { QuarantineRecoverySection } from "./QuarantineRecovery";

export interface SettingsViewProps {
	settings: ExtensionSettings;
	onSettingsChange: (next: ExtensionSettings) => void;
	onDataReloaded: () => Promise<void>;
	quarantines?: QuarantineSnapshot[];
	onQuarantinesChanged?: () => Promise<void>;
}

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
	{ value: "system", label: "System Default" },
	{ value: "light", label: "Light Mode" },
	{ value: "dark", label: "Dark Mode" },
];

const AUTOFILL_CATEGORY_ITEMS: ReadonlyArray<{
	key: AutofillCategoryKey;
	label: string;
	description: string;
}> = [
	{
		key: "contactPersonal",
		label: "Contact & Personal",
		description: "Name, email, phone, address, and portfolio links from your Master Profile.",
	},
	{
		key: "experienceEducation",
		label: "Work Experience & Education",
		description: "Job history, education, skills, and Workday experience/education repeaters.",
	},
	{
		key: "documents",
		label: "Resume & Cover Letter",
		description: "Attach active resume and paired cover letter files from your Vault.",
	},
	{
		key: "workAuthEeo",
		label: "Work Authorization & EEO",
		description:
			"Work eligibility, sponsorship, application preferences, and voluntary EEO demographics.",
	},
	{
		key: "customQa",
		label: "Custom Q&A Dictionary",
		description: "Fill matching custom application questions from your saved Q&A Dictionary.",
	},
];

export function SettingsView({
	settings,
	onSettingsChange,
	onDataReloaded,
	quarantines: controlledQuarantines,
	onQuarantinesChanged,
}: SettingsViewProps) {
	const [confirmClear, setConfirmClear] = useState(false);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const [localQuarantines, setLocalQuarantines] = useState<QuarantineSnapshot[]>([]);
	const [aggregatorReloadKey, setAggregatorReloadKey] = useState(0);

	const refreshLocalQuarantines = useCallback(async () => {
		try {
			const list = await localStore.listQuarantines();
			setLocalQuarantines(list);
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to load quarantined snapshots.",
				variant: "danger",
			});
		}
	}, []);

	useEffect(() => {
		if (controlledQuarantines !== undefined) return;
		void refreshLocalQuarantines();
	}, [controlledQuarantines, refreshLocalQuarantines]);

	const activeQuarantines = controlledQuarantines ?? localQuarantines;
	const handleQuarantinesChanged = onQuarantinesChanged ?? refreshLocalQuarantines;
	const autofillCategories = settings.autofillCategories ?? DEFAULT_AUTOFILL_CATEGORIES;
	const allCategoriesEnabled = AUTOFILL_CATEGORY_ITEMS.every(
		(item) => autofillCategories[item.key],
	);

	const updateSettings = async (patch: Partial<ExtensionSettings>) => {
		const next: ExtensionSettings = { ...settings, ...patch };
		try {
			await localStore.setSettings(next);
			if (patch.theme) {
				applyDocumentTheme(patch.theme);
			}
			onSettingsChange(next);
			setToast({ message: "Settings saved.", variant: "success" });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to save settings.",
				variant: "danger",
			});
		}
	};

	const handleClearAll = async () => {
		try {
			await localStore.clear();
			await blobVault.clear();
			setConfirmClear(false);
			setAggregatorReloadKey((prev) => prev + 1);
			await onDataReloaded();
			await handleQuarantinesChanged();
			setToast({ message: "All local PipoApply data cleared.", variant: "success" });
		} catch (err) {
			setConfirmClear(false);
			setToast({
				message: err instanceof Error ? err.message : "Failed to clear local data.",
				variant: "danger",
			});
		}
	};

	const handleBackupImported = async () => {
		setAggregatorReloadKey((prev) => prev + 1);
		await onDataReloaded();
	};

	return (
		<div className="space-y-5">
			<PageHeader
				title="Backup & Settings"
				subtitle="Appearance, autofill behavior, JSON backup, and local data controls."
			/>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<QuarantineRecoverySection
				quarantines={activeQuarantines}
				onQuarantinesChanged={handleQuarantinesChanged}
				onStatusMessage={(message) => setToast({ message, variant: "success" })}
			/>

			<Card header={<h2 className="text-sm font-semibold text-ink">Appearance & Behavior</h2>}>
				<div className="space-y-4">
					<div className="max-w-xs">
						<Select
							label="Theme"
							value={settings.theme}
							options={THEME_OPTIONS}
							onChange={(e) => void updateSettings({ theme: e.target.value as ThemeMode })}
						/>
					</div>
					<Switch
						variant="card"
						label="Auto-log applications on fill"
						description="Automatically record a 'Filled' entry in Application History when filling a page."
						checked={settings.autoLogOnFill}
						onChange={(checked) => void updateSettings({ autoLogOnFill: checked })}
					/>
					<Switch
						variant="card"
						label="Show floating assistant badge on application pages"
						description="Display the floating status badge and '+ Save' chips on supported job application forms."
						checked={settings.showOverlay}
						onChange={(checked) => void updateSettings({ showOverlay: checked })}
					/>
					<Switch
						variant="card"
						label="Auto-save custom answers on submit"
						description="Automatically save newly answered custom questions to your Q&A Dictionary when submitting an application."
						checked={settings.autoSaveAnswers}
						onChange={(checked) => void updateSettings({ autoSaveAnswers: checked })}
					/>
				</div>
			</Card>

			<Card
				header={
					<div className="flex items-center justify-between gap-2">
						<h2 className="text-sm font-semibold text-ink">Autofill Categories</h2>
						<Button
							variant="ghost"
							size="xs"
							disabled={allCategoriesEnabled}
							leftIcon={<RotateCcw className="h-3 w-3" />}
							onClick={() =>
								void updateSettings({
									autofillCategories: { ...DEFAULT_AUTOFILL_CATEGORIES },
								})
							}
						>
							Reset defaults
						</Button>
					</div>
				}
			>
				<div className="space-y-3">
					<p className="text-xs text-ink-muted">
						Choose which categories PipoApply fills by default. Turning a category off skips those
						fields without removing data from your Master Profile, Vault, or Q&amp;A Dictionary.
					</p>
					<div className="space-y-2.5">
						{AUTOFILL_CATEGORY_ITEMS.map((item) => (
							<Switch
								key={item.key}
								variant="card"
								label={item.label}
								description={item.description}
								checked={autofillCategories[item.key]}
								onChange={(checked) =>
									void updateSettings({
										autofillCategories: {
											...autofillCategories,
											[item.key]: checked,
										},
									})
								}
							/>
						))}
					</div>
				</div>
			</Card>

			<JsonBackupPanel onImported={handleBackupImported} />

			<Card
				header={
					<h2 className="text-sm font-semibold text-ink">Supported Platforms &amp; Disclaimer</h2>
				}
			>
				<div className="space-y-3 text-xs text-ink-secondary">
					<div>
						<p className="font-medium text-ink">
							Built-in Job Boards ({BUILTIN_ATS_PORTALS.length})
						</p>
						<p className="mt-0.5">
							PipoApply includes built-in autofill support for all {BUILTIN_ATS_PORTALS.length} job
							boards below, plus opt-in autofill for custom career sites.
						</p>
						<div className="mt-2 flex flex-wrap gap-1.5">
							{BUILTIN_ATS_PORTALS.map((portal) => (
								<Badge key={portal.platform} variant="neutral">
									{portal.label}
								</Badge>
							))}
						</div>
					</div>
					<div className="border-t border-border pt-2.5">
						<p className="font-medium text-ink">Human-in-the-Loop Responsibility</p>
						<p className="mt-0.5">
							PipoApply never auto-submits applications or bypasses CAPTCHAs. You are responsible
							for reviewing all autofilled answers, AI-drafted responses, attached files, and
							consent checkboxes (such as &ldquo;I agree&rdquo; or terms acknowledgments) before
							submitting any application. Provided &ldquo;as is&rdquo; under the MIT License.
						</p>
					</div>
				</div>
			</Card>

			<AggregatorKeysPanel reloadTrigger={aggregatorReloadKey} />

			<Card
				header={<h2 className="text-sm font-semibold text-[var(--color-danger)]">Danger Zone</h2>}
			>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="max-w-2xl">
						<p className="text-sm font-medium text-ink">Clear All Local Data</p>
						<p className="text-xs text-ink-muted">
							Permanently deletes your profile, resume files, dictionary, history, settings, AI and
							Job Discovery API keys, watchlists, saved searches, and queue state. JSON backups do
							not include API keys.
						</p>
					</div>
					<Button
						variant="danger"
						size="sm"
						leftIcon={<Trash2 className="h-3.5 w-3.5" />}
						onClick={() => setConfirmClear(true)}
					>
						Clear All Data
					</Button>
				</div>
			</Card>

			<ConfirmDialog
				open={confirmClear}
				title="Clear All Local Data"
				message="This will permanently erase your profile, resume files, Q&A dictionary, application history, settings, AI and Job Discovery API keys, watchlists, saved searches, cached jobs, and tab queue state. Export a JSON backup first if you want to keep a copy—note that JSON backups do not include API keys."
				confirmLabel="Yes, Clear Everything"
				onConfirm={handleClearAll}
				onCancel={() => setConfirmClear(false)}
			/>
		</div>
	);
}
