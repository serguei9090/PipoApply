import { ShieldCheck, Sparkles } from "lucide-react";
import type { AiProviderId } from "../../core/schema";
import { Badge } from "../ui/Badge";

export interface PrivacyBadgeProps {
	aiProvider?: AiProviderId;
	compact?: boolean;
}

const PROVIDER_LABELS: Record<Exclude<AiProviderId, "none">, string> = {
	gemini: "Gemini",
	openrouter: "OpenRouter",
	"openai-compat": "OpenAI-Compat",
	ollama: "Ollama",
	anthropic: "Anthropic",
};

const COMPACT_PROVIDER_LABELS: Record<Exclude<AiProviderId, "none">, string> = {
	gemini: "AI: Gemini",
	openrouter: "AI: OpenRouter",
	"openai-compat": "AI: OpenAI",
	ollama: "AI: Ollama",
	anthropic: "AI: Anthropic",
};

export function PrivacyBadge({ aiProvider = "none", compact = false }: PrivacyBadgeProps) {
	if (aiProvider === "none") {
		const fullLabel = "100% Local";
		return (
			<Badge
				variant="success"
				icon={<ShieldCheck className="h-3 w-3" aria-hidden="true" />}
				className={compact ? "px-1.5 py-0.5 text-[11px]" : ""}
			>
				{compact ? (
					<>
						<span aria-hidden="true">Local</span>
						<span className="sr-only">{fullLabel}</span>
					</>
				) : (
					fullLabel
				)}
			</Badge>
		);
	}

	const fullLabel = `AI Active: ${PROVIDER_LABELS[aiProvider]}`;
	return (
		<Badge
			variant="ai"
			icon={<Sparkles className="h-3 w-3" aria-hidden="true" />}
			className={compact ? "px-1.5 py-0.5 text-[11px] min-w-0 max-w-full" : ""}
		>
			{compact ? (
				<>
					<span aria-hidden="true" className="truncate">
						{COMPACT_PROVIDER_LABELS[aiProvider]}
					</span>
					<span className="sr-only">{fullLabel}</span>
				</>
			) : (
				fullLabel
			)}
		</Badge>
	);
}
