import {
	BookOpen,
	ChevronDown,
	Compass,
	FileText,
	Globe,
	History,
	Layers,
	RotateCcw,
	Search,
	Settings,
	Sparkles,
	TriangleAlert,
	User,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { applyDocumentTheme, subscribeToSystemTheme } from "../../components/common";
import { Button, Modal, useTransitionFocus } from "../../components/ui";
import {
	type DashboardNavSection,
	type ProfileFocusSectionId,
	parseDashboardHash,
	sanitizeProfileFocusSectionId,
} from "../../core/navigation";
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
import { JobDiscoverySkeleton } from "../../features/aggregator/components/JobDiscoverySkeleton";
import { JobDiscoveryView } from "../../features/aggregator/components/JobDiscoveryView";
import { AiProvidersView } from "../../features/ai/components";
import { DictionaryView } from "../../features/dictionary/components/DictionaryView";
import { HistoryView, type HistoryViewHandle } from "../../features/history/components/HistoryView";
import { OnboardingWizard } from "../../features/onboarding/components/OnboardingWizard";
import { ProfileStrengthCard } from "../../features/onboarding/components/ProfileStrengthCard";
import { AllowedSitesView } from "../../features/permissions/components/AllowedSitesView";
import { ProfileForm, type ProfileFormHandle } from "../../features/profile/components/ProfileForm";
import { TabQueueView } from "../../features/queue/components";
import { QuarantineBanner } from "../../features/settings/components/QuarantineRecovery";
import { SettingsView } from "../../features/settings/components/SettingsView";
import { ResumeVaultView } from "../../features/vault/components/ResumeVaultView";
import { useDashboardTriageStore } from "./dashboardTriageStore";

type NavSection = DashboardNavSection;

type GuardedSection = "profile" | "history";

const UNSAVED_SECTION_COPY: Record<
	GuardedSection,
	{ title: string; body: string; stayLabel: string }
> = {
	profile: {
		title: "Unsaved profile changes",
		body: "You have unsaved changes to your candidate profile. Save them before switching sections, or discard them to continue.",
		stayLabel: "Stay on Profile",
	},
	history: {
		title: "Unsaved history notes",
		body: "You have unsaved notes in Application History. Save them before switching sections, or discard them to continue.",
		stayLabel: "Stay on History",
	},
};

interface NavItem {
	id: NavSection;
	label: string;
	icon: ReactNode;
}

const ONBOARDING_NAV_ITEM: NavItem = {
	id: "onboarding",
	label: "Setup Wizard",
	icon: <Compass className="h-4 w-4" />,
};

const CORE_NAV_ITEMS: NavItem[] = [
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

const NAV_ITEMS: NavItem[] = [ONBOARDING_NAV_ITEM, ...CORE_NAV_ITEMS];

function getInitialRouteFromHash() {
	return parseDashboardHash(typeof window === "undefined" ? "" : window.location.hash);
}

function hasEmptyHash(): boolean {
	return getInitialRouteFromHash().isEmpty;
}

function syncLocationHash(section: NavSection, mode: "push" | "replace" = "push"): void {
	if (typeof window === "undefined") return;
	const nextHash = `#${section}`;
	if (window.location.hash === nextHash) return;
	if (mode === "replace") {
		window.history.replaceState(
			null,
			"",
			`${window.location.pathname}${window.location.search}${nextHash}`,
		);
		return;
	}
	window.location.hash = nextHash;
}

function DashboardSectionSkeleton({ section }: { section: NavSection }) {
	const headerBlock = (withActions = false) => (
		<div className="flex flex-wrap items-start justify-between gap-3 animate-pulse">
			<div className="space-y-2">
				<div className="h-7 w-52 rounded-[var(--radius-md)] bg-subtle" />
				<div className="h-4 w-80 max-w-full rounded-[var(--radius-sm)] bg-subtle" />
			</div>
			{withActions ? (
				<div className="flex items-center gap-2">
					<div className="h-8 w-24 rounded-[var(--radius-md)] bg-subtle" />
					<div className="h-8 w-24 rounded-[var(--radius-md)] bg-subtle" />
				</div>
			) : null}
		</div>
	);

	const renderBody = () => {
		switch (section) {
			case "history":
				return (
					<>
						{headerBlock(true)}
						<div className="flex flex-wrap items-center justify-between gap-3 animate-pulse">
							<div className="h-9 w-72 max-w-full rounded-[var(--radius-md)] bg-subtle" />
							<div className="flex items-center gap-2">
								<div className="h-7 w-16 rounded-[var(--radius-full)] bg-subtle" />
								<div className="h-7 w-20 rounded-[var(--radius-full)] bg-subtle" />
								<div className="h-7 w-20 rounded-[var(--radius-full)] bg-subtle" />
							</div>
						</div>
						<div
							data-skeleton-layout="table"
							className="overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface shadow-[var(--shadow-sm)]"
						>
							<div className="grid grid-cols-5 gap-3 border-b border-border bg-subtle/40 px-4 py-3 animate-pulse">
								<div className="h-3.5 w-20 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3.5 w-24 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3.5 w-16 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3.5 w-16 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="ml-auto h-3.5 w-14 rounded-[var(--radius-sm)] bg-subtle" />
							</div>
							<div className="divide-y divide-border">
								{["h-row-1", "h-row-2", "h-row-3", "h-row-4", "h-row-5"].map((id, idx) => (
									<div
										key={id}
										className="grid grid-cols-5 items-center gap-3 px-4 py-3.5 animate-pulse"
									>
										<div
											className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${idx % 2 === 0 ? "w-24" : "w-20"}`}
										/>
										<div
											className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${idx % 2 === 0 ? "w-36" : "w-28"}`}
										/>
										<div className="h-5 w-16 rounded-[var(--radius-full)] bg-subtle" />
										<div className="h-5 w-20 rounded-[var(--radius-full)] bg-subtle" />
										<div className="ml-auto h-4 w-16 rounded-[var(--radius-sm)] bg-subtle" />
									</div>
								))}
							</div>
						</div>
					</>
				);

			case "dictionary":
				return (
					<>
						{headerBlock(true)}
						<div className="h-9 w-80 max-w-full rounded-[var(--radius-md)] bg-subtle animate-pulse" />
						<div
							data-skeleton-layout="list"
							className="rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-sm)] divide-y divide-border"
						>
							{["d-row-1", "d-row-2", "d-row-3", "d-row-4"].map((id, idx) => (
								<div
									key={id}
									className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0 animate-pulse"
								>
									<div className="min-w-0 flex-1 space-y-2">
										<div
											className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${idx % 2 === 0 ? "w-2/3" : "w-1/2"}`}
										/>
										<div className="h-3.5 w-4/5 rounded-[var(--radius-sm)] bg-subtle" />
										<div className="flex gap-1.5">
											<div className="h-5 w-14 rounded-[var(--radius-full)] bg-subtle" />
											<div className="h-5 w-16 rounded-[var(--radius-full)] bg-subtle" />
										</div>
									</div>
									<div className="flex items-center gap-2">
										<div className="h-7 w-14 rounded-[var(--radius-md)] bg-subtle" />
										<div className="h-7 w-14 rounded-[var(--radius-md)] bg-subtle" />
									</div>
								</div>
							))}
						</div>
					</>
				);

			case "queue":
				return (
					<>
						{headerBlock(true)}
						<div className="rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-sm)] space-y-3 animate-pulse">
							<div className="h-4 w-36 rounded-[var(--radius-sm)] bg-subtle" />
							<div className="h-20 w-full rounded-[var(--radius-md)] bg-subtle" />
							<div className="h-8 w-28 rounded-[var(--radius-md)] bg-subtle" />
						</div>
						<div
							data-skeleton-layout="list"
							className="rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-sm)] divide-y divide-border"
						>
							{["q-row-1", "q-row-2", "q-row-3"].map((id, idx) => (
								<div
									key={id}
									className="flex min-h-[60px] flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0 animate-pulse"
								>
									<div className="min-w-0 flex-1 space-y-2">
										<div
											className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${idx === 0 ? "w-56" : idx === 1 ? "w-64" : "w-48"} max-w-[85%]`}
										/>
										<div className="h-3 w-2/5 rounded-[var(--radius-sm)] bg-subtle" />
									</div>
									<div className="flex items-center gap-2">
										<div className="h-5 w-16 rounded-[var(--radius-full)] bg-subtle" />
										<div className="h-7 w-16 rounded-[var(--radius-md)] bg-subtle" />
									</div>
								</div>
							))}
						</div>
					</>
				);

			case "permissions":
				return (
					<>
						{headerBlock(false)}
						<div className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] space-y-3 animate-pulse">
							<div className="flex items-center justify-between">
								<div className="h-4 w-36 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-5 w-24 rounded-[var(--radius-full)] bg-subtle" />
							</div>
							<div className="flex flex-wrap gap-2">
								{["p-1", "p-2", "p-3", "p-4", "p-5"].map((id) => (
									<div key={id} className="h-6 w-28 rounded-[var(--radius-full)] bg-subtle" />
								))}
							</div>
						</div>
						<div
							data-skeleton-layout="list"
							className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] divide-y divide-border"
						>
							{["site-1", "site-2", "site-3"].map((id, idx) => (
								<div
									key={id}
									className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0 animate-pulse"
								>
									<div
										className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${idx === 0 ? "w-56" : idx === 1 ? "w-44" : "w-64"} max-w-[70%]`}
									/>
									<div className="h-7 w-20 rounded-[var(--radius-md)] bg-subtle" />
								</div>
							))}
						</div>
					</>
				);

			case "vault":
				return (
					<>
						{headerBlock(true)}
						<div className="rounded-[var(--radius-lg)] border border-dashed border-border bg-surface p-6 animate-pulse">
							<div className="mx-auto flex max-w-sm flex-col items-center space-y-2.5">
								<div className="h-10 w-10 rounded-[var(--radius-full)] bg-subtle" />
								<div className="h-4 w-48 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3 w-64 rounded-[var(--radius-sm)] bg-subtle" />
							</div>
						</div>
						<div data-skeleton-layout="card-grid" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
							{["v-card-1", "v-card-2"].map((id) => (
								<div
									key={id}
									className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] space-y-3 animate-pulse"
								>
									<div className="flex items-center justify-between gap-2">
										<div className="h-5 w-40 rounded-[var(--radius-sm)] bg-subtle" />
										<div className="h-5 w-16 rounded-[var(--radius-full)] bg-subtle" />
									</div>
									<div className="h-3.5 w-3/4 rounded-[var(--radius-sm)] bg-subtle" />
									<div className="flex flex-wrap gap-1.5">
										<div className="h-5 w-16 rounded-[var(--radius-full)] bg-subtle" />
										<div className="h-5 w-20 rounded-[var(--radius-full)] bg-subtle" />
										<div className="h-5 w-14 rounded-[var(--radius-full)] bg-subtle" />
									</div>
									<div className="flex items-center gap-2 pt-1">
										<div className="h-7 w-20 rounded-[var(--radius-md)] bg-subtle" />
										<div className="h-7 w-20 rounded-[var(--radius-md)] bg-subtle" />
									</div>
								</div>
							))}
						</div>
					</>
				);

			case "ai":
				return (
					<>
						{headerBlock(false)}
						<div
							data-skeleton-layout="card-grid"
							className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
						>
							{["ai-1", "ai-2", "ai-3", "ai-4", "ai-5"].map((id) => (
								<div
									key={id}
									className="rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-sm)] space-y-2.5 animate-pulse"
								>
									<div className="flex items-center justify-between gap-2">
										<div className="h-4 w-28 rounded-[var(--radius-sm)] bg-subtle" />
										<div className="h-5 w-14 rounded-[var(--radius-full)] bg-subtle" />
									</div>
									<div className="h-3 w-full rounded-[var(--radius-sm)] bg-subtle" />
									<div className="h-3 w-2/3 rounded-[var(--radius-sm)] bg-subtle" />
								</div>
							))}
						</div>
						<div className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] space-y-3 animate-pulse">
							<div className="h-5 w-44 rounded-[var(--radius-sm)] bg-subtle" />
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<div className="h-10 rounded-[var(--radius-md)] bg-subtle" />
								<div className="h-10 rounded-[var(--radius-md)] bg-subtle" />
							</div>
						</div>
					</>
				);

			case "discovery":
				return (
					<>
						{headerBlock(true)}
						<JobDiscoverySkeleton />
					</>
				);

			case "settings":
				return (
					<>
						{headerBlock(false)}
						<div data-skeleton-layout="form" className="space-y-4">
							<div className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] space-y-3 animate-pulse">
								<div className="h-5 w-44 rounded-[var(--radius-sm)] bg-subtle" />
								{["s-1", "s-2", "s-3"].map((id) => (
									<div
										key={id}
										className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-border p-3"
									>
										<div className="space-y-1.5">
											<div className="h-4 w-36 rounded-[var(--radius-sm)] bg-subtle" />
											<div className="h-3 w-56 rounded-[var(--radius-sm)] bg-subtle" />
										</div>
										<div className="h-6 w-11 rounded-[var(--radius-full)] bg-subtle" />
									</div>
								))}
							</div>
							<div className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] space-y-3 animate-pulse">
								<div className="h-5 w-40 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-4 w-3/4 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="flex gap-2">
									<div className="h-9 w-32 rounded-[var(--radius-md)] bg-subtle" />
									<div className="h-9 w-32 rounded-[var(--radius-md)] bg-subtle" />
								</div>
							</div>
						</div>
					</>
				);

			case "onboarding":
				return (
					<>
						{headerBlock(false)}
						<div className="flex items-center gap-3 animate-pulse">
							{["step-1", "step-2", "step-3", "step-4"].map((id) => (
								<div key={id} className="h-9 flex-1 rounded-[var(--radius-md)] bg-subtle" />
							))}
						</div>
						<div
							data-skeleton-layout="form"
							className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] space-y-4 animate-pulse"
						>
							<div className="space-y-2">
								<div className="h-5 w-48 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-3.5 w-72 max-w-full rounded-[var(--radius-sm)] bg-subtle" />
							</div>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<div className="h-10 rounded-[var(--radius-md)] bg-subtle" />
								<div className="h-10 rounded-[var(--radius-md)] bg-subtle" />
							</div>
							<div className="flex justify-end gap-2 pt-2">
								<div className="h-8 w-20 rounded-[var(--radius-md)] bg-subtle" />
								<div className="h-8 w-28 rounded-[var(--radius-md)] bg-subtle" />
							</div>
						</div>
					</>
				);

			default:
				return (
					<>
						{headerBlock(true)}
						<div className="rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-sm)] space-y-2.5 animate-pulse">
							<div className="flex items-center justify-between">
								<div className="h-4 w-36 rounded-[var(--radius-sm)] bg-subtle" />
								<div className="h-4 w-12 rounded-[var(--radius-sm)] bg-subtle" />
							</div>
							<div className="h-2.5 w-full rounded-[var(--radius-full)] bg-subtle" />
						</div>
						<div data-skeleton-layout="form" className="space-y-4">
							<div className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)]">
								<div className="space-y-3 animate-pulse">
									<div className="h-5 w-40 rounded-[var(--radius-sm)] bg-subtle" />
									<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
										<div className="h-10 rounded-[var(--radius-md)] bg-subtle" />
										<div className="h-10 rounded-[var(--radius-md)] bg-subtle" />
									</div>
									<div className="h-10 rounded-[var(--radius-md)] bg-subtle" />
								</div>
							</div>
							<div className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)]">
								<div className="space-y-3 animate-pulse">
									<div className="h-5 w-48 rounded-[var(--radius-sm)] bg-subtle" />
									<div className="h-16 rounded-[var(--radius-md)] bg-subtle" />
								</div>
							</div>
						</div>
					</>
				);
		}
	};

	return (
		// biome-ignore lint/a11y/useSemanticElements: explicit role="status" loading skeleton for assistive technologies
		<div
			role="status"
			aria-label="Loading local workspace"
			data-skeleton-section={section}
			className="space-y-6"
		>
			<span className="sr-only">Loading local workspace...</span>
			{renderBody()}
		</div>
	);
}

export function DashboardApp() {
	const [activeSection, setActiveSection] = useState<NavSection>(
		() => getInitialRouteFromHash().section,
	);
	const [profile, setProfile] = useState<CandidateProfile | null>(null);
	const [dictionary, setDictionary] = useState<DictionaryStore | null>(null);
	const [history, setHistory] = useState<HistoryStore | null>(null);
	const [settings, setSettings] = useState<ExtensionSettings | null>(null);
	const [quarantines, setQuarantines] = useState<QuarantineSnapshot[]>([]);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [isProfileDirty, setIsProfileDirty] = useState(false);
	const [isHistoryDirty, setIsHistoryDirty] = useState(false);
	const [pendingSection, setPendingSection] = useState<NavSection | null>(null);
	const [pendingProfileSectionId, setPendingProfileSectionId] =
		useState<ProfileFocusSectionId | null>(() => getInitialRouteFromHash().focusSectionId);
	const [savingBeforeNav, setSavingBeforeNav] = useState(false);
	const triageStore = useDashboardTriageStore({ profile, history });

	const profileFormRef = useRef<ProfileFormHandle>(null);
	const historyViewRef = useRef<HistoryViewHandle>(null);
	const mainRef = useRef<HTMLElement>(null);
	const skipUnsavedModalRestoreRef = useRef(false);
	const pendingFocusAfterNavRef = useRef<ProfileFocusSectionId | null>(null);
	const settingsReloadSeqRef = useRef(0);
	const activeSectionRef = useRef<NavSection>(activeSection);
	const isProfileDirtyRef = useRef<boolean>(isProfileDirty);
	const isHistoryDirtyRef = useRef<boolean>(isHistoryDirty);
	const savingBeforeNavRef = useRef<boolean>(savingBeforeNav);
	const initialHashWasEmptyRef = useRef<boolean>(hasEmptyHash());
	const hasAppliedInitialOnboardingRouteRef = useRef<boolean>(false);

	const { requestFocus: requestMainFocus } = useTransitionFocus({
		targetRef: mainRef,
		transitionKey: activeSection,
		preventScroll: true,
	});

	activeSectionRef.current = activeSection;
	isProfileDirtyRef.current = isProfileDirty;
	isHistoryDirtyRef.current = isHistoryDirty;
	savingBeforeNavRef.current = savingBeforeNav;

	const navigateToSection = useCallback(
		(nextSection: NavSection, hashMode: "push" | "replace" = "push") => {
			activeSectionRef.current = nextSection;
			setActiveSection(nextSection);
			syncLocationHash(nextSection, hashMode);
		},
		[],
	);

	const loadQuarantines = useCallback(async () => {
		const list = await localStore.listQuarantines();
		setQuarantines(list);
	}, []);

	const loadAll = useCallback(async () => {
		setLoadError(null);
		const settingsSeq = ++settingsReloadSeqRef.current;
		try {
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
			if (!hasAppliedInitialOnboardingRouteRef.current) {
				hasAppliedInitialOnboardingRouteRef.current = true;
				if (
					initialHashWasEmptyRef.current &&
					!p.onboardingCompleted &&
					hasEmptyHash() &&
					activeSectionRef.current === "profile"
				) {
					navigateToSection("onboarding", "replace");
				}
			}
		} catch (err) {
			const message =
				err instanceof Error && err.message.trim().length > 0
					? (err.message.split("\n")[0] ?? "Unable to read local extension storage.")
					: "Unable to read local extension storage.";
			setLoadError(message);
		}
	}, [navigateToSection]);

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

	const themeMode = settings?.theme;
	useEffect(() => {
		if (!themeMode) return;
		return subscribeToSystemTheme(themeMode);
	}, [themeMode]);

	useEffect(() => {
		if (activeSection !== "profile" || !pendingProfileSectionId) return;
		if (!profile || !dictionary || !history || !settings) return;
		const targetSectionId = pendingProfileSectionId;
		setPendingProfileSectionId(null);
		profileFormRef.current?.focusSection(targetSectionId);
		if (typeof window !== "undefined" && parseDashboardHash(window.location.hash).focusSectionId) {
			syncLocationHash("profile", "replace");
		}
	}, [activeSection, pendingProfileSectionId, profile, dictionary, history, settings]);

	useEffect(() => {
		if (typeof document === "undefined") return;
		if (loadError) {
			document.title = "Workspace Load Error - PipoApply Dashboard";
			return;
		}
		const sectionLabel = NAV_ITEMS.find((item) => item.id === activeSection)?.label ?? "Profile";
		document.title = `${sectionLabel} - PipoApply Dashboard`;
	}, [activeSection, loadError]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onHashChange = () => {
			const rawHash = window.location.hash.replace(/^#/, "").trim();
			if (rawHash === "main-content") return;
			const { section: target, focusSectionId } = getInitialRouteFromHash();
			const current = activeSectionRef.current;
			if (target === current) {
				if (target === "profile" && focusSectionId) {
					setPendingProfileSectionId(focusSectionId);
				}
				return;
			}
			const currentIsDirty =
				(current === "profile" && isProfileDirtyRef.current) ||
				(current === "history" && isHistoryDirtyRef.current);
			if (currentIsDirty) {
				syncLocationHash(current, "replace");
				if (!savingBeforeNavRef.current) {
					pendingFocusAfterNavRef.current = target === "profile" ? focusSectionId : null;
					setPendingSection(target);
				}
				return;
			}
			pendingFocusAfterNavRef.current = null;
			activeSectionRef.current = target;
			setActiveSection(target);
			setPendingProfileSectionId(target === "profile" ? focusSectionId : null);
		};
		window.addEventListener("hashchange", onHashChange);
		return () => window.removeEventListener("hashchange", onHashChange);
	}, []);

	const isActiveSectionDirty =
		(activeSection === "profile" && isProfileDirty) ||
		(activeSection === "history" && isHistoryDirty);

	const clearDirtyForSection = (section: NavSection) => {
		if (section === "profile") {
			isProfileDirtyRef.current = false;
			setIsProfileDirty(false);
		} else if (section === "history") {
			isHistoryDirtyRef.current = false;
			setIsHistoryDirty(false);
		}
	};

	const handleSelectSection = (nextSection: NavSection, options?: { focusMain?: boolean }) => {
		setMobileNavOpen(false);
		if (nextSection === activeSection || savingBeforeNav) return;
		if (isActiveSectionDirty) {
			skipUnsavedModalRestoreRef.current = false;
			setPendingSection(nextSection);
			return;
		}
		if (options?.focusMain) {
			requestMainFocus();
		}
		navigateToSection(nextSection, "push");
	};

	const handleInViewNavigate = (nextSection: NavSection) => {
		handleSelectSection(nextSection, { focusMain: true });
	};

	const handleStayOnSection = () => {
		if (savingBeforeNav) return;
		skipUnsavedModalRestoreRef.current = false;
		pendingFocusAfterNavRef.current = null;
		setPendingSection(null);
	};

	const handleDiscardAndSwitch = () => {
		if (savingBeforeNav || !pendingSection) return;
		const target = pendingSection;
		skipUnsavedModalRestoreRef.current = true;
		const deferredFocus = pendingFocusAfterNavRef.current;
		pendingFocusAfterNavRef.current = null;
		setPendingSection(null);
		clearDirtyForSection(activeSection);
		if (target === "profile" && deferredFocus) {
			setPendingProfileSectionId(deferredFocus);
		} else {
			requestMainFocus();
		}
		navigateToSection(target, "push");
	};

	const handleSaveAndSwitch = async () => {
		if (savingBeforeNav || !pendingSection) return;
		const sourceSection = activeSection;
		const target = pendingSection;
		const deferredFocus = pendingFocusAfterNavRef.current;
		savingBeforeNavRef.current = true;
		setSavingBeforeNav(true);
		try {
			const saved =
				sourceSection === "profile"
					? ((await profileFormRef.current?.save()) ?? false)
					: sourceSection === "history"
						? ((await historyViewRef.current?.save()) ?? false)
						: false;
			if (saved) {
				skipUnsavedModalRestoreRef.current = true;
				pendingFocusAfterNavRef.current = null;
				setPendingSection(null);
				clearDirtyForSection(sourceSection);
				if (target === "profile" && deferredFocus) {
					setPendingProfileSectionId(deferredFocus);
				} else {
					requestMainFocus();
				}
				navigateToSection(target, "push");
			} else {
				skipUnsavedModalRestoreRef.current = false;
				pendingFocusAfterNavRef.current = null;
				setPendingSection(null);
			}
		} finally {
			savingBeforeNavRef.current = false;
			setSavingBeforeNav(false);
		}
	};

	const handleDataReloaded = useCallback(async () => {
		await loadAll();
		if (triageStore.discovery.data.hasLoaded) {
			await triageStore.discovery.reloadData();
		}
	}, [loadAll, triageStore.discovery]);

	const renderContent = () => {
		if (loadError) {
			return (
				<div
					role="alert"
					className="rounded-[var(--radius-lg)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] p-6 shadow-[var(--shadow-sm)]"
				>
					<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
						<div className="flex items-start gap-3">
							<TriangleAlert
								className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-danger)]"
								aria-hidden="true"
							/>
							<div className="space-y-1">
								<h1 className="text-base font-semibold text-ink">
									Couldn&apos;t load local workspace
								</h1>
								<p className="text-sm text-ink-secondary">
									Your local extension data could not be read from browser storage. Retry to reload
									your workspace.
								</p>
								<p className="text-xs text-ink-muted">{loadError}</p>
							</div>
						</div>
						<Button
							variant="primary"
							size="sm"
							leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
							onClick={() => {
								void loadAll();
							}}
							className="shrink-0 self-start"
						>
							Retry
						</Button>
					</div>
				</div>
			);
		}

		if (!profile || !dictionary || !history || !settings) {
			return <DashboardSectionSkeleton section={activeSection} />;
		}

		const profileStrength = calculateProfileStrength(profile);

		switch (activeSection) {
			case "onboarding":
				return (
					<OnboardingWizard
						profile={profile}
						settings={settings}
						onProfileChange={setProfile}
						onComplete={(updated, target, sectionId) => {
							const nextTarget = target ?? "profile";
							setProfile(updated);
							const safeFocus =
								nextTarget === "profile" ? sanitizeProfileFocusSectionId(sectionId) : null;
							setPendingProfileSectionId(safeFocus);
							if (!safeFocus) {
								requestMainFocus();
							}
							navigateToSection(nextTarget, "push");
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
										const safeFocus = sanitizeProfileFocusSectionId(sectionId);
										if (safeFocus) {
											profileFormRef.current?.focusSection(safeFocus);
										}
										return;
									}
									handleInViewNavigate(section);
								}}
							/>
						) : null}
						<ProfileForm
							ref={profileFormRef}
							profile={profile}
							onSaved={setProfile}
							onDirtyChange={setIsProfileDirty}
							onImportResume={() => handleInViewNavigate("vault")}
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
					<HistoryView
						ref={historyViewRef}
						history={history}
						variants={profile.variants}
						onHistoryChange={setHistory}
						onDirtyChange={setIsHistoryDirty}
						triageStore={triageStore.history}
					/>
				);
			case "permissions":
				return <AllowedSitesView />;
			case "settings":
				return (
					<SettingsView
						settings={settings}
						onSettingsChange={setSettings}
						onDataReloaded={handleDataReloaded}
						quarantines={quarantines}
						onQuarantinesChanged={loadQuarantines}
						onNavigate={handleInViewNavigate}
					/>
				);
			case "ai":
				return <AiProvidersView settings={settings} onSettingsChange={setSettings} />;
			case "discovery":
				return (
					<JobDiscoveryView
						profile={profile}
						history={history}
						store={triageStore.discovery}
						onProfileChange={setProfile}
						onNavigate={handleInViewNavigate}
					/>
				);
			case "queue":
				return (
					<TabQueueView profile={profile} settings={settings} onNavigate={handleInViewNavigate} />
				);
		}
	};

	const isOnboardingCompleted = profile?.onboardingCompleted === true;
	const mainNavItems = isOnboardingCompleted ? CORE_NAV_ITEMS : NAV_ITEMS;
	const activeNavItem =
		NAV_ITEMS.find((item) => item.id === activeSection) ?? CORE_NAV_ITEMS[0] ?? ONBOARDING_NAV_ITEM;
	const mobileNavId = useId();
	const [mobileNavOpen, setMobileNavOpen] = useState(false);
	const mobileNavToggleRef = useRef<HTMLButtonElement>(null);
	const asideRef = useRef<HTMLElement>(null);

	useEffect(() => {
		if (!mobileNavOpen) return;

		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			setMobileNavOpen(false);
			mobileNavToggleRef.current?.focus();
		};

		const handleMouseDown = (event: MouseEvent) => {
			if (asideRef.current && !asideRef.current.contains(event.target as Node)) {
				setMobileNavOpen(false);
			}
		};

		document.addEventListener("keydown", handleKeyDown, true);
		document.addEventListener("mousedown", handleMouseDown);
		return () => {
			document.removeEventListener("keydown", handleKeyDown, true);
			document.removeEventListener("mousedown", handleMouseDown);
		};
	}, [mobileNavOpen]);

	const unsavedModalCopy =
		activeSection === "history" ? UNSAVED_SECTION_COPY.history : UNSAVED_SECTION_COPY.profile;

	return (
		<div className="flex min-h-screen flex-col bg-canvas text-ink md:flex-row">
			{/* biome-ignore lint/a11y/useValidAnchor: in-page skip link targets #main-content while preventing hash-router overwrites */}
			<a
				href="#main-content"
				onClick={(event) => {
					event.preventDefault();
					mainRef.current?.focus();
				}}
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[var(--radius-md)] focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-ink focus:shadow-[var(--shadow-md)] focus:outline-2 focus:outline-offset-2 focus:outline-[var(--color-focus-ring)]"
			>
				Skip to main content
			</a>
			<aside
				ref={asideRef}
				className="flex w-full shrink-0 flex-col border-b border-border bg-surface p-3 md:sticky md:top-0 md:h-screen md:w-[220px] md:border-r md:border-b-0"
			>
				<div className="flex items-center justify-between gap-2 px-1 py-0.5 md:mb-4 md:px-2 md:pt-1">
					<div className="text-base font-bold tracking-tight text-brand">PipoApply</div>
					<button
						ref={mobileNavToggleRef}
						type="button"
						data-testid="dashboard-mobile-nav-toggle"
						aria-expanded={mobileNavOpen}
						aria-controls={mobileNavId}
						aria-label={`Navigation menu, current section: ${activeNavItem.label}`}
						onClick={() => setMobileNavOpen((prev) => !prev)}
						className="inline-flex min-h-9 min-w-0 max-w-[65%] items-center gap-1.5 rounded-[var(--radius-md)] border border-border-strong bg-subtle px-2.5 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-canvas cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] md:hidden"
					>
						<span className="shrink-0" aria-hidden="true">
							{activeNavItem.icon}
						</span>
						<span className="truncate">{activeNavItem.label}</span>
						<ChevronDown
							className={`h-3.5 w-3.5 shrink-0 text-ink-secondary transition-transform ${
								mobileNavOpen ? "rotate-180" : ""
							}`}
							aria-hidden="true"
						/>
					</button>
				</div>

				<div className="flex min-w-0 flex-1 flex-col md:min-h-0">
					<nav
						id={mobileNavId}
						aria-label="Dashboard sections"
						className={`${
							mobileNavOpen ? "flex" : "hidden"
						} mt-2 min-w-0 flex-1 flex-col gap-1 border-t border-border pt-2 md:mt-0 md:flex md:min-h-0 md:gap-0 md:overflow-y-auto md:border-t-0 md:pt-0`}
					>
						<div className="flex flex-col gap-1 md:gap-0 md:space-y-1 md:pb-3">
							{mainNavItems.map((item) => {
								const active = activeSection === item.id;
								return (
									<button
										key={item.id}
										type="button"
										aria-current={active ? "page" : undefined}
										onClick={() => handleSelectSection(item.id)}
										className={`flex w-full min-w-0 items-center justify-between rounded-[var(--radius-md)] px-2.5 py-2 text-left text-sm font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)] ${
											active
												? "bg-brand-soft text-brand"
												: "text-ink-secondary hover:bg-subtle hover:text-ink"
										}`}
									>
										<span className="flex min-w-0 items-center gap-2.5">
											<span className="shrink-0" aria-hidden="true">
												{item.icon}
											</span>
											<span className="truncate">{item.label}</span>
										</span>
									</button>
								);
							})}
						</div>

						{isOnboardingCompleted ? (
							<div className="mt-1 border-t border-border pt-2 md:mt-auto md:pt-3">
								<button
									type="button"
									aria-current={activeSection === ONBOARDING_NAV_ITEM.id ? "page" : undefined}
									onClick={() => handleSelectSection(ONBOARDING_NAV_ITEM.id)}
									className={`flex w-full min-w-0 items-center justify-between rounded-[var(--radius-md)] px-2.5 py-2 text-left text-sm font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)] ${
										activeSection === ONBOARDING_NAV_ITEM.id
											? "bg-brand-soft text-brand"
											: "text-ink-secondary hover:bg-subtle hover:text-ink"
									}`}
								>
									<span className="flex min-w-0 items-center gap-2.5">
										<span className="shrink-0" aria-hidden="true">
											{ONBOARDING_NAV_ITEM.icon}
										</span>
										<span className="truncate">{ONBOARDING_NAV_ITEM.label}</span>
									</span>
								</button>
							</div>
						) : null}
					</nav>
				</div>
			</aside>

			<main
				ref={mainRef}
				id="main-content"
				tabIndex={-1}
				className="min-w-0 flex-1 px-4 py-4 focus:outline-none md:px-6 md:py-6"
			>
				<div
					className={`mx-auto ${
						activeSection === "discovery"
							? "max-w-[1280px]"
							: activeSection === "history"
								? "max-w-[1200px]"
								: "max-w-[1040px]"
					}`}
				>
					{activeSection !== "settings" ? (
						<QuarantineBanner
							quarantines={quarantines}
							onQuarantinesChanged={loadQuarantines}
							onOpenSettings={() => handleInViewNavigate("settings")}
						/>
					) : null}
					{renderContent()}
				</div>
			</main>

			<Modal
				open={pendingSection !== null}
				title={unsavedModalCopy.title}
				onClose={handleStayOnSection}
				fallbackFocusRef={mainRef}
				shouldRestoreFocus={() => !skipUnsavedModalRestoreRef.current}
				footer={
					<>
						<Button
							variant="ghost"
							size="sm"
							disabled={savingBeforeNav}
							onClick={handleStayOnSection}
						>
							{unsavedModalCopy.stayLabel}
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
				<p>{unsavedModalCopy.body}</p>
			</Modal>
		</div>
	);
}
