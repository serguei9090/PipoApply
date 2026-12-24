import { type ReactNode, useRef } from "react";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

export interface ConfirmDialogProps {
	open: boolean;
	title: string;
	message: ReactNode;
	confirmLabel?: string;
	cancelLabel?: string;
	danger?: boolean;
	confirmDisabled?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}

export function ConfirmDialog({
	open,
	title,
	message,
	confirmLabel = "Confirm",
	cancelLabel = "Cancel",
	danger = true,
	confirmDisabled = false,
	onConfirm,
	onCancel,
}: ConfirmDialogProps) {
	const cancelButtonRef = useRef<HTMLButtonElement>(null);

	return (
		<Modal
			open={open}
			title={title}
			onClose={onCancel}
			initialFocusRef={danger ? cancelButtonRef : undefined}
			footer={
				<>
					<Button ref={cancelButtonRef} variant="secondary" size="sm" onClick={onCancel}>
						{cancelLabel}
					</Button>
					<Button
						variant={danger ? "danger" : "primary"}
						size="sm"
						disabled={confirmDisabled}
						onClick={onConfirm}
					>
						{confirmLabel}
					</Button>
				</>
			}
		>
			{typeof message === "string" ? (
				<p className="text-sm text-ink-secondary">{message}</p>
			) : (
				<div className="text-sm text-ink-secondary">{message}</div>
			)}
		</Modal>
	);
}
