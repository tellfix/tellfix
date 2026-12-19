import { describe, expect, it, vi } from "vitest";

import { R2BucketStorage, type R2BucketLike, type R2Range } from "./r2-bucket.ts";
import { RangeNotSatisfiableError } from "./types.ts";

function streamOf(bytes: Uint8Array, chunkSize = 4): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength)));
      offset += chunkSize;
    },
  });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** An in-memory stand-in for a Workers R2 binding. */
function fakeBucket(opts: { throwOnOutOfBounds?: boolean; throwOnOverlongLength?: boolean } = {}) {
  const objects = new Map<string, { body: Uint8Array; contentType: string | undefined }>();
  const calls: number[] = [];
  const getCalls: Array<{ key: string; range?: R2Range }> = [];
  const arrayBufferSpy = vi.fn();

  const bucket: R2BucketLike = {
    async put(key, value, options) {
      objects.set(key, { body: value.slice(), contentType: options?.httpMetadata?.contentType });
      return {};
    },
    async head(key) {
      const object = objects.get(key);
      return object ? { size: object.body.byteLength } : null;
    },
    async get(key, options) {
      getCalls.push({ key, ...(options?.range ? { range: options.range } : {}) });
      const object = objects.get(key);
      if (!object) return null;

      let slice = object.body;
      const r = options?.range;
      if (r) {
        if ("suffix" in r) {
          const len = Math.min(r.suffix, object.body.byteLength);
          slice = object.body.subarray(object.body.byteLength - len);
        } else {
          const start = r.offset ?? 0;
          if (opts.throwOnOutOfBounds && start >= object.body.byteLength) {
            throw new Error("The requested range is not satisfiable (10039)");
          }
          const end = r.length !== undefined ? start + r.length : object.body.byteLength;
          if (opts.throwOnOverlongLength && end > object.body.byteLength) {
            throw new Error("The requested range is not satisfiable (10039)");
          }
          slice = object.body.subarray(start, Math.min(end, object.body.byteLength));
        }
      }

      return {
        size: object.body.byteLength,
        ...(r ? { range: r } : {}),
        body: streamOf(slice),
        arrayBuffer: async () => {
          arrayBufferSpy(key);
          return slice.slice().buffer;
        },
      };
    },
    async delete(keys) {
      calls.push([keys].flat().length);
      for (const key of [keys].flat()) objects.delete(key);
    },
  };
  return { bucket, objects, calls, getCalls, arrayBufferSpy };
}

