import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import { EVERYONE_TEAM } from "../lib/access.ts";
import { triageRoute } from "./issues.ts";
import type { IssueEventRecord, IssueRecord, ProjectRecord, Store, TeamMemberProfile } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

function makeIssue(id: string, projectId: string, overrides: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id,
    projectId,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    status: "open",
    priority: "none",
    closeReason: null,
    statusChangedAt: null,
    duplicateOf: null,
    assigneeId: null,
    embedding: null,
    kind: "bug",
    importance: null,
    featureId: null,
    text: `Title for ${id}`,
    screenshotKey: null,
    cropKey: null,
    videoKey: null,
    videoMime: null,
    videoTranscript: null,
    videoTranscriptStatus: null,
    sessionKey: null,
    eventsKey: null,
    crashKey: null,
    crash: null,
    audioKey: null,
    audioMime: null,
    audioTranscript: null,
    audioTranscriptStatus: null,
    attachments: null,
    region: null,
    metadata: {
      url: "https://app.acme.test",
      title: "Acme",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 1,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
    },
    importSource: null,
    importId: null,
    receiptEmailSentAt: null,
    resolutionEmailSentAt: null,
    ...overrides,
  };
}

function makeProject(id: string, teamId: string): ProjectRecord {
  return {
    id,
    teamId,
    name: `Project ${id}`,
    key: `pk_${id}` as ProjectRecord["key"],
    allowedOrigins: [],
    allowedApps: [],
    sentryOrg: null,
    aiKey: null,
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
    createdAt: new Date(2000),
  };
}

function buildActivityApp(opts: {
  members?: TeamMemberProfile[];
  includeTeams?: boolean;
  usersById?: Record<string, { id: string; email: string; name?: string | null; image?: string | null }>;
  issues: IssueRecord[];
  events: IssueEventRecord[];
  onMembers?: () => Promise<void>;
  onGetMany?: () => Promise<void>;
}) {
  const teamId = opts.includeTeams === false ? EVERYONE_TEAM.id : "team_1";
  const project = makeProject("proj_1", teamId);
  const members = opts.members ?? [];
  const issuesById = new Map(opts.issues.map((i) => [i.id, i]));
  const counts = {
    teamsMembers: 0,
    adapterGetUser: 0,
    issuesGetMany: 0,
  };

  const teamsStore =
    opts.includeTeams === false
      ? undefined
      : {
          get: vi.fn(async (id: string) =>
            id === teamId ? { id: teamId, name: "Team 1", createdAt: new Date(1000) } : null,
          ),
          membership: vi.fn(async (tid: string, uid: string) => {
            const m = tid === teamId ? members.find((x) => x.userId === uid) : undefined;
            return m ? { teamId: m.teamId, userId: m.userId, role: m.role, createdAt: m.createdAt } : null;
          }),
          members: vi.fn(async (tid: string) => {
            counts.teamsMembers++;
            await opts.onMembers?.();
            return tid === teamId ? members : [];
          }),
          ownersForTeams: vi.fn(async () =>
            members.filter((m) => m.role === "owner").map((m) => ({ teamId, userId: m.userId, email: m.email })),
          ),
        };

  const getUser = vi.fn(async (id: string) => {
    counts.adapterGetUser++;
    const u = opts.usersById?.[id];
    return u ? { ...u, emailVerified: null } : null;
  });

  const store = {
    ...(teamsStore ? { teams: teamsStore } : {}),
    projects: {
      get: vi.fn(async (id: string) => (id === project.id ? project : null)),
    },
    issues: {
      get: vi.fn(async (id: string) => issuesById.get(id) ?? null),
      getMany: vi.fn(async (ids: readonly string[]) => {
        counts.issuesGetMany++;
        await opts.onGetMany?.();
        return ids.map((id) => issuesById.get(id)).filter((x): x is IssueRecord => !!x);
      }),
    },
    triage: {
      listEvents: vi.fn(async () => opts.events),
    },
    auth: {
      adapter: () => ({ getUser }),
    },
  } as unknown as Store;

  const deps = {
    store,
    billing: null,
    storage: { presignGet: vi.fn(async (k: string) => `https://files.test/${k}`) },
    options: { dashboardOrigin: "http://localhost:5173" },
  } as unknown as Deps;

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("store", store);
    c.set("authUser", { token: { sub: "u_owner", email: "owner@acme.test" } } as never);
    await next();
  });
  app.route("/api/issues", triageRoute);

  return { app, counts, getUser };
}

