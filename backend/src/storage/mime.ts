const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  webm: "audio/webm",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  json: "application/json",
  gz: "application/gzip",
};

const SAFE_STORAGE_CONTENT_TYPES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "video/webm",
  "video/mp4",
  "video/quicktime",
  "video/ogg",
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/aac",
  "audio/x-m4a",
  "application/json",
  "application/gzip",
  "application/x-gzip",
  "application/octet-stream",
]);

export function mimeForKey(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return MIME[ext] ?? "application/octet-stream";
}

/** Return a normalized, non-active Content-Type safe for object storage.
 *  Anything outside the allowlist (such as image/svg+xml or text/html) is
 *  coerced to application/octet-stream. */
export function safeStorageContentType(contentType: string): string {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return SAFE_STORAGE_CONTENT_TYPES.has(base) ? base : "application/octet-stream";
}
