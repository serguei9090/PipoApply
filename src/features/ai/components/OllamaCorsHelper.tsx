import { Check, Copy, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Card, LiveStatus } from "../../../components/ui";

export const OLLAMA_CORS_ENV = "OLLAMA_ORIGINS=chrome-extension://*";

export interface OllamaCorsHelperProps {
	errorDetail?: string;
}

export function OllamaCorsHelper({ errorDetail }: OllamaCorsHelperProps) {
	const [copied, setCopied] = useState(false);
	const [copyStatus, setCopyStatus] = useState("");
	const copyStatusRef = useRef("");
	const copyResetTimerRef = useRef<number | null>(null);
	const reannounceTimerRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (copyResetTimerRef.current !== null) {
				window.clearTimeout(copyResetTimerRef.current);
			}
			if (reannounceTimerRef.current !== null) {
				window.clearTimeout(reannounceTimerRef.current);
			}
		};
	}, []);

	const announceCopyStatus = (message: string) => {
		if (reannounceTimerRef.current !== null) {
			window.clearTimeout(reannounceTimerRef.current);
			reannounceTimerRef.current = null;
		}
		if (copyStatusRef.current === message) {
			copyStatusRef.current = "";
			setCopyStatus("");
			reannounceTimerRef.current = window.setTimeout(() => {
				copyStatusRef.current = message;
				setCopyStatus(message);
				reannounceTimerRef.current = null;
			}, 0);
			return;
		}
		copyStatusRef.current = message;
		setCopyStatus(message);
	};

	const handleCopy = async () => {
		if (copyResetTimerRef.current !== null) {
			window.clearTimeout(copyResetTimerRef.current);
			copyResetTimerRef.current = null;
		}
		try {
			await navigator.clipboard.writeText(OLLAMA_CORS_ENV);
			setCopied(true);
			announceCopyStatus("Copied OLLAMA_ORIGINS command to clipboard.");
			copyResetTimerRef.current = window.setTimeout(() => {
				setCopied(false);
				copyStatusRef.current = "";
				setCopyStatus("");
				copyResetTimerRef.current = null;
			}, 2000);
		} catch {
			setCopied(false);
			announceCopyStatus("Could not copy OLLAMA_ORIGINS command to clipboard.");
		}
	};

	const corsAlertMessage = errorDetail
		? `Ollama blocked extension origin (HTTP 403): ${errorDetail}`
		: "Ollama blocked extension origin (HTTP 403). CORS configuration is required.";

	return (
		<Card
			className="border-[var(--color-warning-border)] bg-[var(--color-warning-soft)]"
			header={
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-2">
						<TriangleAlert className="h-4 w-4 text-[var(--color-warning)]" aria-hidden="true" />
						<h3 className="text-sm font-semibold text-ink">
							Ollama Blocked Extension Origin (HTTP 403)
						</h3>
					</div>
					<Badge variant="warning">CORS Required</Badge>
				</div>
			}
		>
			<LiveStatus politeness="assertive" message={corsAlertMessage} />
			<LiveStatus politeness="polite" message={copyStatus} />
			<div className="space-y-3 text-xs text-ink-secondary">
				<p>
					Local Ollama rejects requests from Chrome extensions by default. Allow extension origins
					by setting the environment variable below and restarting Ollama:
				</p>
				{errorDetail ? (
					<p className="font-mono text-[11px] text-[var(--color-warning)]">{errorDetail}</p>
				) : null}

				<div className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-surface px-3 py-2">
					<code className="truncate font-mono text-xs text-ink">{OLLAMA_CORS_ENV}</code>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						leftIcon={
							copied ? (
								<Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
							) : (
								<Copy className="h-3.5 w-3.5" />
							)
						}
						onClick={() => void handleCopy()}
					>
						{copied ? "Copied" : "Copy"}
					</Button>
				</div>

				<div className="space-y-1 text-[11px] text-ink-muted">
					<p>
						<strong className="text-ink">Windows (PowerShell):</strong>{" "}
						<code className="font-mono">
							[Environment]::SetEnvironmentVariable(&quot;OLLAMA_ORIGINS&quot;,
							&quot;chrome-extension://*&quot;, &quot;User&quot;)
						</code>
					</p>
					<p>
						<strong className="text-ink">macOS:</strong>{" "}
						<code className="font-mono">
							launchctl setenv OLLAMA_ORIGINS &quot;chrome-extension://*&quot;
						</code>
					</p>
					<p>
						<strong className="text-ink">Linux (systemd):</strong> add{" "}
						<code className="font-mono">
							Environment=&quot;OLLAMA_ORIGINS=chrome-extension://*&quot;
						</code>{" "}
						to <code className="font-mono">ollama.service</code>.
					</p>
				</div>
			</div>
		</Card>
	);
}
