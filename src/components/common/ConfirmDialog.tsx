import { LoaderCircle } from "lucide-react";
import { type ReactNode, type RefObject, useRef } from "react";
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
	busy?: boolean;
	busyLabel?: string;
	fallbackFocusRef?: RefObject<HTMLElement | null>;
	shouldRestoreFocus?: () => boolean;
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
	busy = false,
	busyLabel,
	fallbackFocusRef,
	shouldRestoreFocus,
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
			fallbackFocusRef={fallbackFocusRef}
			shouldRestoreFocus={shouldRestoreFocus}
			dismissDisabled={busy}
			footer={
				<>
					<Button
						ref={cancelButtonRef}
						variant="secondary"
						size="sm"
						disabled={busy}
						onClick={() => {
							if (!busy) {
								onCancel();
							}
						}}
					>
						{cancelLabel}
					</Button>
					<Button
						variant={danger ? "danger" : "primary"}
						size="sm"
						disabled={confirmDisabled || busy}
						aria-busy={busy || undefined}
						leftIcon={
							busy ? (
								<LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
							) : undefined
						}
						onClick={() => {
							if (!busy && !confirmDisabled) {
								onConfirm();
							}
						}}
					>
						{busy ? (busyLabel ?? confirmLabel) : confirmLabel}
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
