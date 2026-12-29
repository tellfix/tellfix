import { describe, expect, it } from "vitest";
import type { Project, Team, TeamInviteLink, TeamRole } from "@tellfix/shared";

import {
  adminTeams,
  assignableRoles,
  canAdmin,
  emptyTeams,
  groupByTeam,
  inviteExpired,
  inviteLinkStatus,
  mayManage,
  newProjectTeam,
  onboardingTeam,
  parseInviteEmails,
} from "./team.ts";

function project(id: string, teamId: string, role: TeamRole): Project {
  return {
    id,
    name: id,
    key: `pk_${id}`,
    allowedOrigins: [],
    allowedApps: [],
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
    team: { id: teamId, name: teamId, role },
    createdAt: "2026-07-01T00:00:00Z",
  };
}

describe("roles", () => {
  it("lets owners and admins administer", () => {
    expect(canAdmin("owner")).toBe(true);
    expect(canAdmin("admin")).toBe(true);
    expect(canAdmin("member")).toBe(false);
  });

  it("keeps owners to owners, as the API does", () => {
    expect(mayManage("owner", "owner", "member")).toBe(true);
    expect(mayManage("admin", "member", "admin")).toBe(true);
    expect(mayManage("admin", "admin")).toBe(true);
    expect(mayManage("admin", "member", "owner")).toBe(false);
    expect(mayManage("admin", "owner")).toBe(false);
    expect(mayManage("member", "member")).toBe(false);
  });

  it("offers only the roles the actor may give", () => {
    expect(assignableRoles("owner", "member")).toEqual(["owner", "admin", "member"]);
    expect(assignableRoles("admin", "member")).toEqual(["admin", "member"]);
    expect(assignableRoles("admin", "owner")).toEqual([]);
    expect(assignableRoles("member", "member")).toEqual([]);
  });
});

describe("inviteExpired", () => {
  it("is true from the expiry on", () => {
    const now = Date.parse("2026-10-13T12:00:00Z");
    expect(inviteExpired("2026-10-13T12:00:01Z", now)).toBe(false);
    expect(inviteExpired("2026-10-13T12:00:00Z", now)).toBe(true);
  });
});

describe("groupByTeam", () => {
  it("groups in the order Teams first appear", () => {
    const groups = groupByTeam([
      project("a", "t1", "owner"),
      project("b", "t2", "member"),
      project("c", "t1", "owner"),
    ]);
    expect(groups.map((g) => [g.team.id, g.projects.map((p) => p.id)])).toEqual([
      ["t1", ["a", "c"]],
      ["t2", ["b"]],
    ]);
  });
});

describe("emptyTeams", () => {
  it("keeps the Teams without projects, leaving out one whose plan has ended", () => {
    const team = (id: string, planEnded?: boolean): Team => ({
      id,
      name: id,
      role: "admin",
      createdAt: "2026-07-01T00:00:00Z",
      planEnded,
    });
    const teams = [team("t1"), team("t2", false), team("t3", true)];
    expect(emptyTeams([project("a", "t1", "owner")], teams).map((t) => t.id)).toEqual(["t2"]);
  });
});

describe("adminTeams", () => {
  it("returns deduplicated owner and admin teams including empty teams", () => {
    const teams: Team[] = [
      { id: "t1", name: "Core", role: "owner", createdAt: "2026-07-01T00:00:00Z" },
      { id: "t2", name: "Viewer", role: "member", createdAt: "2026-07-01T00:00:00Z" },
      { id: "t3", name: "Empty Admin", role: "admin", createdAt: "2026-07-02T00:00:00Z" },
    ];
    const result = adminTeams([project("a", "t1", "owner"), project("b", "t2", "member")], teams);
    expect(result.map((t) => t.id)).toEqual(["t1", "t3"]);
  });
});

describe("newProjectTeam", () => {
  const mine = project("a", "mine", "owner");
  const theirs = project("b", "theirs", "member");
  const emptyAdmin: Team = { id: "studio", name: "Studio", role: "admin", createdAt: "2026-07-02T00:00:00Z" };

  it("adds to the current Team when the caller administers it", () => {
    expect(newProjectTeam(mine, [theirs, mine])).toBe("mine");
  });

  it("falls back to a Team the caller administers", () => {
    expect(newProjectTeam(theirs, [theirs, mine])).toBe("mine");
  });

  it("falls back to an empty administered Team from teams", () => {
    expect(newProjectTeam(theirs, [theirs], [emptyAdmin])).toBe("studio");
  });

  it("leaves it to the API when the caller administers no Team", () => {
    expect(newProjectTeam(theirs, [theirs])).toBeUndefined();
    expect(newProjectTeam(null, [])).toBeUndefined();
  });
});

describe("onboardingTeam", () => {
  const team = (id: string, role: TeamRole): Team => ({ id, name: id, role, createdAt: "2026-07-01T00:00:00Z" });

  it("picks the first Team the caller administers, even an empty one", () => {
    expect(onboardingTeam([team("theirs", "member"), team("acme", "admin")])?.id).toBe("acme");
  });

  it("leaves it to the API when the caller administers none", () => {
    expect(onboardingTeam([team("theirs", "member")])).toBeUndefined();
    expect(onboardingTeam([])).toBeUndefined();
    expect(onboardingTeam([{ ...team("acme", "admin"), planEnded: true }])).toBeUndefined();
  });
});

describe("parseInviteEmails", () => {
  it("splits on commas, semicolons, and newlines, trims, and deduplicates case-insensitively", () => {
    expect(parseInviteEmails("  Alice@Acme.io, bob@acme.io;\nalice@acme.io\r\n  , carol@acme.io ; ")).toEqual([
      "Alice@Acme.io",
      "bob@acme.io",
      "carol@acme.io",
    ]);
    expect(parseInviteEmails("   , ; \n ")).toEqual([]);
    expect(parseInviteEmails('"Lee, Pat" <pat@acme.io>, Sam <sam@acme.io>')).toEqual([
      '"Lee',
      "pat@acme.io",
      "sam@acme.io",
    ]);
    expect(parseInviteEmails("a@acme.io b@acme.io\tc@acme.io")).toEqual(["a@acme.io", "b@acme.io", "c@acme.io"]);
  });
});

describe("inviteLinkStatus", () => {
  const now = Date.parse("2026-10-13T12:00:00Z");
  const base: TeamInviteLink = {
    id: "l1",
    role: "member",
    expiresAt: "2026-10-20T12:00:00Z",
    maxUses: 5,
    useCount: 1,
    revokedAt: null,
    createdAt: "2026-10-10T12:00:00Z",
  };

  it("distinguishes active, revoked, expired, and exhausted links", () => {
    expect(inviteLinkStatus(base, now)).toBe("active");
    expect(inviteLinkStatus({ ...base, revokedAt: "2026-10-12T00:00:00Z" }, now)).toBe("revoked");
    expect(inviteLinkStatus({ ...base, expiresAt: "2026-10-13T12:00:00Z" }, now)).toBe("expired");
    expect(inviteLinkStatus({ ...base, useCount: 5 }, now)).toBe("exhausted");
    expect(inviteLinkStatus({ ...base, expiresAt: null, maxUses: null }, now)).toBe("active");
  });
});
