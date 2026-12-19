import type { IssueTriagePatch, TeamRole } from "@tellfix/shared";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { Deps, ResolvedBilling } from "../deps.ts";
import { requireSubscription } from "../middleware/requireSubscription.ts";
import { billing as billingRoute } from "../routes/billing.ts";
import { triageRoute } from "../routes/issues.ts";
import { projectsRoute } from "../routes/projects.ts";
import { teamsRoute } from "../routes/teams.ts";
import type {
  BillingStore,
  IssueRecord,
  ProjectRecord,
  Store,
  SubscriptionRecord,
  TeamMemberProfile,
  TeamRecord,
  TeamStore,
} from "../store/types.ts";
import type { AppEnv } from "../types.ts";

interface SeededFixture {
  teams: TeamRecord[];
  memberships: Map<string, TeamMemberProfile[]>;
  projects: ProjectRecord[];
  issues: IssueRecord[];
  subscriptions: Map<string, SubscriptionRecord>;
}

function makeSubscription(userId: string, status: SubscriptionRecord["status"] = "active"): SubscriptionRecord {
  return {
    id: `sub_${userId}`,
    userId,
    dodoSubscriptionId: `dodo_${userId}`,
    dodoCustomerId: `cus_${userId}`,
    dodoProductId: "pdt_pro_m",
    plan: "pro",
    period: "monthly",
    status,
    currentPeriodEnd: new Date("2027-01-15T00:00:00.000Z"),
    lastEventAt: new Date("2026-12-15T00:00:00.000Z"),
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-15T00:00:00.000Z"),
  };
}

function makeIssue(id: string, projectId: string): IssueRecord {
  return {
    id,
    projectId,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    status: "new",
    priority: "none",
    closeReason: null,
    statusChangedAt: null,
    duplicateOf: null,
    embedding: null,
    kind: "bug",
    importance: null,
    featureId: null,
    text: `Bug ${id}`,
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
  };
}

function seedMultiTeamFixture(opts: {
  teamCount: number;
  membersPerTeam: number;
  memberUserId: string;
  memberEmail: string;
  paidTeamIndices?: number[];
  exemptOwnerTeamIndices?: number[];
  issuesInFirstTeam?: number;
}): SeededFixture {
  const paid = new Set(opts.paidTeamIndices ?? Array.from({ length: opts.teamCount }, (_, i) => i));
  const exempt = new Set(opts.exemptOwnerTeamIndices ?? []);
  const teams: TeamRecord[] = [];
  const memberships = new Map<string, TeamMemberProfile[]>();
  const projects: ProjectRecord[] = [];
  const issues: IssueRecord[] = [];
  const subscriptions = new Map<string, SubscriptionRecord>();

  for (let t = 0; t < opts.teamCount; t++) {
    const teamId = `team_${t}`;
    teams.push({ id: teamId, name: `Team ${t}`, createdAt: new Date(1000 + t) });
    const ownerId = `owner_${t}`;
    const ownerEmail = exempt.has(t) ? `exempt_owner_${t}@tellfix.io` : `owner_${t}@acme.test`;
    const list: TeamMemberProfile[] = [
      {
        teamId,
        userId: ownerId,
        role: "owner",
        createdAt: new Date(1000),
        email: ownerEmail,
        name: `Owner ${t}`,
        image: null,
      },
      {
        teamId,
        userId: opts.memberUserId,
        role: "member",
        createdAt: new Date(1001),
        email: opts.memberEmail,
        name: "Invited Member",
        image: null,
      },
    ];
    for (let m = 2; m < opts.membersPerTeam; m++) {
      list.push({
        teamId,
        userId: `member_${t}_${m}`,
        role: "member",
        createdAt: new Date(1000 + m),
        email: `member_${t}_${m}@acme.test`,
        name: `Member ${m}`,
        image: null,
      });
    }
    memberships.set(teamId, list);

    if (paid.has(t) && !exempt.has(t)) {
      subscriptions.set(ownerId, makeSubscription(ownerId, "active"));
    }

    const projectId = `proj_${t}`;
    projects.push({
      id: projectId,
      teamId,
      name: `Project ${t}`,
      key: `pk_${t}` as ProjectRecord["key"],
      allowedOrigins: [],
      allowedApps: [],
      sentryOrg: null,
      aiKey: null,
      createdAt: new Date(2000 + t),
    });

    if (t === 0 && opts.issuesInFirstTeam) {
      for (let i = 0; i < opts.issuesInFirstTeam; i++) {
        issues.push(makeIssue(`issue_${i}`, projectId));
      }
    }
  }

  return { teams, memberships, projects, issues, subscriptions };
}

