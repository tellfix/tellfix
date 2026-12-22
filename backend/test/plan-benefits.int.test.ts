import type { CreatedIssueShare, Project } from "@tellfix/shared";
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { subtractMonths } from "../src/lib/billing.ts";
import { publicFileUrl } from "../src/lib/public-files.ts";
import { getStorage } from "../src/storage/index.ts";
import { getStore } from "../src/store/index.ts";
import { testDeps } from "./harness.ts";
import { addMember, authCookie, makeIssue, makeProject, makeToken, makeUser, subscribeUser } from "./helpers.ts";

async function setup(plan: "starter" | "team" | "agency") {
  const owner = await makeUser(undefined, { subscribed: false });
  await subscribeUser(owner.id, "active", { plan });
  const project = await makeProject(owner.id);
  const headers = { cookie: await authCookie(owner.id), "content-type": "application/json" };
  const path = `/api/projects/${project.id}`;
  const update = (widgetBrand: string | null) =>
    app.request(path, { method: "PATCH", headers, body: JSON.stringify({ widgetBrand }) });
  const access = async () =>
    (await app.request("/ingest/access", { method: "POST", body: JSON.stringify({ projectKey: project.key }) })).json();
  return { owner, project, headers, path, update, access };
}

describe("report history", () => {
  it("clamps a leap day in UTC and retains the time of day", () => {
    expect(subtractMonths(new Date("2028-02-29T23:23:45.678Z"), 12).toISOString()).toBe("2027-02-28T23:23:45.678Z");
  });

  it("uses Starter benefits on a trial and ignores an inactive owner's higher plan", async () => {
    const trial = await makeUser(undefined, { subscribed: false });
    const project = await makeProject(trial.id);
    const inactive = await makeUser(undefined, { subscribed: false });
    await subscribeUser(inactive.id, "cancelled", { plan: "agency" });
    await addMember(project.teamId, inactive.id, "owner");
    const headers = { cookie: await authCookie(trial.id) };
    const response = await app.request(`/api/projects/${project.id}`, { headers });
    expect(await response.json()).toMatchObject({ historyMonths: 12, widgetBranding: "powered-by" });
  });

  it("uses the project's owners for lists, totals, search, features and bulk triage", async () => {
    const { project, path, owner } = await setup("starter");
    const member = await makeUser();
    await addMember(project.teamId, member.id);
    const { headers } = await makeToken(member.id);
    const get = (url: string) => app.request(url, { headers });
    const old = await makeIssue(project.id, {
      createdAt: subtractMonths(new Date(), 18),
      text: "private history",
      kind: "feature",
    });
    const fresh = await makeIssue(project.id, { text: "current" });
    const store = getStore();
    const feature = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    await store.features.attach(old.id, feature.id);
    const list = await get(`${path}/issues?view=summary&limit=1&since=0`);
    expect(await list.json()).toMatchObject([{ id: fresh.id }]);
    expect(list.headers.get("X-Total-Count")).toBe("1");
    expect(list.headers.has("X-Next-Cursor")).toBe(false);
    expect(await (await get(`${path}/issues/counts`)).json()).toMatchObject({ total: 1 });
    expect(await (await get(`${path}/issues?q=private`)).json()).toEqual([]);
    expect(await (await get("/api/projects")).json()).toMatchObject([
      { issueCount: 1, featureRequestCount: 0, historyMonths: 12 },
    ]);
    expect(await (await get(`${path}/features`)).json()).toMatchObject([{ requestCount: 0 }]);
    expect(await (await get(`/api/features/${feature.id}`)).json()).toMatchObject({ requests: [] });
    expect((await get(`/api/issues/${old.id}`)).status).toBe(404);
    expect(
      (
        await app.request("/api/issues", {
          method: "PATCH",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ ids: [fresh.id, old.id], patch: { status: "open" } }),
        })
      ).status,
    ).toBe(404);
    expect((await store.issues.get(fresh.id))?.status).toBe("new");
    await subscribeUser(owner.id, "active", { plan: "team" });
    expect((await get(`/api/issues/${old.id}`)).status).toBe(200);
    expect(await (await get(`${path}/features`)).json()).toMatchObject([{ requestCount: 1 }]);
  });

  it("hides older reports and their files on downgrade and restores the same links on upgrade", async () => {
    const { project, owner, headers } = await setup("agency");
    const id = crypto.randomUUID();
    const key = `${project.id}/${id}/screenshot.png`;
    await getStorage().put(key, new Uint8Array([1, 2, 3]), "image/png");
    await makeIssue(project.id, { id, screenshotKey: key, createdAt: subtractMonths(new Date(), 18) });
    const expired = await makeIssue(project.id, { createdAt: subtractMonths(new Date(), 25) });
    expect((await app.request(`/api/issues/${expired.id}`, { headers })).status).toBe(404);
    const created = await app.request(`/api/issues/${id}/share`, { method: "POST", headers, body: "{}" });
    const { share } = (await created.json()) as { share: CreatedIssueShare };
    const guest = `/api/shared/${share.token}`;
    const paths = [
      guest,
      `${guest}/files/screenshot`,
      `/api/files/${key}`,
      new URL(publicFileUrl(testDeps.options, key)).pathname,
    ];
    for (const plan of ["starter", "team"] as const) {
      await subscribeUser(owner.id, "active", { plan });
      for (const url of paths)
        expect((await app.request(url, { headers })).status, url).toBe(plan === "starter" ? 404 : 200);
    }
    expect(await getStore().issues.get(expired.id)).not.toBeNull();
  });

  it("keeps ticket images and unread fixed notices through a billing lapse", async () => {
    const owner = await makeUser(undefined, { subscribed: false });
    await subscribeUser(owner.id, "on_hold", { plan: "team" });
    const project = await makeProject(owner.id);
    const store = getStore();
    await store.projects.update(project.id, { showFixedNotice: true });
    const id = crypto.randomUUID();
    const key = `${project.id}/${id}/screenshot.png`;
    await getStorage().put(key, new Uint8Array([1, 2, 3]), "image/png");
    await makeIssue(project.id, { id, screenshotKey: key });
    const old = await makeIssue(project.id, { createdAt: subtractMonths(new Date(), 18) });
    await store.triage.apply([id, old.id], { status: "resolved" }, null);
    const image = new URL(publicFileUrl(testDeps.options, key)).pathname;
    const fixed = async () =>
      (
        await app.request("/ingest/fixed", {
          method: "POST",
          body: JSON.stringify({ projectKey: project.key, ids: [id, old.id] }),
        })
      ).json();

    const embedded = await app.request(image);
    expect(embedded.status).toBe(200);
    expect(embedded.headers.get("cache-control")).toContain("no-store");
    expect(await fixed()).toMatchObject({ fixed: [], forget: [] });

    await subscribeUser(owner.id, "active", { plan: "starter" });
    expect(await fixed()).toMatchObject({ fixed: [id], forget: [] });
    await subscribeUser(owner.id, "active", { plan: "team" });
    expect(await fixed()).toMatchObject({ fixed: [id, old.id], forget: [] });
  });

  it("still deletes hidden reports and revokes their links, and explains a merge that ends in one", async () => {
    const { project, owner, headers } = await setup("agency");
    const createdAt = subtractMonths(new Date(), 18);
    const [first, second, root] = [
      await makeIssue(project.id, { createdAt }),
      await makeIssue(project.id, { createdAt }),
      await makeIssue(project.id, { createdAt }),
    ];
    const middle = await makeIssue(project.id);
    const fresh = await makeIssue(project.id);
    const send = (method: string, path: string, body?: unknown) =>
      app.request(path, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
    expect((await send("PATCH", `/api/issues/${middle.id}`, { duplicateOf: root.id })).status).toBe(200);
    expect((await send("POST", `/api/issues/${root.id}/share`, {})).status).toBeLessThan(300);

    await subscribeUser(owner.id, "active", { plan: "starter" });
    const merge = await send("PATCH", `/api/issues/${fresh.id}`, { duplicateOf: middle.id });
    expect(merge.status).toBe(400);
    expect(await merge.json()).toMatchObject({ error: expect.stringContaining("report history") });
    expect((await send("DELETE", `/api/issues/${root.id}/share`)).status).toBe(200);
    expect((await send("DELETE", `/api/issues/${first.id}`)).ok).toBe(true);
    expect((await send("DELETE", "/api/issues", { ids: [second.id] })).ok).toBe(true);
    expect(await getStore().issues.getMany([first.id, second.id])).toEqual([]);
  });

  it("checks URL-only storage again on every access without leaking its permanent URL", async () => {
    const { project, owner, headers } = await setup("team");
    const id = crypto.randomUUID();
    const key = `${project.id}/${id}/screenshot.png`;
    await makeIssue(project.id, { id, screenshotKey: key, createdAt: subtractMonths(new Date(), 18) });
    const remote = "https://storage.example.test/permanent";
    const presignGet = vi.fn(async () => remote);
    const api = createApp({ ...fromEnv(), storage: { put: async () => {}, presignGet } });
    const file = `/api/files/${key}`;
    const report = await api.request(`/api/issues/${id}`, { headers });
    expect(await report.json()).toMatchObject({ screenshot: { url: `${testDeps.options.publicUrl}${file}` } });
    expect(presignGet).not.toHaveBeenCalled();
    const upstream = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal("fetch", upstream);
    try {
      const allowed = await api.request(file, { headers });
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get("cache-control")).toContain("no-store");
      expect(upstream).toHaveBeenCalledWith(remote, { headers: {} });
      await subscribeUser(owner.id, "active", { plan: "starter" });
      expect((await api.request(file, { headers })).status).toBe(404);
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps unrestricted history on legacy plans and without billing", async () => {
    const { project, owner, headers } = await setup("starter");
    const old = await makeIssue(project.id, { createdAt: new Date(0) });
    const path = `/api/issues/${old.id}`;
    const selfHosted = createApp({ ...fromEnv(), billing: undefined });
    expect((await selfHosted.request(path, { headers })).status).toBe(200);
    for (const plan of ["pro", "business"] as const) {
      await subscribeUser(owner.id, "active", { plan });
      expect((await app.request(path, { headers })).status).toBe(200);
    }
  });
});

