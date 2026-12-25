import type {
  BatchInviteResponse,
  CreatedInvite,
  CreatedTeamInviteLink,
  Project,
  ReceivedInvite,
  ReceivedInviteLink,
  Team,
  TeamInvite,
  TeamInviteLink,
  TeamMember,
} from "@tellfix/shared";
import { describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { signInAllowed } from "../src/auth/allowed.ts";
import { hashToken, newToken } from "../src/auth/tokens.ts";
import {
  INVITES_PER_ADDRESS,
  INVITES_PER_TEAM,
  MAX_ACTIVE_INVITE_LINKS,
  MAX_BATCH_INVITES,
  MAX_OPEN_INVITES,
} from "../src/lib/teams.ts";
import { getStore } from "../src/store/index.ts";
import {
  addMember,
  authCookie,
  expireTrial,
  makeIssue,
  makeTeam,
  makeTeamProject,
  makeUser,
  seedTrial,
  teamOf,
} from "./helpers.ts";
import { stored } from "./harness.ts";

/** A signed-in request as `user`. */
async function as(user: { id: string; email: string }, path: string, init: RequestInit = {}) {
  return app.request(path, {
    ...init,
    headers: { cookie: await authCookie(user.id, user.email), "content-type": "application/json", ...init.headers },
  });
}

const json = (body: unknown) => ({ body: JSON.stringify(body) });

/** An owner with a Team and a project in it, plus an admin and a member. */
async function team() {
  const owner = await makeUser();
  const admin = await makeUser();
  const member = await makeUser();
  const teamId = await teamOf(owner.id);
  await addMember(teamId, admin.id, "admin");
  await addMember(teamId, member.id, "member");
  const project = await makeTeamProject(teamId);
  return { owner, admin, member, teamId, project };
}

describe("members reach the Team's projects", () => {
  it("lists the Team's projects with the Team and the caller's role", async () => {
    const { member, teamId, project } = await team();
    const res = await as(member, "/api/projects");
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Project[];
    expect(rows.map((p) => p.id)).toEqual([project.id]);
    expect(rows[0]!.team).toEqual({ id: teamId, name: "Test Team", role: "member" });
  });

  it("lets a member read the project, its reports and their files, and resend them", async () => {
    const { member, project } = await team();
    const issue = await makeIssue(project.id);
    expect((await as(member, `/api/projects/${project.id}`)).status).toBe(200);
    expect((await as(member, `/api/projects/${project.id}/issues`)).status).toBe(200);
    expect((await as(member, `/api/issues/${issue.id}`)).status).toBe(200);
    expect((await as(member, `/api/projects/${project.id}/destinations`)).status).toBe(200);
    // No destination yet: the request is allowed and answers as the owner's would.
    expect((await as(member, `/api/issues/${issue.id}/deliveries`, { method: "POST" })).status).toBe(409);
  });

  it("keeps settings, destinations and deletion to admins", async () => {
    const { admin, member, project } = await team();
    const rename = { method: "PATCH", ...json({ name: "Renamed" }) };
    expect((await as(member, `/api/projects/${project.id}`, rename)).status).toBe(403);
    expect((await as(admin, `/api/projects/${project.id}`, rename)).status).toBe(200);

    const install = { method: "POST", ...json({ projectId: project.id }) };
    expect((await as(member, "/api/integrations/github/install", install)).status).toBe(403);
    expect((await as(admin, "/api/integrations/github/install", install)).status).toBe(200);

    const unset = { method: "DELETE" };
    expect((await as(member, `/api/projects/${project.id}/destinations/github`, unset)).status).toBe(403);
    expect((await as(member, `/api/projects/${project.id}`, unset)).status).toBe(403);
    expect((await as(admin, `/api/projects/${project.id}`, unset)).status).toBe(200);
  });

  it("404s everyone outside the Team, and stops a removed member at once", async () => {
    const { owner, member, teamId, project } = await team();
    const stranger = await makeUser();
    expect((await as(stranger, `/api/projects/${project.id}`)).status).toBe(404);
    expect((await as(stranger, `/api/teams/${teamId}/members`)).status).toBe(404);

    const removed = await as(owner, `/api/teams/${teamId}/members/${member.id}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect((await as(member, `/api/projects/${project.id}`)).status).toBe(404);
    expect((await (await as(member, "/api/projects")).json()) as Project[]).toEqual([]);
  });
});

describe("POST /api/projects and Teams", () => {
  it("makes a first project's Team, named after its owner", async () => {
    const me = await makeUser();
    const res = await app.request("/api/projects", {
      method: "POST",
      headers: { cookie: await authCookie(me.id, me.email), "content-type": "application/json" },
      body: JSON.stringify({ name: "First" }),
    });
    expect(res.status).toBe(201);
    const project = (await res.json()) as Project;
    expect(project.team.role).toBe("owner");
    expect(project.team.name).toBe("Test User's team");

    // The next one goes into the same Team.
    const next = (await (
      await as(me, "/api/projects", { method: "POST", ...json({ name: "Second" }) })
    ).json()) as Project;
    expect(next.team.id).toBe(project.team.id);
  });

  it("creates into a named Team for its admins only", async () => {
    const { admin, member, teamId } = await team();
    const body = { method: "POST", ...json({ name: "Shared", teamId }) };
    expect((await as(member, "/api/projects", body)).status).toBe(403);
    const res = await as(admin, "/api/projects", body);
    expect(res.status).toBe(201);
    expect(((await res.json()) as Project).team.id).toBe(teamId);
  });

  it("never puts a project that names no Team into one the caller only administers", async () => {
    const { admin, teamId } = await team();
    const res = await as(admin, "/api/projects", { method: "POST", ...json({ name: "My own app" }) });
    expect(res.status).toBe(201);
    const { team: own } = (await res.json()) as Project;
    expect(own.id).not.toBe(teamId);
    expect(own.role).toBe("owner");
  });
});

describe("invites", () => {
  it("invites by email, offers the link, and lets the invited address join", async () => {
    const { admin, teamId, project } = await team();
    const res = await as(admin, `/api/teams/${teamId}/invites`, {
      method: "POST",
      ...json({ email: "  New.Person@Example.com ", role: "member" }),
    });
    expect(res.status).toBe(201);
    const { invite, emailed } = (await res.json()) as CreatedInvite;
    // The test deployment only logs email, so the link is to be passed on.
    expect(emailed).toBe(false);
    expect(invite.email).toBe("new.person@example.com");
    expect(invite.url).toMatch(new RegExp(`/invite/${invite.id}$`));

    const listed = (await (await as(admin, `/api/teams/${teamId}/invites`)).json()) as TeamInvite[];
    expect(listed.map((i) => i.id)).toEqual([invite.id]);

    // No plan of their own: the invite routes sit outside the paywall.
    const invitee = await makeUser("new.person@example.com", { subscribed: false });
    const mine = (await (await as(invitee, "/api/invites")).json()) as ReceivedInvite[];
    expect(mine).toMatchObject([{ id: invite.id, teamId, teamName: "Test Team", role: "member" }]);
    expect((await as(invitee, `/api/invites/${invite.id}`)).status).toBe(200);

    const accepted = await as(invitee, `/api/invites/${invite.id}/accept`, { method: "POST" });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ teamId });

    // In, on the Team's plan.
    expect((await as(invitee, `/api/projects/${project.id}`)).status).toBe(200);
    // Used up.
    expect((await as(invitee, `/api/invites/${invite.id}/accept`, { method: "POST" })).status).toBe(404);
    expect((await (await as(admin, `/api/teams/${teamId}/invites`)).json()) as TeamInvite[]).toEqual([]);
  });

  it("is accepted only by the address it was sent to", async () => {
    const { admin, teamId } = await team();
    const { invite } = (await (
      await as(admin, `/api/teams/${teamId}/invites`, { method: "POST", ...json({ email: "sam@example.com" }) })
    ).json()) as CreatedInvite;

    const someoneElse = await makeUser("mallory@example.com");
    const peek = await as(someoneElse, `/api/invites/${invite.id}`);
    expect(peek.status).toBe(403);
    expect(await peek.json()).toMatchObject({ code: "wrong_account", email: "sam@example.com" });
    expect((await as(someoneElse, `/api/invites/${invite.id}/accept`, { method: "POST" })).status).toBe(403);
    expect(await getStore().teams.membership(teamId, someoneElse.id)).toBeNull();
  });

  it("refuses an expired invite, a revoked one and one replaced by a new invite", async () => {
    const { admin, teamId } = await team();
    const invitee = await makeUser("late@example.com");
    const store = getStore();

    const expired = await store.teams.createInvite({
      teamId,
      email: "late@example.com",
      role: "member",
      invitedBy: admin.id,
      expiresAt: new Date(Date.now() - 1000),
    });
    expect((await as(invitee, `/api/invites/${expired.id}/accept`, { method: "POST" })).status).toBe(410);
    expect((await (await as(invitee, "/api/invites")).json()) as ReceivedInvite[]).toEqual([]);

    // Inviting again replaces it: the old link no longer works.
    const fresh = (
      (await (
        await as(admin, `/api/teams/${teamId}/invites`, { method: "POST", ...json({ email: "late@example.com" }) })
      ).json()) as CreatedInvite
    ).invite;
    expect(fresh.id).not.toBe(expired.id);
    expect((await as(invitee, `/api/invites/${expired.id}`)).status).toBe(404);

    expect((await as(admin, `/api/teams/${teamId}/invites/${fresh.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await as(invitee, `/api/invites/${fresh.id}/accept`, { method: "POST" })).status).toBe(404);
  });

  it("keeps inviting to admins, and refuses someone already in", async () => {
    const { member, admin, teamId } = await team();
    const send = (who: typeof admin, email: string, role = "member") =>
      as(who, `/api/teams/${teamId}/invites`, { method: "POST", ...json({ email, role }) });
    expect((await send(member, "x@example.com")).status).toBe(403);
    expect((await send(admin, member.email)).status).toBe(409);
    expect((await send(admin, "not an email")).status).toBe(400);
    expect((await send(admin, "x@example.com", "owner")).status).toBe(400);
    expect((await as(member, `/api/teams/${teamId}/invites`)).status).toBe(403);
  });

  it("caps open invites, not expired ones", async () => {
    const { admin, teamId } = await team();
    const store = getStore();
    const seed = (n: number, expiresAt: Date) =>
      Promise.all(
        Array.from({ length: n }, (_, i) =>
          store.teams.createInvite({
            teamId,
            email: `old-${expiresAt.getTime()}-${i}@example.com`,
            role: "member",
            invitedBy: admin.id,
            expiresAt,
          }),
        ),
      );
    const send = (email: string) => as(admin, `/api/teams/${teamId}/invites`, { method: "POST", ...json({ email }) });

    await seed(MAX_OPEN_INVITES, new Date(Date.now() - 1000));
    expect((await send("new@example.com")).status).toBe(201);

    await seed(MAX_OPEN_INVITES - 1, new Date(Date.now() + 60_000));
    expect((await send("newer@example.com")).status).toBe(409);
    // Re-inviting an open address replaces it, so is never capped.
    expect((await send("new@example.com")).status).toBe(201);
  });
});

describe("members and roles", () => {
  it("lists members with their profiles", async () => {
    const { owner, member, teamId } = await team();
    const res = await as(member, `/api/teams/${teamId}/members`);
    expect(res.status).toBe(200);
    const members = (await res.json()) as TeamMember[];
    expect(members.map((m) => m.role)).toEqual(["owner", "admin", "member"]);
    expect(members[0]).toMatchObject({ userId: owner.id, email: owner.email });
  });

  it("lets Admins manage Members and Admins, and only Owners manage Owners", async () => {
    const { owner, admin, member, teamId } = await team();
    const setRole = (who: typeof owner, userId: string, role: string) =>
      as(who, `/api/teams/${teamId}/members/${userId}`, { method: "PATCH", ...json({ role }) });

    expect((await setRole(member, admin.id, "member")).status).toBe(403);
    expect((await setRole(admin, member.id, "admin")).status).toBe(200);
    expect((await setRole(admin, member.id, "owner")).status).toBe(403);
    expect((await setRole(admin, owner.id, "member")).status).toBe(403);
    expect((await as(admin, `/api/teams/${teamId}/members/${owner.id}`, { method: "DELETE" })).status).toBe(403);

    expect((await setRole(owner, admin.id, "owner")).status).toBe(200);
    expect((await getStore().teams.membership(teamId, admin.id))?.role).toBe("owner");
  });

  it("never leaves a Team without an Owner", async () => {
    const { owner, member, teamId } = await team();
    const demote = await as(owner, `/api/teams/${teamId}/members/${owner.id}`, {
      method: "PATCH",
      ...json({ role: "admin" }),
    });
    expect(demote.status).toBe(409);
    expect((await as(owner, `/api/teams/${teamId}/members/${owner.id}`, { method: "DELETE" })).status).toBe(409);

    // Anyone else may leave.
    expect((await as(member, `/api/teams/${teamId}/members/${member.id}`, { method: "DELETE" })).status).toBe(200);
    expect(await getStore().teams.membership(teamId, member.id)).toBeNull();
  });

  it("lists the caller's Teams and lets admins rename one", async () => {
    const { admin, member, teamId } = await team();
    const teams = (await (await as(member, "/api/teams")).json()) as Team[];
    expect(teams).toMatchObject([{ id: teamId, role: "member", planEnded: false }]);

    const rename = { method: "PATCH", ...json({ name: "  Acme  " }) };
    expect((await as(member, `/api/teams/${teamId}`, rename)).status).toBe(403);
    const res = await as(admin, `/api/teams/${teamId}`, rename);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Team).name).toBe("Acme");
  });

  it("says which of the caller's Teams have no plan any more", async () => {
    const owner = await makeUser("lapsed-owner@example.com", { subscribed: false });
    const guest = await makeUser();
    const lapsed = await teamOf(owner.id);
    await addMember(lapsed, guest.id, "admin");
    const own = await teamOf(guest.id);
    const teams = (await (await as(guest, "/api/teams")).json()) as Team[];
    expect(new Map(teams.map((t) => [t.id, t.planEnded]))).toEqual(
      new Map([
        [lapsed, true],
        [own, false],
      ]),
    );
  });

  it.each(["single", "bulk"])("rejects a %s assignment when the member leaves after validation", async (mode) => {
    const { admin, member, project, teamId } = await team();
    const issue = await makeIssue(project.id);
    const store = getStore();
    const write = store.triage.apply.bind(store.triage);
    const spy = vi.spyOn(store.triage, "apply").mockImplementationOnce(async (...args) => {
      expect(await store.teams.removeMember(teamId, member.id, admin.id)).toBe("done");
      return write(...args);
    });
    try {
      const patch = { assigneeId: member.id, priority: "high" };
      const single = mode === "single";
      const result = await as(admin, single ? `/api/issues/${issue.id}` : "/api/issues", {
        method: "PATCH",
        ...json(single ? patch : { ids: [issue.id], patch }),
      });
      expect(spy).toHaveBeenCalledOnce();
      expect(result.status).toBe(400);
      expect(await result.json()).toMatchObject({ error: "Assignee must be a member of the project's team" });
      expect(await store.issues.get(issue.id)).toMatchObject({ assigneeId: null, priority: "none" });
      expect(await store.triage.listEvents(issue.id)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("clears a removed member's issue assignments in that team without deleting issues", async () => {
    const { admin, member, project, teamId } = await team();
    const otherOwner = await makeUser();
    const otherTeam = await makeTeam(otherOwner.id, "Other Team");
    await addMember(otherTeam.id, member.id, "member");
    const otherProject = await makeTeamProject(otherTeam.id);

    const store = getStore();
    const teamIssue = await makeIssue(project.id);
    const otherIssue = await makeIssue(otherProject.id);
    await store.triage.apply([teamIssue.id, otherIssue.id], { assigneeId: member.id }, admin.id);
    expect((await store.issues.get(teamIssue.id))?.assigneeId).toBe(member.id);
    expect((await store.issues.get(otherIssue.id))?.assigneeId).toBe(member.id);

    expect((await as(admin, `/api/teams/${teamId}/members/${member.id}`, { method: "DELETE" })).status).toBe(200);

    // Issue in removed team still exists, with assigneeId cleared
    const afterTeam = await store.issues.get(teamIssue.id);
    expect(afterTeam).not.toBeNull();
    expect(afterTeam?.assigneeId).toBeNull();
    // Issue in other team keeps its assignment
    const afterOther = await store.issues.get(otherIssue.id);
    expect(afterOther?.assigneeId).toBe(member.id);
  });
});

describe("a Team's plan", () => {
  it("covers its members, and a lapsed Team is closed to them", async () => {
    const owner = await makeUser(undefined, { subscribed: false });
    const member = await makeUser(undefined, { subscribed: false });
    const team = await makeTeam(owner.id);
    await addMember(team.id, member.id);
    const project = await makeTeamProject(team.id);

    expect((await as(member, `/api/projects/${project.id}`)).status).toBe(402);

    // A member's own plan does not open a Team its Owners have not paid for.
    const paying = await makeUser();
    await addMember(team.id, paying.id);
    expect((await as(paying, `/api/projects/${project.id}`)).status).toBe(402);
    expect((await (await as(paying, "/api/projects")).json()) as Project[]).toEqual([]);
  });

  it("lets a member without a plan in when the Team's Owner has one", async () => {
    const { project, teamId } = await team();
    const member = await makeUser(undefined, { subscribed: false });
    await addMember(teamId, member.id);
    expect((await as(member, `/api/projects/${project.id}`)).status).toBe(200);
    // Inheriting the team's paid plan must not burn the member's own personal trial.
    expect(await stored.trial(member.email)).toBeNull();
  });

  it("lets an invited member inherit the Owner's active 14-day trial without starting a personal trial", async () => {
    const owner = await makeUser(undefined, { subscribed: false });
    await seedTrial(owner);
    const member = await makeUser(undefined, { subscribed: false });
    const t = await makeTeam(owner.id);
    await addMember(t.id, member.id);
    const project = await makeTeamProject(t.id);

    expect((await as(member, `/api/projects/${project.id}`)).status).toBe(200);
    expect(await stored.trial(member.email)).toBeNull();

    // Reading /api/billing/subscription as the invited member does not burn their personal trial either.
    const billingRes = await as(member, "/api/billing/subscription");
    expect(billingRes.status).toBe(200);
    expect(await billingRes.json()).toEqual({
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam: true,
      hasAccess: true,
    });
    expect(await stored.trial(member.email)).toBeNull();
  });

  it("doesn't spend a member's trial on a Team whose Owner's plan lapsed", async () => {
    const owner = await makeUser(undefined, { subscribed: false });
    await expireTrial(owner);
    const member = await makeUser(undefined, { subscribed: false });
    const t = await makeTeam(owner.id);
    await addMember(t.id, member.id);
    const project = await makeTeamProject(t.id);

    expect((await as(member, `/api/projects/${project.id}`)).status).toBe(402);
    expect((await as(member, "/api/projects")).status).toBe(402);
    const billing = await as(member, "/api/billing/subscription");
    expect(await billing.json()).toMatchObject({ trial: null, coveredByTeam: false, hasAccess: false });
    expect(await stored.trial(member.email)).toBeNull();
  });

  it("closes a Team to members once its Owner's trial expires", async () => {
    const owner = await makeUser(undefined, { subscribed: false });
    await expireTrial(owner);
    const member = await makeUser(undefined, { subscribed: false });
    const t = await makeTeam(owner.id);
    await addMember(t.id, member.id);
    const project = await makeTeamProject(t.id);

    expect((await as(member, `/api/projects/${project.id}`)).status).toBe(402);
  });
});

describe("signInAllowed (AUTH_ALLOWED_EMAIL_DOMAINS)", () => {
  it("lets everyone in when no domains are listed", async () => {
    expect(await signInAllowed(getStore().auth, getStore().teams, "anyone@anywhere.dev", [])).toBe(true);
  });

  it("lets in the listed domains, the invited, and members, and no one else", async () => {
    const store = getStore();
    const domains = ["acme.com"];
    expect(await signInAllowed(store.auth, store.teams, "Dana@ACME.com", domains)).toBe(true);
    expect(await signInAllowed(store.auth, store.teams, "dana@sub.acme.com", domains)).toBe(false);
    expect(await signInAllowed(store.auth, store.teams, "stranger@gmail.com", domains)).toBe(false);
    expect(await signInAllowed(store.auth, store.teams, null, domains)).toBe(false);

    const owner = await makeUser("owner@acme.com");
    const teamId = await teamOf(owner.id);
    const invite = await store.teams.createInvite({
      teamId,
      email: "contractor@gmail.com",
      role: "member",
      invitedBy: owner.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await signInAllowed(store.auth, store.teams, "contractor@gmail.com", domains)).toBe(true);

    const contractor = await makeUser("contractor@gmail.com");
    await store.teams.acceptInvite(invite.id, contractor.id, new Date());
    expect(await signInAllowed(store.auth, store.teams, "contractor@gmail.com", domains)).toBe(true);

    await store.teams.removeMember(teamId, contractor.id);
    expect(await signInAllowed(store.auth, store.teams, "contractor@gmail.com", domains)).toBe(false);
  });
});

describe("batch email invites", () => {
  it("normalizes, deduplicates, invites valid addresses, and reports skips/errors per address", async () => {
    const { admin, member, teamId } = await team();
    const res = await as(admin, `/api/teams/${teamId}/invites/batch`, {
      method: "POST",
      ...json({
        emails: ["  Alice@Example.com ", "alice@example.com", "bob@example.com", member.email, "not-an-email"],
        role: "member",
      }),
    });
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as BatchInviteResponse;
    expect(results).toHaveLength(4);
    expect(results[0]).toMatchObject({
      email: "alice@example.com",
      status: "invited",
      emailed: false,
      invite: { email: "alice@example.com", role: "member" },
    });
    expect(results[1]).toMatchObject({
      email: "bob@example.com",
      status: "invited",
      emailed: false,
      invite: { email: "bob@example.com", role: "member" },
    });
    expect(results[2]).toEqual({ email: member.email.toLowerCase(), status: "already_member" });
    expect(results[3]).toMatchObject({ email: "not-an-email", status: "invalid" });

    const listed = (await (await as(admin, `/api/teams/${teamId}/invites`)).json()) as TeamInvite[];
    expect(listed.map((i) => i.email).sort()).toEqual(["alice@example.com", "bob@example.com"]);
  });

  it("enforces MAX_OPEN_INVITES mid-batch without failing valid addresses before the cap", async () => {
    const { admin, member, teamId } = await team();
    const store = getStore();
    await Promise.all(
      Array.from({ length: MAX_OPEN_INVITES - 1 }, (_, i) =>
        store.teams.createInvite({
          teamId,
          email: `seed-${i}@example.com`,
          role: "member",
          invitedBy: admin.id,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      ),
    );

    const res = await as(admin, `/api/teams/${teamId}/invites/batch`, {
      method: "POST",
      ...json({
        emails: ["fits@example.com", "seed-0@example.com", "overflow@example.com"],
        role: "admin",
      }),
    });
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as BatchInviteResponse;
    expect(results.map((r) => [r.email, r.status])).toEqual([
      ["fits@example.com", "invited"],
      ["seed-0@example.com", "invited"],
      ["overflow@example.com", "limit_reached"],
    ]);

    // Rejects non-admins and oversized batches.
    expect(
      (
        await as(member, `/api/teams/${teamId}/invites/batch`, {
          method: "POST",
          ...json({ emails: ["x@example.com"] }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await as(admin, `/api/teams/${teamId}/invites/batch`, {
          method: "POST",
          ...json({ emails: Array.from({ length: MAX_BATCH_INVITES + 1 }, (_, i) => `u${i}@example.com`) }),
        })
      ).status,
    ).toBe(400);
  });
});

describe("invite email limits", () => {
  it("stops mailing one address, and one Team, past their limits", async () => {
    const { admin, teamId } = await team();
    const batch = async (emails: string[]) => {
      const res = await as(admin, `/api/teams/${teamId}/invites/batch`, { method: "POST", ...json({ emails }) });
      return ((await res.json()) as BatchInviteResponse).results.map((r) => r.status);
    };
    for (let i = 0; i < INVITES_PER_ADDRESS.max; i++) expect(await batch(["often@example.com"])).toEqual(["invited"]);
    expect(await batch(["often@example.com", "new@example.com"])).toEqual(["limit_reached", "invited"]);
    const single = await as(admin, `/api/teams/${teamId}/invites`, {
      method: "POST",
      ...json({ email: "often@example.com" }),
    });
    expect(single.status).toBe(429);
    expect(Number(single.headers.get("retry-after"))).toBeGreaterThan(0);

    const now = new Date();
    for (let i = 0; i < INVITES_PER_TEAM.max; i++) {
      await getStore().rateLimits.hit(`invite:team:${teamId}`, INVITES_PER_TEAM.windowMs, now);
    }
    expect(await batch(["late@example.com"])).toEqual(["limit_reached"]);
  });

  it("reports one failed address and still invites the rest", async () => {
    const { admin, teamId } = await team();
    const { teams } = getStore();
    const create = teams.createInvite.bind(teams);
    const failing = vi.spyOn(teams, "createInvite").mockImplementation(async (input) => {
      if (input.email === "b@example.com") throw new Error("connection lost");
      return create(input);
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await as(admin, `/api/teams/${teamId}/invites/batch`, {
      method: "POST",
      ...json({ emails: ["a@example.com", "b@example.com", "c@example.com"] }),
    });
    failing.mockRestore();
    logged.mockRestore();
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as BatchInviteResponse;
    expect(results.map((r) => r.status)).toEqual(["invited", "failed", "invited"]);
  });

  it("splits partial team quota mid-batch while preserving input order", async () => {
    const { admin, member, teamId } = await team();
    const now = new Date();
    await getStore().rateLimits.hit(`invite:team:${teamId}`, INVITES_PER_TEAM.windowMs, now, INVITES_PER_TEAM.max - 2);

    const res = await as(admin, `/api/teams/${teamId}/invites/batch`, {
      method: "POST",
      ...json({
        emails: [
          "first@example.com",
          member.email,
          "second@example.com",
          "not-an-email",
          "third@example.com",
          "fourth@example.com",
        ],
      }),
    });
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as BatchInviteResponse;
    expect(results.map((r) => [r.email, r.status])).toEqual([
      ["first@example.com", "invited"],
      [member.email.toLowerCase(), "already_member"],
      ["second@example.com", "invited"],
      ["not-an-email", "invalid"],
      ["third@example.com", "limit_reached"],
      ["fourth@example.com", "limit_reached"],
    ]);
  });

  it("preserves input order under out-of-order concurrent sends and keeps empty strings un-deduplicated", async () => {
    const { admin, member, teamId } = await team();
    const { teams } = getStore();
    const create = teams.createInvite.bind(teams);
    const delays: Record<string, number> = {
      "slow@example.com": 40,
      "medium@example.com": 20,
      "fast@example.com": 0,
    };
    const delayed = vi.spyOn(teams, "createInvite").mockImplementation(async (input) => {
      const ms = delays[input.email] ?? 0;
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
      return create(input);
    });
    const res = await as(admin, `/api/teams/${teamId}/invites/batch`, {
      method: "POST",
      ...json({
        emails: ["", "slow@example.com", "   ", "medium@example.com", member.email, "fast@example.com"],
      }),
    });
    delayed.mockRestore();
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as BatchInviteResponse;
    expect(results.map((r) => [r.email, r.status])).toEqual([
      ["", "invalid"],
      ["slow@example.com", "invited"],
      ["", "invalid"],
      ["medium@example.com", "invited"],
      [member.email.toLowerCase(), "already_member"],
      ["fast@example.com", "invited"],
    ]);
  });

  it("prefetches members and claims team rate limit once instead of per-address membership lookups", async () => {
    const { admin, member, teamId } = await team();
    const store = getStore();
    const authAdapter = store.auth.adapter();
    const getUserByEmail = vi.spyOn(authAdapter, "getUserByEmail" as never);
    const adapterSpy = vi.spyOn(store.auth, "adapter").mockReturnValue(authAdapter);
    const membersSpy = vi.spyOn(store.teams, "members");
    const membershipSpy = vi.spyOn(store.teams, "membership");
    const listInvitesSpy = vi.spyOn(store.teams, "listInvites");
    const hitSpy = vi.spyOn(store.rateLimits, "hit");

    try {
      const res = await as(admin, `/api/teams/${teamId}/invites/batch`, {
        method: "POST",
        ...json({
          emails: [
            member.email,
            "one@example.com",
            "two@example.com",
            "three@example.com",
            "four@example.com",
            "five@example.com",
          ],
        }),
      });
      expect(res.status).toBe(200);
      const { results } = (await res.json()) as BatchInviteResponse;
      expect(results.map((r) => r.status)).toEqual([
        "already_member",
        "invited",
        "invited",
        "invited",
        "invited",
        "invited",
      ]);

      expect(membersSpy).toHaveBeenCalledTimes(1);
      expect(listInvitesSpy).toHaveBeenCalledTimes(1);
      expect(getUserByEmail).not.toHaveBeenCalled();
      // Only the caller's own teamAccess check calls teams.membership.
      expect(membershipSpy).toHaveBeenCalledTimes(1);
      expect(membershipSpy).toHaveBeenCalledWith(teamId, admin.id);

      const teamHits = hitSpy.mock.calls.filter(([key]) => key === `invite:team:${teamId}`);
      expect(teamHits).toHaveLength(1);
      expect(teamHits[0]?.[3]).toBe(5);
    } finally {
      adapterSpy.mockRestore();
      vi.restoreAllMocks();
    }
  });
});

describe("shareable team invite links", () => {
  it("creates hashed links, lets unpaid users join, and enforces maxUses and revocation", async () => {
    const { admin, member, teamId, project } = await team();

    // Non-admins cannot list, create, or revoke links.
    expect((await as(member, `/api/teams/${teamId}/invite-links`)).status).toBe(403);
    expect((await as(member, `/api/teams/${teamId}/invite-links`, { method: "POST", ...json({}) })).status).toBe(403);

    const createdRes = await as(admin, `/api/teams/${teamId}/invite-links`, {
      method: "POST",
      ...json({ expiresInDays: 7, maxUses: 1 }),
    });
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers.get("cache-control")).toBe("no-store");
    const created = (await createdRes.json()) as CreatedTeamInviteLink;
    expect(created.role).toBe("member");
    expect(created.maxUses).toBe(1);
    expect(created.useCount).toBe(0);
    expect(created.token).toMatch(/^tfi_/);
    expect(created.url).toMatch(new RegExp(`/join/${created.token}$`));

    // Only the SHA-256 hash is stored, never the raw token.
    const storedLink = await getStore().teams.findInviteLink(await hashToken(created.token));
    expect(storedLink?.id).toBe(created.id);
    expect(await getStore().teams.findInviteLink(created.token)).toBeNull();

    const listed = (await (await as(admin, `/api/teams/${teamId}/invite-links`)).json()) as TeamInviteLink[];
    expect(listed.map((l) => l.id)).toEqual([created.id]);

    // Existing member previews as alreadyMember and does not consume the use.
    const existingPreview = await as(member, `/api/invites/links/${created.token}`);
    expect(existingPreview.status).toBe(200);
    expect((await existingPreview.json()) as ReceivedInviteLink).toMatchObject({
      teamId,
      teamName: "Test Team",
      role: "member",
      alreadyMember: true,
    });
    const existingAccept = await as(member, `/api/invites/links/${created.token}/accept`, { method: "POST" });
    expect(existingAccept.status).toBe(200);
    expect(await existingAccept.json()).toEqual({ teamId, alreadyMember: true });

    // An unpaid user can preview and accept the link, then access team projects.
    const newcomer = await makeUser("newcomer@example.com", { subscribed: false });
    const preview = await as(newcomer, `/api/invites/links/${created.token}`);
    expect(preview.status).toBe(200);
    expect((await preview.json()) as ReceivedInviteLink).toMatchObject({
      teamId,
      teamName: "Test Team",
      role: "member",
      alreadyMember: false,
    });
    const accepted = await as(newcomer, `/api/invites/links/${created.token}/accept`, { method: "POST" });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ teamId, alreadyMember: false });
    expect((await as(newcomer, `/api/projects/${project.id}`)).status).toBe(200);

    // Exhausted link returns 410 for another user.
    const secondUser = await makeUser("second@example.com", { subscribed: false });
    expect((await as(secondUser, `/api/invites/links/${created.token}`)).status).toBe(410);
    expect((await as(secondUser, `/api/invites/links/${created.token}/accept`, { method: "POST" })).status).toBe(410);

    // Revoking an unlimited link returns 410 on preview and accept.
    const unlimited = (await (
      await as(admin, `/api/teams/${teamId}/invite-links`, {
        method: "POST",
        // Links never grant more than Member, whatever is asked for.
        ...json({ role: "admin", expiresInDays: null, maxUses: null }),
      })
    ).json()) as CreatedTeamInviteLink;
    expect(unlimited.role).toBe("member");
    expect((await as(admin, `/api/teams/${teamId}/invite-links/${unlimited.id}`, { method: "DELETE" })).status).toBe(
      200,
    );
    expect((await as(secondUser, `/api/invites/links/${unlimited.token}`)).status).toBe(410);
    expect((await as(secondUser, `/api/invites/links/${unlimited.token}/accept`, { method: "POST" })).status).toBe(410);

    // Unknown token returns 404.
    expect((await as(secondUser, "/api/invites/links/tfi_unknown")).status).toBe(404);
  });

  it("keeps a removed admin out, even with a link they made", async () => {
    const { owner, admin, teamId } = await team();
    const link = (await (
      await as(admin, `/api/teams/${teamId}/invite-links`, { method: "POST", ...json({ expiresInDays: null }) })
    ).json()) as CreatedTeamInviteLink;
    expect((await as(owner, `/api/teams/${teamId}/members/${admin.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await as(admin, `/api/invites/links/${link.token}/accept`, { method: "POST" })).status).toBe(410);
    expect(await getStore().teams.membership(teamId, admin.id)).toBeNull();
  });

  it("refuses an API token, and more active links than the cap", async () => {
    const { admin, teamId } = await team();
    const token = newToken();
    await getStore().tokens.create({
      userId: admin.id,
      kind: "personal",
      name: "ci",
      tokenHash: await hashToken(token),
      expiresAt: null,
    });
    const path = `/api/teams/${teamId}/invite-links`;
    const byToken = await app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...json({}),
    });
    expect(byToken.status).toBe(403);

    const made: CreatedTeamInviteLink[] = [];
    for (let i = 0; i < MAX_ACTIVE_INVITE_LINKS; i++) {
      made.push((await (await as(admin, path, { method: "POST", ...json({}) })).json()) as CreatedTeamInviteLink);
    }
    expect((await as(admin, path, { method: "POST", ...json({}) })).status).toBe(409);
    await as(admin, `${path}/${made[0]?.id}`, { method: "DELETE" });
    expect((await as(admin, path, { method: "POST", ...json({}) })).status).toBe(201);
  });
});
