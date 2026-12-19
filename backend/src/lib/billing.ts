import type { BillingPeriod, BillingState, PlanId, Subscription, SubscriptionStatus } from "@tellfix/shared";

import type { Context } from "hono";

import type { Deps, ResolvedBilling } from "../deps.ts";
import type { SubscriptionRecord, TeamOwnerRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// Tickets included per billing cycle, before overage. Mirrors the marketing
// page's `lib/pricing.ts`; both ultimately mirror the free_threshold on the
// Dodo products, which is what actually bills.
//
// Note this is the MONTHLY allowance. Annual products carry 12x on Dodo
// because a free threshold resets per billing cycle, and theirs is a year.
const TICKETS_PER_MONTH: Record<PlanId, number> = {
  pro: 1_000,
  business: 5_000,
};

/** The only statuses that grant access. Everything else - on_hold after a
 *  failed payment, cancelled, expired, or pending a first charge - does not. */
function grantsAccess(status: SubscriptionStatus): boolean {
  return status === "active";
}

/**
 * Subtract one billing cycle from `end` in UTC, clamping the day of month to
 * the target month's length (e.g. Mar 31 minus one month -> Feb 28/29).
 */
export function subtractBillingCycle(end: Date, period: BillingPeriod): Date {
  const year = end.getUTCFullYear() - (period === "annual" ? 1 : 0);
  const month = end.getUTCMonth() - (period === "monthly" ? 1 : 0);
  const anchor = new Date(Date.UTC(year, month, 1));
  const targetYear = anchor.getUTCFullYear();
  const targetMonth = anchor.getUTCMonth();
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const day = Math.min(end.getUTCDate(), lastDay);
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      day,
      end.getUTCHours(),
      end.getUTCMinutes(),
      end.getUTCSeconds(),
      end.getUTCMilliseconds(),
    ),
  );
}

/**
 * Start of the active billing period, derived without storing a separate
 * column: `currentPeriodEnd` minus one cycle, falling back to `createdAt`
 * before Dodo reports a renewal date.
 */
export function periodStartFor(
  row: Pick<SubscriptionRecord, "period" | "currentPeriodEnd" | "createdAt">,
): Date {
  return row.currentPeriodEnd
    ? subtractBillingCycle(row.currentPeriodEnd, row.period)
    : row.createdAt;
}

/** Accounts allowed past the paywall without paying: ours, the reviewers'
 *  account, or everyone while billing is disabled. Case-insensitive: the address from the OAuth profile
 *  need not match the setting's casing. */
export function isExempt(billing: ResolvedBilling, email: string | null | undefined): boolean {
  if (billing.disabled) return true;
  if (!email) return false;
  const lower = email.toLowerCase();
  return billing.exemptEmails.includes(lower) || lower === billing.reviewerEmail;
}

/** Lightweight access check for middleware and team gates: skips usage counting. */
export async function accountHasAccess(
  billing: ResolvedBilling,
  userId: string,
  email: string | null | undefined,
): Promise<boolean> {
  if (isExempt(billing, email)) return true;
  const row = await billing.store.subscriptionFor(userId);
  return row !== null && grantsAccess(row.status);
}

/**
 * The Account's billing state, and the single authority on whether it may use
 * the product. Routes and middleware consume `hasAccess` rather than
 * re-deriving the rule, so there is one place to change if the policy changes.
 */
export async function billingStateFor(
  billing: ResolvedBilling,
  userId: string,
  email: string | null | undefined,
  deps?: Deps,
): Promise<BillingState> {
  const exempt = isExempt(billing, email);

  const row = await billing.store.subscriptionFor(userId);
  const ownAccess = exempt || (row !== null && grantsAccess(row.status));
  const coveredByTeam = !ownAccess && deps ? await userCoveredByTeam(deps, userId) : false;

  if (!row) {
    return {
      subscription: null,
      exempt,
      coveredByTeam,
      hasAccess: exempt || coveredByTeam,
    };
  }

  // An allowance resets per BILLING cycle, and an annual plan's cycle is a
  // year - which is why the annual products carry 12x the monthly threshold on
  // Dodo. Reporting the monthly figure here would tell an annual subscriber
  // they had 1,000 tickets when Dodo will not charge them until 12,000.
  const ticketsPerPeriod = TICKETS_PER_MONTH[row.plan] * (row.period === "annual" ? 12 : 1);
  const periodStart = periodStartFor(row);
  const ticketsUsed = await billing.store.countUsageForUser(
    userId,
    periodStart,
    row.currentPeriodEnd ?? undefined,
  );

  const subscription: Subscription = {
    plan: row.plan,
    period: row.period,
    status: row.status,
    ticketsPerPeriod,
    ticketsUsed,
    currentPeriodStart: periodStart.toISOString(),
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    hasAccess: grantsAccess(row.status),
  };

  return {
    subscription,
    exempt,
    coveredByTeam,
    hasAccess: subscription.hasAccess || exempt || coveredByTeam,
  };
}

