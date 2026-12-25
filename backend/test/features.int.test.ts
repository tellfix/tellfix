import { describe, expect, it, vi } from "vitest";
import type { Feature, FeatureDetail, Issue } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { getStore } from "../src/store/index.ts";
import { testDeps } from "./harness.ts";
import { addMember, authCookie, makeIssue, makeProject, makeUser, REPORT_METADATA } from "./helpers.ts";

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
  const request = (text: string) => makeIssue(project.id, { kind: "feature", text, screenshotKey: null, region: null });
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

    const spy = vi.spyOn(getStore().issues, "listFeatureRequests");
    const fullListSpy = vi.spyOn(getStore().issues, "listForProject");
    try {
      const detail = (await (await call(`/api/features/${feature.id}`)).json()) as FeatureDetail;
      expect(detail.requests.map((r) => r.id)).toEqual([first.id]);
      expect(detail.requests[0]).toMatchObject({
        id: first.id,
        text: "CSV export please",
        hasAudio: false,
      });
      expect("featureId" in (detail.requests[0] as object)).toBe(false);
      expect(spy).toHaveBeenCalledWith(project.id, { featureId: feature.id, since: undefined, limit: 51 });
      expect(fullListSpy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      fullListSpy.mockRestore();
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
    expect((await call(`/api/features/${feature.id}`, { method: "PATCH", body: { status: "done" } })).status).toBe(400);
    expect((await call(`/api/features/${feature.id}`, { method: "PATCH", body: { title: "  " } })).status).toBe(400);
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
    const spy = vi.spyOn(store.features, "attachMany").mockImplementation((ids, featureId) =>
      attachMany(
        ids.filter((id) => id !== gone.id),
        featureId,
      ),
    );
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

  it("never calls storage presignGet or presignGetMany on GET /api/features/:id while GET /api/issues/:id still presigns media", async () => {
    const { me, project, call } = await setup();
    const cookie = await authCookie(me.id);
    const screenshotKey = `${project.id}/f1/screenshot.png`;
    const cropKey = `${project.id}/f1/crop.png`;
    const videoKey = `${project.id}/f1/recording.webm`;
    const audioKey = `${project.id}/f1/audio.webm`;
    const sessionKey = `${project.id}/f1/session.json.gz`;
    const eventsKey = `${project.id}/f1/events.json`;
    const crashKey = `${project.id}/f1/crash.json`;

    await Promise.all([
      testDeps.storage.put(screenshotKey, new Uint8Array([1, 2]), "image/png"),
      testDeps.storage.put(cropKey, new Uint8Array([3, 4]), "image/png"),
      testDeps.storage.put(videoKey, new Uint8Array([5, 6]), "video/webm"),
      testDeps.storage.put(audioKey, new Uint8Array([7, 8]), "audio/webm"),
      testDeps.storage.put(sessionKey, new Uint8Array([9, 10]), "application/gzip"),
      testDeps.storage.put(eventsKey, new Uint8Array([11, 12]), "application/json"),
      testDeps.storage.put(crashKey, new Uint8Array([13, 14]), "application/json"),
    ]);

    const attached = await makeIssue(project.id, {
      kind: "feature",
      importance: "critical",
      text: "Please support PDF exports",
      screenshotKey,
      cropKey,
      videoKey,
      videoMime: "video/webm",
      audioKey,
      audioMime: "audio/webm",
      sessionKey,
      eventsKey,
      crashKey,
      crash: {
        kind: "crash",
        at: 1_700_000_000_000,
        exception: "TestException",
        reason: "boom",
        appVersion: "1.0.0",
        build: "1",
        stackHead: "0 App",
        stackLines: 1,
      },
      region: { x: 10, y: 20, width: 30, height: 40, selector: "button.export" },
      metadata: {
        ...REPORT_METADATA,
        consoleErrors: ["Sensitive console error"],
        console: [{ at: 1, level: "error", text: "Verbose console log" }],
        requests: [{ at: 1, method: "POST", url: "https://api.example.com/private" }],
        identity: { name: "Grace Hopper", email: "grace@example.com" },
        fields: [{ label: "Plan", value: "Enterprise", highlight: true }],
      },
    });
    await getStore().issues.setTranscript(attached.id, "audio", { status: "done", text: "Audio note transcript" });
    await getStore().issues.setTranscript(attached.id, "video", { status: "done", text: "Video note transcript" });
    await getStore().triage?.setEmbedding(attached.id, [0.1, 0.2, 0.3]);

    const feature = await create(call, project.id, { title: "PDF export", requestIds: [attached.id] });

    const presignGet = vi.fn(async () => {
      throw new Error("presignGet must not be called by GET /api/features/:id");
    });
    const presignGetMany = vi.fn(async () => {
      throw new Error("presignGetMany must not be called by GET /api/features/:id");
    });
    const strictApp = createApp({
      ...fromEnv(),
      storage: { put: async () => {}, presignGet, presignGetMany },
    });

    const res = await strictApp.request(`/api/features/${feature.id}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(presignGet).not.toHaveBeenCalled();
    expect(presignGetMany).not.toHaveBeenCalled();

    // Heavy diagnostic/media fields never leak into feature detail payload
    expect(raw).not.toContain("Sensitive console error");
    expect(raw).not.toContain("Verbose console log");
    expect(raw).not.toContain("https://api.example.com/private");
    expect(raw).not.toContain("TestException");
    expect(raw).not.toContain(screenshotKey);

    const detail = JSON.parse(raw) as FeatureDetail;
    expect(detail.requestCount).toBe(1);
    expect(detail.nextCursor).toBeUndefined();
    expect(detail.requests).toEqual([
      {
        id: attached.id,
        createdAt: attached.createdAt.toISOString(),
        importance: "critical",
        text: "Please support PDF exports",
        audioTranscript: "Audio note transcript",
        videoTranscript: "Video note transcript",
        hasAudio: true,
        metadata: {
          identity: { name: "Grace Hopper", email: "grace@example.com" },
          fields: [{ label: "Plan", value: "Enterprise", highlight: true }],
        },
      },
    ]);

    // Opening the individual issue still presigns media URLs
    const issueRes = await call(`/api/issues/${attached.id}`);
    expect(issueRes.status).toBe(200);
    const fullIssue = (await issueRes.json()) as Issue;
    expect(fullIssue.screenshot?.url).toBeTruthy();
    expect(fullIssue.audio?.url).toBeTruthy();
    expect(fullIssue.video?.url).toBeTruthy();
  });

  it("paginates attached requests with limit and cursor, rejects invalid query params, and runs reads concurrently", async () => {
    const { project, call } = await setup();
    const created: string[] = [];
    for (let i = 0; i < 5; i++) {
      const issue = await makeIssue(project.id, {
        kind: "feature",
        text: `Request ${i}`,
        screenshotKey: null,
        createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
      });
      created.push(issue.id);
    }
    const feature = await create(call, project.id, { title: "Paginated", requestIds: created });
    const expectedNewestFirst = [...created].reverse();

    // Page 1
    const p1Res = await call(`/api/features/${feature.id}?limit=2`);
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as FeatureDetail;
    expect(p1.requestCount).toBe(5);
    expect(p1.requests.map((r) => r.id)).toEqual(expectedNewestFirst.slice(0, 2));
    expect(p1.nextCursor).toBeTruthy();

    // Page 2
    const p2Res = await call(`/api/features/${feature.id}?limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`);
    expect(p2Res.status).toBe(200);
    const p2 = (await p2Res.json()) as FeatureDetail;
    expect(p2.requestCount).toBe(5);
    expect(p2.requests.map((r) => r.id)).toEqual(expectedNewestFirst.slice(2, 4));
    expect(p2.nextCursor).toBeTruthy();

    // Page 3 (final)
    const p3Res = await call(`/api/features/${feature.id}?limit=2&cursor=${encodeURIComponent(p2.nextCursor!)}`);
    expect(p3Res.status).toBe(200);
    const p3 = (await p3Res.json()) as FeatureDetail;
    expect(p3.requestCount).toBe(5);
    expect(p3.requests.map((r) => r.id)).toEqual(expectedNewestFirst.slice(4, 5));
    expect(p3.nextCursor).toBeUndefined();

    // Invalid query params return 400
    expect((await call(`/api/features/${feature.id}?limit=0`)).status).toBe(400);
    expect((await call(`/api/features/${feature.id}?limit=101`)).status).toBe(400);
    expect((await call(`/api/features/${feature.id}?limit=abc`)).status).toBe(400);
    expect((await call(`/api/features/${feature.id}?cursor=not-a-cursor`)).status).toBe(400);
    expect((await call(`/api/features/${feature.id}?cursor=p0:123.abc`)).status).toBe(400);

    // Concurrent execution of listFeatureRequests, countForProject, and countVotes
    const store = getStore();
    const origList = store.issues.listFeatureRequests.bind(store.issues);
    const origCount = store.issues.countForProject.bind(store.issues);
    const origVotes = store.features.countVotes.bind(store.features);

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let allStartedResolve!: () => void;
    const allStarted = new Promise<void>((r) => {
      allStartedResolve = r;
    });
    const started: string[] = [];
    const record = (name: string) => {
      started.push(name);
      if (started.length === 3) allStartedResolve();
    };

    const lSpy = vi.spyOn(store.issues, "listFeatureRequests").mockImplementation(async (...args) => {
      record("list");
      await gate;
      return origList(...args);
    });
    const cSpy = vi.spyOn(store.issues, "countForProject").mockImplementation(async (...args) => {
      record("count");
      await gate;
      return origCount(...args);
    });
    const vSpy = vi.spyOn(store.features, "countVotes").mockImplementation(async (...args) => {
      record("votes");
      await gate;
      return origVotes(...args);
    });

    try {
      const pending = call(`/api/features/${feature.id}?limit=2`);
      await Promise.race([
        allStarted,
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`started: ${started.join(",")}`)), 2000)),
      ]);
      expect(started.sort()).toEqual(["count", "list", "votes"]);
      release();
      const res = await pending;
      expect(res.status).toBe(200);
    } finally {
      release();
      lSpy.mockRestore();
      cSpy.mockRestore();
      vSpy.mockRestore();
    }
  });

  it("caps default page at 50 lean requests with zero presigning for a feature with 200 attached requests", async () => {
    const { me, project, call } = await setup();
    const cookie = await authCookie(me.id);
    const feature = await create(call, project.id, { title: "Popular feature" });
    const ids: string[] = [];
    for (let i = 0; i < 200; i++) {
      const issue = await makeIssue(project.id, {
        kind: "feature",
        text: `User request #${i}`,
        screenshotKey: `${project.id}/r${i}/screenshot.png`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
      });
      ids.push(issue.id);
    }
    await getStore().features.attachMany(ids, feature.id);

    const presignGet = vi.fn(async () => {
      throw new Error("presignGet must not be called");
    });
    const presignGetMany = vi.fn(async () => {
      throw new Error("presignGetMany must not be called");
    });
    const strictApp = createApp({
      ...fromEnv(),
      storage: { put: async () => {}, presignGet, presignGetMany },
    });

    const res = await strictApp.request(`/api/features/${feature.id}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const detail = (await res.json()) as FeatureDetail;
    expect(detail.requestCount).toBe(200);
    expect(detail.requests).toHaveLength(50);
    expect(detail.nextCursor).toBeTruthy();
    expect(presignGet).not.toHaveBeenCalled();
    expect(presignGetMany).not.toHaveBeenCalled();
  });
});
