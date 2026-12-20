import { safeStorageContentType } from "./mime.ts";
import {
  type ByteRange,
  RangeNotSatisfiableError,
  resolveByteRange,
  type Storage,
  type StorageStream,
} from "./types.ts";

/** Subset of Cloudflare Workers `R2Range` accepted by `R2Bucket.get`. */
export type R2Range =
  | { offset: number; length?: number }
  | { offset?: number; length: number }
  | { suffix: number };

/** Subset of Cloudflare Workers `R2ObjectBody` used by this driver. */
export interface R2ObjectLike {
  readonly size: number;
  readonly range?: { offset?: number; length?: number; suffix?: number };
  readonly body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The part of a Workers R2 binding this driver uses. Structural, so the
 *  backend needs no Workers type package: any `R2Bucket` satisfies it. */
export interface R2BucketLike {
  put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string, options?: { range?: R2Range }): Promise<R2ObjectLike | null>;
  head?(key: string): Promise<{ readonly size: number } | null>;
  /** Up to 1,000 keys per call; a missing key is not an error. */
  delete(keys: string | string[]): Promise<void>;
}

export interface R2BucketStorageOptions {
  /** Where this API is reachable: files are served from `<publicUrl>/api/files/`. */
  publicUrl: string;
}

/**
 * Cloudflare R2 through a Workers binding: no access keys, and nothing leaves
 * Cloudflare's network. A binding can't presign, so files are served the way
 * `LocalStorage` serves them, through the cookie-gated `/api/files/` route,
 * which checks project access before streaming the bytes. Same key scheme as
 * every driver. Outside a Worker, use `STORAGE_DRIVER=r2` (the S3 API).
 */
export class R2BucketStorage implements Storage {
  private readonly bucket: R2BucketLike;
  private readonly publicUrl: string;

  constructor(bucket: R2BucketLike, options: R2BucketStorageOptions) {
    this.bucket = bucket;
    this.publicUrl = options.publicUrl;
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.bucket.put(key, body, { httpMetadata: { contentType: safeStorageContentType(contentType) } });
  }

  async presignGet(key: string): Promise<string> {
    return `${this.publicUrl}/api/files/${key}`;
  }

  async read(key: string): Promise<Uint8Array> {
    const object = await this.bucket.get(key);
    if (!object) throw new Error(`${key} is not in the bucket`);
    return new Uint8Array(await object.arrayBuffer());
  }

  async readStream(key: string, range?: ByteRange): Promise<StorageStream> {
    if (!range) {
      const object = await this.bucket.get(key);
      if (!object) throw new Error(`${key} is not in the bucket`);
      return { body: object.body, size: object.size };
    }

    const r2Range = toR2Range(range);
    if (!r2Range) {
      const size = await this.objectSize(key);
      throw new RangeNotSatisfiableError(size);
    }

    let object: R2ObjectLike | null;
    try {
      object = await this.bucket.get(key, { range: r2Range });
    } catch (err) {
      // R2 throws for a range it won't serve. Find out whether that is a
      // range past the object (416), or a closed range whose end runs past
      // EOF, which HTTP clamps to the last byte (RFC 9110 14.1.2): retry it
      // clamped rather than failing a request a video player makes.
      if (!this.bucket.head) throw err;
      const head = await this.bucket.head(key);
      if (!head) throw err;
      const resolved = resolveByteRange(head.size, range);
      if (!resolved) throw new RangeNotSatisfiableError(head.size);
      if (!("start" in range) || range.end === undefined || range.end <= resolved.end) throw err;
      object = await this.bucket.get(key, {
        range: { offset: resolved.start, length: resolved.end - resolved.start + 1 },
      });
    }

    if (!object) throw new Error(`${key} is not in the bucket`);
    const resolved = resolveByteRange(object.size, range);
    if (!resolved) {
      await object.body.cancel().catch(() => undefined);
      throw new RangeNotSatisfiableError(object.size);
    }
    return { body: object.body, size: object.size, range: resolved };
  }

  async delete(keys: readonly string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) await this.bucket.delete(keys.slice(i, i + 1000));
  }

  private async objectSize(key: string): Promise<number> {
    if (this.bucket.head) {
      const head = await this.bucket.head(key);
      if (!head) throw new Error(`${key} is not in the bucket`);
      return head.size;
    }
    const object = await this.bucket.get(key);
    if (!object) throw new Error(`${key} is not in the bucket`);
    await object.body.cancel().catch(() => undefined);
    return object.size;
  }
}

function toR2Range(range: ByteRange): R2Range | null {
  if ("suffix" in range) {
    if (!Number.isSafeInteger(range.suffix) || range.suffix <= 0) return null;
    return { suffix: range.suffix };
  }
  if (!Number.isSafeInteger(range.start) || range.start < 0) return null;
  if (range.end === undefined) return { offset: range.start };
  if (!Number.isSafeInteger(range.end) || range.end < range.start) return null;
  return { offset: range.start, length: range.end - range.start + 1 };
}
