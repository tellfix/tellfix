import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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

  it("rejects traversal, leading slash, backslash, null byte, and empty keys across put, read, and delete", async () => {
    const storage = new LocalStorage({ publicUrl: "http://localhost:8787", dir });
    const siblingDir = `${dir}-other`;
    const outsideFile = join(siblingDir, "secret.txt");
    await storage.put("p/issue/ok.png", new Uint8Array([7]), "image/png");

    // Create a sibling directory whose path shares `dir` as a string prefix.
    await mkdir(siblingDir, { recursive: true });
    await writeFile(outsideFile, new Uint8Array([9, 9]));

    try {
      const invalidKeys = [
        "",
        ".",
        "..",
        "../secret.txt",
        `../${basename(siblingDir)}/secret.txt`,
        "p/../secret.txt",
        "p/./screenshot.png",
        "p//screenshot.png",
        "p/issue/",
        "/etc/passwd",
        `${dir}/p/issue/ok.png`,
        "p\\..\\secret.txt",
        "p/issue\\screenshot.png",
        "p/issue/screenshot.png\0.jpg",
      ];

      for (const key of invalidKeys) {
        await expect(storage.read(key), `read(${JSON.stringify(key)})`).rejects.toThrow("Invalid storage key");
        await expect(
          storage.put(key, new Uint8Array([1]), "application/octet-stream"),
          `put(${JSON.stringify(key)})`,
        ).rejects.toThrow("Invalid storage key");
        await expect(storage.delete([key]), `delete([${JSON.stringify(key)}])`).rejects.toThrow("Invalid storage key");
      }

      // A mixed delete batch must fail without deleting valid keys.
      await expect(storage.delete(["p/issue/ok.png", "../secret.txt"])).rejects.toThrow("Invalid storage key");
      expect(Array.from(await storage.read("p/issue/ok.png"))).toEqual([7]);
      expect(Array.from(await readFile(outsideFile))).toEqual([9, 9]);
    } finally {
      await rm(siblingDir, { recursive: true, force: true });
    }
  });
});
