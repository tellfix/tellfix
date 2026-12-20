import type { TeamRole } from "@tellfix/shared";
import { describe, expect, it, vi } from "vitest";

import type { Deps, ResolvedBilling } from "../deps.ts";
import type { BillingStore, SubscriptionRecord, TrialRecord } from "../store/types.ts";
import {
  accountHasAccess,
  billingStateFor,
  claimTranscriptionSlot,
  mayStartTrial,
  periodStartFor,
  recordBillableReport,
  releaseTranscriptionSlot,
  subtractBillingCycle,
  teamHasAccess,
  teamsWithAccess,
  userCoveredByTeam,
  userHasAccess,
} from "./billing.ts";

function makeSubscription(over: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    id: "sub_row_1",
    userId: "user_1",
    dodoSubscriptionId: "dodo_sub_1",
    dodoCustomerId: "cus_123",
    dodoProductId: "pdt_pro_monthly",
    plan: "pro",
    period: "monthly",
    status: "active",
    currentPeriodEnd: new Date("2027-01-15T00:00:00.000Z"),
    lastEventAt: new Date("2026-12-15T00:00:00.000Z"),
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-15T00:00:00.000Z"),
    ...over,
  };
}

const NOW = new Date("2026-12-20T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

/** A trial of `email`: running (ends in a week) unless `ended`. */
function makeTrial(email: string, opts: { ended?: boolean; used?: number } = {}): TrialRecord {
  return {
    id: `trial_${email}`,
    email: email.toLowerCase(),
    userId: null,
    startedAt: new Date(NOW.getTime() - (opts.ended ? 20 : 7) * DAY),
    endsAt: new Date(NOW.getTime() + (opts.ended ? -6 : 7) * DAY),
    transcriptionsUsed: opts.used ?? 0,
  };
}

function makeBilling(store: Partial<BillingStore>, over: Partial<ResolvedBilling> = {}): ResolvedBilling {
  return {
    store: {
      subscriptionFor: vi.fn().mockResolvedValue(null),
      subscriptionsForUsers: vi.fn().mockResolvedValue([]),
      countUsageForUser: vi.fn().mockResolvedValue(0),
      applySubscriptionEvent: vi.fn().mockResolvedValue("applied"),
      trialsForEmails: vi.fn().mockResolvedValue([]),
      ensureTrial: vi.fn(),
      claimTrialTranscription: vi.fn().mockResolvedValue(false),
      releaseTrialTranscription: vi.fn().mockResolvedValue(undefined),
      countProjectsForUser: vi.fn().mockResolvedValue(0),
      spendCapFor: vi.fn().mockResolvedValue(null),
      setSpendCap: vi.fn().mockResolvedValue(undefined),
      claimUsageAlert: vi.fn().mockResolvedValue(false),
      ...store,
    },
    dodo: {
      apiKey: "test_key",
      environment: "test_mode",
      products: {
        "starter:monthly": "pdt_starter_m",
        "starter:annual": "pdt_starter_a",
        "team:monthly": "pdt_team_m",
        "team:annual": "pdt_team_a",
        "agency:monthly": "pdt_agency_m",
        "agency:annual": "pdt_agency_a",
        "pro:monthly": "pdt_pro_m",
        "pro:annual": "pdt_pro_a",
        "business:monthly": "pdt_biz_m",
        "business:annual": "pdt_biz_a",
      },
    },
    webhookSecret: "whsec_test",
    exemptEmails: [],
    reviewerEmail: null,
    disabled: false,
    trialTranscriptionCap: 100,
    reportUsage: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
}

describe("subtractBillingCycle", () => {
  it("subtracts one calendar month in UTC", () => {
    expect(subtractBillingCycle(new Date("2027-01-15T12:30:00.000Z"), "monthly").toISOString()).toBe(
      "2026-12-15T12:30:00.000Z",
    );
  });

  it("clamps month-end dates when subtracting a month", () => {
    expect(subtractBillingCycle(new Date("2027-03-31T00:00:00.000Z"), "monthly").toISOString()).toBe(
      "2027-02-28T00:00:00.000Z",
    );
    expect(subtractBillingCycle(new Date("2028-03-31T00:00:00.000Z"), "monthly").toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );
  });

  it("subtracts one calendar year in UTC and clamps leap day", () => {
    expect(subtractBillingCycle(new Date("2027-01-15T00:00:00.000Z"), "annual").toISOString()).toBe(
      "2026-01-15T00:00:00.000Z",
    );
    expect(subtractBillingCycle(new Date("2028-02-29T00:00:00.000Z"), "annual").toISOString()).toBe(
      "2027-02-28T00:00:00.000Z",
    );
  });
});

describe("periodStartFor", () => {
  it("derives start from currentPeriodEnd minus one cycle", () => {
    const start = periodStartFor(
      makeSubscription({
        period: "monthly",
        currentPeriodEnd: new Date("2027-01-15T00:00:00.000Z"),
        createdAt: new Date("2026-06-01T00:00:00.000Z"),
      }),
    );
    expect(start.toISOString()).toBe("2026-12-15T00:00:00.000Z");
  });

  it("falls back to createdAt when currentPeriodEnd is null", () => {
    const createdAt = new Date("2026-12-01T10:00:00.000Z");
    const start = periodStartFor(makeSubscription({ currentPeriodEnd: null, createdAt }));
    expect(start).toBe(createdAt);
  });
});

describe("billingStateFor", () => {
  it("returns usage and derived period start for monthly subscribers", async () => {
    const row = makeSubscription();
    const countUsageForUser = vi.fn().mockResolvedValue(1_140);
    const billing = makeBilling({
      subscriptionFor: vi.fn().mockResolvedValue(row),
      countUsageForUser,
    });

    const state = await billingStateFor(billing, "user_1", "dev@tellfix.io");

    expect(countUsageForUser).toHaveBeenCalledWith(
      "user_1",
      new Date("2026-12-15T00:00:00.000Z"),
      new Date("2027-01-15T00:00:00.000Z"),
    );
    expect(state).toEqual({
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "pro",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 1_140,
        projectsUsed: 0,
        projectLimit: null,
        // Founding has no overage.
        overageCentsPerTicket: null,
        spendCapCents: null,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-01-15T00:00:00.000Z",
        hasAccess: true,
      },
    });
  });

  it("uses 12x allowance and annual window for annual subscribers", async () => {
    const row = makeSubscription({
      plan: "pro",
      period: "annual",
      currentPeriodEnd: new Date("2027-12-15T00:00:00.000Z"),
    });
    const countUsageForUser = vi.fn().mockResolvedValue(4_200);
    const billing = makeBilling({
      subscriptionFor: vi.fn().mockResolvedValue(row),
      countUsageForUser,
    });

    const state = await billingStateFor(billing, "user_1", "dev@tellfix.io");

    expect(countUsageForUser).toHaveBeenCalledWith(
      "user_1",
      new Date("2026-12-15T00:00:00.000Z"),
      new Date("2027-12-15T00:00:00.000Z"),
    );
    expect(state.subscription).toMatchObject({
      ticketsPerPeriod: 12_000,
      ticketsUsed: 4_200,
      currentPeriodStart: "2026-12-15T00:00:00.000Z",
    });
  });

  it("reports coveredByTeam when a member without a personal plan belongs to a paid team", async () => {
    const subscriptionsForUsers = vi.fn().mockResolvedValue([makeSubscription({ userId: "owner_1" })]);
    const billing = makeBilling({ subscriptionsForUsers });
    const deps = {
      billing,
      store: {
        teams: {
          listForUser: vi.fn().mockResolvedValue([{ id: "team_1", name: "Acme" }]),
          ownersForTeams: vi
            .fn()
            .mockResolvedValue([{ teamId: "team_1", userId: "owner_1", email: "owner@acme.test" }]),
        },
      },
    } as unknown as Deps;

    const state = await billingStateFor(billing, "member_1", "member@acme.test", deps);
    expect(state).toEqual({
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam: true,
      hasAccess: true,
    });
  });

  it("reports coveredByTeam false when the team owner has no active plan", async () => {
    const billing = makeBilling({
      subscriptionFor: vi.fn().mockResolvedValue(null),
      subscriptionsForUsers: vi.fn().mockResolvedValue([]),
    });
    const deps = {
      billing,
      store: {
        teams: {
          listForUser: vi.fn().mockResolvedValue([{ id: "team_1", name: "Acme" }]),
          ownersForTeams: vi
            .fn()
            .mockResolvedValue([{ teamId: "team_1", userId: "owner_1", email: "owner@acme.test" }]),
        },
      },
    } as unknown as Deps;

    const state = await billingStateFor(billing, "member_1", "member@acme.test", deps);
    expect(state).toEqual({
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });
  });

  it("skips usage counting in lightweight accountHasAccess check", async () => {
    const countUsageForUser = vi.fn().mockResolvedValue(999);
    const billing = makeBilling({
      subscriptionFor: vi.fn().mockResolvedValue(makeSubscription()),
      countUsageForUser,
    });

    expect(await accountHasAccess(billing, "user_1", "dev@tellfix.io")).toBe(true);
    expect(countUsageForUser).not.toHaveBeenCalled();
  });

  it("short-circuits exempt accounts in accountHasAccess and userHasAccess without querying subscriptions", async () => {
    const subscriptionFor = vi.fn().mockResolvedValue(null);
    const billing = makeBilling(
      { subscriptionFor },
      { exemptEmails: ["founder@tellfix.io"], reviewerEmail: "reviewer@tellfix.io" },
    );
    const deps = { billing, store: {} } as unknown as Deps;

    expect(await accountHasAccess(billing, "u1", "FOUNDER@tellfix.io")).toBe(true);
    expect(await userHasAccess(deps, "u2", "Reviewer@tellfix.io")).toBe(true);
    expect(subscriptionFor).not.toHaveBeenCalled();
  });

  it("keeps returning full subscription details in billingStateFor for exempt accounts", async () => {
    const row = makeSubscription({ userId: "founder_1" });
    const subscriptionFor = vi.fn().mockResolvedValue(row);
    const billing = makeBilling({ subscriptionFor }, { exemptEmails: ["founder@tellfix.io"] });

    const state = await billingStateFor(billing, "founder_1", "founder@tellfix.io");
    expect(subscriptionFor).toHaveBeenCalledWith("founder_1");
    expect(state.exempt).toBe(true);
    expect(state.hasAccess).toBe(true);
    expect(state.subscription).not.toBeNull();
  });
});

describe("teamsWithAccess & teamHasAccess", () => {
  it("resolves multiple teams in one ownersForTeams call and one subscriptionsForUsers call, never calling members or subscriptionFor", async () => {
    const members = vi.fn(() => {
      throw new Error("teamHasAccess must not call teams.members");
    });
    const subscriptionFor = vi.fn(() => {
      throw new Error("teamHasAccess must not call billing.subscriptionFor");
    });
    const ownersForTeams = vi.fn().mockResolvedValue([
      { teamId: "t1", userId: "o1", email: "o1@acme.test" },
      { teamId: "t2", userId: "o2", email: "o2@acme.test" },
      { teamId: "t3", userId: "o3", email: "exempt@tellfix.io" },
      { teamId: "t3", userId: "o4", email: "co-owner@acme.test" },
    ]);
    const subscriptionsForUsers = vi
      .fn()
      .mockResolvedValue([
        makeSubscription({ userId: "o1", status: "active" }),
        makeSubscription({ userId: "o2", status: "on_hold" }),
      ]);
    const billing = makeBilling({ subscriptionFor, subscriptionsForUsers }, { exemptEmails: ["exempt@tellfix.io"] });
    const deps = {
      billing,
      store: { teams: { members, ownersForTeams } },
    } as unknown as Deps;

    const granted = await teamsWithAccess(deps, ["t1", "t2", "t3", "t4"]);

    expect(granted).toEqual(new Set(["t1", "t3"]));
    expect(members).not.toHaveBeenCalled();
    expect(subscriptionFor).not.toHaveBeenCalled();
    expect(ownersForTeams).toHaveBeenCalledTimes(1);
    expect(subscriptionsForUsers).toHaveBeenCalledTimes(1);
    // o3 is exempt, so t3 is already granted and o4 does not need a subscription lookup.
    expect(subscriptionsForUsers).toHaveBeenCalledWith(["o1", "o2"]);
    // Trials come in the same batch: one call for every remaining Owner.
    expect(billing.store.trialsForEmails).toHaveBeenCalledTimes(1);
    expect(billing.store.trialsForEmails).toHaveBeenCalledWith(["o1@acme.test", "o2@acme.test"]);
  });

  it("skips subscriptionsForUsers completely when every team has an exempt owner", async () => {
    const subscriptionsForUsers = vi.fn();
    const ownersForTeams = vi.fn().mockResolvedValue([
      { teamId: "t1", userId: "o1", email: "founder@tellfix.io" },
      { teamId: "t2", userId: "o2", email: "reviewer@tellfix.io" },
    ]);
    const billing = makeBilling(
      { subscriptionsForUsers },
      { exemptEmails: ["founder@tellfix.io"], reviewerEmail: "reviewer@tellfix.io" },
    );
    const deps = {
      billing,
      store: { teams: { ownersForTeams } },
    } as unknown as Deps;

    expect(await teamsWithAccess(deps, ["t1", "t2"])).toEqual(new Set(["t1", "t2"]));
    expect(subscriptionsForUsers).not.toHaveBeenCalled();
    expect(billing.store.trialsForEmails).not.toHaveBeenCalled();
  });

  it("regression: teamHasAccess never calls teams.members or subscriptionFor", async () => {
    const members = vi.fn();
    const subscriptionFor = vi.fn();
    const ownersForTeams = vi.fn().mockResolvedValue([
      { teamId: "t1", userId: "o1", email: "o1@acme.test" },
      { teamId: "t1", userId: "o2", email: "o2@acme.test" },
    ]);
    const subscriptionsForUsers = vi.fn().mockResolvedValue([makeSubscription({ userId: "o2", status: "active" })]);
    const billing = makeBilling({ subscriptionFor, subscriptionsForUsers });
    const deps = {
      billing,
      store: { teams: { members, ownersForTeams } },
    } as unknown as Deps;

    expect(await teamHasAccess(deps, "t1")).toBe(true);
    expect(members).not.toHaveBeenCalled();
    expect(subscriptionFor).not.toHaveBeenCalled();
    expect(ownersForTeams).toHaveBeenCalledTimes(1);
    expect(subscriptionsForUsers).toHaveBeenCalledTimes(1);
  });
});

describe("batched team access matches the per-team rule it replaced", () => {
  // One row per member: [teamId, userId, email, role]. Every status, exempt and
  // reviewer owners, co-owners, a paying non-owner, an owner-less team, and an
  // owner of several teams.
  const rows: Array<[string, string, string, TeamRole]> = [
    ["t_active", "o_active", "active@acme.test", "owner"],
    ["t_active", "m_1", "m1@acme.test", "member"],
    ["t_on_hold", "o_on_hold", "on_hold@acme.test", "owner"],
    ["t_cancelled", "o_cancelled", "cancelled@acme.test", "owner"],
    ["t_expired", "o_expired", "expired@acme.test", "owner"],
    ["t_pending", "o_pending", "pending@acme.test", "owner"],
    ["t_none", "o_none", "none@acme.test", "owner"],
    ["t_exempt", "o_exempt", "Founder@Tellfix.io", "owner"],
    ["t_reviewer", "o_reviewer", "reviewer@tellfix.io", "owner"],
    ["t_coowners", "o_expired", "expired@acme.test", "owner"],
    ["t_coowners", "o_active2", "active2@acme.test", "owner"],
    ["t_paying_member", "o_none", "none@acme.test", "owner"],
    ["t_paying_member", "o_active", "active@acme.test", "admin"],
    ["t_exempt_admin", "o_on_hold", "on_hold@acme.test", "owner"],
    ["t_exempt_admin", "o_exempt", "Founder@Tellfix.io", "member"],
    ["t_ownerless", "o_active", "active@acme.test", "member"],
    ["t_same_owner", "o_active", "active@acme.test", "owner"],
    // Trials: running with no subscription, ended, running beside a pending
    // or on_hold checkout (still counts), and beside a plan that was paid for
    // and then cancelled (doesn't).
    ["t_trial", "o_trial", "Trial@acme.test", "owner"],
    ["t_trial_ended", "o_trial_ended", "trial_ended@acme.test", "owner"],
    ["t_trial_pending", "o_trial_pending", "trial_pending@acme.test", "owner"],
    ["t_trial_on_hold", "o_trial_on_hold", "trial_on_hold@acme.test", "owner"],
    ["t_trial_cancelled", "o_trial_cancelled", "trial_cancelled@acme.test", "owner"],
    ["t_trial_member", "o_trial", "Trial@acme.test", "owner"],
    ["t_trial_member", "o_none", "none@acme.test", "member"],
  ];
  const statuses: Record<string, SubscriptionRecord["status"]> = {
    o_active: "active",
    o_active2: "active",
    o_on_hold: "on_hold",
    o_cancelled: "cancelled",
    o_expired: "expired",
    o_pending: "pending",
    o_trial_pending: "pending",
    o_trial_on_hold: "on_hold",
    o_trial_cancelled: "cancelled",
  };
  const trials: Record<string, TrialRecord> = Object.fromEntries(
    [
      makeTrial("trial@acme.test"),
      makeTrial("trial_ended@acme.test", { ended: true }),
      makeTrial("trial_pending@acme.test"),
      makeTrial("trial_on_hold@acme.test"),
      makeTrial("trial_cancelled@acme.test"),
    ].map((t) => [t.email, t]),
  );
  const teamIds = [...new Set(rows.map(([t]) => t)), "t_missing"];
  const expected = new Set([
    "t_active",
    "t_exempt",
    "t_reviewer",
    "t_coowners",
    "t_same_owner",
    "t_trial",
    "t_trial_pending",
    "t_trial_on_hold",
    "t_trial_member",
  ]);

  function makeDeps(over: Partial<ResolvedBilling> = {}): Deps {
    const subscriptionFor = vi.fn(async (userId: string) => {
      const status = statuses[userId];
      return status ? makeSubscription({ userId, status }) : null;
    });
    const subscriptionsForUsers = vi.fn(async (userIds: readonly string[]) =>
      [...new Set(userIds)].flatMap((userId) => {
        const status = statuses[userId];
        return status ? [makeSubscription({ userId, status })] : [];
      }),
    );
    const trialsForEmails = vi.fn(async (emails: readonly string[]) =>
      [...new Set(emails.map((e) => e.toLowerCase()))].flatMap((e) => (trials[e] ? [trials[e]] : [])),
    );
    const billing = makeBilling(
      { subscriptionFor, subscriptionsForUsers, trialsForEmails },
      { exemptEmails: ["founder@tellfix.io"], reviewerEmail: "reviewer@tellfix.io", ...over },
    );
    const teams = {
      members: vi.fn(async (teamId: string) =>
        rows.filter(([t]) => t === teamId).map(([t, userId, email, role]) => ({ teamId: t, userId, email, role })),
      ),
      ownersForTeams: vi.fn(async (ids: readonly string[]) =>
        rows
          .filter(([t, , , role]) => ids.includes(t) && role === "owner")
          .map(([teamId, userId, email]) => ({ teamId, userId, email })),
      ),
      listForUser: vi.fn(async (userId: string) =>
        [...new Set(rows.filter(([, u]) => u === userId).map(([t]) => t))].map((id) => ({ id, name: id })),
      ),
    };
    return { billing, store: { teams } } as unknown as Deps;
  }

  /** teamHasAccess as it was before batching: each Owner, one at a time,
   *  through the single-Account check the paywall uses. */
  async function legacyTeamHasAccess(deps: Deps, teamId: string): Promise<boolean> {
    const { billing, store } = deps;
    if (!billing || billing.disabled || !store.teams) return true;
    const owners = (await store.teams.members(teamId)).filter((m) => m.role === "owner");
    for (const owner of owners) {
      if (await accountHasAccess(billing, owner.userId, owner.email, { now: NOW })) return true;
    }
    return false;
  }

  it("grants the same Teams as the per-owner check, in one batch and one at a time", async () => {
    const deps = makeDeps();
    const legacy = new Set<string>();
    for (const id of teamIds) if (await legacyTeamHasAccess(deps, id)) legacy.add(id);
    expect(legacy).toEqual(expected);

    expect(await teamsWithAccess(deps, teamIds, NOW)).toEqual(expected);
    for (const id of teamIds) expect(await teamHasAccess(deps, id, NOW), id).toBe(expected.has(id));
    // Any subset, in any order, with repeats, answers the same.
    expect(await teamsWithAccess(deps, ["t_none", "t_coowners", "t_none", "t_missing"], NOW)).toEqual(
      new Set(["t_coowners"]),
    );
    // The whole batch, trials included, takes one read of each kind.
    expect(deps.billing?.store.subscriptionsForUsers).toHaveBeenCalled();
    vi.mocked(deps.billing!.store.trialsForEmails).mockClear();
    vi.mocked(deps.store.teams!.ownersForTeams).mockClear();
    await teamsWithAccess(deps, teamIds, NOW);
    expect(deps.store.teams!.ownersForTeams).toHaveBeenCalledTimes(1);
    expect(deps.billing!.store.trialsForEmails).toHaveBeenCalledTimes(1);
  });

  it("covers a user exactly when one of their Teams has access", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    try {
      const deps = makeDeps();
      const users = [...new Set(rows.map(([, u]) => u)), "nobody"];
      for (const userId of users) {
        const ids = rows.filter(([, u]) => u === userId).map(([t]) => t);
        const legacy = (await Promise.all(ids.map((id) => legacyTeamHasAccess(deps, id)))).some(Boolean);
        expect(await userCoveredByTeam(deps, userId), userId).toBe(legacy);
      }
      // A member of a Team whose Owner is on a trial is covered by it.
      expect(await userCoveredByTeam(deps, "o_none")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    const deps = makeDeps();
    // A member of only lapsed Teams is not covered; one paid Team among them is enough.
    expect(await userCoveredByTeam(deps, "o_on_hold")).toBe(false);
    expect(await userCoveredByTeam(deps, "o_expired")).toBe(true);
  });

  it("opens every Team when billing is disabled, and without a teams module", async () => {
    expect(await teamsWithAccess(makeDeps({ disabled: true }), teamIds)).toEqual(new Set(teamIds));
    const noTeams = { ...makeDeps(), store: {} } as unknown as Deps;
    expect(await teamsWithAccess(noTeams, teamIds)).toEqual(new Set(teamIds));
    expect(await userCoveredByTeam(noTeams, "o_active")).toBe(false);
  });
});

describe("recordBillableReport", () => {
  const report = { id: "issue_1", projectId: "proj_1", createdAt: new Date("2026-12-20T00:00:00.000Z") };

  function setup(opts: {
    plan?: SubscriptionRecord["plan"];
    used: number;
    cap?: number | null;
    email?: string;
    claimed?: Set<string>;
  }) {
    const claimed = opts.claimed ?? new Set<string>();
    const billing = makeBilling({
      subscriptionsForUsers: vi.fn().mockResolvedValue([makeSubscription({ plan: opts.plan ?? "starter" })]),
      countUsageForUser: vi.fn().mockResolvedValue(opts.used),
      spendCapFor: vi.fn().mockResolvedValue(opts.cap ?? null),
      claimUsageAlert: vi.fn(async (_u: string, start: Date, t: number) => {
        const key = `${start.toISOString()}:${t}`;
        if (claimed.has(key)) return false;
        claimed.add(key);
        return true;
      }),
    });
    const send = vi.fn().mockResolvedValue({ id: null });
    const deps = {
      billing,
      emailer: { send },
      options: { dashboardOrigin: "https://app.test" },
      store: {
        teams: {
          ownersForTeams: vi
            .fn()
            .mockResolvedValue([{ teamId: "team_1", userId: "user_1", email: opts.email ?? "owner@acme.test" }]),
        },
      },
    } as unknown as Deps;
    return { deps, billing, send, claimed };
  }

  it("sends every billable report to Dodo's meter under the subscriber's customer, by report id", async () => {
    const { deps, billing, send } = setup({ used: 10 });
    await recordBillableReport(deps, "team_1", report);
    expect(billing.reportUsage).toHaveBeenCalledWith(billing.dodo, {
      eventId: "issue_1",
      customerId: "cus_123",
      timestamp: report.createdAt,
      projectId: "proj_1",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("emails once at 80% and once at 100% of the included reports", async () => {
    const claimed = new Set<string>();
    const at80 = setup({ used: 800, claimed });
    await recordBillableReport(at80.deps, "team_1", report);
    expect(at80.send).toHaveBeenCalledTimes(1);
    expect(at80.send.mock.calls[0]?.[0]).toMatchObject({
      to: "owner@acme.test",
      subject: "You've used 80% of the reports your Tellfix plan includes",
    });

    const again = setup({ used: 801, claimed });
    await recordBillableReport(again.deps, "team_1", report);
    expect(again.send).not.toHaveBeenCalled();

    const at100 = setup({ used: 1_000, claimed });
    await recordBillableReport(at100.deps, "team_1", report);
    expect(at100.send).toHaveBeenCalledTimes(1);
    expect(at100.send.mock.calls[0]?.[0].subject).toBe("You've used all the reports your Tellfix plan includes");
    expect(at100.send.mock.calls[0]?.[0].text).toContain("$0.05");
  });

  it("sends one email, not two, when a burst crosses both thresholds at once", async () => {
    const { deps, send, claimed } = setup({ used: 1_200 });
    await recordBillableReport(deps, "team_1", report);
    expect(send).toHaveBeenCalledTimes(1);
    expect(claimed.size).toBe(2);
  });

  it("stops billing past the spend cap but still counts the report", async () => {
    // Starter: 1,000 included, $0.05 each; a $10 cap pays for 200 more.
    const within = setup({ used: 1_200, cap: 1_000 });
    await recordBillableReport(within.deps, "team_1", report);
    expect(within.billing.reportUsage).toHaveBeenCalledTimes(1);

    const past = setup({ used: 1_201, cap: 1_000 });
    await recordBillableReport(past.deps, "team_1", report);
    expect(past.billing.reportUsage).not.toHaveBeenCalled();
  });

  it("uses each plan's own allowance: Team includes 5,000", async () => {
    const { deps, send } = setup({ plan: "team", used: 1_000 });
    await recordBillableReport(deps, "team_1", report);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends no usage event and no usage email for Founding or legacy Business, which have no overage", async () => {
    for (const plan of ["pro", "business"] as const) {
      for (const used of [10, 800, 5_000, 20_000]) {
        const { deps, billing, send } = setup({ plan, used, cap: 0 });
        await recordBillableReport(deps, "team_1", report);
        expect(billing.reportUsage, `${plan} ${used}`).not.toHaveBeenCalled();
        expect(send, `${plan} ${used}`).not.toHaveBeenCalled();
        expect(billing.store.claimUsageAlert).not.toHaveBeenCalled();
      }
    }
  });

  it("reports Founding with no overage price in its billing state", async () => {
    const billing = makeBilling({ subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: "pro" })) });
    const state = await billingStateFor(billing, "user_1", "owner@acme.test");
    expect(state.subscription).toMatchObject({ plan: "pro", overageCentsPerTicket: null, ticketsPerPeriod: 1_000 });
    const starter = makeBilling({ subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: "starter" })) });
    expect((await billingStateFor(starter, "user_1", "owner@acme.test")).subscription?.overageCentsPerTicket).toBe(5);
  });

  it("bills nothing for an exempt owner", async () => {
    const { deps, billing } = setup({ used: 5_000 });
    billing.exemptEmails = ["owner@acme.test"];
    await recordBillableReport(deps, "team_1", report);
    expect(billing.reportUsage).not.toHaveBeenCalled();
  });

  it("never throws when Dodo is down", async () => {
    const { deps, billing } = setup({ used: 10 });
    vi.mocked(billing.reportUsage).mockRejectedValue(new Error("Dodo 500"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordBillableReport(deps, "team_1", report)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("trials", () => {
  it("lets an Account through on a running trial, and not on an ended one", async () => {
    const running = makeBilling({ trialsForEmails: vi.fn().mockResolvedValue([makeTrial("a@acme.test")]) });
    expect(await accountHasAccess(running, "u1", "A@acme.test", { now: NOW })).toBe(true);
    const ended = makeBilling({
      trialsForEmails: vi.fn().mockResolvedValue([makeTrial("a@acme.test", { ended: true })]),
    });
    expect(await accountHasAccess(ended, "u1", "a@acme.test", { now: NOW })).toBe(false);
  });

  it("keeps a running trial beside a pending or on_hold checkout, not beside a cancelled plan", async () => {
    for (const [status, access] of [
      ["pending", true],
      ["on_hold", true],
      ["cancelled", false],
      ["expired", false],
    ] as const) {
      const billing = makeBilling({
        subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ status })),
        trialsForEmails: vi.fn().mockResolvedValue([makeTrial("a@acme.test")]),
      });
      expect(await accountHasAccess(billing, "u1", "a@acme.test", { now: NOW }), status).toBe(access);
      const state = await billingStateFor(billing, "u1", "a@acme.test", undefined, { now: NOW });
      expect(state.hasAccess, status).toBe(access);
      expect(state.trial?.status ?? null, status).toBe(access ? "active" : null);
    }
  });

  it("starts a trial with the server's clock only for an Account that never had one or a subscription", async () => {
    const ensureTrial = vi.fn(async (userId: string, email: string, startedAt: Date, endsAt: Date) => ({
      id: "t",
      email,
      userId,
      startedAt,
      endsAt,
      transcriptionsUsed: 0,
    }));
    const fresh = makeBilling({ ensureTrial });
    expect(await accountHasAccess(fresh, "u1", "New@acme.test", { now: NOW, ensureTrial: true })).toBe(true);
    expect(ensureTrial).toHaveBeenCalledWith("u1", "New@acme.test", NOW, new Date(NOW.getTime() + 14 * DAY));

    // Without ensureTrial, or with a trial or a subscription already, none starts.
    ensureTrial.mockClear();
    expect(await accountHasAccess(fresh, "u1", "new@acme.test", { now: NOW })).toBe(false);
    const hadTrial = makeBilling({
      ensureTrial,
      trialsForEmails: vi.fn().mockResolvedValue([makeTrial("new@acme.test", { ended: true })]),
    });
    expect(await accountHasAccess(hadTrial, "u2", "new@acme.test", { now: NOW, ensureTrial: true })).toBe(false);
    const hadPlan = makeBilling({
      ensureTrial,
      subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ status: "cancelled" })),
    });
    expect(await accountHasAccess(hadPlan, "u1", "new@acme.test", { now: NOW, ensureTrial: true })).toBe(false);
    expect(ensureTrial).not.toHaveBeenCalled();
  });

  it("doesn't start a member's trial from the billing page while they are only in other people's Teams", async () => {
    const ensureTrial = vi.fn();
    const billing = makeBilling({ ensureTrial });
    const listForUser = vi.fn().mockResolvedValue([{ id: "t1", name: "Lapsed", role: "member" }]);
    const deps = {
      billing,
      store: { teams: { listForUser, ownersForTeams: vi.fn().mockResolvedValue([]) } },
    } as unknown as Deps;
    const state = await billingStateFor(billing, "u1", "member@acme.test", deps, { ensureTrial: true, now: NOW });
    expect(state.trial).toBeNull();
    expect(state.hasAccess).toBe(false);
    expect(ensureTrial).not.toHaveBeenCalled();
  });

  it("mayStartTrial: no Teams, or an owned one", () => {
    expect(mayStartTrial([])).toBe(true);
    expect(mayStartTrial([{ role: "owner" }, { role: "member" }])).toBe(true);
    expect(mayStartTrial([{ role: "member" }, { role: "admin" }])).toBe(false);
  });
});

