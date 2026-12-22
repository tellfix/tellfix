/** Byte range requested from `Storage.readStream`. Follows HTTP Range semantics:
 *  - `{ start, end }` -> inclusive byte range `[start, end]`
 *  - `{ start }` -> open-ended from `start` to EOF
 *  - `{ suffix }` -> last `suffix` bytes of the object */
export type ByteRange = { start: number; end?: number } | { suffix: number };

export interface ResolvedByteRange {
  /** Inclusive 0-based start byte offset. */
  start: number;
  /** Inclusive 0-based end byte offset. */
  end: number;
}

export interface StorageStream {
  /** Streaming bytes for the requested object or range. */
  body: ReadableStream<Uint8Array>;
  /** Total size of the full object in bytes. */
  size: number;
  /** Present when a range was requested and satisfied (inclusive start/end). */
  range?: ResolvedByteRange;
}

/** Thrown by `Storage.readStream` when a requested byte range cannot be
 *  satisfied for an existing object of length `size` (maps to HTTP 416). */
export class RangeNotSatisfiableError extends Error {
  readonly size: number;

  constructor(size: number) {
    super(`Range not satisfiable for object of size ${size}`);
    this.name = "RangeNotSatisfiableError";
    this.size = size;
  }
}

/** Clamps and validates a `ByteRange` against an object's total `size`.
 *  Returns `null` when the range is unsatisfiable (empty object, `start >= size`,
 *  `end < start`, or `suffix <= 0`). */
export function resolveByteRange(size: number, range: ByteRange): ResolvedByteRange | null {
  if (size <= 0) return null;
  if ("suffix" in range) {
    if (!Number.isSafeInteger(range.suffix) || range.suffix <= 0) return null;
    const length = Math.min(range.suffix, size);
    return { start: size - length, end: size - 1 };
  }
  if (!Number.isSafeInteger(range.start) || range.start < 0 || range.start >= size) return null;
  if (range.end === undefined) return { start: range.start, end: size - 1 };
  if (!Number.isSafeInteger(range.end) || range.end < range.start) return null;
  return { start: range.start, end: Math.min(range.end, size - 1) };
}

// Object storage for screenshots, recordings, sessions and audio.
export interface Storage {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  // A URL the dashboard can use to fetch the object. S3/R2 → a short-lived
  // presigned URL; Convex → its file URL; local → a cookie-gated /api/files route.
  presignGet(key: string): Promise<string>;
  // Batch version of presignGet for drivers where each key is a network round
  // trip (Convex): the same URL presignGet gives for each key. A key with
  // nothing stored is left out of the map instead of failing the batch.
  // Callers go through the presignGetMany() helper below, which falls back
  // to presignGet for drivers without it.
  presignGetMany?(keys: readonly string[]): Promise<Map<string, string>>;
  // The stored bytes. Only for a driver whose presignGet points back at this
  // API (local, R2 binding): non-streaming callers (readStored) use read().
  read?(key: string): Promise<Uint8Array>;
  // Streaming read with optional single-range support. File routes prefer this
  // over read() so large media objects stream without buffering in memory.
  readStream?(key: string, range?: ByteRange): Promise<StorageStream>;
  // Removes the objects under these keys; a key with nothing stored is not an
  // error, so a purge that stopped halfway can simply run again. Every driver
  // here has it. Without it, reports past RETENTION_DAYS are kept, files and
  // all (lib/retention.ts), rather than deleted with their files left behind.
  delete?(keys: readonly string[]): Promise<void>;
}

/** At most this many presignGet calls run at once in the fallback, so a
 *  project list without a limit can't start one per attachment in one go. */
export const PRESIGN_CONCURRENCY = 50;

export type FileLinks = Pick<Storage, "presignGet" | "presignGetMany">;

/** Presign many storage keys at once: deduplicates keys, uses the driver's
 *  batch `presignGetMany` when available, and otherwise calls `presignGet`
 *  for each, at most PRESIGN_CONCURRENCY at a time. Each URL is the one
 *  presignGet gives for its key. A key missing from the map has nothing
 *  stored (Convex); the fallback lets presignGet's own error through. */
export async function presignGetMany(storage: FileLinks, keys: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return new Map();
  if (storage.presignGetMany) return storage.presignGetMany(unique);
  const urls = await mapBounded(unique, PRESIGN_CONCURRENCY, (key) => storage.presignGet(key));
  return new Map(unique.map((key, i) => [key, urls[i] as string]));
}

/** `fn` over `items`, in order, with at most `limit` calls in flight. */
export async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Whether `key` is a safe, canonical relative storage key: non-empty,
 * forward-slash separated, with no leading slash, backslashes, null bytes,
 * or empty / `.` / `..` segments.
 */
export function isValidStorageKey(key: string): boolean {
  if (!key || key.startsWith("/") || key.includes("\\") || key.includes("\0")) return false;
  for (const segment of key.split("/")) {
    if (segment === "" || segment === "." || segment === "..") return false;
  }
  return true;
}

/** A stored file's bytes from any driver: read() where there is one, else its
 *  presigned URL. For handing a file to a tracker that keeps its own copy. */
export async function readStored(storage: Storage, key: string): Promise<Uint8Array> {
  if (storage.read) return storage.read(key);
  const res = await fetch(await storage.presignGet(key));
  if (!res.ok) throw new Error(`reading ${key} from storage failed: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
