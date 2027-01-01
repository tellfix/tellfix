export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const ALLOWED_ATTACHMENT_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "pdf",
  "txt",
  "json",
  "har",
  "csv",
  "log",
  "zip",
  "doc",
  "docx",
  "mp4",
]);

export const ATTACHMENT_ACCEPT = Array.from(ALLOWED_ATTACHMENT_EXTENSIONS, (ext) => `.${ext}`).join(",");

/** Format a byte count into a compact human-readable label (e.g. `640 KB`, `1.4 MB`). */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(1))} MB`;
}

function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? name
        .slice(dot + 1)
        .trim()
        .toLowerCase()
    : "";
}

export interface AttachmentErrorMessages {
  unsupportedType: (name: string) => string;
  fileTooLarge: (name: string) => string;
  tooManyFiles: (max: number) => string;
  totalTooLarge: () => string;
}

const DEFAULT_ATTACHMENT_ERRORS: AttachmentErrorMessages = {
  unsupportedType: (name) =>
    `"${name}" is not a supported file type. Allowed: PNG, JPEG, WebP, GIF, PDF, TXT, JSON, HAR, CSV, LOG, ZIP, DOC, DOCX, MP4.`,
  fileTooLarge: (name) => `"${name}" exceeds the 10 MB per-file limit.`,
  tooManyFiles: (max) => `You can attach up to ${max} files.`,
  totalTooLarge: () => "Total attachments cannot exceed 25 MB.",
};

/** Validate a batch of newly picked files against existing attachments.
 *  Always preserves valid files and returns the first validation error, if any. */
export function validateAddedAttachments(
  existing: readonly File[],
  incoming: readonly File[],
  errors: AttachmentErrorMessages = DEFAULT_ATTACHMENT_ERRORS,
): { files: File[]; error: string | null } {
  const next = [...existing];
  let totalBytes = existing.reduce((sum, f) => sum + f.size, 0);
  let error: string | null = null;

  for (const file of incoming) {
    const ext = fileExtension(file.name);
    if (!ALLOWED_ATTACHMENT_EXTENSIONS.has(ext)) {
      error ??= errors.unsupportedType(file.name);
      continue;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      error ??= errors.fileTooLarge(file.name);
      continue;
    }
    if (next.length >= MAX_ATTACHMENTS) {
      error ??= errors.tooManyFiles(MAX_ATTACHMENTS);
      continue;
    }
    if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
      error ??= errors.totalTooLarge();
      continue;
    }
    next.push(file);
    totalBytes += file.size;
  }

  return { files: next, error };
}
