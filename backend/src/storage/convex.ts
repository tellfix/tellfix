import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvexCaller } from "../convex-caller.ts";
import { safeStorageContentType } from "./mime.ts";
import type { Storage } from "./types.ts";

/**
 * Convex file storage (convex/files.ts), under the same "<project>/<issue>/<file>"
 * keys as every driver. The URLs it hands out are unguessable but do not
 * expire, unlike R2's hour-long presigned ones.
 */
export class ConvexStorage implements Storage {
  private readonly convex: ConvexCaller;

  constructor(convex: ConvexCaller) {
    this.convex = convex;
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    const uploadUrl = await this.convex.mutation(api.files.generateUploadUrl, {});
    const bytes = new Uint8Array(body.byteLength);
    bytes.set(body);
    const res = await fetch(uploadUrl, {
      method: "POST",
      headers: { "Content-Type": safeStorageContentType(contentType) },
      body: bytes,
    });
    if (!res.ok) throw new Error(`Convex upload of ${key} failed: ${res.status}`);
    await this.convex.mutation(api.files.save, { key, storageId: storageIdFrom(await res.json()) });
  }

  async presignGet(key: string): Promise<string> {
    const url = await this.convex.query(api.files.url, { key });
    if (!url) throw new Error(`no stored file for ${key}`);
    return url;
  }

  async presignGetMany(keys: readonly string[]): Promise<Map<string, string>> {
    const unique = [...new Set(keys)];
    const chunks: string[][] = [];
    // A batch per call keeps each query well inside Convex's limits.
    for (let i = 0; i < unique.length; i += 100) {
      chunks.push(unique.slice(i, i + 100));
    }
    const batches = await Promise.all(
      chunks.map((batch) => this.convex.query(api.files.urls, { keys: batch })),
    );
    const out = new Map<string, string>();
    for (const batch of batches) {
      for (const { key, url } of batch) {
        if (!url) throw new Error(`no stored file for ${key}`);
        out.set(key, url);
      }
    }
    return out;
  }

  async delete(keys: readonly string[]): Promise<void> {
    // A batch per call keeps each mutation well inside Convex's limits.
    for (let i = 0; i < keys.length; i += 100) {
      await this.convex.mutation(api.files.remove, { keys: keys.slice(i, i + 100) });
    }
  }
}

/** The id from Convex's upload response. Ids are branded strings; Convex
 *  validates this one again when `files.save` receives it. */
function storageIdFrom(body: unknown): Id<"_storage"> {
  const storageId =
    typeof body === "object" && body !== null && "storageId" in body ? body.storageId : undefined;
  if (typeof storageId !== "string") throw new Error("Convex upload returned no storageId");
  return storageId as Id<"_storage">;
}
