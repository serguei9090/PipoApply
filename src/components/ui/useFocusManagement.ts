import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

export type FocusCandidate =
	| HTMLElement
	| null
	| undefined
	| RefObject<HTMLElement | null>
	| (() => HTMLElement | null | undefined);

export interface FocusElementOptions {
	preventScroll?: boolean;
}

export interface UseTransitionFocusOptions {
	targetRef?: RefObject<HTMLElement | null>;
	resolveTarget?: () => HTMLElement | null | undefined;
	transitionKey?: unknown;
	preventScroll?: boolean;
}

export interface UseTransitionFocusResult {
	requestFocus: () => void;
	cancelPendingFocus: () => void;
}

export interface UseRemovalFocusOptions {
	preventScroll?: boolean;
}

export interface UseRemovalFocusResult {
	scheduleFocus: (resolveCandidates: () => FocusCandidate[]) => void;
	cancelPendingFocus: () => void;
}

function isElementDisabled(element: HTMLElement): boolean {
	if (element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true") {
		return true;
	}
	return "disabled" in element && Boolean((element as HTMLButtonElement).disabled);
}

function isElementHiddenOrInert(element: HTMLElement): boolean {
	let current: HTMLElement | null = element;
	while (current) {
		if (
			current.hidden ||
			current.hasAttribute("hidden") ||
			current.hasAttribute("inert") ||
			current.getAttribute("aria-hidden") === "true"
		) {
			return true;
		}
		current = current.parentElement;
	}
	return false;
}

function unwrapFocusCandidate(candidate: FocusCandidate): HTMLElement | null {
	if (!candidate) return null;
	if (typeof candidate === "function") {
		return candidate() ?? null;
	}
	if ("current" in candidate) {
		return candidate.current ?? null;
	}
	return candidate;
}

export function focusElementSafely(
	element: HTMLElement | null | undefined,
	options?: FocusElementOptions,
): boolean {
	if (!element || !element.isConnected) return false;
	if (isElementDisabled(element) || isElementHiddenOrInert(element)) return false;
	if (typeof element.focus !== "function") return false;
	try {
		if (options?.preventScroll) {
			element.focus({ preventScroll: true });
		} else {
			element.focus();
		}
	} catch {
		element.focus();
	}
	return true;
}

export function getAdjacentIndexAfterRemoval(
	removedIndex: number,
	remainingLength: number,
): number | null {
	if (remainingLength <= 0) return null;
	if (removedIndex < 0) return 0;
	return Math.min(removedIndex, remainingLength - 1);
}

export function focusFirstValidTarget(
	candidates: readonly FocusCandidate[],
	options?: FocusElementOptions,
): boolean {
	for (const candidate of candidates) {
		const element = unwrapFocusCandidate(candidate);
		if (focusElementSafely(element, options)) {
			return true;
		}
	}
	return false;
}

export function useTransitionFocus({
	targetRef,
	resolveTarget,
	transitionKey,
	preventScroll = false,
}: UseTransitionFocusOptions): UseTransitionFocusResult {
	const [requestId, setRequestId] = useState(0);
	const pendingRef = useRef(false);
	const targetRefLatest = useRef(targetRef);
	targetRefLatest.current = targetRef;
	const resolveTargetRef = useRef(resolveTarget);
	resolveTargetRef.current = resolveTarget;
	const preventScrollRef = useRef(preventScroll);
	preventScrollRef.current = preventScroll;

	const requestFocus = useCallback(() => {
		pendingRef.current = true;
		setRequestId((prev) => prev + 1);
	}, []);

	const cancelPendingFocus = useCallback(() => {
		pendingRef.current = false;
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: transitionKey intentionally retriggers focus check while pending
	useEffect(() => {
		if (requestId === 0 || !pendingRef.current) return;
		const target = resolveTargetRef.current?.() ?? targetRefLatest.current?.current ?? null;
		if (focusElementSafely(target, { preventScroll: preventScrollRef.current })) {
			pendingRef.current = false;
		}
	}, [requestId, transitionKey]);

	return {
		requestFocus,
		cancelPendingFocus,
	};
}

export function useRemovalFocus(options?: UseRemovalFocusOptions): UseRemovalFocusResult {
	const [requestId, setRequestId] = useState(0);
	const pendingResolverRef = useRef<(() => FocusCandidate[]) | null>(null);
	const preventScrollRef = useRef(options?.preventScroll ?? false);
	preventScrollRef.current = options?.preventScroll ?? false;

	const scheduleFocus = useCallback((resolveCandidates: () => FocusCandidate[]) => {
		pendingResolverRef.current = resolveCandidates;
		setRequestId((prev) => prev + 1);
	}, []);

	const cancelPendingFocus = useCallback(() => {
		pendingResolverRef.current = null;
	}, []);

	useEffect(() => {
		if (requestId === 0 || !pendingResolverRef.current) return;
		const resolveCandidates = pendingResolverRef.current;
		pendingResolverRef.current = null;
		focusFirstValidTarget(resolveCandidates(), {
			preventScroll: preventScrollRef.current,
		});
	}, [requestId]);

	return {
		scheduleFocus,
		cancelPendingFocus,
	};
}
