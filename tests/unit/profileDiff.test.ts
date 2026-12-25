import { describe, expect, test } from "bun:test";
import { CandidateProfileSchema } from "../../src/core/schema";
import {
	applySelectedProfileDiff,
	computeProfileDiff,
	hasPopulatedProfile,
} from "../../src/features/vault/utils/profileDiff";

function makePopulatedProfile() {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Jane",
			lastName: "Doe",
			fullName: "Jane Doe",
			email: "jane@example.com",
			phone: "555-0100",
			location: "Miami, FL",
			linkedinUrl: "https://linkedin.com/in/janedoe",
		},
		experience: [
			{
				id: "exp-1",
				company: "Acme Corp",
				title: "Senior Analyst",
				startDate: "2022",
				endDate: "Present",
			},
		],
		education: [
			{
				id: "edu-1",
				school: "State University",
				degree: "BS",
				fieldOfStudy: "Statistics",
			},
		],
	});
}

describe("profileDiff", () => {
	test("identifies empty vs populated profiles accurately", () => {
		const emptyProfile = CandidateProfileSchema.parse({});
		expect(hasPopulatedProfile(emptyProfile)).toBe(false);

		const populated = makePopulatedProfile();
		expect(hasPopulatedProfile(populated)).toBe(true);
	});

	test("computeProfileDiff detects added and changed personal fields and ignores empty or identical values", () => {
		const current = makePopulatedProfile();
		const diff = computeProfileDiff(current, {
			personal: {
				fullName: "Jane Doe", // unchanged
				email: "jane.new@example.com", // changed
				phone: "", // empty incoming should be ignored
				githubUrl: "https://github.com/janedoe", // added
			},
		});

		expect(diff.isPopulatedProfile).toBe(true);
		expect(diff.hasChanges).toBe(true);
		expect(diff.personalDiffs).toEqual([
			{
				key: "email",
				label: "Email",
				currentValue: "jane@example.com",
				incomingValue: "jane.new@example.com",
				kind: "changed",
			},
			{
				key: "githubUrl",
				label: "GitHub URL",
				currentValue: "",
				incomingValue: "https://github.com/janedoe",
				kind: "added",
			},
		]);
		expect(diff.experienceDiff.hasChanges).toBe(false);
		expect(diff.educationDiff.hasChanges).toBe(false);
	});

	test("computeProfileDiff detects experience and education section diffs", () => {
		const current = makePopulatedProfile();
		const diff = computeProfileDiff(current, {
			experience: [
				{
					id: "exp-new-1",
					company: "Beta Studios",
					title: "Lead Data Analyst",
					location: "Remote",
					startDate: "2024",
					endDate: "Present",
					current: true,
					summary: "",
					bullets: [],
				},
			],
			education: [
				{
					id: "edu-new-1",
					school: "State University",
					degree: "PhD",
					fieldOfStudy: "Mathematics",
					startDate: "",
					endDate: "2021",
					gpa: "",
				},
			],
		});

		expect(diff.hasChanges).toBe(true);
		expect(diff.experienceDiff.hasChanges).toBe(true);
		expect(diff.experienceDiff.currentCount).toBe(1);
		expect(diff.experienceDiff.incomingCount).toBe(1);
		expect(diff.educationDiff.hasChanges).toBe(true);
		expect(diff.educationDiff.incomingPreview[0]).toContain("PhD in Mathematics");
	});

	test("computeProfileDiff reports no changes when incoming patch matches current profile", () => {
		const current = makePopulatedProfile();
		const diff = computeProfileDiff(current, {
			personal: {
				fullName: "Jane Doe",
				email: "jane@example.com",
			},
			experience: current.experience,
			education: current.education,
		});

		expect(diff.hasChanges).toBe(false);
		expect(diff.personalDiffs).toHaveLength(0);
		expect(diff.experienceDiff.hasChanges).toBe(false);
		expect(diff.educationDiff.hasChanges).toBe(false);
	});

	test("applySelectedProfileDiff applies only selected fields and sections without mutating original", () => {
		const current = makePopulatedProfile();
		const incoming = {
			personal: {
				email: "jane.new@example.com",
				phone: "555-9999",
				githubUrl: "https://github.com/janedoe",
			},
			experience: [
				{
					id: "exp-new-1",
					company: "Beta Studios",
					title: "Lead Data Analyst",
					location: "Remote",
					startDate: "2024",
					endDate: "Present",
					current: true,
					summary: "",
					bullets: [],
				},
			],
			education: [
				{
					id: "edu-new-1",
					school: "Tech Institute",
					degree: "MS",
					fieldOfStudy: "Data Science",
					startDate: "",
					endDate: "2022",
					gpa: "",
				},
			],
		};

		const updated = applySelectedProfileDiff(current, incoming, {
			personalKeys: ["githubUrl"],
			replaceExperience: true,
			replaceEducation: false,
		});

		// Selected personal field applied; unselected personal fields preserved
		expect(updated.personal.githubUrl).toBe("https://github.com/janedoe");
		expect(updated.personal.email).toBe("jane@example.com");
		expect(updated.personal.phone).toBe("555-0100");

		// Experience replaced; education preserved
		expect(updated.experience).toHaveLength(1);
		expect(updated.experience[0]?.company).toBe("Beta Studios");
		expect(updated.education[0]?.school).toBe("State University");

		// Original profile was not mutated
		expect(current.personal.githubUrl).toBe("");
		expect(current.experience[0]?.company).toBe("Acme Corp");
	});

	test("computeProfileDiff returns full experience and education preview arrays without 3-item truncation", () => {
		const current = CandidateProfileSchema.parse({
			experience: Array.from({ length: 5 }, (_, idx) => ({
				id: `cur-exp-${idx + 1}`,
				company: `Current Co ${idx + 1}`,
				title: `Role ${idx + 1}`,
				startDate: `${2018 + idx}`,
				endDate: `${2019 + idx}`,
			})),
			education: Array.from({ length: 4 }, (_, idx) => ({
				id: `cur-edu-${idx + 1}`,
				school: `Current School ${idx + 1}`,
				degree: "BS",
				fieldOfStudy: `Major ${idx + 1}`,
			})),
		});

		const diff = computeProfileDiff(current, {
			experience: Array.from({ length: 6 }, (_, idx) => ({
				id: `inc-exp-${idx + 1}`,
				company: `Incoming Co ${idx + 1}`,
				title: `New Role ${idx + 1}`,
				location: "Remote",
				startDate: `${2019 + idx}`,
				endDate: `${2020 + idx}`,
				current: idx === 5,
				summary: "",
				bullets: [],
			})),
			education: Array.from({ length: 5 }, (_, idx) => ({
				id: `inc-edu-${idx + 1}`,
				school: `Incoming School ${idx + 1}`,
				degree: "MS",
				fieldOfStudy: `Field ${idx + 1}`,
				startDate: "",
				endDate: `${2020 + idx}`,
				gpa: "",
			})),
		});

		expect(diff.experienceDiff.currentCount).toBe(5);
		expect(diff.experienceDiff.incomingCount).toBe(6);
		expect(diff.experienceDiff.currentPreview).toHaveLength(5);
		expect(diff.experienceDiff.incomingPreview).toHaveLength(6);
		expect(diff.experienceDiff.currentPreview[4]).toContain("Role 5 @ Current Co 5");
		expect(diff.experienceDiff.incomingPreview[5]).toContain("New Role 6 @ Incoming Co 6");

		expect(diff.educationDiff.currentCount).toBe(4);
		expect(diff.educationDiff.incomingCount).toBe(5);
		expect(diff.educationDiff.currentPreview).toHaveLength(4);
		expect(diff.educationDiff.incomingPreview).toHaveLength(5);
		expect(diff.educationDiff.currentPreview[3]).toContain("Current School 4");
		expect(diff.educationDiff.incomingPreview[4]).toContain("Incoming School 5");
	});
});