function buildInstrumentedApp(
  fixture: SeededFixture,
  opts: {
    token: { sub: string; email: string } | null;
    exemptEmails?: string[];
    reviewerEmail?: string | null;
    queryDelayMs?: number;
  },
) {
  const delay = async () => {
    if (opts.queryDelayMs) await new Promise((r) => setTimeout(r, opts.queryDelayMs));
  };

  const counts = {
    listForUser: 0,
    members: 0,
    ownersForTeams: 0,
    membership: 0,
    teamGet: 0,
    subscriptionFor: 0,
    subscriptionsForUsers: 0,
    projectsListForTeams: 0,
    projectsGet: 0,
    issuesGetMany: 0,
  };

  const teamStore: Partial<TeamStore> = {
    listForUser: vi.fn(async (userId: string) => {
      counts.listForUser++;
      await delay();
      const result: Array<TeamRecord & { role: TeamRole }> = [];
      for (const team of fixture.teams) {
        const m = fixture.memberships.get(team.id)?.find((x) => x.userId === userId);
        if (m) result.push({ ...team, role: m.role });
      }
      return result;
    }),
    get: vi.fn(async (teamId: string) => {
      counts.teamGet++;
      await delay();
      return fixture.teams.find((t) => t.id === teamId) ?? null;
    }),
    membership: vi.fn(async (teamId: string, userId: string) => {
      counts.membership++;
      await delay();
      const m = fixture.memberships.get(teamId)?.find((x) => x.userId === userId);
      return m ? { teamId: m.teamId, userId: m.userId, role: m.role, createdAt: m.createdAt } : null;
    }),
    members: vi.fn(async (teamId: string) => {
      counts.members++;
      await delay();
      return fixture.memberships.get(teamId) ?? [];
    }),
    ownersForTeams: vi.fn(async (teamIds: readonly string[]) => {
      counts.ownersForTeams++;
      await delay();
      const unique = [...new Set(teamIds)];
      const owners: Array<{ teamId: string; userId: string; email: string }> = [];
      for (const teamId of unique) {
        for (const m of fixture.memberships.get(teamId) ?? []) {
          if (m.role === "owner") owners.push({ teamId, userId: m.userId, email: m.email });
        }
      }
      return owners;
    }),
  };

  const billingStore: BillingStore = {
    subscriptionFor: vi.fn(async (userId: string) => {
      counts.subscriptionFor++;
      await delay();
      return fixture.subscriptions.get(userId) ?? null;
    }),
    subscriptionsForUsers: vi.fn(async (userIds: readonly string[]) => {
      counts.subscriptionsForUsers++;
      await delay();
      const unique = [...new Set(userIds)];
      const out: SubscriptionRecord[] = [];
      for (const userId of unique) {
        const row = fixture.subscriptions.get(userId);
        if (row) out.push(row);
      }
      return out;
    }),
    countUsageForUser: vi.fn(async () => 0),
    applySubscriptionEvent: vi.fn(async () => "applied" as const),
  };

  const store = {
    teams: teamStore,
    billing: billingStore,
    projects: {
      listForTeams: vi.fn(async (teamIds: string[]) => {
        counts.projectsListForTeams++;
        await delay();
        const set = new Set(teamIds);
        return fixture.projects
          .filter((p) => set.has(p.teamId))
          .map((p) => ({ ...p, issueCount: 0, featureRequestCount: 0 }));
      }),
      get: vi.fn(async (id: string) => {
        counts.projectsGet++;
        await delay();
        return fixture.projects.find((p) => p.id === id) ?? null;
      }),
    },
    issues: {
      get: vi.fn(async (id: string) => fixture.issues.find((i) => i.id === id) ?? null),
      getMany: vi.fn(async (ids: readonly string[]) => {
        counts.issuesGetMany++;
        await delay();
        const set = new Set(ids);
        return fixture.issues.filter((i) => set.has(i.id));
      }),
    },
    triage: {
      apply: vi.fn(async (ids: readonly string[], patch: IssueTriagePatch) => {
        const set = new Set(ids);
        return fixture.issues
          .filter((i) => set.has(i.id))
          .map((i) => ({ ...i, ...(patch.status && { status: patch.status }) }));
      }),
    },
  } as unknown as Store;

  const resolvedBilling: ResolvedBilling = {
    store: billingStore,
    dodo: {
      apiKey: "dodo_key",
      environment: "test_mode",
      products: {
        "pro:monthly": "pdt_pro_m",
        "pro:annual": "pdt_pro_a",
        "business:monthly": "pdt_biz_m",
        "business:annual": "pdt_biz_a",
      },
    },
    webhookSecret: "whsec_test",
    exemptEmails: opts.exemptEmails ?? [],
    reviewerEmail: opts.reviewerEmail ?? null,
    disabled: false,
  };

  const deps = {
    store,
    billing: resolvedBilling,
    storage: { presignGet: vi.fn(async (k: string) => `https://files.test/${k}`) },
    options: { dashboardOrigin: "http://localhost:5173" },
  } as unknown as Deps;

  let currentToken = opts.token;
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("store", store);
    c.set("authUser", { token: currentToken } as never);
    await next();
  });
  app.route("/api/billing", billingRoute);
  app.use("/api/*", requireSubscription);
  app.route("/api/projects", projectsRoute);
  app.route("/api/issues", triageRoute);
  app.route("/api/teams", teamsRoute);

  return {
    app,
    counts,
    resetCounts: () => {
      for (const k of Object.keys(counts) as Array<keyof typeof counts>) counts[k] = 0;
    },
    setToken: (token: { sub: string; email: string } | null) => {
      currentToken = token;
    },
  };
}

