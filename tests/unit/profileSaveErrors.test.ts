import { describe, expect, it } from "bun:test";
import { ZodError, type ZodIssue } from "zod";
import {
	formatProfileSaveError,
	mapZodErrorToProfileFieldErrors,
	toFriendlyZodIssueMessage,
} from "../../src/core/profile/profileSaveErrors";

describe("profileSaveErrors", () => {
	describe("formatProfileSaveError", () => {
		it("returns validation guidance copy for ZodError instances", () => {
			const error = new ZodError([
				{
					code: "custom",
					path: ["personal", "email"],
					message: "Enter a valid email address.",
				},
			]);

			expect(formatProfileSaveError(error)).toBe(
				"Some profile fields are invalid. Please review the highlighted entries and try saving again.",
			);
		});

		it("returns storage full copy for quota errors regardless of casing", () => {
			expect(formatProfileSaveError(new Error("QUOTA_BYTES quota exceeded"))).toBe(
				"Browser storage is full. Free up space and try saving your profile again.",
			);
			expect(formatProfileSaveError(new Error("QuotaExceededError"))).toBe(
				"Browser storage is full. Free up space and try saving your profile again.",
			);
		});

		it("returns generic fallback copy for non-quota errors and non-Error values", () => {
			const expected = "Couldn't save your profile. Your edits are still here — please try again.";

			expect(formatProfileSaveError(new Error("Storage write failed"))).toBe(expected);
			expect(formatProfileSaveError("quota")).toBe(expected);
			expect(formatProfileSaveError(null)).toBe(expected);
			expect(formatProfileSaveError(undefined)).toBe(expected);
			expect(formatProfileSaveError({ message: "quota" })).toBe(expected);
		});
	});

	describe("toFriendlyZodIssueMessage", () => {
		it("preserves non-empty custom issue messages", () => {
			const issue: ZodIssue = {
				code: "custom",
				path: ["personal", "email"],
				message: "Work email must use a company domain.",
			};

			expect(toFriendlyZodIssueMessage("personal.email", issue)).toBe(
				"Work email must use a company domain.",
			);
		});

		it("falls back to field-specific defaults when custom issue messages are empty or whitespace-only", () => {
			const blankEmailIssue: ZodIssue = {
				code: "custom",
				path: ["personal", "email"],
				message: "   \t\n ",
			};
			const blankUrlIssue: ZodIssue = {
				code: "custom",
				path: ["personal", "linkedinUrl"],
				message: "",
			};
			const blankOtherIssue: ZodIssue = {
				code: "custom",
				path: ["personal", "firstName"],
				message: "   ",
			};

			expect(toFriendlyZodIssueMessage("personal.email", blankEmailIssue)).toBe(
				"Enter a valid email address.",
			);
			expect(toFriendlyZodIssueMessage("personal.linkedinUrl", blankUrlIssue)).toBe(
				"Enter a valid URL starting with http:// or https://.",
			);
			expect(toFriendlyZodIssueMessage("personal.firstName", blankOtherIssue)).toBe(
				"Enter a valid value for this field.",
			);
		});

		it("returns email, URL, and generic fallback messages for non-custom issues", () => {
			const nonCustomIssue: ZodIssue = {
				code: "invalid_string",
				validation: "email",
				path: ["personal", "email"],
				message: "Invalid email",
			};

			expect(toFriendlyZodIssueMessage("personal.email", nonCustomIssue)).toBe(
				"Enter a valid email address.",
			);

			const urlPaths = [
				"personal.linkedinUrl",
				"personal.githubUrl",
				"personal.portfolioUrl",
				"personal.websiteUrl",
			];
			for (const urlPath of urlPaths) {
				expect(
					toFriendlyZodIssueMessage(urlPath, {
						code: "invalid_string",
						validation: "url",
						path: urlPath.split("."),
						message: "Invalid url",
					}),
				).toBe("Enter a valid URL starting with http:// or https://.");
			}

			expect(
				toFriendlyZodIssueMessage("experience.0.company", {
					code: "invalid_type",
					expected: "string",
					received: "number",
					path: ["experience", 0, "company"],
					message: "Expected string, received number",
				}),
			).toBe("Enter a valid value for this field.");
		});
	});

	describe("mapZodErrorToProfileFieldErrors", () => {
		it("maps dot-joined paths for email, URL, and nested fields while skipping empty paths", () => {
			const error = new ZodError([
				{
					code: "custom",
					path: [],
					message: "Root-level issue should be ignored",
				},
				{
					code: "invalid_string",
					validation: "email",
					path: ["personal", "email"],
					message: "Invalid email",
				},
				{
					code: "invalid_string",
					validation: "url",
					path: ["personal", "githubUrl"],
					message: "Invalid url",
				},
				{
					code: "custom",
					path: ["personal", "portfolioUrl"],
					message: "Use your public portfolio link.",
				},
				{
					code: "invalid_type",
					expected: "string",
					received: "undefined",
					path: ["experience", 0, "title"],
					message: "Required",
				},
			]);

			expect(mapZodErrorToProfileFieldErrors(error)).toEqual({
				"personal.email": "Enter a valid email address.",
				"personal.githubUrl": "Enter a valid URL starting with http:// or https://.",
				"personal.portfolioUrl": "Use your public portfolio link.",
				"experience.0.title": "Enter a valid value for this field.",
			});
		});

		it("preserves the first issue when multiple issues target the same path", () => {
			const error = new ZodError([
				{
					code: "custom",
					path: ["personal", "linkedinUrl"],
					message: "First LinkedIn error",
				},
				{
					code: "custom",
					path: ["personal", "linkedinUrl"],
					message: "Second LinkedIn error",
				},
				{
					code: "custom",
					path: ["personal", "email"],
					message: "   ",
				},
				{
					code: "custom",
					path: ["personal", "email"],
					message: "Later custom email error",
				},
			]);

			expect(mapZodErrorToProfileFieldErrors(error)).toEqual({
				"personal.linkedinUrl": "First LinkedIn error",
				"personal.email": "Enter a valid email address.",
			});
		});
	});
});
