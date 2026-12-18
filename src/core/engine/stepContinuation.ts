import type { AtsPlatform } from "../schema";

export const MULTI_STEP_ATS_PLATFORMS: ReadonlySet<AtsPlatform> = new Set<AtsPlatform>([
	"workday",
	"icims",
	"taleo",
	"smartrecruiters",
	"workable",
	"bamboohr",
	"rippling",
]);

export interface StepContinuationFillCompleteInput<TRequest> {
	atsPlatform: AtsPlatform;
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
	hasFilledSignature: (signature: string) => boolean;
	markStepFilled: (signature: string) => void;
	onFillComplete: (input: StepContinuationFillCompleteInput<TRequest>) => void;
	shouldContinue: (input: StepContinuationCheckInput) => TRequest | null;
	pause: () => void;
}

/**
 * Tracks active multi-step autofill state for supported multipage ATS flows.
 * Deduplicates filled step signatures and pauses on CAPTCHA, cancellation, or submission.
 */
export function createStepContinuationController<TRequest>(): StepContinuationController<TRequest> {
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

		hasFilledSignature: (signature: string) => filledSignatures.has(signature),

		markStepFilled,

		onFillComplete({
			atsPlatform,
			userInitiated,
			request,
			cancelled,
			hasCaptcha,
			preSignature,
			postSignature,
		}) {
			markStepFilled(preSignature);
			markStepFilled(postSignature);

			if (cancelled || hasCaptcha) {
				pause();
				return;
			}

			if (!MULTI_STEP_ATS_PLATFORMS.has(atsPlatform)) {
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
			return lastRequest;
		},

		pause,
	};
}
