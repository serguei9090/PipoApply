import {
	BookOpen,
	Compass,
	FileText,
	Globe,
	History,
	Layers,
	Search,
	Settings,
	Sparkles,
	User,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { applyDocumentTheme } from "../../components/common";
import { Button, Modal } from "../../components/ui";
import { calculateProfileStrength } from "../../core/profile/profileStrength";
import type {
	CandidateProfile,
	DictionaryStore,
	ExtensionSettings,
	HistoryStore,
} from "../../core/schema";
import {
	QUARANTINE_KEY_PREFIX,
	type QuarantineSnapshot,
	STORAGE_KEYS,
	localStore,
} from "../../core/storage";
import { JobDiscoveryView } from "../../features/aggregator/components/JobDiscoveryView";
import { AiProvidersView } from "../../features/ai/components";
import { DictionaryView } from "../../features/dictionary/components/DictionaryView";
import { HistoryView } from "../../features/history/components/HistoryView";
import { OnboardingWizard } from "../../features/onboarding/components/OnboardingWizard";
import { ProfileStrengthCard } from "../../features/onboarding/components/ProfileStrengthCard";
import { AllowedSitesView } from "../../features/permissions/components/AllowedSitesView";
import { ProfileForm, type ProfileFormHandle } from "../../features/profile/components/ProfileForm";
import { TabQueueView } from "../../features/queue/components";
import { QuarantineBanner } from "../../features/settings/components/QuarantineRecovery";
import { SettingsView } from "../../features/settings/components/SettingsView";
import { ResumeVaultView } from "../../features/vault/components/ResumeVaultView";

type NavSection =
	| "onboarding"
	| "profile"
	| "vault"
	| "dictionary"
	| "history"
	| "permissions"
	| "ai"
	| "discovery"
	| "queue"
	| "settings";

interface NavItem {
	id: NavSection;
	label: string;
	icon: ReactNode;
}

const NAV_ITEMS: NavItem[] = [
	{ id: "onboarding", label: "Setup Wizard", icon: <Compass className="h-4 w-4" /> },
	{ id: "profile", label: "Profile", icon: <User className="h-4 w-4" /> },
	{ id: "vault", label: "Resume Vault", icon: <FileText className="h-4 w-4" /> },
	{ id: "dictionary", label: "Dictionary", icon: <BookOpen className="h-4 w-4" /> },
	{ id: "history", label: "History", icon: <History className="h-4 w-4" /> },
	{ id: "permissions", label: "Allowed Sites", icon: <Globe className="h-4 w-4" /> },
	{ id: "ai", label: "AI Providers", icon: <Sparkles className="h-4 w-4" /> },
	{ id: "discovery", label: "Job Discovery", icon: <Search className="h-4 w-4" /> },
	{ id: "queue", label: "Tab Queue", icon: <Layers className="h-4 w-4" /> },
	{ id: "settings", label: "Backup & Settings", icon: <Settings className="h-4 w-4" /> },
];

function getInitialSectionFromHash(): NavSection {
	if (typeof window === "undefined") return "profile";
	const hash = window.location.hash.replace(/^#/, "").trim() as NavSection;
	return NAV_ITEMS.some((item) => item.id === hash) ? hash : "profile";
}

export function DashboardApp() {
	const [activeSection, setActiveSection] = useState<NavSection>(getInitialSectionFromHash);
	const [profile, setProfile] = useState<CandidateProfile | null>(null);
	const [dictionary, setDictionary] = useState<DictionaryStore | null>(null);
	const [history, setHistory] = useState<HistoryStore | null>(null);
	const [settings, setSettings] = useState<ExtensionSettings | null>(null);
	const [quarantines, setQuarantines] = useState<QuarantineSnapshot[]>([]);
	const [isProfileDirty, setIsProfileDirty] = useState(false);
	const [pendingSection, setPendingSection] = useState<NavSection | null>(null);
	const [savingBeforeNav, setSavingBeforeNav] = useState(false);

	const profileFormRef = useRef<ProfileFormHandle>(null);
	const settingsReloadSeqRef = useRef(0);

	const loadQuarantines = useCallback(async () => {
		const list = await localStore.listQuarantines();
		setQuarantines(list);
	}, []);

	const loadAll = useCallback(async () => {
		const settingsSeq = ++settingsReloadSeqRef.current;
		const [p, d, h, s] = await Promise.all([
			localStore.getProfile(),
			localStore.getDictionary(),
			localStore.getHistory(),
			localStore.getSettings(),
		]);
		const q = await localStore.listQuarantines();
		setProfile(p);
		setDictionary(d);
		setHistory(h);
		if (settingsSeq === settingsReloadSeqRef.current) {
			setSettings(s);
			applyDocumentTheme(s.theme);
		}
		setQuarantines(q);
	}, []);

	useEffect(() => {
		void loadAll();
		if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
		const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
			if (areaName !== "local") return;
			if (STORAGE_KEYS.profile in changes) {
				void localStore.getProfile().then(setProfile);
			}
			if (STORAGE_KEYS.dictionary in changes) {
				void localStore.getDictionary().then(setDictionary);
			}
			if (STORAGE_KEYS.history in changes) {
				void localStore.getHistory().then(setHistory);
			}
			if (STORAGE_KEYS.settings in changes) {
				const seq = ++settingsReloadSeqRef.current;
				void localStore.getSettings().then((s) => {
					if (seq !== settingsReloadSeqRef.current) return;
					setSettings(s);
					applyDocumentTheme(s.theme);
				});
			}
			if (Object.keys(changes).some((key) => key.startsWith(QUARANTINE_KEY_PREFIX))) {
				void loadQuarantines();
			}
		};
		chrome.storage.onChanged.addListener(listener);
		return () => {
			settingsReloadSeqRef.current += 1;
			chrome.storage.onChanged.removeListener(listener);
		};
	}, [loadAll, loadQuarantines]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onHashChange = () => {
			setActiveSection(getInitialSectionFromHash());
		};
		window.addEventListener("hashchange", onHashChange);
		return () => window.removeEventListener("hashchange", onHashChange);
	}, []);

	const handleSelectSection = (nextSection: NavSection) => {
		if (nextSection === activeSection) return;
		if (activeSection === "profile" && isProfileDirty) {
			setPendingSection(nextSection);
			return;
		}
		setActiveSection(nextSection);
	};

	const handleStayOnProfile = () => {
		if (savingBeforeNav) return;
		setPendingSection(null);
	};

	const handleDiscardAndSwitch = () => {
		if (savingBeforeNav || !pendingSection) return;
		const target = pendingSection;
		setPendingSection(null);
		setIsProfileDirty(false);
		setActiveSection(target);
	};

	const handleSaveAndSwitch = async () => {
		if (savingBeforeNav || !pendingSection) return;
		const target = pendingSection;
		setSavingBeforeNav(true);
		try {
			const saved = (await profileFormRef.current?.save()) ?? false;
			if (saved) {
				setPendingSection(null);
				setIsProfileDirty(false);
				setActiveSection(target);
			} else {
				setPendingSection(null);
			}
		} finally {
			setSavingBeforeNav(false);
		}
	};

	const renderContent = () => {
		if (!profile || !dictionary || !history || !settings) {
			return <p className="text-sm text-ink-muted">Loading local workspace...</p>;
		}

		const profileStrength = calculateProfileStrength(profile);

		switch (activeSection) {
			case "onboarding":
				return (
					<OnboardingWizard
						profile={profile}
						settings={settings}
						onProfileChange={setProfile}
						onComplete={(updated, target = "profile") => {
							setProfile(updated);
							setActiveSection(target);
							if (typeof window !== "undefined") {
								window.location.hash = `#${target}`;
							}
						}}
					/>
				);
			case "profile":
				return (
					<div className="space-y-5">
						{profileStrength.score < 100 ? (
							<ProfileStrengthCard
								profile={profile}
								strengthOverride={profileStrength}
								onNavigate={(section, sectionId) => {
									if (section === "profile" && sectionId) {
										profileFormRef.current?.focusSection(sectionId);
										return;
									}
									handleSelectSection(section);
								}}
							/>
						) : null}
						<ProfileForm
							ref={profileFormRef}
							profile={profile}
							onSaved={setProfile}
							onDirtyChange={setIsProfileDirty}
							onImportResume={() => handleSelectSection("vault")}
						/>
					</div>
				);
			case "vault":
				return (
					<ResumeVaultView profile={profile} settings={settings} onProfileChange={setProfile} />
				);
			case "dictionary":
				return <DictionaryView dictionary={dictionary} onDictionaryChange={setDictionary} />;
			case "history":
				return (
					<HistoryView history={history} variants={profile.variants} onHistoryChange={setHistory} />
				);
			case "permissions":
				return <AllowedSitesView />;
			case "settings":
				return (
					<SettingsView
						settings={settings}
						onSettingsChange={setSettings}
						onDataReloaded={loadAll}
						quarantines={quarantines}
						onQuarantinesChanged={loadQuarantines}
					/>
				);
			case "ai":
				return <AiProvidersView settings={settings} onSettingsChange={setSettings} />;
			case "discovery":
				return <JobDiscoveryView />;
			case "queue":
				return <TabQueueView />;
		}
	};

	return (
		<div className="flex min-h-screen bg-canvas text-ink">
			<aside className="flex w-[220px] shrink-0 flex-col border-r border-border bg-surface p-3">
				<div className="mb-4 px-2 pt-1">
					<div className="text-base font-bold tracking-tight text-brand">PipoApply</div>
				</div>

				<nav aria-label="Dashboard sections" className="flex-1 space-y-1">
					{NAV_ITEMS.map((item) => {
						const active = activeSection === item.id;
						return (
							<button
								key={item.id}
								type="button"
								aria-current={active ? "page" : undefined}
								onClick={() => handleSelectSection(item.id)}
								className={`flex w-full items-center justify-between rounded-[var(--radius-md)] px-2.5 py-2 text-sm font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)] ${
									active
										? "bg-brand-soft text-brand"
										: "text-ink-secondary hover:bg-subtle hover:text-ink"
								}`}
							>
								<span className="flex items-center gap-2.5 truncate">
									{item.icon}
									<span className="truncate">{item.label}</span>
								</span>
							</button>
						);
					})}
				</nav>
			</aside>

			<main className="flex-1 overflow-y-auto px-6 py-6">
				<div
					className={`mx-auto ${activeSection === "history" ? "max-w-[1200px]" : "max-w-[1040px]"}`}
				>
					{activeSection !== "settings" ? (
						<QuarantineBanner
							quarantines={quarantines}
							onQuarantinesChanged={loadQuarantines}
							onOpenSettings={() => handleSelectSection("settings")}
						/>
					) : null}
					{renderContent()}
				</div>
			</main>

			<Modal
				open={pendingSection !== null}
				title="Unsaved profile changes"
				onClose={handleStayOnProfile}
				footer={
					<>
						<Button
							variant="ghost"
							size="sm"
							disabled={savingBeforeNav}
							onClick={handleStayOnProfile}
						>
							Stay on Profile
						</Button>
						<Button
							variant="danger"
							size="sm"
							disabled={savingBeforeNav}
							onClick={handleDiscardAndSwitch}
						>
							Discard & Switch
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={savingBeforeNav}
							onClick={() => {
								void handleSaveAndSwitch();
							}}
						>
							{savingBeforeNav ? "Saving..." : "Save & Switch"}
						</Button>
					</>
				}
			>
				<p>
					You have unsaved changes to your candidate profile. Save them before switching sections,
					or discard them to continue.
				</p>
			</Modal>
		</div>
	);
}
