import { encode } from "fast-png";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveDeps } from "../deps.ts";
import * as dispatchModule from "../integrations/dispatch.ts";
import { EVERYONE_TEAM } from "../lib/access.ts";
import * as cropModule from "../lib/crop.ts";
import { generateProjectKey } from "../lib/projectKey.ts";
import { toTicket } from "../lib/serialize.ts";
import { createApp, createMemoryStore, type Storage } from "../parts.ts";
import type { AppEnv } from "../types.ts";
import { createExtensionRoute } from "./extension.ts";

const VALID_PNG = encode({
  width: 16,
  height: 16,
  channels: 4,
  depth: 8,
  data: new Uint8Array(16 * 16 * 4).fill(200),
});

interface StubStorageOptions {
  delayMs?: number | ((key: string) => number);
  failOn?: (key: string) => Error | null;
  /** Hold every put until this many have started (or a second has passed):
   *  puts that run one at a time never all get in flight. */
  barrier?: number;
}

function createStubStorage(opts: StubStorageOptions = {}) {
  let inFlight = 0;
  let maxInFlight = 0;
  const startedKeys: string[] = [];
  const deletedKeys: string[] = [];
  const writing = new Set<string>();
  const stored = new Map<string, { body: Uint8Array; contentType: string }>();
  const waiting: (() => void)[] = [];

  const storage: Storage = {
    async put(key, body, contentType) {
      startedKeys.push(key);
      writing.add(key);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (opts.barrier) {
          if (startedKeys.length >= opts.barrier) for (const release of waiting.splice(0)) release();
          else
            await new Promise<void>((resolve) => {
              waiting.push(resolve);
              setTimeout(resolve, 1000);
            });
        }
        const delay = typeof opts.delayMs === "function" ? opts.delayMs(key) : (opts.delayMs ?? 0);
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        const err = opts.failOn?.(key);
        if (err) throw err;
        stored.set(key, { body: new Uint8Array(body), contentType });
      } finally {
        writing.delete(key);
        inFlight -= 1;
      }
    },
    async presignGet(key) {
      return `http://localhost:8787/files/${key}`;
    },
    async delete(keys) {
      // A delete while a put is still running would miss what it writes.
      expect(keys.filter((key) => writing.has(key))).toEqual([]);
      for (const key of keys) {
        deletedKeys.push(key);
        stored.delete(key);
      }
    },
  };

  return {
    storage,
    stored,
    startedKeys,
    deletedKeys,
    get maxInFlight() {
      return maxInFlight;
    },
  };
}

const PUBLIC_URL = "http://localhost:8787";
const SVG_MARKER = '<svg xmlns="http://www.w3.org/2000/svg"><text>svg-upload-test</text></svg>';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

