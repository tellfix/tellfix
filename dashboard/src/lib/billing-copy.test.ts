import type { PlanId, Subscription, SubscriptionStatus } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import {
  accessSummary,
  lapsedHeading,
  planDisplayName,
  planPitchCopy,
  subscriptionStatusMessage,
} from "./billing-copy";

const ALL_STATUSES: SubscriptionStatus[] = ["pending", "active", "on_hold", "cancelled", "expired"];
const ALL_PLANS: PlanId[] = ["pro", "business"];

function sub(overrides: Partial<Subscription> = {}): Subscription {
  return {
    plan: "pro",
    period: "annual",
    status: "active",
    ticketsPerPeriod: 1_000,
    ticketsUsed: 0,
    currentPeriodStart: "2026-12-01T00:00:00Z",
    currentPeriodEnd: "2027-01-01T00:00:00Z",
    hasAccess: true,
    ...overrides,
  };
}

describe("planDisplayName", () => {
  it("maps every PlanId to a human-readable display name", () => {
    expect(planDisplayName("pro")).toBe("Pro");
    expect(planDisplayName("business")).toBe("Business");
    for (const id of ALL_PLANS) {
      expect(planDisplayName(id)).not.toBe(id);
    }
  });
});

describe("subscriptionStatusMessage", () => {
  it("returns a plain-language sentence for every SubscriptionStatus", () => {
    for (const status of ALL_STATUSES) {
      const msg = subscriptionStatusMessage(status);
      expect(msg.length).toBeGreaterThan(10);
      expect(msg.endsWith(".")).toBe(true);
      expect(msg).not.toContain("_");
    }
    expect(subscriptionStatusMessage("on_hold")).not.toContain("on_hold");
    expect(subscriptionStatusMessage("on_hold")).toContain("last payment did not go through");
    expect(subscriptionStatusMessage("on_hold")).toContain("Update your payment method");
    expect(subscriptionStatusMessage("active")).toBe("Your subscription is active.");
    for (const lapsed of ["on_hold", "cancelled", "expired"] as const) {
      const msg = subscriptionStatusMessage(lapsed);
      expect(msg).toContain("your projects and history are untouched");
      expect(msg).not.toContain("continue using");
    }
  });
});

describe("lapsedHeading", () => {
  it("returns plain-language headings without raw status values", () => {
    expect(lapsedHeading("on_hold")).toBe("Your payment didn't go through");
    for (const status of ALL_STATUSES) {
      const heading = lapsedHeading(status);
      expect(heading.length).toBeGreaterThan(0);
      expect(heading).not.toContain("_");
    }
  });
});

describe("accessSummary", () => {
  it("describes exempt accounts with complimentary access instead of internal jargon", () => {
    const summary = accessSummary({ exempt: true, subscription: null });
    expect(summary.heading).toBe("Complimentary access");
    expect(summary.heading.toLowerCase()).not.toContain("comped");
    expect(summary.description).toBe("No subscription needed on this account.");
  });

  it("formats active paid plans with human display names", () => {
    expect(accessSummary({ exempt: false, subscription: sub({ plan: "pro" }) })).toEqual({
      heading: "You're on Pro",
      description: "Your subscription is active.",
    });
    expect(accessSummary({ exempt: false, subscription: sub({ plan: "business" }) })).toEqual({
      heading: "You're on Business",
      description: "Your subscription is active.",
    });
  });
});

describe("planPitchCopy", () => {
  it("uses single-plan copy when one plan is offered", () => {
    const copy = planPitchCopy(1);
    expect(copy).toBe("Unlimited projects, seats and pageviews included.");
    expect(copy).not.toContain("both plans");
  });

  it("uses multi-plan copy when multiple plans are offered", () => {
    const copy = planPitchCopy(2);
    expect(copy).toContain("on all plans");
    expect(copy).not.toContain("both plans");
  });
});
