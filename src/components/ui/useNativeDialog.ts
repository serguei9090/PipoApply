import { type RefObject, useEffect, useRef } from "react";

export interface UseNativeDialogOptions {
	dialogRef: RefObject<HTMLDialogElement | null>;
	open: boolean;
	onClose: () => void;
	fallbackFocusRef?: RefObject<HTMLElement | null>;
	shouldRestoreFocus?: () => boolean;
}

export function useNativeDialog({
	dialogRef,
	open,
	onClose,
	fallbackFocusRef,
	shouldRestoreFocus,
}: UseNativeDialogOptions): void {
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const fallbackFocusRefLatest = useRef(fallbackFocusRef);
	fallbackFocusRefLatest.current = fallbackFocusRef;
	const shouldRestoreFocusRef = useRef(shouldRestoreFocus);
	shouldRestoreFocusRef.current = shouldRestoreFocus;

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
			if (shouldRestoreFocusRef.current?.() === false) {
				return;
			}
			if (previousActive?.isConnected) {
				previousActive.focus();
			} else if (fallbackFocusRefLatest.current?.current?.isConnected) {
				fallbackFocusRefLatest.current.current.focus();
			}
		};
	}, [dialogRef, open]);
}
