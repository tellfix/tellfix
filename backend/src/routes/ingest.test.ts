import { encode } from "fast-png";
import { afterEach, describe, expect, it, vi } from "vitest";

import { generateProjectKey } from "../lib/projectKey.ts";
import { createApp, createMemoryStore, type Storage } from "../parts.ts";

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
          else await new Promise<void>((resolve) => {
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

function makePayload(projectKey: string) {
  return {
    projectKey,
    region: { x: 2, y: 2, width: 8, height: 8 },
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
  return { app, store, project, stub };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /ingest parallel uploads and region crop", () => {
  it("overlaps attachment uploads and region crop in parallel", async () => {
    const { app, store, project, stub } = await makeHarness({ barrier: 7 });

    const res = await app.request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key),
    });

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    // All 6 required uploads + 1 crop upload are stored.
    expect(stub.stored.size).toBe(7);
    // The crop is cut from the screenshot, before the larger parts are read.
    expect(stub.startedKeys.slice(0, 2)).toEqual([
      `${project.id}/${id}/screenshot.png`,
      `${project.id}/${id}/crop.png`,
    ]);
    // Every upload is in flight at once rather than one at a time.
    expect(stub.maxInFlight).toBe(7);
    expect(stub.deletedKeys).toEqual([]);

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
    const { app, store, project, stub } = await makeHarness({
      delayMs: 15,
      failOn: (key) => (key.endsWith("/crop.png") ? new Error("crop put failed") : null),
    });

    const res = await app.request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key),
    });

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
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
    const { app, store, project, stub } = await makeHarness({ delayMs: 15 });

    const res = await app.request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key, invalidPng),
    });

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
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

  it("on a failed upload, waits for the others and removes every file, storing no issue", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const { app, store, project, stub } = await makeHarness({
        delayMs: (key) => (key.endsWith("/recording.mp4") ? 1 : 30),
        failOn: (key) => (key.endsWith("/recording.mp4") ? new Error("video upload failed") : null),
      });
      const createSpy = vi.spyOn(store.issues, "create");

      const res = await app.request("/ingest", {
        method: "POST",
        headers: { "Idempotency-Key": "retry-me" },
        body: makeFullForm(project.key),
      });

      expect(res.status).toBe(500);
      expect(createSpy).not.toHaveBeenCalled();
      expect(await store.issues.listForProject(project.id)).toHaveLength(0);
      // The slower siblings finished writing, then all of them (and the crop) went.
      expect(stub.deletedKeys).toHaveLength(7);
      expect(new Set(stub.deletedKeys)).toEqual(new Set(stub.startedKeys));
      expect(stub.stored.size).toBe(0);
      expect(unhandled).toEqual([]);

      // A retry with the same key is a new upload, kept once it succeeds.
      const ok = await makeHarness({ delayMs: 1 });
      const retry = await ok.app.request("/ingest", {
        method: "POST",
        headers: { "Idempotency-Key": "retry-me" },
        body: makeFullForm(ok.project.key),
      });
      expect(retry.status).toBe(201);
      expect(ok.stub.stored.size).toBe(7);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("an upload that loses the Idempotency-Key race removes its files", async () => {
    // Both requests' puts are in flight together, so both passed the early
    // check before either was stored.
    const { app, store, project, stub } = await makeHarness({ barrier: 14 });
    const send = () =>
      app.request("/ingest", {
        method: "POST",
        headers: { "Idempotency-Key": "same-report" },
        body: makeFullForm(project.key),
      });

    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const { id } = (await a.json()) as { id: string };
    expect(((await b.json()) as { id: string }).id).toBe(id);

    const issues = await store.issues.listForProject(project.id);
    expect(issues.map((i) => i.id)).toEqual([id]);
    // Only the kept report's files are left.
    expect([...stub.stored.keys()].every((key) => key.startsWith(`${project.id}/${id}/`))).toBe(true);
    expect(stub.stored.size).toBe(7);
    expect(stub.deletedKeys).toHaveLength(7);
  });
});
