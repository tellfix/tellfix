import { encode } from "fast-png";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { resolveDeps } from "../deps.ts";
import { createMemoryStore, type Storage } from "../parts.ts";
import type { AppEnv } from "../types.ts";
import { ingest } from "./ingest.ts";
import { projectsRoute } from "./projects.ts";
import { publicFiles } from "./public-files.ts";

const VALID_PNG = encode({
  width: 8,
  height: 8,
  channels: 4,
  depth: 8,
  data: new Uint8Array(8 * 8 * 4).fill(180),
});

function createStubStorage() {
  const stored = new Map<string, { body: Uint8Array; contentType: string }>();
  const deleted: string[] = [];
  const storage: Storage = {
    async put(key, body, contentType) {
      stored.set(key, { body: new Uint8Array(body), contentType });
    },
    async presignGet(key) {
      return `http://files.test/${key}`;
    },
    async read(key) {
      const item = stored.get(key);
      if (!item) throw Object.assign(new Error("Not found"), { code: "ENOENT" });
      return item.body;
    },
    async delete(keys) {
      for (const key of keys) {
        deleted.push(key);
        stored.delete(key);
      }
    },
  };
  return { storage, stored, deleted };
}

function buildTestApp() {
  const store = createMemoryStore();
  const { storage, stored, deleted } = createStubStorage();
  const deps = resolveDeps({
    store,
    storage,
    options: {
      secret: "test-signing-secret-for-branding",
      publicUrl: "http://api.test",
      dashboardOrigin: "http://localhost:5173",
    },
  });

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("store", store);
    await next();
  });
  app.use("/api/*", async (c, next) => {
    const userId = c.req.header("x-test-user") ?? "user_owner";
    c.set("authUser", {
      session: { user: { id: userId, email: `${userId}@acme.test`, name: userId }, expires: "2099-01-01T00:00:00Z" },
      token: { sub: userId, email: `${userId}@acme.test`, name: userId },
    });
    await next();
  });
  app.route("/api/projects", projectsRoute);
  app.route("/ingest", ingest);
  app.route("/f", publicFiles);

  return { app, store, storage, stored, deleted };
}

