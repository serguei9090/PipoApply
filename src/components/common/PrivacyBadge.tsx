import { ShieldCheck, Sparkles } from "lucide-react";
import type { AiProviderId } from "../../core/schema";
import { Badge } from "../ui/Badge";

export interface PrivacyBadgeProps {
	aiProvider?: AiProviderId;
}

const PROVIDER_LABELS: Record<Exclude<AiProviderId, "none">, string> = {
	gemini: "Gemini",
	openrouter: "OpenRouter",
	"openai-compat": "OpenAI-Compat",
	ollama: "Ollama",
	anthropic: "Anthropic",
};

export function PrivacyBadge({ aiProvider = "none" }: PrivacyBadgeProps) {
	if (aiProvider === "none") {
		return (
			<Badge variant="success" icon={<ShieldCheck className="h-3 w-3" />}>
				100% Local
			</Badge>
		);
	}

	return (
		<Badge variant="ai" icon={<Sparkles className="h-3 w-3" />}>
			AI Active: {PROVIDER_LABELS[aiProvider]}
		</Badge>
	);
}
