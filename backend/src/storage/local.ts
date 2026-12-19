import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";

import {
  type ByteRange,
  isValidStorageKey,
  RangeNotSatisfiableError,
  resolveByteRange,
  type Storage,
  type StorageStream,
} from "./types.ts";

export interface LocalStorageOptions {
  /** Where this API is reachable: files are served from `<publicUrl>/api/files/`. */
  publicUrl: string;
  /** The folder files are written to. Default: backend/.storage/ (gitignored). */
  dir?: string;
}

// Dev driver: writes to a local folder. Same key scheme as every driver, so the
// dashboard's read logic is driver-agnostic.
export class LocalStorage implements Storage {
  private readonly dir: string;
  private readonly publicUrl: string;

  constructor(options: LocalStorageOptions) {
    this.dir = resolve(options.dir ?? join(import.meta.dirname, "../../.storage"));
    this.publicUrl = options.publicUrl;
  }

  // Confines a key to `dir` by its path text. Symlinks under `dir` are the
  // operator's own and are followed: no API writes one.
  private resolveKey(key: string): string {
    if (!isValidStorageKey(key)) {
      throw new Error(`Invalid storage key: ${JSON.stringify(key)}`);
    }
    const full = resolve(this.dir, key);
    const prefix = this.dir.endsWith(sep) ? this.dir : `${this.dir}${sep}`;
    if (!full.startsWith(prefix)) {
      throw new Error(`Storage key escapes root: ${JSON.stringify(key)}`);
    }
    return full;
  }

  async put(key: string, body: Uint8Array, _contentType: string): Promise<void> {
    const full = this.resolveKey(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }

  // No real signing locally - point at the cookie-gated file route, which
  // re-checks ownership before streaming the bytes (see routes/files.ts).
  async presignGet(key: string): Promise<string> {
    return `${this.publicUrl}/api/files/${key}`;
  }

  async read(key: string): Promise<Uint8Array> {
    return readFile(this.resolveKey(key));
  }

  async readStream(key: string, range?: ByteRange): Promise<StorageStream> {
    const full = this.resolveKey(key);
    const st = await stat(full);
    // A directory stats fine but fails mid-stream: treat it as missing.
    if (!st.isFile()) throw new Error(`${key} is not a file`);
    const { size } = st;
    if (!range) {
      const body =
        size === 0
          ? new ReadableStream<Uint8Array>({
              start(controller) {
                controller.close();
              },
            })
          : (Readable.toWeb(createReadStream(full)) as ReadableStream<Uint8Array>);
      return { body, size };
    }
    const resolved = resolveByteRange(size, range);
    if (!resolved) throw new RangeNotSatisfiableError(size);
    const body = Readable.toWeb(
      createReadStream(full, { start: resolved.start, end: resolved.end }),
    ) as ReadableStream<Uint8Array>;
    return { body, size, range: resolved };
  }

  // A key put() would refuse has nothing stored under it, so it is skipped
  // like any missing key: one bad key in a retention or redaction batch must
  // not stop the rest of the batch from being deleted.
  async delete(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      let full: string;
      try {
        full = this.resolveKey(key);
      } catch {
        console.warn(`[storage] not deleting invalid key ${JSON.stringify(key)}`);
        continue;
      }
      await rm(full, { force: true });
    }
  }
}
