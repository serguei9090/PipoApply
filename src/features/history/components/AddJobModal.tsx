import { useEffect, useRef, useState } from "react";
import { Button, Input, Modal, Select, Textarea } from "../../../components/ui";
import {
	type ApplicationHistoryEntry,
	type ApplicationStatus,
	type AtsPlatform,
	AtsPlatformSchema,
} from "../../../core/schema";
import { getAtsPlatformLabel } from "../../../core/ui";
import {
	buildRoleFingerprint,
	extractJobKey,
	isSafeHttpUrl,
	normalizeCanonicalUrl,
} from "../utils/historyDedup";

const ATS_PLATFORM_OPTIONS: Array<{ value: AtsPlatform; label: string }> =
	AtsPlatformSchema.options.map((platform) => ({
		value: platform,
		label: getAtsPlatformLabel(platform),
	}));

interface AddJobFormState {
	company: string;
	role: string;
	url: string;
	atsPlatform: AtsPlatform;
	status: ApplicationStatus;
	resumeVariantId: string;
	notes: string;
}

const INITIAL_ADD_JOB_FORM: AddJobFormState = {
	company: "",
	role: "",
	url: "",
	atsPlatform: "custom",
	status: "saved",
	resumeVariantId: "",
	notes: "",
};

export interface AddJobModalProps {
	open: boolean;
	statusOptions: Array<{ value: ApplicationStatus; label: string }>;
	resumeOptions: Array<{ value: string; label: string }>;
	onClose: () => void;
	onCreateJob: (entry: ApplicationHistoryEntry) => Promise<boolean>;
}

