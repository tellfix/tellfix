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
}

function createStubStorage(opts: StubStorageOptions = {}) {
  let inFlight = 0;
  let maxInFlight = 0;
  const startedKeys: string[] = [];
  const stored = new Map<string, { body: Uint8Array; contentType: string }>();

  const storage: Storage = {
    async put(key, body, contentType) {
      startedKeys.push(key);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const delay = typeof opts.delayMs === "function" ? opts.delayMs(key) : (opts.delayMs ?? 0);
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        const err = opts.failOn?.(key);
        if (err) throw err;
        stored.set(key, { body: new Uint8Array(body), contentType });
      } finally {
        inFlight -= 1;
      }
    },
    async presignGet(key) {
      return `http://localhost:8787/files/${key}`;
    },
  };

  return {
    storage,
    stored,
    startedKeys,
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
    const delayMs = 45;
    const { app, store, project, stub } = await makeHarness({ delayMs });

    const start = performance.now();
    const res = await app.request("/ingest", {
      method: "POST",
      body: makeFullForm(project.key),
    });
    const elapsedMs = performance.now() - start;

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    // All 6 required uploads + 1 crop upload must be stored.
    expect(stub.stored.size).toBe(7);
    // Required uploads must start before the crop upload.
    const cropStartIndex = stub.startedKeys.findIndex((k) => k.endsWith("/crop.png"));
    expect(cropStartIndex).toBe(6);
    // Uploads must overlap concurrently rather than running one at a time.
    expect(stub.maxInFlight).toBeGreaterThanOrEqual(6);
    // Sequential would take >= 7 * 45ms = 315ms; parallel should finish well under half of that.
    expect(elapsedMs).toBeLessThan(delayMs * 3.5);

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

  it("fails fast on required upload error without creating the issue or leaking unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const { app, store, project } = await makeHarness({
        delayMs: (key) => {
          if (key.endsWith("/recording.mp4")) return 5;
          if (key.endsWith("/audio.m4a")) return 20;
          return 80;
        },
        failOn: (key) => {
          if (key.endsWith("/recording.mp4")) return new Error("video upload failed");
          if (key.endsWith("/audio.m4a")) return new Error("audio upload failed");
          return null;
        },
      });
      const createSpy = vi.spyOn(store.issues, "create");

      const start = performance.now();
      const res = await app.request("/ingest", {
        method: "POST",
        body: makeFullForm(project.key),
      });
      const elapsedMs = performance.now() - start;

      expect(res.status).toBe(500);
      expect(createSpy).not.toHaveBeenCalled();
      expect(await store.issues.listForProject(project.id)).toHaveLength(0);
      // Fails fast when recording.mp4 rejects instead of waiting for the 80ms siblings.
      expect(elapsedMs).toBeLessThan(65);

      // Let slower sibling uploads settle to confirm no unhandled rejections occur.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
