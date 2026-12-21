import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "../../components/ui";
import "../../styles/tokens.css";
import { DashboardApp } from "./DashboardApp";

const rootElement = document.getElementById("root");
if (rootElement) {
	createRoot(rootElement).render(
		<StrictMode>
			<ToastProvider placement="bottom-right">
				<DashboardApp />
			</ToastProvider>
		</StrictMode>,
	);
}
