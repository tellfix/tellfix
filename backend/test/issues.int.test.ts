import { describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { getStore } from "../src/store/index.ts";
import { stored } from "./harness.ts";
import { addMember, authCookie, makeIssue, makeProject, makeTeam, makeTeamProject, makeUser } from "./helpers.ts";

describe("GET /api/issues/:id", () => {
  it("requires auth (401 without a cookie)", async () => {
    expect((await app.request("/api/issues/whatever")).status).toBe(401);
  });

  it("returns the owner's issue with a presigned screenshot url", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const issue = await makeIssue(project.id);

    const res = await app.request(`/api/issues/${issue.id}`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; screenshot: { url: string } };
    expect(body.id).toBe(issue.id);
    expect(body.screenshot.url).toContain("/api/files/");
  });

  it("404s an issue under another user's project", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const project = await makeProject(other.id);
    const issue = await makeIssue(project.id);

    const res = await app.request(`/api/issues/${issue.id}`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(404);
  });
});

async function patch(path: string, cookie: string, body: unknown) {
  return app.request(path, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("issue triage", () => {
  it("starts every new issue in the inbox with no priority", async () => {
    const me = await makeUser();
    const issue = await makeIssue((await makeProject(me.id)).id);
    expect(issue.status).toBe("new");
    expect(issue.priority).toBe("none");
    expect(issue.statusChangedAt).toBeNull();
  });

  it("PATCH sets status and priority and logs who changed what", async () => {
    const me = await makeUser();
    const issue = await makeIssue((await makeProject(me.id)).id);
    const cookie = await authCookie(me.id);

    const res = await patch(`/api/issues/${issue.id}`, cookie, { status: "in_progress", priority: "high" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; priority: string; statusChangedAt?: string };
    expect(body.status).toBe("in_progress");
    expect(body.priority).toBe("high");
    expect(body.statusChangedAt).toBeDefined();

    const [row] = await stored.issues(issue.id);
    expect(row!.status).toBe("in_progress");

    const activity = await app.request(`/api/issues/${issue.id}/activity`, { headers: { cookie } });
    expect(activity.status).toBe(200);
    const events = (await activity.json()) as Array<{
      kind: string;
      from: string;
      to: string;
      actor?: { id: string; name?: string };
    }>;
    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "status", from: "new", to: "in_progress" }),
        expect.objectContaining({ kind: "priority", from: "none", to: "high" }),
      ]),
    );
    expect(events[0]!.actor).toEqual({ id: me.id, name: "Test" });
  });

  it("logs nothing when a patch changes nothing", async () => {
    const me = await makeUser();
    const issue = await makeIssue((await makeProject(me.id)).id);
    const cookie = await authCookie(me.id);

    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "new" })).status).toBe(200);
    expect(await getStore().triage.listEvents(issue.id)).toEqual([]);
  });

  it("keeps a close reason only while the issue is closed", async () => {
    const me = await makeUser();
    const issue = await makeIssue((await makeProject(me.id)).id);
    const cookie = await authCookie(me.id);

    await patch(`/api/issues/${issue.id}`, cookie, { status: "closed", closeReason: "duplicate" });
    expect((await stored.issues(issue.id))[0]!.closeReason).toBe("duplicate");

    await patch(`/api/issues/${issue.id}`, cookie, { status: "open" });
    expect((await stored.issues(issue.id))[0]!.closeReason).toBeNull();
  });

  it("rejects a close reason for an issue that isn't being closed", async () => {
    const me = await makeUser();
    const issue = await makeIssue((await makeProject(me.id)).id);
    const cookie = await authCookie(me.id);

    expect((await patch(`/api/issues/${issue.id}`, cookie, { closeReason: "spam" })).status).toBe(400);
    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "resolved", closeReason: "spam" })).status).toBe(
      400,
    );
    expect((await stored.issues(issue.id))[0]!.status).toBe("new");
  });

  it("won't close an issue without a reason, one at a time or in bulk", async () => {
    const me = await makeUser();
    const issue = await makeIssue((await makeProject(me.id)).id);
    const cookie = await authCookie(me.id);

    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "closed" })).status).toBe(400);
    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "closed", closeReason: null })).status).toBe(400);
    expect((await patch("/api/issues", cookie, { ids: [issue.id], patch: { status: "closed" } })).status).toBe(400);
    expect((await stored.issues(issue.id))[0]!.status).toBe("new");
  });

  it("logs a changed close reason", async () => {
    const me = await makeUser();
    const issue = await makeIssue((await makeProject(me.id)).id);
    const cookie = await authCookie(me.id);

    await patch(`/api/issues/${issue.id}`, cookie, { status: "closed", closeReason: "wont_fix" });
    await patch(`/api/issues/${issue.id}`, cookie, { closeReason: "duplicate" });

    const events = await getStore().triage.listEvents(issue.id);
    expect(events.filter((e) => e.kind === "close_reason").map((e) => [e.from, e.to])).toEqual([
      [null, "wont_fix"],
      ["wont_fix", "duplicate"],
    ]);
  });

  it("writes a bulk triage all or nothing when the store rejects one issue", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    // ids fixed so the closed one is written first in either store's order
    const first = await makeIssue(project.id, { id: "00000000-0000-4000-8000-000000000001" });
    const second = await makeIssue(project.id, { id: "00000000-0000-4000-8000-000000000002" });
    await getStore().triage.apply([first.id], { status: "closed", closeReason: "wont_fix" }, me.id);

    // fine for the closed one, rejected for the open one
    await expect(getStore().triage.apply([first.id, second.id], { closeReason: "spam" }, me.id)).rejects.toThrow(
      /needs status closed/,
    );
    expect((await stored.issues(first.id))[0]!.closeReason).toBe("wont_fix");
    expect(await getStore().triage.listEvents(first.id)).toHaveLength(2);
  });

  it("rejects an unknown status and an empty patch", async () => {
    const me = await makeUser();
    const issue = await makeIssue((await makeProject(me.id)).id);
    const cookie = await authCookie(me.id);

    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "done" })).status).toBe(400);
    expect((await patch(`/api/issues/${issue.id}`, cookie, {})).status).toBe(400);
  });

  it("404s triage and activity on another user's issue, and changes nothing", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const issue = await makeIssue((await makeProject(other.id)).id);
    const cookie = await authCookie(me.id);

    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "resolved" })).status).toBe(404);
    expect((await app.request(`/api/issues/${issue.id}/activity`, { headers: { cookie } })).status).toBe(404);
    expect((await stored.issues(issue.id))[0]!.status).toBe("new");
  });

  it("bulk-updates several issues at once", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const a = await makeIssue(project.id);
    const b = await makeIssue(project.id);

    const res = await patch("/api/issues", await authCookie(me.id), {
      ids: [a.id, b.id],
      patch: { status: "resolved" },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as unknown[]).length).toBe(2);
    expect((await stored.issues(a.id))[0]!.status).toBe("resolved");
    expect((await stored.issues(b.id))[0]!.status).toBe("resolved");
  });

  it("changes none of a bulk edit when one issue isn't the caller's", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const mine = await makeIssue((await makeProject(me.id)).id);
    const theirs = await makeIssue((await makeProject(other.id)).id);

    const res = await patch("/api/issues", await authCookie(me.id), {
      ids: [mine.id, theirs.id],
      patch: { status: "resolved" },
    });
    expect(res.status).toBe(404);
    expect((await stored.issues(mine.id))[0]!.status).toBe("new");
    expect((await stored.issues(theirs.id))[0]!.status).toBe("new");
  });

  it("bulk-updates issues across multiple projects and teams the caller can access", async () => {
    const me = await makeUser();
    const p1 = await makeProject(me.id);
    const p2 = await makeProject(me.id);
    const secondTeam = await makeTeam(me.id, "Second Team");
    const p3 = await makeTeamProject(secondTeam.id);
    const i1 = await makeIssue(p1.id);
    const i2 = await makeIssue(p2.id);
    const i3 = await makeIssue(p3.id);

    const res = await patch("/api/issues", await authCookie(me.id), {
      ids: [i1.id, i2.id, i3.id],
      patch: { status: "in_progress", priority: "high" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string; status: string; priority: string }>;
    expect(body).toHaveLength(3);
    for (const id of [i1.id, i2.id, i3.id]) {
      expect((await stored.issues(id))[0]).toMatchObject({ status: "in_progress", priority: "high" });
      expect(await getStore().triage.listEvents(id)).toHaveLength(2);
    }
  });

  it("rejects mixed-access bulk edits in request order without changing any issue", async () => {
    const me = await makeUser();
    const unpaidOwner = await makeUser(undefined, { subscribed: false });
    const other = await makeUser();

    const unpaidTeam = await makeTeam(unpaidOwner.id, "Unpaid Team");
    await addMember(unpaidTeam.id, me.id, "member");

    const mine = await makeIssue((await makeProject(me.id)).id);
    const unpaid = await makeIssue((await makeTeamProject(unpaidTeam.id)).id);
    const theirs = await makeIssue((await makeProject(other.id)).id);
    const cookie = await authCookie(me.id);

    // Unpaid team issue before inaccessible issue -> 402
    const res402 = await patch("/api/issues", cookie, {
      ids: [mine.id, unpaid.id, theirs.id],
      patch: { status: "resolved" },
    });
    expect(res402.status).toBe(402);

    // Inaccessible issue before unpaid team issue -> 404
    const res404 = await patch("/api/issues", cookie, {
      ids: [mine.id, theirs.id, unpaid.id],
      patch: { status: "resolved" },
    });
    expect(res404.status).toBe(404);

    for (const id of [mine.id, unpaid.id, theirs.id]) {
      expect((await stored.issues(id))[0]!.status).toBe("new");
      expect(await getStore().triage.listEvents(id)).toEqual([]);
    }
  });

  it("handles partial and full no-op bulk triage batches without spurious events", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const alreadyResolved = await makeIssue(project.id);
    const fresh = await makeIssue(project.id);
    const cookie = await authCookie(me.id);

    await patch(`/api/issues/${alreadyResolved.id}`, cookie, { status: "resolved" });
    const beforeChangedAt = (await stored.issues(alreadyResolved.id))[0]!.statusChangedAt!;
    expect(beforeChangedAt).toBeInstanceOf(Date);

    // Partial no-op: alreadyResolved needs no update, fresh transitions to resolved
    const partial = await patch("/api/issues", cookie, {
      ids: [alreadyResolved.id, fresh.id],
      patch: { status: "resolved" },
    });
    expect(partial.status).toBe(200);
    expect((await partial.json()) as unknown[]).toHaveLength(2);
    expect((await stored.issues(alreadyResolved.id))[0]!.statusChangedAt!.getTime()).toBe(beforeChangedAt.getTime());
    expect((await stored.issues(fresh.id))[0]!.status).toBe("resolved");
    expect(await getStore().triage.listEvents(alreadyResolved.id)).toHaveLength(1);
    expect(await getStore().triage.listEvents(fresh.id)).toHaveLength(1);

    // Full no-op: neither issue needs an update
    const noop = await patch("/api/issues", cookie, {
      ids: [alreadyResolved.id, fresh.id],
      patch: { status: "resolved" },
    });
    expect(noop.status).toBe(200);
    expect((await noop.json()) as unknown[]).toHaveLength(2);
    expect(await getStore().triage.listEvents(alreadyResolved.id)).toHaveLength(1);
    expect(await getStore().triage.listEvents(fresh.id)).toHaveLength(1);
  });

  it("removes an issue's activity with its project", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const issue = await makeIssue(project.id);
    await getStore().triage.apply([issue.id], { status: "open" }, me.id);
    expect(await getStore().triage.listEvents(issue.id)).toHaveLength(1);

    await getStore().projects.delete(project.id);
    expect(await getStore().triage.listEvents(issue.id)).toEqual([]);
  });
});

