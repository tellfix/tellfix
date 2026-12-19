import { describe, expect, it, vi } from "vitest";

import type { Deps, ResolvedBilling } from "../deps.ts";
import type { BillingStore, SubscriptionRecord } from "../store/types.ts";
import {
  accountHasAccess,
  billingStateFor,
  periodStartFor,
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
    trialTranscriptionCap: 100,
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
