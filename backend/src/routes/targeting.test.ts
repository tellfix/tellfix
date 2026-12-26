import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { resolveDeps } from "../deps.ts";
import { EVERYONE_TEAM } from "../lib/access.ts";
import { generateProjectKey } from "../lib/projectKey.ts";
import { createMemoryStore, type Storage } from "../parts.ts";
import type { AppEnv } from "../types.ts";
import { ingest } from "./ingest.ts";
import { projectsRoute } from "./projects.ts";

const stubStorage: Storage = {
  put: async () => {},
  presignGet: async (key) => `http://localhost:8787/files/${key}`,
  delete: async () => {},
};

async function makeHarness() {
  const store = createMemoryStore();
  const deps = resolveDeps({
    store,
    storage: stubStorage,
    options: { secret: "s", publicUrl: "http://localhost:8787", dashboardOrigin: "http://localhost:5173" },
  });

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("store", store);
    c.set("authVia", "session");
    c.set("authUser", {
      token: { sub: "acc-1" },
      session: { user: { id: "acc-1", email: "admin@example.com" }, expires: "" },
    });
    await next();
  });
  app.route("/ingest", ingest);
  app.route("/api/projects", projectsRoute);

  const project = await store.projects.create({
    teamId: EVERYONE_TEAM.id,
    name: "Acme Web",
    key: generateProjectKey(),
    allowedOrigins: ["https://acme.example"],
  });

  const request = (path: string, init?: RequestInit) => app.fetch(new Request(`http://localhost${path}`, init));
  return { store, project, request };
}

describe("widget targeting routes", () => {
  it("omits targeting in POST /ingest/access when unset and returns it with Cache-Control: no-store when set", async () => {
    const { project, request } = await makeHarness();

    // Unset -> omits targeting
    const before = await request("/ingest/access", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://acme.example" },
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(before.status).toBe(200);
    expect(before.headers.get("cache-control")).toBe("no-store");
    const beforeBody = (await before.json()) as Record<string, unknown>;
    expect(beforeBody.show).toBe(true);
    expect("targeting" in beforeBody).toBe(false);

    // Save targeting via PATCH /api/projects/:id
    const patchRes = await request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        widgetTargeting: {
          includePaths: ["/app/**"],
          excludePaths: ["/app/billing"],
          devices: ["desktop", "tablet"],
          segments: [{ field: "plan", operator: "equals", value: "pro" }],
        },
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { widgetTargeting?: unknown };
    expect(patched.widgetTargeting).toEqual({
      includePaths: ["/app/**"],
      excludePaths: ["/app/billing"],
      devices: ["desktop", "tablet"],
      segments: [{ field: "plan", operator: "equals", value: "pro" }],
    });

    // POST /ingest/access now includes targeting
    const after = await request("/ingest/access", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://acme.example" },
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(after.status).toBe(200);
    expect(after.headers.get("cache-control")).toBe("no-store");
    const afterBody = (await after.json()) as Record<string, unknown>;
    expect(afterBody.show).toBe(true);
    expect(afterBody.targeting).toEqual({
      includePaths: ["/app/**"],
      excludePaths: ["/app/billing"],
      devices: ["desktop", "tablet"],
      segments: [{ field: "plan", operator: "equals", value: "pro" }],
    });

    // Origin enforcement still runs first
    const blocked = await request("/ingest/access", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(blocked.status).toBe(403);

    // Clearing to a no-op rule normalizes back to null and omits targeting
    const clearRes = await request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        widgetTargeting: {
          includePaths: [],
          excludePaths: [],
          devices: ["desktop", "tablet", "mobile"],
          segments: [],
        },
      }),
    });
    expect(clearRes.status).toBe(200);
    const cleared = (await clearRes.json()) as { widgetTargeting?: unknown };
    expect(cleared.widgetTargeting).toBeUndefined();

    const afterClear = await request("/ingest/access", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://acme.example" },
      body: JSON.stringify({ projectKey: project.key }),
    });
    const afterClearBody = (await afterClear.json()) as Record<string, unknown>;
    expect("targeting" in afterClearBody).toBe(false);
  });

  it("rejects invalid targeting payloads on PATCH /api/projects/:id", async () => {
    const { project, request } = await makeHarness();

    const badPath = await request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        widgetTargeting: {
          includePaths: ["no-leading-slash"],
          excludePaths: [],
          devices: ["desktop"],
          segments: [],
        },
      }),
    });
    expect(badPath.status).toBe(400);

    const badDevice = await request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        widgetTargeting: {
          includePaths: ["/app/**"],
          excludePaths: [],
          devices: ["smartwatch"],
          segments: [],
        },
      }),
    });
    expect(badDevice.status).toBe(400);
  });
});