describe("widget branding", () => {
  it("limits writes by role and plan, recomputes the public answer and preserves preferences on downgrade", async () => {
    const { owner, project, headers, path, update, access } = await setup("starter");
    expect((await update("")).status).toBe(403);
    expect((await update("Acme")).status).toBe(403);
    expect(await access()).not.toHaveProperty("widgetBrand");
    await subscribeUser(owner.id, "active", { plan: "team" });
    expect((await update("Acme")).status).toBe(403);
    expect(await (await update("")).json()).toMatchObject({ widgetBrand: "", widgetBranding: "removable" });
    expect(await access()).toEqual({ show: true, review: "none", widgetBrand: "" });
    const agency = await makeUser(undefined, { subscribed: false });
    await subscribeUser(agency.id, "active", { plan: "agency" });
    await addMember(project.teamId, agency.id, "owner");
    expect((await update("a".repeat(61))).status).toBe(400);
    expect(await (await update(" Acme ")).json()).toMatchObject({ widgetBrand: "Acme", widgetBranding: "white-label" });
    expect(await access()).toMatchObject({ widgetBrand: "Acme" });
    await getStore().teams.setRole(project.teamId, agency.id, "member");
    expect(
      (
        await app.request(path, {
          method: "PATCH",
          headers: { ...headers, cookie: await authCookie(agency.id) },
          body: JSON.stringify({ widgetBrand: null }),
        })
      ).status,
    ).toBe(403);
    expect(await access()).toMatchObject({ widgetBrand: "" });
    await subscribeUser(owner.id, "active", { plan: "starter" });
    expect(await access()).not.toHaveProperty("widgetBrand");
    const current = (await (await app.request(path, { headers })).json()) as Project;
    expect(current.widgetBrand).toBeNull();
    await subscribeUser(owner.id, "active", { plan: "agency" });
    expect(await access()).toMatchObject({ widgetBrand: "Acme" });
    expect((await update(null)).status).toBe(200);
    expect(await access()).not.toHaveProperty("widgetBrand");
  });
});
