import type { PlanId, Subscription, SubscriptionStatus } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import {
  accessSummary,
  lapsedHeading,
  planChangeCharge,
  planChangeEffects,
  planDisplayName,
  planPitchCopy,
  projectNudge,
  subscriptionStatusMessage,
} from "./billing-copy";
import { AGENCY, STARTER, TEAM } from "@tellfix/pricing";

const ALL_STATUSES: SubscriptionStatus[] = ["pending", "active", "on_hold", "cancelled", "expired"];
const ALL_PLANS: PlanId[] = ["starter", "team", "agency", "pro", "business"];

function sub(overrides: Partial<Subscription> = {}): Subscription {
  return {
    plan: "pro",
    period: "annual",
    status: "active",
    ticketsPerPeriod: 1_000,
    ticketsUsed: 0,
    projectsUsed: 1,
    projectLimit: null,
    overageCentsPerTicket: 5,
    spendCapCents: null,
    currentPeriodStart: "2026-12-01T00:00:00Z",
    currentPeriodEnd: "2027-01-01T00:00:00Z",
    hasAccess: true,
    ...overrides,
  };
}

describe("planDisplayName", () => {
  it("maps every PlanId to a human-readable display name", () => {
    expect(planDisplayName("starter")).toBe("Starter");
    expect(planDisplayName("team")).toBe("Team");
    expect(planDisplayName("agency")).toBe("Agency");
    expect(planDisplayName("pro")).toBe("Founding");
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
      heading: "You're on Founding",
      description: "Your subscription is active.",
    });
    expect(accessSummary({ exempt: false, subscription: sub({ plan: "business" }) })).toEqual({
      heading: "You're on Business",
      description: "Your subscription is active.",
    });
  });
});

describe("planPitchCopy", () => {
  it("names what every plan includes and what differs", () => {
    const copy = planPitchCopy();
    expect(copy).toContain("Unlimited seats");
    expect(copy).toContain("MCP");
    expect(copy).not.toContain("Unlimited projects");
  });
});

describe("projectNudge", () => {
  const starter = { plan: "starter" as const, projectsUsed: 3, projectLimit: 3 };

  it("says nothing within the cap or on an unlimited plan", () => {
    expect(projectNudge(starter, null)).toBeNull();
    expect(projectNudge({ plan: "pro", projectsUsed: 40, projectLimit: null }, null)).toBeNull();
  });

  it("nudges past the cap toward the tier that fits, never blocking", () => {
    const nudge = projectNudge({ ...starter, projectsUsed: 5 }, { name: "Team", projectLimit: 15 });
    expect(nudge).toBe(
      "You have 5 projects; Starter includes 3. Everything keeps working and no report is ever blocked. Move to Team for up to 15.",
    );
  });

  it("points past the largest tier to us", () => {
    const nudge = projectNudge({ plan: "agency", projectsUsed: 51, projectLimit: 50 }, null);
    expect(nudge).toContain("Contact us");
  });
});

describe("planChangeEffects", () => {
  it("has nothing to warn about on an upgrade", () => {
    expect(planChangeEffects({ plan: "starter", projectsUsed: 2 }, AGENCY)).toEqual([]);
  });

  it("names each thing a downgrade takes away", () => {
    expect(planChangeEffects({ plan: "agency", projectsUsed: 9 }, STARTER)).toEqual([
      "Projects go from 50 to 3. You have 9.",
      "Reports older than 12 months are hidden.",
      "“Powered by Tellfix” shows on your widget again.",
    ]);
    expect(planChangeEffects({ plan: "agency", projectsUsed: 9 }, TEAM)).toEqual([
      "Projects go from 50 to 15. You have 9.",
      "Your own branding comes off the widget.",
    ]);
  });

  it("says leaving Founding is for good, and that overage starts", () => {
    expect(planChangeEffects({ plan: "pro", projectsUsed: 9 }, TEAM)).toEqual([
      "Founding is no longer sold, so you can't move back to it.",
      "Projects go from unlimited to 15. You have 9.",
      "Reports older than 24 months are hidden.",
      "Reports past your allowance cost $0.04 each, unless you set a spend cap.",
    ]);
  });
});

describe("planChangeCharge", () => {
  it("reads the amount in the currency's own smallest unit", () => {
    expect(planChangeCharge({ amount: 46_850, currency: "USD" })).toContain("$468.50 is due now.");
    expect(planChangeCharge({ amount: 4_685, currency: "JPY" })).toContain("¥4,685 is due now.");
  });

  it("says a downgrade leaves credit, not a refund", () => {
    for (const amount of [0, -47_600]) {
      expect(planChangeCharge({ amount, currency: "USD" })).toMatch(/^Nothing is due now\..*not a refund\.$/);
    }
  });
});
