import {
	Check,
	CircleCheck,
	Download,
	Eye,
	FilePlus2,
	FileText,
	LoaderCircle,
	MoreHorizontal,
	Paperclip,
	Pencil,
	RefreshCw,
	Trash2,
	Upload,
} from "lucide-react";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { Badge, Button, Card, Popover } from "../../../components/ui";
import type { ResumeVariant } from "../../../core/schema";

export interface VariantCardProps {
	variant: ResumeVariant;
	isActive: boolean;
	isBusy?: boolean;
	isReplacing?: boolean;
	onSetActive: (id: string) => void;
	onDelete: (variant: ResumeVariant) => void;
	onPreview?: (variant: ResumeVariant) => void;
	onDownload?: (variant: ResumeVariant) => void;
	onRename?: (variantId: string, nextName: string) => void;
	onReplaceFile?: (variant: ResumeVariant, file: File) => void;
	onAttachCoverLetter?: (variantId: string, file: File) => void;
	onRemoveCoverLetter?: (variantId: string) => void;
	onPreviewCoverLetter?: (variant: ResumeVariant) => void;
	onDownloadCoverLetter?: (variant: ResumeVariant) => void;
	moreButtonRefCallback?: (el: HTMLButtonElement | null) => void;
}

interface OverflowMenuItem {
	id: string;
	label: string;
	ariaLabel: string;
	icon: ReactNode;
	onSelect: () => void;
	danger?: boolean;
}

interface CardOverflowMenuProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	triggerAriaLabel: string;
	menuAriaLabel: string;
	disabled: boolean;
	showBusySpinner?: boolean;
	triggerRefOut?: RefObject<HTMLButtonElement | null>;
	triggerRefCallback?: (el: HTMLButtonElement | null) => void;
	items: OverflowMenuItem[];
}

function getEnabledMenuItems(menuEl: HTMLElement | null): HTMLButtonElement[] {
	if (!menuEl) return [];
	return Array.from(
		menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'),
	);
}