function makePayload(projectKey: string, opts: { region?: boolean } = {}) {
  return {
    projectKey,
    ...(opts.region !== false && { region: { x: 2, y: 2, width: 8, height: 8 } }),
    text: "multi-attachment report",
    metadata: {
      url: "http://host/app",
      title: "App",
      viewport: { width: 16, height: 16 },
      devicePixelRatio: 1,
      userAgent: "UA",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
  };
}

function makeFullForm(projectKey: string, screenshotBytes: Uint8Array = VALID_PNG) {
  const fd = new FormData();
  fd.append("json", JSON.stringify(makePayload(projectKey)));
  fd.append("screenshot", new File([new Uint8Array(screenshotBytes)], "s.png", { type: "image/png" }));
  fd.append("video", new File([new Uint8Array([1, 2, 3])], "r.mp4", { type: "video/mp4" }));
  fd.append("session", new File([new Uint8Array([4, 5, 6])], "session.json.gz", { type: "application/gzip" }));
  fd.append(
    "events",
    new File(
      [JSON.stringify({ v: 1, events: [{ at: 1000, type: "tap", label: "Save", element: "button", x: 1, y: 2 }] })],
      "events.json",
      { type: "application/json" },
    ),
  );
  fd.append(
    "crash",
    new File(
      [
        JSON.stringify({
          kind: "crash",
          at: 2000,
          reason: "REASON_CRASH",
          signal: "SIGABRT",
          stack: "frame 0\nframe 1",
          appVersion: "1.0.0",
          build: "1",
        }),
      ],
      "crash.json",
      { type: "application/json" },
    ),
  );
  fd.append("audio", new File([new Uint8Array([7, 8, 9])], "a.m4a", { type: "audio/mp4" }));
  return fd;
}

async function makeHarness(storageOpts: StubStorageOptions = {}) {
  const store = createMemoryStore();
  const stub = createStubStorage(storageOpts);
  const app = createApp({
    store,
    storage: stub.storage,
    options: { secret: "s", publicUrl: "http://localhost:8787", dashboardOrigin: "http://localhost:5173" },
  });
  const project = await store.projects.create({
    teamId: "team-1",
    name: "Shop",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  const pending: Promise<unknown>[] = [];
  const executionCtx = {
    waitUntil(task: Promise<unknown>) {
      pending.push(task);
    },
    passThroughOnException() {},
    props: undefined,
  };
  const request = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`http://localhost${path}`, init), undefined, executionCtx);
  const drainBackground = async () => {
    while (pending.length > 0) {
      const batch = pending.splice(0);
      await Promise.allSettled(batch);
    }
  };
  return { app, store, project, stub, executionCtx, request, drainBackground };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /ingest parallel uploads and region crop", () => {
  it("overlaps required attachment uploads in parallel and defers region crop to background", async () => {
    const { store, project, stub, request, drainBackground } = await makeHarness({ barrier: 6 });

    const res = await request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key),
    });

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    // All 6 required uploads were in flight together before HTTP 201.
    expect(stub.maxInFlight).toBe(6);
    expect(stub.deletedKeys).toEqual([]);

    await drainBackground();

    // All 6 required uploads + 1 background crop upload are stored.
    expect(stub.stored.size).toBe(7);
    expect(stub.stored.has(`${project.id}/${id}/crop.png`)).toBe(true);

    const [issue] = await store.issues.listForProject(project.id);
    expect(issue).toMatchObject({
      id,
      screenshotKey: `${project.id}/${id}/screenshot.png`,
      cropKey: `${project.id}/${id}/crop.png`,
      videoKey: `${project.id}/${id}/recording.mp4`,
      videoMime: "video/mp4",
      sessionKey: `${project.id}/${id}/session.json.gz`,
      eventsKey: `${project.id}/${id}/events.json`,
      crashKey: `${project.id}/${id}/crash.json`,
      audioKey: `${project.id}/${id}/audio.m4a`,
      audioMime: "audio/mp4",
    });
  });

  it("isolates crop upload failure and stores cropKey as null", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, project, stub, request, drainBackground } = await makeHarness({
      delayMs: 15,
      failOn: (key) => (key.endsWith("/crop.png") ? new Error("crop put failed") : null),
    });

    const res = await request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key),
    });

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await drainBackground();
    expect(errSpy).toHaveBeenCalledWith("[ingest] region crop failed:", expect.any(Error));

    const [issue] = await store.issues.listForProject(project.id);
    expect(issue).toMatchObject({
      id,
      screenshotKey: `${project.id}/${id}/screenshot.png`,
      cropKey: null,
      videoKey: `${project.id}/${id}/recording.mp4`,
      sessionKey: `${project.id}/${id}/session.json.gz`,
      audioKey: `${project.id}/${id}/audio.m4a`,
    });
    expect(stub.stored.has(`${project.id}/${id}/crop.png`)).toBe(false);
    expect(stub.stored.size).toBe(6);
  });

  it("isolates cropRegion decode failure without blocking other uploads", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const invalidPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const { store, project, stub, request, drainBackground } = await makeHarness({ delayMs: 15 });

    const res = await request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key, invalidPng),
    });

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await drainBackground();
    expect(errSpy).toHaveBeenCalledWith("[ingest] region crop failed:", expect.any(Error));

    const [issue] = await store.issues.listForProject(project.id);
    expect(issue).toMatchObject({
      id,
      screenshotKey: `${project.id}/${id}/screenshot.png`,
      cropKey: null,
      videoKey: `${project.id}/${id}/recording.mp4`,
      audioKey: `${project.id}/${id}/audio.m4a`,
    });
    expect(stub.startedKeys.some((k) => k.endsWith("/crop.png"))).toBe(false);
    expect(stub.stored.size).toBe(6);
  });

  it("keeps a report whose PNG is too large to crop, without the crop", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // A header claiming 300000x300000 RGBA (360 GB decoded) over a tiny body.
    const header = new Uint8Array(33);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(header.buffer).setUint32(16, 300_000);
    new DataView(header.buffer).setUint32(20, 300_000);
    header.set([8, 6, 0, 0, 0], 24);
    const { store, project, request, drainBackground } = await makeHarness();

    const res = await request("/ingest", { method: "POST", body: makeFullForm(project.key, header) });

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await drainBackground();
    expect(errSpy).toHaveBeenCalledWith("[ingest] region crop failed:", expect.any(Error));
    const [issue] = await store.issues.listForProject(project.id);
    expect(issue).toMatchObject({ id, screenshotKey: `${project.id}/${id}/screenshot.png`, cropKey: null });
  });

  it("on a failed upload, waits for the others and removes every file, storing no issue", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const { store, project, stub, request } = await makeHarness({
        delayMs: (key) => (key.endsWith("/recording.mp4") ? 1 : 30),
        failOn: (key) => (key.endsWith("/recording.mp4") ? new Error("video upload failed") : null),
      });
      const createSpy = vi.spyOn(store.issues, "create");

      const res = await request("/ingest", {
        method: "POST",
        headers: { "Idempotency-Key": "retry-me" },
        body: makeFullForm(project.key),
      });

      expect(res.status).toBe(500);
      expect(createSpy).not.toHaveBeenCalled();
      expect(await store.issues.listForProject(project.id)).toHaveLength(0);
      // The slower siblings finished writing, then all 6 required uploads went (crop never started).
      expect(stub.deletedKeys).toHaveLength(6);
      expect(new Set(stub.deletedKeys)).toEqual(new Set(stub.startedKeys));
      expect(stub.stored.size).toBe(0);
      expect(unhandled).toEqual([]);

      // A retry with the same key is a new upload, kept once it succeeds.
      const ok = await makeHarness({ delayMs: 1 });
      const retry = await ok.request("/ingest", {
        method: "POST",
        headers: { "Idempotency-Key": "retry-me" },
        body: makeFullForm(ok.project.key),
      });
      expect(retry.status).toBe(201);
      await ok.drainBackground();
      expect(ok.stub.stored.size).toBe(7);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("an upload that loses the Idempotency-Key race removes its files and skips background crop", async () => {
    // Both requests' 6 required puts are in flight together, so both passed
    // the early check before either was stored.
    const { store, project, stub, request, drainBackground } = await makeHarness({ barrier: 12 });
    const cropSpy = vi.spyOn(cropModule, "cropRegion");
    const setCropSpy = vi.spyOn(store.issues, "setCropKey");
    const send = () =>
      request("/ingest", {
        method: "POST",
        headers: { "Idempotency-Key": "same-report" },
        body: makeFullForm(project.key),
      });

    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const { id } = (await a.json()) as { id: string };
    expect(((await b.json()) as { id: string }).id).toBe(id);

    await drainBackground();

    const issues = await store.issues.listForProject(project.id);
    expect(issues.map((i) => i.id)).toEqual([id]);
    // Only the winning upload scheduled cropping and updated cropKey.
    expect(cropSpy).toHaveBeenCalledTimes(1);
    expect(setCropSpy).toHaveBeenCalledTimes(1);
    expect(setCropSpy).toHaveBeenCalledWith(id, `${project.id}/${id}/crop.png`);
    // Only the kept report's 7 files (6 required + crop.png) are left.
    expect([...stub.stored.keys()].every((key) => key.startsWith(`${project.id}/${id}/`))).toBe(true);
    expect(stub.stored.size).toBe(7);
    expect(stub.deletedKeys).toHaveLength(6);
  });

  it("returns HTTP 201 without awaiting cropRegion, then populates cropKey and crop.png in background", async () => {
    let resolveCrop!: (value: Uint8Array | null) => void;
    const cropPromise = new Promise<Uint8Array | null>((resolve) => {
      resolveCrop = resolve;
    });
    vi.spyOn(cropModule, "cropRegion").mockReturnValueOnce(cropPromise);

    const { store, project, stub, request, drainBackground } = await makeHarness();

    const res = await request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key),
    });

    // HTTP 201 returned before cropRegion resolved.
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await store.issues.get(id))?.cropKey).toBeNull();
    expect(stub.stored.has(`${project.id}/${id}/crop.png`)).toBe(false);

    // Once cropRegion finishes in the background, crop.png is uploaded and cropKey is set.
    resolveCrop(VALID_PNG);
    await drainBackground();

    expect((await store.issues.get(id))?.cropKey).toBe(`${project.id}/${id}/crop.png`);
    expect(stub.stored.get(`${project.id}/${id}/crop.png`)?.contentType).toBe("image/png");
  });

  it("removes a late crop when the report was deleted while the worker ran", async () => {
    let finish!: (value: Uint8Array) => void;
    vi.spyOn(cropModule, "cropRegion").mockReturnValueOnce(
      new Promise<Uint8Array>((resolve) => {
        finish = resolve;
      }),
    );
    const { store, project, stub, request, drainBackground } = await makeHarness();
    const res = await request("/ingest", { method: "POST", body: makeFullForm(project.key) });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await store.projects.delete(project.id);
    expect(await store.issues.get(id)).toBeNull();
    finish(VALID_PNG);
    await drainBackground();
    const key = `${project.id}/${id}/crop.png`;
    expect(stub.deletedKeys).toEqual([key]);
    expect(stub.stored.has(key)).toBe(false);
  });

  it.each([false, true])("keeps an upload only when the failed crop write committed (%s)", async (committed) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, project, stub, request, drainBackground } = await makeHarness();
    const attach = store.issues.setCropKey.bind(store.issues);
    vi.spyOn(store.issues, "setCropKey").mockImplementationOnce(async (id, key) => {
      if (committed) await attach(id, key);
      throw new Error("lost acknowledgement");
    });
    const res = await request("/ingest", { method: "POST", body: makeFullForm(project.key) });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await drainBackground();
    const key = `${project.id}/${id}/crop.png`;
    expect((await store.issues.get(id))?.cropKey).toBe(committed ? key : null);
    expect(stub.deletedKeys).toEqual(committed ? [] : [key]);
    expect(stub.stored.has(key)).toBe(committed);
  });

  it("POST /api/extension/reports returns HTTP 201 before cropRegion completes, then populates cropKey", async () => {
    let resolveCrop!: (value: Uint8Array | null) => void;
    const cropPromise = new Promise<Uint8Array | null>((resolve) => {
      resolveCrop = resolve;
    });
    vi.spyOn(cropModule, "cropRegion").mockReturnValueOnce(cropPromise);

    const { store, stub, executionCtx, drainBackground } = await makeHarness();
    const project = await store.projects.create({
      teamId: EVERYONE_TEAM.id,
      name: "Ext",
      key: generateProjectKey(),
      allowedOrigins: [],
    });
    const extApp = new Hono<AppEnv>();
    const extDeps = resolveDeps({
      store,
      storage: stub.storage,
      options: { secret: "s", publicUrl: "http://localhost:8787", dashboardOrigin: "http://localhost:5173" },
    });
    extApp.use("*", async (c, next) => {
      c.set("store", store);
      c.set("deps", extDeps);
      c.set("authVia", "token");
      c.set("authUser", {
        session: { expires: "2099-01-01T00:00:00.000Z" },
        token: { sub: "user-1", email: "ada@example.com", name: "Ada" },
      });
      await next();
    });
    extApp.route("/api/extension", createExtensionRoute());

    const res = await extApp.fetch(
      new Request("http://localhost/api/extension/reports", {
        method: "POST",
        body: makeFullForm(project.key),
      }),
      undefined,
      executionCtx,
    );

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await store.issues.get(id))?.cropKey).toBeNull();
    expect(stub.stored.has(`${project.id}/${id}/crop.png`)).toBe(false);

    resolveCrop(VALID_PNG);
    await drainBackground();

    expect((await store.issues.get(id))?.cropKey).toBe(`${project.id}/${id}/crop.png`);
    expect(stub.stored.has(`${project.id}/${id}/crop.png`)).toBe(true);
  });

  it("waits for background crop before deliverIssue so tickets include crop.png, and still delivers on crop error or null", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { project, stub, request, drainBackground } = await makeHarness();
    const deliveredCropFiles: Array<string | undefined> = [];

    vi.spyOn(dispatchModule, "deliverIssue").mockImplementation(async (deps, issueId) => {
      const issue = await deps.store.issues.get(issueId);
      const ticket = issue
        ? toTicket(issue, {
            dashboardOrigin: deps.options.dashboardOrigin,
            fileUrl: (key) => `http://localhost:8787/files/${key}`,
            loadFile: async (key) => stub.stored.get(key)?.body ?? new Uint8Array(),
          })
        : null;
      deliveredCropFiles.push(ticket?.files?.crop?.name);
      return [];
    });

    // 1. Crop succeeds: deliverIssue sees cropKey and toTicket includes crop.png.
    let resolveCrop!: (value: Uint8Array | null) => void;
    vi.spyOn(cropModule, "cropRegion").mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCrop = resolve;
      }),
    );
    const okRes = await request("/ingest", { method: "POST", body: makeFullForm(project.key) });
    expect(okRes.status).toBe(201);
    expect(deliveredCropFiles).toEqual([]);
    resolveCrop(VALID_PNG);
    await drainBackground();
    expect(deliveredCropFiles).toEqual(["crop.png"]);

    // 2. Crop throws: deliverIssue still runs without crop.png.
    vi.spyOn(cropModule, "cropRegion").mockRejectedValueOnce(new Error("boom"));
    const failRes = await request("/ingest", { method: "POST", body: makeFullForm(project.key) });
    expect(failRes.status).toBe(201);
    await drainBackground();
    expect(errSpy).toHaveBeenCalledWith("[ingest] region crop failed:", expect.any(Error));
    expect(deliveredCropFiles).toEqual(["crop.png", undefined]);

    // 3. Crop returns null (degenerate region): deliverIssue still runs without crop.png.
    vi.spyOn(cropModule, "cropRegion").mockResolvedValueOnce(null);
    const nullRes = await request("/ingest", { method: "POST", body: makeFullForm(project.key) });
    expect(nullRes.status).toBe(201);
    await drainBackground();
    expect(deliveredCropFiles).toEqual(["crop.png", undefined, undefined]);
  });

  it("a screenshot that isn't PNG, JPEG or WebP is a 400 before any part is uploaded", async () => {
    const { app, store, project, stub } = await makeHarness();

    const res = await app.request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key, new TextEncoder().encode(SVG_MARKER)),
    });

    expect(res.status).toBe(400);
    expect(stub.startedKeys).toEqual([]);
    expect(stub.deletedKeys).toEqual([]);
    expect(await store.issues.listForProject(project.id)).toHaveLength(0);
  });

  it("stores a JPEG screenshot as .jpg beside the other parts, with no crop", async () => {
    const { app, store, project, stub } = await makeHarness();

    const res = await app.request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key, JPEG_BYTES),
    });

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(stub.stored.get(`${project.id}/${id}/screenshot.jpg`)?.contentType).toBe("image/jpeg");
    expect(stub.startedKeys.some((k) => k.endsWith("/crop.png"))).toBe(false);
    expect(stub.stored.size).toBe(6);
    const [issue] = await store.issues.listForProject(project.id);
    expect(issue).toMatchObject({ screenshotKey: `${project.id}/${id}/screenshot.jpg`, cropKey: null });
  });
});

