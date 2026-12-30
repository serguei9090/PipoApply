import { FileUp, LoaderCircle, Sparkles } from "lucide-react";
import { type DragEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { Button, Checkbox, LiveStatus } from "../../../components/ui";

export interface ResumeUploadDropzoneProps {
	loading?: boolean;
	aiConfigured?: boolean;
	enhanceWithAi?: boolean;
	onEnhanceWithAiChange?: (next: boolean) => void;
	onFileSelected: (file: File) => void;
	uploadButtonRef?: RefObject<HTMLButtonElement | null>;
}

export function ResumeUploadDropzone({
	loading = false,
	aiConfigured = false,
	enhanceWithAi = false,
	onEnhanceWithAiChange,
	onFileSelected,
	uploadButtonRef,
}: ResumeUploadDropzoneProps) {
	const idPrefix = useId();
	const formatsId = `${idPrefix}-formats`;
	const limitsId = `${idPrefix}-limits`;
	const describedBy = `${formatsId} ${limitsId}`;
	const inputRef = useRef<HTMLInputElement>(null);
	const wasLoadingRef = useRef(loading);
	const [dragging, setDragging] = useState(false);
	const [statusMessage, setStatusMessage] = useState("");

	useEffect(() => {
		if (loading) {
			wasLoadingRef.current = true;
			setStatusMessage(
				enhanceWithAi ? "Parsing & enhancing resume with AI..." : "Parsing resume...",
			);
			return;
		}
		if (wasLoadingRef.current) {
			wasLoadingRef.current = false;
			setStatusMessage("Resume parsing complete.");
		}
	}, [loading, enhanceWithAi]);

	const handleDrop = (event: DragEvent<HTMLDivElement>) => {
		event.preventDefault();
		setDragging(false);
		if (loading) return;
		const file = event.dataTransfer.files?.[0];
		if (file) onFileSelected(file);
	};

	return (
		<div
			onDragOver={(e) => {
				e.preventDefault();
				if (!loading) setDragging(true);
			}}
			onDragLeave={() => setDragging(false)}
			onDrop={handleDrop}
			className={`flex flex-col items-center justify-center rounded-[var(--radius-lg)] border-2 border-dashed p-6 text-center transition-colors ${
				dragging
					? "border-brand bg-brand-soft"
					: "border-border-strong bg-surface hover:border-brand/60"
			}`}
		>
			<LiveStatus message={statusMessage} politeness="polite" />
			<div
				className={`mb-2 flex h-10 w-10 items-center justify-center rounded-[var(--radius-full)] ${
					loading && enhanceWithAi
						? "bg-[var(--color-ai-soft)] text-[var(--color-ai)]"
						: "bg-brand-soft text-brand"
				}`}
			>
				{loading ? (
					<LoaderCircle className="h-5 w-5 animate-spin" />
				) : (
					<FileUp className="h-5 w-5" />
				)}
			</div>
			<p id={formatsId} className="text-sm font-medium text-ink">
				{loading
					? enhanceWithAi
						? "Parsing & enhancing resume with AI..."
						: "Parsing resume..."
					: "Drop a resume (.pdf, .docx, or .md) here"}
			</p>
			<p id={limitsId} className="mt-1 text-xs text-ink-muted">
				DOCX, Markdown, and PDFs are read on this device and saved privately in your browser (max 15
				MB).
			</p>
			<input
				ref={inputRef}
				type="file"
				aria-label="Upload resume file"
				aria-describedby={describedBy}
				accept=".pdf,.docx,.md,.markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown"
				className="hidden"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) onFileSelected(file);
					e.target.value = "";
				}}
			/>
			<div className="mt-3 flex flex-col items-center gap-2.5">
				<Button
					ref={uploadButtonRef}
					variant="secondary"
					size="sm"
					disabled={loading}
					aria-describedby={describedBy}
					leftIcon={loading ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : undefined}
					onClick={() => inputRef.current?.click()}
				>
					{loading ? "Parsing..." : "Choose File"}
				</Button>
				{aiConfigured && onEnhanceWithAiChange ? (
					<Checkbox
						checked={enhanceWithAi}
						disabled={loading}
						accent="ai"
						onChange={(e) => onEnhanceWithAiChange(e.target.checked)}
						className="text-xs font-medium text-ink-secondary select-none"
						label={
							<span className="inline-flex items-center gap-1.5">
								<Sparkles
									className="h-3.5 w-3.5 shrink-0 text-[var(--color-ai)]"
									aria-hidden="true"
								/>
								<span>Enhance with AI (extract structured fields via configured provider)</span>
							</span>
						}
					/>
				) : null}
			</div>
		</div>
	);
}