export function AddJobModal({
	open,
	statusOptions,
	resumeOptions,
	onClose,
	onCreateJob,
}: AddJobModalProps) {
	const companyInputRef = useRef<HTMLInputElement>(null);
	const roleInputRef = useRef<HTMLInputElement>(null);
	const urlInputRef = useRef<HTMLInputElement>(null);
	const submittingRef = useRef(false);
	const [addForm, setAddForm] = useState<AddJobFormState>(INITIAL_ADD_JOB_FORM);
	const [addErrors, setAddErrors] = useState<{ company?: string; role?: string; url?: string }>({});
	const [submitting, setSubmitting] = useState(false);

	useEffect(() => {
		if (open) {
			setAddForm(INITIAL_ADD_JOB_FORM);
			setAddErrors({});
			setSubmitting(false);
			submittingRef.current = false;
		}
	}, [open]);

	const handleSubmit = async () => {
		if (submittingRef.current) return;
		const company = addForm.company.trim();
		const role = addForm.role.trim();
		const rawUrl = addForm.url.trim();
		const nextErrors: { company?: string; role?: string; url?: string } = {};
		if (!company) {
			nextErrors.company = "Company is required.";
		}
		if (!role) {
			nextErrors.role = "Role is required.";
		}
		if (rawUrl && !isSafeHttpUrl(rawUrl)) {
			nextErrors.url = "Enter a valid http:// or https:// URL.";
		}
		if (nextErrors.company || nextErrors.role || nextErrors.url) {
			setAddErrors(nextErrors);
			if (nextErrors.company) {
				companyInputRef.current?.focus();
			} else if (nextErrors.role) {
				roleInputRef.current?.focus();
			} else if (nextErrors.url) {
				urlInputRef.current?.focus();
			}
			return;
		}

		const canonicalUrl = rawUrl ? normalizeCanonicalUrl(rawUrl) : "";
		const extracted = rawUrl
			? extractJobKey(rawUrl)
			: { atsPlatform: "custom" as const, jobKey: "" };
		const atsPlatform =
			addForm.atsPlatform !== "custom" ? addForm.atsPlatform : extracted.atsPlatform;
		const now = new Date().toISOString();

		const newEntry: ApplicationHistoryEntry = {
			id: crypto.randomUUID(),
			canonicalUrl,
			rawUrl,
			jobKey: extracted.jobKey,
			roleFingerprint: buildRoleFingerprint(company, role),
			company,
			role,
			atsPlatform,
			resumeVariantId: addForm.resumeVariantId || null,
			status: addForm.status,
			createdAt: now,
			updatedAt: now,
			notes: addForm.notes.trim(),
			jobDescription: "",
			matchScore: null,
		};

		submittingRef.current = true;
		setSubmitting(true);
		try {
			const created = await onCreateJob(newEntry);
			if (created) {
				setAddForm(INITIAL_ADD_JOB_FORM);
				setAddErrors({});
				onClose();
			}
		} catch {
			// Caller handles error reporting; keep modal open and form values intact for retry.
		} finally {
			submittingRef.current = false;
			setSubmitting(false);
		}
	};

	return (
		<Modal
			open={open}
			title="Add Job"
			onClose={onClose}
			dismissDisabled={submitting}
			initialFocusRef={companyInputRef}
			footer={
				<>
					<Button variant="secondary" size="sm" disabled={submitting} onClick={onClose}>
						Cancel
					</Button>
					<Button
						type="submit"
						form="add-job-form"
						variant="primary"
						size="sm"
						disabled={submitting}
						aria-busy={submitting || undefined}
					>
						{submitting ? "Saving..." : "Save Job"}
					</Button>
				</>
			}
		>
			<form
				id="add-job-form"
				noValidate
				className="space-y-3"
				onSubmit={(e) => {
					e.preventDefault();
					void handleSubmit();
				}}
			>
				<Input
					ref={companyInputRef}
					label="Company"
					required
					placeholder="e.g. Stripe"
					value={addForm.company}
					error={addErrors.company}
					onChange={(e) => {
						setAddForm((prev) => ({ ...prev, company: e.target.value }));
						if (addErrors.company) {
							setAddErrors((prev) => ({ ...prev, company: undefined }));
						}
					}}
				/>
				<Input
					ref={roleInputRef}
					label="Role"
					required
					placeholder="e.g. Senior Frontend Engineer"
					value={addForm.role}
					error={addErrors.role}
					onChange={(e) => {
						setAddForm((prev) => ({ ...prev, role: e.target.value }));
						if (addErrors.role) {
							setAddErrors((prev) => ({ ...prev, role: undefined }));
						}
					}}
				/>
				<Input
					ref={urlInputRef}
					label="Job URL"
					placeholder="https://boards.greenhouse.io/..."
					value={addForm.url}
					error={addErrors.url}
					onChange={(e) => {
						setAddForm((prev) => ({ ...prev, url: e.target.value }));
						if (addErrors.url) {
							setAddErrors((prev) => ({ ...prev, url: undefined }));
						}
					}}
				/>
				<div className="grid grid-cols-2 gap-3">
					<Select
						label="Platform"
						value={addForm.atsPlatform}
						options={ATS_PLATFORM_OPTIONS}
						onChange={(e) =>
							setAddForm((prev) => ({ ...prev, atsPlatform: e.target.value as AtsPlatform }))
						}
					/>
					<Select
						label="Status"
						value={addForm.status}
						options={statusOptions}
						onChange={(e) =>
							setAddForm((prev) => ({ ...prev, status: e.target.value as ApplicationStatus }))
						}
					/>
				</div>
				<Select
					label="Linked Resume"
					value={addForm.resumeVariantId}
					options={resumeOptions}
					onChange={(e) => setAddForm((prev) => ({ ...prev, resumeVariantId: e.target.value }))}
				/>
				<Textarea
					label="Notes"
					rows={3}
					placeholder="Referral contact, compensation band, or follow-up dates..."
					value={addForm.notes}
					onChange={(e) => setAddForm((prev) => ({ ...prev, notes: e.target.value }))}
				/>
			</form>
		</Modal>
	);
}
