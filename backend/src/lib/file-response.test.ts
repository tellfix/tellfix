import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import { filesRoute } from "../routes/files.ts";
import { publicFiles } from "../routes/public-files.ts";
import { LocalStorage } from "../storage/local.ts";
import { R2BucketStorage, type R2BucketLike } from "../storage/r2-bucket.ts";
import type { Storage } from "../storage/types.ts";
import type { AppEnv } from "../types.ts";
import { fileResponse, parseRangeHeader } from "./file-response.ts";
import { publicFileUrl } from "./public-files.ts";

describe("parseRangeHeader", () => {
  it("returns none when absent, empty, non-bytes unit, or multi-range", () => {
    expect(parseRangeHeader(null)).toEqual({ kind: "none" });
    expect(parseRangeHeader("")).toEqual({ kind: "none" });
    expect(parseRangeHeader("items=0-5")).toEqual({ kind: "none" });
    expect(parseRangeHeader("bytes=0-1, 4-5")).toEqual({ kind: "none" });
    // No unit at all, as a broken proxy might forward: ignored, not a 416.
    expect(parseRangeHeader("not-a-range")).toEqual({ kind: "none" });
    expect(parseRangeHeader("0-100")).toEqual({ kind: "none" });
  });

  it("reads a huge sentinel end or suffix as the rest or the whole of the object", () => {
    expect(parseRangeHeader("bytes=0-18446744073709551615")).toEqual({ kind: "range", range: { start: 0 } });
    expect(parseRangeHeader("bytes=-99999999999999999999")).toEqual({ kind: "range", range: { start: 0 } });
  });

  it("parses closed, open-ended, and suffix byte ranges", () => {
    expect(parseRangeHeader("bytes=0-9")).toEqual({ kind: "range", range: { start: 0, end: 9 } });
    expect(parseRangeHeader("BYTES=5-")).toEqual({ kind: "range", range: { start: 5 } });
    expect(parseRangeHeader("bytes=-128")).toEqual({ kind: "range", range: { suffix: 128 } });
  });

  it("marks malformed or inverted bytes ranges as invalid", () => {
    expect(parseRangeHeader("bytes=10-5")).toEqual({ kind: "invalid" });
    expect(parseRangeHeader("bytes=-0")).toEqual({ kind: "invalid" });
    expect(parseRangeHeader("bytes=-")).toEqual({ kind: "invalid" });
    expect(parseRangeHeader("bytes=abc-def")).toEqual({ kind: "invalid" });
    expect(parseRangeHeader("bytes=0")).toEqual({ kind: "invalid" });
  });
});

