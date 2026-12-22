import {
  type Branding,
  STARTER,
  billableReportLimit,
  formatUsd,
  hasOverage,
  planFor,
  reportsPerPeriod,
  USAGE_ALERT_THRESHOLDS,
} from "@tellfix/pricing";
import type { BillingPeriod, BillingState, Subscription, SubscriptionStatus, Trial } from "@tellfix/shared";

import type { Context } from "hono";

import type { Deps, ResolvedBilling } from "../deps.ts";
import { usageAlertEmail } from "../email/templates/usage-alert.ts";
import type { ResolvedShareOwner, SubscriptionRecord, TeamOwnerRecord, TrialRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// Allowances, overage prices and project caps come from @tellfix/pricing, the
// catalogue the marketing page and the dashboard read too. They mirror the
// free threshold and per-unit price on each Dodo product's meter, which is
// what actually bills. A free threshold resets per billing cycle, so annual
// products carry 12x the monthly allowance (reportsPerPeriod).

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
  return subtractMonths(end, period === "annual" ? 12 : 1);
}

export function subtractMonths(end: Date, months: number): Date {
  const year = end.getUTCFullYear();
  const month = end.getUTCMonth() - months;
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
export function periodStartFor(row: Pick<SubscriptionRecord, "period" | "currentPeriodEnd" | "createdAt">): Date {
  return row.currentPeriodEnd ? subtractBillingCycle(row.currentPeriodEnd, row.period) : row.createdAt;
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
  /** When true, starts the Account's one-time 14-day trial if eligible (see
   *  `mayStartTrial`). */
  ensureTrial?: boolean;
  /** Clock override for deterministic tests. Defaults to `new Date()`. */
  now?: Date;
}

/** Subscription statuses that leave a running trial standing: a checkout
 *  begun but not paid yet, or whose first payment failed. An upgrade attempt
 *  that went wrong mustn't cut the trial short. A plan that was paid for and
 *  then cancelled or expired ended the trial when it became active, so it
 *  doesn't bring the trial back. */
const TRIAL_SURVIVES: ReadonlySet<SubscriptionStatus> = new Set(["pending", "on_hold"]);

/** Whether `trial` gives access at `now`, beside `subscription`. */
function trialCounts(trial: TrialRecord | null, subscription: SubscriptionRecord | null, now: Date): boolean {
  if (!trial || trial.endsAt.getTime() <= now.getTime()) return false;
  return subscription === null || TRIAL_SURVIVES.has(subscription.status);
}

/**
 * Whether one Account may use the product, from rows already read: the one
 * rule that `accountHasAccess` (one Account) and `teamsWithAccess` (every
 * Owner of a batch of Teams) both apply, so they can't disagree.
 */
function ownerHasAccess(
  billing: ResolvedBilling,
  email: string | null | undefined,
  subscription: SubscriptionRecord | null,
  trial: TrialRecord | null,
  now: Date,
): boolean {
  if (isExempt(billing, email)) return true;
  if (subscription && grantsAccess(subscription.status)) return true;
  return trialCounts(trial, subscription, now);
}

/** The trial of `email`, if it has one. */
async function trialOf(billing: ResolvedBilling, email: string | null | undefined): Promise<TrialRecord | null> {
  if (!email) return null;
  const [trial] = await billing.store.trialsForEmails([email]);
  return trial ?? null;
}

/** An Account's own billing rows, read once for every decision about it. */
interface OwnBilling {
  subscription: SubscriptionRecord | null;
  trial: TrialRecord | null;
  hasAccess: boolean;
  /** Never had a subscription or a trial, and isn't exempt: the one-time
   *  trial is still theirs to start. */
  trialAvailable: boolean;
}

/** The Account's own access: exempt, paid, or on a trial that counts. */
export async function ownBilling(
  billing: ResolvedBilling,
  userId: string,
  email: string | null | undefined,
  now: Date = new Date(),
): Promise<OwnBilling> {
  if (isExempt(billing, email)) {
    return { subscription: null, trial: null, hasAccess: true, trialAvailable: false };
  }
  const subscription = await billing.store.subscriptionFor(userId);
  if (subscription && grantsAccess(subscription.status)) {
    return { subscription, trial: null, hasAccess: true, trialAvailable: false };
  }
  const trial = await trialOf(billing, email);
  return {
    subscription,
    trial,
    hasAccess: ownerHasAccess(billing, email, subscription, trial, now),
    trialAvailable: subscription === null && trial === null && !!email,
  };
}

/**
 * Starts the one-time trial of the Account's email address, with the
 * server's clock. Race-safe: when a trial already exists (another request
 * started it, or an earlier Account with the same address had it) that one
 * is returned unchanged, so a trial can't be restarted.
 */
export async function startTrial(
  billing: ResolvedBilling,
  userId: string,
  email: string,
  now: Date = new Date(),
): Promise<TrialRecord> {
  return billing.store.ensureTrial(userId, email, now, new Date(now.getTime() + TRIAL_DURATION_MS));
}

/**
 * Whether the trial may start on its own, on the Account's first visit: when
 * it is in no Team, or owns one. Someone who is only a member of other
 * people's Teams has nothing of their own to try yet, and opening a Team
 * whose plan lapsed would spend their one trial on a Team it can't open (a
 * Team is covered by its Owners only). Their trial starts when they create a
 * project of their own instead.
 */
export function mayStartTrial(teams: ReadonlyArray<{ role: string }>): boolean {
  return teams.length === 0 || teams.some((t) => t.role === "owner");
}

/** Lightweight access check for middleware and team gates: skips usage
 *  counting. With `ensureTrial`, an Account that never had a trial or a
 *  subscription starts its trial here. */
export async function accountHasAccess(
  billing: ResolvedBilling,
  userId: string,
  email: string | null | undefined,
  opts: BillingStateOptions = {},
): Promise<boolean> {
  const now = opts.now ?? new Date();
  const own = await ownBilling(billing, userId, email, now);
  if (own.hasAccess) return true;
  if (!opts.ensureTrial || !own.trialAvailable || !email) return false;
  const trial = await startTrial(billing, userId, email, now);
  return trialCounts(trial, own.subscription, now);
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
    const plan = planFor(row.plan);
    const ticketsPerPeriod = reportsPerPeriod(plan, row.period);
    const periodStart = periodStartFor(row);
    const [ticketsUsed, projectsUsed, spendCapCents] = await Promise.all([
      billing.store.countUsageForUser(userId, periodStart, row.currentPeriodEnd ?? undefined),
      billing.store.countProjectsForUser(userId),
      billing.store.spendCapFor(userId),
    ]);

    const subscription: Subscription = {
      plan: row.plan,
      period: row.period,
      status: row.status,
      ticketsPerPeriod,
      ticketsUsed,
      projectsUsed,
      projectLimit: plan.projectLimit,
      overageCentsPerTicket: plan.overageCentsPerReport,
      spendCapCents,
      currentPeriodStart: periodStart.toISOString(),
      currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
      hasAccess: grantsAccess(row.status),
    };

    // An Account that has had a subscription never starts a trial. One
    // already running outlasts a subscription that grants nothing yet
    // (TRIAL_SURVIVES), the same rule as the paywall's.
    const trialRow = exempt || subscription.hasAccess ? null : await trialOf(billing, email);
    const trial = trialCounts(trialRow, row, now) && trialRow ? trialView(trialRow, now) : null;

    const ownAccess = exempt || subscription.hasAccess || trial !== null;
    const coveredByTeam = !ownAccess && deps ? await userCoveredByTeam(deps, userId) : false;

    return {
      subscription,
      trial,
      exempt,
      coveredByTeam,
      hasAccess: ownAccess || coveredByTeam,
    };
  }

  // Exempt accounts see no trial banners and never start a trial record.
  if (exempt) {
    return { subscription: null, trial: null, exempt: true, coveredByTeam: false, hasAccess: true };
  }

  let trialRow = await trialOf(billing, email);
  const trialActive = trialCounts(trialRow, null, now);
  const coveredByTeam = !trialActive && deps ? await userCoveredByTeam(deps, userId) : false;

  if (!trialRow && email && opts.ensureTrial && !coveredByTeam && (await mayStartTrialFor(deps, userId))) {
    trialRow = await startTrial(billing, userId, email, now);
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

  const trial = trialView(trialRow, now);
  return {
    subscription: null,
    trial,
    exempt: false,
    coveredByTeam,
    hasAccess: trial.status === "active" || coveredByTeam,
  };
}

/** `mayStartTrial` for the Account's Teams, read from the store. */
async function mayStartTrialFor(deps: Deps | undefined, userId: string): Promise<boolean> {
  const teams = deps?.store.teams;
  if (!teams) return true;
  return mayStartTrial(await teams.listForUser(userId));
}

/** A trial record as the dashboard sees it, at `now`. */
function trialView(trialRow: TrialRecord, now: Date): Trial {
  const remainingMs = trialRow.endsAt.getTime() - now.getTime();
  const active = remainingMs > 0;
  return {
    status: active ? "active" : "expired",
    startedAt: trialRow.startedAt.toISOString(),
    endsAt: trialRow.endsAt.toISOString(),
    totalDays: TRIAL_DAYS,
    daysRemaining: active ? Math.min(TRIAL_DAYS, Math.max(1, Math.ceil(remainingMs / DAY_MS))) : 0,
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

/** The billing rows of a batch of Team Owners, in three store calls however
 *  many Teams there are: the Owners, then their subscriptions and trials
 *  side by side. Exempt Owners are kept out of the second and third. */
async function ownerBilling(
  billing: ResolvedBilling,
  owners: readonly TeamOwnerRecord[],
): Promise<{ subscriptions: Map<string, SubscriptionRecord>; trials: Map<string, TrialRecord> }> {
  const billable = owners.filter((owner) => !isExempt(billing, owner.email));
  if (billable.length === 0) return { subscriptions: new Map(), trials: new Map() };
  const [subs, trials] = await Promise.all([
    billing.store.subscriptionsForUsers([...new Set(billable.map((o) => o.userId))]),
    billing.store.trialsForEmails([...new Set(billable.map((o) => o.email.toLowerCase()))]),
  ]);
  return {
    subscriptions: new Map(subs.map((s) => [s.userId, s])),
    trials: new Map(trials.map((t) => [t.email.toLowerCase(), t])),
  };
}

export interface TeamBenefits {
  since?: number;
  historyMonths?: number;
  branding: Branding;
}

const unrestricted: TeamBenefits = { branding: "white-label" };

const BRANDING_RANK: Record<Branding, number> = { "powered-by": 0, removable: 1, "white-label": 2 };

function foldOwnerBenefits(
  billing: ResolvedBilling,
  previous: TeamBenefits | undefined,
  email: string,
  sub: SubscriptionRecord | null,
  trial: TrialRecord | null,
  now: Date,
): TeamBenefits | undefined {
  if (!ownerHasAccess(billing, email, sub, trial, now)) return previous;
  const plan = sub && grantsAccess(sub.status) ? planFor(sub.plan) : STARTER;
  const branding =
    previous && BRANDING_RANK[previous.branding] > BRANDING_RANK[plan.branding] ? previous.branding : plan.branding;
  const months = Math.max(previous ? (previous.historyMonths ?? Infinity) : 0, plan.historyMonths ?? Infinity);
  return Number.isFinite(months)
    ? { branding, historyMonths: months, since: subtractMonths(now, months).getTime() }
    : { branding };
}

/** Resolve access and plan features together, in the same three batched reads.
 * Any eligible owner covers the team. Combine their best benefits independently
 * so an additional owner can never reduce access. Trials use the entry tier. */
export async function benefitsForTeams(
  deps: Deps,
  teamIds: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, TeamBenefits>> {
  const unique = [...new Set(teamIds)];
  const result = new Map<string, TeamBenefits>();
  if (unique.length === 0) return result;
  const { billing, store } = deps;
  if (!billing || billing.disabled || !store.teams) return new Map(unique.map((id) => [id, unrestricted]));

  const owners = await store.teams.ownersForTeams(unique);
  for (const owner of owners) {
    if (isExempt(billing, owner.email)) result.set(owner.teamId, unrestricted);
  }
  const pending = owners.filter((owner) => !result.has(owner.teamId));
  const { subscriptions, trials } = await ownerBilling(billing, pending);
  for (const owner of pending) {
    const next = foldOwnerBenefits(
      billing,
      result.get(owner.teamId),
      owner.email,
      subscriptions.get(owner.userId) ?? null,
      trials.get(owner.email.toLowerCase()) ?? null,
      now,
    );
    if (next) result.set(owner.teamId, next);
  }
  return result;
}

export async function teamsWithAccess(deps: Deps, teamIds: readonly string[], now?: Date): Promise<Set<string>> {
  return new Set((await benefitsForTeams(deps, teamIds, now)).keys());
}

/**
 * Whether a Team may use the product: when one of its Owners may. The batched
 * check for one Team, so the two always agree. Always, without billing; and
 * without Teams, the paywall in front of the dashboard API is the only one.
 */
export async function teamHasAccess(deps: Deps, teamId: string, now?: Date): Promise<boolean> {
  return (await teamsWithAccess(deps, [teamId], now)).has(teamId);
}

/**
 * Resolve access and plan benefits from a Team's pre-fetched Owners at `now`,
 * using the same guard and benefit-combining rules as `benefitsForTeams`.
 */
export function teamBenefitsFromOwners(
  deps: Deps,
  owners: readonly ResolvedShareOwner[],
  now: Date = new Date(),
): TeamBenefits | null {
  const { billing, store } = deps;
  if (!billing || billing.disabled || !store.teams) return unrestricted;
  let benefits: TeamBenefits | undefined;
  for (const owner of owners) {
    if (isExempt(billing, owner.email)) return unrestricted;
    benefits = foldOwnerBenefits(billing, benefits, owner.email, owner.subscription, owner.trial, now);
  }
  return benefits ?? null;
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
  const teamIds = lookups ? await lookups.teamIdsOf(userId) : (await teams.listForUser(userId)).map((t) => t.id);
  if (teamIds.length === 0) return false;
  const granted = lookups ? await lookups.teamsWithAccess(teamIds) : await teamsWithAccess(deps, teamIds);
  return granted.size > 0;
}

/** What `claimTranscriptionSlot` decided. `trialEmail` is the trial the slot
 *  was taken from, to give back with `releaseTranscriptionSlot`. */
export interface TranscriptionSlot {
  allowed: boolean;
  trialEmail: string | null;
}

/**
 * Whether a report to `teamId` may have its recording transcribed. Paid or
 * exempt Teams, and deployments without billing or Teams, are uncapped. A
 * Team running on an Owner's trial takes one slot from that trial's cap
 * (`trialTranscriptionCap`). Once the cap is reached, or the trial ended
 * without a plan, transcription is skipped while `/ingest` still stores the
 * report. Former customers (a subscription that lapsed) and Accounts with no
 * trial keep transcription, as before trials existed.
 */
export async function claimTranscriptionSlot(
  deps: Deps,
  teamId: string,
  now: Date = new Date(),
): Promise<TranscriptionSlot> {
  const uncapped = { allowed: true, trialEmail: null };
  const { billing, store } = deps;
  if (!billing || billing.disabled || !store.teams) return uncapped;
  const owners = await store.teams.ownersForTeams([teamId]);
  if (owners.some((owner) => isExempt(billing, owner.email))) return uncapped;
  const { subscriptions, trials } = await ownerBilling(billing, owners);
  if ([...subscriptions.values()].some((s) => grantsAccess(s.status))) return uncapped;

  let onTrial = false;
  for (const owner of owners) {
    const trial = trials.get(owner.email.toLowerCase()) ?? null;
    if (!trialCounts(trial, subscriptions.get(owner.userId) ?? null, now)) continue;
    onTrial = true;
    if (await billing.store.claimTrialTranscription(owner.email, billing.trialTranscriptionCap)) {
      return { allowed: true, trialEmail: owner.email };
    }
  }
  if (onTrial) return { allowed: false, trialEmail: null };
  // No trial running: only a trial that ended without anyone ever paying
  // stops transcription.
  return { allowed: subscriptions.size > 0 || trials.size === 0, trialEmail: null };
}

/** Gives a slot back, for a report that wasn't kept after all. */
export async function releaseTranscriptionSlot(deps: Deps, slot: TranscriptionSlot): Promise<void> {
  if (slot.trialEmail && deps.billing) await deps.billing.store.releaseTrialTranscription(slot.trialEmail);
}

/**
 * After a report counted toward a plan arrives: emails the paying Owner at 80%
 * and 100% of the included reports, and sends the report to Dodo's meter
 * unless the Owner's spend cap is reached. A plan without overage (Founding,
 * legacy Business) gets neither: no event, no email. The report itself is already
 * stored; nothing here can drop it. Runs in the background, and logs rather
 * than throws.
 */
export async function recordBillableReport(
  deps: Deps,
  teamId: string,
  report: { id: string; projectId: string; createdAt: Date },
): Promise<void> {
  const { billing, store } = deps;
  if (!billing || billing.disabled || !store.teams) return;
  const owners = await store.teams.ownersForTeams([teamId]);
  // Our own accounts are never billed.
  if (owners.some((owner) => isExempt(billing, owner.email))) return;
  const subs = await billing.store.subscriptionsForUsers(owners.map((o) => o.userId));
  for (const owner of owners) {
    const row = subs.find((s) => s.userId === owner.userId);
    if (!row || !grantsAccess(row.status)) continue;

    const plan = planFor(row.plan);
    // The Team's plan bills nothing past its allowance: nothing to meter, and
    // no usage email, which would quote an overage price.
    if (!hasOverage(plan)) return;
    const periodStart = periodStartFor(row);
    const [used, spendCapCents] = await Promise.all([
      billing.store.countUsageForUser(owner.userId, periodStart, row.currentPeriodEnd ?? undefined),
      billing.store.spendCapFor(owner.userId),
    ]);
    const included = reportsPerPeriod(plan, row.period);

    // The highest threshold just crossed gets the one email; lower ones are
    // claimed with it, so a burst past both sends one, not two.
    const crossed = USAGE_ALERT_THRESHOLDS.filter((t) => used >= Math.ceil((included * t) / 100));
    let alert: number | null = null;
    for (const threshold of crossed.toReversed()) {
      if ((await billing.store.claimUsageAlert(owner.userId, periodStart, threshold)) && alert === null) {
        alert = threshold;
      }
    }
    if (alert !== null && owner.email) {
      const email = usageAlertEmail({
        threshold: alert,
        planName: plan.name,
        used,
        included,
        overagePrice: formatUsd(plan.overageCentsPerReport),
        spendCap: spendCapCents === null ? null : formatUsd(spendCapCents),
        annualSpendCap: spendCapCents !== null && row.period === "annual" ? formatUsd(spendCapCents * 12) : null,
        url: `${deps.options.dashboardOrigin}/billing`,
      });
      await deps.emailer
        .send({ to: owner.email, ...email })
        .catch((err: unknown) => console.error("[billing] usage email failed:", err));
    }

    const limit = billableReportLimit(plan, row.period, spendCapCents);
    if (limit !== null && used > limit) return;
    await billing
      .reportUsage(billing.dodo, {
        eventId: report.id,
        customerId: row.dodoCustomerId,
        timestamp: report.createdAt,
        projectId: report.projectId,
      })
      .catch((err: unknown) => console.error("[billing] usage event failed:", err));
    return;
  }
}

/** Billing, for a route mounted only on a deployment with it. */
export function requireBilling(c: Context<AppEnv>): ResolvedBilling {
  const { billing } = c.get("deps");
  if (!billing) throw new Error("This app has no billing");
  return billing;
}
