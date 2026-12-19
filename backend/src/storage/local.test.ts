import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LocalStorage } from "./local.ts";

describe("LocalStorage", () => {
  let parentDir: string;
  let dir: string;
  beforeEach(async () => {
    parentDir = await mkdtemp(join(tmpdir(), "tellfix-local-storage-"));
    dir = join(parentDir, "storage");
    await mkdir(dir);
  });
  afterEach(async () => {
    await rm(parentDir, { recursive: true, force: true });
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

  it("rejects traversal, backslash, leading-slash, null-byte, and non-canonical keys without touching outside files", async () => {
    const outsideFile = join(parentDir, "outside.txt");
    const siblingDir = `${dir}-other`;
    const siblingFile = join(siblingDir, "canary.txt");
    await writeFile(outsideFile, "outside-secret");
    await mkdir(siblingDir);
    await writeFile(siblingFile, "sibling-secret");

    const storage = new LocalStorage({ publicUrl: "http://localhost:8787", dir });
    const badKeys = [
      "",
      ".",
      "..",
      "../outside.txt",
      "a/../../outside.txt",
      "../storage-other/canary.txt",
      "a/..\\b",
      "a\\b",
      "/outside.txt",
      outsideFile,
      "a/\0b",
      "a/./b",
      "a//b",
      "a/b/",
    ];

    for (const key of badKeys) {
      await expect(storage.put(key, new Uint8Array([9]), "text/plain")).rejects.toThrow();
      await expect(storage.read(key)).rejects.toThrow();
      await expect(storage.delete([key])).rejects.toThrow();
    }

    // Outside files must remain completely untouched.
    expect(await readFile(outsideFile, "utf8")).toBe("outside-secret");
    expect(await readFile(siblingFile, "utf8")).toBe("sibling-secret");
  });

  it("does not delete valid keys when a batch contains an invalid key", async () => {
    const storage = new LocalStorage({ publicUrl: "http://localhost:8787", dir });
    await storage.put("p/keep/file.txt", new Uint8Array([42]), "text/plain");
    await expect(storage.delete(["p/keep/file.txt", "../outside.txt"])).rejects.toThrow();
    expect(Array.from(await storage.read("p/keep/file.txt"))).toEqual([42]);
  });

  it("handles relative and trailing-slash root directories", async () => {
    const trailing = new LocalStorage({ publicUrl: "http://localhost:8787", dir: `${dir}${sep}` });
    await trailing.put("p/i/a.txt", new Uint8Array([7]), "text/plain");
    expect(Array.from(await trailing.read("p/i/a.txt"))).toEqual([7]);

    const relDir = relative(process.cwd(), dir);
    const rel = new LocalStorage({ publicUrl: "http://localhost:8787", dir: relDir });
    expect(Array.from(await rel.read("p/i/a.txt"))).toEqual([7]);
    await expect(rel.read("../outside.txt")).rejects.toThrow();
  });
});
