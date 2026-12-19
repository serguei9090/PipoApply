import { type MatchScoreBand, getMatchScoreBand } from "../../core/engine";
import type { BadgeVariant } from "../ui";

const MATCH_BAND_VARIANTS: Record<MatchScoreBand, BadgeVariant> = {
	high: "success",
	medium: "warning",
	low: "danger",
	unavailable: "neutral",
};

export function getMatchBadgeVariant(score: number | null | undefined): BadgeVariant {
	return MATCH_BAND_VARIANTS[getMatchScoreBand(score ?? null)];
}
