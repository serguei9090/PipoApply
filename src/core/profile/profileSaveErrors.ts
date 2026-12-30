import { ZodError } from "zod";

export function toFriendlyZodIssueMessage(path: string, issue: ZodError["issues"][number]): string {
	if (issue.code === "custom" && issue.message.trim().length > 0) {
		return issue.message;
	}
	if (path === "personal.email") {
		return "Enter a valid email address.";
	}
	if (
		path === "personal.linkedinUrl" ||
		path === "personal.githubUrl" ||
		path === "personal.portfolioUrl" ||
		path === "personal.websiteUrl"
	) {
		return "Enter a valid URL starting with http:// or https://.";
	}
	return "Enter a valid value for this field.";
}

export function mapZodErrorToProfileFieldErrors(error: ZodError): Record<string, string> {
	const errors: Record<string, string> = {};
	for (const issue of error.issues) {
		const path = issue.path.map(String).join(".");
		if (!path || errors[path]) continue;
		errors[path] = toFriendlyZodIssueMessage(path, issue);
	}
	return errors;
}

export function formatProfileSaveError(error: unknown): string {
	if (error instanceof ZodError) {
		return "Some profile fields are invalid. Please review the highlighted entries and try saving again.";
	}
	if (error instanceof Error && /quota/i.test(error.message)) {
		return "Browser storage is full. Free up space and try saving your profile again.";
	}
	return "Couldn't save your profile. Your edits are still here — please try again.";
}
