import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import type { IngestRateLimit, ProxyTrust } from "../src/deps.ts";
import { fromEnv } from "../src/from-env.ts";
import { getStore } from "../src/store/index.ts";
import { authCookie, makeProject, makeUser } from "./helpers.ts";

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
function appWith(ingestRateLimit: Partial<IngestRateLimit>, proxyTrust: ProxyTrust = { mode: "cloudflare" }) {
  const deps = fromEnv();
  return createApp({ ...deps, options: { ...deps.options, ingestRateLimit, proxyTrust } });
}

async function withHttpServer<T>(app: ReturnType<typeof createApp>, run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once("listening", resolve);
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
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
    const app = appWith({ perIp: { max: 1, windowMs: minute }, perProject: null }, { mode: "forwarded", hops: 1 });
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
    const app = createApp({
      store: { projects, issues },
      storage,
      options: { ...options, ingestRateLimit: limit, proxyTrust: { mode: "cloudflare" } },
    });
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

describe("proxy header spoofing protection over HTTP", () => {
  it("rate-limits POST /api/oauth/device and records socket peer IP despite spoofed CF-Connecting-IP", async () => {
    const me = await makeUser("device-owner@acme.test");
    const deps = fromEnv();
    // Omit proxyTrust to verify the safe default (mode: "none").
    const { proxyTrust: _ignored, ...defaultOptions } = deps.options;
    const app = createApp({ ...deps, options: defaultOptions });

    await withHttpServer(app, async (base) => {
      const statuses: number[] = [];
      let lastUserCode = "";
      for (let i = 1; i <= 15; i++) {
        const res = await fetch(`${base}/api/oauth/device`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": `198.51.100.${i}`,
          },
          body: JSON.stringify({ client_name: `spoof-${i}` }),
        });
        statuses.push(res.status);
        if (res.status === 200) {
          lastUserCode = ((await res.json()) as { user_code: string }).user_code;
        }
      }

      expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(10);
      expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(5);

      const shown = await fetch(`${base}/api/cli/grants/${encodeURIComponent(lastUserCode)}`, {
        headers: { cookie: await authCookie(me.id) },
      });
      expect(shown.status).toBe(200);
      const grant = (await shown.json()) as { ip: string | null };
      expect(grant.ip).toBe("127.0.0.1");
      expect(grant.ip).not.toMatch(/^198\.51\.100\./);
    });
  });

  it("rate-limits POST /waitlist and caps outbound emails despite spoofed leftmost X-Forwarded-For", async () => {
    for (const proxyTrust of [{ mode: "none" } as const, { mode: "forwarded", hops: 1 } as const]) {
      const send = vi.fn(async () => ({ id: "test-email" }));
      const deps = fromEnv();
      const app = createApp({
        ...deps,
        emailer: { send },
        options: { ...deps.options, proxyTrust },
      });

      await withHttpServer(app, async (base) => {
        const statuses: number[] = [];
        for (let i = 1; i <= 8; i++) {
          const res = await fetch(`${base}/waitlist`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": `203.0.113.${i}, 127.0.0.1`,
            },
            body: JSON.stringify({ email: `waitlist-${proxyTrust.mode}-${i}@acme.test` }),
          });
          statuses.push(res.status);
        }

        expect(statuses.filter((s) => s === 201).length).toBeLessThanOrEqual(5);
        expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(3);
        expect(send).toHaveBeenCalledTimes(5);
      });
    }
  });

  it("rate-limits POST /api/oauth/register despite spoofed CF-Connecting-IP headers", async () => {
    const deps = fromEnv();
    const app = createApp({
      ...deps,
      options: { ...deps.options, proxyTrust: { mode: "none" } },
    });

    await withHttpServer(app, async (base) => {
      const statuses: number[] = [];
      for (let i = 101; i <= 115; i++) {
        const res = await fetch(`${base}/api/oauth/register`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": `198.51.100.${i}`,
          },
          body: JSON.stringify({
            client_name: `mcp-${i}`,
            redirect_uris: ["https://client.example/callback"],
          }),
        });
        statuses.push(res.status);
      }

      expect(statuses.filter((s) => s === 201).length).toBeLessThanOrEqual(10);
      expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(5);
    });
  });
});
