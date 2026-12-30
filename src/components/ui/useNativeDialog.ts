import { type RefObject, useEffect, useRef } from "react";

export interface UseNativeDialogOptions {
	dialogRef: RefObject<HTMLDialogElement | null>;
	open: boolean;
	onClose: () => void;
	initialFocusRef?: RefObject<HTMLElement | null>;
	dismissDisabled?: boolean;
	fallbackFocusRef?: RefObject<HTMLElement | null>;
	shouldRestoreFocus?: () => boolean;
}

export function useNativeDialog({
	dialogRef,
	open,
	onClose,
	initialFocusRef,
	dismissDisabled = false,
	fallbackFocusRef,
	shouldRestoreFocus,
}: UseNativeDialogOptions): void {
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const initialFocusRefLatest = useRef(initialFocusRef);
	initialFocusRefLatest.current = initialFocusRef;
	const dismissDisabledRef = useRef(dismissDisabled);
	dismissDisabledRef.current = dismissDisabled;
	const fallbackFocusRefLatest = useRef(fallbackFocusRef);
	fallbackFocusRefLatest.current = fallbackFocusRef;
	const shouldRestoreFocusRef = useRef(shouldRestoreFocus);
	shouldRestoreFocusRef.current = shouldRestoreFocus;

	useEffect(() => {
		if (!open) return;
		const dialog = dialogRef.current;
		if (!dialog) return;

		const previousActive =
			document.activeElement instanceof HTMLElement && document.activeElement !== document.body
				? document.activeElement
				: null;

		if (typeof dialog.showModal === "function") {
			if (!dialog.open) {
				dialog.showModal();
			}
		} else {
			dialog.setAttribute("open", "");
		}

		const initialTarget = initialFocusRefLatest.current?.current;
		if (initialTarget?.isConnected && dialog.contains(initialTarget)) {
			initialTarget.focus();
		} else if (!dialog.contains(document.activeElement)) {
			dialog.focus();
		}

		const handleCancel = (event: Event) => {
			event.preventDefault();
			if (dismissDisabledRef.current) return;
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
