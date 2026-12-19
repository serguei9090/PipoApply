(() => {
	let mode = "system";
	try {
		const stored = window.localStorage.getItem("pipoapply-theme");
		if (stored === "light" || stored === "dark" || stored === "system") {
			mode = stored;
		}
	} catch {
		// Ignore storage access errors and fall back to system preference.
	}
	const isDark =
		mode === "dark" ||
		(mode === "system" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
})();