async function setup() {
  const store = createMemoryStore();
  const project = await store.projects.create({
    teamId: "team-1",
    name: "Test",
    key: "pk_test_svg_guard",
    allowedOrigins: [],
  });
  const put = vi.fn<Storage["put"]>().mockResolvedValue(undefined);
  const presignGet = vi.fn<Storage["presignGet"]>().mockImplementation(async (key) => `https://cdn.test/${key}`);
  const app = createApp({
    store,
    storage: { put, presignGet },
    options: {
      publicUrl: PUBLIC_URL,
      dashboardOrigin: "http://localhost:5173",
      secret: "test-secret-000000000000000000000000",
    },
  });
  return { app, project, put };
}

describe("POST /ingest screenshot validation", () => {
  it("rejects image/svg+xml uploads with 400 and never calls storage.put", async () => {
    const { app, project, put } = await setup();
    const form = new FormData();
    form.set("json", JSON.stringify(makePayload(project.key, { region: false })));
    form.set("screenshot", new File([SVG_MARKER], "screenshot.svg", { type: "image/svg+xml" }));

    const res = await app.fetch(new Request(`${PUBLIC_URL}/ingest`, { method: "POST", body: form }));
    expect(res.status).toBe(400);
    expect(put).not.toHaveBeenCalled();
  });

  it("rejects spoofed image/png uploads containing SVG bytes with 400 and never calls storage.put", async () => {
    const { app, project, put } = await setup();
    const form = new FormData();
    form.set("json", JSON.stringify(makePayload(project.key, { region: false })));
    form.set("screenshot", new File([SVG_MARKER], "screenshot.png", { type: "image/png" }));

    const res = await app.fetch(new Request(`${PUBLIC_URL}/ingest`, { method: "POST", body: form }));
    expect(res.status).toBe(400);
    expect(put).not.toHaveBeenCalled();
  });

  it("stores valid PNG, JPEG, and WebP screenshots with canonical MIME type and matching extension", async () => {
    const { app, project, put } = await setup();
    const cases = [
      { bytes: PNG_BYTES, name: "s.png", type: "image/png; charset=binary", expectedMime: "image/png", ext: "png" },
      { bytes: JPEG_BYTES, name: "s.jpg", type: "image/jpeg", expectedMime: "image/jpeg", ext: "jpg" },
      { bytes: WEBP_BYTES, name: "s.webp", type: "image/webp", expectedMime: "image/webp", ext: "webp" },
    ] as const;

    for (const c of cases) {
      put.mockClear();
      const form = new FormData();
      form.set("json", JSON.stringify(makePayload(project.key, { region: false })));
      form.set("screenshot", new File([c.bytes], c.name, { type: c.type }));

      const res = await app.fetch(new Request(`${PUBLIC_URL}/ingest`, { method: "POST", body: form }));
      expect(res.status).toBe(201);
      expect(put).toHaveBeenCalledTimes(1);
      const [key, , contentType] = put.mock.calls[0]!;
      expect(key).toMatch(new RegExp(`^${project.id}/[^/]+/screenshot\\.${c.ext}$`));
      expect(contentType).toBe(c.expectedMime);
    }
  });
});
