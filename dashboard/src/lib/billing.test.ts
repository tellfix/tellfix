import { describe, expect, it } from "vitest";
import type { BillingState } from "@tellfix/shared";

import {
  autoStartDue,
  billingReducer,
  formatBillingDate,
  formatPeriodRange,
  hasPaidAccess,
  initialBilling,
  parseSpendCap,
  planPriceLabel,
  usageBarSegments,
  type BillingAction,
  type BillingPage,
} from "./billing";

const unpaid: BillingState = { subscription: null, trial: null, exempt: false, coveredByTeam: false, hasAccess: false };
const activeTrial: BillingState = {
  subscription: null,
  trial: {
    status: "active",
    startedAt: "2026-12-01T00:00:00.000Z",
    endsAt: "2026-12-15T00:00:00.000Z",
    totalDays: 14,
    daysRemaining: 11,
  },
  exempt: false,
  coveredByTeam: false,
  hasAccess: true,
};
const expiredTrial: BillingState = {
  subscription: null,
  trial: {
    status: "expired",
    startedAt: "2026-11-01T00:00:00.000Z",
    endsAt: "2026-11-15T00:00:00.000Z",
    totalDays: 14,
    daysRemaining: 0,
  },
  exempt: false,
  coveredByTeam: false,
  hasAccess: false,
};
const paying: BillingState = { subscription: null, trial: null, exempt: true, coveredByTeam: false, hasAccess: true };
const teamCovered: BillingState = {
  subscription: null,
  trial: null,
  exempt: false,
  coveredByTeam: true,
  hasAccess: true,
};

const run = (page: BillingPage, ...actions: BillingAction[]) => actions.reduce(billingReducer, page);

describe("billing page", () => {
  it("starts the deep link's checkout once the lookup says they aren't paying", () => {
    const page = run(initialBilling("annual", "pro"), { type: "loaded", state: unpaid });
    expect(autoStartDue(page)).toEqual({ plan: "pro", period: "annual" });
  });

  it("allows an active or expired trial user to start checkout from a deep link", () => {
    expect(hasPaidAccess(activeTrial)).toBe(false);
    expect(hasPaidAccess(expiredTrial)).toBe(false);
    const activePage = run(initialBilling("annual", "pro"), { type: "loaded", state: activeTrial });
    expect(autoStartDue(activePage)).toEqual({ plan: "pro", period: "annual" });
    const expiredPage = run(initialBilling("annual", "pro"), { type: "loaded", state: expiredTrial });
    expect(autoStartDue(expiredPage)).toEqual({ plan: "pro", period: "annual" });
  });

  it("never auto-starts for someone already paying", () => {
    expect(hasPaidAccess(paying)).toBe(true);
    const page = run(initialBilling("annual", "pro"), { type: "loaded", state: paying });
    expect(autoStartDue(page)).toBeNull();
  });

  it("never auto-starts for a team member covered by their team", () => {
    const page = run(initialBilling("annual", "pro"), { type: "loaded", state: teamCovered });
    expect(autoStartDue(page)).toBeNull();
  });

  it("never auto-starts a new checkout for an on_hold subscription", () => {
    const onHold: BillingState = {
      subscription: {
        plan: "pro",
        period: "monthly",
        status: "on_hold",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 120,
        projectsUsed: 1,
        projectLimit: null,
        overageCentsPerTicket: 5,
        spendCapCents: null,
        currentPeriodStart: "2026-12-01T00:00:00.000Z",
        currentPeriodEnd: "2027-01-01T00:00:00.000Z",
        hasAccess: false,
      },
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    };
    const page = run(initialBilling("annual", "pro"), { type: "loaded", state: onHold });
    expect(autoStartDue(page)).toBeNull();
  });

  it("never auto-starts off a failed lookup, and offers a retry", () => {
    let page = run(initialBilling("annual", "pro"), { type: "loadFailed", error: "HTTP 500" });
    expect(page.load).toEqual({ kind: "failed", attempt: 0, error: "HTTP 500" });
    expect(autoStartDue(page)).toBeNull();
    page = run(page, { type: "retry" });
    expect(page.load).toEqual({ kind: "loading", attempt: 1 });
    page = run(page, { type: "loaded", state: unpaid });
    expect(autoStartDue(page)?.plan).toBe("pro");
  });

  it("does not auto-start again after the auto-start failed, even on a period change", () => {
    let page = run(
      initialBilling("annual", "pro"),
      { type: "loaded", state: unpaid },
      { type: "start", plan: "pro", auto: true },
    );
    expect(autoStartDue(page)).toBeNull();
    page = run(page, { type: "startFailed", error: "Dodo is down" });
    expect(page.checkout).toEqual({ kind: "idle", error: "Dodo is down" });
    expect(autoStartDue(page)).toBeNull();
    page = run(page, { type: "period", period: "monthly" });
    expect(autoStartDue(page)).toBeNull();
    // and the old error goes with the old period
    expect(page.checkout).toEqual({ kind: "idle", error: null });
  });

  it("lets the person's own choice outrank the deep link", () => {
    const page = run(
      initialBilling("annual", "pro"),
      { type: "period", period: "monthly" },
      { type: "loaded", state: unpaid },
    );
    expect(autoStartDue(page)).toBeNull();
  });

  it("comes back from checkout via Back as the picker, without starting again", () => {
    const page = run(
      initialBilling("annual", "pro"),
      { type: "loaded", state: unpaid },
      { type: "start", plan: "pro", auto: true },
      { type: "restored" },
    );
    expect(page.checkout).toEqual({ kind: "idle", error: null });
    expect(autoStartDue(page)).toBeNull();
  });

  it("starts one checkout at a time", () => {
    const starting = run(
      initialBilling("annual", "pro"),
      { type: "loaded", state: unpaid },
      { type: "start", plan: "pro", auto: true },
    );
    expect(run(starting, { type: "start", plan: "business", auto: false })).toBe(starting);
  });
});

