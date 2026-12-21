import {
	type ReactNode,
	createContext,
	useCallback,
	useContext,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { Toast, type ToastAction, type ToastVariant } from "./Toast";

export type ToastPlacement = "bottom-right" | "bottom-center";

export interface ShowToastOptions {
	message: string;
	variant?: ToastVariant;
	action?: ToastAction;
	durationMs?: number;
}

export interface ToastItem {
	id: string;
	message: string;
	variant: ToastVariant;
	action?: ToastAction;
	durationMs?: number;
}

export interface ToastContextValue {
	showToast: (options: ShowToastOptions) => string;
	dismissToast: (id: string) => void;
	clearToasts: () => void;
}

export interface ToastProviderProps {
	placement?: ToastPlacement;
	maxVisible?: number;
	children: ReactNode;
}

export interface ToastViewportProps {
	toasts: ToastItem[];
	placement: ToastPlacement;
	onDismiss: (id: string) => void;
}

const DEFAULT_MAX_VISIBLE = 3;

const PLACEMENT_CLASSES: Record<ToastPlacement, string> = {
	"bottom-right":
		"fixed bottom-20 right-6 z-40 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2",
	"bottom-center": "fixed inset-x-3 bottom-24 z-40 mx-auto flex max-w-[24rem] flex-col gap-2",
};

const NOOP_TOAST_CONTEXT: ToastContextValue = {
	showToast: () => "",
	dismissToast: () => {},
	clearToasts: () => {},
};

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastViewport({ toasts, placement, onDismiss }: ToastViewportProps) {
	if (toasts.length === 0 || typeof document === "undefined" || !document.body) {
		return null;
	}

	return createPortal(
		<div
			data-toast-viewport=""
			data-placement={placement}
			aria-label="Notifications"
			className={`pointer-events-none ${PLACEMENT_CLASSES[placement]}`}
		>
			{toasts.map((item) => (
				<div key={item.id} className="pointer-events-auto">
					<Toast
						message={item.message}
						variant={item.variant}
						action={item.action}
						durationMs={item.durationMs}
						onDismiss={() => onDismiss(item.id)}
					/>
				</div>
			))}
		</div>,
		document.body,
	);
}

export function ToastProvider({
	placement = "bottom-right",
	maxVisible = DEFAULT_MAX_VISIBLE,
	children,
}: ToastProviderProps) {
	const [toasts, setToasts] = useState<ToastItem[]>([]);
	const nextIdRef = useRef(0);
	const maxVisibleRef = useRef(maxVisible);
	maxVisibleRef.current = Math.max(1, maxVisible);

	const showToast = useCallback((options: ShowToastOptions): string => {
		nextIdRef.current += 1;
		const id = `toast-${nextIdRef.current}`;
		const item: ToastItem = {
			id,
			message: options.message,
			variant: options.variant ?? "info",
			action: options.action,
			durationMs: options.durationMs,
		};
		setToasts((prev) => [item, ...prev].slice(0, maxVisibleRef.current));
		return id;
	}, []);

	const dismissToast = useCallback((id: string) => {
		if (!id) return;
		setToasts((prev) => prev.filter((item) => item.id !== id));
	}, []);

	const clearToasts = useCallback(() => {
		setToasts([]);
	}, []);

	const contextValue = useMemo<ToastContextValue>(
		() => ({ showToast, dismissToast, clearToasts }),
		[showToast, dismissToast, clearToasts],
	);

	return (
		<ToastContext.Provider value={contextValue}>
			{children}
			<ToastViewport toasts={toasts} placement={placement} onDismiss={dismissToast} />
		</ToastContext.Provider>
	);
}

export function useToast(): ToastContextValue {
	return useContext(ToastContext) ?? NOOP_TOAST_CONTEXT;
}
