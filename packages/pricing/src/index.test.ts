import { describe, expect, it } from "vitest";

import {
  AGENCY,
  ALL_PLANS,
  annualMonthsFree,
  annualSavingsLabel,
  billableReportLimit,
  DEFAULT_BILLING_PERIOD,
  displayPriceCents,
  entryPlan,
  FEATURED_PLAN_LABEL,
  formatUsd,
  FOUNDING,
  hasOverage,
  overProjectLimit,
  planFor,
  planHighlights,
  PUBLIC_PLANS,
  reportsLabel,
  reportsPerPeriod,
  STARTER,
  TEAM,
  TIER_IDS,
  TIERS,
  tierForProjects,
} from "./index.ts";

describe("the tiers (issue #422)", () => {
  it("sells Starter $19/$190, Team $49/$490 and Agency $99/$990", () => {
    expect(TIERS.map((p) => [p.id, p.monthlyCents, p.annualCents])).toEqual([
      ["starter", 1_900, 19_000],
      ["team", 4_900, 49_000],
      ["agency", 9_900, 99_000],
    ]);
    expect(TIERS.map((p) => p.id)).toEqual([...TIER_IDS]);
  });

  it("caps projects at 3 / 15 / 50 and includes 1,000 / 5,000 / 15,000 reports", () => {
    expect(TIERS.map((p) => [p.projectLimit, p.reportsPerMonth, p.overageCentsPerReport])).toEqual([
      [3, 1_000, 5],
      [15, 5_000, 4],
      [50, 15_000, 3],
    ]);
  });

  it("keeps history at 12 / 24 / 24 months", () => {
    expect(TIERS.map((p) => p.historyMonths)).toEqual([12, 24, 24]);
  });

  it("gives every tier the same features: seats, integrations, MCP and CLI are never gated", () => {
    for (const plan of ALL_PLANS) {
      expect(plan.features).toEqual(STARTER.features);
      expect(plan.features.join(" ")).toContain("MCP server, CLI & agent install");
      expect(plan.features.join(" ")).toContain("Unlimited seats");
    }
    const synced = STARTER.features.find((f) => f.endsWith("(two-way status sync)"));
    expect(synced).toBeDefined();
    const syncedIndex = synced ? STARTER.features.indexOf(synced) : -1;
    const others = STARTER.features[syncedIndex + 1];
    expect(others).toBeDefined();
    expect(synced).toContain("GitHub Issues");
    expect(synced).toContain("Teamwork");
    for (const tool of ["Slack", "Microsoft Teams", "Discord", "Webhooks"]) {
      expect(synced).not.toContain(tool);
      expect(others).toContain(tool);
    }
  });

  it("offers two months free on annual and exposes canonical cross-surface defaults", () => {
    expect(DEFAULT_BILLING_PERIOD).toBe("monthly");
    expect(FEATURED_PLAN_LABEL).toBe("Recommended");
    for (const plan of TIERS) {
      expect(annualMonthsFree(plan)).toBe(2);
      expect(annualSavingsLabel(plan)).toBe("2 months free");
    }
  });

  it("lists all three tiers publicly with Team featured and describes widget branding", () => {
    expect(PUBLIC_PLANS.map((p) => p.id)).toEqual(["starter", "team", "agency"]);
    expect(planHighlights(STARTER)).toContain("“Powered by Tellfix” on the widget");
    expect(planHighlights(TEAM)).toContain("Remove “Powered by Tellfix”");
    expect(planHighlights(AGENCY)).toContain("Custom widget branding");
    expect(TIERS.flatMap((plan) => plan.comingSoon)).toEqual([]);
    for (const plan of PUBLIC_PLANS) {
      expect(planHighlights(plan).join(" ")).not.toMatch(/white-label|coming soon/i);
    }
    expect(entryPlan()).toBe(STARTER);
    expect(PUBLIC_PLANS.filter((plan) => plan.featured)).toEqual([TEAM]);
  });

  it("keeps Founding subscribers at $19/$190 with unlimited projects, off sale", () => {
    expect(planFor("pro")).toBe(FOUNDING);
    expect(FOUNDING.name).toBe("Founding");
    expect([FOUNDING.monthlyCents, FOUNDING.annualCents, FOUNDING.projectLimit]).toEqual([1_900, 19_000, null]);
    expect(FOUNDING.onSale).toBe(false);
    expect(planFor("business").onSale).toBe(false);
  });
});

