import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LocalStorage } from "./local.ts";
import { RangeNotSatisfiableError } from "./types.ts";

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe("LocalStorage", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "tellfix-local-storage-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("deletes the files it is given, skips missing ones, and leaves the rest", async () => {
    const storage = new LocalStorage({ publicUrl: "http://localhost:8787", dir });
    await storage.put("p/old/screenshot.png", new Uint8Array([1]), "image/png");
    await storage.put("p/old/audio.webm", new Uint8Array([2]), "audio/webm");
    await storage.put("p/new/screenshot.png", new Uint8Array([3]), "image/png");
    await storage.delete(["p/old/screenshot.png", "p/old/audio.webm", "p/gone/screenshot.png"]);
    await expect(storage.read("p/old/screenshot.png")).rejects.toThrow();
    expect(await readdir(join(dir, "p/old"))).toEqual([]);
    expect(Array.from(await storage.read("p/new/screenshot.png"))).toEqual([3]);
  });

  it("streams full files and byte ranges from disk", async () => {
    const storage = new LocalStorage({ publicUrl: "http://localhost:8787", dir });
    const data = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await storage.put("p/i/video.mp4", data, "video/mp4");

    const full = await storage.readStream("p/i/video.mp4");
    expect(full.size).toBe(10);
    expect(full.range).toBeUndefined();
    expect(Array.from(await readAll(full.body))).toEqual(Array.from(data));

    const closed = await storage.readStream("p/i/video.mp4", { start: 2, end: 5 });
    expect(closed.size).toBe(10);
    expect(closed.range).toEqual({ start: 2, end: 5 });
    expect(Array.from(await readAll(closed.body))).toEqual([2, 3, 4, 5]);

    const open = await storage.readStream("p/i/video.mp4", { start: 6 });
    expect(open.range).toEqual({ start: 6, end: 9 });
    expect(Array.from(await readAll(open.body))).toEqual([6, 7, 8, 9]);

    const suffix = await storage.readStream("p/i/video.mp4", { suffix: 4 });
    expect(suffix.range).toEqual({ start: 6, end: 9 });
    expect(Array.from(await readAll(suffix.body))).toEqual([6, 7, 8, 9]);

    const clamped = await storage.readStream("p/i/video.mp4", { start: 8, end: 500 });
    expect(clamped.range).toEqual({ start: 8, end: 9 });
    expect(Array.from(await readAll(clamped.body))).toEqual([8, 9]);
  });

  it("handles empty files, out-of-bounds ranges, and missing files", async () => {
    const storage = new LocalStorage({ publicUrl: "http://localhost:8787", dir });
    await storage.put("p/i/empty.bin", new Uint8Array([]), "application/octet-stream");
    await storage.put("p/i/small.bin", new Uint8Array([1, 2, 3]), "application/octet-stream");

    const emptyFull = await storage.readStream("p/i/empty.bin");
    expect(emptyFull.size).toBe(0);
    expect(Array.from(await readAll(emptyFull.body))).toEqual([]);

    await expect(storage.readStream("p/i/empty.bin", { start: 0, end: 0 })).rejects.toMatchObject({
      name: RangeNotSatisfiableError.name,
      size: 0,
    });
    await expect(storage.readStream("p/i/small.bin", { start: 3 })).rejects.toMatchObject({
      name: RangeNotSatisfiableError.name,
      size: 3,
    });
    await expect(storage.readStream("p/i/missing.bin")).rejects.toThrow();
  });
});