describe("fileResponse", () => {
  let dir: string;
  let storage: LocalStorage;
  const payload = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "tellfix-file-response-"));
    storage = new LocalStorage({ publicUrl: "http://localhost:8787", dir });
    await storage.put("p/i/video.mp4", payload, "video/mp4");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("serves 200 OK with Accept-Ranges and Content-Length for full reads", async () => {
    const res = await fileResponse(storage, "p/i/video.mp4");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("10");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(payload));
  });

  it("serves 206 Partial Content for closed, open-ended, and suffix ranges", async () => {
    const closed = await fileResponse(storage, "p/i/video.mp4", { rangeHeader: "bytes=2-5" });
    expect(closed.status).toBe(206);
    expect(closed.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(closed.headers.get("content-length")).toBe("4");
    expect(closed.headers.get("accept-ranges")).toBe("bytes");
    expect(closed.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Array.from(new Uint8Array(await closed.arrayBuffer()))).toEqual([2, 3, 4, 5]);

    const open = await fileResponse(storage, "p/i/video.mp4", { rangeHeader: "bytes=7-" });
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(open.headers.get("content-length")).toBe("3");
    expect(Array.from(new Uint8Array(await open.arrayBuffer()))).toEqual([7, 8, 9]);

    const suffix = await fileResponse(storage, "p/i/video.mp4", { rangeHeader: "bytes=-3" });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(suffix.headers.get("content-length")).toBe("3");
    expect(Array.from(new Uint8Array(await suffix.arrayBuffer()))).toEqual([7, 8, 9]);
  });

  it("falls back to 200 OK for multi-range requests", async () => {
    const res = await fileResponse(storage, "p/i/video.mp4", { rangeHeader: "bytes=0-1, 4-5" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("10");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(payload));
  });

  it("returns 416 with Content-Range bytes */<size> for out-of-bounds or invalid ranges", async () => {
    for (const rangeHeader of ["bytes=10-15", "bytes=5-2", "bytes=-0", "bytes=bad"]) {
      const res = await fileResponse(storage, "p/i/video.mp4", { rangeHeader });
      expect(res.status).toBe(416);
      expect(res.headers.get("content-range")).toBe("bytes */10");
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("answers a malformed range with 416 without leaning on how a driver reads a bad range", async () => {
    // A custom driver that streams the whole object for any range it is given.
    const ranges: unknown[] = [];
    const lax: Storage = {
      put: async () => undefined,
      presignGet: async (k) => `https://example.com/${k}`,
      readStream: async (_k, range) => {
        ranges.push(range);
        return {
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(payload);
              controller.close();
            },
          }),
          size: payload.byteLength,
        };
      },
    };
    const res = await fileResponse(lax, "p/i/video.mp4", { rangeHeader: "bytes=5-2" });
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe("bytes */10");
    expect(ranges).toEqual([undefined]);
  });

  it("answers 404 for a key naming a directory, not a 200 that breaks mid-body", async () => {
    expect((await fileResponse(storage, "p/i")).status).toBe(404);
  });

  it("returns 404 for missing keys even when a Range header is sent", async () => {
    expect((await fileResponse(storage, "p/i/missing.mp4")).status).toBe(404);
    expect((await fileResponse(storage, "p/i/missing.mp4", { rangeHeader: "bytes=0-3" })).status).toBe(404);
    expect((await fileResponse(storage, "p/i/missing.mp4", { rangeHeader: "bytes=5-2" })).status).toBe(404);
  });

  it("falls back to storage.read when a custom driver omits readStream", async () => {
    const readOnly: Storage = {
      put: async () => undefined,
      presignGet: async (k) => `https://example.com/${k}`,
      read: async (k) => {
        if (k !== "p/i/video.mp4") throw new Error("missing");
        return payload;
      },
    };

    const full = await fileResponse(readOnly, "p/i/video.mp4");
    expect(full.status).toBe(200);
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("content-length")).toBe("10");
    expect(Array.from(new Uint8Array(await full.arrayBuffer()))).toEqual(Array.from(payload));

    const partial = await fileResponse(readOnly, "p/i/video.mp4", { rangeHeader: "bytes=3-6" });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 3-6/10");
    expect(partial.headers.get("content-length")).toBe("4");
    expect(Array.from(new Uint8Array(await partial.arrayBuffer()))).toEqual([3, 4, 5, 6]);

    const oob = await fileResponse(readOnly, "p/i/video.mp4", { rangeHeader: "bytes=99-" });
    expect(oob.status).toBe(416);
    expect(oob.headers.get("content-range")).toBe("bytes */10");

    expect((await fileResponse(readOnly, "p/i/nope.mp4")).status).toBe(404);
  });
});

