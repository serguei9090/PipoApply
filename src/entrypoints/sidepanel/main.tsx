import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../styles/tokens.css";

const rootElement = document.getElementById("root");
if (rootElement) {
	createRoot(rootElement).render(
		<StrictMode>
			<main className="p-4 text-sm text-ink">PipoApply Side Panel</main>
		</StrictMode>,
	);
}
