import type { TeamRole } from "@tellfix/shared";
import { describe, expect, it, vi } from "vitest";

import type { Deps, ResolvedBilling } from "../deps.ts";
import type { BillingStore, SubscriptionRecord } from "../store/types.ts";
import {
  accountHasAccess,
  billingStateFor,
  periodStartFor,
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

function makeBilling(store: Partial<BillingStore>, over: Partial<ResolvedBilling> = {}): ResolvedBilling {
  return {
    store: {
      subscriptionFor: vi.fn().mockResolvedValue(null),
      subscriptionsForUsers: vi.fn().mockResolvedValue([]),
      countUsageForUser: vi.fn().mockResolvedValue(0),
      applySubscriptionEvent: vi.fn().mockResolvedValue("applied"),
      ...store,
    },
    dodo: {
      apiKey: "test_key",
      environment: "test_mode",
      products: {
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
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "pro",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 1_140,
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
  ];
  const statuses: Record<string, SubscriptionRecord["status"]> = {
    o_active: "active",
    o_active2: "active",
    o_on_hold: "on_hold",
    o_cancelled: "cancelled",
    o_expired: "expired",
    o_pending: "pending",
  };
  const teamIds = [...new Set(rows.map(([t]) => t)), "t_missing"];
  const expected = new Set(["t_active", "t_exempt", "t_reviewer", "t_coowners", "t_same_owner"]);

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
    const billing = makeBilling(
      { subscriptionFor, subscriptionsForUsers },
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

  /** teamHasAccess as it was before batching: each Owner, one at a time. */
  async function legacyTeamHasAccess(deps: Deps, teamId: string): Promise<boolean> {
    const { billing, store } = deps;
    if (!billing || billing.disabled || !store.teams) return true;
    const owners = (await store.teams.members(teamId)).filter((m) => m.role === "owner");
    for (const owner of owners) {
      if (await accountHasAccess(billing, owner.userId, owner.email)) return true;
    }
    return false;
  }

  it("grants the same Teams as the per-owner check, in one batch and one at a time", async () => {
    const deps = makeDeps();
    const legacy = new Set<string>();
    for (const id of teamIds) if (await legacyTeamHasAccess(deps, id)) legacy.add(id);
    expect(legacy).toEqual(expected);

    expect(await teamsWithAccess(deps, teamIds)).toEqual(expected);
    for (const id of teamIds) expect(await teamHasAccess(deps, id)).toBe(expected.has(id));
    // Any subset, in any order, with repeats, answers the same.
    expect(await teamsWithAccess(deps, ["t_none", "t_coowners", "t_none", "t_missing"])).toEqual(
      new Set(["t_coowners"]),
    );
  });

  it("covers a user exactly when one of their Teams has access", async () => {
    const deps = makeDeps();
    const users = [...new Set(rows.map(([, u]) => u)), "nobody"];
    for (const userId of users) {
      const ids = rows.filter(([, u]) => u === userId).map(([t]) => t);
      const legacy = (await Promise.all(ids.map((id) => legacyTeamHasAccess(deps, id)))).some(Boolean);
      expect(await userCoveredByTeam(deps, userId), userId).toBe(legacy);
    }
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