describe("batched billing queries & per-request access memoization", () => {
  it("GET /api/projects as an invited member across 5 teams with 20 members each runs 1 listForUser, 1 ownersForTeams, and at most 1 subscriptionsForUsers", async () => {
    const fixture = seedMultiTeamFixture({
      teamCount: 5,
      membersPerTeam: 20,
      memberUserId: "invited_1",
      memberEmail: "invited@acme.test",
      paidTeamIndices: [0, 2, 4],
    });
    const { app, counts } = buildInstrumentedApp(fixture, {
      token: { sub: "invited_1", email: "invited@acme.test" },
    });

    const res = await app.request("/api/projects");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string }>;
    expect(body.map((p) => p.id)).toEqual(["proj_0", "proj_2", "proj_4"]);

    expect(counts.listForUser).toBe(1);
    expect(counts.ownersForTeams).toBe(1);
    expect(counts.subscriptionsForUsers).toBe(1);
    expect(counts.members).toBe(0);
    // Only the user's own personal subscription check in requireSubscription.
    expect(counts.subscriptionFor).toBe(1);
  });

  it("PATCH /api/issues with 50 issues in one team runs at most one team access resolution for the entire request", async () => {
    const fixture = seedMultiTeamFixture({
      teamCount: 3,
      membersPerTeam: 10,
      memberUserId: "invited_1",
      memberEmail: "invited@acme.test",
      paidTeamIndices: [0],
      issuesInFirstTeam: 50,
    });
    const { app, counts } = buildInstrumentedApp(fixture, {
      token: { sub: "invited_1", email: "invited@acme.test" },
    });

    const ids = fixture.issues.map((i) => i.id);
    const res = await app.request("/api/issues", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids, patch: { status: "open" } }),
    });
    expect(res.status).toBe(200);
    const updated = (await res.json()) as Array<{ id: string; status: string }>;
    expect(updated).toHaveLength(50);
    expect(updated.every((i) => i.status === "open")).toBe(true);

    // requireSubscription resolved all teams once; issuesAccess reused the cached teamAccess result.
    expect(counts.ownersForTeams).toBe(1);
    expect(counts.subscriptionsForUsers).toBe(1);
    expect(counts.members).toBe(0);
    expect(counts.membership).toBe(1);
    expect(counts.teamGet).toBe(1);
    expect(counts.projectsGet).toBe(1);
    expect(counts.issuesGetMany).toBe(1);
  });

  it("preserves 401, 402, 403, and 404 responses on bulk PATCH /api/issues and protected routes", async () => {
    const fixture = seedMultiTeamFixture({
      teamCount: 2,
      membersPerTeam: 4,
      memberUserId: "invited_1",
      memberEmail: "invited@acme.test",
      paidTeamIndices: [0], // team_1 is unpaid
      issuesInFirstTeam: 2,
    });
    // Add an issue in unpaid team_1
    fixture.issues.push(makeIssue("issue_unpaid", "proj_1"));

    const { app, setToken } = buildInstrumentedApp(fixture, {
      token: null,
    });

    // 401 unauthenticated
    expect(
      (
        await app.request("/api/issues", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids: ["issue_0"], patch: { status: "open" } }),
        })
      ).status,
    ).toBe(401);

    // 402 when targeting an issue in a team whose owner is unpaid
    setToken({ sub: "invited_1", email: "invited@acme.test" });
    const unpaidRes = await app.request("/api/issues", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: ["issue_0", "issue_unpaid"], patch: { status: "open" } }),
    });
    expect(unpaidRes.status).toBe(402);
    expect(await unpaidRes.json()).toMatchObject({ code: "subscription_required" });

    // 404 when an issue does not exist
    const missingRes = await app.request("/api/issues", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: ["issue_0", "missing_issue"], patch: { status: "open" } }),
    });
    expect(missingRes.status).toBe(404);

    // 403 when member tries an admin-only project rename
    const forbiddenRes = await app.request("/api/projects/proj_0", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed" }),
    });
    expect(forbiddenRes.status).toBe(403);
  });

  it("executes zero subscriptions queries for exempt users across protected /api/* routes", async () => {
    const fixture = seedMultiTeamFixture({
      teamCount: 3,
      membersPerTeam: 5,
      memberUserId: "owner_0",
      memberEmail: "exempt_owner_0@tellfix.io",
      paidTeamIndices: [],
      exemptOwnerTeamIndices: [0, 1, 2],
      issuesInFirstTeam: 5,
    });
    const { app, counts, resetCounts } = buildInstrumentedApp(fixture, {
      token: { sub: "owner_0", email: "exempt_owner_0@tellfix.io" },
      exemptEmails: ["exempt_owner_0@tellfix.io", "exempt_owner_1@tellfix.io"],
      reviewerEmail: "exempt_owner_2@tellfix.io",
    });

    const projectsRes = await app.request("/api/projects");
    expect(projectsRes.status).toBe(200);
    expect(counts.subscriptionFor).toBe(0);
    expect(counts.subscriptionsForUsers).toBe(0);

    resetCounts();
    const teamsRes = await app.request("/api/teams");
    expect(teamsRes.status).toBe(200);
    expect(counts.subscriptionFor).toBe(0);
    expect(counts.subscriptionsForUsers).toBe(0);

    resetCounts();
    const patchRes = await app.request("/api/issues", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: fixture.issues.map((i) => i.id), patch: { status: "open" } }),
    });
    expect(patchRes.status).toBe(200);
    expect(counts.subscriptionFor).toBe(0);
    expect(counts.subscriptionsForUsers).toBe(0);

    // GET /api/billing/subscription still reads the full subscription record even when exempt.
    fixture.subscriptions.set("owner_0", makeSubscription("owner_0", "active"));
    resetCounts();
    const subRes = await app.request("/api/billing/subscription");
    expect(subRes.status).toBe(200);
    const subBody = (await subRes.json()) as { exempt: boolean; subscription: { plan: string } | null };
    expect(subBody.exempt).toBe(true);
    expect(subBody.subscription?.plan).toBe("pro");
    expect(counts.subscriptionFor).toBe(1);
  });

  it("never shares request-scoped cache across separate HTTP requests so revocations take effect immediately", async () => {
    const fixture = seedMultiTeamFixture({
      teamCount: 1,
      membersPerTeam: 3,
      memberUserId: "invited_1",
      memberEmail: "invited@acme.test",
      paidTeamIndices: [0],
    });
    const { app } = buildInstrumentedApp(fixture, {
      token: { sub: "invited_1", email: "invited@acme.test" },
    });

    expect((await app.request("/api/projects")).status).toBe(200);

    // Owner's subscription lapses between requests: next request must immediately return 402.
    fixture.subscriptions.set("owner_0", makeSubscription("owner_0", "cancelled"));
    expect((await app.request("/api/projects")).status).toBe(402);

    // Restore subscription, then revoke membership: next request must immediately return 402.
    fixture.subscriptions.set("owner_0", makeSubscription("owner_0", "active"));
    expect((await app.request("/api/projects")).status).toBe(200);
    fixture.memberships.set(
      "team_0",
      (fixture.memberships.get("team_0") ?? []).filter((m) => m.userId !== "invited_1"),
    );
    expect((await app.request("/api/projects")).status).toBe(402);
  });

  it("benchmark: records before-and-after query counts and latency for multi-team GET /api/projects and bulk PATCH /api/issues", async () => {
    const QUERY_DELAY_MS = 2;
    const fixture = seedMultiTeamFixture({
      teamCount: 5,
      membersPerTeam: 20,
      memberUserId: "invited_1",
      memberEmail: "invited@acme.test",
      paidTeamIndices: [4], // worst case for sequential early-exit: last team is the paid one
      issuesInFirstTeam: 50,
    });
    // Also give team_0 paid access for the bulk PATCH benchmark
    const patchFixture = seedMultiTeamFixture({
      teamCount: 5,
      membersPerTeam: 20,
      memberUserId: "invited_1",
      memberEmail: "invited@acme.test",
      paidTeamIndices: [0, 4],
      issuesInFirstTeam: 50,
    });

    // Simulate legacy sequential baseline for GET /api/projects:
    // requireSubscription: subscriptionFor(user) + listForUser + for each team (members + subscriptionFor(owner))
    // GET /api/projects:   listForUser + for each team (members + subscriptionFor(owner)) + projects.listForTeams
    const delay = () => new Promise((r) => setTimeout(r, QUERY_DELAY_MS));
    let beforeProjectsQueries = 0;
    const beforeProjectsStart = performance.now();
    // requireSubscription
    beforeProjectsQueries++;
    await delay(); // subscriptionFor(user)
    beforeProjectsQueries++;
    await delay(); // listForUser
    for (const team of fixture.teams) {
      beforeProjectsQueries++;
      await delay(); // members(team)
      beforeProjectsQueries++;
      await delay(); // subscriptionFor(owner)
      if (team.id === "team_4") break;
    }
    // GET /api/projects handler
    beforeProjectsQueries++;
    await delay(); // listForUser
    for (const _team of fixture.teams) {
      beforeProjectsQueries++;
      await delay(); // members(team)
      beforeProjectsQueries++;
      await delay(); // subscriptionFor(owner)
    }
    beforeProjectsQueries++;
    await delay(); // projects.listForTeams
    const beforeProjectsMs = performance.now() - beforeProjectsStart;

    // After (batched + memoized) GET /api/projects:
    const projectsBench = buildInstrumentedApp(fixture, {
      token: { sub: "invited_1", email: "invited@acme.test" },
      queryDelayMs: QUERY_DELAY_MS,
    });
    const afterProjectsStart = performance.now();
    const projectsRes = await projectsBench.app.request("/api/projects");
    const afterProjectsMs = performance.now() - afterProjectsStart;
    expect(projectsRes.status).toBe(200);
    const afterProjectsQueries = Object.values(projectsBench.counts).reduce((a, b) => a + b, 0);

    // Simulate legacy sequential baseline for PATCH /api/issues (50 issues in team_0):
    // requireSubscription: subscriptionFor + listForUser + members + subscriptionFor(owner)
    // PATCH /api/issues:   50 * (issues.get + projects.get + membership + team.get + members + subscriptionFor(owner))
    let beforePatchQueries = 0;
    const beforePatchStart = performance.now();
    beforePatchQueries += 4;
    for (let i = 0; i < 4; i++) await delay();
    for (let i = 0; i < 50; i++) {
      beforePatchQueries += 6;
      for (let q = 0; q < 6; q++) await delay();
    }
    const beforePatchMs = performance.now() - beforePatchStart;

    // After (batched + memoized) PATCH /api/issues:
    const patchBench = buildInstrumentedApp(patchFixture, {
      token: { sub: "invited_1", email: "invited@acme.test" },
      queryDelayMs: QUERY_DELAY_MS,
    });
    const afterPatchStart = performance.now();
    const patchRes = await patchBench.app.request("/api/issues", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: patchFixture.issues.map((i) => i.id), patch: { status: "open" } }),
    });
    const afterPatchMs = performance.now() - afterPatchStart;
    expect(patchRes.status).toBe(200);
    const afterPatchQueries = Object.values(patchBench.counts).reduce((a, b) => a + b, 0);

    // Record benchmark summary in test output and assert dramatic reduction in query count & latency.
    console.info(
      JSON.stringify({
        benchmark: "billing-batching-and-request-cache",
        getProjects5Teams: {
          before: { queries: beforeProjectsQueries, ms: Number(beforeProjectsMs.toFixed(2)) },
          after: { queries: afterProjectsQueries, ms: Number(afterProjectsMs.toFixed(2)) },
        },
        patchIssues50Items: {
          before: { queries: beforePatchQueries, ms: Number(beforePatchMs.toFixed(2)) },
          after: { queries: afterPatchQueries, ms: Number(afterPatchMs.toFixed(2)) },
        },
      }),
    );

    expect(afterProjectsQueries).toBe(5); // subscriptionFor + listForUser + ownersForTeams + subscriptionsForUsers + projects.listForTeams
    expect(afterProjectsQueries).toBeLessThan(beforeProjectsQueries / 4);
    expect(afterProjectsMs).toBeLessThan(beforeProjectsMs);

    expect(afterPatchQueries).toBe(8); // subscriptionFor + listForUser + ownersForTeams + subscriptionsForUsers + issues.getMany + projects.get + membership + team.get
    expect(afterPatchQueries).toBeLessThan(beforePatchQueries / 30);
    expect(afterPatchMs).toBeLessThan(beforePatchMs);
  });
});
