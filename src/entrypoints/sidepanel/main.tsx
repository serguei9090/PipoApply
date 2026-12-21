import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "../../components/ui";
import "../../styles/tokens.css";
import { SidePanelApp } from "./SidePanelApp";

const rootElement = document.getElementById("root");
if (rootElement) {
	createRoot(rootElement).render(
		<StrictMode>
			<ToastProvider placement="bottom-center">
				<SidePanelApp />
			</ToastProvider>
		</StrictMode>,
	);
}