/** Whether the Account may use the product. Always, on a deployment
 *  without billing. */
export async function userHasAccess(
  deps: Deps,
  userId: string,
  email: string | null | undefined,
): Promise<boolean> {
  if (!deps.billing) return true;
  return accountHasAccess(deps.billing, userId, email);
}

/**
 * Which of `teamIds` may use the product: those with at least one Owner who
 * may. Resolves the whole batch in at most two store calls: one owner lookup
 * and, for teams without an exempt owner, one batched subscription lookup.
 */
export async function teamsWithAccess(deps: Deps, teamIds: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(teamIds)];
  if (unique.length === 0) return new Set();
  const { billing, store } = deps;
  if (!billing || billing.disabled || !store.teams) return new Set(unique);

  const owners = await store.teams.ownersForTeams(unique);
  const accessible = new Set<string>();
  const ownersByTeam = new Map<string, TeamOwnerRecord[]>();
  for (const owner of owners) {
    if (isExempt(billing, owner.email)) {
      accessible.add(owner.teamId);
      continue;
    }
    const list = ownersByTeam.get(owner.teamId);
    if (list) list.push(owner);
    else ownersByTeam.set(owner.teamId, [owner]);
  }

  const candidateOwnerIds = new Set<string>();
  for (const [teamId, teamOwners] of ownersByTeam) {
    if (accessible.has(teamId)) continue;
    for (const owner of teamOwners) candidateOwnerIds.add(owner.userId);
  }
  if (candidateOwnerIds.size === 0) return accessible;

  const subs = await billing.store.subscriptionsForUsers([...candidateOwnerIds]);
  const activeOwners = new Set(subs.filter((s) => grantsAccess(s.status)).map((s) => s.userId));
  for (const [teamId, teamOwners] of ownersByTeam) {
    if (accessible.has(teamId)) continue;
    if (teamOwners.some((owner) => activeOwners.has(owner.userId))) {
      accessible.add(teamId);
    }
  }
  return accessible;
}

/**
 * Whether a Team may use the product: when one of its Owners may. The plan
 * stays with the person who pays for it, and covers every Team they own and
 * everyone in those Teams. Always, without billing; and without Teams, the
 * paywall in front of the dashboard API is the only one.
 */
export async function teamHasAccess(deps: Deps, teamId: string): Promise<boolean> {
  return (await teamsWithAccess(deps, [teamId])).has(teamId);
}

/** How `userCoveredByTeam` looks up a user's Teams and which of them have
 *  access. The paywall passes request-memoized versions (lib/access.ts). */
export interface TeamCoverageLookups {
  teamIdsOf(userId: string): Promise<readonly string[]>;
  teamsWithAccess(teamIds: readonly string[]): Promise<Set<string>>;
}

/** Whether the Account belongs to any Team whose Owner may use the product. */
export async function userCoveredByTeam(deps: Deps, userId: string, lookups?: TeamCoverageLookups): Promise<boolean> {
  const { billing, store } = deps;
  const { teams } = store;
  if (!billing || billing.disabled || !teams) return false;
  const teamIds = lookups
    ? await lookups.teamIdsOf(userId)
    : (await teams.listForUser(userId)).map((t) => t.id);
  if (teamIds.length === 0) return false;
  const granted = lookups ? await lookups.teamsWithAccess(teamIds) : await teamsWithAccess(deps, teamIds);
  return granted.size > 0;
}

/** Billing, for a route mounted only on a deployment with it. */
export function requireBilling(c: Context<AppEnv>): ResolvedBilling {
  const { billing } = c.get("deps");
  if (!billing) throw new Error("This app has no billing");
  return billing;
}
