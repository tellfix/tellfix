import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { contentDispositionForKey, mimeForKey, safeStorageContentType } from "./mime.ts";
import { mapBounded, type Storage } from "./types.ts";

/** Default maximum number of concurrent per-key DELETE requests in flight. */
export const DELETE_CONCURRENCY = 20;

export interface S3Options {
  bucket: string;
  region: string;
  /** Unset: AWS itself. Set for anything else that speaks S3 (R2, MinIO,
   *  Supabase Storage, Backblaze B2, DigitalOcean Spaces). */
  endpoint?: string;
  /** Unset: the SDK's own credential chain (an IAM role on Lambda or ECS). */
  credentials?: { accessKeyId: string; secretAccessKey: string };
  /** `bucket` in the path rather than the host name. MinIO and Supabase need it. */
  forcePathStyle?: boolean;
  /** Send checksums only when an operation requires them. R2 rejects the
   *  CRC32 checksum the SDK adds by default since v3.729. */
  checksumsWhenRequired?: boolean;
  /** Maximum number of concurrent per-key DELETE requests in flight.
   *  Defaults to `DELETE_CONCURRENCY` when omitted or not a positive safe integer. */
  deleteConcurrency?: number;
}

/** Any S3-compatible object store. Objects stay private; the dashboard gets
 *  hour-long presigned URLs. */
export class S3Storage implements Storage {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly deleteConcurrency: number;

  constructor(options: S3Options) {
    this.bucket = options.bucket;
    this.deleteConcurrency =
      options.deleteConcurrency !== undefined &&
      Number.isSafeInteger(options.deleteConcurrency) &&
      options.deleteConcurrency > 0
        ? options.deleteConcurrency
        : DELETE_CONCURRENCY;
    this.client = new S3Client({
      region: options.region,
      ...(options.endpoint && { endpoint: options.endpoint }),
      ...(options.credentials && { credentials: options.credentials }),
      forcePathStyle: options.forcePathStyle ?? false,
      ...(options.checksumsWhenRequired && { requestChecksumCalculation: "WHEN_REQUIRED" }),
    });
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: safeStorageContentType(contentType),
      }),
    );
  }

  async presignGet(key: string): Promise<string> {
    const disposition = contentDispositionForKey(key);
    return getSignedUrl(
      this.client,
      // Served as its key says (screenshot.png is image/png), whatever type
      // it was stored with: an object from before stored types were checked
      // can't come back as SVG or HTML, and an image still opens in a tab.
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: mimeForKey(key),
        ...(disposition && { ResponseContentDisposition: disposition }),
      }),
      { expiresIn: 3600 },
    );
  }

  // One request per key: the batch DeleteObjects needs a checksum that R2
  // and some S3-compatible stores do not accept. S3 answers a missing key
  // with success. Requests run with bounded concurrency so bulk deletes and
  // retention sweeps do not serialize round-trips or exhaust sockets.
  async delete(keys: readonly string[]): Promise<void> {
    const unique = [...new Set(keys)];
    if (unique.length === 0) return;
    // A failure starts no further deletes, and is thrown only once those in
    // flight have settled: callers keep the reports when this throws, so
    // nothing may go on removing their files afterwards.
    const errors: unknown[] = [];
    await mapBounded(unique, this.deleteConcurrency, async (key) => {
      if (errors.length > 0) return;
      try {
        await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
      } catch (err) {
        errors.push(err);
      }
    });
    if (errors.length > 0) throw errors[0];
  }
}
