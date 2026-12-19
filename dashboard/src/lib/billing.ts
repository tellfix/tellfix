import type { BillingPeriod, BillingState, PlanId } from "@tellfix/shared";

import { formatUsd, planOption } from "./plans";

/**
 * The plan picker as one state. It used to be four separate values, and the
 * gaps between them were bugs: a failed auto-start fired a second checkout
 * when the period changed, plan buttons stayed live while the auto-start was
 * out, and a failed state lookup was taken for "not paying".
 */
export interface BillingPage {
  load:
    | { kind: "loading"; attempt: number }
    /** The lookup failed. Never read as "no subscription": a paying customer
     *  would be shown the picker, or sent to checkout by a ?plan= link. */
    | { kind: "failed"; attempt: number; error: string }
    | { kind: "ready"; state: BillingState };
  period: BillingPeriod;
  /** The plan the marketing deep link chose, until it has been acted on - or
   *  the person has done anything themselves, which outranks it. Taken at
   *  most once per visit. */
  pendingAuto: PlanId | null;
  checkout:
    | { kind: "idle"; error: string | null }
    /** `auto`: started for the deep link, so the page is a "taking you to
     *  checkout" spinner rather than the picker. */
    | { kind: "starting"; plan: PlanId; auto: boolean };
}

export type BillingAction =
  | { type: "loaded"; state: BillingState }
  | { type: "loadFailed"; error: string }
  | { type: "retry" }
  | { type: "period"; period: BillingPeriod }
  | { type: "start"; plan: PlanId; auto: boolean }
  | { type: "startFailed"; error: string }
  | { type: "skipAuto" }
  /** Back from checkout into a page the browser kept: it still shows the
   *  checkout as starting. Picker again, and no second auto-start. */
  | { type: "restored" };

export function initialBilling(period: BillingPeriod, pendingAuto: PlanId | null): BillingPage {
  return { load: { kind: "loading", attempt: 0 }, period, pendingAuto, checkout: { kind: "idle", error: null } };
}

export function billingReducer(page: BillingPage, action: BillingAction): BillingPage {
  switch (action.type) {
    case "loaded":
      return { ...page, load: { kind: "ready", state: action.state } };
    case "loadFailed":
      if (page.load.kind !== "loading") return page;
      return { ...page, load: { kind: "failed", attempt: page.load.attempt, error: action.error } };
    case "retry":
      if (page.load.kind !== "failed") return page;
      return { ...page, load: { kind: "loading", attempt: page.load.attempt + 1 } };
    case "period":
      return {
        ...page,
        period: action.period,
        pendingAuto: null,
        // the error was about the other period's checkout
        checkout: page.checkout.kind === "idle" ? { kind: "idle", error: null } : page.checkout,
      };
    case "start":
      // one checkout at a time, and choosing by hand ends the auto-start
      if (page.checkout.kind !== "idle") return page;
      return { ...page, pendingAuto: null, checkout: { kind: "starting", plan: action.plan, auto: action.auto } };
    case "startFailed":
      return { ...page, pendingAuto: null, checkout: { kind: "idle", error: action.error } };
    case "skipAuto":
      return { ...page, pendingAuto: null };
    case "restored":
      return { ...page, pendingAuto: null, checkout: { kind: "idle", error: null } };
  }
}

/** Whether the Account already has paid or comped access (excluding active trials). */
export function hasPaidAccess(state: BillingState): boolean {
  return state.exempt || Boolean(state.subscription?.hasAccess);
}

/** The deep link's checkout, when it should start now: the lookup said they
 *  are not already paying, and nothing has happened since that rules it out. */
export function autoStartDue(page: BillingPage): { plan: PlanId; period: BillingPeriod } | null {
  if (!page.pendingAuto || page.checkout.kind !== "idle") return null;
  if (page.load.kind !== "ready") return null;
  if (hasPaidAccess(page.load.state) || page.load.state.coveredByTeam) return null;
  if (page.load.state.subscription?.status === "on_hold") return null;
  return { plan: page.pendingAuto, period: page.period };
}

export function planPriceLabel(plan: PlanId, period: BillingPeriod): string | null {
  const option = planOption(plan);
  if (!option) return null;
  return period === "annual"
    ? `${formatUsd(option.annualCents)} / year`
    : `${formatUsd(option.monthlyCents)} / month`;
}

const LONG_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

const SHORT_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** `"2027-01-15T00:00:00.000Z"` -> `"Jan 15, 2027"`. */
export function formatBillingDate(iso: string): string {
  return LONG_DATE.format(new Date(iso));
}

/** `"2026-12-15..."`, `"2027-01-15..."` -> `"Dec 15 – Jan 15"`. */
export function formatPeriodRange(startIso: string, endIso: string | null): string {
  const start = SHORT_DATE.format(new Date(startIso));
  if (!endIso) return `Since ${start}`;
  return `${start} – ${SHORT_DATE.format(new Date(endIso))}`;
}

export interface UsageSegments {
  includedPct: number;
  overagePct: number;
  overageTickets: number;
  remainingTickets: number;
}

export function usageBarSegments(ticketsUsed: number, ticketsPerPeriod: number): UsageSegments {
  const used = Math.max(0, ticketsUsed);
  const limit = Math.max(1, ticketsPerPeriod);
  const overageTickets = Math.max(0, used - limit);
  const remainingTickets = Math.max(0, limit - used);
  if (used === 0) {
    return { includedPct: 0, overagePct: 0, overageTickets: 0, remainingTickets: limit };
  }
  if (overageTickets > 0) {
    const includedPct = (limit / used) * 100;
    const overagePct = 100 - includedPct;
    return { includedPct, overagePct, overageTickets, remainingTickets: 0 };
  }
  return {
    includedPct: Math.min(100, (used / limit) * 100),
    overagePct: 0,
    overageTickets: 0,
    remainingTickets,
  };
}

/** Dollars typed by a person, to whole cents; null for blank (no cap). */
export function parseSpendCap(input: string): number | null | "invalid" {
  const trimmed = input.trim().replace(/^\$/, "");
  if (trimmed === "") return null;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(trimmed)) return "invalid";
  const cents = Math.round(Number(trimmed) * 100);
  return cents > 1_000_000 ? "invalid" : cents;
}
