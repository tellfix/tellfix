import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LocalStorage } from "./local.ts";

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
});
