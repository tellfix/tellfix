import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { convexTest } from "convex-test";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { api } from "../../convex/_generated/api.js";
import schema from "../../convex/schema.ts";
import type { ConvexCaller } from "../convex-caller.ts";
import { ConvexStorage } from "./convex.ts";

const SECRET = "convex-storage-test-secret";

const convexDir = join(import.meta.dirname, "../../convex");
const modules: Record<string, () => Promise<unknown>> = Object.fromEntries(
  readdirSync(convexDir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(ts|js)$/.test(file) && !file.endsWith(".d.ts"))
    .map((file) => [`./${relative(import.meta.dirname, join(convexDir, file))}`, () => import(join(convexDir, file))]),
);

function createTestConvex() {
  const t = convexTest(schema, modules);
  const raw = t as unknown as {
    query(fn: unknown, args: object): Promise<never>;
    mutation(fn: unknown, args: object): Promise<never>;
  };
  let queryCalls = 0;
  const batchSizes: number[] = [];

  const caller: ConvexCaller = {
    query: (fn, args) => {
      queryCalls++;
      if ("keys" in args && Array.isArray(args.keys)) {
        batchSizes.push(args.keys.length);
      }
      return raw.query(fn, { ...args, secret: SECRET });
    },
    mutation: (fn, args) => raw.mutation(fn, { ...args, secret: SECRET }),
  };

  async function seedFiles(keys: readonly string[]) {
    await t.run(async (ctx) => {
      for (const key of keys) {
        const storageId = await ctx.storage.store(new Blob([key], { type: "text/plain" }));
        await ctx.db.insert("files", { key, storageId });
      }
    });
  }

  return {
    storage: new ConvexStorage(caller),
    caller,
    seedFiles,
    getQueryCalls: () => queryCalls,
    getBatchSizes: () => batchSizes,
    resetCounts: () => {
      queryCalls = 0;
      batchSizes.length = 0;
    },
  };
}

beforeAll(() => {
  vi.stubEnv("TELLFIX_SERVER_SECRET", SECRET);
});

describe("ConvexStorage.presignGetMany", () => {
  it("returns an empty map with zero RPCs when given no keys", async () => {
    const env = createTestConvex();
    const urls = await env.storage.presignGetMany([]);
    expect(urls.size).toBe(0);
    expect(env.getQueryCalls()).toBe(0);
  });

  it("resolves multiple stored files in a single Convex query RPC", async () => {
    const env = createTestConvex();
    const keys = [
      "p1/i1/screenshot.png",
      "p1/i1/crop.png",
      "p1/i1/recording.webm",
      "p1/i1/session.json.gz",
      "p1/i1/events.json",
      "p1/i1/crash.json",
      "p1/i1/audio.webm",
    ];
    await env.seedFiles(keys);
    env.resetCounts();

    const urls = await env.storage.presignGetMany(keys);
    expect(env.getQueryCalls()).toBe(1);
    expect(env.getBatchSizes()).toEqual([7]);
    expect(urls.size).toBe(7);
    for (const key of keys) {
      expect(urls.get(key)).toMatch(/^https?:\/\//);
    }
  });

  it("chunks 700 keys into 7 batches of 100 RPCs", async () => {
    const env = createTestConvex();
    const keys = Array.from({ length: 700 }, (_, i) => `p1/i${Math.floor(i / 7)}/file-${i % 7}.bin`);
    await env.seedFiles(keys);
    env.resetCounts();

    const urls = await env.storage.presignGetMany(keys);
    expect(env.getQueryCalls()).toBe(7);
    expect(env.getBatchSizes()).toEqual([100, 100, 100, 100, 100, 100, 100]);
    expect(urls.size).toBe(700);
    for (const key of keys) {
      expect(urls.get(key)).toMatch(/^https?:\/\//);
    }
  });

  it("deduplicates repeated keys before chunking", async () => {
    const env = createTestConvex();
    const unique = Array.from({ length: 5 }, (_, i) => `p1/i1/file-${i}.png`);
    await env.seedFiles(unique);
    env.resetCounts();

    const repeated = [...unique, ...unique, ...unique];
    const urls = await env.storage.presignGetMany(repeated);
    expect(env.getQueryCalls()).toBe(1);
    expect(env.getBatchSizes()).toEqual([5]);
    expect(urls.size).toBe(5);
  });

  it("leaves out a key with nothing stored instead of failing the batch", async () => {
    const env = createTestConvex();
    await env.seedFiles(["p1/i1/present.png"]);
    env.resetCounts();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const urls = await env.storage.presignGetMany(["p1/i1/present.png", "p1/i1/missing.png"]);
    expect([...urls.keys()]).toEqual(["p1/i1/present.png"]);
    expect(env.getQueryCalls()).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("p1/i1/missing.png"));
    warn.mockRestore();
  });

  it("gives the same URL presignGet gives for each key", async () => {
    const env = createTestConvex();
    const keys = ["p1/i1/screenshot.png", "p1/i1/audio.webm"];
    await env.seedFiles(keys);
    const urls = await env.storage.presignGetMany(keys);
    for (const key of keys) expect(urls.get(key)).toBe(await env.storage.presignGet(key));
  });

  it("runs at most 4 batch queries at once", async () => {
    const env = createTestConvex();
    const keys = Array.from({ length: 1000 }, (_, i) => `p1/i${i}/screenshot.png`);
    await env.seedFiles(keys);
    let inFlight = 0;
    let maxInFlight = 0;
    const query = env.caller.query;
    const storage = new ConvexStorage({
      ...env.caller,
      query: async (fn, args) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          return await query(fn, args);
        } finally {
          inFlight--;
        }
      },
    });
    const urls = await storage.presignGetMany(keys);
    expect(urls.size).toBe(1000);
    expect(maxInFlight).toBe(4);
  });

  it("files.urls returns null entries for missing keys and URLs for stored keys", async () => {
    const env = createTestConvex();
    await env.seedFiles(["p1/i1/a.png"]);
    env.resetCounts();

    const result = await env.caller.query(api.files.urls, {
      keys: ["p1/i1/a.png", "p1/i1/missing.png"],
    });
    expect(result).toHaveLength(2);
    expect(result[0]?.key).toBe("p1/i1/a.png");
    expect(result[0]?.url).toMatch(/^https?:\/\//);
    expect(result[1]).toEqual({ key: "p1/i1/missing.png", url: null });
  });
});
