// Object storage for screenshots, recordings, sessions and audio.
export interface Storage {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  // A URL the dashboard can use to fetch the object. S3/R2 → a short-lived
  // presigned URL; Convex → its file URL; local → a cookie-gated /api/files route.
  presignGet(key: string): Promise<string>;
  // The stored bytes. Only for a driver whose presignGet points back at this
  // API (local): the file routes stream from read() when it exists, and
  // redirect to presignGet when it does not.
  read?(key: string): Promise<Uint8Array>;
  // Removes the objects under these keys; a key with nothing stored is not an
  // error, so a purge that stopped halfway can simply run again. Every driver
  // here has it. Without it, reports past RETENTION_DAYS are kept, files and
  // all (lib/retention.ts), rather than deleted with their files left behind.
  delete?(keys: readonly string[]): Promise<void>;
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
