import {
	BookOpen,
	FileText,
	Globe,
	History,
	Layers,
	Radar,
	Settings,
	Sparkles,
	User,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { EmptyState, PrivacyBadge, applyDocumentTheme } from "../../components/common";
import { Badge } from "../../components/ui";
import type {
	CandidateProfile,
	DictionaryStore,
	ExtensionSettings,
	HistoryStore,
} from "../../core/schema";
import { localStore } from "../../core/storage";
import { DictionaryView } from "../../features/dictionary/components/DictionaryView";
import { HistoryView } from "../../features/history/components/HistoryView";
import { AllowedSitesView } from "../../features/permissions/components/AllowedSitesView";
import { ProfileForm } from "../../features/profile/components/ProfileForm";
import { SettingsView } from "../../features/settings/components/SettingsView";
import { ResumeVaultView } from "../../features/vault/components/ResumeVaultView";

type NavSection =
	| "profile"
	| "vault"
	| "dictionary"
	| "history"
	| "permissions"
	| "ai"
	| "queue"
	| "aggregator"
	| "settings";

interface NavItem {
	id: NavSection;
	label: string;
	icon: ReactNode;
	badge?: string;
}

const NAV_ITEMS: NavItem[] = [
	{ id: "profile", label: "Profile", icon: <User className="h-4 w-4" /> },
	{ id: "vault", label: "Resume Vault", icon: <FileText className="h-4 w-4" /> },
	{ id: "dictionary", label: "Dictionary", icon: <BookOpen className="h-4 w-4" /> },
	{ id: "history", label: "History", icon: <History className="h-4 w-4" /> },
	{ id: "permissions", label: "Allowed Sites", icon: <Globe className="h-4 w-4" /> },
	{ id: "ai", label: "AI Providers", icon: <Sparkles className="h-4 w-4" />, badge: "P2" },
	{ id: "queue", label: "Tab Queue", icon: <Layers className="h-4 w-4" />, badge: "P3" },
	{ id: "aggregator", label: "Job Aggregator", icon: <Radar className="h-4 w-4" />, badge: "P4" },
	{ id: "settings", label: "Backup & Settings", icon: <Settings className="h-4 w-4" /> },
];

export function DashboardApp() {
	const [activeSection, setActiveSection] = useState<NavSection>("profile");
	const [profile, setProfile] = useState<CandidateProfile | null>(null);
	const [dictionary, setDictionary] = useState<DictionaryStore | null>(null);
	const [history, setHistory] = useState<HistoryStore | null>(null);
	const [settings, setSettings] = useState<ExtensionSettings | null>(null);

	const loadAll = useCallback(async () => {
		const [p, d, h, s] = await Promise.all([
			localStore.getProfile(),
			localStore.getDictionary(),
			localStore.getHistory(),
			localStore.getSettings(),
		]);
		setProfile(p);
		setDictionary(d);
		setHistory(h);
		setSettings(s);
		applyDocumentTheme(s.theme);
	}, []);

	useEffect(() => {
		void loadAll();
		if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
		const listener = () => {
			void loadAll();
		};
		chrome.storage.onChanged.addListener(listener);
		return () => chrome.storage.onChanged.removeListener(listener);
	}, [loadAll]);

	const renderContent = () => {
		if (!profile || !dictionary || !history || !settings) {
			return <p className="text-sm text-ink-muted">Loading local workspace...</p>;
		}

		switch (activeSection) {
			case "profile":
				return <ProfileForm profile={profile} onSaved={setProfile} />;
			case "vault":
				return <ResumeVaultView profile={profile} onProfileChange={setProfile} />;
			case "dictionary":
				return <DictionaryView dictionary={dictionary} onDictionaryChange={setDictionary} />;
			case "history":
				return <HistoryView history={history} onHistoryChange={setHistory} />;
			case "permissions":
				return <AllowedSitesView />;
			case "settings":
				return (
					<SettingsView
						settings={settings}
						onSettingsChange={setSettings}
						onDataReloaded={loadAll}
					/>
				);
			case "ai":
				return (
					<EmptyState
						icon={<Sparkles className="h-5 w-5" />}
						title="AI Providers — Coming in Phase 2"
						description="Connect Gemini, OpenRouter, OpenAI-compatible, Ollama, or Anthropic for optional resume structuring and inline field drafting."
					/>
				);
			case "queue":
				return (
					<EmptyState
						icon={<Layers className="h-5 w-5" />}
						title="Tab Queue — Coming in Phase 3"
						description="Batch-apply safely across grouped browser tabs with randomized per-domain cooldowns."
					/>
				);
			case "aggregator":
				return (
					<EmptyState
						icon={<Radar className="h-5 w-5" />}
						title="Job Aggregator — Coming in Phase 4"
						description="Discover jobs from public ATS boards, score skill overlap locally, and send matches straight to your Tab Queue."
					/>
				);
		}
	};

	return (
		<div className="flex min-h-screen bg-canvas text-ink">
			<aside className="flex w-[220px] shrink-0 flex-col border-r border-border bg-surface p-3">
				<div className="mb-4 px-2 pt-1 space-y-1.5">
					<div className="text-base font-bold tracking-tight text-brand">PipoApply</div>
					<PrivacyBadge aiProvider={settings?.aiProvider} />
				</div>

				<nav aria-label="Dashboard sections" className="flex-1 space-y-1">
					{NAV_ITEMS.map((item) => {
						const active = activeSection === item.id;
						return (
							<button
								key={item.id}
								type="button"
								onClick={() => setActiveSection(item.id)}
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
								{item.badge ? <Badge variant="neutral">{item.badge}</Badge> : null}
							</button>
						);
					})}
				</nav>
			</aside>

			<main className="flex-1 overflow-y-auto px-6 py-6">
				<div className="mx-auto max-w-[1040px]">{renderContent()}</div>
			</main>
		</div>
	);
}
