import { describe, expect, it, vi } from "vitest";
import type { Feature, FeatureDetail, Issue } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { getStore } from "../src/store/index.ts";
import { addMember, authCookie, makeIssue, makeProject, makeUser } from "./helpers.ts";

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const call = (path: string, init: { method?: string; body?: unknown } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, "content-type": "application/json" },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    });
  const request = (text: string) =>
    makeIssue(project.id, { kind: "feature", text, screenshotKey: null, region: null });
  return { me, project, call, request };
}

const create = async (
  call: Awaited<ReturnType<typeof setup>>["call"],
  projectId: string,
  body: Record<string, unknown>,
) => {
  const res = await call(`/api/projects/${projectId}/features`, { method: "POST", body });
  expect(res.status).toBe(201);
  return (await res.json()) as Feature;
};

describe("features", () => {
  it("starts a feature from a request, lists it with its demand, and shows its requests", async () => {
    const { project, call, request } = await setup();
    const first = await request("CSV export please");

    const feature = await create(call, project.id, {
      title: "Export invoices to CSV",
      description: "  ",
      requestIds: [first.id],
    });
    expect(feature).toMatchObject({
      title: "Export invoices to CSV",
      status: "under_review",
      requestCount: 1,
    });
    // a blank description is no description
    expect(feature.description).toBeUndefined();

    const listed = (await (await call(`/api/projects/${project.id}/features`)).json()) as Feature[];
    expect(listed).toEqual([feature]);

    const otherFeature = await create(call, project.id, { title: "Other feature" });
    const otherReq = await request("other request");
    await call(`/api/issues/${otherReq.id}/feature`, { method: "PUT", body: { featureId: otherFeature.id } });
    await request("waiting request");
    await makeIssue(project.id);

    const spy = vi.spyOn(getStore().issues, "listForProject");
    try {
      const detail = (await (await call(`/api/features/${feature.id}`)).json()) as FeatureDetail;
      expect(detail.requests.map((r) => r.id)).toEqual([first.id]);
      expect(detail.requests[0]?.featureId).toBe(feature.id);
      expect(spy).toHaveBeenCalledWith(project.id, { featureId: feature.id });
    } finally {
      spy.mockRestore();
    }
  });

  it("attaches a request to a feature and sends it back to waiting", async () => {
    const { project, call, request } = await setup();
    const feature = await create(call, project.id, { title: "Dark mode" });
    const ask = await request("dark mode?");

    const attached = await call(`/api/issues/${ask.id}/feature`, {
      method: "PUT",
      body: { featureId: feature.id },
    });
    expect(attached.status).toBe(200);
    expect(((await attached.json()) as Issue).featureId).toBe(feature.id);
    const [listed] = (await (await call(`/api/projects/${project.id}/features`)).json()) as Feature[];
    expect(listed?.requestCount).toBe(1);

    const detached = await call(`/api/issues/${ask.id}/feature`, { method: "PUT", body: { featureId: null } });
    expect(((await detached.json()) as Issue).featureId).toBeUndefined();
    expect((await getStore().issues.get(ask.id))?.featureId).toBeNull();
  });

  it("keeps bugs out, and keeps features to their own project", async () => {
    const { me, project, call } = await setup();
    const feature = await create(call, project.id, { title: "SSO" });
    const bug = await makeIssue(project.id);
    const other = await makeProject(me.id);
    const elsewhere = await makeIssue(other.id, { kind: "feature", text: "x" });

    const onBug = await call(`/api/issues/${bug.id}/feature`, { method: "PUT", body: { featureId: feature.id } });
    expect(onBug.status).toBe(400);
    const crossed = await call(`/api/issues/${elsewhere.id}/feature`, {
      method: "PUT",
      body: { featureId: feature.id },
    });
    expect(crossed.status).toBe(404);
    const fromElsewhere = await call(`/api/projects/${project.id}/features`, {
      method: "POST",
      body: { title: "Y", requestIds: [elsewhere.id] },
    });
    expect(fromElsewhere.status).toBe(400);
    const fromBug = await call(`/api/projects/${project.id}/features`, {
      method: "POST",
      body: { title: "Y", requestIds: [bug.id] },
    });
    expect(fromBug.status).toBe(400);
    // nothing half-made was left behind
    expect(await getStore().features.listForProject(project.id)).toHaveLength(1);
  });

  it("updates the title, description and status, and refuses a bad patch", async () => {
    const { project, call } = await setup();
    const feature = await create(call, project.id, { title: "Bulk edit", description: "Edit many at once" });

    const res = await call(`/api/features/${feature.id}`, {
      method: "PATCH",
      body: { title: "Bulk edit invoices", status: "planned", description: null },
    });
    expect(res.status).toBe(200);
    const updated = (await res.json()) as Feature;
    expect(updated).toMatchObject({ title: "Bulk edit invoices", status: "planned" });
    expect(updated.description).toBeUndefined();
    expect(updated.updatedAt >= feature.updatedAt).toBe(true);

    expect((await call(`/api/features/${feature.id}`, { method: "PATCH", body: {} })).status).toBe(400);
    expect(
      (await call(`/api/features/${feature.id}`, { method: "PATCH", body: { status: "done" } })).status,
    ).toBe(400);
    expect(
      (await call(`/api/features/${feature.id}`, { method: "PATCH", body: { title: "  " } })).status,
    ).toBe(400);
  });

  it("merges a duplicate into another feature, moving its requests", async () => {
    const { project, call, request } = await setup();
    const a = await request("csv");
    const b = await request("excel export");
    const c = await request("export to spreadsheet");
    const keep = await create(call, project.id, { title: "Export", requestIds: [a.id] });
    const dupe = await create(call, project.id, { title: "Excel export", requestIds: [b.id, c.id] });

    const res = await call(`/api/features/${dupe.id}/merge`, { method: "POST", body: { into: keep.id } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Feature).requestCount).toBe(3);
    expect((await call(`/api/features/${dupe.id}`)).status).toBe(404);
    const detail = (await (await call(`/api/features/${keep.id}`)).json()) as FeatureDetail;
    expect(detail.requests.map((r) => r.id).sort()).toEqual([a.id, b.id, c.id].sort());

    const self = await call(`/api/features/${keep.id}/merge`, { method: "POST", body: { into: keep.id } });
    expect(self.status).toBe(400);
  });

  it("sends a deleted feature's requests back to waiting, and goes with its project", async () => {
    const { project, call, request } = await setup();
    const ask = await request("calendar sync");
    const feature = await create(call, project.id, { title: "Calendar sync", requestIds: [ask.id] });

    expect((await call(`/api/features/${feature.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await getStore().issues.get(ask.id))?.featureId).toBeNull();
    expect(await getStore().issues.get(ask.id)).not.toBeNull();

    await create(call, project.id, { title: "Another", requestIds: [ask.id] });
    await getStore().projects.delete(project.id);
    expect(await getStore().features.listForProject(project.id)).toEqual([]);
  });

  it("lets any member of the project's Team work on its features", async () => {
    const { project, call } = await setup();
    const feature = await create(call, project.id, { title: "Shared" });
    const teammate = await makeUser();
    await addMember(project.teamId, teammate.id);
    const cookie = await authCookie(teammate.id);

    const list = await app.request(`/api/projects/${project.id}/features`, { headers: { cookie } });
    expect(((await list.json()) as Feature[]).map((f) => f.id)).toEqual([feature.id]);
    const patched = await app.request(`/api/features/${feature.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "planned" }),
    });
    expect(((await patched.json()) as Feature).status).toBe("planned");
  });

  it("404s another account's project and features", async () => {
    const { project, call } = await setup();
    const feature = await create(call, project.id, { title: "Mine" });
    const stranger = await makeUser();
    const cookie = await authCookie(stranger.id);
    const as = (path: string, method = "GET", body?: unknown) =>
      app.request(path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });

    expect((await as(`/api/projects/${project.id}/features`)).status).toBe(404);
    expect((await as(`/api/projects/${project.id}/features`, "POST", { title: "x" })).status).toBe(404);
    expect((await as(`/api/features/${feature.id}`)).status).toBe(404);
    expect((await as(`/api/features/${feature.id}`, "PATCH", { status: "shipped" })).status).toBe(404);
    expect((await as(`/api/features/${feature.id}`, "DELETE")).status).toBe(404);
  });

  it("creates a feature from multiple requests in two batch calls, and skips batch calls when empty", async () => {
    const { project, call, request } = await setup();
    const a = await request("first request");
    const b = await request("second request");
    const c = await request("third request");

    const store = getStore();
    const getManySpy = vi.spyOn(store.issues, "getMany");
    const getSpy = vi.spyOn(store.issues, "get");
    const attachManySpy = vi.spyOn(store.features, "attachMany");
    const attachSpy = vi.spyOn(store.features, "attach");
    try {
      const feature = await create(call, project.id, {
        title: "Batch created feature",
        requestIds: [a.id, b.id, a.id, c.id],
      });
      expect(feature.requestCount).toBe(3);
      expect(getManySpy).toHaveBeenCalledTimes(1);
      expect(getManySpy).toHaveBeenCalledWith([a.id, b.id, c.id]);
      expect(attachManySpy).toHaveBeenCalledTimes(1);
      expect(attachManySpy).toHaveBeenCalledWith([a.id, b.id, c.id], feature.id);
      expect(getSpy).not.toHaveBeenCalled();
      expect(attachSpy).not.toHaveBeenCalled();

      const detail = (await (await call(`/api/features/${feature.id}`)).json()) as FeatureDetail;
      expect(detail.requests.map((r) => r.id).sort()).toEqual([a.id, b.id, c.id].sort());

      getManySpy.mockClear();
      attachManySpy.mockClear();
      const emptyArray = await create(call, project.id, { title: "No requests", requestIds: [] });
      const omitted = await create(call, project.id, { title: "Omitted requests" });
      expect(emptyArray.requestCount).toBe(0);
      expect(omitted.requestCount).toBe(0);
      expect(getManySpy).not.toHaveBeenCalled();
      expect(attachManySpy).not.toHaveBeenCalled();
    } finally {
      getManySpy.mockRestore();
      getSpy.mockRestore();
      attachManySpy.mockRestore();
      attachSpy.mockRestore();
    }
  });

  it("counts the requests it attached, not the ids it was sent", async () => {
    const { project, call, request } = await setup();
    const kept = await request("kept request");
    const gone = await request("request removed after the check");

    // As if retention removed `gone` between the check and the attach.
    const store = getStore();
    const attachMany = store.features.attachMany.bind(store.features);
    const spy = vi
      .spyOn(store.features, "attachMany")
      .mockImplementation((ids, featureId) => attachMany(ids.filter((id) => id !== gone.id), featureId));
    try {
      const feature = await create(call, project.id, { title: "Raced", requestIds: [kept.id, gone.id] });
      expect(feature.requestCount).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects multi-request creation when any id is missing, from another project, or a bug", async () => {
    const { me, project, call, request } = await setup();
    const good = await request("valid request");
    const bug = await makeIssue(project.id);
    const other = await makeProject(me.id);
    const elsewhere = await makeIssue(other.id, { kind: "feature", text: "other project" });

    for (const badId of [crypto.randomUUID(), elsewhere.id, bug.id]) {
      const res = await call(`/api/projects/${project.id}/features`, {
        method: "POST",
        body: { title: "Should fail", requestIds: [good.id, badId] },
      });
      expect(res.status).toBe(400);
    }

    expect(await getStore().features.listForProject(project.id)).toEqual([]);
    expect((await getStore().issues.get(good.id))?.featureId).toBeNull();
  });

  it("counts a single feature's requests on edit and merge without rescanning all project features", async () => {
    const { project, call, request } = await setup();
    const a = await request("a");
    const b = await request("b");
    const c = await request("c");
    const d = await request("d");
    const keep = await create(call, project.id, { title: "Keep", requestIds: [a.id] });
    const dupe = await create(call, project.id, { title: "Dupe", requestIds: [b.id, c.id] });
    await create(call, project.id, { title: "Other", requestIds: [d.id] });

    const store = getStore();
    const countSpy = vi.spyOn(store.issues, "countForProject");
    const listFeaturesSpy = vi.spyOn(store.features, "listForProject");
    try {
      const patchedRes = await call(`/api/features/${keep.id}`, {
        method: "PATCH",
        body: { status: "planned" },
      });
      expect(patchedRes.status).toBe(200);
      expect(((await patchedRes.json()) as Feature).requestCount).toBe(1);
      expect(countSpy).toHaveBeenCalledWith(project.id, { featureId: keep.id });
      expect(listFeaturesSpy).not.toHaveBeenCalled();

      countSpy.mockClear();
      listFeaturesSpy.mockClear();

      const mergedRes = await call(`/api/features/${dupe.id}/merge`, {
        method: "POST",
        body: { into: keep.id },
      });
      expect(mergedRes.status).toBe(200);
      expect(((await mergedRes.json()) as Feature).requestCount).toBe(3);
      expect(countSpy).toHaveBeenCalledWith(project.id, { featureId: keep.id });
      expect(listFeaturesSpy).not.toHaveBeenCalled();
    } finally {
      countSpy.mockRestore();
      listFeaturesSpy.mockRestore();
    }
  });
});
