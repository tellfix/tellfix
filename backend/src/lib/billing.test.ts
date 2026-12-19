import { describe, expect, it, vi } from "vitest";

import type { Deps, ResolvedBilling } from "../deps.ts";
import type { BillingStore, SubscriptionRecord } from "../store/types.ts";
import {
  accountHasAccess,
  billingStateFor,
  periodStartFor,
  recordBillableReport,
  subtractBillingCycle,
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
      countUsageForUser: vi.fn().mockResolvedValue(0),
      applySubscriptionEvent: vi.fn().mockResolvedValue("applied"),
      trialFor: vi.fn().mockResolvedValue(null),
      ensureTrial: vi.fn(),
      claimTrialTranscription: vi.fn().mockResolvedValue(false),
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
        overageCentsPerTicket: 5,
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
    const subscriptionFor = vi.fn().mockImplementation(async (uid: string) =>
      uid === "owner_1" ? makeSubscription({ userId: "owner_1" }) : null,
    );
    const billing = makeBilling({ subscriptionFor });
    const deps = {
      billing,
      store: {
        teams: {
          listForUser: vi.fn().mockResolvedValue([{ id: "team_1", name: "Acme" }]),
          members: vi.fn().mockResolvedValue([
            { userId: "owner_1", email: "owner@acme.test", role: "owner" },
            { userId: "member_1", email: "member@acme.test", role: "member" },
          ]),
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
    const billing = makeBilling({ subscriptionFor: vi.fn().mockResolvedValue(null) });
    const deps = {
      billing,
      store: {
        teams: {
          listForUser: vi.fn().mockResolvedValue([{ id: "team_1", name: "Acme" }]),
          members: vi.fn().mockResolvedValue([
            { userId: "owner_1", email: "owner@acme.test", role: "owner" },
            { userId: "member_1", email: "member@acme.test", role: "member" },
          ]),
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
});

describe("recordBillableReport", () => {
  const report = { id: "issue_1", projectId: "proj_1", createdAt: new Date("2026-12-20T00:00:00.000Z") };

  function setup(opts: { plan?: SubscriptionRecord["plan"]; used: number; cap?: number | null; email?: string; claimed?: Set<string> }) {
    const claimed = opts.claimed ?? new Set<string>();
    const billing = makeBilling({
      subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: opts.plan ?? "starter" })),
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
          members: vi.fn().mockResolvedValue([
            { userId: "user_1", email: opts.email ?? "owner@acme.test", role: "owner" },
            { userId: "member_1", email: "member@acme.test", role: "member" },
          ]),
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
