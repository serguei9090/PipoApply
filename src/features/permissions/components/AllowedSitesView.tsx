import { Globe, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { EmptyState, PageHeader } from "../../../components/common";
import { Badge, Button, Card, Toast } from "../../../components/ui";

const BUILTIN_HOSTS = ["*://*.greenhouse.io/*", "*://*.lever.co/*", "*://*.ashbyhq.com/*"];

export function AllowedSitesView() {
	const [origins, setOrigins] = useState<string[]>([]);
	const [toast, setToast] = useState<string | null>(null);

	const loadOrigins = useCallback(async () => {
		if (typeof chrome === "undefined" || !chrome.permissions?.getAll) {
			setOrigins([]);
			return;
		}
		const perms = await chrome.permissions.getAll();
		const granted = (perms.origins ?? []).filter((o) => !BUILTIN_HOSTS.includes(o));
		setOrigins(granted);
	}, []);

	useEffect(() => {
		void loadOrigins();
	}, [loadOrigins]);

	const handleRevoke = async (origin: string) => {
		if (typeof chrome === "undefined" || !chrome.permissions?.remove) return;
		const removed = await chrome.permissions.remove({ origins: [origin] });
		if (removed) {
			setToast(`Revoked access for ${origin}`);
			await loadOrigins();
		}
	};

	return (
		<div className="space-y-5">
			<PageHeader
				title="Allowed Sites"
				subtitle="Manage optional host permissions granted to custom career domains."
			/>

			{toast ? <Toast message={toast} variant="success" onDismiss={() => setToast(null)} /> : null}

			<Card header={<h2 className="text-sm font-semibold text-ink">Built-in ATS Portals</h2>}>
				<div className="flex flex-wrap gap-2">
					{BUILTIN_HOSTS.map((host) => (
						<Badge key={host} variant="primary">
							{host}
						</Badge>
					))}
				</div>
			</Card>

			{origins.length === 0 ? (
				<EmptyState
					icon={<Globe className="h-5 w-5" />}
					title="No custom sites granted yet"
					description="When visiting a custom company career page, click 'Allow This Site & Scan' in the Side Panel to grant access."
				/>
			) : (
				<Card header={<h2 className="text-sm font-semibold text-ink">Granted Custom Domains</h2>}>
					<div className="divide-y divide-border">
						{origins.map((origin) => (
							<div
								key={origin}
								className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
							>
								<span className="font-mono text-xs text-ink truncate">{origin}</span>
								<Button
									variant="ghost"
									size="sm"
									leftIcon={<Trash2 className="h-3.5 w-3.5" />}
									onClick={() => handleRevoke(origin)}
								>
									Revoke
								</Button>
							</div>
						))}
					</div>
				</Card>
			)}
		</div>
	);
}
