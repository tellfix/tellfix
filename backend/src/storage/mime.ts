const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  webm: "audio/webm",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  json: "application/json",
  har: "application/json",
  gz: "application/gzip",
  pdf: "application/pdf",
  txt: "text/plain",
  log: "text/plain",
  csv: "text/csv",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

const SAFE_STORAGE_CONTENT_TYPES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/json",
  "application/gzip",
  "application/x-gzip",
  "application/zip",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/octet-stream",
]);

const INLINE_IMAGE_MIMES = new Set<string>(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** Any audio or video type: ingest takes every `audio/*` and `video/*`
 *  (audio/3gpp, audio/x-wav, video/quicktime ...), and no browser runs
 *  either as a page or script, so they keep their type for playback. */
const MEDIA_TYPE = /^(audio|video)\/[a-z0-9][a-z0-9.+-]*$/;

export function mimeForKey(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return MIME[ext] ?? "application/octet-stream";
}

/** Whether `key` is a user-uploaded supporting file stored under `/attachments/`. */
export function isAttachmentKey(key: string): boolean {
  return key.includes("/attachments/");
}

/** Return `"attachment"` for non-image user attachments so browsers download
 *  them instead of rendering them inline; undefined for inline images and
 *  built-in capture media. */
export function contentDispositionForKey(key: string): string | undefined {
  if (!isAttachmentKey(key)) return undefined;
  return INLINE_IMAGE_MIMES.has(mimeForKey(key)) ? undefined : "attachment";
}

/** Return a normalized, non-active Content-Type safe for object storage.
 *  Anything outside the allowlist (such as image/svg+xml or text/html) is
 *  coerced to application/octet-stream. */
export function safeStorageContentType(contentType: string): string {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return SAFE_STORAGE_CONTENT_TYPES.has(base) || MEDIA_TYPE.test(base) ? base : "application/octet-stream";
}