describe("widget visual branding endpoints", () => {
  it("validates and persists visual branding on PATCH /api/projects/:id and exposes it via POST /ingest/access", async () => {
    const { app } = buildTestApp();
    const created = await app.request("http://api.test/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Brand App" }),
    });
    expect(created.status).toBe(201);
    const project = (await created.json()) as { id: string; key: string };

    // Reject invalid hex
    const badHex = await app.request(`http://api.test/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ widgetColor: "#123" }),
    });
    expect(badHex.status).toBe(400);

    // Reject overly long launcher label (> 24 chars)
    const badLabel = await app.request(`http://api.test/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ widgetLauncherLabel: "a".repeat(25) }),
    });
    expect(badLabel.status).toBe(400);

    // Save valid visual branding
    const patched = await app.request(`http://api.test/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        widgetColor: "#4f46e5",
        widgetLauncherStyle: "pill",
        widgetLauncherLabel: "  Report bug  ",
      }),
    });
    expect(patched.status).toBe(200);
    const updated = (await patched.json()) as {
      widgetColor: string | null;
      widgetLauncherStyle: string;
      widgetLauncherLabel: string | null;
    };
    expect(updated.widgetColor).toBe("#4F46E5");
    expect(updated.widgetLauncherStyle).toBe("pill");
    expect(updated.widgetLauncherLabel).toBe("Report bug");

    // Verify POST /ingest/access returns visual branding with Cache-Control: no-store
    const accessRes = await app.request("http://api.test/ingest/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(accessRes.status).toBe(200);
    expect(accessRes.headers.get("Cache-Control")).toBe("no-store");
    const access = (await accessRes.json()) as {
      show: boolean;
      widgetColor?: string;
      widgetLauncherStyle?: string;
      widgetLauncherLabel?: string;
    };
    expect(access.show).toBe(true);
    expect(access.widgetColor).toBe("#4F46E5");
    expect(access.widgetLauncherStyle).toBe("pill");
    expect(access.widgetLauncherLabel).toBe("Report bug");
  });

  it("uploads, serves with immutable caching and SVG CSP, replaces with orphan cleanup, and deletes logos", async () => {
    const { app, stored, deleted } = buildTestApp();
    const created = await app.request("http://api.test/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Logo App" }),
    });
    const project = (await created.json()) as { id: string; key: string };

    // 1. Upload SVG logo with an XSS payload
    const svgForm = new FormData();
    svgForm.append(
      "file",
      new File(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>',
        ],
        "mark.svg",
        { type: "image/svg+xml" },
      ),
    );
    const svgRes = await app.request(`http://api.test/api/projects/${project.id}/logo`, {
      method: "POST",
      body: svgForm,
    });
    expect(svgRes.status).toBe(200);
    const withSvg = (await svgRes.json()) as { widgetLogoUrl: string | null };
    expect(withSvg.widgetLogoUrl).toMatch(/^http:\/\/api\.test\/f\//);
    expect(stored.size).toBe(1);
    const firstKey = [...stored.keys()][0]!;

    // Serve SVG logo via public-files route
    const servedSvg = await app.request(withSvg.widgetLogoUrl!);
    expect(servedSvg.status).toBe(200);
    expect(servedSvg.headers.get("Content-Type")).toContain("image/svg+xml");
    expect(servedSvg.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(servedSvg.headers.get("Content-Security-Policy")).toContain("sandbox");
    const svgBody = await servedSvg.text();
    expect(svgBody).not.toMatch(/<script/i);
    expect(svgBody).not.toMatch(/onload/i);

    // 2. Replace with PNG logo — previous SVG object must be deleted
    const pngForm = new FormData();
    pngForm.append("file", new File([new Uint8Array(VALID_PNG)], "mark.png", { type: "image/png" }));
    const pngRes = await app.request(`http://api.test/api/projects/${project.id}/logo`, {
      method: "POST",
      body: pngForm,
    });
    expect(pngRes.status).toBe(200);
    const withPng = (await pngRes.json()) as { widgetLogoUrl: string | null };
    expect(withPng.widgetLogoUrl).toMatch(/^http:\/\/api\.test\/f\//);
    expect(deleted).toContain(firstKey);

    // Old SVG URL now returns 404
    const staleSvg = await app.request(withSvg.widgetLogoUrl!);
    expect(staleSvg.status).toBe(404);

    // New PNG URL serves with immutable caching
    const servedPng = await app.request(withPng.widgetLogoUrl!);
    expect(servedPng.status).toBe(200);
    expect(servedPng.headers.get("Content-Type")).toBe("image/png");
    expect(servedPng.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

    // Access endpoint includes widgetLogoUrl
    const accessRes = await app.request("http://api.test/ingest/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectKey: project.key }),
    });
    const access = (await accessRes.json()) as { widgetLogoUrl?: string };
    expect(access.widgetLogoUrl).toMatch(/^http:\/\/api\.test\/f\//);

    // 3. Delete logo explicitly
    const pngKey = [...stored.keys()][0]!;
    const delRes = await app.request(`http://api.test/api/projects/${project.id}/logo`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    const cleared = (await delRes.json()) as { widgetLogoUrl: string | null };
    expect(cleared.widgetLogoUrl).toBeNull();
    expect(deleted).toContain(pngKey);
  });

  it("deletes the uploaded logo object when the project itself is deleted", async () => {
    const { app, stored, deleted } = buildTestApp();
    const created = await app.request("http://api.test/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Delete Me" }),
    });
    const project = (await created.json()) as { id: string };

    const pngForm = new FormData();
    pngForm.append("file", new File([new Uint8Array(VALID_PNG)], "mark.png", { type: "image/png" }));
    await app.request(`http://api.test/api/projects/${project.id}/logo`, {
      method: "POST",
      body: pngForm,
    });
    const logoKey = [...stored.keys()][0]!;
    expect(logoKey).toBeTruthy();

    const delProject = await app.request(`http://api.test/api/projects/${project.id}`, {
      method: "DELETE",
    });
    expect(delProject.status).toBe(200);
    expect(deleted).toContain(logoKey);
  });
});