describe("filesRoute and publicFiles routes", () => {
  const secret = "test-secret";
  const data = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);

  function makeR2Storage() {
    const arrayBufferSpy = vi.fn();
    const bucket: R2BucketLike = {
      put: async () => ({}),
      head: async (key) => (key === "proj_1/issue_1/clip.mp4" ? { size: data.byteLength } : null),
      get: async (key, options) => {
        if (key !== "proj_1/issue_1/clip.mp4") return null;
        let slice = data;
        const r = options?.range;
        if (r) {
          if ("suffix" in r) slice = data.subarray(Math.max(0, data.byteLength - r.suffix));
          else {
            const start = r.offset ?? 0;
            const end = r.length !== undefined ? start + r.length : data.byteLength;
            slice = data.subarray(start, Math.min(end, data.byteLength));
          }
        }
        return {
          size: data.byteLength,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              if (slice.byteLength > 0) controller.enqueue(slice);
              controller.close();
            },
          }),
          arrayBuffer: async () => {
            arrayBufferSpy();
            return slice.slice().buffer;
          },
        };
      },
      delete: async () => undefined,
    };
    return { storage: new R2BucketStorage(bucket, { publicUrl: "https://app.example.com" }), arrayBufferSpy };
  }

  function makeTestApp(opts: {
    storage: Storage;
    uid?: string | null;
    member?: boolean;
  }) {
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("deps", {
        storage: opts.storage,
        options: { secret, publicUrl: "https://app.example.com", dashboardOrigin: "https://app.example.com" },
        billing: { disabled: true, exemptEmails: [], reviewerEmail: null },
      } as unknown as Deps);
      c.set("store", {
        projects: {
          get: async (id: string) =>
            id === "proj_1" ? { id: "proj_1", teamId: "team_1", name: "P", key: "k", allowedOrigins: [] } : null,
        },
        teams: {
          get: async (id: string) => (id === "team_1" ? { id: "team_1", name: "T", createdAt: new Date(0) } : null),
          membership: async () => (opts.member ? { teamId: "team_1", userId: opts.uid ?? "", role: "member" } : null),
        },
      } as unknown as AppEnv["Variables"]["store"]);
      c.set("authUser", { token: opts.uid ? { sub: opts.uid } : null } as never);
      await next();
    });
    app.route("/api/files", filesRoute);
    app.route("/f", publicFiles);
    return app;
  }

  it("enforces auth before streaming on /api/files/* and supports Range requests", async () => {
    const { storage, arrayBufferSpy } = makeR2Storage();

    const unauth = makeTestApp({ storage, uid: null, member: false });
    expect((await unauth.request("/api/files/proj_1/issue_1/clip.mp4")).status).toBe(401);

    const nonMember = makeTestApp({ storage, uid: "user_2", member: false });
    expect((await nonMember.request("/api/files/proj_1/issue_1/clip.mp4")).status).toBe(404);

    const memberApp = makeTestApp({ storage, uid: "user_1", member: true });
    const partial = await memberApp.request("/api/files/proj_1/issue_1/clip.mp4", {
      headers: { Range: "bytes=2-5" },
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-type")).toBe("video/mp4");
    expect(partial.headers.get("content-range")).toBe("bytes 2-5/8");
    expect(partial.headers.get("content-length")).toBe("4");
    expect(partial.headers.get("accept-ranges")).toBe("bytes");
    expect(Array.from(new Uint8Array(await partial.arrayBuffer()))).toEqual([30, 40, 50, 60]);

    // Safari probes media with bytes=0-1 and plays only after a 206 for it.
    const probe = await memberApp.request("/api/files/proj_1/issue_1/clip.mp4", {
      headers: { Range: "bytes=0-1" },
    });
    expect(probe.status).toBe(206);
    expect(probe.headers.get("content-range")).toBe("bytes 0-1/8");
    expect(probe.headers.get("content-length")).toBe("2");
    expect(Array.from(new Uint8Array(await probe.arrayBuffer()))).toEqual([10, 20]);

    // An end past EOF, as players send, is clamped to the last byte.
    const pastEof = await memberApp.request("/api/files/proj_1/issue_1/clip.mp4", {
      headers: { Range: "bytes=4-999999" },
    });
    expect(pastEof.status).toBe(206);
    expect(pastEof.headers.get("content-range")).toBe("bytes 4-7/8");
    expect(Array.from(new Uint8Array(await pastEof.arrayBuffer()))).toEqual([50, 60, 70, 80]);

    // HEAD answers with the GET's headers and no body.
    const head = await memberApp.request("/api/files/proj_1/issue_1/clip.mp4", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("8");
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    expect(await head.text()).toBe("");

    // A key that could climb out of the store is refused before access checks.
    expect((await memberApp.request("/api/files/proj_1/..%2F..%2Fsecret")).status).toBe(404);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
  });

  it("validates tokens on /f/:token, preserves immutable Cache-Control, and supports Range requests", async () => {
    const { storage, arrayBufferSpy } = makeR2Storage();
    const app = makeTestApp({ storage });

    expect((await app.request("/f/invalid-token")).status).toBe(404);

    const url = new URL(
      publicFileUrl({ publicUrl: "https://app.example.com", secret }, "proj_1/issue_1/clip.mp4"),
    );
    const full = await app.request(url.pathname);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("video/mp4");
    expect(full.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("content-length")).toBe("8");
    expect(Array.from(new Uint8Array(await full.arrayBuffer()))).toEqual(Array.from(data));

    const suffix = await app.request(url.pathname, { headers: { Range: "bytes=-3" } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(suffix.headers.get("content-range")).toBe("bytes 5-7/8");
    expect(suffix.headers.get("content-length")).toBe("3");
    expect(Array.from(new Uint8Array(await suffix.arrayBuffer()))).toEqual([60, 70, 80]);

    const oob = await app.request(url.pathname, { headers: { Range: "bytes=99-100" } });
    expect(oob.status).toBe(416);
    expect(oob.headers.get("content-range")).toBe("bytes */8");
    // A 416 is about the request, not the file: it is not cached for a year.
    expect(oob.headers.get("cache-control")).toBeNull();
    expect(arrayBufferSpy).not.toHaveBeenCalled();
  });
});
