import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { WidgetFormField } from "@tellfix/shared";

import { resolveDeps } from "../deps.ts";
import { EVERYONE_TEAM } from "../lib/access.ts";
import { toProject } from "../lib/serialize.ts";
import { createApp, createMemoryStore, type Storage } from "../parts.ts";
import type { Store } from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { projectsRoute } from "./projects.ts";

const storage: Storage = {
  put: async () => {},
  presignGet: async (k) => `http://localhost:8787/files/${k}`,
  delete: async () => {},
};

const baseOptions = {
  secret: "test-secret",
  publicUrl: "https://app.tellfix.test",
  dashboardOrigin: "http://localhost:5173",
};

const sampleFields: WidgetFormField[] = [
  {
    id: "fld_priority",
    label: "Priority",
    type: "select",
    options: ["Low", "Medium", "High", "Urgent"],
    required: true,
    appliesTo: "bug",
  },
  {
    id: "fld_notes",
    label: "Account tier",
    type: "text",
    placeholder: "e.g. Enterprise",
    required: false,
    appliesTo: "both",
  },
  {
    id: "fld_consent",
    label: "Allow support follow-up",
    type: "checkbox",
    required: true,
    appliesTo: "both",
  },
];

function createProjectsApp(store: Store, user: { sub: string; email: string }) {
  const deps = resolveDeps({ store, storage, options: baseOptions });
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("store", store);
    c.set("authUser", { token: user } as never);
    await next();
  });
  app.route("/api/projects", projectsRoute);
  return app;
}

describe("widget form fields backend API", () => {
  it("omits formFields from POST /ingest/access when a project configures none", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: EVERYONE_TEAM.id,
      name: "Plain Project",
      key: "pk_plain_form",
      allowedOrigins: [],
    });
    const app = createApp({ store, storage, options: baseOptions });
    const res = await app.request("/ingest/access", {
      method: "POST",
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ show: true, review: "none" });
    expect("formFields" in body).toBe(false);
  });

  it("returns configured formFields in POST /ingest/access", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: EVERYONE_TEAM.id,
      name: "Acme Web",
      key: "pk_custom_form",
      allowedOrigins: [],
      widgetFormFields: sampleFields,
    });
    const app = createApp({ store, storage, options: baseOptions });
    const res = await app.request("/ingest/access", {
      method: "POST",
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      show: true,
      review: "none",
      formFields: sampleFields,
    });
  });

  it("serializes widgetFormFields in toProject", async () => {
    const store = createMemoryStore();
    const row = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_serialize_form",
      allowedOrigins: [],
      widgetFormFields: sampleFields,
    });
    const serialized = toProject(row, { id: "t1", name: "Acme", role: "owner" });
    expect(serialized.widgetFormFields).toEqual(sampleFields);
  });

  it("validates and persists widgetFormFields on PATCH /api/projects/:id", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: EVERYONE_TEAM.id,
      name: "Acme Web",
      key: "pk_patch_form",
      allowedOrigins: [],
    });
    const projectsApp = createProjectsApp(store, { sub: "u_admin", email: "admin@acme.test" });

    // Rejects dropdown without options
    const badSelect = await projectsApp.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        widgetFormFields: [
          { id: "f1", label: "Priority", type: "select", options: [], required: true, appliesTo: "bug" },
        ],
      }),
    });
    expect(badSelect.status).toBe(400);

    // Rejects more than 10 fields
    const tooMany = await projectsApp.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        widgetFormFields: Array.from({ length: 11 }, (_, i) => ({
          id: `f_${i}`,
          label: `Field ${i}`,
          type: "text",
          required: false,
          appliesTo: "both",
        })),
      }),
    });
    expect(tooMany.status).toBe(400);

    // Rejects duplicate field ids
    const dupIds = await projectsApp.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        widgetFormFields: [
          { id: "same", label: "One", type: "text", required: false, appliesTo: "bug" },
          { id: "same", label: "Two", type: "checkbox", required: false, appliesTo: "feature" },
        ],
      }),
    });
    expect(dupIds.status).toBe(400);

    // Rejects two labels alike on one form, but not on the two different forms
    const labelled = (second: string) =>
      projectsApp.request(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          widgetFormFields: [
            { id: "f1", label: "Area", type: "text", required: false, appliesTo: "bug" },
            { id: "f2", label: "area ", type: "text", required: false, appliesTo: second },
          ],
        }),
      });
    expect((await labelled("bug")).status).toBe(400);
    expect((await labelled("both")).status).toBe(400);
    expect((await labelled("feature")).status).toBe(200);

    // Saves valid fields and normalizes whitespace/duplicates
    const ok = await projectsApp.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        widgetFormFields: [
          {
            id: "fld_priority",
            label: "  Priority  ",
            type: "select",
            options: ["High", "Low", "High"],
            required: true,
            appliesTo: "bug",
          },
        ],
      }),
    });
    expect(ok.status).toBe(200);
    const updated = (await ok.json()) as { widgetFormFields?: WidgetFormField[] };
    expect(updated.widgetFormFields).toEqual([
      {
        id: "fld_priority",
        label: "Priority",
        type: "select",
        options: ["High", "Low"],
        required: true,
        appliesTo: "bug",
      },
    ]);

    // Persisted value is returned by POST /ingest/access
    const ingestApp = createApp({ store, storage, options: baseOptions });
    const accessRes = await ingestApp.request("/ingest/access", {
      method: "POST",
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(accessRes.status).toBe(200);
    expect(await accessRes.json()).toEqual({
      show: true,
      review: "none",
      formFields: updated.widgetFormFields,
    });
  });

  it("rejects non-admin project members updating widgetFormFields with 403", async () => {
    const baseStore = createMemoryStore();
    const store: Store = {
      ...baseStore,
      teams: {
        listForUser: async () => [{ id: "team_1", name: "Core", role: "member" }],
        membership: async () => "member",
        get: async () => ({ id: "team_1", name: "Core" }),
      } as unknown as Store["teams"],
    };
    const project = await store.projects.create({
      teamId: "team_1",
      name: "Acme Web",
      key: "pk_member_form",
      allowedOrigins: [],
    });
    const projectsApp = createProjectsApp(store, { sub: "u_member", email: "member@acme.test" });

    const res = await projectsApp.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        widgetFormFields: [{ id: "f1", label: "Account tier", type: "text", required: false, appliesTo: "both" }],
      }),
    });
    expect(res.status).toBe(403);
  });
});