describe("claimTranscriptionSlot", () => {
  function setup(opts: {
    subscriptions?: SubscriptionRecord[];
    trials?: TrialRecord[];
    claim?: boolean;
    email?: string;
  }) {
    const claimTrialTranscription = vi.fn().mockResolvedValue(opts.claim ?? true);
    const billing = makeBilling(
      {
        subscriptionsForUsers: vi.fn().mockResolvedValue(opts.subscriptions ?? []),
        trialsForEmails: vi.fn().mockResolvedValue(opts.trials ?? []),
        claimTrialTranscription,
      },
      { exemptEmails: ["founder@tellfix.io"] },
    );
    const deps = {
      billing,
      store: {
        teams: {
          ownersForTeams: vi
            .fn()
            .mockResolvedValue([{ teamId: "team_1", userId: "user_1", email: opts.email ?? "owner@acme.test" }]),
        },
      },
    } as unknown as Deps;
    return { deps, billing, claimTrialTranscription };
  }

  it("is uncapped for a paid or exempt Team", async () => {
    const paid = setup({ subscriptions: [makeSubscription()], trials: [makeTrial("owner@acme.test")] });
    expect(await claimTranscriptionSlot(paid.deps, "team_1", NOW)).toEqual({ allowed: true, trialEmail: null });
    expect(paid.claimTrialTranscription).not.toHaveBeenCalled();
    const exempt = setup({ email: "founder@tellfix.io" });
    expect((await claimTranscriptionSlot(exempt.deps, "team_1", NOW)).allowed).toBe(true);
  });

  it("takes a slot from a running trial, and refuses once its cap is reached", async () => {
    const open = setup({ trials: [makeTrial("owner@acme.test")] });
    expect(await claimTranscriptionSlot(open.deps, "team_1", NOW)).toEqual({
      allowed: true,
      trialEmail: "owner@acme.test",
    });
    expect(open.claimTrialTranscription).toHaveBeenCalledWith("owner@acme.test", 100);
    await releaseTranscriptionSlot(open.deps, { allowed: true, trialEmail: "owner@acme.test" });
    expect(open.billing.store.releaseTrialTranscription).toHaveBeenCalledWith("owner@acme.test");

    const full = setup({ trials: [makeTrial("owner@acme.test")], claim: false });
    expect((await claimTranscriptionSlot(full.deps, "team_1", NOW)).allowed).toBe(false);
  });

  it("keeps transcribing for former customers and Accounts without a trial, not after a trial ended unpaid", async () => {
    for (const status of ["on_hold", "cancelled", "expired"] as const) {
      const former = setup({ subscriptions: [makeSubscription({ status })] });
      expect((await claimTranscriptionSlot(former.deps, "team_1", NOW)).allowed, status).toBe(true);
    }
    expect((await claimTranscriptionSlot(setup({}).deps, "team_1", NOW)).allowed).toBe(true);
    const ended = setup({ trials: [makeTrial("owner@acme.test", { ended: true })] });
    expect((await claimTranscriptionSlot(ended.deps, "team_1", NOW)).allowed).toBe(false);
  });
});