describe("GET /api/issues/:id/activity", () => {
  it("batches current team members in one teams.members call, zero adapter.getUser calls, and runs getMany in parallel", async () => {
    const members: TeamMemberProfile[] = [
      {
        teamId: "team_1",
        userId: "u_owner",
        role: "owner",
        createdAt: new Date(1),
        email: "owner@acme.test",
        name: "Owner",
        image: null,
      },
      {
        teamId: "team_1",
        userId: "u_alice",
        role: "member",
        createdAt: new Date(2),
        email: "alice@acme.test",
        name: "Alice",
        image: null,
      },
      {
        teamId: "team_1",
        userId: "u_bob",
        role: "member",
        createdAt: new Date(3),
        email: "bob@acme.test",
        name: null,
        image: null,
      },
    ];
    const issues = [
      makeIssue("issue_1", "proj_1"),
      makeIssue("dup_same", "proj_1", { text: "Same-project target" }),
      makeIssue("dup_other", "proj_other", { text: "Cross-project target" }),
    ];
    const events: IssueEventRecord[] = [
      {
        id: "e1",
        issueId: "issue_1",
        actorId: "u_owner",
        kind: "status",
        from: "new",
        to: "open",
        createdAt: new Date(1000),
      },
      {
        id: "e2",
        issueId: "issue_1",
        actorId: "u_alice",
        kind: "assignee",
        from: "u_owner",
        to: "u_bob",
        createdAt: new Date(2000),
      },
      {
        id: "e3",
        issueId: "issue_1",
        actorId: "u_bob",
        kind: "duplicate_of",
        from: null,
        to: "dup_same",
        createdAt: new Date(3000),
      },
      {
        id: "e4",
        issueId: "issue_1",
        actorId: "u_owner",
        kind: "duplicate_of",
        from: null,
        to: "dup_other",
        createdAt: new Date(4000),
      },
    ];

    let inFlight = 0;
    let sawParallelOverlap = false;
    const trackOverlap = async () => {
      inFlight++;
      if (inFlight >= 2) sawParallelOverlap = true;
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
    };

    const { app, counts } = buildActivityApp({
      members,
      issues,
      events,
      onMembers: trackOverlap,
      onGetMany: trackOverlap,
    });

    const res = await app.request("/api/issues/issue_1/activity");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{
      id: string;
      kind: string;
      from: string | null;
      to: string | null;
      targetTitle?: string;
      actor?: { id: string; name?: string };
    }>;

    expect(counts.teamsMembers).toBe(1);
    expect(counts.adapterGetUser).toBe(0);
    expect(counts.issuesGetMany).toBe(1);
    expect(sawParallelOverlap).toBe(true);

    expect(body).toEqual([
      expect.objectContaining({
        id: "e1",
        kind: "status",
        from: "new",
        to: "open",
        actor: { id: "u_owner", name: "Owner" },
      }),
      expect.objectContaining({
        id: "e2",
        kind: "assignee",
        from: "Owner",
        to: "bob@acme.test",
        actor: { id: "u_alice", name: "Alice" },
      }),
      expect.objectContaining({
        id: "e3",
        kind: "duplicate_of",
        to: "dup_same",
        targetTitle: "Same-project target",
        actor: { id: "u_bob", name: "bob@acme.test" },
      }),
      expect.not.objectContaining({ targetTitle: "Cross-project target" }),
    ]);
    expect(body[3]).toMatchObject({
      id: "e4",
      kind: "duplicate_of",
      to: "dup_other",
      actor: { id: "u_owner", name: "Owner" },
    });
  });

  it("resolves former members via adapter.getUser fallback and preserves deleted-user fallbacks", async () => {
    const members: TeamMemberProfile[] = [
      {
        teamId: "team_1",
        userId: "u_owner",
        role: "owner",
        createdAt: new Date(1),
        email: "owner@acme.test",
        name: "Owner",
        image: null,
      },
    ];
    const events: IssueEventRecord[] = [
      {
        id: "e1",
        issueId: "issue_1",
        actorId: "u_former_named",
        kind: "status",
        from: "new",
        to: "open",
        createdAt: new Date(1000),
      },
      {
        id: "e2",
        issueId: "issue_1",
        actorId: "u_former_email",
        kind: "assignee",
        from: "u_deleted",
        to: "u_former_named",
        createdAt: new Date(2000),
      },
      {
        id: "e3",
        issueId: "issue_1",
        actorId: "u_deleted",
        kind: "priority",
        from: "none",
        to: "high",
        createdAt: new Date(3000),
      },
    ];

    const { app, counts } = buildActivityApp({
      members,
      issues: [makeIssue("issue_1", "proj_1")],
      events,
      usersById: {
        u_former_named: { id: "u_former_named", email: "former@acme.test", name: "Former Member" },
        u_former_email: { id: "u_former_email", email: "emailonly@acme.test", name: null },
      },
    });

    const res = await app.request("/api/issues/issue_1/activity");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{
      id: string;
      from: string | null;
      to: string | null;
      actor?: { id: string; name?: string };
    }>;

    expect(counts.teamsMembers).toBe(1);
    expect(counts.adapterGetUser).toBe(3);
    expect(body[0]?.actor).toEqual({ id: "u_former_named", name: "Former Member" });
    expect(body[1]).toMatchObject({
      actor: { id: "u_former_email", name: "emailonly@acme.test" },
      from: "u_deleted",
      to: "Former Member",
    });
    expect(body[2]?.actor).toEqual({ id: "u_deleted" });
  });

  it("resolves users via adapter.getUser when store.teams is absent", async () => {
    const events: IssueEventRecord[] = [
      {
        id: "e1",
        issueId: "issue_1",
        actorId: "u_owner",
        kind: "status",
        from: "new",
        to: "open",
        createdAt: new Date(1000),
      },
      {
        id: "e2",
        issueId: "issue_1",
        actorId: "u_alice",
        kind: "assignee",
        from: "u_owner",
        to: "u_alice",
        createdAt: new Date(2000),
      },
    ];

    const { app, counts } = buildActivityApp({
      includeTeams: false,
      issues: [makeIssue("issue_1", "proj_1")],
      events,
      usersById: {
        u_owner: { id: "u_owner", email: "owner@acme.test", name: "Owner" },
        u_alice: { id: "u_alice", email: "alice@acme.test", name: "Alice" },
      },
    });

    const res = await app.request("/api/issues/issue_1/activity");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{
      id: string;
      from: string | null;
      to: string | null;
      actor?: { id: string; name?: string };
    }>;

    expect(counts.teamsMembers).toBe(0);
    expect(counts.adapterGetUser).toBe(2);
    expect(body[0]?.actor).toEqual({ id: "u_owner", name: "Owner" });
    expect(body[1]).toMatchObject({ from: "Owner", to: "Alice", actor: { id: "u_alice", name: "Alice" } });
  });
});
