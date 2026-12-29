import type { SavedView } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { app } from "../src/app.ts";
import { MAX_SAVED_VIEWS_PER_SCOPE } from "../src/routes/saved-views.ts";
import { addMember, authCookie, makeTeam, makeTeamProject, makeUser } from "./helpers.ts";

function jsonReq(path: string, method: string, cookie: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { cookie, ...(body !== undefined && { "content-type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

describe("saved report views", () => {
  it("creates, lists, updates, pins, and deletes personal and team views with full filter payloads", async () => {
    const owner = await makeUser("owner@acme.test");
    const member = await makeUser("member@acme.test");
    const outsider = await makeUser("outsider@other.test");
    const team = await makeTeam(owner.id, "Acme");
    await addMember(team.id, member.id, "member");
    const project = await makeTeamProject(team.id);

    const ownerCookie = await authCookie(owner.id);
    const memberCookie = await authCookie(member.id);
    const outsiderCookie = await authCookie(outsider.id);

    // Owner creates a pinned Team view with all filter fields
    const teamRes = await jsonReq(`/api/projects/${project.id}/views`, "POST", ownerCookie, {
      name: "Critical crashes",
      visibility: "team",
      pinned: true,
      filters: {
        tab: "inbox",
        filter: "crash",
        priorities: ["urgent", "high"],
        sort: "priority",
        q: "apple pay",
        assignee: "unassigned",
        tag: "tag_checkout",
        unresolved: true,
      },
    });
    expect(teamRes.status).toBe(201);
    const teamView = (await teamRes.json()) as SavedView;
    expect(teamView.name).toBe("Critical crashes");
    expect(teamView.visibility).toBe("team");
    expect(teamView.pinned).toBe(true);
    expect(teamView.canEdit).toBe(true);
    expect(teamView.filters).toEqual({
      tab: "inbox",
      filter: "crash",
      priorities: ["urgent", "high"],
      sort: "priority",
      q: "apple pay",
      assignee: "unassigned",
      tag: "tag_checkout",
      unresolved: true,
    });

    // Owner creates a Personal view
    const personalRes = await jsonReq(`/api/projects/${project.id}/views`, "POST", ownerCookie, {
      name: "My private queue",
      visibility: "personal",
      pinned: false,
      filters: { tab: "open", assignee: owner.id, unresolved: true },
    });
    expect(personalRes.status).toBe(201);
    const personalView = (await personalRes.json()) as SavedView;
    expect(personalView.visibility).toBe("personal");
    expect(personalView.pinned).toBe(false);

    // Second member sees the Team view (canEdit=false) but NOT the owner's Personal view
    const memberListRes = await app.request(`/api/projects/${project.id}/views`, {
      headers: { cookie: memberCookie },
    });
    expect(memberListRes.status).toBe(200);
    const memberViews = (await memberListRes.json()) as SavedView[];
    expect(memberViews.map((v) => v.id)).toEqual([teamView.id]);
    expect(memberViews[0]?.canEdit).toBe(false);

    // Outsider gets 404
    const outsiderRes = await app.request(`/api/projects/${project.id}/views`, {
      headers: { cookie: outsiderCookie },
    });
    expect(outsiderRes.status).toBe(404);

    // Non-admin member cannot edit or delete the owner's Team view (403)
    const forbiddenPatch = await jsonReq(`/api/projects/${project.id}/views/${teamView.id}`, "PATCH", memberCookie, {
      name: "Hijacked",
    });
    expect(forbiddenPatch.status).toBe(403);
    const forbiddenDel = await jsonReq(`/api/projects/${project.id}/views/${teamView.id}`, "DELETE", memberCookie);
    expect(forbiddenDel.status).toBe(403);

    // Non-admin member gets 404 trying to edit/delete another user's Personal view
    const hiddenPatch = await jsonReq(`/api/projects/${project.id}/views/${personalView.id}`, "PATCH", memberCookie, {
      name: "Nope",
    });
    expect(hiddenPatch.status).toBe(404);

    // Member can create, edit, and delete their own Team view; team admin/owner can also edit it
    const memberTeamRes = await jsonReq(`/api/projects/${project.id}/views`, "POST", memberCookie, {
      name: "Needs QA review",
      visibility: "team",
      pinned: true,
      filters: { tab: "open", filter: "errors" },
    });
    expect(memberTeamRes.status).toBe(201);
    const memberTeamView = (await memberTeamRes.json()) as SavedView;
    expect(memberTeamView.canEdit).toBe(true);

    // Owner (team admin/owner) can update and delete member's Team view
    const ownerUpdateRes = await jsonReq(
      `/api/projects/${project.id}/views/${memberTeamView.id}`,
      "PATCH",
      ownerCookie,
      { name: "QA triage queue", pinned: false, filters: { tab: "open", filter: "replay" } },
    );
    expect(ownerUpdateRes.status).toBe(200);
    const updatedMemberView = (await ownerUpdateRes.json()) as SavedView;
    expect(updatedMemberView.name).toBe("QA triage queue");
    expect(updatedMemberView.pinned).toBe(false);
    expect(updatedMemberView.filters).toEqual({ tab: "open", filter: "replay" });

    const ownerDelRes = await jsonReq(`/api/projects/${project.id}/views/${memberTeamView.id}`, "DELETE", ownerCookie);
    expect(ownerDelRes.status).toBe(200);
  });

  it("supports All-projects scope for both Personal and Team views with team isolation", async () => {
    const owner = await makeUser("owner@alpha.test");
    const teammate = await makeUser("teammate@alpha.test");
    const outsider = await makeUser("outsider@beta.test");
    const alpha = await makeTeam(owner.id, "Alpha");
    await addMember(alpha.id, teammate.id, "member");
    await makeTeam(outsider.id, "Beta");

    const ownerCookie = await authCookie(owner.id);
    const teammateCookie = await authCookie(teammate.id);
    const outsiderCookie = await authCookie(outsider.id);

    const teamAllRes = await jsonReq("/api/projects/all/views", "POST", ownerCookie, {
      name: "Agency urgent",
      visibility: "team",
      pinned: true,
      teamId: alpha.id,
      filters: { tab: "inbox", priorities: ["urgent"], hide: ["p_hidden"] },
    });
    expect(teamAllRes.status).toBe(201);
    const teamAll = (await teamAllRes.json()) as SavedView;
    expect(teamAll.projectId).toBeNull();
    expect(teamAll.teamId).toBe(alpha.id);

    const personalAllRes = await jsonReq("/api/projects/all/views", "POST", ownerCookie, {
      name: "My all-projects focus",
      visibility: "personal",
      pinned: true,
      filters: { unresolved: true },
    });
    expect(personalAllRes.status).toBe(201);
    const personalAll = (await personalAllRes.json()) as SavedView;
    expect(personalAll.projectId).toBeNull();
    expect(personalAll.teamId).toBeNull();

    // Teammate sees Alpha's team all-projects view, not owner's personal one
    const teammateList = (await (
      await app.request("/api/projects/all/views", { headers: { cookie: teammateCookie } })
    ).json()) as SavedView[];
    expect(teammateList.map((v) => v.id)).toEqual([teamAll.id]);

    // Outsider in Beta sees neither
    const outsiderList = (await (
      await app.request("/api/projects/all/views", { headers: { cookie: outsiderCookie } })
    ).json()) as SavedView[];
    expect(outsiderList).toEqual([]);
  });

  it("validates filter payloads and enforces the 50-view per-scope limit", async () => {
    const owner = await makeUser("limit@acme.test");
    const team = await makeTeam(owner.id, "Limit Team");
    const project = await makeTeamProject(team.id);
    const cookie = await authCookie(owner.id);

    // Rejects invalid filter values
    const badRes = await jsonReq(`/api/projects/${project.id}/views`, "POST", cookie, {
      name: "Bad",
      filters: { tab: "not-a-tab" },
    });
    expect(badRes.status).toBe(400);

    // Rejects empty name
    const emptyName = await jsonReq(`/api/projects/${project.id}/views`, "POST", cookie, {
      name: "   ",
      filters: {},
    });
    expect(emptyName.status).toBe(400);

    // Create 50 views cleanly, 51st is rejected with 400
    for (let i = 0; i < MAX_SAVED_VIEWS_PER_SCOPE; i++) {
      const res = await jsonReq(`/api/projects/${project.id}/views`, "POST", cookie, {
        name: `View ${i + 1}`,
        visibility: "personal",
        pinned: false,
        filters: {},
      });
      expect(res.status).toBe(201);
    }

    const overflow = await jsonReq(`/api/projects/${project.id}/views`, "POST", cookie, {
      name: "View 51",
      visibility: "personal",
      pinned: false,
      filters: {},
    });
    expect(overflow.status).toBe(400);
  });
});