describe("helpers", () => {
  it("formats prices", () => {
    expect(formatUsd(4_900)).toBe("$49");
    expect(formatUsd(3)).toBe("$0.03");
    expect(formatUsd(99_000)).toBe("$990");
    expect(displayPriceCents(TEAM, "annual")).toBe(4_083);
  });

  it("scales the allowance to the cycle", () => {
    expect(reportsPerPeriod(TEAM, "monthly")).toBe(5_000);
    expect(reportsPerPeriod(TEAM, "annual")).toBe(60_000);
    expect(reportsLabel(STARTER, "monthly")).toBe("1,000 reports a month, then $0.05 each");
    expect(reportsLabel(STARTER, "annual")).toBe("12,000 reports a year, then $0.05 each");
    expect(planHighlights(STARTER, "monthly")).toContain("1,000 reports a month, then $0.05 each");
    expect(planHighlights(STARTER, "annual")).toContain("12,000 reports a year, then $0.05 each");
    expect(planHighlights(TEAM, "annual")).toContain("60,000 reports a year, then $0.04 each");
    expect(planHighlights(AGENCY, "annual")).toContain("180,000 reports a year, then $0.03 each");
  });

  it("nudges past the project cap and suggests the tier that fits", () => {
    expect(overProjectLimit(STARTER, 3)).toBe(false);
    expect(overProjectLimit(STARTER, 4)).toBe(true);
    expect(overProjectLimit(FOUNDING, 500)).toBe(false);
    expect(tierForProjects(4)).toBe(TEAM);
    expect(tierForProjects(16)).toBe(AGENCY);
    expect(tierForProjects(51)).toBeNull();
  });

  it("turns a monthly spend cap into the most reports a cycle may bill", () => {
    expect(billableReportLimit(STARTER, "monthly", null)).toBeNull();
    expect(billableReportLimit(STARTER, "monthly", 0)).toBe(1_000);
    // $10 at $0.05 buys 200 extra reports
    expect(billableReportLimit(STARTER, "monthly", 1_000)).toBe(1_200);
    expect(billableReportLimit(TEAM, "annual", 1_000)).toBe(60_000 + 12 * 250);
  });
});

describe("plans without overage (Founding and legacy Business)", () => {
  const business = planFor("business");

  it("only the three tiers on sale bill reports past the allowance", () => {
    expect(ALL_PLANS.filter(hasOverage).map((p) => p.id)).toEqual(["starter", "team", "agency"]);
    expect(FOUNDING.overageCentsPerReport).toBeNull();
    expect(business.overageCentsPerReport).toBeNull();
  });

  it("never bill past the allowance, whatever the spend cap", () => {
    expect(billableReportLimit(FOUNDING, "monthly", null)).toBe(1_000);
    expect(billableReportLimit(FOUNDING, "annual", 10_000)).toBe(12_000);
    expect(billableReportLimit(business, "monthly", null)).toBe(5_000);
  });

  it("quote no overage price", () => {
    expect(reportsLabel(FOUNDING)).toBe("1,000 reports a month");
    expect(reportsLabel(FOUNDING, "annual")).toBe("12,000 reports a year");
    expect(planHighlights(business).join(" ")).not.toMatch(/\$0\.0|each/);
    expect(reportsLabel(STARTER)).toBe("1,000 reports a month, then $0.05 each");
  });
});
