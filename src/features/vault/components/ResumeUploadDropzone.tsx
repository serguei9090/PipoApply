import { FileUp } from "lucide-react";
import { type DragEvent, useRef, useState } from "react";
import { Button } from "../../../components/ui";

export interface ResumeUploadDropzoneProps {
	loading?: boolean;
	onFileSelected: (file: File) => void;
}

export function ResumeUploadDropzone({
	loading = false,
	onFileSelected,
}: ResumeUploadDropzoneProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	const [dragging, setDragging] = useState(false);

	const handleDrop = (event: DragEvent<HTMLDivElement>) => {
		event.preventDefault();
		setDragging(false);
		const file = event.dataTransfer.files?.[0];
		if (file) onFileSelected(file);
	};

	return (
		<div
			onDragOver={(e) => {
				e.preventDefault();
				setDragging(true);
			}}
			onDragLeave={() => setDragging(false)}
			onDrop={handleDrop}
			className={`flex flex-col items-center justify-center rounded-[var(--radius-lg)] border-2 border-dashed p-6 text-center transition-colors ${
				dragging
					? "border-brand bg-brand-soft"
					: "border-border-strong bg-surface hover:border-brand/60"
			}`}
		>
			<div className="mb-2 flex h-10 w-10 items-center justify-center rounded-[var(--radius-full)] bg-brand-soft text-brand">
				<FileUp className="h-5 w-5" />
			</div>
			<p className="text-sm font-medium text-ink">Drop a resume (.pdf or .md) here</p>
			<p className="mt-1 text-xs text-ink-muted">
				PDFs are parsed locally with pdfjs-dist and stored in IndexedDB (max 15 MB).
			</p>
			<input
				ref={inputRef}
				type="file"
				accept=".pdf,.md,.markdown,application/pdf,text/markdown"
				className="hidden"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) onFileSelected(file);
					e.target.value = "";
				}}
			/>
			<div className="mt-3">
				<Button
					variant="secondary"
					size="sm"
					disabled={loading}
					onClick={() => inputRef.current?.click()}
				>
					{loading ? "Parsing..." : "Choose File"}
				</Button>
			</div>
		</div>
	);
}
