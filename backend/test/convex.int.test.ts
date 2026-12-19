import { ConvexHttpClient } from "convex/browser";
import { describe, expect, it } from "vitest";

import { api } from "../convex/_generated/api.js";
import { getConvex } from "../src/convex-client.ts";
import { ConvexStorage } from "../src/storage/convex.ts";
import { TEST_STORE, testEnv } from "./env.ts";

// Convex-only behaviour; the shared suite covers the store itself.
describe.skipIf(TEST_STORE !== "convex")("Convex deployment", () => {
  it("refuses a call without the server secret", async () => {
    const outsider = new ConvexHttpClient(testEnv.CONVEX_URL!);
    await expect(outsider.query(api.projects.getByKey, { secret: "guess", key: "pk_x" })).rejects.toThrow(
      /Unauthorized/,
    );
  });

  it("stores files under Tellfix keys and serves the latest bytes", async () => {
    const storage = new ConvexStorage(getConvex());
    const key = "project/issue/screenshot.png";

    await storage.put(key, new Uint8Array([1, 2, 3]), "image/png");
    await storage.put(key, new Uint8Array([4, 5, 6, 7]), "image/png");

    const res = await fetch(await storage.presignGet(key));
    expect(res.headers.get("content-type")).toBe("image/png");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([4, 5, 6, 7]);
  });

  it("has no URL for a key that was never stored", async () => {
    await expect(new ConvexStorage(getConvex()).presignGet("nothing/here.png")).rejects.toThrow(/no stored file/);
  });

  it("presigns multiple stored files in one batch and leaves out missing keys", async () => {
    const storage = new ConvexStorage(getConvex());
    const screenshotKey = "batch/issue/screenshot.png";
    const audioKey = "batch/issue/audio.webm";
    await storage.put(screenshotKey, new Uint8Array([1, 2]), "image/png");
    await storage.put(audioKey, new Uint8Array([3, 4]), "audio/webm");

    const urls = await storage.presignGetMany([screenshotKey, audioKey]);
    expect(urls.size).toBe(2);
    expect(urls.get(screenshotKey)).toMatch(/^http/);
    expect(urls.get(audioKey)).toMatch(/^http/);
    const withMissing = await storage.presignGetMany([screenshotKey, audioKey, "batch/issue/missing.png"]);
    expect([...withMissing.keys()].sort()).toEqual([audioKey, screenshotKey]);
  });

  it("deletes files, skipping keys with nothing stored, and keeps the rest", async () => {
    const storage = new ConvexStorage(getConvex());
    await storage.put("old/issue/screenshot.png", new Uint8Array([1]), "image/png");
    await storage.put("new/issue/screenshot.png", new Uint8Array([2]), "image/png");
    await storage.delete(["old/issue/screenshot.png", "never/stored.png"]);
    await expect(storage.presignGet("old/issue/screenshot.png")).rejects.toThrow(/no stored file/);
    await expect(storage.presignGet("new/issue/screenshot.png")).resolves.toMatch(/^http/);
  });
});
