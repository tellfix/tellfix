import type { TicketFile, TicketFiles } from "./ticket.ts";

/** Default cap on concurrent attachment loads and uploads per delivery. */
export const DEFAULT_UPLOAD_CONCURRENCY = 4;

export type UploadFileKey = keyof TicketFiles;

export type SettledUpload<K extends UploadFileKey, T> =
  | { key: K; file: TicketFile; ok: true; value: T }
  | { key: K; file: TicketFile; ok: false; error: unknown };

export interface UploadTicketFilesOptions<K extends UploadFileKey, T> {
  files: TicketFiles | undefined;
  keys: readonly K[];
  upload: (entry: { key: K; file: TicketFile; bytes: Uint8Array }) => Promise<T>;
  /** Maximum number of files loaded and uploaded in flight at once. Defaults to 4. */
  concurrency?: number;
}

/**
 * Loads and uploads the present files for `keys` with bounded concurrency.
 * Results are always returned in the exact order of `keys`, and failures are
 * isolated per file so one error never cancels sibling uploads.
 */
export async function uploadTicketFiles<K extends UploadFileKey, T>(
  options: UploadTicketFilesOptions<K, T>,
): Promise<Array<SettledUpload<K, T>>> {
  const { files, keys, upload, concurrency = DEFAULT_UPLOAD_CONCURRENCY } = options;
  const present: Array<{ key: K; file: TicketFile }> = [];
  for (const key of keys) {
    const file = files?.[key];
    if (file) present.push({ key, file });
  }
  if (present.length === 0) return [];

  const results = Array.from<SettledUpload<K, T>>({ length: present.length });
  const limit = Number.isFinite(concurrency) ? Math.max(1, Math.floor(concurrency)) : DEFAULT_UPLOAD_CONCURRENCY;
  const workerCount = Math.min(present.length, limit);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const idx = nextIndex++;
      const item = present[idx];
      if (!item) return;
      const { key, file } = item;
      try {
        const bytes = await file.load();
        const value = await upload({ key, file, bytes });
        results[idx] = { key, file, ok: true, value };
      } catch (error) {
        results[idx] = { key, file, ok: false, error };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
