import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { resolveDeps } from "../deps.ts";
import { createMemoryStore, type Storage } from "../parts.ts";
import type { AppEnv } from "../types.ts";
import { ingest } from "./ingest.ts";
import { projectsRoute } from "./projects.ts";

const noopStorage: Storage = {
  async put() {},
  async presignGet(key) {
    return `http://localhost:8787/files/${key}`;
  },
  async delete() {},
};

function makeTestApp() {
  const store = createMemoryStore();
  const deps = resolveDeps({
    store,
    storage: noopStorage,
    options: {
      secret: "test-secret-000000000000000000000000",
      publicUrl: "http://localhost:8787",
      dashboardOrigin: "http://localhost:5173",
    },
  });
  let currentUserId = "user_owner";
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("store", store);
    c.set("authUser", {
      token: { sub: currentUserId, email: `${currentUserId}@example.com`, name: currentUserId },
    } as never);
    await next();
  });
  app.route("/api/projects", projectsRoute);
  app.route("/ingest", ingest);
  return {
    app,
    store,
    setUser(id: string) {
      currentUserId = id;
    },
  };
}

async function createProject(app: Hono<AppEnv>, name: string) {
  const res = await app.request("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as {
    id: string;
    key: string;
    team: { id: string };
    widgetLocale?: string;
    widgetCopy?: Record<string, string>;
  };
}

describe("widgetLocale and widgetCopy project settings & ingest access", () => {
  it("defaults new projects to en and empty widgetCopy, omitting them from /ingest/access", async () => {
    const { app } = makeTestApp();
    const project = await createProject(app, "Locale Default");

    expect(project.widgetLocale).toBe("en");
    expect(project.widgetCopy).toEqual({});

    const listRes = await app.request("/api/projects");
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as Array<{
      id: string;
      widgetLocale?: string;
      widgetCopy?: Record<string, string>;
    }>;
    expect(listed.find((p) => p.id === project.id)).toMatchObject({
      widgetLocale: "en",
      widgetCopy: {},
    });

    const accessRes = await app.request("/ingest/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(accessRes.status).toBe(200);
    const access = await accessRes.json();
    expect(access.widgetLocale).toBeUndefined();
    expect(access.widgetCopy).toBeUndefined();
  });

  it("saves valid widgetLocale and sanitized widgetCopy and delivers them via /ingest/access", async () => {
    const { app } = makeTestApp();
    const project = await createProject(app, "Locale Custom");

    const patchRes = await app.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        widgetLocale: "es",
        widgetCopy: {
          panelTitle: "  Reportar\tun problema  ",
          screenshotLabel: "Capturar\npantalla",
          submitLabel: "   ",
          confirmationMessage: "¡Recibido!",
        },
      }),
    });
    expect(patchRes.status).toBe(200);
    const updated = await patchRes.json();
    expect(updated.widgetLocale).toBe("es");
    expect(updated.widgetCopy).toEqual({
      panelTitle: "Reportar un problema",
      screenshotLabel: "Capturar pantalla",
      confirmationMessage: "¡Recibido!",
    });

    const accessRes = await app.request("/ingest/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(accessRes.status).toBe(200);
    const access = await accessRes.json();
    expect(access.widgetLocale).toBe("es");
    expect(access.widgetCopy).toEqual({
      panelTitle: "Reportar un problema",
      screenshotLabel: "Capturar pantalla",
      confirmationMessage: "¡Recibido!",
    });
  });

  it("supports auto locale, rejects invalid values, and restricts updates to team admins", async () => {
    const { app, store, setUser } = makeTestApp();
    const project = await createProject(app, "Locale Validation");

    const autoRes = await app.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ widgetLocale: "auto" }),
    });
    expect(autoRes.status).toBe(200);
    expect((await autoRes.json()).widgetLocale).toBe("auto");

    const accessAuto = await (
      await app.request("/ingest/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectKey: project.key }),
      })
    ).json();
    expect(accessAuto.widgetLocale).toBe("auto");

    const badLocaleRes = await app.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ widgetLocale: "zz" }),
    });
    expect(badLocaleRes.status).toBe(400);

    const tooLongRes = await app.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        widgetCopy: { submitLabel: "x".repeat(31) },
      }),
    });
    expect(tooLongRes.status).toBe(400);

    // Non-admin team member receives 403
    if (store.teams) {
      await store.teams.setRole(project.team.id, "user_member", "member");
      setUser("user_member");
      const memberRes = await app.request(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ widgetLocale: "fr" }),
      });
      expect(memberRes.status).toBe(403);
    }
  });
});
