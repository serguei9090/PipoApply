import type { ThemeMode } from "../../core/schema";

export function resolveEffectiveTheme(mode: ThemeMode): "light" | "dark" {
	if (mode === "dark") return "dark";
	if (mode === "light") return "light";
	if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
		return "dark";
	}
	return "light";
}

export function applyDocumentTheme(mode: ThemeMode): void {
	if (typeof document === "undefined") return;
	document.documentElement.setAttribute("data-theme", resolveEffectiveTheme(mode));
}

export function nextThemeMode(current: ThemeMode): ThemeMode {
	if (current === "system") return "light";
	if (current === "light") return "dark";
	return "system";
}
