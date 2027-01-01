import { useRef, useState } from "react";
import { ATTACHMENT_ACCEPT, formatFileSize, MAX_ATTACHMENTS, validateAddedAttachments } from "../lib/attachments.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { formatMessage } from "../lib/i18n/types.ts";
import { FileText, Paperclip, X } from "./icons.tsx";

interface AttachmentPickerProps {
  files: readonly File[];
  onChange: (files: File[]) => void;
  className?: string;
}

/** Inline file picker + removable file chips for bug and feature composers. */
export function AttachmentPicker({ files, onChange, className = "mt-3" }: AttachmentPickerProps) {
  const m = useWidgetMessages();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const atLimit = files.length >= MAX_ATTACHMENTS;

  const handleFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const result = validateAddedAttachments(files, Array.from(list), {
      unsupportedType: (name) => formatMessage(m.attachmentUnsupportedType, { name }),
      fileTooLarge: (name) => formatMessage(m.attachmentFileTooLarge, { name }),
      tooManyFiles: (max) => formatMessage(m.attachmentTooManyFiles, { max }),
      totalTooLarge: () => m.attachmentTotalTooLarge,
    });
    setError(result.error);
    if (result.files.length !== files.length) {
      onChange(result.files);
    }
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleRemove = (index: number) => {
    setError(null);
    onChange(files.filter((_, i) => i !== index));
  };

  return (
    <div className={className}>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ATTACHMENT_ACCEPT}
        aria-label={m.attachFiles}
        // The button below opens it: a second, unseen tab stop helps no one.
        tabIndex={-1}
        onChange={(e) => handleFiles(e.target.files)}
        className="sr-only"
      />
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={atLimit}
          onClick={() => inputRef.current?.click()}
          className="inline-flex min-h-7 pointer-coarse:min-h-[44px] items-center gap-1.5 rounded-lg border border-interactive bg-background px-2.5 py-1 text-xs text-emphasis focus-ring hover:bg-interactive-hover active:bg-interactive-hover disabled:cursor-not-allowed disabled:opacity-60 disabled:text-muted disabled:hover:bg-background disabled:active:bg-background"
        >
          <Paperclip className="h-3.5 w-3.5 shrink-0" />
          <span>{m.attachFiles}</span>
        </button>
        <span className="text-xs text-muted">{formatMessage(m.attachFilesHint, { max: MAX_ATTACHMENTS })}</span>
      </div>

      {error && (
        <p role="alert" aria-live="assertive" className="mt-2 text-xs text-error">
          {error}
        </p>
      )}

      {files.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5" aria-label={m.attachedFilesLabel}>
          {files.map((file, index) => (
            <li
              key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
              className="flex items-center justify-between gap-2 rounded-lg border border-default bg-background px-2.5 py-1"
            >
              <div className="flex min-w-0 items-center gap-2">
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                <span className="truncate text-xs text-default" title={file.name}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-muted">{formatFileSize(file.size)}</span>
              </div>
              <button
                type="button"
                aria-label={formatMessage(m.removeAttachment, { name: file.name })}
                onClick={() => handleRemove(index)}
                className="flex h-6 w-6 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] shrink-0 items-center justify-center rounded-md text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