describe("permanent issue deletion", () => {
  async function del(path: string, cookie: string, body?: unknown) {
    return app.request(path, {
      method: "DELETE",
      headers: { cookie, ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  it("allows team owners and admins to permanently delete a single issue and rejects members with 403", async () => {
    const owner = await makeUser("owner-del@test.example");
    const admin = await makeUser("admin-del@test.example");
    const member = await makeUser("member-del@test.example");
    const outsider = await makeUser("outsider-del@test.example");
    const team = await makeTeam(owner.id, "Delete Team");
    await addMember(team.id, admin.id, "admin");
    await addMember(team.id, member.id, "member");
    const project = await makeTeamProject(team.id);
    const i1 = await makeIssue(project.id);
    const i2 = await makeIssue(project.id);

    // Unauthenticated -> 401
    expect((await app.request(`/api/issues/${i1.id}`, { method: "DELETE" })).status).toBe(401);
    // Outsider -> 404
    expect((await del(`/api/issues/${i1.id}`, await authCookie(outsider.id))).status).toBe(404);
    // Standard member -> 403
    expect((await del(`/api/issues/${i1.id}`, await authCookie(member.id))).status).toBe(403);
    expect(await getStore().issues.get(i1.id)).not.toBeNull();

    // Admin can delete
    const adminRes = await del(`/api/issues/${i1.id}`, await authCookie(admin.id));
    expect(adminRes.status).toBe(200);
    expect(await adminRes.json()).toEqual({ ok: true, deleted: 1 });
    expect(await getStore().issues.get(i1.id)).toBeNull();

    // Owner can delete
    const ownerRes = await del(`/api/issues/${i2.id}`, await authCookie(owner.id));
    expect(ownerRes.status).toBe(200);
    expect(await ownerRes.json()).toEqual({ ok: true, deleted: 1 });
    expect(await getStore().issues.get(i2.id)).toBeNull();
  });

  it.each(["single", "bulk"])("removes a crop uploaded during %s deletion", async (mode) => {
    const owner = await makeUser();
    const project = await makeProject(owner.id);
    const id = crypto.randomUUID();
    const crop = `${project.id}/${id}/crop.png`;
    await makeIssue(project.id, { id, screenshotKey: `${project.id}/${id}/screenshot.png` });
    const { getStorage } = await import("../src/storage/index.ts");
    const storage = getStorage();
    const { triage } = getStore();
    const remove = triage.deleteIssues.bind(triage);
    const spy = vi.spyOn(triage, "deleteIssues").mockImplementationOnce(async (ids) => {
      // The original media list has already been read and deleted.
      await storage.put(crop, new Uint8Array([1, 2, 3]), "image/png");
      return remove(ids);
    });
    try {
      const cookie = await authCookie(owner.id);
      const res =
        mode === "single" ? await del(`/api/issues/${id}`, cookie) : await del("/api/issues", cookie, { ids: [id] });
      expect(res.status).toBe(200);
      expect(spy).toHaveBeenCalledOnce();
      expect(await getStore().issues.get(id)).toBeNull();
      await expect(storage.read!(crop)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      spy.mockRestore();
    }
  });

  it("deletes all media files before removing the issue row and cascades events, comments, ingest keys, and duplicate links", async () => {
    const owner = await makeUser("cascade-del@test.example");
    const project = await makeProject(owner.id);
    const cookie = await authCookie(owner.id);
    const store = getStore();
    const { getStorage } = await import("../src/storage/index.ts");
    const storage = getStorage();

    const id = crypto.randomUUID();
    const keys = [
      `${project.id}/${id}/screenshot.png`,
      `${project.id}/${id}/crop.png`,
      `${project.id}/${id}/recording.webm`,
      `${project.id}/${id}/session.json.gz`,
      `${project.id}/${id}/audio.webm`,
      `${project.id}/${id}/events.json`,
      `${project.id}/${id}/crash.json`,
    ];
    for (const k of keys) await storage.put(k, new Uint8Array([1, 2, 3]), "application/octet-stream");

    await store.issues.create(
      {
        id,
        projectId: project.id,
        kind: "bug",
        importance: null,
        text: "Sensitive report with all media",
        screenshotKey: keys[0] ?? null,
        cropKey: keys[1] ?? null,
        videoKey: keys[2] ?? null,
        videoMime: "video/webm",
        videoTranscriptStatus: null,
        sessionKey: keys[3] ?? null,
        audioKey: keys[4] ?? null,
        audioMime: "audio/webm",
        audioTranscriptStatus: null,
        eventsKey: keys[5] ?? null,
        crashKey: keys[6] ?? null,
        crash: null,
        region: null,
        metadata: {
          url: "https://example.com",
          title: "Test",
          viewport: { width: 1280, height: 720 },
          devicePixelRatio: 1,
          userAgent: "test",
          language: "en",
          timezone: "UTC",
          consoleErrors: [],
        },
      },
      { key: "idem-del-1", since: new Date(0) },
    );

    // Add triage event, internal comment, and a duplicate pointing to this issue
    await store.triage.apply([id], { status: "open" }, owner.id);
    await store.collaboration.createComment({
      issueId: id,
      authorId: owner.id,
      parentCommentId: null,
      body: "Internal triage note",
      mentionedUserIds: [],
    });
    const dup = await makeIssue(project.id);
    await store.triage.apply([dup.id], { duplicateOf: id }, owner.id);
    expect((await store.issues.get(dup.id))?.duplicateOf).toBe(id);

    const res = await del(`/api/issues/${id}`, cookie);
    expect(res.status).toBe(200);

    // Issue, events, comments, and ingest key are gone
    expect(await store.issues.get(id)).toBeNull();
    expect(await store.triage.listEvents(id)).toEqual([]);
    expect(await store.collaboration.listComments(id)).toEqual([]);
    expect(await store.issues.findByIdempotencyKey(project.id, { key: "idem-del-1", since: new Date(0) })).toBeNull();
    // Duplicate issue still exists with duplicateOf cleared
    const dupAfter = await store.issues.get(dup.id);
    expect(dupAfter).not.toBeNull();
    expect(dupAfter?.duplicateOf).toBeNull();
    // All 7 stored files were deleted (fetching them via /api/files returns 404)
    for (const k of keys) {
      const fileRes = await app.request(`/api/files/${k}`, { headers: { cookie } });
      expect(fileRes.status).toBe(404);
    }
  });

  it("supports bulk deletion for admins up to 100 issues and rejects members or >100 ids", async () => {
    const owner = await makeUser("bulk-del-owner@test.example");
    const member = await makeUser("bulk-del-member@test.example");
    const team = await makeTeam(owner.id, "Bulk Delete Team");
    await addMember(team.id, member.id, "member");
    const project = await makeTeamProject(team.id);
    const a = await makeIssue(project.id);
    const b = await makeIssue(project.id);
    const ownerCookie = await authCookie(owner.id);
    const memberCookie = await authCookie(member.id);

    // >100 ids -> 400
    const tooMany = Array.from({ length: 101 }, (_, i) => `id-${i}`);
    expect((await del("/api/issues", ownerCookie, { ids: tooMany })).status).toBe(400);

    // Member -> 403, nothing deleted
    expect((await del("/api/issues", memberCookie, { ids: [a.id, b.id] })).status).toBe(403);
    expect(await getStore().issues.get(a.id)).not.toBeNull();
    expect(await getStore().issues.get(b.id)).not.toBeNull();

    // Owner -> 200, both deleted
    const res = await del("/api/issues", ownerCookie, { ids: [a.id, b.id] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, deleted: 2 });
    expect(await getStore().issues.get(a.id)).toBeNull();
    expect(await getStore().issues.get(b.id)).toBeNull();
  });
});
