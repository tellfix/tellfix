import { describe, expect, it } from "vitest";

import { createApp } from "../src/create-app.ts";
import type { IngestRateLimit } from "../src/deps.ts";
import { fromEnv } from "../src/from-env.ts";
import { getStore } from "../src/store/index.ts";
import { makeProject, makeUser } from "./helpers.ts";

const PNG = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], "s.png", { type: "image/png" });

function form(projectKey: string) {
  const fd = new FormData();
  fd.append(
    "json",
    JSON.stringify({
      projectKey,
      text: "broken",
      metadata: {
        url: "http://host/app",
        title: "App",
        viewport: { width: 800, height: 600 },
        devicePixelRatio: 1,
        userAgent: "UA",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
      },
    }),
  );
  fd.append("screenshot", PNG);
  return fd;
}

/** The env-built app (its store counts) with these limits. */
function appWith(ingestRateLimit: Partial<IngestRateLimit>) {
  const deps = fromEnv();
  return createApp({ ...deps, options: { ...deps.options, ingestRateLimit } });
}

const minute = 60_000;

describe("POST /ingest rate limits", () => {
  it("answers 429 with Retry-After once one IP has sent its share", async () => {
    const project = await makeProject((await makeUser()).id);
    const app = appWith({ perIp: { max: 2, windowMs: 10 * minute }, perProject: null });
    const send = (ip: string, headers: Record<string, string> = {}) =>
      app.request("/ingest", {
        method: "POST",
        body: form(project.key),
        headers: { "cf-connecting-ip": ip, ...headers },
      });

    expect((await send("203.0.113.1")).status).toBe(201);
    expect((await send("203.0.113.1")).status).toBe(201);
    const limited = await send("203.0.113.1", { origin: "https://customer.example" });
    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(590);
    expect(retryAfter).toBeLessThanOrEqual(600);
    expect(await limited.json()).toEqual({ error: "Too many reports. Try again later.", retryAfter });
    // A widget on another origin may read when to try again.
    expect(limited.headers.get("access-control-expose-headers")).toMatch(/retry-after/i);

    // Someone else is not held back.
    expect((await send("203.0.113.2")).status).toBe(201);
  });

  it("limits an IP before reading what it sent", async () => {
    const app = appWith({ perIp: { max: 1, windowMs: minute }, perProject: null });
    const junk = () =>
      app.request("/ingest", { method: "POST", body: new FormData(), headers: { "x-forwarded-for": "198.51.100.7" } });
    expect((await junk()).status).toBe(400);
    expect((await junk()).status).toBe(429);
  });

  it("skips the per-IP limit when the IP is unknown", async () => {
    const project = await makeProject((await makeUser()).id);
    const app = appWith({ perIp: { max: 1, windowMs: minute }, perProject: null });
    for (let i = 0; i < 3; i++) {
      expect((await app.request("/ingest", { method: "POST", body: form(project.key) })).status).toBe(201);
    }
  });

  it("caps one project across every IP, and leaves other projects alone", async () => {
    const user = await makeUser();
    const [busy, quiet] = [await makeProject(user.id), await makeProject(user.id)];
    const app = appWith({ perIp: null, perProject: { max: 2, windowMs: minute } });
    const send = (key: string, ip: string) =>
      app.request("/ingest", { method: "POST", body: form(key), headers: { "cf-connecting-ip": ip } });

    expect((await send(busy.key, "203.0.113.1")).status).toBe(201);
    expect((await send(busy.key, "203.0.113.2")).status).toBe(201);
    expect((await send(busy.key, "203.0.113.3")).status).toBe(429);
    expect((await send(quiet.key, "203.0.113.3")).status).toBe(201);
  });

  it("doesn't spend a project's share on origins it refuses", async () => {
    const project = await makeProject((await makeUser()).id, ["https://allowed.example"]);
    const app = appWith({ perIp: null, perProject: { max: 1, windowMs: minute } });
    const send = (origin: string) =>
      app.request("/ingest", { method: "POST", body: form(project.key), headers: { origin } });

    expect((await send("https://evil.example")).status).toBe(403);
    expect((await send("https://evil.example")).status).toBe(403);
    expect((await send("https://allowed.example")).status).toBe(201);
    expect((await send("https://allowed.example")).status).toBe(429);
  });

  it("counts in the store, so every instance of the app shares one count", async () => {
    const project = await makeProject((await makeUser()).id);
    // Two apps over one store: two replicas, or two Workers isolates.
    const limit = { perIp: { max: 1, windowMs: minute }, perProject: null };
    const [one, two] = [appWith(limit), appWith(limit)];
    const send = (app: typeof one) =>
      app.request("/ingest", { method: "POST", body: form(project.key), headers: { "cf-connecting-ip": "192.0.2.9" } });

    expect((await send(one)).status).toBe(201);
    expect((await send(two)).status).toBe(429);
  });

  it("counts in memory, per instance, over a store without rateLimits", async () => {
    // The core alone: projects and issues, no rate-limit module.
    const { projects, issues } = getStore();
    const limit = { perIp: { max: 1, windowMs: minute }, perProject: null };
    const { storage, options } = fromEnv();
    const app = createApp({ store: { projects, issues }, storage, options: { ...options, ingestRateLimit: limit } });
    const project = await makeProject((await makeUser()).id);
    const send = () =>
      app.request("/ingest", {
        method: "POST",
        body: form(project.key),
        headers: { "cf-connecting-ip": "192.0.2.10" },
      });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(429);
  });
});
