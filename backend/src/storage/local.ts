import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import { isValidStorageKey, type Storage } from "./types.ts";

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

  async delete(keys: readonly string[]): Promise<void> {
    const paths = keys.map((key) => this.resolveKey(key));
    for (const full of paths) await rm(full, { force: true });
  }
}
