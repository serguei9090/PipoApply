import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

export interface ModalProps {
	open: boolean;
	title: string;
	onClose: () => void;
	size?: "md" | "lg";
	footer?: ReactNode;
	children: ReactNode;
}

export function Modal({ open, title, onClose, size = "md", footer, children }: ModalProps) {
	const titleId = useId();
	const dialogRef = useRef<HTMLDialogElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	useEffect(() => {
		if (!open) return;
		const dialog = dialogRef.current;
		if (!dialog) return;

		const previousActive =
			document.activeElement instanceof HTMLElement ? document.activeElement : null;

		if (typeof dialog.showModal === "function") {
			if (!dialog.open) {
				dialog.showModal();
			}
		} else {
			dialog.setAttribute("open", "");
		}

		if (!dialog.contains(document.activeElement)) {
			dialog.focus();
		}

		const handleCancel = (event: Event) => {
			event.preventDefault();
			onCloseRef.current();
		};

		dialog.addEventListener("cancel", handleCancel);

		return () => {
			dialog.removeEventListener("cancel", handleCancel);
			if (dialog.open) {
				if (typeof dialog.close === "function") {
					dialog.close();
				} else {
					dialog.removeAttribute("open");
				}
			}
			if (previousActive?.isConnected) {
				previousActive.focus();
			}
		};
	}, [open]);

	if (!open) return null;

	return (
		<dialog
			ref={dialogRef}
			aria-modal="true"
			aria-labelledby={titleId}
			tabIndex={-1}
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) {
					onCloseRef.current();
				}
			}}
			className={`m-auto flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] flex-col overflow-hidden ${size === "lg" ? "max-w-3xl" : "max-w-md"} rounded-[var(--radius-lg)] border border-[var(--border-overlay)] bg-[var(--bg-overlay)] p-0 text-ink shadow-[var(--shadow-overlay)] backdrop:bg-black/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]`}
		>
			<div className="flex min-h-0 flex-1 flex-col">
				<div className="flex shrink-0 items-center justify-between border-b border-[var(--border-overlay)] px-4 py-3">
					<h2 id={titleId} className="text-sm font-semibold text-ink">
						{title}
					</h2>
					<button
						type="button"
						onClick={onClose}
						aria-label="Close dialog"
						className="inline-flex min-h-6 min-w-6 items-center justify-center rounded p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						<X className="h-4 w-4" aria-hidden="true" />
					</button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto p-4 text-sm text-ink-secondary">
					{children}
				</div>
				{footer ? (
					<div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-overlay)] bg-subtle/40 px-4 py-3 rounded-b-[var(--radius-lg)]">
						{footer}
					</div>
				) : null}
			</div>
		</dialog>
	);
}
