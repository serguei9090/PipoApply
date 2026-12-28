import { RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
	type OverlayCorner,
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
	onNavigate?: (section: "discovery") => void;
}

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
	{ value: "system", label: "System Default" },
	{ value: "light", label: "Light Mode" },
	{ value: "dark", label: "Dark Mode" },
];

const OVERLAY_CORNER_OPTIONS: Array<{ value: OverlayCorner; label: string }> = [
	{ value: "bottom-right", label: "Bottom right" },
	{ value: "bottom-left", label: "Bottom left" },
	{ value: "top-left", label: "Top left" },
	{ value: "top-right", label: "Top right" },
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
	onNavigate,
}: SettingsViewProps) {
	const [confirmClear, setConfirmClear] = useState(false);
	const [isClearing, setIsClearing] = useState(false);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const [localQuarantines, setLocalQuarantines] = useState<QuarantineSnapshot[]>([]);
	const [aggregatorReloadKey, setAggregatorReloadKey] = useState(0);

	const latestSettingsRef = useRef<ExtensionSettings>(settings);
	const lastPersistedSettingsRef = useRef<ExtensionSettings>(settings);
	const pendingWritesRef = useRef(0);
	const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
	const onSettingsChangeRef = useRef(onSettingsChange);
	onSettingsChangeRef.current = onSettingsChange;
	const clearingRef = useRef(false);
	const isMountedRef = useRef(true);

	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		if (pendingWritesRef.current === 0) {
			latestSettingsRef.current = settings;
			lastPersistedSettingsRef.current = settings;
		}
	}, [settings]);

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

	const updateSettings = (updater: (prev: ExtensionSettings) => ExtensionSettings) => {
		const prev = latestSettingsRef.current;
		const optimisticNext = updater(prev);
		latestSettingsRef.current = optimisticNext;
		if (optimisticNext.theme !== prev.theme) {
			applyDocumentTheme(optimisticNext.theme);
		}
		onSettingsChangeRef.current(optimisticNext);
		pendingWritesRef.current += 1;

		const queued = writeQueueRef.current.then(async () => {
			const base = lastPersistedSettingsRef.current;
			const nextToPersist = updater(base);
			try {
				await localStore.setSettings(nextToPersist);
				lastPersistedSettingsRef.current = nextToPersist;
				if (pendingWritesRef.current === 1) {
					latestSettingsRef.current = nextToPersist;
					if (nextToPersist.theme !== base.theme) {
						applyDocumentTheme(nextToPersist.theme);
					}
					onSettingsChangeRef.current(nextToPersist);
				}
				if (isMountedRef.current) {
					setToast({ message: "Settings saved.", variant: "success" });
				}
			} catch (err) {
				const fallback = lastPersistedSettingsRef.current;
				if (pendingWritesRef.current === 1) {
					const previousTheme = latestSettingsRef.current.theme;
					latestSettingsRef.current = fallback;
					if (previousTheme !== fallback.theme) {
						applyDocumentTheme(fallback.theme);
					}
					onSettingsChangeRef.current(fallback);
				}
				if (isMountedRef.current) {
					setToast({
						message: err instanceof Error ? err.message : "Failed to save settings.",
						variant: "danger",
					});
				}
			} finally {
				pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
			}
		});

		writeQueueRef.current = queued;
		return queued;
	};

	const handleClearAll = async () => {
		if (clearingRef.current) return;
		clearingRef.current = true;
		setIsClearing(true);
		try {
			await localStore.clear();
			await blobVault.clear();
			if (isMountedRef.current) {
				setAggregatorReloadKey((prev) => prev + 1);
			}
			await onDataReloaded();
			await handleQuarantinesChanged();
			if (isMountedRef.current) {
				setToast({ message: "All local PipoApply data cleared.", variant: "success" });
			}
		} catch (err) {
			if (isMountedRef.current) {
				setToast({
					message: err instanceof Error ? err.message : "Failed to clear local data.",
					variant: "danger",
				});
			}
		} finally {
			clearingRef.current = false;
			if (isMountedRef.current) {
				setIsClearing(false);
				setConfirmClear(false);
			}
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
							onChange={(e) => {
								const theme = e.target.value as ThemeMode;
								void updateSettings((prev) => ({ ...prev, theme }));
							}}
						/>
					</div>
					<Switch
						variant="card"
						label="Auto-log applications on fill"
						description="Automatically record a 'Filled' entry in Application History when filling a page."
						checked={settings.autoLogOnFill}
						onChange={(checked) =>
							void updateSettings((prev) => ({ ...prev, autoLogOnFill: checked }))
						}
					/>
					<Switch
						variant="card"
						label="Show floating assistant badge on application pages"
						description="Display the floating status badge and '+ Save' chips on supported job application forms."
						checked={settings.showOverlay}
						onChange={(checked) =>
							void updateSettings((prev) => ({ ...prev, showOverlay: checked }))
						}
					/>
					<div className="max-w-xs">
						<Select
							label="Floating assistant corner"
							value={settings.overlayCorner ?? "bottom-right"}
							options={OVERLAY_CORNER_OPTIONS}
							onChange={(e) => {
								const overlayCorner = e.target.value as OverlayCorner;
								void updateSettings((prev) => ({ ...prev, overlayCorner }));
							}}
						/>
					</div>
					<Switch
						variant="card"
						label="Auto-save custom answers on submit"
						description="Automatically save newly answered custom questions to your Q&A Dictionary when submitting an application."
						checked={settings.autoSaveAnswers}
						onChange={(checked) =>
							void updateSettings((prev) => ({ ...prev, autoSaveAnswers: checked }))
						}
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
								void updateSettings((prev) => ({
									...prev,
									autofillCategories: { ...DEFAULT_AUTOFILL_CATEGORIES },
								}))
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
									void updateSettings((prev) => ({
										...prev,
										autofillCategories: {
											...(prev.autofillCategories ?? DEFAULT_AUTOFILL_CATEGORIES),
											[item.key]: checked,
										},
									}))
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

			<AggregatorKeysPanel
				reloadTrigger={aggregatorReloadKey}
				onOpenJobDiscovery={onNavigate ? () => onNavigate("discovery") : undefined}
			/>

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
						disabled={isClearing}
						leftIcon={<Trash2 className="h-3.5 w-3.5" />}
						onClick={() => {
							if (!clearingRef.current) {
								setConfirmClear(true);
							}
						}}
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
				busy={isClearing}
				busyLabel="Clearing..."
				onConfirm={handleClearAll}
				onCancel={() => {
					if (!clearingRef.current) {
						setConfirmClear(false);
					}
				}}
			/>
		</div>
	);
}
