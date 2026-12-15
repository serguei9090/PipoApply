import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

export interface ModalProps {
	open: boolean;
	title: string;
	onClose: () => void;
	footer?: ReactNode;
	children: ReactNode;
}

export function Modal({ open, title, onClose, footer, children }: ModalProps) {
	const titleId = useId();
	const dialogRef = useRef<HTMLDialogElement>(null);

	useEffect(() => {
		if (!open) return;
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		dialogRef.current?.focus();
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [open, onClose]);

	if (!open) return null;

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<dialog
				ref={dialogRef}
				open
				aria-modal="true"
				aria-labelledby={titleId}
				tabIndex={-1}
				className="relative m-auto w-full max-w-md rounded-[var(--radius-lg)] border border-border bg-surface p-0 shadow-[var(--shadow-overlay)] outline-none"
			>
				<div className="flex items-center justify-between border-b border-border px-4 py-3">
					<h2 id={titleId} className="text-sm font-semibold text-ink">
						{title}
					</h2>
					<button
						type="button"
						onClick={onClose}
						aria-label="Close dialog"
						className="rounded p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						<X className="h-4 w-4" />
					</button>
				</div>
				<div className="p-4 text-sm text-ink-secondary">{children}</div>
				{footer ? (
					<div className="flex items-center justify-end gap-2 border-t border-border bg-subtle/40 px-4 py-3 rounded-b-[var(--radius-lg)]">
						{footer}
					</div>
				) : null}
			</dialog>
		</div>
	);
}
