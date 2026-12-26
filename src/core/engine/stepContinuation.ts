export interface StepContinuationFillCompleteInput<TRequest> {
	userInitiated: boolean;
	request: TRequest;
	cancelled: boolean;
	hasCaptcha: boolean;
	preSignature: string;
	postSignature: string;
}

export interface StepContinuationCheckInput {
	currentSignature: string;
	fieldCount: number;
	isFilling: boolean;
	hasCaptcha: boolean;
}

export interface StepContinuationController<TRequest> {
	isActive: () => boolean;
	onFillComplete: (input: StepContinuationFillCompleteInput<TRequest>) => void;
	shouldContinue: (input: StepContinuationCheckInput) => TRequest | null;
	pause: () => void;
}

export const DEFAULT_STEP_CONTINUATION_IDLE_TTL_MS = 5 * 60 * 1000;

export interface StepContinuationControllerOptions<TRequest> {
	prepareContinuationRequest?: (request: TRequest) => TRequest;
	idleTtlMs?: number;
	now?: () => number;
}

/**
 * Tracks active multi-step autofill state across SPA wizard flows.
 * Tracks only the most recent step's signatures so Back-then-Forward revisits can re-fill,
 * expires after an idle TTL, and pauses on CAPTCHA, cancellation, manual edits, or submission.
 */
export function createStepContinuationController<TRequest>(
	options?: StepContinuationControllerOptions<TRequest>,
): StepContinuationController<TRequest> {
	const idleTtlMs = options?.idleTtlMs ?? DEFAULT_STEP_CONTINUATION_IDLE_TTL_MS;
	const now = options?.now ?? (() => Date.now());

	let active = false;
	let lastRequest: TRequest | null = null;
	let lastActivityAt: number | null = null;
	const lastStepSignatures = new Set<string>();

	const replaceLastStepSignatures = (...signatures: string[]) => {
		lastStepSignatures.clear();
		for (const signature of signatures) {
			if (signature) {
				lastStepSignatures.add(signature);
			}
		}
	};

	const pause = () => {
		active = false;
		lastRequest = null;
		lastActivityAt = null;
		lastStepSignatures.clear();
	};

	const isExpired = (): boolean => {
		if (!active || lastActivityAt === null) return false;
		return now() - lastActivityAt >= idleTtlMs;
	};

	return {
		isActive: () => {
			if (isExpired()) {
				pause();
			}
			return active;
		},

		onFillComplete({ userInitiated, request, cancelled, hasCaptcha, preSignature, postSignature }) {
			if (cancelled || hasCaptcha) {
				pause();
				return;
			}

			replaceLastStepSignatures(preSignature, postSignature);

			if (userInitiated) {
				active = true;
				lastRequest = request;
				lastActivityAt = now();
			} else if (active) {
				lastActivityAt = now();
			}
		},

		shouldContinue({ currentSignature, fieldCount, isFilling, hasCaptcha }) {
			if (isExpired()) {
				pause();
				return null;
			}
			if (!active || !lastRequest) return null;
			if (hasCaptcha) {
				pause();
				return null;
			}
			if (isFilling || fieldCount <= 0 || !currentSignature) {
				return null;
			}
			if (lastStepSignatures.has(currentSignature)) {
				return null;
			}
			replaceLastStepSignatures(currentSignature);
			lastActivityAt = now();
			return options?.prepareContinuationRequest
				? options.prepareContinuationRequest(lastRequest)
				: lastRequest;
		},

		pause,
	};
}