function CardOverflowMenu({
	open,
	onOpenChange,
	triggerAriaLabel,
	menuAriaLabel,
	disabled,
	showBusySpinner = false,
	triggerRefOut,
	triggerRefCallback,
	items,
}: CardOverflowMenuProps) {
	const menuRef = useRef<HTMLDivElement>(null);
	const initialFocusTargetRef = useRef<"first" | "last" | null>(null);

	useEffect(() => {
		if (!open) {
			initialFocusTargetRef.current = null;
			return;
		}
		const menuItems = getEnabledMenuItems(menuRef.current);
		if (menuItems.length === 0) return;
		const target =
			initialFocusTargetRef.current === "last" ? menuItems[menuItems.length - 1] : menuItems[0];
		target?.focus();
	}, [open]);

	const routineItems = items.filter((item) => !item.danger);
	const dangerItems = items.filter((item) => item.danger);

	const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
		if (disabled) return;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			initialFocusTargetRef.current = "first";
			onOpenChange(true);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			initialFocusTargetRef.current = "last";
			onOpenChange(true);
		}
	};

	const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		const menuItems = getEnabledMenuItems(menuRef.current);
		if (menuItems.length === 0) return;
		const activeIndex = menuItems.findIndex((item) => item === document.activeElement);

		if (event.key === "ArrowDown") {
			event.preventDefault();
			const nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % menuItems.length;
			menuItems[nextIndex]?.focus();
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			const prevIndex =
				activeIndex < 0
					? menuItems.length - 1
					: (activeIndex - 1 + menuItems.length) % menuItems.length;
			menuItems[prevIndex]?.focus();
		} else if (event.key === "Home") {
			event.preventDefault();
			menuItems[0]?.focus();
		} else if (event.key === "End") {
			event.preventDefault();
			menuItems[menuItems.length - 1]?.focus();
		}
	};

	const renderItem = (item: OverflowMenuItem) => (
		<button
			key={item.id}
			type="button"
			role="menuitem"
			disabled={disabled}
			aria-label={item.ariaLabel}
			onClick={() => {
				onOpenChange(false);
				item.onSelect();
			}}
			className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 ${
				item.danger
					? "text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)]"
					: "text-ink hover:bg-subtle"
			}`}
		>
			<span
				className={`shrink-0 ${item.danger ? "text-[var(--color-danger)]" : "text-ink-muted"}`}
				aria-hidden="true"
			>
				{item.icon}
			</span>
			<span className="truncate">{item.label}</span>
		</button>
	);

	return (
		<Popover
			open={open}
			onOpenChange={(nextOpen) => {
				if (nextOpen && disabled) return;
				if (nextOpen && initialFocusTargetRef.current === null) {
					initialFocusTargetRef.current = "first";
				}
				onOpenChange(nextOpen);
			}}
			align="end"
			panelClassName="w-48 p-1.5!"
			trigger={(triggerProps) => (
				<Button
					{...triggerProps}
					ref={(node) => {
						if (triggerRefOut) {
							triggerRefOut.current = node;
						}
						triggerRefCallback?.(node);
						if (typeof triggerProps.ref === "function") {
							triggerProps.ref(node);
						} else if (triggerProps.ref && "current" in triggerProps.ref) {
							(triggerProps.ref as { current: HTMLButtonElement | null }).current = node;
						}
					}}
					variant="ghost"
					size="sm"
					disabled={disabled}
					aria-haspopup="menu"
					aria-label={triggerAriaLabel}
					onKeyDown={handleTriggerKeyDown}
					className={`px-2 ${open ? "bg-subtle text-ink" : ""}`.trim()}
				>
					{showBusySpinner ? (
						<LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
					) : (
						<MoreHorizontal className="h-4 w-4" aria-hidden="true" />
					)}
				</Button>
			)}
		>
			<div ref={menuRef} role="menu" aria-label={menuAriaLabel} onKeyDown={handleMenuKeyDown}>
				{routineItems.map(renderItem)}
				{routineItems.length > 0 && dangerItems.length > 0 ? (
					<hr className="my-1 border-0 border-t border-border" />
				) : null}
				{dangerItems.map(renderItem)}
			</div>
		</Popover>
	);
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getAttachmentBadgeLabel(variant: ResumeVariant): string {
	const mime = variant.mimeType.toLowerCase();
	const lowerName = variant.fileName.toLowerCase();
	if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
		return "PDF Attached";
	}
	if (
		mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
		lowerName.endsWith(".docx")
	) {
		return "DOCX Attached";
	}
	if (mime === "text/markdown" || lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) {
		return "Markdown Attached";
	}
	return "File Attached";
}

export function VariantCard({
	variant,
	isActive,
	isBusy = false,
	isReplacing = false,
	onSetActive,
	onDelete,
	onPreview,
	onDownload,
	onRename,
	onReplaceFile,
	onAttachCoverLetter,
	onRemoveCoverLetter,
	onPreviewCoverLetter,
	onDownloadCoverLetter,
	moreButtonRefCallback,
}: VariantCardProps) {
	const renameErrorId = useId();
	const coverInputRef = useRef<HTMLInputElement>(null);
	const replaceInputRef = useRef<HTMLInputElement>(null);
	const renameInputRef = useRef<HTMLInputElement>(null);
	const moreButtonRef = useRef<HTMLButtonElement>(null);
	const wasEditingRef = useRef(false);
	const [isEditing, setIsEditing] = useState(false);
	const [draftName, setDraftName] = useState(variant.name);
	const [renameError, setRenameError] = useState<string | null>(null);
	const [resumeMenuOpen, setResumeMenuOpen] = useState(false);
	const [coverMenuOpen, setCoverMenuOpen] = useState(false);

	const isActionDisabled = isBusy || isReplacing;

	useEffect(() => {
		if (isEditing) {
			wasEditingRef.current = true;
			renameInputRef.current?.focus();
			renameInputRef.current?.select();
		} else if (wasEditingRef.current) {
			wasEditingRef.current = false;
			moreButtonRef.current?.focus();
		}
	}, [isEditing]);

	useEffect(() => {
		if (isActionDisabled) {
			setResumeMenuOpen(false);
			setCoverMenuOpen(false);
		}
	}, [isActionDisabled]);

	const startRename = () => {
		setDraftName(variant.name);
		setRenameError(null);
		setIsEditing(true);
	};

	const cancelRename = () => {
		setDraftName(variant.name);
		setRenameError(null);
		setIsEditing(false);
	};

	const commitRename = () => {
		const trimmed = draftName.trim();
		if (!trimmed) {
			setRenameError("Resume name cannot be empty.");
			renameInputRef.current?.focus();
			return;
		}
		setRenameError(null);
		setIsEditing(false);
		if (trimmed !== variant.name) {
			onRename?.(variant.id, trimmed);
		}
	};

	const canPreview = Boolean(onPreview && (variant.blobKey || variant.rawText.trim().length > 0));

	const resumeMenuItems: OverflowMenuItem[] = [];
	if (onDownload && variant.blobKey) {
		resumeMenuItems.push({
			id: "download",
			label: "Download",
			ariaLabel: `Download ${variant.name}`,
			icon: <Download className="h-3.5 w-3.5" />,
			onSelect: () => onDownload(variant),
		});
	}
	if (onRename && !isEditing) {
		resumeMenuItems.push({
			id: "rename",
			label: "Rename",
			ariaLabel: `Rename ${variant.name}`,
			icon: <Pencil className="h-3.5 w-3.5" />,
			onSelect: startRename,
		});
	}
	if (onReplaceFile) {
		resumeMenuItems.push({
			id: "replace-file",
			label: "Replace File",
			ariaLabel: `Replace file for ${variant.name}`,
			icon: <Upload className="h-3.5 w-3.5" />,
			onSelect: () => replaceInputRef.current?.click(),
		});
	}
	resumeMenuItems.push({
		id: "delete",
		label: "Delete",
		ariaLabel: `Delete ${variant.name}`,
		icon: <Trash2 className="h-3.5 w-3.5" />,
		onSelect: () => onDelete(variant),
		danger: true,
	});

	const coverLetterMenuItems: OverflowMenuItem[] = [];
	if (onDownloadCoverLetter) {
		coverLetterMenuItems.push({
			id: "download-cover-letter",
			label: "Download",
			ariaLabel: `Download cover letter for ${variant.name}`,
			icon: <Download className="h-3.5 w-3.5" />,
			onSelect: () => onDownloadCoverLetter(variant),
		});
	}
	coverLetterMenuItems.push({
		id: "replace-cover-letter",
		label: "Replace Cover Letter",
		ariaLabel: `Replace cover letter for ${variant.name}`,
		icon: <RefreshCw className="h-3.5 w-3.5" />,
		onSelect: () => coverInputRef.current?.click(),
	});
	if (onRemoveCoverLetter) {
		coverLetterMenuItems.push({
			id: "remove-cover-letter",
			label: "Remove",
			ariaLabel: `Remove cover letter from ${variant.name}`,
			icon: <Trash2 className="h-3.5 w-3.5" />,
			onSelect: () => onRemoveCoverLetter(variant.id),
			danger: true,
		});
	}

	return (
		<Card className={isActive ? "border-brand ring-1 ring-brand/30" : ""} padding="md">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex items-start gap-3 min-w-0 flex-1">
					<div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-brand-soft text-brand">
						<FileText className="h-4 w-4" />
					</div>
					<div className="min-w-0 flex-1">
						{isEditing ? (
							<div className="space-y-1">
								<div className="flex flex-wrap items-center gap-1.5">
									<input
										ref={renameInputRef}
										type="text"
										aria-label="Rename resume"
										aria-invalid={renameError ? true : undefined}
										aria-describedby={renameError ? renameErrorId : undefined}
										value={draftName}
										onChange={(e) => {
											setDraftName(e.target.value);
											if (renameError) setRenameError(null);
										}}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												e.preventDefault();
												commitRename();
											} else if (e.key === "Escape") {
												e.preventDefault();
												cancelRename();
											}
										}}
										className={`h-8 min-w-[180px] flex-1 max-w-xs rounded-[var(--radius-md)] border bg-surface px-2.5 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)] ${
											renameError ? "border-[var(--color-danger)]" : "border-border-strong"
										}`}
									/>
									<Button
										variant="primary"
										size="sm"
										leftIcon={<Check className="h-3.5 w-3.5" />}
										onClick={commitRename}
									>
										Save
									</Button>
									<Button variant="ghost" size="sm" onClick={cancelRename}>
										Cancel
									</Button>
								</div>
								{renameError ? (
									<p id={renameErrorId} role="alert" className="text-xs text-[var(--color-danger)]">
										{renameError}
									</p>
								) : null}
							</div>
						) : (
							<div className="flex items-center gap-2 flex-wrap">
								{canPreview && onPreview ? (
									<h2 className="text-sm font-semibold text-ink truncate">
										<button
											type="button"
											disabled={isActionDisabled}
											onClick={() => onPreview(variant)}
											className="text-left hover:text-brand hover:underline cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] rounded"
										>
											{variant.name}
										</button>
									</h2>
								) : (
									<h2 className="text-sm font-semibold text-ink truncate">{variant.name}</h2>
								)}
								{isActive ? (
									<Badge variant="primary" icon={<CircleCheck className="h-3 w-3" />}>
										Active Default
									</Badge>
								) : null}
								{variant.blobKey ? (
									<Badge variant="success">{getAttachmentBadgeLabel(variant)}</Badge>
								) : null}
							</div>
						)}
						<p className="mt-0.5 font-mono text-xs text-ink-muted truncate">
							{variant.fileName || "No file"} · {formatBytes(variant.fileSizeBytes)}
						</p>
						{variant.skills.length > 0 ? (
							<div className="mt-2 flex flex-wrap gap-1">
								{variant.skills.slice(0, 8).map((skill) => (
									<Badge key={skill} variant="neutral">
										{skill}
									</Badge>
								))}
								{variant.skills.length > 8 ? (
									<Badge variant="neutral">+{variant.skills.length - 8} more</Badge>
								) : null}
							</div>
						) : null}
					</div>
				</div>

				<div className="flex flex-wrap items-center gap-1 shrink-0">
					{onReplaceFile ? (
						<input
							ref={replaceInputRef}
							type="file"
							accept=".pdf,.docx,.md,.markdown,application/pdf,text/markdown"
							aria-label={`Replace file input for ${variant.name}`}
							disabled={isActionDisabled}
							className="hidden"
							onChange={(e) => {
								const file = e.target.files?.[0];
								if (file) onReplaceFile(variant, file);
								e.target.value = "";
							}}
						/>
					) : null}
					{canPreview && onPreview ? (
						<Button
							variant="ghost"
							size="sm"
							disabled={isActionDisabled}
							aria-label={`Preview ${variant.name}`}
							leftIcon={<Eye className="h-3.5 w-3.5" />}
							onClick={() => onPreview(variant)}
						>
							Preview
						</Button>
					) : null}
					{!isActive ? (
						<Button
							variant="secondary"
							size="sm"
							disabled={isActionDisabled}
							aria-label={`Set Active for ${variant.name}`}
							onClick={() => onSetActive(variant.id)}
						>
							Set Active
						</Button>
					) : null}
					<CardOverflowMenu
						open={resumeMenuOpen}
						onOpenChange={setResumeMenuOpen}
						triggerAriaLabel={`More options for ${variant.name}`}
						menuAriaLabel={`Actions for ${variant.name}`}
						disabled={isActionDisabled}
						showBusySpinner={isActionDisabled}
						triggerRefOut={moreButtonRef}
						triggerRefCallback={moreButtonRefCallback}
						items={resumeMenuItems}
					/>
				</div>
			</div>

			{onAttachCoverLetter ? (
				<div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
					<input
						ref={coverInputRef}
						type="file"
						accept=".pdf,.doc,.docx,.txt,.md,application/pdf,text/plain,text/markdown"
						aria-label={`Cover letter file input for ${variant.name}`}
						disabled={isActionDisabled}
						className="hidden"
						onChange={(e) => {
							const file = e.target.files?.[0];
							if (file) onAttachCoverLetter(variant.id, file);
							e.target.value = "";
						}}
					/>

					{variant.coverLetterBlobKey && variant.coverLetterFileName ? (
						<>
							<div className="flex items-center gap-1.5 min-w-0 text-xs text-ink-secondary">
								<Paperclip className="h-3.5 w-3.5 shrink-0 text-brand" />
								<span className="font-medium text-ink">Cover Letter:</span>
								<span className="font-mono truncate">{variant.coverLetterFileName}</span>
								<span className="text-ink-muted shrink-0">
									· {formatBytes(variant.coverLetterSizeBytes ?? 0)}
								</span>
							</div>
							<div className="flex flex-wrap items-center gap-1 shrink-0">
								{onPreviewCoverLetter ? (
									<Button
										variant="ghost"
										size="sm"
										disabled={isActionDisabled}
										aria-label={`Preview cover letter for ${variant.name}`}
										leftIcon={<Eye className="h-3.5 w-3.5" />}
										onClick={() => onPreviewCoverLetter(variant)}
									>
										Preview
									</Button>
								) : null}
								<CardOverflowMenu
									open={coverMenuOpen}
									onOpenChange={setCoverMenuOpen}
									triggerAriaLabel={`More cover letter options for ${variant.name}`}
									menuAriaLabel={`Cover letter actions for ${variant.name}`}
									disabled={isActionDisabled}
									items={coverLetterMenuItems}
								/>
							</div>
						</>
					) : (
						<Button
							variant="ghost"
							size="sm"
							disabled={isActionDisabled}
							aria-label={`Attach cover letter for ${variant.name}`}
							leftIcon={<FilePlus2 className="h-3.5 w-3.5 text-brand" />}
							onClick={() => coverInputRef.current?.click()}
						>
							+ Attach Cover Letter
						</Button>
					)}
				</div>
			) : null}
		</Card>
	);
}
