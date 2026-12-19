import type { ThemeMode } from "../../core/schema";

export const THEME_CACHE_KEY = "pipoapply-theme";

export function resolveEffectiveTheme(mode: ThemeMode): "light" | "dark" {
	if (mode === "dark") return "dark";
	if (mode === "light") return "light";
	if (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-color-scheme: dark)").matches
	) {
		return "dark";
	}
	return "light";
}

export function applyDocumentTheme(mode: ThemeMode): void {
	if (typeof document === "undefined") return;
	document.documentElement.setAttribute("data-theme", resolveEffectiveTheme(mode));
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(THEME_CACHE_KEY, mode);
		}
	} catch {
		// Ignore storage errors (e.g. opaque origins or restricted contexts).
	}
}

export function subscribeToSystemTheme(mode: ThemeMode): () => void {
	if (
		mode !== "system" ||
		typeof window === "undefined" ||
		typeof window.matchMedia !== "function"
	) {
		return () => {};
	}
	const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
	const listener = () => {
		applyDocumentTheme("system");
	};
	if (typeof mediaQuery.addEventListener === "function") {
		mediaQuery.addEventListener("change", listener);
		return () => {
			mediaQuery.removeEventListener("change", listener);
		};
	}
	return () => {};
}

export function nextThemeMode(current: ThemeMode): ThemeMode {
	if (current === "system") return "light";
	if (current === "light") return "dark";
	return "system";
}
