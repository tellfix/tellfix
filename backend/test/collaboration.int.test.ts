import type { Issue, IssueComment, IssueEvent, ProjectTag, PublicReplyAudience } from "@tellfix/shared";
import { describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { getEmailer } from "../src/email/index.ts";
import { getStore } from "../src/store/index.ts";
import { requireModule } from "../src/store/modules.ts";
import {
  addMember,
  authCookie,
  makeIssue,
  makeProject,
  makeTeam,
  makeTeamProject,
  makeUser,
  REPORT_METADATA,
} from "./helpers.ts";

function jsonReq(path: string, method: string, cookie: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { cookie, ...(body !== undefined && { "content-type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

describe("project tags, assignment, and threaded discussions", () => {
  it("exposes collaboration module on /api/me", async () => {
    const me = await makeUser();
    const res = await app.request("/api/me", { headers: { cookie: await authCookie(me.id) } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { modules: string[] };
    expect(body.modules).toContain("collaboration");
  });

  it("creates, renames, and deletes governed project tags and propagates immediately to reports", async () => {
    const owner = await makeUser("owner@acme.test");
    const project = await makeProject(owner.id);
    const issue = await makeIssue(project.id);
    const cookie = await authCookie(owner.id);

    // Create tag
    const createRes = await jsonReq(`/api/projects/${project.id}/tags`, "POST", cookie, {
      name: "Checkout Flow",
      description: "Payments and cart issues",
    });
    expect(createRes.status).toBe(201);
    const tag = (await createRes.json()) as ProjectTag;
    expect(tag.name).toBe("Checkout Flow");
    expect(tag.slug).toBe("checkout-flow");

    // Duplicate slug rejected with 409
    const dupRes = await jsonReq(`/api/projects/${project.id}/tags`, "POST", cookie, {
      name: "checkout-flow",
    });
    expect(dupRes.status).toBe(409);

    // Attach tag to issue
    const patchRes = await jsonReq(`/api/issues/${issue.id}`, "PATCH", cookie, { tagIds: [tag.id] });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as Issue;
    expect(updated.tags?.map((t) => t.name)).toEqual(["Checkout Flow"]);

    // Rename tag — immediately reflects on GET /api/issues/:id and GET /api/projects/:id/issues
    const renameRes = await jsonReq(`/api/projects/${project.id}/tags/${tag.id}`, "PATCH", cookie, {
      name: "Billing & Checkout",
    });
    expect(renameRes.status).toBe(200);
    const renamed = (await renameRes.json()) as ProjectTag;
    expect(renamed.name).toBe("Billing & Checkout");
    expect(renamed.slug).toBe("billing-checkout");

    const afterRename = (await (await app.request(`/api/issues/${issue.id}`, { headers: { cookie } })).json()) as Issue;
    expect(afterRename.tags?.map((t) => t.name)).toEqual(["Billing & Checkout"]);

    // Delete tag — immediately removed from report
    const delRes = await jsonReq(`/api/projects/${project.id}/tags/${tag.id}`, "DELETE", cookie);
    expect(delRes.status).toBe(200);

    const afterDelete = (await (await app.request(`/api/issues/${issue.id}`, { headers: { cookie } })).json()) as Issue;
    expect(afterDelete.tags).toEqual([]);
  });

  it("assigns issues single and bulk, rejects non-team users with 400, and logs assignee activity events", async () => {
    const owner = await makeUser("owner@team.test");
    const teammate = await makeUser("teammate@team.test");
    const outsider = await makeUser("outsider@other.test");
    const team = await makeTeam(owner.id, "Core Team");
    await addMember(team.id, teammate.id, "member");
    const project = await makeTeamProject(team.id);
    const i1 = await makeIssue(project.id);
    const i2 = await makeIssue(project.id);
    const cookie = await authCookie(owner.id);

    // Reject non-team user on single PATCH
    const badSingle = await jsonReq(`/api/issues/${i1.id}`, "PATCH", cookie, { assigneeId: outsider.id });
    expect(badSingle.status).toBe(400);

    // Reject non-team user on bulk PATCH
    const badBulk = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i1.id, i2.id],
      patch: { assigneeId: outsider.id },
    });
    expect(badBulk.status).toBe(400);

    // Valid single assignment
    const assignRes = await jsonReq(`/api/issues/${i1.id}`, "PATCH", cookie, { assigneeId: teammate.id });
    expect(assignRes.status).toBe(200);
    const assigned = (await assignRes.json()) as Issue;
    expect(assigned.assigneeId).toBe(teammate.id);
    expect(assigned.assignee?.email).toBe("teammate@team.test");

    // Activity logs assignee event with display name
    const actRes = await app.request(`/api/issues/${i1.id}/activity`, { headers: { cookie } });
    expect(actRes.status).toBe(200);
    const events = (await actRes.json()) as IssueEvent[];
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "assignee", to: "Test" })]));

    // Valid bulk assignment & unassignment
    const bulkRes = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i1.id, i2.id],
      patch: { assigneeId: owner.id },
    });
    expect(bulkRes.status).toBe(200);
    const bulkIssues = (await bulkRes.json()) as Issue[];
    expect(bulkIssues.every((i) => i.assigneeId === owner.id)).toBe(true);

    const unassignRes = await jsonReq(`/api/issues/${i2.id}`, "PATCH", cookie, { assigneeId: null });
    expect(unassignRes.status).toBe(200);
    const unassigned = (await unassignRes.json()) as Issue;
    expect(unassigned.assigneeId).toBeUndefined();
    expect(unassigned.assignee).toBeUndefined();
  });

  it("supports bulk attach/detach of governed tags and rejects cross-project tags", async () => {
    const owner = await makeUser("owner@tags.test");
    const p1 = await makeProject(owner.id);
    const p2 = await makeProject(owner.id);
    const i1 = await makeIssue(p1.id);
    const i2 = await makeIssue(p1.id);
    const cookie = await authCookie(owner.id);

    const t1 = (await (
      await jsonReq(`/api/projects/${p1.id}/tags`, "POST", cookie, { name: "Mobile" })
    ).json()) as ProjectTag;
    const t2 = (await (
      await jsonReq(`/api/projects/${p1.id}/tags`, "POST", cookie, { name: "Regression" })
    ).json()) as ProjectTag;
    const foreignTag = (await (
      await jsonReq(`/api/projects/${p2.id}/tags`, "POST", cookie, { name: "Other" })
    ).json()) as ProjectTag;

    // Foreign tag rejected with 400
    const badTag = await jsonReq(`/api/issues/${i1.id}`, "PATCH", cookie, { tagIds: [foreignTag.id] });
    expect(badTag.status).toBe(400);

    // Bulk add
    const bulkAdd = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i1.id, i2.id],
      patch: { addTagIds: [t1.id, t2.id] },
    });
    expect(bulkAdd.status).toBe(200);
    const addedIssues = (await bulkAdd.json()) as Issue[];
    expect(addedIssues[0]!.tags?.map((t) => t.id).sort()).toEqual([t1.id, t2.id].sort());
    expect(addedIssues[1]!.tags?.map((t) => t.id).sort()).toEqual([t1.id, t2.id].sort());

    // Bulk remove
    const bulkRemove = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i1.id],
      patch: { removeTagIds: [t1.id] },
    });
    expect(bulkRemove.status).toBe(200);
    const removedIssues = (await bulkRemove.json()) as Issue[];
    expect(removedIssues[0]!.tags?.map((t) => t.id)).toEqual([t2.id]);

    // Overlapping addTagIds and removeTagIds keeps the re-added tag attached
    const bulkOverlap = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i1.id, i2.id],
      patch: { addTagIds: [t1.id], removeTagIds: [t1.id, t2.id] },
    });
    expect(bulkOverlap.status).toBe(200);
    const overlapIssues = (await bulkOverlap.json()) as Issue[];
    expect(overlapIssues.find((i) => i.id === i1.id)?.tags?.map((t) => t.id)).toEqual([t1.id]);
    expect(overlapIssues.find((i) => i.id === i2.id)?.tags?.map((t) => t.id)).toEqual([t1.id]);

    // Bulk tagIds replacement skips unchanged issues and logs activity only for changed ones
    const i1ActBefore = (
      (await (await app.request(`/api/issues/${i1.id}/activity`, { headers: { cookie } })).json()) as IssueEvent[]
    ).filter((e) => e.kind === "tags");
    const iUnchanged = await makeIssue(p1.id);
    const bulkSet = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i1.id, iUnchanged.id],
      patch: { tagIds: [t1.id] },
    });
    expect(bulkSet.status).toBe(200);
    const setIssues = (await bulkSet.json()) as Issue[];
    expect(setIssues.find((i) => i.id === i1.id)?.tags?.map((t) => t.id)).toEqual([t1.id]);
    expect(setIssues.find((i) => i.id === iUnchanged.id)?.tags?.map((t) => t.id)).toEqual([t1.id]);

    const i1ActAfter = (
      (await (await app.request(`/api/issues/${i1.id}/activity`, { headers: { cookie } })).json()) as IssueEvent[]
    ).filter((e) => e.kind === "tags");
    const iUnchangedAct = (
      (await (
        await app.request(`/api/issues/${iUnchanged.id}/activity`, { headers: { cookie } })
      ).json()) as IssueEvent[]
    ).filter((e) => e.kind === "tags");
    expect(i1ActAfter.length).toBe(i1ActBefore.length);
    expect(iUnchangedAct.at(-1)).toMatchObject({ kind: "tags", from: null, to: "Mobile" });

    // Bulk tagIds clearing with []
    const bulkClear = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i1.id, iUnchanged.id],
      patch: { tagIds: [] },
    });
    expect(bulkClear.status).toBe(200);
    const clearedIssues = (await bulkClear.json()) as Issue[];
    expect(clearedIssues.every((i) => (i.tags ?? []).length === 0)).toBe(true);
    const clearedAct = (
      (await (
        await app.request(`/api/issues/${iUnchanged.id}/activity`, { headers: { cookie } })
      ).json()) as IssueEvent[]
    ).filter((e) => e.kind === "tags");
    expect(clearedAct.at(-1)).toMatchObject({ kind: "tags", from: "Mobile", to: null });

    // Restore t1, t2 on i2 for the cross-project detach check below
    expect((await jsonReq(`/api/issues/${i2.id}`, "PATCH", cookie, { tagIds: [t1.id, t2.id] })).status).toBe(200);

    // Detaching is never refused over the tag: across projects, or a tag deleted meanwhile
    const i3 = await makeIssue(p2.id);
    expect((await jsonReq(`/api/issues/${i3.id}`, "PATCH", cookie, { tagIds: [foreignTag.id] })).status).toBe(200);
    const acrossProjects = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i2.id, i3.id],
      patch: { removeTagIds: [t1.id, foreignTag.id] },
    });
    expect(acrossProjects.status).toBe(200);
    const across = (await acrossProjects.json()) as Issue[];
    expect(across.find((i) => i.id === i2.id)?.tags?.map((t) => t.id)).toEqual([t2.id]);
    expect(across.find((i) => i.id === i3.id)?.tags).toEqual([]);
    expect((await jsonReq(`/api/projects/${p1.id}/tags/${t2.id}`, "DELETE", cookie)).status).toBe(200);
    const goneTag = await jsonReq(`/api/issues`, "PATCH", cookie, { ids: [i1.id], patch: { removeTagIds: [t2.id] } });
    expect(goneTag.status).toBe(200);
    // attaching a tag that isn't the project's own still is
    const attachForeign = await jsonReq(`/api/issues`, "PATCH", cookie, {
      ids: [i1.id],
      patch: { addTagIds: [foreignTag.id] },
    });
    expect(attachForeign.status).toBe(400);
  });

  it("emails only the teammates an edit newly mentions", async () => {
    const alice = await makeUser("alice@edit.test");
    const bob = await makeUser("bob@edit.test");
    const carol = await makeUser("carol@edit.test");
    const team = await makeTeam(alice.id, "Edit");
    await addMember(team.id, bob.id, "member");
    await addMember(team.id, carol.id, "member");
    const project = await makeTeamProject(team.id);
    const issue = await makeIssue(project.id);
    const cookie = await authCookie(alice.id, "alice@edit.test");
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg_edit" });

    try {
      const root = (await (
        await jsonReq(`/api/issues/${issue.id}/comments`, "POST", cookie, { body: "@bob can you look?" })
      ).json()) as IssueComment;
      expect(sendSpy.mock.calls.map(([msg]) => msg.to)).toEqual(["bob@edit.test"]);
      sendSpy.mockClear();

      const editRes = await jsonReq(`/api/issues/${issue.id}/comments/${root.id}`, "PATCH", cookie, {
        body: "@bob can you look? @carol too",
      });
      expect(editRes.status).toBe(200);
      expect(((await editRes.json()) as IssueComment).mentionedUserIds.sort()).toEqual([bob.id, carol.id].sort());
      expect(sendSpy.mock.calls.map(([msg]) => msg.to)).toEqual(["carol@edit.test"]);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it("supports 1-level threaded comments, @mention email alerts, thread resolution, and separates Discussion from Activity", async () => {
    const alice = await makeUser("alice@acme.test");
    const bob = await makeUser("bob@acme.test");
    const team = await makeTeam(alice.id, "Eng");
    await addMember(team.id, bob.id, "member");
    const project = await makeTeamProject(team.id);
    const issue = await makeIssue(project.id);
    const aliceCookie = await authCookie(alice.id, "alice@acme.test");
    const bobCookie = await authCookie(bob.id, "bob@acme.test");
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg_mention" });

    try {
      // Create root comment mentioning Bob
      const rootRes = await jsonReq(`/api/issues/${issue.id}/comments`, "POST", aliceCookie, {
        body: "Hey @bob, can you check this Safari layout bug?",
      });
      expect(rootRes.status).toBe(201);
      const root = (await rootRes.json()) as IssueComment;
      expect(root.mentionedUserIds).toEqual([bob.id]);
      expect(root.author?.email).toBe("alice@acme.test");

      // Mention email sent to Bob (not Alice)
      const calls = sendSpy.mock.calls.map(([msg]) => msg);
      expect(calls.some((e) => e.to === "bob@acme.test" && e.subject.includes("mentioned you"))).toBe(true);
      expect(calls.some((e) => e.to === "alice@acme.test")).toBe(false);

      // Create 1-level reply
      const replyRes = await jsonReq(`/api/issues/${issue.id}/comments`, "POST", bobCookie, {
        body: "Looking into it now.",
        parentCommentId: root.id,
      });
      expect(replyRes.status).toBe(201);
      const reply = (await replyRes.json()) as IssueComment;
      expect(reply.parentCommentId).toBe(root.id);

      // Reject 2nd-level nested reply with 400
      const deepReply = await jsonReq(`/api/issues/${issue.id}/comments`, "POST", aliceCookie, {
        body: "Nested reply",
        parentCommentId: reply.id,
      });
      expect(deepReply.status).toBe(400);

      // Unresolved thread count is 1
      const issueWithThread = (await (
        await app.request(`/api/issues/${issue.id}`, { headers: { cookie: aliceCookie } })
      ).json()) as Issue;
      expect(issueWithThread.unresolvedThreadCount).toBe(1);

      // Activity endpoint contains ONLY system triage events (no comments)
      const activityRes = await app.request(`/api/issues/${issue.id}/activity`, { headers: { cookie: aliceCookie } });
      expect(activityRes.status).toBe(200);
      const activityEvents = (await activityRes.json()) as IssueEvent[];
      expect(activityEvents).toEqual([]);

      // Resolve thread
      const resolveRes = await jsonReq(`/api/issues/${issue.id}/comments/${root.id}/resolve`, "POST", bobCookie, {
        resolved: true,
      });
      expect(resolveRes.status).toBe(200);
      const resolved = (await resolveRes.json()) as IssueComment;
      expect(resolved.resolvedAt).toBeDefined();
      expect(resolved.resolvedBy).toBe(bob.id);

      // Unresolved thread count drops to 0
      const issueAfterResolve = (await (
        await app.request(`/api/issues/${issue.id}`, { headers: { cookie: aliceCookie } })
      ).json()) as Issue;
      expect(issueAfterResolve.unresolvedThreadCount).toBe(0);

      // Edit comment (author only)
      const forbiddenEdit = await jsonReq(`/api/issues/${issue.id}/comments/${root.id}`, "PATCH", bobCookie, {
        body: "Not my comment",
      });
      expect(forbiddenEdit.status).toBe(403);

      const editRes = await jsonReq(`/api/issues/${issue.id}/comments/${root.id}`, "PATCH", aliceCookie, {
        body: "Updated: confirmed on Safari 18.",
      });
      expect(editRes.status).toBe(200);
      expect(((await editRes.json()) as IssueComment).body).toBe("Updated: confirmed on Safari 18.");

      // Delete root comment removes both root and reply
      const delRes = await jsonReq(`/api/issues/${issue.id}/comments/${root.id}`, "DELETE", aliceCookie);
      expect(delRes.status).toBe(200);
      const listAfterDel = (await (
        await app.request(`/api/issues/${issue.id}/comments`, { headers: { cookie: aliceCookie } })
      ).json()) as IssueComment[];
      expect(listAfterDel).toEqual([]);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it("filters GET /api/projects/:id/issues by assigneeId, tagId, and unresolved", async () => {
    const owner = await makeUser("owner@filter.test");
    const dev = await makeUser("dev@filter.test");
    const team = await makeTeam(owner.id, "Filter Team");
    await addMember(team.id, dev.id, "member");
    const project = await makeTeamProject(team.id);
    const i1 = await makeIssue(project.id);
    const i2 = await makeIssue(project.id);
    const cookie = await authCookie(owner.id);

    const tag = (await (
      await jsonReq(`/api/projects/${project.id}/tags`, "POST", cookie, { name: "Checkout" })
    ).json()) as ProjectTag;
    await jsonReq(`/api/issues/${i1.id}`, "PATCH", cookie, { assigneeId: dev.id, tagIds: [tag.id] });
    await jsonReq(`/api/issues/${i1.id}/comments`, "POST", cookie, { body: "Needs investigation" });

    // Filter by assigneeId
    const byDev = (await (
      await app.request(`/api/projects/${project.id}/issues?assigneeId=${dev.id}`, { headers: { cookie } })
    ).json()) as Issue[];
    expect(byDev.map((i) => i.id)).toEqual([i1.id]);

    // Filter by unassigned
    const unassigned = (await (
      await app.request(`/api/projects/${project.id}/issues?assigneeId=unassigned`, { headers: { cookie } })
    ).json()) as Issue[];
    expect(unassigned.map((i) => i.id)).toEqual([i2.id]);

    // Filter by tagId
    const byTag = (await (
      await app.request(`/api/projects/${project.id}/issues?tagId=${tag.id}`, { headers: { cookie } })
    ).json()) as Issue[];
    expect(byTag.map((i) => i.id)).toEqual([i1.id]);

    // Filter by unresolved=true
    const byUnresolved = (await (
      await app.request(`/api/projects/${project.id}/issues?unresolved=true`, { headers: { cookie } })
    ).json()) as Issue[];
    expect(byUnresolved.map((i) => i.id)).toEqual([i1.id]);
  });

  it("supports public comments, enforces reply visibility inheritance, and emails subscribed reporters", async () => {
    const owner = await makeUser("owner@public.test");
    const project = await makeProject(owner.id);
    const cookie = await authCookie(owner.id, "owner@public.test");
    const issueId = crypto.randomUUID();
    await getStore().issues.create({
      id: issueId,
      projectId: project.id,
      kind: "bug",
      importance: null,
      text: "Checkout button freezes",
      screenshotKey: null,
      cropKey: null,
      videoKey: null,
      videoMime: null,
      videoTranscriptStatus: null,
      sessionKey: null,
      audioKey: null,
      audioMime: null,
      audioTranscriptStatus: null,
      region: null,
      metadata: {
        ...REPORT_METADATA,
        identity: { name: "Pat Reporter", email: "pat@reporter.test" },
      },
    });
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg_rep" });

    try {
      // Internal comment defaults to "internal" and does NOT email the reporter.
      const internalRes = await jsonReq(`/api/issues/${issueId}/comments`, "POST", cookie, {
        body: "Internal triage note",
      });
      expect(internalRes.status).toBe(201);
      const internalRoot = (await internalRes.json()) as IssueComment;
      expect(internalRoot.visibility).toBe("internal");
      await new Promise((r) => setTimeout(r, 20));
      expect(sendSpy).not.toHaveBeenCalled();

      // Reject public reply attached to an internal root comment.
      const mismatchPub = await jsonReq(`/api/issues/${issueId}/comments`, "POST", cookie, {
        body: "Trying to leak internal thread",
        parentCommentId: internalRoot.id,
        visibility: "public",
      });
      expect(mismatchPub.status).toBe(400);

      // Public comment emails the reporter with a signed unsubscribe link.
      const publicRes = await jsonReq(`/api/issues/${issueId}/comments`, "POST", cookie, {
        body: "We deployed a fix — could you re-test?",
        visibility: "public",
      });
      expect(publicRes.status).toBe(201);
      const publicRoot = (await publicRes.json()) as IssueComment;
      expect(publicRoot.visibility).toBe("public");

      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1), { timeout: 4000 });
      const [sent] = sendSpy.mock.calls[0]!;
      expect(sent.to).toBe("pat@reporter.test");
      expect(sent.text).toContain("We deployed a fix — could you re-test?");
      expect(sent.html).toContain("/unsubscribe/");
      // There is no page to reply on, so it offers none.
      expect(sent.text).not.toMatch(/view the report|and reply/i);
      expect(sent.html).not.toMatch(/view report|and reply/i);

      // Reply to a public root inherits "public" visibility when omitted.
      sendSpy.mockClear();
      const inheritedReplyRes = await jsonReq(`/api/issues/${issueId}/comments`, "POST", cookie, {
        body: "Also works on Safari now.",
        parentCommentId: publicRoot.id,
      });
      expect(inheritedReplyRes.status).toBe(201);
      const inheritedReply = (await inheritedReplyRes.json()) as IssueComment;
      expect(inheritedReply.visibility).toBe("public");
      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1), { timeout: 4000 });

      // Reject internal reply attached to a public root comment.
      const mismatchInt = await jsonReq(`/api/issues/${issueId}/comments`, "POST", cookie, {
        body: "Internal reply on public thread",
        parentCommentId: publicRoot.id,
        visibility: "internal",
      });
      expect(mismatchInt.status).toBe(400);

      // Unsubscribed reporter is NOT emailed.
      sendSpy.mockClear();
      await getStore().projects.unsubscribeEmail(project.id, "pat@reporter.test");
      const afterUnsubRes = await jsonReq(`/api/issues/${issueId}/comments`, "POST", cookie, {
        body: "Another public update",
        visibility: "public",
      });
      expect(afterUnsubRes.status).toBe(201);
      await new Promise((r) => setTimeout(r, 20));
      expect(sendSpy).not.toHaveBeenCalled();
    } finally {
      sendSpy.mockRestore();
    }
  });

  async function reportFrom(email: string) {
    const owner = await makeUser("sam.owner@public.test");
    const project = await makeProject(owner.id);
    const issue = await makeIssue(project.id, { metadata: { ...REPORT_METADATA, identity: { email } } });
    return { project, issue, cookie: await authCookie(owner.id, "sam.owner@public.test") };
  }

  it("says who a public reply reaches: the reporter unless unsubscribed, and a link only if it shows comments", async () => {
    const { project, issue, cookie } = await reportFrom("Pat@Reporter.test");
    const audience = async () =>
      (await (await jsonReq(`/api/issues/${issue.id}/comments/audience`, "GET", cookie)).json()) as PublicReplyAudience;
    expect(await audience()).toEqual({ reporterEmail: "pat@reporter.test", onShareLink: false });

    const share = `/api/issues/${issue.id}/share`;
    expect((await jsonReq(share, "POST", cookie, {})).status).toBe(201);
    expect((await audience()).onShareLink).toBe(false);
    await jsonReq(share, "PATCH", cookie, { allowGuestComments: true });
    expect((await audience()).onShareLink).toBe(true);
    await jsonReq(share, "DELETE", cookie);
    expect((await audience()).onShareLink).toBe(false);

    await getStore().projects.unsubscribeEmail(project.id, "pat@reporter.test");
    expect((await audience()).reporterEmail).toBeNull();

    const outsider = await makeUser("outsider@public.test");
    const theirs = await authCookie(outsider.id, "outsider@public.test");
    expect((await jsonReq(`/api/issues/${issue.id}/comments/audience`, "GET", theirs)).status).toBe(404);
  });

  it("emails nobody about a reply in a guest's thread", async () => {
    const { issue, cookie } = await reportFrom("pat@reporter.test");
    const guest = await requireModule(getStore(), "collaboration").createComment({
      issueId: issue.id,
      authorId: null,
      guestName: "Dana",
      guestEmail: "dana@client.test",
      parentCommentId: null,
      visibility: "public",
      body: "Still broken",
      mentionedUserIds: [],
    });
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg" });
    try {
      const path = `/api/issues/${issue.id}/comments`;
      const reply = await jsonReq(path, "POST", cookie, { body: "Looking, Dana", parentCommentId: guest.id });
      expect(reply.status).toBe(201);
      expect(((await reply.json()) as IssueComment).visibility).toBe("public");
      await new Promise((r) => setTimeout(r, 30));
      expect(sendSpy).not.toHaveBeenCalled();
      // The same reporter is emailed about a thread that is for them.
      await jsonReq(path, "POST", cookie, { body: "Fixed", visibility: "public" });
      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
      expect(sendSpy.mock.calls[0]![0].to).toBe("pat@reporter.test");
    } finally {
      sendSpy.mockRestore();
    }
  });

  it("keeps teammates' email handles out of public comments, when posted and when edited", async () => {
    const { issue, cookie } = await reportFrom("pat@reporter.test");
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg" });
    try {
      const path = `/api/issues/${issue.id}/comments`;
      const body = "Ask @sam.owner or @sam.owner@public.test";
      const made = (await (await jsonReq(path, "POST", cookie, { body, visibility: "public" })).json()) as IssueComment;
      expect(made.body).not.toContain("sam.owner");
      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
      expect(sendSpy.mock.calls[0]![0].text).not.toContain("sam.owner");
      const edited = await jsonReq(`${path}/${made.id}`, "PATCH", cookie, { body: "Now @sam.owner" });
      expect(((await edited.json()) as IssueComment).body).not.toContain("sam.owner");
      // Inside the team the handle stays as typed.
      const internal = (await (await jsonReq(path, "POST", cookie, { body })).json()) as IssueComment;
      expect(internal.body).toBe(body);
    } finally {
      sendSpy.mockRestore();
    }
  });
});
