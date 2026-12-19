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

export interface StepContinuationControllerOptions<TRequest> {
	prepareContinuationRequest?: (request: TRequest) => TRequest;
}

/**
 * Tracks active multi-step autofill state across SPA wizard flows.
 * Deduplicates filled step signatures and pauses on CAPTCHA, cancellation, or submission.
 */
export function createStepContinuationController<TRequest>(
	options?: StepContinuationControllerOptions<TRequest>,
): StepContinuationController<TRequest> {
	let active = false;
	let lastRequest: TRequest | null = null;
	const filledSignatures = new Set<string>();

	const markStepFilled = (signature: string) => {
		if (signature) {
			filledSignatures.add(signature);
		}
	};

	const pause = () => {
		active = false;
		lastRequest = null;
	};

	return {
		isActive: () => active,

		onFillComplete({ userInitiated, request, cancelled, hasCaptcha, preSignature, postSignature }) {
			markStepFilled(preSignature);
			markStepFilled(postSignature);

			if (cancelled || hasCaptcha) {
				pause();
				return;
			}

			if (userInitiated) {
				active = true;
				lastRequest = request;
			}
		},

		shouldContinue({ currentSignature, fieldCount, isFilling, hasCaptcha }) {
			if (!active || !lastRequest) return null;
			if (hasCaptcha) {
				pause();
				return null;
			}
			if (isFilling || fieldCount <= 0 || !currentSignature) {
				return null;
			}
			if (filledSignatures.has(currentSignature)) {
				return null;
			}
			filledSignatures.add(currentSignature);
			return options?.prepareContinuationRequest
				? options.prepareContinuationRequest(lastRequest)
				: lastRequest;
		},

		pause,
	};
}