describe("billing display helpers", () => {
  it("formats plan prices", () => {
    expect(planPriceLabel("pro", "monthly")).toBe("$19 / month");
    expect(planPriceLabel("pro", "annual")).toBe("$190 / year");
    expect(planPriceLabel("team", "monthly")).toBe("$49 / month");
    expect(planPriceLabel("agency", "annual")).toBe("$990 / year");
  });

  it("reads a spend cap typed in dollars as cents", () => {
    expect(parseSpendCap("")).toBeNull();
    expect(parseSpendCap("  ")).toBeNull();
    expect(parseSpendCap("25")).toBe(2_500);
    expect(parseSpendCap("$12.5")).toBe(1_250);
    expect(parseSpendCap("0")).toBe(0);
    expect(parseSpendCap("10000")).toBe(1_000_000);
    expect(parseSpendCap("10000.01")).toBe("invalid");
    expect(parseSpendCap("-5")).toBe("invalid");
    expect(parseSpendCap("ten")).toBe("invalid");
  });

  it("formats billing dates", () => {
    expect(formatBillingDate("2027-01-15T00:00:00.000Z")).toBe("Jan 15, 2027");
    expect(formatPeriodRange("2026-12-15T00:00:00.000Z", "2027-01-15T00:00:00.000Z")).toBe("Dec 15 – Jan 15");
    expect(formatPeriodRange("2026-12-15T00:00:00.000Z", null)).toBe("Since Dec 15");
  });

  it("splits usage bar segments within allowance and during overage", () => {
    expect(usageBarSegments(0, 1_000)).toEqual({
      includedPct: 0,
      overagePct: 0,
      overageTickets: 0,
      remainingTickets: 1_000,
    });
    expect(usageBarSegments(450, 1_000)).toEqual({
      includedPct: 45,
      overagePct: 0,
      overageTickets: 0,
      remainingTickets: 550,
    });
    const over = usageBarSegments(1_140, 1_000);
    expect(over.overageTickets).toBe(140);
    expect(over.remainingTickets).toBe(0);
    expect(over.includedPct + over.overagePct).toBeCloseTo(100, 5);
    expect(over.includedPct).toBeCloseTo((1_000 / 1_140) * 100, 5);
  });
});
