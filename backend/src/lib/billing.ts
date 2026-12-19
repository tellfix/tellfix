import type { BillingPeriod, BillingState, PlanId, Subscription, SubscriptionStatus, Trial } from "@tellfix/shared";

import type { Context } from "hono";

import type { Deps, ResolvedBilling } from "../deps.ts";
import type { SubscriptionRecord } from "../store/types.ts";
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

const DAY_MS = 24 * 60 * 60 * 1000;

/** Length of the automatic one-time cardless free trial for new accounts. */
export const TRIAL_DAYS = 14;
export const TRIAL_DURATION_MS = TRIAL_DAYS * DAY_MS;

/** Per-trial soft cap on Whisper transcriptions to limit abuse during cardless trials. */
export const DEFAULT_TRIAL_TRANSCRIPTION_CAP = 100;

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

export interface BillingStateOptions {
  /** When true, starts the Account's one-time 14-day trial if eligible
   *  (non-exempt, no prior subscription, and no existing trial). */
  ensureTrial?: boolean;
  /** Clock override for deterministic tests. Defaults to `new Date()`. */
  now?: Date;
}

/** Lightweight access check for middleware and team gates: skips usage counting. */
export async function accountHasAccess(
  billing: ResolvedBilling,
  userId: string,
  email: string | null | undefined,
  opts: BillingStateOptions = {},
): Promise<boolean> {
  if (isExempt(billing, email)) return true;
  const row = await billing.store.subscriptionFor(userId);
  if (row) return grantsAccess(row.status);
  const now = opts.now ?? new Date();
  let trialRow = await billing.store.trialFor(userId);
  if (!trialRow && opts.ensureTrial) {
    const endsAt = new Date(now.getTime() + TRIAL_DURATION_MS);
    trialRow = await billing.store.ensureTrial(userId, now, endsAt);
  }
  return trialRow !== null && trialRow.endsAt.getTime() > now.getTime();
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
  opts: BillingStateOptions = {},
): Promise<BillingState> {
  const exempt = isExempt(billing, email);
  const now = opts.now ?? new Date();

  const row = await billing.store.subscriptionFor(userId);

  if (row) {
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

    const ownAccess = exempt || subscription.hasAccess;
    const coveredByTeam = !ownAccess && deps ? await userCoveredByTeam(deps, userId) : false;

    // Any existing subscription row (active paid, or previously held
    // cancelled/expired/on_hold/pending) suppresses trial state: activating a
    // paid subscription ends the trial immediately, and lapsed accounts never
    // receive a new free trial.
    return {
      subscription,
      trial: null,
      exempt,
      coveredByTeam,
      hasAccess: ownAccess || coveredByTeam,
    };
  }

  // Exempt accounts see no trial banners and never start a trial record.
  if (exempt) {
    return { subscription: null, trial: null, exempt: true, coveredByTeam: false, hasAccess: true };
  }

  let trialRow = await billing.store.trialFor(userId);
  const trialActive = trialRow !== null && trialRow.endsAt.getTime() > now.getTime();
  const coveredByTeam = !trialActive && deps ? await userCoveredByTeam(deps, userId) : false;

  if (!trialRow && opts.ensureTrial && !coveredByTeam) {
    const endsAt = new Date(now.getTime() + TRIAL_DURATION_MS);
    trialRow = await billing.store.ensureTrial(userId, now, endsAt);
  }

  if (!trialRow) {
    return {
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam,
      hasAccess: coveredByTeam,
    };
  }

  const remainingMs = trialRow.endsAt.getTime() - now.getTime();
  const active = remainingMs > 0;
  const daysRemaining = active ? Math.min(TRIAL_DAYS, Math.max(1, Math.ceil(remainingMs / DAY_MS))) : 0;
  const trial: Trial = {
    status: active ? "active" : "expired",
    startedAt: trialRow.startedAt.toISOString(),
    endsAt: trialRow.endsAt.toISOString(),
    totalDays: TRIAL_DAYS,
    daysRemaining,
  };

  return {
    subscription: null,
    trial,
    exempt: false,
    coveredByTeam,
    hasAccess: active || coveredByTeam,
  };
}

/** Whether the Account may use the product. Always, on a deployment
 *  without billing. */
export async function userHasAccess(
  deps: Deps,
  userId: string,
  email: string | null | undefined,
  opts: BillingStateOptions = {},
): Promise<boolean> {
  if (!deps.billing) return true;
  return accountHasAccess(deps.billing, userId, email, opts);
}

/**
 * Whether a Team may use the product: when one of its Owners may (via active
 * paid subscription, active trial, or exemption). The plan or trial stays with
 * the Owner and covers every Team they own and everyone in those Teams.
 */
export async function teamHasAccess(deps: Deps, teamId: string): Promise<boolean> {
  const { billing, store } = deps;
  if (!billing || billing.disabled || !store.teams) return true;
  const owners = (await store.teams.members(teamId)).filter((m) => m.role === "owner");
  for (const owner of owners) {
    if (await accountHasAccess(billing, owner.userId, owner.email)) return true;
  }
  return false;
}

/** Whether the Account belongs to any Team whose Owner may use the product. */
export async function userCoveredByTeam(deps: Deps, userId: string): Promise<boolean> {
  const { billing, store } = deps;
  if (!billing || billing.disabled || !store.teams) return false;
  for (const team of await store.teams.listForUser(userId)) {
    if (await teamHasAccess(deps, team.id)) return true;
  }
  return false;
}

/**
 * Whether `teamId` may transcribe one recording. Paid/exempt teams, or
 * deployments without billing/teams, are uncapped. A team running on an active
 * trial consumes one slot against the trial owner's `trialTranscriptionCap`;
 * once the cap is reached (or the trial has expired), transcription is skipped
 * while `/ingest` still stores the report.
 */
export async function claimTranscriptionSlot(deps: Deps, teamId: string): Promise<boolean> {
  const { billing, store } = deps;
  if (!billing || billing.disabled || !store.teams) return true;
  const owners = (await store.teams.members(teamId)).filter((m) => m.role === "owner");
  const now = new Date();
  let trialOwnerId: string | null = null;
  for (const owner of owners) {
    if (isExempt(billing, owner.email)) return true;
    const sub = await billing.store.subscriptionFor(owner.userId);
    if (sub && grantsAccess(sub.status)) return true;
    if (!sub && trialOwnerId === null) {
      const trial = await billing.store.trialFor(owner.userId);
      if (trial && trial.endsAt.getTime() > now.getTime()) {
        trialOwnerId = owner.userId;
      }
    }
  }
  if (!trialOwnerId) return false;
  return billing.store.claimTrialTranscription(trialOwnerId, billing.trialTranscriptionCap);
}

/** Billing, for a route mounted only on a deployment with it. */
export function requireBilling(c: Context<AppEnv>): ResolvedBilling {
  const { billing } = c.get("deps");
  if (!billing) throw new Error("This app has no billing");
  return billing;
}