describe("R2BucketStorage", () => {
  it("stores bytes with their content type and reads them back", async () => {
    const { bucket, objects } = fakeBucket();
    const storage = new R2BucketStorage(bucket, { publicUrl: "https://app.example.com" });
    await storage.put("p/i/screenshot.png", new Uint8Array([1, 2, 3]), "image/png");
    expect(objects.get("p/i/screenshot.png")?.contentType).toBe("image/png");
    expect(Array.from(await storage.read("p/i/screenshot.png"))).toEqual([1, 2, 3]);
  });

  it("points the dashboard at this API's access-checked file route", async () => {
    const storage = new R2BucketStorage(fakeBucket().bucket, { publicUrl: "https://app.example.com" });
    expect(await storage.presignGet("p/i/audio.webm")).toBe("https://app.example.com/api/files/p/i/audio.webm");
  });

  it("throws for a missing key, which the file routes answer with 404", async () => {
    const storage = new R2BucketStorage(fakeBucket().bucket, { publicUrl: "https://app.example.com" });
    await expect(storage.read("p/i/nope.png")).rejects.toThrow("not in the bucket");
    await expect(storage.readStream("p/i/nope.png")).rejects.toThrow("not in the bucket");
  });

  it("streams full objects without calling arrayBuffer()", async () => {
    const { bucket, arrayBufferSpy, getCalls } = fakeBucket();
    const storage = new R2BucketStorage(bucket, { publicUrl: "https://app.example.com" });
    const data = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await storage.put("p/i/video.mp4", data, "video/mp4");

    const stream = await storage.readStream("p/i/video.mp4");
    expect(stream.size).toBe(10);
    expect(stream.range).toBeUndefined();
    expect(Array.from(await readAll(stream.body))).toEqual(Array.from(data));
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(getCalls).toEqual([{ key: "p/i/video.mp4" }]);
  });

  it("streams closed, open-ended, suffix, and clamped ranges via R2 range options", async () => {
    const { bucket, arrayBufferSpy, getCalls } = fakeBucket();
    const storage = new R2BucketStorage(bucket, { publicUrl: "https://app.example.com" });
    const data = new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    await storage.put("p/i/video.mp4", data, "video/mp4");

    const closed = await storage.readStream("p/i/video.mp4", { start: 2, end: 5 });
    expect(closed.size).toBe(10);
    expect(closed.range).toEqual({ start: 2, end: 5 });
    expect(Array.from(await readAll(closed.body))).toEqual([12, 13, 14, 15]);

    const open = await storage.readStream("p/i/video.mp4", { start: 7 });
    expect(open.range).toEqual({ start: 7, end: 9 });
    expect(Array.from(await readAll(open.body))).toEqual([17, 18, 19]);

    const suffix = await storage.readStream("p/i/video.mp4", { suffix: 3 });
    expect(suffix.range).toEqual({ start: 7, end: 9 });
    expect(Array.from(await readAll(suffix.body))).toEqual([17, 18, 19]);

    const clamped = await storage.readStream("p/i/video.mp4", { start: 8, end: 999 });
    expect(clamped.range).toEqual({ start: 8, end: 9 });
    expect(Array.from(await readAll(clamped.body))).toEqual([18, 19]);

    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(getCalls).toEqual([
      { key: "p/i/video.mp4", range: { offset: 2, length: 4 } },
      { key: "p/i/video.mp4", range: { offset: 7 } },
      { key: "p/i/video.mp4", range: { suffix: 3 } },
      { key: "p/i/video.mp4", range: { offset: 8, length: 992 } },
    ]);
  });

  it("retries a closed range that runs past EOF clamped, for a binding that rejects it", async () => {
    const { bucket, getCalls } = fakeBucket({ throwOnOverlongLength: true });
    const storage = new R2BucketStorage(bucket, { publicUrl: "https://app.example.com" });
    await storage.put("p/i/video.mp4", new Uint8Array([10, 11, 12, 13, 14]), "video/mp4");

    const clamped = await storage.readStream("p/i/video.mp4", { start: 0, end: 999_999 });
    expect(clamped.size).toBe(5);
    expect(clamped.range).toEqual({ start: 0, end: 4 });
    expect(Array.from(await readAll(clamped.body))).toEqual([10, 11, 12, 13, 14]);
    expect(getCalls).toEqual([
      { key: "p/i/video.mp4", range: { offset: 0, length: 1_000_000 } },
      { key: "p/i/video.mp4", range: { offset: 0, length: 5 } },
    ]);
  });

  it("throws RangeNotSatisfiableError for out-of-bounds or invalid ranges", async () => {
    for (const throwOnOutOfBounds of [false, true]) {
      const { bucket } = fakeBucket({ throwOnOutOfBounds });
      const storage = new R2BucketStorage(bucket, { publicUrl: "https://app.example.com" });
      await storage.put("p/i/video.mp4", new Uint8Array([1, 2, 3, 4]), "video/mp4");

      await expect(storage.readStream("p/i/video.mp4", { start: 4 })).rejects.toMatchObject({
        name: RangeNotSatisfiableError.name,
        size: 4,
      });
      await expect(storage.readStream("p/i/video.mp4", { start: 3, end: 1 })).rejects.toMatchObject({
        name: RangeNotSatisfiableError.name,
        size: 4,
      });
      await expect(storage.readStream("p/i/video.mp4", { suffix: 0 })).rejects.toMatchObject({
        name: RangeNotSatisfiableError.name,
        size: 4,
      });
    }
  });

  it("deletes objects, a thousand keys to a call as the binding allows, and skips missing ones", async () => {
    const { bucket, objects, calls } = fakeBucket();
    const storage = new R2BucketStorage(bucket, { publicUrl: "https://app.example.com" });
    const keys = Array.from({ length: 1001 }, (_, i) => `p/i${i}/screenshot.png`);
    for (const key of keys.slice(0, 3)) await storage.put(key, new Uint8Array([1]), "image/png");
    await storage.put("p/other/screenshot.png", new Uint8Array([1]), "image/png");
    await storage.delete(keys);
    expect(calls).toEqual([1000, 1]);
    expect([...objects.keys()]).toEqual(["p/other/screenshot.png"]);
  });
});
